import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { CliError, usage } from "./errors.js";

const TYPES = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm" };
const REMEMBERED = 500;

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
export async function uploaded(api, file, uploads, say) {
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
  say(`Uploading ${file.filename} (${(file.sizeBytes / 1e6).toFixed(1)} MB)…`);
  const { media, upload } = await api.startUpload({ filename: file.filename, contentType: file.contentType, sizeBytes: file.sizeBytes });
  await api.upload(file.path, file.sizeBytes, upload);
  const done = await api.media(media.id);
  if (done.status !== "UPLOADED") throw new CliError(done.error ?? "Tapewing doesn’t see the uploaded file yet. Run the same command again.");
  await uploads.remember(name, media.id);
  return done;
}
