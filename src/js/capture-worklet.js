// Resamples the input to 16 kHz mono and posts 40 ms pieces.
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.step = sampleRate / 16000; this.t = 0; this.prev = 0; this.out = []; }
  process(inputs) {
    const channels = inputs[0];
    const n = channels[0]?.length || 128;
    const x = new Float32Array(n + 1);
    x[0] = this.prev;
    // average the channels; silence when nothing is connected, so the clock keeps running
    for (const c of channels) for (let i = 0; i < n; i++) x[i + 1] += c[i] / channels.length;
    this.prev = x[n];
    for (; this.t < n; this.t += this.step) {
      const k = Math.floor(this.t), f = this.t - k;
      this.out.push(x[k] + (x[k + 1] - x[k]) * f);
    }
    this.t -= n;
    if (this.out.length >= 640) {
      const chunk = Float32Array.from(this.out);
      this.out = [];
      this.port.postMessage(chunk, [chunk.buffer]);
    }
    return true;
  }
}
registerProcessor("capture", Capture);
