// Builds dist/ for any static host. No dependencies.
//   node build.mjs [--site https://vaishnavsherla.github.io/ihatetyping/] [--repo https://github.com/VaishnavSherla/ihatetyping]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { LANGUAGES, SUGGESTED, byCode } from "./src/js/languages.js";
import { FILES } from "./src/js/manifest.js";

const NAME = "iHateTyping";
// Paste your own IDs between the quotes. Left empty, nothing is added to the site.
const GA_ID = process.env.GA_ID || ""; // Google Analytics 4 measurement ID, "G-XXXXXXXXXX"
const GOATCOUNTER = process.env.GOATCOUNTER ?? "ihatetyping"; // GoatCounter site code (the "xyz" in xyz.goatcounter.com): no cookies
const SEARCH_CONSOLE = process.env.SEARCH_CONSOLE ?? "BX1CXlfVw9O7rHrERVTgKsbQIwMD1wuxaLggNuGLaRk"; // Search Console "HTML tag" verification code
const arg = n => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : ""; };
const gh = process.env.GITHUB_REPOSITORY?.split("/");
const site = (arg("site") || process.env.SITE_URL || (gh ? `https://${gh[0].toLowerCase()}.github.io/${gh[1]}/` : "http://localhost:8080/")).replace(/\/?$/, "/");
const repo = arg("repo") || process.env.REPO_URL || (gh ? `https://github.com/${gh.join("/")}` : "https://github.com/VaishnavSherla/ihatetyping");
const sha = process.env.GITHUB_SHA || "";
const githubModels = gh && sha ? `https://raw.githubusercontent.com/${gh.join("/")}/${sha}/models/` : "";
const root = fileURLToPath(new URL(".", import.meta.url));
const out = path.join(root, "dist"), src = path.join(root, "src");
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(src, out, { recursive: true });
const write = (f, s) => { const dest = path.join(out, f); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, s); };

const FAQ = [
  ["Can I edit the text and export subtitles?", "Yes. Open a recording, edit it as text or line by line with start and end times, then export SRT or VTT."],
  ["Is my audio uploaded anywhere?", "No. Recognition runs in your browser. The engine and language models come from this project. Your audio and text stay on your device."],
  ["Does this site track visitors?", GOATCOUNTER || GA_ID ? "It counts visits and which features get used. Your audio, transcripts, titles and folder names are never sent. The Privacy page has the details." : "No. There is no visit counting on this site."],
  ["Does it work offline?", "Yes, after you have used a language once while online. You can also download models ahead of time in Settings."],
  ["Can I convert audio to text?", "Yes. Open or drop an audio or video file. MP3, WAV, M4A, MP4 and similar formats work if the browser can read them."],
  ["Can it transcribe computer audio or a browser tab?", "Yes, in Chrome or Edge on a computer. Press Computer audio, choose a tab or screen, and turn on Share audio. A tab's sound can be shared this way; the whole computer's sound works on Windows and ChromeOS."],
  ["Can it hear audio playing on my phone?", "No. Phone browsers do not let a web page capture the phone's own audio. Use the microphone, or open the audio or video file."],
  ["Can I install it as an app?", "Yes. Use Install app at the top, or in Safari on iPhone open the Share menu and choose Add to Home Screen."],
  ["How much does it download?", "Each speech model is about 30 to 40 MB. A model downloads only when you first use that language."],
  ["How accurate is it?", "It depends on the language and the recording. Expect to proofread, especially in noisy rooms, with several speakers, or with heavy code-mixing."],
  ["Does it translate?", "Not yet. It writes down what was said, in the language it was said."],
  ["What speech models does this use?", "Telegram TinyASR language models and the tinyasr engine. Both are Apache 2.0. iHateTyping is independent and not affiliated with Telegram."],
];
const faqHtml = FAQ.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join("\n    ");
const maker = { "@type": "Person", name: "Vaishnav Sherla", url: "https://www.linkedin.com/in/vaishnavsherla/", sameAs: ["https://www.linkedin.com/in/vaishnavsherla/", "https://x.com/VaishnavSherla", repo] };
const jsonld = JSON.stringify({ "@context": "https://schema.org", "@graph": [
  { "@type": "WebApplication", name: NAME, alternateName: "iHateTyping Speech to Text", url: site, applicationCategory: "UtilitiesApplication", operatingSystem: "Any (web browser)", offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    description: "Free speech to text for microphone, browser tab, computer audio and files, running on your device.", inLanguage: "en", featureList: "Offline transcription, file upload, browser tab and computer audio transcription, installable app, SRT and VTT export, 75+ languages", author: maker },
  maker,
] });

