// Recognition worker. Holds the models and at most one live session. Terminating this worker is how memory is freed:
// WebAssembly memory never shrinks.
import { instantiate } from "./wasm-host.js";

let x, memory, threads, vad, para;
const models = new Map(); // file -> pointer, least recently used first
let session = 0, current = null;

const bytes = () => new Uint8Array(memory.buffer);
const str = p => { if (!p) return ""; const m = bytes(); let e = p; while (m[e]) e++; return new TextDecoder().decode(m.slice(p, e)); };
function withBytes(data, fn) {
  const p = x.tinyasr_alloc(data.length);
  if (!p) throw new Error("out of memory");
  bytes().set(data, p);
  try { return fn(p, data.length); } finally { x.tinyasr_dealloc(p, data.length); }
}
function withPcm(a, fn) {
  const p = x.tinyasr_alloc(a.length * 4);
  if (!p) throw new Error("out of memory");
  new Float32Array(memory.buffer, p, a.length).set(a);
  try { return fn(p); } finally { x.tinyasr_dealloc(p, a.length * 4); }
}
function withErr(fn) {
  const err = x.tinyasr_alloc(512);
  bytes()[err] = 0;
  try {
    const result = fn(err, 512);
    if (!result) throw new Error(str(err) || "the engine could not start");
    return result;
  } finally { x.tinyasr_dealloc(err, 512); }
}
const cstr = (s, fn) => withBytes(new TextEncoder().encode(s + "\0"), fn);

function load(file, data, keep) {
  if (models.has(file)) { const m = models.get(file); models.delete(file); models.set(file, m); return; }
  while (models.size >= keep) {
    const [old, ptr] = models.entries().next().value;
    x.tinyasr_free(ptr);
    models.delete(old);
  }
  const m = withBytes(data, (a, an) => withBytes(vad, (v, vn) => withErr((e, en) => x.tinyasr_load(a, an, v, vn, e, en))));
  if (para) withBytes(para, (p, pn) => { const e = x.tinyasr_alloc(256); x.tinyasr_set_para(m, p, pn, e, 256); x.tinyasr_dealloc(e, 256); });
  if (threads > 1) x.tinyasr_set_parallel_for(m, x.tinyasr_web_parallel_for(), 0, threads);
  models.set(file, m);
}
function open({ file, lang, beam, lighter }) {
  current = { file, lang, beam, lighter };
  session = cstr(lang, l => withErr((e, n) => x.tinyasr_session_new(models.get(file), l, x.tinyasr_clock(), beam, lighter ? 1 : 0, e, n)));
}
function close() {
  if (!session) return [];
  const events = JSON.parse(str(x.tinyasr_session_finish(session)) || "[]");
  x.tinyasr_session_free(session);
  session = 0;
  return events;
}
const push = chunk => JSON.parse(str(withPcm(chunk, p => x.tinyasr_session_push(session, p, chunk.length))) || "[]");

const handlers = {
  async init(m) {
    ({ ex: x, memory, threads } = await instantiate(m));
    vad = new Uint8Array(m.vad);
    para = m.para ? new Uint8Array(m.para) : null;
    return { threads };
  },
  load(m) { load(m.file, new Uint8Array(m.buf), m.keep); return { loaded: [...models.keys()] }; },
  start(m) { close(); open(m); return {}; },
  stop() { return { events: close() }; },
  // the language changed: drop the session without keeping its words and replay the recent audio into a new one
  replay(m) {
    if (session) { x.tinyasr_session_free(session); session = 0; }
    open(m);
    const events = [];
    for (const c of m.chunks) events.push(...push(c));
    return { events };
  },
  async file(m) {
    close();
    const f = cstr(m.lang, l => withErr((e, n) => x.tinyasr_file_new(models.get(m.file), l, m.beam, e, n)));
    const total = m.pcm.length / 16000;
    const drain = () => {
      for (let r; (r = x.tinyasr_file_next(f));) self.postMessage({ type: "events", events: [{ type: "commit", words: JSON.parse(str(r)) }] });
    };
    for (let off = 0; off < m.pcm.length; off += 80000) {
      const chunk = m.pcm.subarray(off, Math.min(off + 80000, m.pcm.length));
      withPcm(chunk, p => x.tinyasr_file_push(f, p, chunk.length));
      drain();
      self.postMessage({ type: "progress", done: total ? Math.min(1, x.tinyasr_file_position(f) / total) : 1 });
    }
    x.tinyasr_file_finish(f);
    drain();
    x.tinyasr_file_free(f);
    return {};
  },
};

self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === "audio") {
      if (session) self.postMessage({ type: "events", events: push(m.pcm), samples: m.pcm.length });
      else self.postMessage({ type: "events", events: [], samples: m.pcm.length });
    } else if (m.type === "lighter") {
      if (session && !current.lighter) {
        self.postMessage({ type: "events", events: close(), newBlock: true });
        open({ ...current, lighter: true });
      }
    } else {
      self.postMessage({ type: "reply", id: m.id, ...(await handlers[m.type](m)) });
    }
  } catch (err) {
    self.postMessage({ type: "error", id: m.id, message: String(err?.message || err) });
  }
};
