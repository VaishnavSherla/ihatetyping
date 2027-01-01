// Small shared helpers: DOM, messages, dialogs, settings and saving.
import { loadSettings, saveSettings } from "./settings.js";
import * as store from "./store.js";
import { byCode } from "./languages.js";
import { cleanPath } from "./folders.js";

export const $ = id => document.getElementById(id);
export const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };
export const mb = n => `${(n / 1e6).toFixed(1)}\u00a0MB`;
export const langLabel = code => code === "auto" ? "Detect language" : byCode(code)?.name || code;

export const state = { settings: loadSettings() };
export function update(patch) {
  state.settings = { ...state.settings, ...patch };
  saveSettings(state.settings);
  applyLook();
  emit("settings");
}
export function applyLook() {
  const root = document.documentElement, { theme, textSize } = state.settings;
  if (theme === "system") delete root.dataset.theme; else root.dataset.theme = theme;
  root.dataset.size = textSize;
  const dark = theme === "dark" || (theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach(m => { m.content = dark ? "#000000" : "#ffffff"; });
}

export const emit = (name, detail) => dispatchEvent(new CustomEvent("app:" + name, { detail }));
export const on = (name, fn) => addEventListener("app:" + name, e => fn(e.detail));

let toastTimer, undoAction;
export function toast(text, undo, ms = undo ? 8000 : 4000) {
  clearTimeout(toastTimer);
  undoAction = undo;
  $("toast-text").textContent = text;
  $("undo").hidden = !undo;
  $("toast").classList.add("open");
  toastTimer = setTimeout(hideToast, ms);
}
export function hideToast() { clearTimeout(toastTimer); undoAction = null; $("toast").classList.remove("open"); }
export function runUndo() { const run = undoAction; hideToast(); run?.(); }

export function confirmAction(title, body, yes) {
  const d = $("confirm");
  $("confirm-title").textContent = title; $("confirm-body").textContent = body; $("confirm-yes").textContent = yes;
  d.returnValue = "no";
  d.showModal();
  return new Promise(r => d.addEventListener("close", () => r(d.returnValue === "yes"), { once: true }));
}

/** Asks which folder. Resolves to a tidy path ("" means no folder), or null if cancelled. */
export function pickFolder(current, paths) {
  const d = $("folder-dialog"), input = $("folder-name");
  input.value = current;
  let result = null;
  const done = value => { result = cleanPath(value); d.close(); };
  $("folder-list").replaceChildren(...["", ...paths].filter(p => p || current).map(p => {
    const b = el("button", { type: "button", className: "btn", textContent: p || "No folder" });
    b.onclick = () => done(p);
    return b;
  }));
  $("folder-form").onsubmit = e => { e.preventDefault(); done(input.value); };
  $("folder-close").onclick = () => d.close();
  d.showModal();
  return new Promise(r => d.addEventListener("close", () => r(result), { once: true }));
}

export function saveFile(name, data, type) {
  const a = el("a", { href: URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export const fileName = s => (s.title || "transcript").replace(/[^\p{L}\p{M}\p{N} _-]+/gu, "").trim().slice(0, 60) || "transcript";
export const backup = sessions => JSON.stringify({ app: "speechtotext", version: 1, sessions });

export async function copy(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    navigator.vibrate?.(12);
    if (!button) return toast("Copied");
    button.textContent = "Copied";
    clearTimeout(button.reset);
    button.reset = setTimeout(() => { button.textContent = "Copy"; }, 1500);
  }
  catch { toast("Copy was blocked. Select the text and copy it instead."); }
}

export const storageFull = () => toast("Storage is full, so this was not saved. Delete old recordings or models in Settings.", null, 8000);
const pendingSaves = new Map(); // id -> { session, timer }
/** Saves within 600 ms of a change, even while changes keep coming. Each recording has its own timer. */
export function autosave(session) {
  const entry = pendingSaves.get(session.id);
  if (entry) return void (entry.session = session);
  emit("saving", session.id);
  pendingSaves.set(session.id, { session, timer: setTimeout(() => flush(session.id), 600) });
}
export function flush(id) {
  const entry = pendingSaves.get(id);
  if (!entry) return Promise.resolve();
  clearTimeout(entry.timer);
  pendingSaves.delete(id);
  return store.save(entry.session).then(() => { emit("sessions"); emit("saved", id); }, storageFull);
}
export const flushAll = () => Promise.all([...pendingSaves.keys()].map(flush));
export function forget(id) { clearTimeout(pendingSaves.get(id)?.timer); pendingSaves.delete(id); }

// ---------- delete with undo ----------
export let pendingDelete = null;
export async function commitDelete() {
  if (!pendingDelete) return;
  const { id, timer } = pendingDelete;
  clearTimeout(timer); pendingDelete = null;
  await store.remove(id);
}
export async function deleteSoon(id, onUndo) {
  await commitDelete();
  forget(id);
  pendingDelete = { id, timer: setTimeout(commitDelete, 8000) };
  emit("sessions");
  toast("Recording deleted", () => {
    clearTimeout(pendingDelete?.timer); pendingDelete = null;
    emit("sessions");
    onUndo?.();
  });
}
