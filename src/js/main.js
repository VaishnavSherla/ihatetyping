import { Engine, FILES } from "./engine.js";
import * as models from "./downloads.js";
import * as store from "./store.js";
import { startCapture, canCaptureComputer } from "./capture.js";
import { LANGUAGES, SUGGESTED, byCode, modelFile, languagesOfModel, fromDetector, search } from "./languages.js";
import { loadSettings, saveSettings, clearSettings, DEFAULTS } from "./settings.js";
import * as T from "./text.js";

const $ = id => document.getElementById(id);
const RATE = 16000, MAX_FILE = 500e6, AUDIO_CHUNK = RATE * 10;
let settings = loadSettings();
let live = null;      // the running recording
let fileJob = null;   // the running file transcription
let busy = false;     // starting or stopping

const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
const icon = d => {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("width", "24"); s.setAttribute("height", "24");
  s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor"); s.setAttribute("stroke-width", "1.75");
  s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round"); s.setAttribute("aria-hidden", "true");
  s.innerHTML = d;
  return s;
};
const status = text => { $("status").textContent = text; };
let noteTimer;
function note(text) {
  $("undo").hidden = true;
  $("toast-text").textContent = text;
  $("toast").classList.add("open");
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { if ($("undo").hidden) $("toast").classList.remove("open"); }, 5000);
}
function hideToast() {
  $("toast").classList.remove("open");
  $("undo").hidden = false;
}
const mb = n => `${(n / 1e6).toFixed(1)} MB`;
const uiLanguage = () => {
  if (settings.language && (settings.language === "auto" || byCode(settings.language))) return settings.language;
  const n = (navigator.language || "en").slice(0, 2);
  return byCode(n) ? n : "en";
};
const langLabel = code => code === "auto" ? "Detect automatically" : byCode(code)?.name || code;

const engine = new Engine({
  onEvents: (events, samples, newBlock) => live?.receive(events, samples, newBlock) ?? fileJob?.receive(events),
  onProgress: done => fileJob?.progress(done),
  onFailure: message => {
    console.error(message);
    live?.fail();
    status("The speech engine stopped, most likely because memory ran out. Your transcript is saved. Close other tabs, then start again.");
  },
  onDownload: (label, got, total) => {
    $("download").hidden = !label;
    if (label) { $("download-text").textContent = `Downloading ${label}: ${mb(got)} of ${mb(total)}`; $("download-bar").value = got / total; }
  },
});

// ---------- transcript ----------
function newSession(source, lang) {
  return { id: crypto.randomUUID(), title: "", created: Date.now(), lang, source, duration: 0, blocks: [[]] };
}
function render(session, open = [], tail = []) {
  const box = $("transcript"), atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 40;
  const parts = session.blocks.map(b => T.wordsToText(b).trim());
  const openText = T.wordsToText([...open, ...tail]);
  box.replaceChildren(...parts.map((text, i) => {
    const p = el("p", { dir: "auto", textContent: text });
    if (i === parts.length - 1 && openText) p.append(el("span", { className: "open", textContent: (text ? " " : "") + openText }));
    return p;
  }).filter(p => p.textContent));
  if (atEnd) box.scrollTop = box.scrollHeight;
}
const shift = (words, by) => words.map(w => ({ ...w, start: (w.start || 0) + by, end: (w.end || 0) + by }));
const hasWords = s => s.blocks.some(b => b.length);
let saveTimer;
function autosave(session) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store.save(session).catch(storageFull), 800);
}
const storageFull = () => status("Storage is full, so this could not be saved. Delete old transcripts or models in Settings.");
let draft = null;
function hideDraft() {
  draft = null;
  $("saved").hidden = true;
  $("draft").value = "";
  $("saved-title").textContent = "";
  $("saved-meta").textContent = "";
  $("transcript").hidden = false;
  $("view-transcribe").classList.remove("has-draft");
}
function showDraft(session) {
  draft = session;
  $("transcript").hidden = true;
  $("saved").hidden = false;
  $("draft").value = T.textOf(session);
  $("saved-title").textContent = session.title || "Recording";
  $("saved-meta").textContent = `${new Date(session.created).toLocaleString()} · ${langLabel(session.lang)} · ${T.clock(session.duration)}`;
  $("copy").hidden = !$("draft").value.trim();
  $("open-session").href = `#history/${session.id}`;
  $("view-transcribe").classList.add("has-draft");
  $("copy").scrollIntoView({ block: "nearest" });
}
function finishSession(session) {
  clearTimeout(saveTimer);
  session.title ||= T.blocksToText(session.blocks).split(/\s+/).slice(0, 8).join(" ") || `Recording ${new Date(session.created).toLocaleString()}`;
  if (hasWords(session)) showDraft(session);
  return store.save(session).catch(storageFull);
}

