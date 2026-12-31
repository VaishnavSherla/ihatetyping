// The two waveforms: a scrolling one while recording, and a full one for playback.
const BAR = 3, GAP = 2;
function prepare(canvas) {
  const w = canvas.clientWidth, h = canvas.clientHeight, dpr = devicePixelRatio || 1;
  if (!w || !h) return null;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const css = getComputedStyle(canvas);
  return { g, w, h, ink: css.color, accent: css.getPropertyValue("--accent").trim(), faint: css.getPropertyValue("--line").trim() };
}
function bar(g, x, h, v) {
  const tall = Math.max(2, Math.min(1, v) * (h - 4));
  g.fillRect(x, (h - tall) / 2, BAR, tall);
}

export function liveWave(canvas) {
  let peaks = [], frame = 0;
  const draw = () => {
    frame = 0;
    const c = prepare(canvas);
    if (!c) return;
    const { g, w, h } = c, head = Math.round(w / 2);
    g.fillStyle = c.faint;
    g.fillRect(head, h / 2 - 0.5, w - head, 1);
    g.fillStyle = c.ink;
    for (let i = peaks.length - 1, x = head - BAR - 2; i >= 0 && x > -BAR; i--, x -= BAR + GAP) bar(g, x, h, peaks[i]);
    g.fillStyle = c.accent;
    g.fillRect(head, 0, 2, h);
  };
  const schedule = () => { frame ||= requestAnimationFrame(draw); };
  new ResizeObserver(schedule).observe(canvas);
  return {
    push(v) { peaks.push(Math.sqrt(v)); if (peaks.length > 600) peaks = peaks.slice(-400); schedule(); },
    reset() { peaks = []; schedule(); },
  };
}

export function playbackWave(canvas) {
  let chunks = [], total = 0, progress = 0, cache = null;
  const peaksFor = n => {
    if (cache?.length === n) return cache;
    const out = new Array(n).fill(0);
    let at = 0;
    for (const c of chunks) {
      for (let i = 0; i < c.length; i += 8) { const k = Math.floor((at + i) / total * n), v = Math.abs(c[i]) / 32768; if (v > out[k]) out[k] = v; }
      at += c.length;
    }
    const max = Math.max(0.05, ...out);
    return cache = out.map(v => Math.sqrt(v / max));
  };
  const draw = () => {
    const c = prepare(canvas);
    if (!c || !total) return;
    const { g, w, h } = c, n = Math.floor(w / (BAR + GAP)), peaks = peaksFor(n);
    peaks.forEach((v, i) => { g.fillStyle = i / n < progress ? c.accent : c.faint; bar(g, i * (BAR + GAP), h, v); });
  };
  new ResizeObserver(draw).observe(canvas);
  return {
    set(next) { chunks = next; total = next.reduce((n, c) => n + c.length, 0); cache = null; progress = 0; draw(); },
    seek(p) { progress = p; draw(); },
    redraw: draw,
  };
}
