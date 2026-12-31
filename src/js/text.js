// Pure functions for turning recognised words into text and export formats.
export function wordsToText(words) {
  let out = "";
  for (const w of words) {
    if (w.text === "\n" || w.text === "\n\n") { out = out.trimEnd() + w.text; continue; }
    out += (out && !out.endsWith("\n") && !w.join ? " " : "") + w.text;
  }
  return out;
}
export const blocksToText = blocks => blocks.map(wordsToText).map(s => s.trim()).filter(Boolean).join("\n\n");
/** Timed lines back to plain text. */
export const cueText = cues => cues.reduce((out, c) => out + (!out ? "" : c.para ? "\n\n" : c.join ? "" : " ") + c.text.trim(), "");
export const textOf = s => s.cues ? cueText(s.cues) : s.edited ?? blocksToText(s.blocks);
export function clock(sec, sep) {
  const ms = Math.max(0, Math.round(sec * 1000)), p = (n, w = 2) => String(n).padStart(w, "0");
  const base = `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}`;
  return sep ? base + sep + p(ms % 1000, 3) : base;
}
export function cues(blocks) {
  const out = [];
  let cur = [];
  const flush = () => {
    if (cur.length) out.push({ start: cur[0].start, end: Math.max(cur.at(-1).end, cur[0].start + 0.2), text: wordsToText(cur) });
    cur = [];
  };
  for (const block of blocks) {
    for (const w of block) {
      if (w.text.startsWith("\n")) { flush(); continue; }
      if (cur.length && (w.end - cur[0].start > 6 || wordsToText([...cur, w]).length > 80 || w.start - cur.at(-1).end > 1.5)) flush();
      cur.push(w);
      if (/[.?!।۔。？！]$/.test(w.text)) flush();
    }
    flush();
  }
  return out;
}
const lines = list => list.map(c => ({ ...c, text: c.text.replace(/\s*\n\s*/g, "\n").trim() })).filter(c => c.text);
export const srtFromCues = list => lines(list).map((c, i) => `${i + 1}\n${clock(c.start, ",")} --> ${clock(c.end, ",")}\n${c.text}\n`).join("\n");
export const vttFromCues = list => "WEBVTT\n\n" + lines(list).map(c => `${clock(c.start, ".")} --> ${clock(c.end, ".")}\n${c.text.replaceAll("-->", "->").replaceAll("&", "&amp;").replaceAll("<", "&lt;")}\n`).join("\n");
export const srt = blocks => srtFromCues(cues(blocks));
export const vtt = blocks => vttFromCues(cues(blocks));
export const markdown = s => `# ${s.title}\n\n${new Date(s.created).toISOString().slice(0, 10)} · ${s.lang} · ${clock(s.duration)}\n\n${textOf(s)}\n`;
export function wav(chunks) {
  const n = chunks.reduce((a, c) => a + c.length, 0), head = new DataView(new ArrayBuffer(44));
  const tag = (o, t) => [...t].forEach((ch, i) => head.setUint8(o + i, ch.charCodeAt(0)));
  tag(0, "RIFF"); head.setUint32(4, 36 + 2 * n, true); tag(8, "WAVEfmt "); head.setUint32(16, 16, true);
  head.setUint16(20, 1, true); head.setUint16(22, 1, true); head.setUint32(24, 16000, true); head.setUint32(28, 32000, true);
  head.setUint16(32, 2, true); head.setUint16(34, 16, true); tag(36, "data"); head.setUint32(40, 2 * n, true);
  return new Blob([head, ...chunks], { type: "audio/wav" });
}
export const toInt16 = f => Int16Array.from(f, v => Math.max(-1, Math.min(1, v)) * 32767);
/** Seconds of audio without new words, and what to do about it. */
export function silenceState(quietSamples, limitSeconds, warnSeconds = 15) {
  if (!limitSeconds) return { state: "ok" };
  const left = limitSeconds - quietSamples / 16000;
  if (left <= 0) return { state: "expired" };
  return left <= Math.min(warnSeconds, limitSeconds / 2) ? { state: "warn", left: Math.ceil(left) } : { state: "ok" };
}