// ---------- language detection ----------
/** Keeps only the louder stretches, so silence and room noise don't confuse the detector. */
function speechOnly(a) {
  const hop = 480, n = Math.floor(a.length / hop);
  if (!n) return new Float32Array(0);
  const db = Array.from({ length: n }, (_, f) => {
    let e = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) e += a[i] * a[i];
    return 10 * Math.log10(e / hop + 1e-12);
  });
  const threshold = Math.max([...db].sort((x, y) => x - y)[Math.floor(n * 0.1)] + 12, -55);
  const keep = db.map((_, f) => db.slice(Math.max(0, f - 6), f + 7).some(v => v > threshold));
  const out = new Float32Array(keep.filter(Boolean).length * hop);
  let o = 0;
  keep.forEach((k, f) => { if (k) { out.set(a.subarray(f * hop, (f + 1) * hop), o); o += hop; } });
  return out;
}
function join(chunks) {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
async function identify(pcm) {
  const speech = speechOnly(pcm).slice(0, RATE * 30);
  if (speech.length < RATE) return null;
  const top = await engine.detect(speech);
  const best = top.find(t => fromDetector(t.code));
  return best ? { code: fromDetector(best.code), p: best.p } : null;
}

// ---------- live recording ----------
async function start() {
  if (live || fileJob || busy) return;
  busy = true;
  const source = $("source").value;
  const chosen = uiLanguage();
  const guess = chosen === "auto" ? (byCode((navigator.language || "en").slice(0, 2)) ? navigator.language.slice(0, 2) : "en") : chosen;
  const session = newSession(source, guess);
  const keepAudio = settings.saveAudio; // fixed for this whole recording
  const L = {
    session, ready: false, paused: false, switching: false, detect: chosen === "auto", checks: [[2, 0.85], [5, 0.7], [12, 0.55]], nextLook: 0,
    captured: 0, sent: 0, done: 0, offset: 0, quiet: 0, extra: 0, lastPartial: "",
    ring: [], ringLength: 0, audio: [], audioLength: 0, seq: 0, stopCapture: null, wake: null,
  };
  const opts = () => ({ file: modelFile(session.lang), lang: session.lang, beam: 1, lighter: settings.lighter });
  const load = () => engine.load(modelFile(session.lang), `the ${byCode(session.lang).name} model`, { keep: +settings.keepModels, threads: settings.threads });

  const flushAudio = () => {
    if (!L.audioLength) return;
    const pcm = T.toInt16(join(L.audio));
    L.audio = []; L.audioLength = 0;
    store.saveAudio(session.id, L.seq++, pcm).catch(storageFull);
  };
  const begin = async () => {
    L.offset = session.duration;
    await engine.start(opts());
    L.sent = L.done = 0; L.quiet = 0; L.lighterSent = settings.lighter;
    L.ready = true;
    status(L.detect ? `Listening, detecting the language (starting with ${byCode(session.lang).name})` : `Listening in ${byCode(session.lang).name}`);
  };

  L.receive = (events, samples, newBlock) => {
    L.done += samples;
    let block = session.blocks.at(-1), open = [], tail = [], partial = false;
    for (const e of events) {
      if (e.type === "commit") { block.push(...shift(e.words, L.offset)); if (e.words.length) L.quiet = 0; L.lastPartial = ""; }
      else if (e.type === "replace") { block.splice(0, block.length, ...shift(e.words, L.offset)); }
      else if (e.type === "partial") {
        open = e.open; tail = e.tail; partial = true;
        const now = T.wordsToText([...open, ...tail]);
        if (now && now !== L.lastPartial) L.quiet = 0;
        L.lastPartial = now;
      }
    }
    if (newBlock) { session.blocks.push([]); L.offset = session.duration - Math.max(0, L.sent - L.done) / RATE; }
    if (events.length) { if (partial || events.some(e => e.type !== "eou")) render(session, open, tail); autosave(session); }
  };

  const pause = async reason => {
    if (L.paused || !L.ready) return;
    L.paused = true; L.ready = false;
    $("pause").textContent = "Resume";
    $("quiet").hidden = true;
    status("Finishing the last words…");
    L.receive((await engine.stop()).events, 0);
    if (hasWords({ blocks: [session.blocks.at(-1)] })) session.blocks.push([]);
    flushAudio();
    render(session);
    status(reason);
  };
  const resume = async () => {
    status("Getting ready…");
    await load();
    await begin();
    L.paused = false;
    $("pause").textContent = "Pause";
  };
  L.togglePause = () => (L.paused ? resume() : pause("Paused. Audio is not being transcribed.")).catch(e => status(e.message));

  async function switchLanguage(code, p) {
    L.switching = true; L.ready = false;
    session.lang = code;
    status(`Heard ${byCode(code).name} (${Math.round(p * 100)}% sure). Switching…`);
    await load();
    if (live !== L) return;
    const reply = engine.replay(opts(), L.ring.map(c => c.slice()));
    L.sent = L.done = 0; L.ready = true; L.switching = false;
    const { events } = await reply;
    session.blocks.at(-1).length = 0;
    L.receive(events, 0);
    status(`Listening in ${byCode(code).name} (detected)`);
  }
  // checks count seconds of speech, not of recording, so leading silence doesn't use them up
  async function check() {
    if (L.checking || L.switching || !L.ready || !L.checks.length || L.ringLength < L.nextLook) return;
    L.nextLook = L.ringLength + RATE;
    const [seconds, sure] = L.checks[0];
    const speech = speechOnly(join(L.ring));
    if (speech.length < seconds * RATE) return;
    L.checking = true;
    L.checks.shift();
    try {
      const r = await identify(join(L.ring));
      console.debug("language check", seconds, r);
      if (r && r.p >= sure && live === L && !L.paused) {
        L.checks = [];
        if (r.code !== session.lang) await switchLanguage(r.code, r.p);
        else status(`Listening in ${byCode(r.code).name} (detected)`);
      } else if (!L.checks.length && live === L && !L.paused) status(`Not sure of the language, so staying with ${byCode(session.lang).name}. You can choose it yourself after stopping.`);
    } catch (e) { console.warn("language detection:", e); L.checks = []; L.switching = false; }
    L.checking = false;
    if (!L.checks.length) { L.ring = []; L.ringLength = 0; }
  }

  const onChunk = pcm => {
    let peak = 0;
    for (const v of pcm) peak = Math.max(peak, Math.abs(v));
    $("level").value = Math.min(1, peak * 3);
    if (L.paused || !(L.ready || L.switching)) return; // nothing is kept before the engine is ready
    L.captured += pcm.length;
    session.duration += pcm.length / RATE;
    $("elapsed").textContent = T.clock(session.duration);
    if (keepAudio) { L.audio.push(pcm.slice()); L.audioLength += pcm.length; if (L.audioLength >= AUDIO_CHUNK) flushAudio(); }
    if (L.detect && L.checks.length && L.ringLength < RATE * 300) { L.ring.push(pcm.slice()); L.ringLength += pcm.length; }
    if (L.switching) return;
    L.sent += pcm.length; L.quiet += pcm.length;
    engine.push(pcm);
    if (L.detect) check();

    const lag = (L.sent - L.done) / RATE;
    if (lag > 4 && !L.lighterSent) { L.lighterSent = true; engine.lighter(); status("This device is falling behind, so lighter mode is on."); }
    if (lag > 45) pause("This device could not keep up, so recording paused. For long audio, record a file and open it here.").catch(console.warn);

    const limit = +settings.silenceSeconds ? +settings.silenceSeconds + L.extra : 0;
    const q = T.silenceState(L.quiet, limit);
    $("quiet").hidden = q.state !== "warn";
    if (q.state === "warn") {
      const text = `No new words. ${settings.silenceAction === "stop" ? "Stopping" : "Pausing"} in ${q.left} seconds.`;
      if ($("quiet-text").textContent !== text) $("quiet-text").textContent = text;
    } else L.quietWarned = false;
    if (q.state === "warn" && !L.quietWarned) { L.quietWarned = true; status(`No new words. ${settings.silenceAction === "stop" ? "Stopping" : "Pausing"} soon.`); }
    if (q.state === "expired") {
      if (settings.silenceAction === "stop") stop("Stopped: no new words for a while.");
      else pause("Paused: no new words for a while. Select Resume to continue.").catch(console.warn);
    }
  };

  L.end = async (message, failed) => {
    $("quiet").hidden = true; $("meter").hidden = true; $("elapsed").hidden = true; $("pause").hidden = true;
    L.stopCapture?.();
    L.wake?.release().catch(() => {});
    const running = L.ready;
    L.ready = false;
    if (running && !failed) {
      status("Finishing the last words…");
      try { L.receive((await engine.stop()).events, 0); } catch (e) { console.warn(e); }
    }
    flushAudio();
    live = null;
    session.blocks = session.blocks.filter(b => b.length);
    if (!session.blocks.length) session.blocks = [[]];
    render(session);
    if (hasWords(session) || session.duration > 3) { await finishSession(session); status(hasWords(session) ? "" : (message || "Saved to Library.")); }
    else { await store.remove(session.id); status(message || "Nothing was recorded."); }
    setControls();
    if (!$("saved").hidden) $("copy").scrollIntoView({ block: "nearest" });
  };
  L.fail = () => L.end(null, true);

  try {
    live = L;
    hideDraft();
    render(session);
    status(source === "mic" ? "Asking for the microphone…" : "Choose what to share, and turn on “Share audio”.");
    L.stopCapture = await startCapture({ source, deviceId: settings.deviceId, cleanup: settings.cleanup, onChunk, onEnded: () => stop("The audio source was closed.") });
    setControls();
    status("Getting ready. Wait to speak…");
    await load();
    if (live !== L) return; // stopped while loading
    await begin();
    $("meter").hidden = false; $("elapsed").hidden = false; $("pause").hidden = false; $("pause").textContent = "Pause";
    navigator.wakeLock?.request("screen").then(w => { L.wake = w; }).catch(() => {});
    listMicrophones();
  } catch (err) {
    L.stopCapture?.();
    live = null;
    $("meter").hidden = true; $("elapsed").hidden = true;
    status(err.message);
  } finally {
    busy = false;
    setControls();
  }
}
async function stop(message = "Saved to Library.") {
  if (!live || live.ending) return;
  live.ending = true;
  await live.end(message);
}

// ---------- files ----------
async function transcribeFile(file) {
  if (!file || live || fileJob || busy) return;
  if (file.size > MAX_FILE) return status(`That file is ${mb(file.size)}. The limit is ${mb(MAX_FILE)}. Extract the audio or split it, then try again.`);
  const chosen = uiLanguage();
  const session = newSession("file", chosen === "auto" ? "en" : chosen);
  session.title = file.name;
  const keepAudio = settings.saveAudio;
  const job = fileJob = {
    cancelled: false,
    receive: events => { for (const e of events) if (e.type === "commit") session.blocks[0].push(...e.words); render(session); autosave(session); },
    progress: done => status(`Transcribing ${file.name}: ${Math.round(done * 100)}%`),
  };
  setControls();
  hideDraft();
  try {
    render(session);
    status(`Reading ${file.name}…`);
    let pcm;
    try {
      const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await file.arrayBuffer());
      pcm = new Float32Array(decoded.length);
      for (let c = 0; c < decoded.numberOfChannels; c++) decoded.getChannelData(c).forEach((v, i) => { pcm[i] += v / decoded.numberOfChannels; });
    } catch { throw new Error("This browser could not read that file. Try MP3, WAV, M4A or MP4. Very long files can also run out of memory."); }
    session.duration = pcm.length / RATE;
    if (chosen === "auto") {
      status("Detecting the language…");
      const r = await identify(pcm.slice(0, RATE * 90));
      if (r) session.lang = r.code;
    }
    if (keepAudio) for (let o = 0, seq = 0; o < pcm.length; o += AUDIO_CHUNK) await store.saveAudio(session.id, seq++, T.toInt16(pcm.subarray(o, o + AUDIO_CHUNK)));
    const name = byCode(session.lang).name;
    await engine.load(modelFile(session.lang), `the ${name} model`, { keep: +settings.keepModels, threads: settings.threads });
    if (job.cancelled) return;
    status(`Transcribing ${file.name} in ${name}…`);
    await engine.transcribe({ file: modelFile(session.lang), lang: session.lang, beam: settings.lighter ? 1 : 0 }, pcm);
    fileJob = null;
    setControls();
    await finishSession(session);
    status(hasWords(session) ? "" : "No speech was found. Check that the chosen language matches the file.");
  } catch (err) {
    if (!job.cancelled) status(err.message);
  } finally {
    if (job.cancelled) { await store.remove(session.id); status("File cancelled."); }
    fileJob = null;
    $("file").value = "";
    setControls();
    if (!$("saved").hidden) $("copy").scrollIntoView({ block: "nearest" });
  }
}

