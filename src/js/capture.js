// Microphone, computer audio, or both mixed into one 16 kHz stream.
export const canCaptureComputer = () =>
  !!navigator.mediaDevices?.getDisplayMedia && !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) &&
  !!navigator.userAgentData?.brands?.some(b => b.brand === "Chromium");

export async function startCapture({ source, deviceId, cleanup, onChunk, onEnded }) {
  const streams = [];
  const stopAll = () => streams.forEach(s => s.getTracks().forEach(t => t.stop()));
  try {
    // computer audio first: the screen picker needs the click that started this
    if (source !== "mic") {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { suppressLocalAudioPlayback: false }, systemAudio: "include" })
        .catch(e => { throw e.name === "NotAllowedError" ? new Error("Nothing was shared.") : e; });
      streams.push(s);
      if (!s.getAudioTracks().length) throw new Error("No audio was shared. Start again and turn on “Share audio” in the picker.");
      s.getVideoTracks().forEach(t => { t.enabled = false; });
    }
    if (source !== "computer") {
      // with both sources, echo cancellation stops the speakers being heard twice
      const process = cleanup || source === "both";
      streams.push(await navigator.mediaDevices.getUserMedia({ audio: {
        echoCancellation: process, noiseSuppression: cleanup, autoGainControl: process,
        ...(deviceId ? { deviceId: { ideal: deviceId } } : {}),
      } }));
    }
    const ctx = new AudioContext();
    await ctx.audioWorklet.addModule(new URL("./capture-worklet.js", import.meta.url));
    const node = new AudioWorkletNode(ctx, "capture", { channelCount: 1, channelCountMode: "explicit" });
    for (const s of streams) ctx.createMediaStreamSource(new MediaStream(s.getAudioTracks())).connect(node);
    node.connect(ctx.destination); // outputs silence; keeps the node processing
    node.port.onmessage = e => onChunk(e.data);
    if (ctx.state === "suspended") await ctx.resume();
    streams.forEach(s => s.getTracks().forEach(t => t.addEventListener("ended", onEnded)));
    return () => { node.port.onmessage = null; stopAll(); ctx.close(); };
  } catch (err) {
    stopAll();
    if (err.name === "NotAllowedError") throw new Error("Permission was not given. Allow access in your browser’s site settings, then start again.");
    if (err.name === "NotFoundError") throw new Error("No microphone was found. Connect one, then start again.");
    throw err;
  }
}
