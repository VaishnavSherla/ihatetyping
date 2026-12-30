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
const status = text => { $("status").textContent = text; };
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
  if (!box.childElementCount) box.append(el("p", { className: "weak", textContent: "Your words appear here." }));
  $("copy").hidden = !parts.some(Boolean);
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
function finishSession(session) {
  clearTimeout(saveTimer);
  session.title ||= T.blocksToText(session.blocks).split(/\s+/).slice(0, 8).join(" ") || `Recording ${new Date(session.created).toLocaleString()}`;
  $("open-session").hidden = false;
  $("open-session").href = `#history/${session.id}`;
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
  const source = document.querySelector('input[name="source"]:checked').value;
  const chosen = uiLanguage();
  const guess = chosen === "auto" ? (byCode((navigator.language || "en").slice(0, 2)) ? navigator.language.slice(0, 2) : "en") : chosen;
  const session = newSession(source, guess);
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
    $("pause").textContent = "Resume transcribing";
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
    $("pause").textContent = "Pause transcribing";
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
    if (settings.saveAudio) { L.audio.push(pcm.slice()); L.audioLength += pcm.length; if (L.audioLength >= AUDIO_CHUNK) flushAudio(); }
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
    }
    if (q.state === "expired") {
      if (settings.silenceAction === "stop") stop("Stopped: no new words for a while.");
      else pause("Paused: no new words for a while. Select Resume transcribing to continue.").catch(console.warn);
    }
  };

  L.end = async (message, failed) => {
    $("quiet").hidden = true; $("meter").hidden = true; $("pause").hidden = true;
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
    if (hasWords(session) || session.duration > 3) { await finishSession(session); if (message) status(message); }
    else { await store.remove(session.id); status(message || "Nothing was recorded."); }
    setControls();
  };
  L.fail = () => L.end(null, true);

  try {
    live = L;
    $("open-session").hidden = true;
    render(session);
    status(source === "mic" ? "Asking for the microphone…" : "Choose what to share, and turn on “Share audio”.");
    L.stopCapture = await startCapture({ source, deviceId: settings.deviceId, cleanup: settings.cleanup, onChunk, onEnded: () => stop("The audio source was closed.") });
    setControls();
    status("Getting ready. Wait to speak…");
    await load();
    if (live !== L) return; // stopped while loading
    await begin();
    $("meter").hidden = false; $("pause").hidden = false; $("pause").textContent = "Pause transcribing";
    navigator.wakeLock?.request("screen").then(w => { L.wake = w; }).catch(() => {});
    listMicrophones();
  } catch (err) {
    L.stopCapture?.();
    live = null;
    $("meter").hidden = true;
    status(err.message);
  } finally {
    busy = false;
    setControls();
  }
}
async function stop(message = "Saved to History.") {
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
  const job = fileJob = {
    cancelled: false,
    receive: events => { for (const e of events) if (e.type === "commit") session.blocks[0].push(...e.words); render(session); autosave(session); },
    progress: done => status(`Transcribing ${file.name}: ${Math.round(done * 100)}%`),
  };
  setControls();
  $("open-session").hidden = true;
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
    if (settings.saveAudio) for (let o = 0, seq = 0; o < pcm.length; o += AUDIO_CHUNK) await store.saveAudio(session.id, seq++, T.toInt16(pcm.subarray(o, o + AUDIO_CHUNK)));
    const name = byCode(session.lang).name;
    await engine.load(modelFile(session.lang), `the ${name} model`, { keep: +settings.keepModels, threads: settings.threads });
    if (job.cancelled) return;
    status(`Transcribing ${file.name} in ${name}…`);
    await engine.transcribe({ file: modelFile(session.lang), lang: session.lang, beam: settings.lighter ? 1 : 0 }, pcm);
    await finishSession(session);
    status(hasWords(session) ? `Done. Saved to History.` : "No speech was found. Check that the chosen language matches the file.");
  } catch (err) {
    if (!job.cancelled) status(err.message);
  } finally {
    if (job.cancelled) { await store.remove(session.id); status("File cancelled."); }
    fileJob = null;
    $("file").value = "";
    setControls();
  }
}

