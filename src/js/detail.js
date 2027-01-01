// One recording: rename, edit as text or as subtitles, play back, export.
import * as store from "./store.js";
import * as T from "./text.js";
import { track } from "./track.js";
import { cuesOf, retime, splitCue, mergeCues, parseTime } from "./edit.js";
import { folderPaths } from "./folders.js";
import { playbackWave } from "./wave.js";
import { activeId, updatePill, startTake } from "./record.js";
import { $, el, on, emit, toast, copy, saveFile, fileName, autosave, flush, confirmAction, deleteSoon, pendingDelete, langLabel, pickFolder } from "./ui.js";

let session = null, chunks = [], audioUrl = null, base = null, wave, run = 0, frame = 0;
const audio = () => $("d-audio");
const mode = () => document.querySelector("#d-mode input:checked").value;
const short = s => T.clock(s).replace(/^00:/, "");

function change(cues) {
  session.cues = cues;
  delete session.edited;
  autosave(session);
}

export async function openDetail(id) {
  const mine = ++run;
  if (session?.id === id) return;
  closeDetail();
  if (id === activeId()) return void location.replace("#transcribe");
  $("detail").hidden = true;
  $("detail-skeleton").hidden = false;
  const found = pendingDelete?.id === id ? null : await store.load(id);
  const audioChunks = found ? await store.audio(id) : [];
  if (mine !== run) return;
  if (!found) return void location.replace("#history");
  session = found; chunks = audioChunks; base = null;
  $("detail-skeleton").hidden = true;
  $("detail").hidden = false;
  $("d-title").value = session.title;
  $("d-saved").textContent = "";
  $("d-folder-name").textContent = session.folder || "Folder";
  $("d-meta").textContent = `${new Date(session.created).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · ${langLabel(session.lang)} · ${short(session.duration)}`;
  document.querySelector('#d-mode input[value="text"]').checked = true;
  setAudio();
  showMode();
  $("d-text").scrollTop = 0;
}
export function closeDetail() {
  if (!session) return;
  flush(session.id);
  audio().pause();
  audio().removeAttribute("src");
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = null; session = null; chunks = [];
}

function setAudio() {
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = chunks.length ? URL.createObjectURL(T.wav(chunks)) : null;
  $("player").hidden = $("d-wav").hidden = $("d-unaudio").hidden = !audioUrl;
  if (audioUrl) { audio().src = audioUrl; audio().playbackRate = +$("rate").dataset.rate || 1; }
  else audio().removeAttribute("src");
  wave.set(chunks);
  $("seek").max = session.duration || 1;
  tick();
}

function showMode() {
  const subs = mode() === "subs";
  $("d-text").hidden = subs;
  $("d-subs").hidden = !subs;
  if (subs) renderCues(); else { $("d-text").value = T.textOf(session); base = null; }
}

