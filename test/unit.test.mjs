import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../src/js/text.js";
import { LANGUAGES, SUGGESTED, byCode, modelFile, fromDetector, search } from "../src/js/languages.js";
import { FILES, MODEL_BASE, GITHUB_MODELS } from "../src/js/manifest.js";

const w = (text, start, end, join) => ({ text, start, end, ...(join ? { join } : {}) });
test("words become text, keeping joins and paragraph breaks", () => {
  assert.equal(T.wordsToText([w("Hello", 0, 1), w("there.", 1, 2), w("\n\n", 2, 2), w("Next", 3, 4), w("ly", 4, 5, true)]), "Hello there.\n\nNextly");
});
test("subtitles split at sentence ends and long pauses", () => {
  const blocks = [[w("One.", 0, 0.5), w("Two", 1, 1.5), w("three", 5, 5.5)]];
  assert.deepEqual(T.cues(blocks).map(c => c.text), ["One.", "Two", "three"]);
  assert.match(T.srt(blocks), /^1\n00:00:00,000 --> 00:00:00,500\nOne\.\n/);
  assert.match(T.vtt(blocks), /^WEBVTT\n\n00:00:00\.000 --> /);
});
test("silence warns, then expires, and 0 disables it", () => {
  assert.equal(T.silenceState(16000 * 10, 120).state, "ok");
  assert.deepEqual(T.silenceState(16000 * 110, 120), { state: "warn", left: 10 });
  assert.equal(T.silenceState(16000 * 120, 120).state, "expired");
  assert.equal(T.silenceState(16000 * 9999, 0).state, "ok");
});
test("WAV header matches the audio length", async () => {
  const b = new DataView(await T.wav([new Int16Array(100)]).arrayBuffer());
  assert.equal(b.byteLength, 244);
  assert.equal(b.getUint32(40, true), 200);
});
test("every language has a pinned model", () => {
  for (const l of LANGUAGES) assert.ok(FILES[modelFile(l.code)], l.code);
  assert.equal(new Set(LANGUAGES.map(l => l.code)).size, LANGUAGES.length);
  for (const c of SUGGESTED) assert.ok(byCode(c));
});
test("models come from Telegram on Hugging Face and the engine ships with the site", () => {
  assert.match(MODEL_BASE, /^https:\/\/huggingface\.co\/TelegramMessenger\/TinyASR\/resolve\/[0-9a-f]{40}\/$/);
  assert.equal(GITHUB_MODELS, "");
  assert.equal(FILES["en-ru-uk.tzf"].path, "models/en-ru-uk.tzf.gz");
  assert.equal(FILES["tinyasr.wasm"].path, "engine/tinyasr.wasm");
});
test("search works by English name, native name and detector aliases", () => {
  assert.equal(search("telu")[0].code, "te");
  assert.equal(search("हिन्दी")[0].code, "hi");
  assert.equal(fromDetector("zh"), "zh-Hans");
  assert.equal(fromDetector("xx"), null);
});
