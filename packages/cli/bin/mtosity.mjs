#!/usr/bin/env node
// mtosity — manage mtosity.com from the terminal: notes, note images and the
// photography gallery. Talks to the site's admin API with a bearer token
// (ADMIN_API_TOKEN on Vercel). See ../README.md.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readFile, stat, mkdir, writeFile, chmod } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { marked } from "marked";

const CONFIG_FILE = path.join(homedir(), ".config", "mtosity", "config.json");
// sha256 of each note image already uploaded → { id, url }. The site can only
// name an image the upload newly added to the album, so a repeat upload is
// answered from here.
const IMAGE_CACHE = path.join(path.dirname(CONFIG_FILE), "images.json");
const DEFAULT_URL = "https://www.mtosity.com";
const CHUNK = 4 * 1024 * 1024; // Vercel caps a request body at 4.5 MB
const MAX_ATTEMPTS = 4;

const MIME = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".dng": "image/x-adobe-dng",
  ".arw": "image/x-sony-arw",
  ".cr2": "image/x-canon-cr2",
  ".cr3": "image/x-canon-cr3",
  ".nef": "image/x-nikon-nef",
};
// Note images are shown through Vercel's image optimizer, which can't read
// HEIC or raw files; the gallery takes anything Immich takes.
const NOTE_IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"]);

const HELP = `mtosity — manage mtosity.com from the terminal

Notes
  mtosity notes list [--drafts] [--json]       published notes (--drafts: drafts only)
  mtosity notes show <id|slug> [--json|--html]
  mtosity notes create --title T [FILE.md|-]   body from a Markdown file or stdin
        [--draft] [--date ISO] [--summary S] [--html]
  mtosity notes edit <id|slug> [FILE.md|-]     replace the body; untouched fields stay
        [--title T] [--summary S] [--html]
  mtosity notes publish|unpublish <id|slug>
  mtosity notes delete <id|slug> --yes

  Local images in the Markdown (![alt](./photo.jpg)) are uploaded to the
  Immich "Notes" album as originals and linked automatically. --html takes
  the body as HTML instead of Markdown.

Images
  mtosity images upload FILE...                note images; prints URL + Markdown
  mtosity photos upload FILE...                /photography gallery (Portfolio album)

Setup
  mtosity login [--url URL]                    paste the token (read from stdin)
  Env MTOSITY_TOKEN / MTOSITY_URL override ${CONFIG_FILE.replace(homedir(), "~")}.
`;

// ─── config + HTTP ──────────────────────────────────────────────────────────

async function loadConfig() {
  let file = {};
  try {
    file = JSON.parse(await readFile(CONFIG_FILE, "utf8"));
  } catch {}
  const token = process.env.MTOSITY_TOKEN || file.token;
  const url = (process.env.MTOSITY_URL || file.url || DEFAULT_URL).replace(/\/$/, "");
  if (!token) fail(`No token. Run \`mtosity login\` or set MTOSITY_TOKEN.`);
  return { token, url };
}

let config;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fetch against the site, with retries for network errors, 429 and 5xx. */
async function api(method, route, { json, body, headers = {}, okStatuses = [] } = {}) {
  config ??= await loadConfig();
  const init = {
    method,
    headers: { Authorization: `Bearer ${config.token}`, ...headers },
    redirect: "manual",
  };
  if (json !== undefined) {
    init.body = JSON.stringify(json);
    init.headers["Content-Type"] = "application/json";
  } else if (body !== undefined) {
    init.body = body;
  }
  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let res;
    try {
      res = await fetch(config.url + route, init);
    } catch (error) {
      lastError = error;
      await sleep(1000 * 2 ** (attempt - 1));
      continue;
    }
    if (res.status === 429 || (res.status >= 500 && attempt < MAX_ATTEMPTS)) {
      const wait = Number(res.headers.get("Retry-After")) || 2 ** (attempt - 1);
      await sleep(wait * 1000);
      continue;
    }
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {}
    if (!res.ok && !okStatuses.includes(res.status)) {
      if (res.status === 401) fail("Unauthorized: the token is wrong or ADMIN_API_TOKEN is not set on Vercel.");
      if (res.status >= 300 && res.status < 400) fail(`${method} ${route} redirected to ${res.headers.get("location")}`);
      fail(`${method} ${route} → ${res.status}: ${data?.error || data?.message || text.slice(0, 200)}`);
    }
    return { status: res.status, data };
  }
  fail(`${method} ${route} failed: ${lastError?.message || "too many retries"}`);
}