// ---------- subtitles ----------
function cueRow(c, i, count) {
  const button = (action, text, label = text) => { const b = el("button", { type: "button", className: "btn", textContent: text, ariaLabel: `${label}, line ${i + 1}` }); b.dataset.action = action; return b; };
  const time = (key, label) => { const input = el("input", { value: T.clock(c[key], ","), name: key, ariaLabel: `${label} time, line ${i + 1}`, autocomplete: "off", spellcheck: false }); input.dataset.time = key; return input; };
  const play = button("play", "", "Play");
  play.classList.add("cue-play");
  play.hidden = !audioUrl;
  const merge = button("merge", "Join next");
  merge.hidden = i === count - 1;
  const li = el("li", { className: "cue" },
    el("div", { className: "cue-times" }, play, time("start", "Start"), "to", time("end", "End"), el("span", { className: "spacer" }), button("split", "Split"), merge, button("delete", "Delete")),
    el("textarea", { value: c.text, rows: 1, dir: "auto", name: "line", ariaLabel: `Text of line ${i + 1}` }));
  li.dataset.i = i;
  return li;
}
function renderCues() {
  const list = cuesOf(session), box = $("d-subs"), at = box.scrollTop;
  $("cues").replaceChildren(...list.map((c, i) => cueRow(c, i, list.length)));
  $("cues-empty").hidden = !!list.length;
  box.scrollTop = at;
}
function cueClick(e) {
  const b = e.target.closest("button[data-action]");
  if (!b) return;
  const li = b.closest(".cue"), i = +li.dataset.i, list = cuesOf(session), action = b.dataset.action;
  if (action === "play") { audio().currentTime = list[i].start; audio().play(); return; }
  if (action === "split") {
    const next = splitCue(list, i, li.querySelector("textarea").selectionStart);
    if (next === list) return toast("This line is too short to split.");
    change(next);
  }
  if (action === "merge") change(mergeCues(list, i));
  if (action === "delete") {
    const before = list, id = session.id;
    change(list.filter((_, k) => k !== i));
    toast("Line deleted", () => { if (session?.id === id) { change(before); renderCues(); } });
  }
  renderCues();
  $("cues").children[Math.min(i, $("cues").children.length - 1)]?.querySelector("textarea").focus({ preventScroll: true });
}
function cueInput(e) {
  if (e.target.tagName !== "TEXTAREA") return;
  const i = +e.target.closest(".cue").dataset.i, list = cuesOf(session);
  list[i].text = e.target.value;
  change(list);
}
function cueTime(e) {
  const key = e.target.dataset.time;
  if (!key) return;
  const i = +e.target.closest(".cue").dataset.i, list = cuesOf(session), value = parseTime(e.target.value);
  const next = { ...list[i], [key]: value };
  const ok = value !== null && next.end > next.start;
  e.target.setAttribute("aria-invalid", String(!ok));
  if (!ok) return toast(value === null ? "Write the time like 00:01:02,500." : "A line must end after it starts.");
  list[i] = next;
  change(list);
  e.target.value = T.clock(value, ",");
}

