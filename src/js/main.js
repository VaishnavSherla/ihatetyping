// Start-up and navigation. Each screen lives in its own module.
import { track } from "./track.js";
import { stored } from "./downloads.js";
import { byCode } from "./languages.js";
import { initRecord, updatePill, activeId } from "./record.js";
import { initLibrary, showLibrary, stopSelecting } from "./library.js";
import { initDetail, openDetail, closeDetail } from "./detail.js";
import { initSettings, showSettings } from "./preferences.js";
import { $, state, update, applyLook, toast, hideToast, runUndo, flushAll, commitDelete } from "./ui.js";

const homeTitle = document.title;
// a reload must open at the top, not where the page had been nudged to
history.scrollRestoration = "manual";
scrollTo(0, 0);
const TITLES = { history: "Recordings", detail: "Recording", settings: "Settings" };
const DEPTH = { record: 0, history: 1, detail: 2, settings: 3 };
const HEADING = { record: "h-record", history: "h-history", settings: "h-settings" };

function parse() {
  const [name, id] = location.hash.slice(1).split("/");
  if (name === "history") return id ? { view: "detail", id } : { view: "history" };
  return { view: name === "settings" || name === "about" ? "settings" : "record" };
}
let current = null;
function show({ view, id }, first) {
  const changed = current !== view;
  current = view;
  document.body.dataset.view = view;
  const tab = view === "detail" ? "history" : view;
  document.querySelectorAll("[data-tab]").forEach(a => a.ariaCurrent = a.dataset.tab === tab ? "page" : null);
  document.title = TITLES[view] ? `${TITLES[view]} · iHateTyping` : homeTitle;
  if (view !== "history") stopSelecting();
  if (view === "detail") openDetail(id); else closeDetail();
  if (view === "settings") showSettings();
  showLibrary();
  updatePill();
  if (!first && changed) $(HEADING[view])?.focus({ preventScroll: true });
}
function route(first) {
  if (location.hash === "#main") return $("main").focus();
  const next = parse();
  document.querySelectorAll("dialog[open]").forEach(d => d.close("no"));
  document.documentElement.dataset.dir = DEPTH[next.view] < DEPTH[current] ? "back" : "forward";
  if (first !== true && next.view !== current && document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) document.startViewTransition(() => show(next));
  else show(next, first === true);
}

applyLook();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyLook);
const asked = new URLSearchParams(location.search).get("lang");
if (asked && byCode(asked)) update({ language: asked });
initRecord(stored);
initLibrary();
initDetail();
initSettings();
$("undo").onclick = runUndo;
$("toast").addEventListener("click", e => { if (!e.target.closest("#undo")) hideToast(); }); // tap a note to dismiss it
$("feedback").addEventListener("click", () => track("feedback"));
$("status").addEventListener("click", () => { $("status").textContent = ""; });
addEventListener("appinstalled", () => track("app-installed"));
addEventListener("hashchange", route);
document.querySelector(".skip").addEventListener("click", e => { e.preventDefault(); $("main").focus(); });
// edits still waiting to be written are saved when the page is hidden or closed
addEventListener("pagehide", () => { flushAll(); commitDelete(); });
addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushAll(); });
route(true);

// ---------- install ----------
let installPrompt;
const installed = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone;
function showInstall() {
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  $("install").hidden = installed() || !(installPrompt || ios);
}
addEventListener("beforeinstallprompt", e => { e.preventDefault(); installPrompt = e; showInstall(); });
$("install").onclick = async () => {
  if (installPrompt) { installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; showInstall(); }
  else toast("Tap Share, then Add to Home Screen.", null, 4500);
};
showInstall();

// an installed app has no browser toolbar, so it gets its own reload, which also picks up a new version
$("reload").onclick = async () => {
  if (activeId()) return toast("Stop recording first.");
  $("reload").classList.add("spin");
  await flushAll(); await commitDelete();
  await navigator.serviceWorker?.getRegistration().then(r => r?.update()).catch(() => {});
  location.reload();
};

if (!window.WebAssembly || !window.AudioWorkletNode || !window.DecompressionStream) $("status").textContent = "This browser is too old to run the speech engine. Update it, or use a current Chrome, Edge, Firefox or Safari.";
if ("serviceWorker" in navigator && window.isSecureContext) {
  // a new version took over: reload once so the page and its files match, unless a transcription is running
  let updating = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (updating && !activeId()) { updating = false; location.reload(); } });
  navigator.serviceWorker.register("sw.js").then(() => navigator.serviceWorker.ready).then(() => {
    // the first visit reloads once so the service worker can enable multi-threading
    try {
      if (!self.crossOriginIsolated && !sessionStorage.getItem("speechtotext.reloaded") && !activeId()) { sessionStorage.setItem("speechtotext.reloaded", "1"); location.reload(); }
    } catch { /* storage blocked: stay on one thread */ }
  }).catch(e => console.warn("service worker:", e));
}