function fail(message) {
  console.error(`mtosity: ${message}`);
  process.exit(1);
}

// ─── uploads ────────────────────────────────────────────────────────────────

/** Upload one file byte-for-byte to an Immich album via the site's relay. */
async function uploadFile(file, album, onProgress = () => {}) {
  const ext = path.extname(file).toLowerCase();
  const info = await stat(file);
  const stamp = info.mtime.toISOString();
  const query = new URLSearchParams({
    album,
    filename: path.basename(file),
    fileCreatedAt: (info.birthtime && info.birthtime.getTime() > 0 ? info.birthtime : info.mtime).toISOString(),
    fileModifiedAt: stamp,
    size: String(info.size),
  });
  const base = "/api/admin/gallery/upload";
  const contentType = MIME[ext] || "application/octet-stream";

  // The upload service only chunks files larger than its chunk size (4 MiB);
  // smaller ones go up whole, in one request that fits Vercel's 4.5 MB cap.
  if (info.size <= CHUNK) {
    const { data } = await api("POST", `${base}?${query}&single=1`, {
      body: await readFile(file),
      headers: { "Content-Type": contentType },
    });
    if (!data?.status) fail("Unexpected reply from upload service");
    onProgress(1);
    return data;
  }

  const { data: started } = await api("POST", `${base}?${query}`, {
    headers: { "Content-Type": contentType },
  });
  if (!started?.id || !started?.chunkSize) fail("Upload service gave no upload id");
  const size = Math.min(started.chunkSize, CHUNK);
  const id = started.id;

  const handle = await open(file, "r");
  let finished = false;
  try {
    for (let offset = 0; ; ) {
      const length = Math.min(size, info.size - offset);
      const buffer = Buffer.alloc(length);
      if (length > 0) await handle.read(buffer, 0, length, offset);
      // 409 carries the offset the service already has; carry on from there.
      const last = offset + length >= info.size ? "&last=1" : "";
      const { data } = await api("PUT", `${base}/${id}?album=${album}&offset=${offset}${last}`, {
        body: buffer,
        headers: { "Content-Type": "application/octet-stream" },
        okStatuses: [409],
      });
      if (data?.status) {
        finished = true;
        onProgress(1);
        return data; // { status: "created" | "duplicate", id, url? }
      }
      if (typeof data?.offset !== "number") fail("Unexpected reply from upload service");
      offset = data.offset;
      onProgress(offset / info.size);
    }
  } finally {
    await handle.close();
    if (!finished) await api("DELETE", `${base}/${id}?album=${album}`, { okStatuses: [404] }).catch(() => {});
  }
}

function progressLine(label) {
  const tty = process.stderr.isTTY;
  return (fraction) => {
    if (tty) process.stderr.write(`\r${label} ${Math.round(fraction * 100)}%`.padEnd(60));
  };
}
const clearLine = () => process.stderr.isTTY && process.stderr.write("\r".padEnd(61) + "\r");

async function checkFiles(files, allowed) {
  if (files.length === 0) fail("No files given");
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    if (!(allowed ? allowed.has(ext) : ext in MIME)) {
      fail(`${file}: ${allowed ? "note images must be JPEG, PNG, WebP, GIF or AVIF" : "not an image type Immich takes"}`);
    }
    try {
      if (!(await stat(file)).isFile()) fail(`${file}: not a file`);
    } catch {
      fail(`${file}: not found`);
    }
  }
}

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function readImageCache() {
  try {
    return JSON.parse(await readFile(IMAGE_CACHE, "utf8"));
  } catch {
    return {};
  }
}

async function uploadNoteImage(file) {
  const digest = await sha256(file);
  const cache = await readImageCache();
  if (cache[digest]) return { status: "duplicate", cached: true, ...cache[digest] };
  const result = await uploadFile(file, "notes", progressLine(path.basename(file)));
  clearLine();
  if (!result.url) fail(`${file}: the site returned no image URL`);
  cache[digest] = { id: result.id, url: result.url };
  await mkdir(path.dirname(IMAGE_CACHE), { recursive: true, mode: 0o700 });
  await writeFile(IMAGE_CACHE, JSON.stringify(cache, null, 2) + "\n");
  return result;
}

// ─── note bodies ────────────────────────────────────────────────────────────

const LOCAL_IMAGE = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(\s+"[^"]*")?\s*\)/g;

