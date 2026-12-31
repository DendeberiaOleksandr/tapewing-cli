import { createReadStream } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { CliError, usage } from "./errors.js";

const TRIES = 4;

export class Api {
  /** Without a key it can only sign in. */
  constructor({ key, base, version, pause = sleep }) {
    if (key !== undefined && !/^tapewing_sk_[\w-]+$/.test(key)) throw usage("That doesn’t look like a Tapewing key: they start with tapewing_sk_.");
    this.secret = key;
    this.base = base;
    this.agent = `tapewing-cli/${version}`;
    this.pause = pause;
  }

  startLogin = async (deviceName) => (await this.call("POST", "/v1/cli-logins", { body: { deviceName } })).body;
  collectLogin = async (deviceCode) => (await this.call("POST", "/v1/cli-logins/collect", { body: { deviceCode } })).body;
  key = async () => (await this.call("GET", "/v1/key")).body;
  revokeKey = () => this.call("DELETE", "/v1/key");
  accounts = async () => (await this.call("GET", "/v1/accounts")).body.items;
  media = async (id) => (await this.call("GET", `/v1/media/${encodeURIComponent(id)}`)).body;
  startUpload = async (file) => (await this.call("POST", "/v1/media", { body: file })).body;
  publication = async (id) => (await this.call("GET", `/v1/publications/${encodeURIComponent(id)}`)).body;
  publications = async (query) => (await this.call("GET", `/v1/publications?${new URLSearchParams(query)}`)).body;
  /** Would this publication be accepted? Throws what is wrong. The video doesn't have to be there yet. */
  check = (body) => this.call("POST", "/v1/publications/check", { body });
  /** The same picture sent again gives the same id. */
  addCover = async (picture) => (await this.call("POST", "/v1/covers", { bytes: picture.bytes, headers: { "Content-Type": picture.contentType } })).body;
  cancel = (id) => this.call("DELETE", `/v1/publications/${encodeURIComponent(id)}`);

  /** Safe to repeat: the same idempotency key never makes a second publication. */
  async publish(body, idempotencyKey) {
    const r = await this.call("POST", "/v1/publications", { body, headers: { "Idempotency-Key": idempotencyKey } });
    return { created: r.status === 201, publication: r.body };
  }

  async call(method, path, { body, bytes, headers } = {}) {
    for (let attempt = 1; ; attempt++) {
      let response, text;
      try {
        response = await fetch(this.base + path, {
          method,
          redirect: "error", // the key never follows a redirect elsewhere
          signal: AbortSignal.timeout(120_000),
          headers: {
            ...(this.secret && { Authorization: `Bearer ${this.secret}` }),
            "User-Agent": this.agent,
            ...(body && { "Content-Type": "application/json" }),
            ...headers,
          },
          body: bytes ?? (body && JSON.stringify(body)),
        });
        text = await response.text();
      } catch (e) {
        if (attempt < TRIES) {
          await this.pause(1000 * 2 ** (attempt - 1));
          continue;
        }
        throw new CliError(`Can’t reach Tapewing: ${e.cause?.code ?? e.message}. Run the same command again; it won’t post twice.`);
      }
      if (response.ok) return { status: response.status, body: text ? parse(text) : null };
      if ((response.status === 429 || response.status >= 500) && attempt < TRIES) {
        const wait = Number(response.headers.get("retry-after"));
        await this.pause(wait > 0 ? Math.min(wait, 60) * 1000 : 1000 * 2 ** (attempt - 1));
        continue;
      }
      const problem = parse(text);
      throw new CliError(problem?.detail ?? problem?.title ?? `Tapewing answered ${response.status}.`, { status: response.status });
    }
  }

  /** Sends the file straight to storage. The link carries its own permission, so the key stays out of it. */
  async upload(path, size, target, onSent) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await put(path, size, target, onSent);
      } catch (e) {
        if (attempt >= TRIES || e instanceof CliError) throw e instanceof CliError ? e : new CliError(`The upload broke off: ${e.message}. Run the same command again.`);
        await this.pause(1000 * 2 ** (attempt - 1));
      }
    }
  }
}

async function put(path, size, { url, method, headers }, onSent = () => {}) {
  const send = new URL(url).protocol === "https:" ? httpsRequest : httpRequest;
  const req = send(url, { method, headers: { ...headers, "Content-Length": size } });
  const answer = new Promise((resolve, reject) => {
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
  });
  answer.catch(() => {});
  req.setTimeout(120_000, () => req.destroy(new Error("storage stopped answering")));
  // Storage may answer before it has read everything; its status explains more than the broken pipe does.
  const sent = pipeline(createReadStream(path), async function* count(chunks) {
    let bytes = 0;
    for await (const chunk of chunks) {
      yield chunk;
      onSent(bytes += chunk.length);
    }
  }, req).then(() => answer);
  const status = await Promise.race([answer, sent]);
  if (status >= 500) throw new Error(`storage answered ${status}`);
  if (status >= 300) throw new CliError(`Storage refused the file (${status}). Run the same command again to get a new upload link.`);
}

export function baseUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw usage("TAPEWING_API_URL isn’t a URL.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw usage("TAPEWING_API_URL has to start with https://.");
  return url.origin;
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
