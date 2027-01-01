// Feature usage counting. Does nothing unless the build added a counter (see build.mjs).
// Only ever pass fixed names: never text, titles, folder names or file names.
export const track = name => { try { window.countFeature?.(name); } catch { } };