/** Upload every local image a Markdown body references; swap in the URLs. */
async function uploadMarkdownImages(markdown, baseDir) {
  const uploads = new Map();
  for (const match of markdown.matchAll(LOCAL_IMAGE)) {
    const src = match[2];
    if (/^(https?:|data:)/i.test(src) || uploads.has(src)) continue;
    const file = path.resolve(baseDir, decodeURI(src));
    await checkFiles([file], NOTE_IMAGE_EXTS);
    const result = await uploadNoteImage(file);
    uploads.set(src, result.url);
    console.error(`${result.cached ? "reused" : "uploaded"} ${src}`);
  }
  return markdown.replace(LOCAL_IMAGE, (all, alt, src, title = "") =>
    uploads.has(src) ? `![${alt}](${uploads.get(src)}${title})` : all,
  );
}

async function readBody(source, { html }) {
  if (source === undefined) return null;
  const text = source === "-" ? await readStdin() : await readFile(source, "utf8");
  if (html) return text;
  const baseDir = source === "-" ? process.cwd() : path.dirname(path.resolve(source));
  return marked.parse(await uploadMarkdownImages(text, baseDir), { gfm: true });
}

async function readStdin() {
  if (process.stdin.isTTY) fail("Reading the body from stdin, but nothing is piped in");
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

// ─── notes ──────────────────────────────────────────────────────────────────

async function allNotes() {
  return (await api("GET", "/api/admin/notes")).data.notes;
}

async function findNote(ref) {
  if (!ref) fail("Which note? Give its id or slug.");
  const notes = await allNotes();
  const note = notes.find((n) => n.id === ref || n.slug === ref);
  if (!note) fail(`No note with id or slug "${ref}"`);
  return note;
}

const noteUrl = (config, note) => `${config.url}/notes?note=${note.slug}`;

function printNote(note) {
  const state = note.published ? "" : " [draft]";
  console.log(`${note.createdAt.slice(0, 10)}  ${note.slug}${state}\n  ${note.title}\n  id ${note.id}`);
}

/** PUT replaces every field, so start from the stored note. */
async function saveNote(note, changes) {
  const bodyChanged = changes.bodyHtml !== undefined;
  const payload = {
    title: changes.title ?? note.title,
    bodyHtml: bodyChanged ? changes.bodyHtml : note.bodyHtml,
    // The editor loads bodyJson before bodyHtml, so a new body drops the old JSON.
    bodyJson: bodyChanged ? undefined : note.bodyJson,
    // Keep the stored summary unless the body changed (then it is re-derived).
    summary: changes.summary ?? (bodyChanged ? undefined : note.summary),
    published: changes.published ?? note.published,
  };
  return (await api("PUT", `/api/admin/notes/${note.id}`, { json: payload })).data.note;
}

async function notesCommand(sub, args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      title: { type: "string" },
      summary: { type: "string" },
      date: { type: "string" },
      draft: { type: "boolean" },
      drafts: { type: "boolean" },
      html: { type: "boolean" },
      json: { type: "boolean" },
      yes: { type: "boolean" },
    },
  });

  switch (sub) {
    case "list":
    case "ls": {
      const notes = (await allNotes()).filter((n) => (values.drafts ? !n.published : n.published));
      if (values.json) return console.log(JSON.stringify(notes.map(({ bodyHtml, bodyJson, ...n }) => n), null, 2));
      if (notes.length === 0) return console.log(values.drafts ? "No drafts." : "No notes.");
      notes.forEach(printNote);
      return;
    }
    case "show":
    case "get": {
      const note = await findNote(positionals[0]);
      if (values.json) return console.log(JSON.stringify(note, null, 2));
      if (values.html) return console.log(note.bodyHtml);
      printNote(note);
      console.log(`  ${noteUrl(config, note)}\n\n${note.summary}`);
      return;
    }
    case "create":
    case "new": {
      if (!values.title?.trim()) fail("--title is required");
      if (values.date && Number.isNaN(Date.parse(values.date))) fail(`--date: "${values.date}" is not a date`);
      const bodyHtml = (await readBody(positionals[0], values)) ?? "";
      const { data } = await api("POST", "/api/admin/notes", {
        json: {
          title: values.title.trim(),
          bodyHtml,
          summary: values.summary,
          published: !values.draft,
          createdAt: values.date ? new Date(values.date).toISOString() : undefined,
        },
      });
      if (values.json) return console.log(JSON.stringify(data.note, null, 2));
      console.log(`${values.draft ? "Draft saved" : "Published"}: ${noteUrl(config, data.note)}`);
      console.log(`id ${data.note.id}`);
      return;
    }
    case "edit":
    case "update": {
      const note = await findNote(positionals[0]);
      const bodyHtml = await readBody(positionals[1], values);
      if (bodyHtml === null && values.title === undefined && values.summary === undefined) {
        fail("Nothing to change: give a body file, --title or --summary");
      }
      const saved = await saveNote(note, {
        title: values.title?.trim() || undefined,
        summary: values.summary,
        bodyHtml: bodyHtml ?? undefined,
      });
      if (values.json) return console.log(JSON.stringify(saved, null, 2));
      console.log(`Saved: ${noteUrl(config, saved)}`);
      return;
    }
    case "publish":
    case "unpublish": {
      const note = await findNote(positionals[0]);
      const saved = await saveNote(note, { published: sub === "publish" });
      console.log(`${sub === "publish" ? "Published" : "Now a draft"}: ${noteUrl(config, saved)}`);
      return;
    }
    case "delete":
    case "rm": {
      const note = await findNote(positionals[0]);
      if (!values.yes) fail(`This deletes "${note.title}" for good. Add --yes to confirm.`);
      await api("DELETE", `/api/admin/notes/${note.id}`);
      console.log(`Deleted "${note.title}"`);
      return;
    }
    default:
      fail(`Unknown notes command "${sub ?? ""}". Try \`mtosity help\`.`);
  }
}