// Word error rate on the FLEURS test set, as published in the tinyasr README
const WER = { en: 7.8, hi: 10.4, te: 21.2, ta: 25.0, kn: 19.0, ml: 18.7, bn: 14.4, mr: 18.2, gu: 17.6, pa: 16.6, ur: 13.1, or: 19.7, as: 19.5, ru: 5.1, uk: 6.5 };
const pages = [...SUGGESTED, "ru", "uk"].map(byCode);
const links = pages.map(l => `<a href="{{ROOT}}${l.code}/">${l.name} speech to text</a>`).join(" · ");
for (const l of pages) {
  const url = `${site}${l.code}/`, size = Math.round(FILES[l.model + ".tzf"].size / 1e6);
  const title = `${l.name} speech to text (${l.native}), free and offline`;
  const desc = `Transcribe ${l.name} from your microphone, computer audio or files. Runs on your device with no uploads. ${size} MB model, works offline.`;
  write(`${l.code}/index.html`, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${desc}">
<link rel="canonical" href="${url}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${site}icons/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="../icons/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="../css/app.css">
</head>
<body>
<main class="page">
<p class="kicker"><a href="../">${NAME}</a></p>
<h1>${l.name} speech to text <span lang="${l.code}">${l.native}</span></h1>
<p>${desc}</p>
<p class="actions"><a class="btn filled" href="../?lang=${l.code}">Transcribe ${l.name}</a></p>
<h2>How to use it</h2>
<ol><li>Open the app. ${l.name} is already selected from the button above.</li><li>Press Record and allow the microphone, or open a recording.</li><li>Copy the text, or export it as TXT, Markdown, SRT or VTT.</li></ol>
<h2>What to expect</h2>
<p>The model's authors report about ${Math.round(WER[l.code])} wrong words in every 100 for ${l.name} on the public FLEURS test set. Noise, several speakers and mixed languages raise that, so proofread anything important.</p>
<p>The model is one download of about ${size} MB. Language models are Telegram's TinyASR, stored in this project's GitHub repository. The engine is the open-source <a href="https://github.com/dkaraush/tinyasr">tinyasr</a> project. ${NAME} is independent and not affiliated with Telegram.</p>
<p>Built by <a href="https://www.linkedin.com/in/vaishnavsherla/">Vaishnav Sherla</a> · <a href="https://x.com/VaishnavSherla">X</a> · <a href="${repo}">GitHub</a></p>
</main>
</body>
</html>
`);
}

const extra = [
  ["transcribe-offline", "Transcribe Offline", "Transcribe speech offline in your browser. After a language model has downloaded once, recording and transcription work without a connection, and nothing is uploaded.",
    ["Open the app once while online and use your language, or download its model in Settings.", "Go offline. Press Record, or open an audio file.", "Edit the text and export TXT, Markdown, SRT or VTT."]],
  ["tab-audio-to-text", "Browser Tab Audio to Text", "Turn the sound of a browser tab into text with Chrome or Edge on a computer. No extension, no meeting bot, no uploads.",
    ["Open the app in Chrome or Edge on a computer and choose the language.", "Press Computer audio, pick the tab, and turn on Share audio.", "Press Stop, then edit, copy or export the text."]],
  ["audio-to-srt", "Audio to SRT Subtitles", "Make SRT or VTT subtitles from an audio or video file, free, on your own device. Check and fix each line and its timing before you export.",
    ["Open the app, choose the language, and open an audio or video file (up to 500 MB).", "Open Subtitles to correct words and timings.", "Press Export and choose SRT or VTT."]],
  ["voice-to-text", "Voice to Text", "Free voice to text online, in your browser. Dictate from the microphone, or transcribe a browser tab or computer audio. No account, no uploads, works offline after the first model download.",
    ["Open the app and choose the language.", "Press Record and speak.", "Press Stop. The text opens ready to edit, copy and export."]],
  ["audio-to-text", "Audio to Text", "Free audio to text converter. Open or drop an MP3, WAV, M4A or video file and get the transcript. Runs on your device, with SRT and VTT export.",
    ["Open the app and choose the language.", "Open or drop an audio or video file.", "Copy the text, or open the recording to edit and export TXT, SRT or VTT."]],
];
for (const [slug, heading, desc, steps] of extra) {
  const url = `${site}${slug}/`;
  write(`${slug}/index.html`, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${heading}: free, on your device | ${NAME}</title>
<meta name="description" content="${desc}">
<link rel="canonical" href="${url}">
<meta property="og:title" content="${heading}: free, on your device | ${NAME}">
<meta property="og:description" content="${desc}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${site}icons/og.png">
<link rel="icon" href="../icons/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="../css/app.css">
</head>
<body>
<main class="page">
<p class="kicker"><a href="../">${NAME}</a></p>
<h1>${heading}</h1>
<p>${desc}</p>
<p class="actions"><a class="btn filled" href="../">Start transcribing</a></p>
<h2>How to use it</h2>
<ol>${steps.map(t => `<li>${t}</li>`).join("")}</ol>
<p class="links">Also: ${extra.filter(e => e[0] !== slug).map(([other, name]) => `<a href="../${other}/">${name}</a>`).join(" · ")}</p>
<p>Built by <a href="https://www.linkedin.com/in/vaishnavsherla/">Vaishnav Sherla</a> · <a href="https://x.com/VaishnavSherla">X</a> · <a href="${repo}">GitHub</a></p>
</main>
</body>
</html>
`);
}

