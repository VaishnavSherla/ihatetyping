// The recording screen: live microphone / computer audio, opening files, and choosing the language.
import { Engine, FILES } from "./engine.js";
import * as store from "./store.js";
import { startCapture, canCaptureComputer } from "./capture.js";
import { LANGUAGES, SUGGESTED, byCode, modelFile, fromDetector, search } from "./languages.js";
import * as T from "./text.js";
import { track } from "./track.js";
import { cuesOf, spliceCues, spliceAudio } from "./edit.js";
import { liveWave } from "./wave.js";
import { $, el, mb, state, update, on, emit, toast, langLabel, autosave, flush, flushAll, forget, storageFull } from "./ui.js";

const RATE = 16000, MAX_FILE = 500e6, AUDIO_CHUNK = RATE * 10;
let job = null; // the recording or file being transcribed
export const activeId = () => job?.session.id;
export const isBusy = () => !!job;
let wave;

let fade;
const status = (text, ms) => {
  clearTimeout(fade);
  $("status").textContent = text;
  $("status").classList.toggle("dismissible", !!ms); // messages that end something get a ✕
  if (ms) fade = setTimeout(() => { if ($("status").textContent === text) $("status").textContent = ""; }, ms); // old errors clear themselves
};

export const engine = new Engine({
  onEvents: (events, samples, newBlock) => job?.receive?.(events, samples, newBlock),
  onProgress: done => job?.progress?.(done),
  onFailure: message => {
    console.error(message);
    track("error-engine");
    toast("The speech engine stopped, probably out of memory. Close other tabs and start again.", null, 10000);
    job?.fail?.();
  },
  onDownload: (label, got, total) => {
    $("download").hidden = !label;
    if (label) {
      $("download-text").textContent = `Downloading ${label}: ${mb(got)} of ${mb(total)}`;
      $("download-bar").value = got / total;
    }
  },
});

const LABELS = { idle: "Record", starting: "Cancel", recording: "Stop recording", paused: "Stop recording", finishing: "Saving", file: "Record" };
/** A short tap on phones that support vibration (iPhone browsers do not). */
const buzz = () => navigator.userActivation?.hasBeenActive && navigator.vibrate?.(12);
function setState(name) {
  if (document.body.dataset.rec !== name && (name === "recording" || name === "paused" || name === "finishing")) buzz();
  document.body.dataset.rec = name;
  $("start").ariaLabel = LABELS[name];
  $("start").title = `${LABELS[name]} (Space)`;
  $("start").disabled = name === "finishing";
  $("pause").hidden = !(name === "recording" || name === "paused");
  $("pause").textContent = name === "paused" ? "Resume" : "Pause";
  $("cancel-file").hidden = name !== "file";
  if (name !== "recording") $("start").style.setProperty("--level", 0);
  if (name === "idle") { $("quiet").hidden = true; $("download").hidden = true; }
  updatePill();
  emit("recording");
}
export function updatePill() {
  const view = document.body.dataset.view, away = view !== "record", pill = $("live-bar");
  pill.hidden = !(job && away);
  if (job) pill.textContent = job.kind === "file" ? "Transcribing" : job.paused ? "Paused" : `Recording ${T.clock(job.session.duration).replace(/^00:/, "")}`;
}

// ---------- transcript ----------
const newSession = (source, lang) => ({ id: crypto.randomUUID(), title: "", created: Date.now(), lang, source, duration: 0, blocks: [[]] });
function render(session, open = [], tail = []) {
  const box = $("rec-body"), atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 60;
  const parts = session.blocks.map(b => T.wordsToText(b).trim());
  const openText = T.wordsToText([...open, ...tail]);
  $("transcript").replaceChildren(...parts.map((text, i) => {
    const p = el("p", { dir: "auto", textContent: text });
    if (i === parts.length - 1 && openText) p.append(el("span", { className: "open", textContent: (text ? " " : "") + openText }));
    return p;
  }).filter(p => p.textContent));
  if (atEnd) box.scrollTop = box.scrollHeight;
}
const clearTranscript = () => { $("transcript").replaceChildren(); $("elapsed").textContent = T.clock(0); wave.reset(); };
const shift = (words, by) => words.map(w => ({ ...w, start: (w.start || 0) + by, end: (w.end || 0) + by }));
const hasWords = s => s.blocks.some(b => b.length);
const titleFor = session => T.blocksToText(session.blocks).split(/\s+/).slice(0, 8).join(" ") || "New recording";

