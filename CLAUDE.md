# How I want this app

A personal project by Vaishnav Sherla, not a SaaS or a product. Read this before changing anything.

## The feel
- Minimal and calm, like Apple Voice Memos. No clutter.
- No hassle: one tap to start. Don't make people choose between options before they can record.
- Instant affordance: a red circle means record. Controls should explain themselves.
- Real-time, visible feedback for every action. Smooth transitions, shimmer while loading.
- Progressive disclosure: show extras only when they are needed.
- Very little text. Remove any icon, label or setting that does not help the person using it.
- No scrolling to reach the main action. No overlaps. Phone screens matter as much as desktop.

## Must work
- Record, pause, resume an old recording, replace a part, edit text, export subtitles.
- Back button behaves as people expect.
- Installable app: it needs its own reload button there.
- Think through the empty and finished states (for example, leave select mode after deleting everything).
- Microphone everywhere; tab or computer audio where the browser allows it.

## Tech
- Plain HTML, CSS and JavaScript. A library is fine if it is worth it, but keep it fast and good for SEO.
- Must deploy on GitHub Pages. Runs on the device: no server, account or analytics.
- Keep LinkedIn and X visible so anyone can reach me. FAQ and licences stay out of the way.
- Say what it can do in the page titles and descriptions, and never claim what a browser cannot do.

## Working on it
- Don't clone the model files: `git clone --filter=blob:none --sparse`, then `git sparse-checkout set src tools test .github`.
- `npm start` to run, `npm test` for unit tests.
- Check changed screens in a real browser, desktop and phone size, then say what was not checked.