function setControls() {
  $("start").textContent = live ? "Stop transcribing" : "Start transcribing";
  $("start").hidden = !!fileJob;
  $("drop").hidden = !!(live || fileJob);
  $("cancel-file").hidden = !fileJob;
  $("lang-button").textContent = langLabel(uiLanguage());
  // options that can't change mid-recording are hidden behind their current value
  $("lang-button").hidden = false;
  for (const r of document.querySelectorAll('input[name="source"]')) r.disabled = !!live;
}

// ---------- language picker ----------
function fillLanguages() {
  const query = $("lang-search").value, current = uiLanguage();
  const item = (code, name, native = "") => el("button", { type: "button", className: "row", value: code, ariaPressed: String(code === current) }, el("span", { textContent: name }), el("span", { textContent: native, className: "weak", lang: code === "auto" ? "en" : code }));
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
  $("lang-search").value = ""; fillLanguages(); $("lang-dialog").showModal(); $("lang-search").focus();
};
$("lang-search").oninput = fillLanguages;
$("lang-close").onclick = () => $("lang-dialog").close();
$("lang-list").onclick = e => {
  const b = e.target.closest("button");
  if (!b) return;
  update({ language: b.value });
  $("lang-dialog").close();
};

// ---------- history ----------
let detail = null, pendingDelete = null, audioUrl = null;
async function showHistory() {
  const q = $("history-search").value.trim().toLocaleLowerCase();
  const all = (await store.list()).filter(s => s.id !== pendingDelete?.id);
  const found = all.filter(s => !q || (s.title + " " + T.textOf(s)).toLocaleLowerCase().includes(q));
  $("history-list").replaceChildren(...found.map(s => el("li", {}, el("div", {},
    el("a", { href: `#history/${s.id}`, textContent: s.title || "Untitled recording", dir: "auto" }),
    el("div", { className: "weak", textContent: `${new Date(s.created).toLocaleString()} · ${langLabel(s.lang)} · ${T.clock(s.duration)}` })))));
  if (!found.length) $("history-list").append(el("li", { textContent: all.length ? "Nothing matches that search." : "No transcripts yet. Start one on the Transcribe page." }));
  $("export-all").hidden = !all.length;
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
  $("d-audio").hidden = $("d-wav").hidden = !audioUrl;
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
$("d-text").oninput = () => { detail.edited = $("d-text").value; autosave(detail); };
async function copy(text, button) {
  const label = button.textContent;
  try { await navigator.clipboard.writeText(text); button.textContent = "Copied"; }
  catch { button.textContent = "Copy failed. Select the text instead"; }
  setTimeout(() => { button.textContent = label; }, 2000);
}
$("d-copy").onclick = () => copy($("d-text").value, $("d-copy"));
$("copy").onclick = () => copy([...$("transcript").querySelectorAll("p")].map(p => p.textContent).join("\n\n"), $("copy"));
async function commitDelete() {
  if (!pendingDelete) return;
  const { id, timer } = pendingDelete;
  clearTimeout(timer); pendingDelete = null; $("toast").hidden = true;
  await store.remove(id);
}
$("d-delete").onclick = async () => {
  await commitDelete();
  clearTimeout(saveTimer);
  pendingDelete = { id: detail.id, timer: setTimeout(commitDelete, 8000) };
  $("toast-text").textContent = "Transcript deleted."; $("toast").hidden = false;
  location.hash = "history";
};
$("undo").onclick = () => { clearTimeout(pendingDelete?.timer); pendingDelete = null; $("toast").hidden = true; route(); };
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
    alert(`Imported ${added} transcript${added === 1 ? "" : "s"}. Ones you already had were left unchanged.`);
  } catch { alert("That is not a Speech to Text backup file. Choose a file made with Export all transcripts."); }
  $("import").value = "";
  showHistory();
};

