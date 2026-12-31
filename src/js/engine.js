// Main-thread side of the workers: loading, memory limits, recovery, language detection.
import { get, FILES } from "./downloads.js";

export function threadCount(setting) {
  if (!self.crossOriginIsolated) return 1;
  const cores = navigator.hardwareConcurrency || 1;
  return setting === "auto" ? Math.min(4, Math.max(1, cores - (cores > 2 ? 1 : 0))) : Math.min(cores, +setting);
}

export class Engine {
  constructor({ onEvents, onProgress, onFailure, onDownload }) {
    Object.assign(this, { onEvents, onProgress, onFailure, onDownload });
    this.worker = null; this.lid = null; this.loaded = []; this.pending = new Map(); this.seq = 0; this.safeMode = false; this.threads = 1; this.booting = null; this.generation = 0;
  }
  fetch(key, label) {
    return get(key, (got, total) => this.onDownload(label, got, total)).finally(() => this.onDownload(null));
  }
  /** The relaxed-SIMD build where the browser accepts it, else the plain one. */
  async wasm(name) {
    if (!this.plainWasm) {
      const fast = await this.fetch(`${name}-relaxed.wasm`, "the engine");
      if (WebAssembly.validate(fast)) return fast;
      this.plainWasm = true;
    }
    return this.fetch(`${name}.wasm`, "the engine");
  }
  call(type, data = {}, transfer = []) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ type, id, ...data }, transfer);
    });
  }
  /** Starts the worker once, even if two callers ask at the same time. */
  boot(threadSetting) {
    if (this.worker) return this.booting;
    return this.booting ||= this.startWorker(threadSetting).catch(err => { this.booting = null; throw err; });
  }
  async startWorker(threadSetting) {
    const generation = this.generation;
    const threads = this.safeMode ? 1 : threadCount(threadSetting);
    const [wasm, mt, vad, para] = await Promise.all([
      this.wasm("tinyasr"),
      threads > 1 ? this.wasm("tinyasr-mt") : null,
      this.fetch("silero_vad.onnx", "the voice detector"),
      this.fetch("tinypar.tpar", "the paragraph helper"),
    ]);
    if (generation !== this.generation) throw Object.assign(new Error("stopped"), { released: true });
    this.worker = new Worker(new URL("./asr-worker.js", import.meta.url), { type: "module" });
    this.worker.onmessage = ({ data: m }) => {
      if (m.type === "events") return this.onEvents(m.events, m.samples || 0, !!m.newBlock);
      if (m.type === "progress") return this.onProgress(m.done);
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (m.type === "error") {
        if (p) p.reject(new Error(m.message));
        else this.fail(m.message); // the audio path: the engine is no longer usable
      } else p?.resolve(m);
    };
    this.worker.onerror = e => { e.preventDefault(); this.fail(e.message || "the engine stopped"); };
    const r = await this.call("init", { wasm, mt, vad, para, threads }, [wasm, mt, vad, para].filter(Boolean));
    this.threads = r.threads;
  }
  fail(message) {
    this.safeMode = true; // next start uses one thread, which needs less memory
    this.release(message);
    this.onFailure(message);
  }
  /** Frees every loaded model by ending the workers. */
  release(reason = "stopped") {
    this.worker?.terminate(); this.worker = null; this.loaded = []; this.booting = null; this.generation++;
    this.lid?.terminate(); this.lid = null;
    for (const p of this.pending.values()) p.reject(Object.assign(new Error(reason), { released: true }));
    this.pending.clear();
  }
  async load(file, label, { keep, threads }) {
    // With room for one model, a fresh worker gives the old model's memory back to the system.
    if (keep === 1 && this.loaded.length && !this.loaded.includes(file)) this.release("switching model");
    await this.boot(threads);
    if (this.loaded.includes(file)) return;
    const buf = await this.fetch(file, label);
    try {
      this.loaded = (await this.call("load", { file, buf, keep }, [buf])).loaded;
    } catch (err) {
      if (err.released) throw err; // cancelled on purpose
      this.fail(err.message);
      throw new Error("The model did not fit in memory. Close other tabs and try again.");
    }
  }
  start(opts) { return this.call("start", opts); }
  stop() { return this.worker ? this.call("stop") : Promise.resolve({ events: [] }); }
  replay(opts, chunks) { return this.call("replay", { ...opts, chunks }); }
  transcribe(opts, pcm) { return this.call("file", { ...opts, pcm }, [pcm.buffer]); }
  push(pcm) { this.worker?.postMessage({ type: "audio", pcm }, [pcm.buffer]); }
  lighter() { this.worker?.postMessage({ type: "lighter" }); }

  lidCall(data, transfer = []) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const onMessage = ({ data: m }) => {
        if (m.id !== id) return;
        this.lid.removeEventListener("message", onMessage);
        m.error ? reject(new Error(m.error)) : resolve(m);
      };
      this.lid.addEventListener("message", onMessage);
      this.lid.postMessage({ id, ...data }, transfer);
    });
  }
  async detect(pcm) {
    if (!this.lid) {
      const [wasm, model] = await Promise.all([this.wasm("tinyasr"), this.fetch("tinylid.bin", "the language detector")]);
      this.lid = new Worker(new URL("./lid-worker.js", import.meta.url), { type: "module" });
      this.lidReady = this.lidCall({ type: "init", wasm, model }, [wasm, model]);
    }
    await this.lidReady;
    return (await this.lidCall({ type: "predict", pcm }, [pcm.buffer])).top;
  }
}
export { FILES };
