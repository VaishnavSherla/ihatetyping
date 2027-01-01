// The Settings page.
import * as models from "./downloads.js";
import * as store from "./store.js";
import { SUGGESTED, languagesOfModel } from "./languages.js";
import { clearSettings } from "./settings.js";
import { engine, isBusy } from "./record.js";
import { $, el, mb, state, update, on, emit, toast, confirmAction, saveFile, backup, flushAll, commitDelete } from "./ui.js";

const downloading = new Set();
const idle = () => isBusy() ? (toast("Stop transcribing first."), false) : true;

function fill() {
  for (const input of $("settings-form").elements) {
    if (!input.name) continue;
    if (input.type === "checkbox") input.checked = state.settings[input.name];
    else {
      const value = String(state.settings[input.name]);
      // keep a value chosen in an earlier version
      if (input.name === "silenceSeconds" && ![...input.options].some(o => o.value === value)) input.add(new Option(`${value} seconds`, value));
      input.value = value;
    }
  }
}
async function listMicrophones() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const mics = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "audioinput" && d.deviceId);
  $("deviceId").replaceChildren(el("option", { value: "", textContent: "Default" }), ...mics.map((d, i) => el("option", { value: d.deviceId, textContent: d.label || `Microphone ${i + 1}` })));
  $("deviceId").value = mics.some(d => d.deviceId === state.settings.deviceId) ? state.settings.deviceId : "";
}
async function showStorage() {
  const have = await models.stored();
  const used = await store.usage();
  $("use-audio").textContent = mb(used.audio);
  $("use-text").textContent = used.text < 1e6 ? `${Math.ceil(used.text / 1000)}\u00a0KB` : mb(used.text);
  const speech = Object.keys(models.FILES).filter(f => f.endsWith(".tzf"));
  const rank = file => {
    const codes = languagesOfModel(file).map(l => l.code);
    if (codes.includes("en")) return 0;
    if (codes.includes("te")) return 1;
    if (codes.includes("hi")) return 2;
    return 3;
  };
  speech.sort((a, b) => have.includes(b) - have.includes(a) || rank(a) - rank(b));
  $("models-skeleton").hidden = true;
  $("models").replaceChildren(...speech.filter(f => have.includes(f) || languagesOfModel(f).some(l => SUGGESTED.includes(l.code))).map(f => {
    const names = languagesOfModel(f).map(l => l.name).join(", ") || f;
    const saved = have.includes(f), loading = downloading.has(f);
    const b = el("button", { type: "button", className: saved ? "btn danger" : "btn", textContent: loading ? "Downloading…" : saved ? "Delete" : "Download", disabled: loading, ariaLabel: `${saved ? "Delete" : "Download"} the model for ${names}` });
    b.onclick = async () => {
      try {
        if (saved) {
          if (!idle() || !await confirmAction(`Delete the ${names} model?`, "You can download it again later. Recordings stay.", "Delete model")) return;
          engine.release(); await models.remove(f);
        } else {
          downloading.add(f); b.disabled = true; b.textContent = "Downloading…";
          await models.download(f, (got, total) => { b.textContent = `${Math.round(got / total * 100)}%`; });
          // the voice detector and paragraph helper are needed to work offline too
          for (const extra of ["silero_vad.onnx", "tinypar.tpar"]) await models.download(extra);
          toast(`${names} is ready offline.`);
        }
      } catch (e) { toast(e.message, null, 8000); }
      downloading.delete(f);
      showStorage();
    };
    return el("li", {}, el("div", {}, el("div", { textContent: names }), el("small", { className: "weak", textContent: `${mb(models.FILES[f].size)}${saved ? " · on this device" : ""}` })), b);
  }));
}
export async function showSettings() { fill(); await listMicrophones(); await showStorage(); }

export function initSettings() {
  $("settings-form").onsubmit = e => e.preventDefault();
  $("settings-form").onchange = e => {
    const i = e.target;
    let v = i.type === "checkbox" ? i.checked : i.value;
    if (i.name === "silenceSeconds") v = Number(v);
    update({ [i.name]: v });
  };
  $("export-all").onclick = async () => {
    await flushAll(); await commitDelete();
    const all = await store.list();
    if (!all.length) return toast("There are no recordings to back up yet.");
    saveFile(`ihatetyping-backup-${new Date().toISOString().slice(0, 10)}.json`, backup(all), "application/json");
  };
  $("import-button").onclick = () => $("import").click();
  $("import").onchange = async () => {
    try {
      const data = JSON.parse(await $("import").files[0].text());
      const time = c => Number.isFinite(c?.start) && Number.isFinite(c?.end) && typeof c.text === "string";
      const ok = s => s && typeof s.id === "string" && /^[\w-]{1,64}$/.test(s.id) && typeof s.title === "string" && Number.isFinite(s.created) &&
        Array.isArray(s.blocks) && s.blocks.every(b => Array.isArray(b) && b.every(w => typeof w?.text === "string")) &&
        (s.folder === undefined || typeof s.folder === "string") &&
        (s.cues === undefined || (Array.isArray(s.cues) && s.cues.every(time)));
      if (!["ihatetyping", "speechtotext", "offlinespeech", "bollikh"].includes(data.app) || !Array.isArray(data.sessions) || !data.sessions.every(ok)) throw new Error();
      let added = 0;
      for (const s of data.sessions) if (!await store.load(s.id)) { await store.save(s); added++; }
      toast(`Restored ${added} recording${added === 1 ? "" : "s"}. Existing ones were left unchanged.`);
      emit("sessions");
    } catch { toast("That is not a backup file from this app. Choose one made with Back up.", null, 6000); }
    $("import").value = "";
  };
  $("delete-everything").onclick = async () => {
    if (!idle() || !await confirmAction("Delete all your data?", "This removes every recording, model and setting on this device. It cannot be undone.", "Delete all data")) return;
    engine.release(); await models.removeAll(); await store.wipe(); clearSettings();
    location.hash = ""; location.reload();
  };
  on("microphone", listMicrophones);
}
