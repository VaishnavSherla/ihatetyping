// Downloads Telegram TinyASR model packs into models/ and checks each SHA-256.
// Usage: node tools/fetch-models.mjs
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { MODEL_BASE, FILES } from "../src/js/manifest.js";

const root = fileURLToPath(new URL("../models/", import.meta.url));
fs.mkdirSync(root, { recursive: true });

const sha256 = buf => createHash("sha256").update(buf).digest("hex");
const keys = Object.keys(FILES).filter(k => !k.endsWith(".wasm"));

for (const key of keys) {
  const name = FILES[key].path.replace(/^models\//, "");
  const dest = path.join(root, name);
  if (fs.existsSync(dest) && sha256(fs.readFileSync(dest)) === FILES[key].sha256) {
    console.log("have", name);
    continue;
  }
  process.stdout.write("get " + name + " … ");
  const res = await fetch(MODEL_BASE + FILES[key].path);
  if (!res.ok) throw new Error(`${name} → ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length !== FILES[key].size || sha256(buf) !== FILES[key].sha256) throw new Error(`${name} failed checksum`);
  fs.writeFileSync(dest, buf);
  console.log((buf.length / 1e6).toFixed(1) + " MB");
}
console.log(keys.length, "model files ready in models/");
