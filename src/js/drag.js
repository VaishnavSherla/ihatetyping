// Drag a recording onto a folder. Mouse: drag straight away. Touch: press and hold, then drag.
import { $ } from "./ui.js";

const HOLD = 380, SLOP = 8;

/** canDrag(id) says whether a row may move; drop(id, target) gets a folder path, "" (no folder) or null (new folder). */
export function initDragMove({ canDrag, drop }) {
  const list = $("history-list"), scroller = $("library-scroll"), bar = $("drop-bar");
  let press = null, frame = 0, swallow = false;

  const targetAt = (x, y) => {
    const hit = document.elementFromPoint(x, y);
    return hit?.closest("#drop-bar [data-drop]") || hit?.closest("#history-list details.folder") || null;
  };
  const mark = next => {
    if (next === press.over) return;
    press.over?.classList.remove("target");
    next?.classList.add("target");
    press.over = next;
    clearTimeout(press.opening);
    if (next?.open === false) press.opening = setTimeout(() => { next.open = true; }, 600);
  };
  const follow = () => {
    const view = scroller.getBoundingClientRect();
    if (press.y < view.top + 40) scroller.scrollTop -= 8;
    else if (press.y > view.bottom - 40 && press.y < view.bottom + 10) scroller.scrollTop += 8;
    press.ghost.style.transform = `translate(${press.x + 12}px, ${press.y - 44}px)`;
    mark(targetAt(press.x, press.y));
    frame = requestAnimationFrame(follow);
  };
  const lift = () => {
    press.moving = true;
    clearTimeout(press.timer);
    try { press.row.setPointerCapture(press.pointer); } catch { }
    press.ghost = document.createElement("div");
    press.ghost.className = "ghost";
    press.ghost.textContent = press.row.querySelector(".name").textContent;
    document.body.append(press.ghost);
    press.row.classList.add("lifted");
    press.row.blur(); // or the moved row comes back wearing a focus ring
    $("drop-out").hidden = !press.from;
    bar.hidden = false;
    document.body.classList.add("moving");
    navigator.vibrate?.(8);
    frame = requestAnimationFrame(follow);
  };
  const finish = commit => {
    if (!press) return;
    const { moving, over, row, ghost, from } = press;
    clearTimeout(press.timer); clearTimeout(press.opening);
    press = null;
    if (!moving) return;
    cancelAnimationFrame(frame);
    ghost.remove(); over?.classList.remove("target"); row.classList.remove("lifted");
    bar.hidden = true;
    document.body.classList.remove("moving");
    swallow = true; setTimeout(() => { swallow = false; }, 50); // letting go must not also open the recording
    if (!commit || !over) return;
    const to = "drop" in over.dataset ? (over.dataset.drop === "new" ? null : "") : over.dataset.path;
    if (to !== from) drop(row.dataset.id, to);
  };

  list.addEventListener("pointerdown", e => {
    const row = e.target.closest(".item[data-id]");
    if (!row || e.button || !e.isPrimary || !canDrag(row.dataset.id)) return;
    finish(false);
    press = { row, pointer: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, mouse: e.pointerType === "mouse",
      from: row.closest("details.folder")?.dataset.path ?? "" };
    if (!press.mouse) press.timer = setTimeout(lift, HOLD);
  });
  addEventListener("pointermove", e => {
    if (!press || e.pointerId !== press.pointer) return;
    press.x = e.clientX; press.y = e.clientY;
    if (press.moving || Math.hypot(e.clientX - press.startX, e.clientY - press.startY) < SLOP) return;
    if (press.mouse) lift(); else finish(false); // a finger that moves early is scrolling
  });
  addEventListener("pointerup", e => { if (e.pointerId === press?.pointer) finish(true); });
  addEventListener("pointercancel", e => { if (e.pointerId === press?.pointer) finish(false); });
  addEventListener("keydown", e => { if (e.key === "Escape" && press?.moving) finish(false); });
  addEventListener("touchmove", e => { if (press?.moving) e.preventDefault(); }, { passive: false });
  list.addEventListener("contextmenu", e => { if (press && !press.mouse) e.preventDefault(); });
  list.addEventListener("dragstart", e => e.preventDefault()); // the browser's own link dragging
  list.addEventListener("click", e => { if (swallow) { e.preventDefault(); e.stopPropagation(); } }, true);
}