function setControls() {
  $("start").textContent = live ? "Stop" : "Record";
  $("view-transcribe").classList.toggle("running", !!(live || fileJob));
  if (live || fileJob) hideDraft();
  if (!live) { $("meter").hidden = true; $("elapsed").hidden = true; }
  $("start").hidden = !!fileJob;
  $("drop").hidden = !!(live || fileJob);
  $("cancel-file").hidden = !fileJob;
  $("lang-button").textContent = langLabel(uiLanguage());
  // options that can't change mid-recording are hidden behind their current value
  $("lang-button").hidden = false;
  $("source").disabled = !!live;
  const away = !["", "#transcribe"].includes(location.hash);
  $("live-bar").hidden = !(away && (live || fileJob));
  $("live-bar").textContent = fileJob ? "Transcribing · Return" : "Recording · Return";
}

// ---------- language picker ----------
function fillLanguages() {
  const query = $("lang-search").value, current = uiLanguage();
  const item = (code, name, native = "") => {
    const b = el("button", { type: "button", className: "row", value: code, ariaPressed: String(code === current) }, el("span", { className: "name", textContent: name }));
    if (native && native !== name) b.append(el("span", { textContent: native, className: "weak native", lang: code === "auto" ? "en" : code }));
    return b;
  };
  const found = search(query), list = $("lang-list");
  list.replaceChildren();
  if (!query.trim()) {
    list.append(item("auto", "Detect automatically", "extra download"), el("h3", { textContent: "Indian languages and English" }), ...SUGGESTED.map(byCode).map(l => item(l.code, l.name, l.native)), el("h3", { textContent: "All other languages" }),
      ...LANGUAGES.filter(l => !SUGGESTED.includes(l.code)).sort((a, b) => a.name.localeCompare(b.name)).map(l => item(l.code, l.name, l.native)));
  } else list.append(...found.map(l => item(l.code, l.name, l.native)));
  if (!found.length) list.append(el("p", { textContent: "No language matches. Try its English name." }));
}
$("lang-button").onclick = () => {
  if (live || fileJob) return status("Stop transcribing first, then change the language.");
  $("lang-search").value = ""; fillLanguages(); $("lang-button").ariaExpanded = "true"; $("lang-dialog").showModal();
  if (matchMedia("(pointer: fine)").matches) $("lang-search").focus();
};
$("lang-dialog").addEventListener("close", () => { $("lang-button").ariaExpanded = "false"; $("lang-dialog").style.transform = ""; $("lang-dialog").removeAttribute("data-dragging"); $("lang-button").focus(); });
$("lang-search").oninput = fillLanguages;
$("lang-close").onclick = () => $("lang-dialog").close();
(() => {
  const sheet = $("lang-dialog"), handle = sheet.querySelector(".sheet-handle");
  let pointer = null, startY = 0, lastY = 0, lastT = 0, vel = 0;
  const phone = () => matchMedia("(max-width: 720px)").matches;
  const yOf = () => {
    const t = getComputedStyle(sheet).transform;
    if (!t || t === "none") return 0;
    return new DOMMatrix(t).m42;
  };
  handle.addEventListener("pointerdown", e => {
    if (!phone() || !sheet.open || pointer !== null) return;
    pointer = e.pointerId;
    startY = e.clientY - yOf();
    lastY = e.clientY; lastT = performance.now(); vel = 0;
    sheet.setAttribute("data-dragging", "");
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener("pointermove", e => {
    if (e.pointerId !== pointer) return;
    const now = performance.now();
    vel = (e.clientY - lastY) / Math.max(now - lastT, 8);
    lastY = e.clientY; lastT = now;
    const raw = e.clientY - startY;
    const y = raw < 0 ? raw * 0.2 : raw;
    sheet.style.transform = `translateY(${y}px)`;
  });
  const end = e => {
    if (e.pointerId !== pointer) return;
    pointer = null;
    sheet.removeAttribute("data-dragging");
    const y = yOf();
    const rested = performance.now() - lastT > 50;
    const velocity = e.type === "pointercancel" || rested ? 0 : vel;
    const flickedBack = velocity < -0.11;
    const flicked = velocity > 0.11;
    if (e.type !== "pointercancel" && !flickedBack && (flicked || y > sheet.getBoundingClientRect().height * 0.4)) {
      sheet.style.transform = "";
      sheet.close();
    } else sheet.style.transform = "";
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
})();
$("lang-list").onclick = e => {
  const b = e.target.closest("button");
  if (!b) return;
  update({ language: b.value });
  $("lang-dialog").close();
};

// ---------- history ----------
let detail = null, pendingDelete = null, audioUrl = null;
function day(t) {
  const d = new Date(t), now = new Date(), ago = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
  return ago === 0 ? "Today" : ago === 1 ? "Yesterday" : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
async function showHistory() {
  const q = $("history-search").value.trim().toLocaleLowerCase();
  const all = (await store.list()).filter(s => s.id !== pendingDelete?.id);
  const found = all.filter(s => !q || (s.title + " " + T.textOf(s)).toLocaleLowerCase().includes(q));
  shown = found;
  const withAudio = await Promise.all(found.map(s => store.hasAudio(s.id)));
  $("history-list").classList.toggle("selecting", selecting);
  $("history-list").replaceChildren(...found.map((s, i) => {
    const name = s.title || "Untitled recording";
    const on = picked.has(s.id);
    const act = (text, run, cls = "") => { const b = el("button", { type: "button", textContent: text, className: cls }); b.onclick = e => { e.stopPropagation(); run(b); }; return b; };
    const actions = [act("Copy", b => copy(T.textOf(s), b)), act("Download", () => saveFile(`${fileName(s)}.txt`, T.textOf(s), "text/plain"))];
    if (withAudio[i]) actions.push(act("Remove audio", async () => {
      if (!idle() || !await confirmAction("Remove this audio?", "The text stays. This cannot be undone.", "Remove audio")) return;
      await store.removeAudio(s.id); showHistory();
    }));
    actions.push(act("Delete", async () => { await deleteSoon(s.id); showHistory(); }, "danger"));
    const length = s.duration < 60 ? `${Math.round(s.duration)} s` : `${Math.round(s.duration / 60)} min`;
    const meta = `${day(s.created)} · ${length} · ${langLabel(s.lang)}`;
    const row = el("li", {});
    const toggle = () => { on ? picked.delete(s.id) : picked.add(s.id); showHistory(); };
    if (selecting) {
      row.tabIndex = 0;
      row.setAttribute("role", "checkbox");
      row.setAttribute("aria-checked", String(on));
      row.setAttribute("aria-label", name);
      row.onclick = toggle;
      row.onkeydown = e => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); toggle(); } };
      row.append(el("span", { className: "pick-dot", ariaHidden: "true" }), el("div", {},
        el("div", { className: "title", textContent: name, dir: "auto" }),
        el("div", { className: "weak", textContent: meta })));
    } else {
      row.onclick = e => { if (!e.target.closest(".row-menu")) location.hash = `history/${s.id}`; };
      row.append(el("div", {},
        el("a", { href: `#history/${s.id}`, textContent: name, dir: "auto" }),
        el("div", { className: "weak", textContent: meta })),
        el("span", { className: "chev", ariaHidden: "true" }, icon('<path d="M9 6l6 6-6 6"/>')),
        el("details", { className: "row-menu" }, el("summary", { ariaLabel: `Actions for ${name}` }, icon('<circle cx="6" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.6" fill="currentColor" stroke="none"/>')), el("div", { className: "actions" }, ...actions)));
    }
    return row;
  }));
  $("history-empty").hidden = !!found.length || !!all.length || !!$("history-search").value.trim();
  if (!found.length && (all.length || $("history-search").value.trim())) $("history-list").append(el("li", { className: "plain", textContent: "Nothing matches that search." }));
  $("export-all").hidden = !all.length;
  $("select").hidden = !all.length;
  updatePicked();
}
function updatePicked() {
  const n = chosenRows().length;
  $("picked-count").textContent = selecting ? `${n} selected` : "";
  $("select-all").textContent = shown.length && shown.every(s => picked.has(s.id)) ? "Deselect all" : "Select all";
  for (const id of ["bulk-delete", "bulk-audio", "bulk-export"]) $(id).disabled = !n;
}
async function showDetail(id) {
  detail = await store.load(id);
  if (!detail) { location.hash = "history"; return; }
  $("d-title").value = detail.title;
  $("d-text").value = T.textOf(detail);
  $("d-meta").textContent = `${new Date(detail.created).toLocaleString()} · ${langLabel(detail.lang)} · ${T.clock(detail.duration)}`;
  const chunks = await store.audio(id);
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = chunks.length ? URL.createObjectURL(T.wav(chunks)) : null;
  $("d-audio").hidden = $("d-wav").hidden = $("d-unaudio").hidden = !audioUrl;
  if (audioUrl) $("d-audio").src = audioUrl; else $("d-audio").removeAttribute("src");
}
function saveFile(name, data, type) {
  const a = el("a", { href: URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const fileName = s => (s.title || "transcript").replace(/[^\p{L}\p{M}\p{N} _-]+/gu, "").trim().slice(0, 60) || "transcript";
document.querySelectorAll("[data-export]").forEach(b => b.onclick = async () => {
  const s = detail, kind = b.dataset.export, name = `${fileName(s)}.${kind}`;
  if (kind === "txt") saveFile(name, T.textOf(s), "text/plain");
  if (kind === "md") saveFile(name, T.markdown(s), "text/markdown");
  if (kind === "srt") saveFile(name, T.srt(s.blocks), "application/x-subrip");
  if (kind === "vtt") saveFile(name, T.vtt(s.blocks), "text/vtt");
  if (kind === "json") saveFile(name, JSON.stringify(s, null, 2), "application/json");
  if (kind === "wav") saveFile(name, T.wav(await store.audio(s.id)));
});
$("d-title").oninput = () => { detail.title = $("d-title").value; autosave(detail); };
$("d-title").onkeydown = e => { if (e.key === "Enter") e.preventDefault(); };
$("d-text").oninput = () => { detail.edited = $("d-text").value; autosave(detail); };
$("draft").oninput = () => {
  if (!draft) return;
  draft.edited = $("draft").value;
  $("copy").hidden = !draft.edited.trim();
  autosave(draft);
};
async function copy(text, button) {
  const label = button.textContent;
  try { await navigator.clipboard.writeText(text); button.textContent = "Copied"; }
  catch { button.textContent = "Copy failed. Select the text instead"; }
  setTimeout(() => { button.textContent = label; }, 2000);
}
$("d-copy").onclick = () => copy($("d-text").value, $("d-copy"));
$("copy").onclick = () => copy($("draft").value, $("copy"));
$("new-rec").onclick = () => {
  hideDraft();
  $("transcript").replaceChildren();
  status("");
  $("h-transcribe").focus({ preventScroll: true });
};
async function commitDelete() {
  if (!pendingDelete) return;
  const { id, timer } = pendingDelete;
  clearTimeout(timer); pendingDelete = null; hideToast();
  await store.remove(id);
}
async function deleteSoon(id) {
  if (!idle()) return false;
  await commitDelete();
  clearTimeout(saveTimer);
  pendingDelete = { id, timer: setTimeout(commitDelete, 8000) };
  $("undo").hidden = false;
  $("toast-text").textContent = "Transcript deleted.";
  $("toast").classList.add("open");
  return true;
}
$("d-delete").onclick = async () => { if (await deleteSoon(detail.id)) location.hash = "history"; };
$("d-unaudio").onclick = async () => {
  if (!idle() || !await confirmAction("Remove this audio?", "The text stays. This cannot be undone.", "Remove audio")) return;
  await store.removeAudio(detail.id); showDetail(detail.id);
};
let selecting = false, shown = [];
const picked = new Set();
$("select").onclick = () => {
  selecting = !selecting; picked.clear();
  $("select").textContent = selecting ? "Done" : "Select"; $("select").ariaPressed = String(selecting); $("bulk").hidden = !selecting;
  showHistory();
};
addEventListener("click", e => {
  document.querySelectorAll(".row-menu[open]").forEach(menu => { if (!menu.contains(e.target)) menu.open = false; });
});
$("select-all").onclick = () => {
  const allOn = shown.length && shown.every(s => picked.has(s.id));
  shown.forEach(s => allOn ? picked.delete(s.id) : picked.add(s.id));
  showHistory();
};
// only rows that are on screen count, so a search never deletes hidden items
const chosenRows = () => shown.filter(s => picked.has(s.id));
async function bulk(title, body, yes, action) {
  const rows = chosenRows();
  if (!rows.length || !idle() || !await confirmAction(`${title} (${rows.length})?`, body, yes)) return;
  await commitDelete(); clearTimeout(saveTimer);
  for (const s of rows) await action(s.id);
  picked.clear(); showHistory();
}
$("bulk-delete").onclick = () => bulk("Delete transcripts", "Text and audio are removed. This cannot be undone.", "Delete", store.remove);
$("bulk-audio").onclick = () => bulk("Remove audio", "The text stays. This cannot be undone.", "Remove audio", store.removeAudio);
$("bulk-export").onclick = () => { const sessions = chosenRows(); if (sessions.length) saveFile("speech-to-text-backup-selected.json", JSON.stringify({ app: "speechtotext", version: 1, sessions }), "application/json"); };
$("undo").onclick = () => { clearTimeout(pendingDelete?.timer); pendingDelete = null; hideToast(); route(); };
addEventListener("pagehide", () => { commitDelete(); });
$("history-search").oninput = showHistory;
$("export-all").onclick = async () => saveFile(`speech-to-text-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ app: "speechtotext", version: 1, sessions: await store.list() }), "application/json");
$("import").onchange = async () => {
  try {
    const data = JSON.parse(await $("import").files[0].text());
    const ok = s => s && typeof s.id === "string" && /^[\w-]{1,64}$/.test(s.id) && typeof s.title === "string" && Number.isFinite(s.created) &&
      Array.isArray(s.blocks) && s.blocks.every(b => Array.isArray(b) && b.every(w => typeof w?.text === "string"));
    if (!["speechtotext", "offlinespeech", "bollikh"].includes(data.app) || !Array.isArray(data.sessions) || !data.sessions.every(ok)) throw new Error();
    let added = 0;
    for (const s of data.sessions) if (!await store.load(s.id)) { await store.save(s); added++; }
    note(`Imported ${added} transcript${added === 1 ? "" : "s"}. Ones you already had were left unchanged.`);
  } catch { note("That is not a Speech to Text backup file. Choose a file made with Export all."); }
  $("import").value = "";
  showHistory();
};

// ---------- settings ----------
function applyLook() {
  const root = document.documentElement;
  if (settings.theme === "system") delete root.dataset.theme; else root.dataset.theme = settings.theme;
  root.dataset.size = settings.textSize;
  const dark = settings.theme === "dark" || (settings.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach(m => { m.content = dark ? "#08090a" : "#f7f7f8"; });
}
function update(patch) { settings = { ...settings, ...patch }; saveSettings(settings); applyLook(); setControls(); }
function fillSettings() {
  for (const input of $("settings-form").elements) {
    if (!input.name) continue;
    if (input.type === "radio") input.checked = settings[input.name] === input.value;
    else if (input.type === "checkbox") input.checked = settings[input.name];
    else input.value = settings[input.name];
  }
}
$("settings-form").onsubmit = e => e.preventDefault();
$("settings-form").onchange = e => {
  const i = e.target;
  let v = i.type === "checkbox" ? i.checked : i.value;
  if (i.name === "silenceSeconds") { v = Math.round(Number(v)); v = !Number.isFinite(v) ? DEFAULTS.silenceSeconds : v <= 0 ? 0 : Math.min(3600, Math.max(1, v)); i.value = v; }
  if (i.name === "keepModels") v = Number(v);
  update({ [i.name]: v });
};
async function listMicrophones() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const mics = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "audioinput" && d.deviceId);
  $("deviceId").replaceChildren(el("option", { value: "", textContent: "Default" }), ...mics.map((d, i) => el("option", { value: d.deviceId, textContent: d.label || `Mic ${i + 1}` })));
  $("deviceId").value = mics.some(d => d.deviceId === settings.deviceId) ? settings.deviceId : "";
}
async function showStorage() {
  const have = await models.stored();
  const est = await navigator.storage?.estimate?.();
  const persisted = await navigator.storage?.persisted?.();
  $("storage").textContent = est ? `This app uses ${mb(est.usage)} of about ${mb(est.quota)} available.${persisted ? " Downloads are protected from automatic cleanup." : ""}` : "";
  $("persist").hidden = !!persisted || !navigator.storage?.persist;
  const speech = Object.keys(FILES).filter(f => f.endsWith(".tzf"));
  speech.sort((a, b) => have.includes(b) - have.includes(a));
  $("models").replaceChildren(...speech.filter(f => have.includes(f) || languagesOfModel(f).some(l => SUGGESTED.includes(l.code))).map(f => {
    const names = languagesOfModel(f).map(l => l.name).join(", ") || f;
    const saved = have.includes(f);
    const b = el("button", { type: "button", className: saved ? "text danger" : "outline", textContent: saved ? "Delete model" : "Download model", ariaLabel: `${saved ? "Delete" : "Download"} the model for ${names}` });
    b.onclick = async () => {
      try {
        if (live || fileJob) return status("Stop transcribing first.");
        if (saved) {
          if (!await confirmAction(`Delete the ${names} model?`, "You can download it again later. Transcripts stay.", "Delete model")) return;
          engine.release(); await models.remove(f);
        }
        else { b.textContent = "Downloading…"; await engine.fetch(f, `the model for ${names}`); }
      } catch (e) { note(e.message); }
      showStorage();
    };
    return el("li", {}, el("div", {}, el("div", { textContent: names }), el("div", { className: "weak", textContent: `${mb(FILES[f].size)}${saved ? " · on this device" : ""}` })), b);
  }));
}
function confirmAction(title, body, yes) {
  $("confirm-title").textContent = title; $("confirm-body").textContent = body; $("confirm-yes").textContent = yes;
  $("confirm").returnValue = "no";
  $("confirm").showModal();
  return new Promise(r => $("confirm").addEventListener("close", () => r($("confirm").returnValue === "yes"), { once: true }));
}
const idle = () => !(live || fileJob) || (status("Stop transcribing first."), note("Stop transcribing first."), false);
$("free-memory").onclick = () => { if (!idle()) return; engine.release(); note("Memory is free. The next recording loads the language again."); };
$("persist").onclick = async () => { if (!await navigator.storage.persist()) note("The browser declined. Installing the app usually allows it."); else note("Downloads are protected on this device."); showStorage(); };
$("delete-models").onclick = async () => {
  if (!idle() || !await confirmAction("Delete all downloaded models?", "Your transcripts stay. Models download again when you next use them.", "Delete models")) return;
  engine.release(); await models.removeAll(); showStorage();
};
$("delete-everything").onclick = async () => {
  if (!idle() || !await confirmAction("Delete all your data?", "This removes every transcript, recording, model and setting on this device. It cannot be undone.", "Delete all data")) return;
  engine.release(); await models.removeAll(); await store.wipe(); clearSettings();
  location.hash = ""; location.reload();
};

// ---------- navigation and start-up ----------
const scrolls = {};
let lastPlace = "";
const placeOf = () => {
  const [view, id] = location.hash.slice(1).split("/");
  if (view === "history") return id ? `history/${id}` : "history";
  return ["settings"].includes(view) ? view : "transcribe";
};
async function route() {
  const [view, id] = location.hash.slice(1).split("/");
  if (view === "main") {
    $("main").focus({ preventScroll: true });
    $("main").scrollIntoView({ block: "start" });
    return;
  }
  if (lastPlace) scrolls[lastPlace] = scrollY;
  const name = ["history", "settings"].includes(view) ? view : "transcribe";
  for (const v of ["transcribe", "history", "settings"]) $(`view-${v}`).hidden = v !== name;
  document.querySelectorAll(".bar nav a").forEach(a => a.ariaCurrent = a.hash === `#${name}` ? "page" : null);
  if (name !== "history" && selecting) {
    selecting = false; picked.clear();
    $("select").textContent = "Select"; $("select").ariaPressed = "false"; $("bulk").hidden = true;
  }
  if (name === "history") {
    $("detail").hidden = !id; $("history-list-view").hidden = !!id; $("select").hidden = !!id;
    if (id && selecting) { selecting = false; picked.clear(); $("select").textContent = "Select"; $("select").ariaPressed = "false"; $("bulk").hidden = true; }
    await (id ? showDetail(id) : showHistory());
    if (!id) $("h-history").focus({ preventScroll: true });
  } else $(`h-${name}`).focus({ preventScroll: true });
  if (name === "settings") { fillSettings(); await listMicrophones(); await showStorage(); showInstall(); }
  const place = placeOf();
  lastPlace = place;
  scrollTo(0, id ? 0 : (scrolls[place] || 0));
  setControls();
}
function goRoute() {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!reduce && document.startViewTransition) document.startViewTransition(() => route());
  else route();
}
addEventListener("hashchange", goRoute);
document.querySelector(".skip").addEventListener("click", e => {
  e.preventDefault();
  $("main").focus({ preventScroll: true });
  $("main").scrollIntoView({ block: "start" });
});
$("start").onclick = () => live ? stop() : start();
$("pause").onclick = () => live?.togglePause();
$("keep").onclick = () => { if (live) { live.quiet = 0; $("quiet").hidden = true; } };
$("more").onclick = () => { if (live) { live.extra += 60; $("quiet").hidden = true; } };
$("file").onchange = () => transcribeFile($("file").files[0]);
$("cancel-file").onclick = () => { if (fileJob) { fileJob.cancelled = true; engine.release("cancelled"); status("Cancelling…"); } };
addEventListener("dragover", e => { e.preventDefault(); $("drop").classList.add("over"); });
addEventListener("dragleave", e => { if (e.relatedTarget) return; $("drop").classList.remove("over"); });
addEventListener("drop", e => { e.preventDefault(); $("drop").classList.remove("over"); transcribeFile(e.dataTransfer.files[0]); });
addEventListener("beforeunload", e => { if (live || fileJob) e.preventDefault(); });

if (!canCaptureComputer()) {
  document.querySelectorAll("[data-computer]").forEach(e => e.remove());
  $("source").hidden = true;
} else {
  const hint = () => {
    const v = $("source").value;
    $("source-hint").textContent = v === "mic" ? "" : `Share audio in the picker.${v === "both" ? " Headphones help." : ""}`;
  };
  $("source").onchange = () => { update({ source: $("source").value }); hint(); };
  $("source").value = settings.source;
  hint();
}
const asked = new URLSearchParams(location.search).get("lang");
if (asked && byCode(asked)) update({ language: asked });

let installPrompt;
const phoneUi = () => matchMedia("(max-width: 720px)").matches || /iPhone|iPad|Android/i.test(navigator.userAgent);
const installed = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone;
function showInstall() {
  const phone = phoneUi() && !installed();
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  $("install").hidden = !phone;
  $("install-help").hidden = !phone || !ios || !!installPrompt;
  if (!$("install-help").hidden) $("install-help").textContent = "In Safari, open the Share menu and choose Add to Home Screen.";
}
addEventListener("beforeinstallprompt", e => { e.preventDefault(); installPrompt = e; showInstall(); });
addEventListener("resize", showInstall);
$("install").onclick = async () => {
  if (installPrompt) { installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; showInstall(); }
  else note("In Safari, open the Share menu and choose Add to Home Screen.");
};
showInstall();

applyLook();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyLook);
setControls();
route();
lastPlace = placeOf();
if (!window.WebAssembly || !window.AudioWorkletNode || !window.DecompressionStream) status("This browser is too old to run the speech engine. Update it, or use a current Chrome, Edge, Firefox or Safari.");
if ("serviceWorker" in navigator && window.isSecureContext) {
  navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
    // the first visit reloads once so the service worker can enable multi-threading
    try {
      if (!self.crossOriginIsolated && !sessionStorage.getItem("speechtotext.reloaded") && !live && !fileJob) { sessionStorage.setItem("speechtotext.reloaded", "1"); location.reload(); }
    } catch { /* storage blocked: stay on one thread */ }
  }).catch(e => console.warn("service worker:", e));
}
