// Spoken-language identification (tinylid, part of the same WebAssembly). Lives only while auto-detect is in use.
import { instantiate } from "./wasm-host.js";
let x, memory, handle, count, languages = [];
self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === "init") {
      ({ ex: x, memory } = await instantiate({ wasm: m.wasm, threads: 1 }));
      const b = new Uint8Array(m.model), p = x.tinylid_alloc(b.length);
      new Uint8Array(memory.buffer).set(b, p);
      handle = x.tinylid_load(p, b.length);
      x.tinylid_dealloc(p, b.length);
      if (!handle) throw new Error("language detector failed to load");
      count = x.tinylid_num_languages(handle);
      for (let i = 0; i < count; i++) {
        let s = x.tinylid_language(handle, i);
        const u = new Uint8Array(memory.buffer);
        let e = s; while (u[e]) e++;
        languages.push(new TextDecoder().decode(u.slice(s, e)));
      }
      self.postMessage({ id: m.id });
    } else {
      const a = x.tinylid_alloc(m.pcm.length * 4), o = x.tinylid_alloc(count * 4);
      new Float32Array(memory.buffer, a, m.pcm.length).set(m.pcm);
      const rc = x.tinylid_predict(handle, a, m.pcm.length, 16000, 0, o);
      const probs = new Float32Array(memory.buffer, o, count).slice();
      x.tinylid_dealloc(a, m.pcm.length * 4);
      x.tinylid_dealloc(o, count * 4);
      const top = rc === 0 ? [...probs].map((p, i) => ({ code: languages[i], p })).sort((q, r) => r.p - q.p).slice(0, 5) : [];
      self.postMessage({ id: m.id, top });
    }
  } catch (err) { self.postMessage({ id: m.id, error: String(err?.message || err) }); }
};