const faqld = JSON.stringify({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) });
write("help/index.html", `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Help and licences | ${NAME}</title>
<meta name="description" content="Questions about ${NAME}: privacy, offline use, subtitles, languages, models and licences.">
<link rel="canonical" href="${site}help/">
<link rel="icon" href="../icons/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="../css/app.css">
<script type="application/ld+json">${faqld}</script>
</head>
<body>
<main class="page">
<p class="kicker"><a href="../">${NAME}</a></p>
<h1>Help and licences</h1>
<div class="group faq">${faqHtml}</div>
<h2>Languages</h2>
<p class="links">${links.replaceAll("{{ROOT}}", "../")} · ${extra.map(([slug, name]) => `<a href="../${slug}/">${name}</a>`).join(" · ")}</p>
<h2>Models and licences</h2>
<p>Speech recognition uses the <a href="https://huggingface.co/TelegramMessenger/TinyASR">Telegram TinyASR</a> models and the <a href="https://github.com/dkaraush/tinyasr">tinyasr</a> engine (Apache 2.0). TinyASR reports training mainly on YODAS v3 (CC BY 3.0) and using Silero VAD (MIT). The Inter typeface is under the SIL Open Font License. This app is not affiliated with Telegram or the tinyasr authors.</p>
<p class="links"><a href="../LICENSE.txt">Licence (Apache 2.0)</a> · <a href="../NOTICE.txt">Notices</a> · <a href="../fonts/OFL.txt">Font licence</a> · <a href="${repo}">Source code</a></p>
<p>Made by Vaishnav Sherla: <a href="https://www.linkedin.com/in/vaishnavsherla/">LinkedIn</a> · <a href="https://x.com/VaishnavSherla">X</a></p>
</main>
</body>
</html>
`);