// ---------- settings ----------
function applyLook() {
  const root = document.documentElement;
  if (settings.theme === "system") delete root.dataset.theme; else root.dataset.theme = settings.theme;
  root.dataset.size = settings.textSize;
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
  if (i.name === "silenceSeconds") { v = Math.round(Number(v)); v = !Number.isFinite(v) ? DEFAULTS.silenceSeconds : v <= 0 ? 0 : Math.min(3600, Math.max(30, v)); i.value = v; }
  if (i.name === "keepModels") v = Number(v);
  update({ [i.name]: v });
};
async function listMicrophones() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const mics = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "audioinput" && d.deviceId);
  $("deviceId").replaceChildren(el("option", { value: "", textContent: "System default" }), ...mics.map((d, i) => el("option", { value: d.deviceId, textContent: d.label || `Microphone ${i + 1}` })));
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
        if (saved) { engine.release(); await models.remove(f); }
        else { b.textContent = "Downloading…"; await engine.fetch(f, `the model for ${names}`); }
      } catch (e) { alert(e.message); }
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
const idle = () => !(live || fileJob) || (status("Stop transcribing first."), alert("Stop transcribing first."), false);
$("free-memory").onclick = () => { if (!idle()) return; engine.release(); alert("Model memory is free. The next recording loads the model again."); };
$("persist").onclick = async () => { if (!await navigator.storage.persist()) alert("The browser declined. Installing the app usually allows it."); showStorage(); };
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
async function route() {
  const [view, id] = location.hash.slice(1).split("/");
  if (view === "main") return;
  const name = ["history", "settings"].includes(view) ? view : "transcribe";
  for (const v of ["transcribe", "history", "settings"]) $(`view-${v}`).hidden = v !== name;
  document.querySelectorAll(".bar nav a").forEach(a => a.ariaCurrent = a.hash === `#${name}` ? "page" : null);
  if (name === "history") {
    $("detail").hidden = !id; $("history-list-view").hidden = !!id;
    await (id ? showDetail(id) : showHistory());
  }
  if (name === "settings") { fillSettings(); await listMicrophones(); await showStorage(); }
}
addEventListener("hashchange", route);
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
  document.querySelectorAll("[data-computer]").forEach(e => { e.hidden = true; });
  $("source-hint").textContent = "To transcribe computer audio, use Chrome or Edge on a computer.";
} else {
  const hint = () => {
    const v = document.querySelector('input[name="source"]:checked').value;
    $("source-hint").textContent = v === "mic" ? "" : "In the picker, choose a tab or screen and turn on “Share audio”. Use headphones if you choose Both. Tell people before you transcribe them.";
  };
  document.querySelectorAll('input[name="source"]').forEach(r => r.onchange = () => { update({ source: r.value }); hint(); });
  const saved = document.querySelector(`input[name="source"][value="${settings.source}"]`);
  if (saved) saved.checked = true;
  hint();
}
const asked = new URLSearchParams(location.search).get("lang");
if (asked && byCode(asked)) update({ language: asked });

let installPrompt;
addEventListener("beforeinstallprompt", e => { e.preventDefault(); installPrompt = e; $("install").hidden = false; });
$("install").onclick = async () => {
  if (installPrompt) { installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; $("install").hidden = true; }
  else alert("In Safari, open the Share menu and choose Add to Home Screen.");
};
if (/iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone) $("install").hidden = false;

applyLook();
setControls();
route();
if (!window.WebAssembly || !window.AudioWorkletNode || !window.DecompressionStream) status("This browser is too old to run the speech engine. Update it, or use a current Chrome, Edge, Firefox or Safari.");
if ("serviceWorker" in navigator && window.isSecureContext) {
  navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
    // the first visit reloads once so the service worker can enable multi-threading
    try {
      if (!self.crossOriginIsolated && !sessionStorage.getItem("speechtotext.reloaded") && !live && !fileJob) { sessionStorage.setItem("speechtotext.reloaded", "1"); location.reload(); }
    } catch { /* storage blocked: stay on one thread */ }
  }).catch(e => console.warn("service worker:", e));
}
