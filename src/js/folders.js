// Folders are only a label on each recording ("Work/Meetings"); nothing moves in storage.
export const cleanPath = text => String(text ?? "").split("/").map(p => p.trim().slice(0, 40).trim()).filter(Boolean).slice(0, 4).join("/");

/** Every folder and parent folder in use, sorted. */
export function folderPaths(sessions) {
  const all = new Set();
  for (const s of sessions) {
    const parts = cleanPath(s.folder).split("/").filter(Boolean);
    parts.forEach((_, i) => all.add(parts.slice(0, i + 1).join("/")));
  }
  return [...all].sort((a, b) => a.localeCompare(b));
}

/** Nested folders for display: { folders: Map(name -> node), items: [], count } */
export function tree(sessions) {
  const node = path => ({ path, folders: new Map(), items: [], count: 0 }), root = node("");
  for (const s of sessions) {
    let at = root;
    at.count++;
    for (const name of cleanPath(s.folder).split("/").filter(Boolean)) {
      if (!at.folders.has(name)) at.folders.set(name, node(at.path ? `${at.path}/${name}` : name));
      at = at.folders.get(name);
      at.count++;
    }
    at.items.push(s);
  }
  return root;
}