/** Saves a finished recording and shows it. */
async function finishSession(session, message) {
  track(hasWords(session) ? "recording-saved" : "no-words");
  session.title ||= titleFor(session);
  forget(session.id);
  await store.save(session).catch(storageFull);
  emit("sessions");
  clearTranscript();
  status("");
  if (document.body.dataset.view === "record") location.hash = `history/${session.id}`;
  else message ||= "Saved to Recordings.";
  if (message) toast(message, null, 6000);
}

/** Puts a finished take into its recording, with Undo. Returns false if that recording no longer exists. */
async function applyTake(take, part) {
  await flushAll();
  const target = await store.load(take.id);
  if (!target) return false;
  const sound = await store.audio(take.id), before = structuredClone(target);
  if (sound.length) await store.replaceAudio(take.id, spliceAudio(sound, await store.audio(part.id), Math.round(take.at * RATE)));
  target.cues = spliceCues(cuesOf(target), cuesOf(part), take.at, part.duration);
  target.blocks = [];
  delete target.edited;
  target.duration = Math.max(target.duration, take.at + part.duration);
  await store.save(target);
  await store.remove(part.id);
  const changed = () => { emit("sessions"); emit("removed", [take.id]); };
  clearTranscript();
  status("");
  changed();
  if (document.body.dataset.view === "record") location.hash = `history/${take.id}`;
  toast(take.replacing ? "Replaced" : "Added", async () => {
    await store.save(before);
    if (sound.length) await store.replaceAudio(take.id, sound);
    changed();
  });
  return true;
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
export const uiLanguage = () => {
  const { language } = state.settings;
  if (language && (language === "auto" || byCode(language))) return language;
  const n = (navigator.language || "en").slice(0, 2);
  return byCode(n) ? n : "en";
};
const engineOptions = () => ({ keep: +state.settings.keepModels, threads: state.settings.threads });

// ---------- live recording ----------
async function start(take, from = take?.source) {
  if (job) return;
  // computer audio is one tap; a resumed computer recording asks for it again
  const computer = (from === "computer" || from === "both") && canCaptureComputer();
  const source = !computer ? "mic" : state.settings.mixMic ? "both" : "computer";
  const chosen = take?.lang || uiLanguage();
  const fallback = (navigator.language || "en").slice(0, 2);
  const session = newSession(source, chosen === "auto" ? (byCode(fallback) ? fallback : "en") : chosen);
  // a take keeps sound only if the recording it goes into has sound
  const keepAudio = take ? take.hasAudio : state.settings.saveAudio;
  if (take) session.title = `Unsaved take for ${take.title}`; // only seen if the page closes mid-take
  const L = job = {
    kind: "live", session, ready: false, paused: false, switching: false, ending: false, detect: chosen === "auto",
    checks: [[2, 0.85], [5, 0.7], [12, 0.55]], nextLook: 0, captured: 0, sent: 0, done: 0, offset: 0, quiet: 0, extra: 0, lastPartial: "",
    ring: [], ringLength: 0, audio: [], audioLength: 0, seq: 0, writes: [], stopCapture: null, wake: null, op: Promise.resolve(),
  };
  // pause, resume, language switch and stop run one after another, never on top of each other
  const queue = fn => L.op = L.op.then(fn).catch(e => { console.warn(e); if (job === L && !e.released) status(e.message); });
  const opts = () => ({ file: modelFile(session.lang), lang: session.lang, beam: 1, lighter: state.settings.lighter });
  const load = () => engine.load(modelFile(session.lang), `the ${byCode(session.lang).name} model`, engineOptions());

  const flushAudio = () => {
    if (!L.audioLength) return;
    const pcm = T.toInt16(join(L.audio));
    L.audio = []; L.audioLength = 0;
    L.writes.push(store.saveAudio(session.id, L.seq++, pcm).catch(storageFull));
  };
  const begin = async () => {
    L.offset = session.duration;
    await engine.start(opts());
    L.sent = L.done = 0; L.quiet = 0; L.lighterSent = state.settings.lighter;
    L.ready = true;
    status(take ? (take.replacing ? `Replacing from ${T.clock(take.at).replace(/^00:/, "")}` : "Adding to the end")
      : L.detect ? `Listening and detecting the language (starting with ${byCode(session.lang).name})` : `Listening in ${byCode(session.lang).name}`);
  };

  L.receive = (events, samples, newBlock) => {
    L.done += samples || 0;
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
    if (events.length) {
      if (partial || events.some(e => e.type !== "eou")) render(session, open, tail);
      if (hasWords(session)) autosave(session);
    }
  };

  const pause = reason => queue(async () => {
    if (L.paused || !L.ready || job !== L) return;
    L.paused = true; L.ready = false;
    $("quiet").hidden = true;
    setState("paused");
    $("pause").disabled = true;
    status("Finishing the last words…");
    L.receive((await engine.stop()).events, 0);
    if (session.blocks.at(-1).length) session.blocks.push([]);
    flushAudio();
    render(session);
    status(reason);
    $("pause").disabled = false;
  });
  const resume = () => queue(async () => {
    if (!L.paused || job !== L || L.ending) return;
    $("pause").disabled = true;
    status("Getting ready…");
    try {
      await load();
      await begin();
      L.paused = false;
      navigator.vibrate?.(12);
      setState("recording");
    } finally { $("pause").disabled = false; }
  });
  L.togglePause = () => L.paused ? resume() : pause("Paused. Nothing is being transcribed.");

  async function switchLanguage(code, p) {
    L.switching = true; L.ready = false;
    session.lang = code;
    status(`Heard ${byCode(code).name} (${Math.round(p * 100)}% sure). Switching…`);
    try {
      await load();
      if (job !== L) return;
      const reply = engine.replay(opts(), L.ring.map(c => c.slice()));
      L.sent = L.done = 0; L.ready = true;
      const { events } = await reply;
      session.blocks.at(-1).length = 0;
      L.receive(events, 0);
      status(`Listening in ${byCode(code).name} (detected)`);
    } finally { L.switching = false; }
  }
  // checks count seconds of speech, not of recording, so leading silence doesn't use them up
  async function check() {
    if (L.checking || L.switching || !L.ready || !L.checks.length || L.ringLength < L.nextLook) return;
    L.nextLook = L.ringLength + RATE;
    const [seconds, sure] = L.checks[0];
    if (speechOnly(join(L.ring)).length < seconds * RATE) return;
    L.checking = true;
    L.checks.shift();
    try {
      const r = await identify(join(L.ring));
      if (r && r.p >= sure && job === L && !L.paused && !L.ending) {
        L.checks = [];
        if (r.code !== session.lang) await queue(() => switchLanguage(r.code, r.p));
        else status(`Listening in ${byCode(r.code).name} (detected)`);
      } else if (!L.checks.length && job === L && !L.paused) status(`Not sure of the language, so staying with ${byCode(session.lang).name}.`);
    } catch (e) { console.warn("language detection:", e); L.checks = []; }
    L.checking = false;
    if (!L.checks.length) { L.ring = []; L.ringLength = 0; }
  }

  const onChunk = pcm => {
    if (job !== L || L.ending) return;
    let peak = 0;
    for (const v of pcm) peak = Math.max(peak, Math.abs(v));
    if (L.paused || !(L.ready || L.switching)) return; // nothing is kept before the engine is ready
    wave.push(peak);
    $("start").style.setProperty("--level", Math.min(1, Math.sqrt(peak) * 1.4).toFixed(2));
    // say so at once if the microphone is delivering nothing
    if (peak > 0.02) { L.heard = true; if (L.deaf) { L.deaf = false; status(`Listening in ${byCode(session.lang).name}`); } }
    else if (!L.heard && !L.deaf && L.captured > RATE * 5) { L.deaf = true; status("No sound yet. Check that the right microphone is on and not muted."); }
    L.captured += pcm.length;
    session.duration += pcm.length / RATE;
    $("elapsed").textContent = T.clock((take?.at || 0) + session.duration);
    updatePill();
    if (keepAudio) { L.audio.push(pcm.slice()); L.audioLength += pcm.length; if (L.audioLength >= AUDIO_CHUNK) flushAudio(); }
    if (L.detect && L.checks.length && L.ringLength < RATE * 300) { L.ring.push(pcm.slice()); L.ringLength += pcm.length; }
    if (L.switching) return;
    L.sent += pcm.length; L.quiet += pcm.length;
    engine.push(pcm);
    if (L.detect) check();

    const lag = (L.sent - L.done) / RATE;
    if (lag > 4 && !L.lighterSent) { L.lighterSent = true; engine.lighter(); status("This device is falling behind, so lighter mode is on."); }
    if (lag > 45) pause("This device could not keep up, so recording paused. For long audio, record a file and open it here.");

    const { silenceSeconds } = state.settings;
    const q = T.silenceState(L.quiet, +silenceSeconds ? +silenceSeconds + L.extra : 0);
    $("quiet").hidden = q.state !== "warn";
    if (q.state === "warn") {
      const text = `No new words. Pausing in ${q.left} seconds.`;
      if ($("quiet-text").textContent !== text) $("quiet-text").textContent = text;
    }
    if (q.state === "expired") {
      L.quiet = 0;
      pause("Paused because it was quiet. Press Resume to continue.");
    }
  };

  const release = () => {
    L.stopCapture?.(); L.stopCapture = null;
    L.wake?.release().catch(() => {});
  };
  L.end = (message, failed) => {
    if (L.ending) return;
    L.ending = true;
    release(); // the microphone turns off as soon as Stop is pressed
    $("quiet").hidden = true;
    setState("finishing");
    status("Saving your recording…");
    queue(async () => {
      if (L.ready && !failed) {
        L.ready = false;
        try { L.receive((await engine.stop()).events, 0); } catch (e) { console.warn(e); }
      }
      flushAudio();
      await Promise.all(L.writes);
      session.blocks = session.blocks.filter(b => b.length);
      if (!session.blocks.length) session.blocks = [[]];
      job = null;
      setState("idle");
      if (take) {
        if (session.duration >= 1) {
          try { if (await applyTake(take, session)) { track("recording-saved"); return; } }
          catch (e) { console.warn(e); storageFull(); }
        } else { forget(session.id); await store.remove(session.id); clearTranscript(); status("Nothing was recorded.", 6000); return void (location.hash = `history/${take.id}`); }
        session.title = ""; // the recording is gone or could not be changed: keep the take on its own
      }
      if (hasWords(session) || session.duration > 3) await finishSession(session, hasWords(session) ? message : "No words were recognised. Check the language.");
      else { forget(session.id); await store.remove(session.id); emit("sessions"); clearTranscript(); status(message || "Nothing was recorded.", 6000); }
    });
  };
  L.fail = () => L.end(null, true);
  L.cancel = () => {
    release();
    job = null;
    setState("idle");
    status("");
    if (take) location.hash = `history/${take.id}`;
  };

  clearTranscript();
  setState("starting");
  status(source === "mic" ? "Allow the microphone if your browser asks." : "Choose a tab or screen, and turn on “Share audio”.");
  try {
    const stopCapture = await startCapture({ source, deviceId: state.settings.deviceId, cleanup: state.settings.cleanup, onChunk, onEnded: () => stop("The audio source was closed.") });
    if (job !== L) return stopCapture(); // cancelled while the browser was asking
    L.stopCapture = stopCapture;
    status("Getting ready. Wait to speak…");
    await load();
    if (job !== L) return;
    await begin();
    if (job !== L) return void engine.stop().catch(() => {});
    setState("recording");
    track(take ? "record-again" : source === "mic" ? "record-mic" : "record-computer");
    track(`language-${uiLanguage()}`);
    navigator.storage?.persist?.().catch(() => {}); // ask the browser not to evict the models
    navigator.wakeLock?.request("screen").then(w => { if (job === L && !L.ending) L.wake = w; else w.release(); }).catch(() => {});
    emit("microphone");
  } catch (err) {
    if (job !== L) return;
    release();
    job = null;
    setState("idle");
    status(err.message, 8000);
    track("error-start");
    if (take) { location.hash = `history/${take.id}`; toast(err.message, null, 6000); }
  }
}
function stop(message) {
  if (job?.kind !== "live") return;
  if (document.body.dataset.rec === "starting") return job.cancel();
  job.end(message);
}

/** Resume or replace: record into an existing recording from `at` seconds. */
export function startTake(take) {
  if (job) return toast("Finish the current recording first.");
  location.hash = "transcribe";
  start(take);
  $("elapsed").textContent = T.clock(take.at);
}

// ---------- files ----------
export async function transcribeFile(file) {
  if (!file) return;
  if (job) return toast("Finish the current transcription first.");
  if (document.body.dataset.view !== "record") location.hash = "transcribe";
  if (file.size > MAX_FILE) return status(`That file is ${mb(file.size)}. The limit is ${mb(MAX_FILE)}. Extract the audio or split it, then try again.`, 8000);
  track("file-open");
  const chosen = uiLanguage();
  const session = newSession("file", chosen === "auto" ? "en" : chosen);
  session.title = file.name;
  const keepAudio = state.settings.saveAudio;
  const F = job = {
    kind: "file", session, cancelled: false,
    receive: events => { for (const e of events) if (e.type === "commit") session.blocks[0].push(...e.words); render(session); if (hasWords(session)) autosave(session); },
    progress: done => { status(`Transcribing ${file.name}: ${Math.round(done * 100)}%`); $("download").hidden = false; $("download-text").textContent = `${Math.round(done * 100)}% transcribed`; $("download-bar").value = done; },
  };
  F.cancel = async () => {
    F.cancelled = true;
    job = null;
    engine.release("cancelled");
    setState("idle");
    clearTranscript();
    status("File cancelled.", 4000);
    forget(session.id);
    await store.remove(session.id);
    emit("sessions");
  };
  clearTranscript();
  setState("file");
  status(`Reading ${file.name}…`);
  try {
    let pcm;
    try {
      const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await file.arrayBuffer());
      pcm = new Float32Array(decoded.length);
      for (let c = 0; c < decoded.numberOfChannels; c++) decoded.getChannelData(c).forEach((v, i) => { pcm[i] += v / decoded.numberOfChannels; });
    } catch { throw new Error("This browser could not read that file. Try MP3, WAV, M4A or MP4."); }
    if (F.cancelled) return;
    session.duration = pcm.length / RATE;
    if (chosen === "auto") {
      status("Detecting the language…");
      const r = await identify(pcm.slice(0, RATE * 90));
      if (r) session.lang = r.code;
      if (F.cancelled) return;
    }
    if (keepAudio) for (let o = 0, seq = 0; o < pcm.length && !F.cancelled; o += AUDIO_CHUNK) await store.saveAudio(session.id, seq++, T.toInt16(pcm.subarray(o, o + AUDIO_CHUNK)));
    if (F.cancelled) return void await store.remove(session.id);
    const name = byCode(session.lang).name;
    await engine.load(modelFile(session.lang), `the ${name} model`, engineOptions());
    if (F.cancelled) return;
    status(`Transcribing ${file.name} in ${name}…`);
    await engine.transcribe({ file: modelFile(session.lang), lang: session.lang, beam: state.settings.lighter ? 1 : 0 }, pcm);
    if (F.cancelled) return;
    job = null;
    setState("idle");
    await finishSession(session, hasWords(session) ? "" : "No speech was found. Check that the language matches the file.");
  } catch (err) {
    if (F.cancelled) return;
    job = null;
    setState("idle");
    if (hasWords(session)) await finishSession(session, "Transcription stopped early. The words so far were saved.");
    else { track("error-file"); status(err.message, 8000); await store.remove(session.id); }
  }
}

