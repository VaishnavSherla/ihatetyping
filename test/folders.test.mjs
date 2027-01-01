import test from "node:test";
import assert from "node:assert/strict";
import { cleanPath, folderPaths, tree } from "../src/js/folders.js";

test("folder names are tidied and limited", () => {
  assert.equal(cleanPath(" Work // Meetings / "), "Work/Meetings");
  assert.equal(cleanPath(undefined), "");
  assert.equal(cleanPath("a/b/c/d/e"), "a/b/c/d");
});

test("recordings are shown in nested folders", () => {
  const all = [{ id: 1, folder: "Work/Meetings" }, { id: 2, folder: "Work" }, { id: 3 }];
  assert.deepEqual(folderPaths(all), ["Work", "Work/Meetings"]);
  const root = tree(all), work = root.folders.get("Work");
  assert.deepEqual(root.items.map(s => s.id), [3]);
  assert.equal(work.count, 2);
  assert.deepEqual(work.folders.get("Meetings").items.map(s => s.id), [1]);
});
