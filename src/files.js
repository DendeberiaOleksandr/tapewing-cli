import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { CliError, usage } from "./errors.js";

const TYPES = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm" };
const REMEMBERED = 500;
const PICTURE_MAX = 20_000_000;

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");

export async function videoFile(path) {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw usage(`There is no file at ${path}.`);
  const contentType = TYPES[extname(path).toLowerCase()];
  if (!contentType) throw usage(`${basename(path)} isn’t an MP4, MOV or WebM video.`);
  if (info.size === 0) throw usage(`${basename(path)} is empty.`);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { path, filename: basename(path), contentType, sizeBytes: info.size, hash: hash.digest("hex") };
}

/** A cover picture. Its first bytes tell what it is, whatever the file is called. */
export async function pictureFile(path) {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw usage(`There is no picture at ${path}.`);
  if (info.size > PICTURE_MAX) throw usage(`${basename(path)} is larger than 20 MB. Make the cover smaller.`);
  const bytes = await readFile(path);
  const contentType = bytes.subarray(0, 3).toString("hex") === "ffd8ff" ? "image/jpeg" : bytes.subarray(0, 4).toString("hex") === "89504e47" ? "image/png" : null;
  if (!contentType) throw usage(`${basename(path)} isn’t a JPEG or PNG picture.`);
  return { path, filename: basename(path), contentType, bytes, hash: sha256(bytes) };
}

/** Which files were uploaded already, so repeating a command reuses the video instead of sending it again. */
export class Uploads {
  constructor(env) {
    this.file = join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "tapewing", "uploads.json");
  }

  async find(name) {
    return (await this.#read())[name] ?? null;
  }

  async remember(name, mediaId) {
    const { [name]: _, ...rest } = await this.#read();
    const all = Object.fromEntries([...Object.entries(rest), [name, mediaId]].slice(-REMEMBERED));
    try {
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
      const draft = `${this.file}.${process.pid}`;
      await writeFile(draft, JSON.stringify(all), { mode: 0o600 });
      await rename(draft, this.file);
    } catch {
      // Only a shortcut: without it a repeated command uploads again, and Tapewing still refuses a second post.
    }
  }

  async #read() {
    try {
      return JSON.parse(await readFile(this.file, "utf8"));
    } catch {
      return {};
    }
  }
}

/** The uploaded video for this file: the one sent earlier if it is still there, otherwise a new upload. */
export async function uploaded(api, file, uploads, { say, progress }) {
  const name = sha256(`${api.base} ${api.secret} ${file.hash}`);
  const known = await uploads.find(name);
  if (known) {
    try {
      const media = await api.media(known);
      if (media.status === "UPLOADED") return media;
    } catch (e) {
      if (e.status !== 404) throw e;
    }
  }
  const size = `${(file.sizeBytes / 1e6).toFixed(1)} MB`;
  let shown = -1;
  const sent = (bytes) => {
    const percent = Math.floor((bytes / file.sizeBytes) * 100);
    if (percent === shown) return;
    shown = percent;
    // A log needs a sign of life only for files that take a while.
    const quarter = file.sizeBytes > 50e6 ? Math.floor(percent / 25) * 25 : 0;
    progress.show([`Uploading ${file.filename}  ${bar(percent)} ${percent}% of ${size}`], [`Uploading ${file.filename} (${size})${quarter ? `: ${quarter}%` : "…"}`]);
  };
  sent(0);
  const { media, upload } = await api.startUpload({ filename: file.filename, contentType: file.contentType, sizeBytes: file.sizeBytes });
  await api.upload(file.path, file.sizeBytes, upload, sent);
  progress.clear();
  const done = await api.media(media.id);
  if (done.status !== "UPLOADED") throw new CliError(done.error ?? "Tapewing doesn’t see the uploaded file yet. Run the same command again.");
  await uploads.remember(name, media.id);
  say(`Uploaded ${file.filename} (${size}).`);
  return done;
}

const bar = (percent) => "█".repeat(Math.round(percent / 5)).padEnd(20, "░");