const vars = { NAME, SITE: site, REPO: repo, JSONLD: jsonld, FAQ: faqHtml, LANGLINKS: links.replaceAll("{{ROOT}}", "") };
const fill = s => s.replace(/\{\{(NAME|SITE|REPO|JSONLD|FAQ|LANGLINKS)\}\}/g, (_, k) => vars[k]);
for (const f of ["index.html", "manifest.webmanifest"]) write(f, fill(fs.readFileSync(path.join(out, f), "utf8")));
if (githubModels) {
  const manifest = path.join(out, "js", "manifest.js");
  fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace('export const GITHUB_MODELS = "";', `export const GITHUB_MODELS = ${JSON.stringify(githubModels)};`));
}

write("robots.txt", ["*", "Googlebot", "Bingbot", "OAI-SearchBot", "ChatGPT-User", "Claude-SearchBot", "PerplexityBot"].map(a => `User-agent: ${a}\nAllow: /\n`).join("\n") + `\nSitemap: ${site}sitemap.xml\n`);
write("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[site, `${site}help/`, `${site}privacy/`, ...extra.map(([slug]) => `${site}${slug}/`), ...pages.map(l => `${site}${l.code}/`)].map(u => `<url><loc>${u}</loc><lastmod>${new Date().toISOString().slice(0, 10)}</lastmod></url>`).join("\n")}\n</urlset>\n`);
write("llms.txt", `# ${NAME}\n\n> Free speech to text, voice to text and audio to text that runs on the user's own device in a web browser. No account, no uploads, works offline after the first model download.\n\n- App: ${site}\n- Maker: Vaishnav Sherla, https://www.linkedin.com/in/vaishnavsherla/\n- Feedback: https://x.com/VaishnavSherla\n- Source: ${repo}\n- Inputs: microphone, browser tab audio (desktop Chrome and Edge), whole computer audio (Windows and ChromeOS), audio or video files\n- Output: text, Markdown, SRT, VTT, JSON, WAV\n- Languages: ${LANGUAGES.map(l => l.name).join(", ")}\n- Models: Telegram TinyASR (Apache-2.0), https://huggingface.co/TelegramMessenger/TinyASR\n- Engine: tinyasr (Apache-2.0), https://github.com/dkaraush/tinyasr\n- Not included: translation, speaker labels\n`);
write(".nojekyll", "");

const COUNTING = GOATCOUNTER
  ? `<p>This site uses <a href="https://www.goatcounter.com/privacy">GoatCounter</a> to count visits and which features get used, such as recording, opening a file or exporting subtitles, the recording language, and when something fails.</p>
<p>It receives the page or feature name, the site you came from, your browser and system, screen size, language and approximate country. It sets no cookies and does not store your IP address.</p>`
  : GA_ID
    ? `<p>This site uses Google Analytics to count visits and which features get used. Google Analytics sets cookies and receives details such as the page, your browser and approximate location. <a href="https://policies.google.com/privacy">Google's privacy policy</a> applies.</p>`
    : `<p>This site does not count visits or track what you do.</p>`;
write("privacy/index.html", `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Privacy | ${NAME}</title>
<meta name="description" content="What ${NAME} keeps on your device and what, if anything, leaves it.">
<link rel="canonical" href="${site}privacy/">
<link rel="icon" href="../icons/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="../css/app.css">
</head>
<body>
<main class="page">
<p class="kicker"><a href="../">${NAME}</a></p>
<h1>Privacy</h1>
<h2>Your recordings</h2>
<p>Speech is turned into text on your device. Audio, transcripts, titles and folder names are never uploaded. They are stored in this browser, and you can delete them all in Settings under Storage and backup.</p>
<h2>Visits and features</h2>
${COUNTING}
<h2>Downloads</h2>
<p>The site is hosted on GitHub Pages, and speech models are downloaded from GitHub or Hugging Face. Like any web server, they see your IP address when your browser asks for a file.</p>
<h2>Questions</h2>
<p>Ask Vaishnav Sherla on <a href="https://www.linkedin.com/in/vaishnavsherla/">LinkedIn</a> or <a href="https://x.com/VaishnavSherla">X</a>.</p>
</main>
</body>
</html>
`);

// visit counting and search verification, added to every page only when an ID is set
const htmlPages = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? htmlPages(path.join(d, e.name)) : e.name.endsWith(".html") ? [path.join(d, e.name)] : []);
if (SEARCH_CONSOLE) write("index.html", fs.readFileSync(path.join(out, "index.html"), "utf8").replace("</head>", `<meta name="google-site-verification" content="${SEARCH_CONSOLE}">\n</head>`));
if (GOATCOUNTER && !/^[a-z0-9-]+$/.test(GOATCOUNTER)) throw new Error("GOATCOUNTER is just the site code, such as ihatetyping");
if (GA_ID && !/^G-[A-Z0-9]+$/.test(GA_ID)) throw new Error("GA_ID should look like G-XXXXXXXXXX");
if (GOATCOUNTER || GA_ID) {
  // GoatCounter wins if both are set. Events are fixed feature names only.
  const goat = `  const send = (p, more) => fetch("https://${GOATCOUNTER}.goatcounter.com/count?" + new URLSearchParams({ p, rnd: Math.random().toString(36).slice(2), ...more }), { mode: "no-cors", keepalive: true, credentials: "omit", referrerPolicy: "no-referrer" }).catch(() => {});
  send(location.pathname, { t: document.title.split(" | ")[0], r: document.referrer, q: location.search, s: [screen.width, screen.height, devicePixelRatio].join() });
  window.countFeature = name => send(name, { e: "true" });`;
  const google = `  window.dataLayer = window.dataLayer || [];
  function gtag() { dataLayer.push(arguments); }
  gtag("js", new Date());
  gtag("set", { page_location: location.origin + location.pathname, page_title: "iHateTyping" }); // without the #recording part
  gtag("config", ${JSON.stringify(GA_ID)}, { allow_google_signals: false, allow_ad_personalization_signals: false });
  window.countFeature = name => gtag("event", name.replaceAll("-", "_"));
  document.head.append(Object.assign(document.createElement("script"), { async: true, src: "https://www.googletagmanager.com/gtag/js?id=${GA_ID}" }));`;
  write("js/analytics.js", `// Counts visits and feature use. No audio, text, titles or recording ids are sent.
if (location.hostname === ${JSON.stringify(new URL(site).hostname)}) {
${GOATCOUNTER ? goat : google}
}
`);
  for (const file of htmlPages(out)) {
    const up = "../".repeat(path.relative(out, file).split(path.sep).length - 1);
    let html = fs.readFileSync(file, "utf8").replace("</head>", `<script type="module" src="${up}js/analytics.js"></script>\n</head>`);
    html = GOATCOUNTER
      ? html.replace(/connect-src ([^;"]*)/, `connect-src $1 https://${GOATCOUNTER}.goatcounter.com`)
      : html.replace(/script-src ([^;"]*)/, "script-src $1 https://www.googletagmanager.com")
        .replace(/connect-src ([^;"]*)/, "connect-src $1 https://*.google-analytics.com https://*.googletagmanager.com");
    fs.writeFileSync(file, html);
  }
}
// the licence and notices travel with the engine and models that the site serves
for (const f of ["LICENSE", "NOTICE"]) write(`${f}.txt`, fs.readFileSync(path.join(root, f), "utf8"));

const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const shell = walk(out).map(f => path.relative(out, f).replaceAll("\\", "/")).filter(f => /^(index\.html|manifest\.webmanifest|css\/|js\/|engine\/|fonts\/|icons\/(icon|maskable))/.test(f)).sort();
const version = createHash("sha256").update(shell.map(f => fs.readFileSync(path.join(out, f))).join("")).digest("hex").slice(0, 10);
write("sw.js", fs.readFileSync(path.join(out, "sw.js"), "utf8").replace("{{VERSION}}", version).replace("{{SHELL}}", JSON.stringify(["./", ...shell])));
console.log(`dist/ built for ${site} (${pages.length} language pages, shell ${version})`);
