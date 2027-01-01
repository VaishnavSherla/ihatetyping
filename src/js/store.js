// History and audio in IndexedDB. Nothing leaves the device.
const NAME = "offlinespeech";
let opening, handle; // handle: the open database, so a save can start without waiting
function db() {
  return opening ||= new Promise((resolve, reject) => {
    const r = indexedDB.open(NAME, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("sessions", { keyPath: "id" });
      r.result.createObjectStore("audio", { keyPath: ["id", "seq"] });
    };
    r.onsuccess = () => resolve(handle = r.result);
    r.onerror = () => { opening = null; reject(r.error); };
  });
}
async function run(store, mode, fn) {
  // no await when the database is already open: a write made while the page is closing must start at once
  const d = handle || await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, mode), req = fn(tx.objectStore(store));
    if (mode === "readwrite") tx.commit?.();
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
const range = id => IDBKeyRange.bound([id, 0], [id, Infinity]);
export const save = s => run("sessions", "readwrite", o => o.put(s));
export const load = id => run("sessions", "readonly", o => o.get(id));
export const list = async () => (await run("sessions", "readonly", o => o.getAll())).sort((a, b) => b.created - a.created);
export const saveAudio = (id, seq, pcm) => run("audio", "readwrite", o => o.put({ id, seq, pcm }));
/** Swaps all of a recording's sound in one transaction, so it is never left half written. */
export const replaceAudio = (id, chunks) => run("audio", "readwrite", o => { o.delete(range(id)); chunks.forEach((pcm, seq) => o.put({ id, seq, pcm })); });
export const audio = async id => (await run("audio", "readonly", o => o.getAll(range(id)))).map(r => r.pcm);
export const removeAudio = id => run("audio", "readwrite", o => o.delete(range(id)));
export const hasAudio = async id => (await run("audio", "readonly", o => o.count(range(id)))) > 0;
export const remove = async id => {
  await run("sessions", "readwrite", o => o.delete(id));
  await run("audio", "readwrite", o => o.delete(range(id)));
};
/** Bytes used by saved sound and by everything written down. */
export async function usage() {
  let audio = 0;
  await run("audio", "readonly", o => { o.openCursor().onsuccess = e => { const c = e.target.result; if (c) { audio += c.value.pcm.byteLength; c.continue(); } }; });
  const text = new Blob([JSON.stringify(await list())]).size;
  return { audio, text };
}
export async function wipe() {
  (await db()).close(); opening = handle = null;
  await new Promise(resolve => { const r = indexedDB.deleteDatabase(NAME); r.onsuccess = r.onerror = r.onblocked = resolve; });
  await new Promise(resolve => { const r = indexedDB.deleteDatabase("bollikh"); r.onsuccess = r.onerror = r.onblocked = resolve; });
}
