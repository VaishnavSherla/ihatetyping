// The list of saved recordings: search, select, bulk actions.
import * as store from "./store.js";
import * as T from "./text.js";
import { tree, folderPaths } from "./folders.js";
import { activeId, isBusy } from "./record.js";
import { initDragMove } from "./drag.js";
import { track } from "./track.js";
import { $, el, on, emit, confirmAction, saveFile, backup, commitDelete, pendingDelete, forget, hideToast, flushAll, pickFolder, toast, fileName } from "./ui.js";

let selecting = false, shown = [], run = 0;
const picked = new Set();
let anchor = null, dragged = false;
const closed = new Set(); // folders the person has folded away

const boxes = () => [...$("history-list").querySelectorAll("[role=checkbox]")];
function paint() {
  boxes().forEach(b => b.setAttribute("aria-checked", String(picked.has(b.dataset.id))));
  updateBulk();
}
/** Sets every row between two recordings, starting from what was selected before. */
function setRange(before, from, to, on) {
  const ids = boxes().map(b => b.dataset.id), a = ids.indexOf(from), b = ids.indexOf(to);
  if (a < 0 || b < 0) return;
  picked.clear();
  before.forEach(id => picked.add(id));
  ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(id => on ? picked.add(id) : picked.delete(id));
  paint();
}
function initDragSelect() {
  const list = $("history-list"), scroller = $("library-scroll");
  let drag = null, frame = 0;
  // follows the finger or mouse, and scrolls when it nears the top or bottom
  const follow = () => {
    if (!drag) return;
    const view = scroller.getBoundingClientRect();
    if (drag.y < view.top + 40) scroller.scrollTop -= 8;
    else if (drag.y > view.bottom - 40) scroller.scrollTop += 8;
    const y = Math.max(view.top + 2, Math.min(view.bottom - 2, drag.y));
    const row = document.elementFromPoint(view.left + view.width / 2, y)?.closest("[role=checkbox]");
    if (row && row.dataset.id !== drag.at) setRange(drag.before, drag.from, drag.at = row.dataset.id, drag.on);
    frame = requestAnimationFrame(follow);
  };
  list.addEventListener("pointerdown", e => {
    const row = e.target.closest(".pick")?.closest("[data-id]");
    if (!selecting || !row || e.button) return;
    e.preventDefault();
    list.setPointerCapture(e.pointerId);
    const id = row.dataset.id;
    drag = { from: id, at: id, on: !picked.has(id), before: new Set(picked), y: e.clientY };
    dragged = true;
    anchor = id;
    setRange(drag.before, id, id, drag.on);
    navigator.vibrate?.(8);
    frame = requestAnimationFrame(follow);
  });
  list.addEventListener("pointermove", e => { if (drag) drag.y = e.clientY; });
  const end = () => {
    if (!drag) return;
    drag = null;
    cancelAnimationFrame(frame);
    setTimeout(() => { dragged = false; }); // the click that follows a drag must not toggle again
  };
  list.addEventListener("pointerup", end);
  list.addEventListener("pointercancel", end);
}