// ---------- playback ----------
// with the playhead inside the recording, the red button records over it; otherwise it adds to the end
function takeAt() {
  const t = audioUrl ? audio().currentTime || 0 : 0;
  const replacing = t > 0.5 && t < session.duration - 0.5;
  return { at: replacing ? t : session.duration, replacing };
}
function tick() {
  if (!session) return;
  const t = audio().currentTime || 0, total = session.duration || 1;
  const next = takeAt();
  $("take-label").textContent = next.replacing ? `Replace from ${short(next.at)}` : "Resume recording";
  wave.seek(t / total);
  $("seek").value = t;
  $("d-time").textContent = `${short(t)} / ${short(session.duration)}`;
  if (mode() !== "subs") return;
  const list = cuesOf(session), now = t > 0 ? list.findIndex(c => t >= c.start && t < c.end) : -1;
  const rows = $("cues").children, prev = $("cues").querySelector(".on");
  if (prev !== rows[now]) {
    prev?.classList.remove("on");
    rows[now]?.classList.add("on");
    if (!audio().paused && !$("cues").contains(document.activeElement)) rows[now]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}
function loop() { tick(); frame = audio().paused ? 0 : requestAnimationFrame(loop); }

export function initDetail() {
  wave = playbackWave($("d-wave"));
  $("d-title").oninput = () => { session.title = $("d-title").value; autosave(session); };
  $("d-title").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); } };
  $("d-mode").onchange = showMode;
  let fade;
  const saveState = (id, text) => {
    if (id !== session?.id) return;
    clearTimeout(fade);
    $("d-saved").textContent = text;
    $("d-saved").classList.remove("fade");
    if (text === "Saved") fade = setTimeout(() => $("d-saved").classList.add("fade"), 1500);
  };
  on("saving", id => saveState(id, "Saving…"));
  on("saved", id => saveState(id, "Saved"));
  // timings are kept by comparing with the lines as they were before this round of typing
  $("d-text").onfocus = () => { base = cuesOf(session); };
  $("d-text").onblur = () => { base = null; };
  $("d-text").oninput = () => { base ||= cuesOf(session); change(retime(base, $("d-text").value, session.duration)); };
  $("cues").addEventListener("click", cueClick);
  $("cues").addEventListener("input", cueInput);
  $("cues").addEventListener("change", cueTime);

  $("d-copy").onclick = () => (track("copy"), copy(T.textOf(session), $("d-copy")));
  $("d-export").onclick = () => $("export-dialog").showModal();
  $("export-close").onclick = () => $("export-dialog").close();
  document.querySelectorAll("[data-export]").forEach(b => b.onclick = async () => {
    const kind = b.dataset.export, s = session, name = `${fileName(s)}.${kind}`, list = cuesOf(s);
    if ((kind === "srt" || kind === "vtt") && !list.some(c => c.text.trim())) return toast("There are no words to make subtitles from.");
    if (kind === "txt") saveFile(name, T.textOf(s), "text/plain");
    if (kind === "md") saveFile(name, T.markdown(s), "text/markdown");
    if (kind === "srt") saveFile(name, T.srtFromCues(list), "application/x-subrip");
    if (kind === "vtt") saveFile(name, T.vttFromCues(list), "text/vtt");
    if (kind === "json") saveFile(name, JSON.stringify(s, null, 2), "application/json");
    if (kind === "wav") saveFile(name, T.wav(chunks));
    $("export-dialog").close();
    track(`export-${kind}`);
    toast(`Saved ${name}`);
  });
  $("d-unaudio").onclick = async () => {
    $("export-dialog").close();
    const id = session.id;
    if (!await confirmAction("Remove this audio?", "The text stays. This cannot be undone.", "Remove audio")) return;
    await store.removeAudio(id);
    if (session?.id !== id) return;
    audio().pause(); chunks = []; setAudio(); showMode();
  };
  $("take").onclick = () => {
    audio().pause();
    flush(session.id);
    startTake({ ...takeAt(), id: session.id, lang: session.lang, source: session.source, title: session.title, hasAudio: chunks.length > 0 });
  };
  const openCue = e => {
    const li = e.target.closest(".cue");
    if (!li) return;
    $("cues").querySelector(".open")?.classList.remove("open");
    li.classList.add("open");
  };
  $("cues").addEventListener("focusin", openCue);
  $("cues").addEventListener("pointerdown", openCue);
  $("d-folder").onclick = async () => {
    const id = session.id;
    const folder = await pickFolder(session.folder || "", folderPaths(await store.list()));
    if (folder === null || session?.id !== id) return;
    session.folder = folder;
    $("d-folder-name").textContent = folder || "Folder";
    autosave(session);
    await flush(id);
    track("move-to-folder");
    toast(folder ? `Moved to ${folder}` : "Moved out of its folder");
  };
  $("d-delete").onclick = async () => {
    const id = session.id;
    await flush(id);
    closeDetail();
    await deleteSoon(id, () => { location.hash = `history/${id}`; });
    location.hash = "history";
  };

  $("play").onclick = () => audio().paused ? audio().play().catch(() => toast("This audio could not be played.")) : audio().pause();
  audio().onplay = () => { $("play").ariaLabel = "Pause"; frame ||= requestAnimationFrame(loop); };
  audio().onpause = () => { $("play").ariaLabel = "Play"; tick(); };
  audio().onseeked = audio().ontimeupdate = tick;
  $("seek").oninput = () => { audio().currentTime = +$("seek").value; };
  $("back15").onclick = () => { audio().currentTime = Math.max(0, audio().currentTime - 15); };
  $("fwd15").onclick = () => { audio().currentTime = Math.min(session.duration, audio().currentTime + 15); };
  $("rate").onclick = () => {
    const rates = [1, 1.25, 1.5, 2, 0.75], next = rates[(rates.indexOf(+$("rate").dataset.rate || 1) + 1) % rates.length];
    $("rate").dataset.rate = next; $("rate").textContent = `${next}×`; audio().playbackRate = next;
  };
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => wave.redraw());
  on("settings", () => wave.redraw());
  on("removed", ids => { if (session && ids.includes(session.id)) { const id = session.id; session = null; store.load(id).then(s => s ? openDetail(id) : location.replace("#history")); } });
}