// ---------- language picker ----------
let have = [];
function fillLanguages() {
  const query = $("lang-search").value, current = uiLanguage(), list = $("lang-list");
  const item = l => {
    const file = modelFile(l.code);
    const b = el("button", { type: "button", value: l.code, ariaPressed: String(l.code === current) },
      el("span", { className: "name" }, l.name, el("small", { className: "native", textContent: l.native === l.name ? "" : `  ${l.native}`, lang: l.code })),
      el("small", { className: "weak", textContent: have.includes(file) ? "On device" : mb(FILES[file].size) }));
    return b;
  };
  const found = search(query);
  list.replaceChildren();
  if (!query.trim()) {
    list.append(el("button", { type: "button", value: "auto", ariaPressed: String(current === "auto") },
      el("span", { className: "name", textContent: "Detect language" }), el("small", { className: "weak", textContent: "Extra download" })),
      el("h3", { textContent: "Indian languages and English" }), ...SUGGESTED.map(byCode).map(item),
      el("h3", { textContent: "All other languages" }), ...LANGUAGES.filter(l => !SUGGESTED.includes(l.code)).sort((a, b) => a.name.localeCompare(b.name)).map(item));
  } else list.append(...found.map(item));
  if (!found.length) list.append(el("p", { className: "empty", textContent: "No language matches. Try its English name." }));
}

