import test from "node:test";
import assert from "node:assert/strict";
import * as E from "../src/js/edit.js";
import * as T from "../src/js/text.js";

const w = (text, start, end, join) => ({ text, start, end, ...(join ? { join } : {}) });
const session = { duration: 8, blocks: [[w("Hello", 0, 1), w("there.", 1, 2), w("Second", 3, 4), w("line.", 4, 5)], [w("New", 6, 7), w("block.", 7, 8)]] };

test("lines keep times and paragraphs", () => {
  const c = E.cuesOf(session);
  assert.deepEqual(c.map(x => [x.start, x.end, x.text]), [[0, 2, "Hello there."], [3, 5, "Second line."], [6, 8, "New block."]]);
  assert.equal(T.cueText(c), "Hello there. Second line.\n\nNew block.");
});
test("a text edit reaches the subtitles and leaves other lines alone", () => {
  const c = E.retime(E.cuesOf(session), "Hello there. Third line indeed.\n\nNew block.", 8);
  assert.deepEqual(c.map(x => [x.start, x.end, x.text]), [[0, 2, "Hello there."], [3, 5, "Third line indeed."], [6, 8, "New block."]]);
  assert.match(T.srtFromCues(c), /Third line indeed\./);
  assert.equal(T.textOf({ ...session, cues: c }), "Hello there. Third line indeed.\n\nNew block.");
});
test("replacing the first word keeps it in the first line", () => {
  const c = E.retime(E.cuesOf(session), "Hallo there. Second line.\n\nNew block.", 8);
  assert.equal(c[0].text, "Hallo there.");
  assert.equal(c.length, 3);
});
test("deleting a whole line removes only that line", () => {
  const c = E.retime(E.cuesOf(session), "Hello there.\n\nNew block.", 8);
  assert.deepEqual(c.map(x => x.start), [0, 6]);
});
test("a typed paragraph break splits the line's time", () => {
  const c = E.retime(E.cuesOf(session), "Hello\n\nthere. Second line.\n\nNew block.", 8);
  assert.equal(c[0].text, "Hello");
  assert.ok(c[0].end <= c[1].start && c[1].end === 2);
});
test("clearing the text clears the lines", () => assert.deepEqual(E.retime(E.cuesOf(session), "  ", 8), []));
test("older edited recordings carry the edit into subtitles", () => {
  assert.equal(T.cueText(E.cuesOf({ ...session, edited: "Hello world. Second line.\n\nNew block." })), "Hello world. Second line.\n\nNew block.");
});
test("scripts without spaces round-trip", () => {
  const c = E.cuesOf({ duration: 2, blocks: [[w("今天", 0, 1), w("很好。", 1, 2, true)]] });
  assert.equal(T.cueText(E.retime(c, "今天很好。", 2)), "今天很好。");
});
test("split and merge are reversible", () => {
  const c = E.cuesOf(session), split = E.splitCue(c, 0, 6);
  assert.deepEqual(split.slice(0, 2).map(x => x.text), ["Hello", "there."]);
  assert.equal(E.mergeCues(split, 0)[0].text, "Hello there.");
  assert.equal(E.splitCue(c, 0, 2)[0].text, "Hello");
});
test("times are parsed strictly", () => {
  assert.equal(E.parseTime("00:01:02,500"), 62.5);
  assert.equal(E.parseTime("1:02.5"), 62.5);
  assert.equal(E.parseTime("abc"), null);
  assert.equal(E.parseTime("1::2"), null);
});

test("replacing the middle keeps what is before and after", () => {
  const old = [{ start: 0, end: 4, text: "one two three four" }, { start: 4, end: 8, text: "five six seven eight" }];
  const c = E.spliceCues(old, [{ start: 0, end: 1.5, text: "NEW" }], 2, 4);
  assert.deepEqual(c.map(x => [x.start, x.end, x.text]), [[0, 2, "one two"], [2, 3.5, "NEW"], [6, 8, "seven eight"]]);
});
test("resuming at the end only adds", () => {
  const c = E.spliceCues([{ start: 0, end: 2, text: "Hello." }], [{ start: 0, end: 1, text: "More." }], 2, 1);
  assert.deepEqual(c.map(x => [x.start, x.end, x.text]), [[0, 2, "Hello."], [2, 3, "More."]]);
});
test("sound is overwritten in place and grows only past the end", () => {
  const flat = l => l.flatMap(x => [...x]);
  const old = [Int16Array.of(1, 2, 3, 4, 5, 6)];
  assert.deepEqual(flat(E.spliceAudio(old, [Int16Array.of(9, 9)], 2, 4)), [1, 2, 9, 9, 5, 6]);
  assert.deepEqual(flat(E.spliceAudio(old, [Int16Array.of(9, 9)], 6, 4)), [1, 2, 3, 4, 5, 6, 9, 9]);
});