function day(t) {
  const d = new Date(t), now = new Date(), ago = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
  return ago === 0 ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : ago === 1 ? "Yesterday"
    : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
const length = s => T.clock(s).replace(/^00:/, "");
// no sidebar until there is something to put in it; remembered, so the page does not jump on the next visit
function markSaved(any) {
  document.body.classList.toggle("no-saved", !any);
  try { localStorage.setItem("speechtotext.saved", any ? "1" : ""); } catch { }
}
try { if (localStorage.getItem("speechtotext.saved")) document.body.classList.remove("no-saved"); } catch { }

export async function showLibrary() {
  const mine = ++run;
  const query = $("history-search").value.trim().toLocaleLowerCase();
  const all = (await store.list()).filter(s => s.id !== pendingDelete?.id);
  if (mine !== run) return;
  markSaved(all.some(s => s.id !== activeId()));
  shown = all.filter(s => s.id !== activeId() && (!query || (s.title + " " + (s.folder || "") + " " + T.textOf(s)).toLocaleLowerCase().includes(query)));
  // nothing left: drop out of select mode and forget the old search
  if (!all.length) {
    $("history-search").value = "";
    if (selecting) return stopSelecting();
  }
  const open = location.hash.split("/")[1];
  const focused = document.activeElement?.closest("#history-list [data-id]")?.dataset.id;
  const live = isBusy();

  const row = s => {
    // recordings saved by the first version were named after their date, which the row already shows
    const name = /^Recording \d+[\/.-]\d+[\/.-]\d+, /.test(s.title) ? "New recording" : s.title || "Untitled recording";
    const body = el("span", { className: "grow" },
      el("span", { className: "name", textContent: name, dir: "auto" }),
      el("span", { className: "meta" }, el("span", { textContent: selecting && s.folder ? `${day(s.created)} · ${s.folder}` : day(s.created) }), el("span", { className: "num", textContent: length(s.duration) })));
    let item;
    if (selecting) {
      item = el("button", { type: "button", className: "item" }, el("span", { className: "pick", ariaHidden: "true" }), body);
      item.setAttribute("role", "checkbox");
      item.setAttribute("aria-checked", String(picked.has(s.id)));
      item.onclick = e => {
        if (dragged) return;
        if (e.shiftKey && anchor) return setRange(new Set(picked), anchor, s.id, true);
        picked.has(s.id) ? picked.delete(s.id) : picked.add(s.id);
        anchor = s.id;
        paint();
      };
    } else {
      item = el("a", { className: "item", href: `#history/${s.id}` }, body);
      if (s.id === open) item.ariaCurrent = "page";
    }
    item.dataset.id = s.id;
    return el("li", {}, item);
  };
  // folders only while browsing: searching and selecting use one flat list, so nothing is hidden from them
  const folderRow = (node, name) => {
    const box = el("details", { className: "folder", open: !closed.has(node.path) || open && node.items.some(s => s.id === open) },
      el("summary", {}, el("span", { textContent: name, dir: "auto" }), el("small", { textContent: node.count })),
      el("ul", { className: "list" }, ...level(node)));
    box.dataset.path = node.path;
    box.ontoggle = () => box.open ? closed.delete(node.path) : closed.add(node.path);
    return el("li", {}, box);
  };
  const level = node => [...[...node.folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => folderRow(child, name)), ...node.items.map(row)];
  const rows = query || selecting ? shown.map(row) : level(tree(shown));
  if (live && !selecting) rows.unshift(el("li", {}, el("a", { className: "item", href: "#transcribe" },
    el("span", { className: "grow" }, el("span", { className: "name", textContent: "In progress" }), el("span", { className: "meta live", textContent: "Tap to return" })))));
  $("history-skeleton").hidden = true;
  $("history-list").replaceChildren(...rows);
  if (focused) $("history-list").querySelector(`[data-id="${focused}"]`)?.focus();

  $("history-empty").hidden = !!rows.length;
  $("history-empty").textContent = query ? "Nothing matches that search." : "Your recordings will appear here.";
  $("select").hidden = !shown.length && !selecting;
  $("history-search").hidden = all.length < 6 && !query;
  updateBulk();
}
const chosen = () => shown.filter(s => picked.has(s.id)); // only rows on screen, so a search never deletes hidden ones
function updateBulk() {
  const n = chosen().length;
  $("bulk").hidden = !selecting;
  $("picked-count").textContent = `${n} selected`;
  $("select-all").textContent = shown.length && n === shown.length ? "Deselect all" : "Select all";
  for (const id of ["bulk-delete", "bulk-audio", "bulk-folder", "bulk-export"]) $(id).disabled = !n;
}
export function stopSelecting() {
  if (!selecting) return;
  selecting = false; picked.clear();
  $("select").textContent = "Select"; $("select").ariaPressed = "false";
  showLibrary();
}
async function bulk(title, body, yes, action) {
  const rows = chosen();
  if (!rows.length || !await confirmAction(`${title} (${rows.length})?`, body, yes)) return;
  await commitDelete();
  hideToast(); // an earlier Undo must not bring back what is being removed
  for (const s of rows) { forget(s.id); await action(s.id); }
  stopSelecting(); // the job is done, so leave select mode
  emit("sessions");
  emit("removed", rows.map(s => s.id));
}

/** Puts recordings in a folder ("" takes them out) and returns where each one was. */
async function move(ids, folder) {
  await flushAll(); await commitDelete();
  hideToast();
  const before = [];
  for (const id of ids) {
    const s = await store.load(id);
    if (!s) continue;
    before.push([id, s.folder || ""]);
    await store.save({ ...s, folder });
  }
  emit("sessions");
  emit("removed", ids); // an open recording reloads with its new folder
  track("move-to-folder");
  return before;
}
const putBack = async before => {
  for (const [id, folder] of before) await move([id], folder);
};
async function dropped(id, folder) {
  if (folder === null) folder = await pickFolder("", folderPaths(await store.list()));
  if (folder === null) return;
  const before = await move([id], folder);
  toast(folder ? `Moved to ${folder}` : "Moved out of its folder", () => putBack(before));
}
/** Audio, text or a full backup of the selected recordings. */
async function exportPicked(kind) {
  const rows = chosen();
  $("bulk-export-dialog").close();
  if (!rows.length) return;
  await flushAll();
  track(`bulk-export-${kind}`);
  if (kind === "json") return saveFile("ihatetyping-backup-selected.json", backup(rows), "application/json");
  if (kind === "txt") return saveFile("ihatetyping-transcripts.txt", rows.map(s => `${s.title || "Untitled recording"}\n\n${T.textOf(s)}`).join("\n\n---\n\n"), "text/plain");
  let saved = 0;
  for (const s of rows) {
    const chunks = await store.audio(s.id);
    if (!chunks.length) continue;
    saveFile(`${fileName(s)}.wav`, T.wav(chunks));
    saved++;
    await new Promise(r => setTimeout(r, 400)); // browsers drop downloads that start all at once
  }
  toast(saved ? `Saved ${saved} audio file${saved === 1 ? "" : "s"}` : "None of these have saved audio.");
}

export function initLibrary() {
  initDragSelect();
  initDragMove({ canDrag: id => !selecting && !$("history-search").value.trim() && id !== activeId(), drop: dropped });
  $("select").onclick = () => {
    if (selecting) return stopSelecting();
    selecting = true; $("select").textContent = "Done"; $("select").ariaPressed = "true";
    showLibrary();
  };
  $("select-all").onclick = () => {
    const all = shown.length === chosen().length;
    shown.forEach(s => all ? picked.delete(s.id) : picked.add(s.id));
    paint();
  };
  $("bulk-delete").onclick = () => bulk("Delete recordings", "Text and audio are removed. This cannot be undone.", "Delete", store.remove);
  $("bulk-audio").onclick = () => bulk("Remove audio", "The text stays. This cannot be undone.", "Remove audio", store.removeAudio);
  $("bulk-export").onclick = () => $("bulk-export-dialog").showModal();
  $("bulk-export-close").onclick = () => $("bulk-export-dialog").close();
  document.querySelectorAll("[data-bulk]").forEach(b => b.onclick = () => exportPicked(b.dataset.bulk));
  $("bulk-folder").onclick = async () => {
    const rows = chosen();
    if (!rows.length) return;
    const folder = await pickFolder("", folderPaths(await store.list()));
    if (folder === null) return;
    const before = await move(rows.map(r => r.id), folder);
    stopSelecting();
    toast(folder ? `Moved ${rows.length} to ${folder}` : `Moved ${rows.length} out of folders`, () => putBack(before));
  };
  let timer;
  $("history-search").oninput = () => { clearTimeout(timer); timer = setTimeout(showLibrary, 120); };
  $("new-rec").onclick = () => { if (!isBusy()) $("status").textContent = ""; };
  on("sessions", showLibrary);
  on("recording", showLibrary);
}