// ─── images / photos ────────────────────────────────────────────────────────

async function imagesCommand(sub, args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { json: { type: "boolean" } },
  });
  if (sub !== "upload") fail(`Unknown images command "${sub ?? ""}". Try \`mtosity help\`.`);
  await checkFiles(positionals, NOTE_IMAGE_EXTS);
  const results = [];
  for (const file of positionals) {
    const result = await uploadNoteImage(file);
    results.push({ file, ...result });
    if (!values.json) {
      const alt = path.basename(file, path.extname(file));
      console.log(`${file}${result.status === "duplicate" ? " (already in Immich)" : ""}\n  ${result.url}\n  ![${alt}](${result.url})`);
    }
  }
  if (values.json) console.log(JSON.stringify(results, null, 2));
}

async function photosCommand(sub, args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { json: { type: "boolean" } },
  });
  if (sub !== "upload") fail(`Unknown photos command "${sub ?? ""}". Try \`mtosity help\`.`);
  await checkFiles(positionals);
  const results = [];
  for (const file of positionals) {
    const result = await uploadFile(file, "gallery", progressLine(path.basename(file)));
    clearLine();
    results.push({ file, ...result });
    if (!values.json) console.log(`${result.status === "duplicate" ? "= already in Immich" : "✓ added"}  ${file}`);
  }
  if (values.json) console.log(JSON.stringify(results, null, 2));
  else console.log(`Done. ${config.url}/photography`);
}

// ─── login ──────────────────────────────────────────────────────────────────

async function login(args) {
  const { values } = parseArgs({ args, options: { url: { type: "string" } } });
  if (process.stdin.isTTY) console.error("Paste the token, then press Enter and Ctrl-D:");
  const token = (await readStdinRaw()).trim();
  if (token.length < 32) fail("That doesn't look like the token (expected 32+ characters)");
  config = { token, url: (values.url || DEFAULT_URL).replace(/\/$/, "") };
  await api("GET", "/api/admin/notes"); // fails loudly on a bad token
  await mkdir(path.dirname(CONFIG_FILE), { recursive: true, mode: 0o700 });
  await writeFile(CONFIG_FILE, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  await chmod(CONFIG_FILE, 0o600);
  console.log(`Token works; saved to ${CONFIG_FILE}`);
}

async function readStdinRaw() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

// ─── main ───────────────────────────────────────────────────────────────────

const [command, sub, ...rest] = process.argv.slice(2);
switch (command) {
  case "notes":
  case "note":
    await notesCommand(sub, rest);
    break;
  case "images":
  case "image":
    await imagesCommand(sub, rest);
    break;
  case "photos":
  case "photo":
    await photosCommand(sub, rest);
    break;
  case "login":
    await login([sub, ...rest].filter(Boolean));
    break;
  case undefined:
  case "help":
  case "-h":
  case "--help":
    process.stdout.write(HELP);
    break;
  default:
    fail(`Unknown command "${command}". Try \`mtosity help\`.`);
}
