// Language models live in this repo. The browser tries this site, then this GitHub repo, then Hugging Face.
import { MODEL_BASE, GITHUB_MODELS, FILES } from "./manifest.js";
const CACHE = "speechtotext-models-v1";
const fileName = key => FILES[key].path.replace(/^models\//, "");
const cacheId = key => key.endsWith(".wasm")
  ? new URL("../engine/" + key, import.meta.url).href
  : new URL("../models/" + fileName(key), import.meta.url).href;
const sources = key => {
  if (key.endsWith(".wasm")) return [cacheId(key)];
  const urls = [cacheId(key)];
  if (GITHUB_MODELS) urls.push(GITHUB_MODELS + fileName(key));
  urls.push(MODEL_BASE + FILES[key].path);
  return urls;
};

async function sha256(buf) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map(b => b.toString(16).padStart(2, "0")).join("");
}
async function gunzip(buf) {
  const head = new Uint8Array(buf, 0, 2);
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buf;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
async function fetchVerified(key, onProgress) {
  let last = "Download failed. Check your connection and try again.";
  for (const href of sources(key)) {
    try {
      const res = await fetch(href);
      if (!res.ok) { last = `Download failed (${res.status}). Check your connection and try again.`; continue; }
      const reader = res.body.getReader(), parts = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        got += value.length;
        onProgress(got, FILES[key].size);
      }
      const buf = await new Blob(parts).arrayBuffer();
      if (await sha256(buf) !== FILES[key].sha256) { last = "The downloaded file did not match its checksum. Try again."; continue; }
      return buf;
    } catch (err) { last = err instanceof TypeError ? "Download failed. Check your connection and try again." : err.message || last; }
  }
  throw new Error(last);
}
export async function download(key, onProgress = () => {}) {
  const cache = await caches.open(CACHE);
  if (await cache.match(cacheId(key))) return false;
  const buf = await fetchVerified(key, onProgress);
  try { await cache.put(cacheId(key), new Response(buf)); }
  catch { throw new Error("There is not enough storage to save this model. Delete a model in Settings and try again."); }
  return true;
}
/** The file's bytes, unpacked; downloads it first if needed. */
export async function get(key, onProgress) {
  await download(key, onProgress);
  const res = await (await caches.open(CACHE)).match(cacheId(key));
  return gunzip(await res.arrayBuffer());
}
export async function stored() {
  const cache = await caches.open(CACHE);
  const urls = new Set((await cache.keys()).map(r => r.url));
  return Object.keys(FILES).filter(k => urls.has(cacheId(k)));
}
export async function remove(key) { await (await caches.open(CACHE)).delete(cacheId(key)); }
export async function removeAll() {
  await caches.delete(CACHE);
  await caches.delete("offlinespeech-models-v1");
  await caches.delete("bollikh-models-v1");
}
export { FILES };
