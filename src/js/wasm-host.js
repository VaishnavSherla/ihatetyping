// Instantiates the tinyasr WebAssembly inside a worker, single- or multi-threaded.
// Thread protocol adapted from the tinyasr web demo (Apache-2.0, github.com/dkaraush/tinyasr). Changed: helpers are
// separate worker files, and failures fall back to one thread.
const SPIN = 2000;

export async function instantiate({ wasm, mt, threads }) {
  const now = () => performance.now() / 1000;
  if (mt && threads > 1 && self.crossOriginIsolated && typeof SharedArrayBuffer === "function") {
    const helpers = [];
    try {
      const memory = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
      const ctl = new Int32Array(new SharedArrayBuffer(64)); // step, n, next task, helpers done, task, ctx
      let runTask;
      const parallel_for = (n, task, ctx) => {
        ctl[1] = n; ctl[4] = task; ctl[5] = ctx; Atomics.store(ctl, 2, 0); Atomics.store(ctl, 3, 0);
        Atomics.add(ctl, 0, 1); Atomics.notify(ctl, 0);
        for (;;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; runTask(task, ctx, i); }
        for (let k = 0, done; (done = Atomics.load(ctl, 3)) < helpers.length; k++) if (k > SPIN) Atomics.wait(ctl, 3, done, 1);
      };
      const module = await WebAssembly.compile(mt);
      const ex = (await WebAssembly.instantiate(module, { env: { memory, now, parallel_for } })).exports;
      runTask = ex.tinyasr_web_task;
      await Promise.all(Array.from({ length: threads - 1 }, () => new Promise((resolve, reject) => {
        const w = new Worker(new URL("./helper-worker.js", import.meta.url), { type: "module" });
        const timer = setTimeout(() => reject(new Error("helper startup timed out")), 10000);
        w.onmessage = () => { clearTimeout(timer); helpers.push(w); resolve(); };
        w.onerror = e => { clearTimeout(timer); e.preventDefault(); reject(new Error("helper failed to start")); };
        const stack = 1 << 20;
        w.postMessage({ module, memory, ctl, top: ex.tinyasr_alloc(stack) + stack, tls: ex.tinyasr_alloc(ex.__tls_size.value), spin: SPIN });
      })));
      return { ex, memory, threads };
    } catch (err) {
      helpers.forEach(w => w.terminate());
      console.warn("Using one thread:", err);
    }
  }
  const { instance } = await WebAssembly.instantiate(wasm, { env: { now } });
  return { ex: instance.exports, memory: instance.exports.memory, threads: 1 };
}
