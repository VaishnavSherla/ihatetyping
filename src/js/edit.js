// Pure functions for the editable transcript. A recording has one list of timed lines ("cues");
// plain text, SRT and VTT are all made from it, so an edit in one view shows up everywhere.
import { cues as cuesFromWords, cueText } from "./text.js";

const round = n => Math.round(n * 1000) / 1000;

/** Timed lines for a session: the edited ones if present, otherwise built from the recognised words. */
export function cuesOf(session) {
  if (session.cues) return session.cues.map(c => ({ ...c }));
  const out = [];
  for (const block of session.blocks) {
    const groups = [[]];
    for (const w of block) w.text === "\n\n" ? groups.push([]) : groups.at(-1).push(w);
    for (const words of groups) {
      cuesFromWords([words]).forEach((c, i) => {
        const first = words.find(w => !w.text.startsWith("\n") && w.start === c.start);
        out.push({ start: c.start, end: c.end, text: c.text, ...(i === 0 ? { para: true } : {}), ...(first?.join ? { join: true } : {}) });
      });
    }
  }
  // recordings edited before timed lines existed
  return typeof session.edited === "string" ? retime(out, session.edited, session.duration) : out;
}

// Scripts written without spaces are compared character by character.
const TOKEN = /(\s*)([\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]\p{M}*|[^\s\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]+)/gu;
export const tokens = text => [...text.matchAll(TOKEN)].map(m => ({ sp: m[1], t: m[2] }));

/** For each new token, the index of the old token it continues (same word, or the word it replaced). */
function align(a, b) {
  const map = new Array(b.length).fill(-1);
  let s = 0, ea = a.length, eb = b.length;
  while (s < ea && s < eb && a[s] === b[s]) { map[s] = s; s++; }
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) map[--eb] = --ea;
  const n = ea - s, m = eb - s;
  if (n > 0 && m > 0 && n * m <= 4e6) {
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      L[i][j] = a[s + i] === b[s + j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    // matched words anchor the alignment; words between two anchors are paired in order
    let i = 0, j = 0, gi = 0, gj = 0;
    const pair = () => { for (let k = 0; gj + k < j; k++) if (gi < i) map[s + gj + k] = s + Math.min(gi + k, i - 1); };
    while (i < n && j < m) {
      if (a[s + i] === b[s + j]) { pair(); map[s + j] = s + i; i++; j++; gi = i; gj = j; }
      else if (L[i + 1][j] >= L[i][j + 1]) i++;
      else j++;
    }
    i = n; j = m; pair();
  } else if (n > 0 && m > 0) {
    for (let j = 0; j < m; j++) map[s + j] = s + Math.floor(j * n / m);
  }
  return map;
}

/** Re-times edited text against the lines it was edited from. Untouched lines keep their exact times. */
export function retime(cues, text, duration = 0) {
  const old = cues.flatMap((c, i) => tokens(c.text).map(t => ({ t: t.t, cue: i })));
  const next = tokens(text);
  if (!next.length) return [];
  const map = align(old.map(o => o.t), next.map(x => x.t));
  const out = [];
  let last = -1, cur = null;
  next.forEach((tok, k) => {
    const cue = map[k] >= 0 ? old[map[k]].cue : Math.max(last, 0);
    const para = k === 0 || /\n\s*\n/.test(tok.sp);
    if (!cur || cue !== last || para) {
      const base = cues[cue] || { start: 0, end: duration || 2 };
      cur = { start: base.start, end: base.end, text: tok.t, from: cue, ...(para ? { para: true } : {}), ...(!tok.sp && k ? { join: true } : {}) };
      out.push(cur);
    } else cur.text += tok.sp + tok.t;
    last = cue;
  });
  // a paragraph break typed inside a line splits its time between the two halves
  for (let i = 0; i < out.length;) {
    let j = i + 1;
    while (j < out.length && out[j].from === out[i].from) j++;
    if (j - i > 1) {
      const { start, end } = out[i], total = out.slice(i, j).reduce((n, c) => n + c.text.length, 0);
      let at = start;
      for (let k = i; k < j; k++) {
        out[k].start = round(at);
        at += (end - start) * out[k].text.length / total;
        out[k].end = round(k === j - 1 ? end : at);
      }
    }
    i = j;
  }
  return out.map(({ from, ...c }) => c);
}