export function initRecord(storedModels) {
  wave = liveWave($("wave"));
  const label = () => { $("lang-button").textContent = langLabel(uiLanguage()); };
  on("settings", label); label();

  $("start").onclick = () => job ? stop() : start();
  // Space records and stops, unless a control or text field has the focus
  addEventListener("keydown", e => {
    if (e.code !== "Space" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || document.body.dataset.view !== "record") return;
    if (e.target.closest?.("button,a,input,select,textarea,summary,dialog")) return;
    e.preventDefault();
    if (!$("start").disabled) $("start").click();
  });
  $("pause").onclick = () => job?.togglePause?.();
  $("keep").onclick = () => { if (job) { job.quiet = 0; $("quiet").hidden = true; } };
  $("more").onclick = () => { if (job) { job.extra += 60; $("quiet").hidden = true; } };
  $("upload").onclick = () => $("file").click();
  $("file").onchange = () => { const f = $("file").files[0]; $("file").value = ""; transcribeFile(f); };
  $("cancel-file").onclick = () => job?.kind === "file" && job.cancel();

  $("lang-button").onclick = async () => {
    $("lang-search").value = "";
    fillLanguages();
    $("lang-dialog").showModal();
    have = await storedModels().catch(() => []);
    fillLanguages();
    $("lang-list").querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "center" });
    if (matchMedia("(pointer: fine)").matches) $("lang-search").focus();
  };
  $("lang-search").oninput = fillLanguages;
  $("lang-search").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); $("lang-list").querySelector("button")?.click(); } };
  $("lang-close").onclick = () => $("lang-dialog").close();
  $("lang-list").onclick = e => {
    const b = e.target.closest("button");
    if (!b) return;
    update({ language: b.value });
    $("lang-dialog").close();
  };

  // dragging a file anywhere on the page
  const hasFile = e => e.dataTransfer?.types.includes("Files");
  addEventListener("dragover", e => { if (hasFile(e)) { e.preventDefault(); $("drop").classList.add("over"); } });
  addEventListener("dragleave", e => { if (!e.relatedTarget) $("drop").classList.remove("over"); });
  addEventListener("drop", e => { if (hasFile(e)) { e.preventDefault(); $("drop").classList.remove("over"); transcribeFile(e.dataTransfer.files[0]); } });
  addEventListener("beforeunload", e => { if (job) e.preventDefault(); });

  if (!canCaptureComputer()) document.querySelectorAll("[data-computer]").forEach(e => e.remove());
  else $("computer").onclick = () => start(null, "computer");
  setState("idle");
}
