const KEY = "speechtotext.settings";
const OLD = ["offlinespeech.settings", "bollikh.settings"];
export const DEFAULTS = {
  language: "", source: "mic", deviceId: "", cleanup: false,
  silenceSeconds: 120, silenceAction: "pause",
  keepModels: (navigator.deviceMemory || 4) >= 8 ? 2 : 1, threads: "auto", lighter: false, saveAudio: true,
  theme: "system", textSize: "m",
};
export function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || OLD.map(k => localStorage.getItem(k)).find(Boolean) || "{}") }; } catch { return { ...DEFAULTS }; }
}
export function saveSettings(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private window */ } }
export function clearSettings() { try { localStorage.removeItem(KEY); for (const k of OLD) localStorage.removeItem(k); } catch { /* private window */ } }