/** Splits one line at a character position; time is shared in proportion to the text. */
export function splitCue(cues, i, pos) {
  const c = cues[i];
  let at = pos;
  if (!(at > 0 && at < c.text.length)) at = Math.floor(c.text.length / 2);
  // never cut a word in half
  if (!/\s/.test(c.text[at]) && !/\s/.test(c.text[at - 1])) {
    const before = c.text.lastIndexOf(" ", at), after = c.text.indexOf(" ", at);
    at = before > 0 ? before : after > 0 ? after : at;
  }
  const a = c.text.slice(0, at).trim(), b = c.text.slice(at).trim();
  if (!a || !b) return cues;
  const mid = round(c.start + (c.end - c.start) * a.length / (a.length + b.length));
  const second = { start: mid, end: c.end, text: b, ...(!/\s/.test(c.text[at]) && !/\s/.test(c.text[at - 1]) ? { join: true } : {}) };
  return [...cues.slice(0, i), { ...c, text: a, end: mid }, second, ...cues.slice(i + 1)];
}

export function mergeCues(cues, i) {
  const a = cues[i], b = cues[i + 1];
  if (!b) return cues;
  return [...cues.slice(0, i), { ...a, end: Math.max(a.end, b.end), text: cueText([{ ...a, para: false }, { ...b, para: false }]) }, ...cues.slice(i + 2)];
}

/** "1:02.5", "00:01:02,500" or "62.5" as seconds; null if it is not a time. */
export function parseTime(s) {
  const parts = s.trim().replace(",", ".").split(":");
  if (parts.length > 3 || !parts.every((p, i) => (i === parts.length - 1 ? /^\d+(\.\d+)?$/ : /^\d+$/).test(p))) return null;
  return parts.reduce((n, p) => n * 60 + Number(p), 0);
}

const slice = (text, from, to) => tokens(text).slice(from, to).map(t => t.sp + t.t).join("").trim();

/** Puts newly recorded lines over [at, at + length] of a recording. What lies outside that stays. */
export function spliceCues(old, added, at, length) {
  const until = at + length, share = (c, t) => Math.round(tokens(c.text).length * (t - c.start) / (c.end - c.start));
  const head = [], tail = [];
  for (const c of old) {
    if (c.start < at) {
      const text = c.end <= at ? c.text : slice(c.text, 0, share(c, at));
      if (text) head.push({ ...c, text, end: round(Math.min(c.end, at)) });
    }
    if (c.end > until) {
      const text = c.start >= until ? c.text : slice(c.text, share(c, until));
      if (text) tail.push({ ...c, text, start: round(Math.max(c.start, until)) });
    }
  }
  const middle = added.map(c => ({ ...c, start: round(c.start + at), end: round(Math.min(c.end, length) + at) }));
  for (const part of [middle, tail]) if (part.length) part[0] = { ...part[0], para: true, join: false };
  return [...head, ...middle, ...tail];
}

/** The same for the sound, in 16-bit samples, returned in pieces of `size`. */
export function spliceAudio(old, added, at, size = 160000) {
  const length = list => list.reduce((n, c) => n + c.length, 0);
  const flat = list => { const out = new Int16Array(length(list)); let o = 0; for (const c of list) { out.set(c, o); o += c.length; } return out; };
  const a = flat(old), b = flat(added), start = Math.min(at, a.length);
  const out = new Int16Array(Math.max(a.length, start + b.length));
  out.set(a);
  out.set(b, start);
  return Array.from({ length: Math.ceil(out.length / size) }, (_, i) => out.slice(i * size, (i + 1) * size));
}
