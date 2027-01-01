# iHateTyping

Free speech to text, voice to text and audio to text that runs on your own device.

- Microphone, or one tap for browser tab / computer audio (Chrome or Edge on a computer), with your mic added if you like
- Audio and video files, including drag and drop
- Indian languages first: English, Hindi, Telugu, Tamil, Kannada, Malayalam, Bengali, Marathi, Gujarati, Punjabi, Urdu, Odia, Assamese. Russian, Ukrainian and 60+ more are searchable
- Works offline after a model downloads once. Installable as an app
- Voice-recorder style library with search, playback, backup, and export to TXT, Markdown, SRT, VTT, JSON and WAV
- Edit as plain text or line by line with timings. Subtitle exports always include your edits
- Folders (for example Work/Meetings) to organise recordings
- No server or account. Optional visit counting: set `GOATCOUNTER` (no cookies) or `GA_ID` in `build.mjs`; it never sees audio or text

If it is useful to you, please star the repository: [github.com/VaishnavSherla/speech-to-text](https://github.com/VaishnavSherla/speech-to-text).

The published site is [vaishnavsherla.github.io/speech-to-text](https://vaishnavsherla.github.io/speech-to-text/).

## Clone without the models

    git clone --depth 1 --filter=blob:none --sparse https://github.com/VaishnavSherla/speech-to-text
    cd speech-to-text
    git sparse-checkout set src tools test .github

Built by [Vaishnav Sherla](https://www.linkedin.com/in/vaishnavsherla/).

## Run it

    npm start        # builds, then serves http://localhost:8080
    npm test         # unit tests

Node 20 or newer. There are no dependencies.

If `models/` is empty, fetch the language packs first:

    node tools/fetch-models.mjs

## Publish on GitHub Pages

1. Push this folder to [VaishnavSherla/speech-to-text](https://github.com/VaishnavSherla/speech-to-text) on the `main` branch. Include the `models/` folder.
2. In Settings, Pages, set Source to **GitHub Actions**.

The Pages site itself stays small. The browser downloads a language pack from this GitHub repository when someone first uses that language. GitHub Pages cannot host the full 1.36 GB model set, because a published site may be at most 1 GB.

The workflow fills in the site and repository addresses. For another host, run
`node build.mjs --site https://your.site/ --repo https://github.com/VaishnavSherla/speech-to-text` and upload `dist/`.

## Models and engine

The Apache 2.0 licence allows us to copy and redistribute Telegram's TinyASR models and the tinyasr engine, as long as we keep the licence and credit. See `NOTICE`.

- Engine: `src/engine/`
- Language models: `models/` (about 41 files, 1.36 GB)

Each download is checked with SHA-256. If a file is missing from GitHub, the browser falls back to [Telegram's TinyASR](https://huggingface.co/TelegramMessenger/TinyASR).

To pin a newer model revision, run `node tools/make-manifest.mjs`, then `node tools/fetch-models.mjs`.

## Limits

- No translation and no speaker labels.
- Phones and Firefox or Safari cannot capture computer audio.
- Keep the app on screen on phones. Browsers may suspend recording in the background.
- One language per recording. Choosing the language is more reliable than automatic detection.
- Accuracy varies by language. Proofread anything important.
- Files over 500 MB are refused. A long file under that can still run out of memory.
- The GitHub repository will be large because it stores the language models.

Licensed under Apache 2.0. See `NOTICE` for credits.
