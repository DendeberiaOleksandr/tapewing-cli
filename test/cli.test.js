import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { choose, main } from "../src/cli.js";
import { publishAt } from "../src/time.js";

const KEY = "tapewing_sk_test";
const ACCOUNTS = [
  { id: "a-yt", platform: "YOUTUBE", handle: "lab", status: "CONNECTED" },
  { id: "a-ig", platform: "INSTAGRAM", handle: "lab", status: "CONNECTED" },
  { id: "a-tt", platform: "TIKTOK", handle: "lab.tok", status: "CONNECTED" },
  { id: "a-tt2", platform: "TIKTOK", handle: "old", status: "NOT_CONNECTED" },
];

let dir, server, url, state;

/** Behaves like the API where it matters: idempotency by key and content, uploads to a separate address. */
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tapewing-"));
  await writeFile(join(dir, "clip.mp4"), Buffer.alloc(300_000, 7));
  state = { media: new Map(), made: new Map(), requests: [], uploads: [], failNext: [], issues: {}, statuses: [] };
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const path = req.url.split("?")[0];
    state.requests.push(`${req.method} ${path}`);
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    const failure = state.failNext.findIndex((f) => f.path === `${req.method} ${path}`);
    if (failure >= 0) {
      const [f] = state.failNext.splice(failure, 1);
      if (!f.after) return f.status ? send(f.status, { detail: f.detail }, f.headers) : req.socket.destroy();
      f.after(raw, req);
      return req.socket.destroy();
    }
    if (path.startsWith("/storage/")) {
      assert.equal(req.headers.authorization, undefined, "the key must not reach storage");
      state.uploads.push({ size: raw.length, length: req.headers["content-length"], type: req.headers["content-type"] });
      state.media.get(path.slice(9)).status = "UPLOADED";
      return send(200);
    }
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { detail: "This API key doesn’t work." });
    if (path === "/v1/accounts") return send(200, { items: ACCOUNTS });
    if (req.method === "POST" && path === "/v1/media") {
      const id = `m${state.media.size + 1}`;
      const media = { id, ...JSON.parse(raw), status: "PENDING_UPLOAD", issues: state.issues };
      state.media.set(id, media);
      return send(201, { media, upload: { url: `${url}/storage/${id}`, method: "PUT", headers: { "Content-Type": "video/mp4" } } });
    }
    if (path.startsWith("/v1/media/")) {
      const media = state.media.get(path.slice(10));
      return media ? send(200, media) : send(404, { detail: "No such video." });
    }
    if (req.method === "POST" && path === "/v1/publications") {
      const { status, body } = make(raw, req);
      return send(status, body);
    }
    if (path.startsWith("/v1/publications/")) {
      const p = [...state.made.values()].map((m) => m.publication).find((x) => x.id === path.slice(17));
      if (req.method === "DELETE") return send(204);
      if (state.statuses.length) p.destinations.forEach((d) => { d.status = state.statuses[0]; });
      if (state.statuses.length > 1) state.statuses.shift();
      return send(200, p);
    }
    send(404, { detail: "Not found." });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true });
});

function make(raw, req) {
  const key = req.headers["idempotency-key"];
  const content = raw.toString();
  const earlier = state.made.get(key);
  if (earlier) {
    return earlier.content === content ? { status: 200, body: earlier.publication } : { status: 409, body: { detail: "Used for a different request." } };
  }
  const request = JSON.parse(content);
  const publication = {
    id: `p${state.made.size + 1}`, status: "SCHEDULED", caption: request.caption, dashboardUrl: "https://tapewing.com/app/new?post=p",
    destinations: request.accountIds.map((id) => {
      const a = ACCOUNTS.find((x) => x.id === id);
      return { accountId: id, platform: a.platform, handle: a.handle, status: a.platform === "TIKTOK" ? "AWAITING_APPROVAL" : "SCHEDULED", publishAt: request.publishAt, url: null, error: null };
    }),
  };
  state.made.set(key, { content, request, publication });
  return { status: 201, body: publication };
}

async function run(...args) {
  return runWith({}, ...args);
}

async function runWith(env, ...args) {
  const out = [], err = [];
  const code = await main(args, {
    env: { TAPEWING_KEY: KEY, TAPEWING_API_URL: url, XDG_STATE_HOME: join(dir, "state"), XDG_CONFIG_HOME: join(dir, "config"), TAPEWING_KEYCHAIN: "off", ...env },
    out: (s) => out.push(s), err: (s) => err.push(s), pause: async () => {},
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const video = () => join(dir, "clip.mp4");

test("publishes with a text per platform, a local time and YouTube's answers", async () => {
  const r = await run("publish", video(), "--to", "youtube,instagram", "--caption", "Everyone", "--caption-youtube", "For YouTube",
    "--at", "2099-07-01T18:00", "--tz", "Europe/Warsaw", "--youtube-privacy", "unlisted", "--made-for-kids", "no", "--synthetic", "yes", "--json");
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).created, true);
  const [{ request }] = state.made.values();
  assert.deepEqual(request, {
    mediaId: "m1", accountIds: ["a-ig", "a-yt"], caption: "Everyone", captions: { youtube: "For YouTube" }, publishAt: "2099-07-01T16:00:00.000Z",
    youtube: { privacy: "unlisted", madeForKids: false, syntheticMedia: true },
  });
  assert.deepEqual(state.uploads, [{ size: 300_000, length: "300000", type: "video/mp4" }]);
});

test("the same command twice makes one publication and one upload; --again makes another", async () => {
  const args = ["publish", video(), "--to", "instagram", "--caption", "Once"];
  await run(...args);
  const second = await run(...args);
  assert.equal(second.code, 0);
  assert.match(second.err, /already made earlier/);
  assert.equal(state.made.size, 1);
  assert.equal(state.uploads.length, 1);
  await run(...args, "--again");
  assert.equal(state.made.size, 2);
  assert.equal(state.uploads.length, 1);
});

test("without the memory of earlier uploads a repeated command still can't post twice", async () => {
  const args = ["publish", video(), "--to", "instagram", "--caption", "Once"];
  await run(...args);
  const elsewhere = await runWith({ XDG_STATE_HOME: join(dir, "other") }, ...args);
  assert.equal(elsewhere.code, 1);
  assert.match(elsewhere.err, /already made/);
  assert.equal(state.made.size, 1);
});

test("an answer lost on the way is asked for again and posts once", async () => {
  state.failNext.push({ path: "POST /v1/publications", after: make });
  const r = await run("publish", video(), "--to", "instagram", "--caption", "Lost answer", "--json");
  assert.equal(r.code, 0, r.err);
  assert.equal(state.made.size, 1);
});

test("busy servers and broken uploads are tried again", async () => {
  state.failNext.push({ path: "GET /v1/accounts", status: 429, headers: { "Retry-After": "1" } }, { path: "PUT /storage/m1" }, { path: "PUT /storage/m1", status: 503 });
  const r = await run("publish", video(), "--to", "instagram", "--caption", "Patience");
  assert.equal(r.code, 0, r.err);
  assert.equal(state.uploads.length, 1);
});

test("a video a platform refuses is not posted", async () => {
  state.issues = { INSTAGRAM: [{ severity: "ERROR", message: "It is too long." }], TIKTOK: [{ severity: "ERROR", message: "Not chosen." }] };
  const r = await run("publish", video(), "--to", "instagram", "--caption", "Long");
  assert.equal(r.code, 1);
  assert.match(r.err, /Instagram refuses it: It is too long\./);
  assert.doesNotMatch(r.err, /Not chosen/);
  assert.equal(state.made.size, 0);
});

test("a dry run sends nothing", async () => {
  const r = await run("publish", video(), "--to", "youtube", "--caption", "Try", "--dry-run");
  assert.equal(r.code, 0);
  assert.match(r.out, /Nothing was sent/);
  assert.deepEqual(state.requests, ["GET /v1/accounts"]);
});

test("TikTok gets a draft, or a post when the command says who can see it", async () => {
  const draft = await run("publish", video(), "--to", "tiktok", "--caption", "Try", "--dry-run", "--json");
  assert.equal(JSON.parse(draft.out).request.tiktok, undefined);
  assert.match((await run("publish", video(), "--to", "tiktok", "--caption", "Try", "--dry-run")).out, /on TikTok: sent to drafts, without the text/);
  const args = ["publish", video(), "--to", "tiktok", "--caption", "Try", "--tiktok-privacy", "public", "--tiktok-allow", "stitch, comment", "--tiktok-disclose", "your-brand"];
  assert.match((await run(...args, "--dry-run")).out, /visible to everyone, comment, stitch on, disclosed as your-brand/);
  assert.match((await run(...args.slice(0, 8), "--dry-run")).out, /comments, duets and stitches off$/);
  assert.equal((await run(...args)).code, 0);
  assert.deepEqual([...state.made.values()][0].request.tiktok,
    { privacy: "public", allowComment: true, allowDuet: false, allowStitch: true, yourBrand: true, brandedContent: false });
  state.statuses = ["PUBLISHED"];
  state.made.values().next().value.publication.destinations[0].toDrafts = true;
  assert.match((await run("status", "p1")).out, /in TikTok drafts[\s\S]*paste it there/);
  const refused = await run("publish", video(), "--to", "tiktok", "--caption", "Try", "--tiktok-allow", "comment");
  assert.equal(refused.code, 2);
  assert.match(refused.err, /--tiktok-privacy public, friends, followers or private/);
});

test("waits until posts are out, and stops where a person has to act", async () => {
  state.statuses = ["PROCESSING", "PROCESSING", "PUBLISHED"];
  const done = await run("publish", video(), "--to", "instagram", "--caption", "Wait", "--wait", "--json");
  assert.equal(done.code, 0);
  assert.equal(JSON.parse(done.out).publication.destinations[0].status, "PUBLISHED");
  state.statuses = [];
  const tiktok = await run("publish", video(), "--to", "tiktok", "--caption", "Wait", "--wait");
  assert.equal(tiktok.code, 0);
  assert.match(tiktok.out, /awaiting approval[\s\S]*approves it here/);
});

test("failures and time running out have their own exit codes", async () => {
  state.statuses = ["FAILED"];
  assert.equal((await run("publish", video(), "--to", "instagram", "--caption", "Fails", "--wait")).code, 1);
  state.statuses = ["PROCESSING"];
  assert.equal((await run("status", "p1", "--wait", "--timeout", "0.001")).code, 3);
  assert.equal((await run("status", "p1")).code, 0);
});

test("YouTube's missing answers are named as flags", async () => {
  state.failNext.push({ path: "POST /v1/publications", status: 422, detail: "YouTube needs youtube.privacy (public, unlisted or private), youtube.madeForKids and youtube.syntheticMedia (true for realistic altered or AI-made content)." });
  const r = await run("publish", video(), "--to", "youtube", "--caption", "x", "--json");
  assert.match(JSON.parse(r.out).error.message, /--youtube-privacy .*--made-for-kids yes\|no and --synthetic yes\|no \(yes for/);
});

test("wrong commands are refused before anything is sent", async () => {
  for (const args of [
    ["publish", video(), "--caption", "x"], ["publish", video(), "--to", "youtube"], ["publish", "missing.mp4", "--to", "youtube", "--caption", "x"],
    ["publish", video(), "--to", "youtube", "--caption", "x", "--capton-youtube", "typo"], ["publish", video(), "--to", "youtube", "--caption", "two", "words"],
    ["publish", video(), "--to", "youtube", "--caption", "x", "--made-for-kids", "maybe"], ["publish", video(), "--to", "youtube", "--caption", "x", "--at", "2099-01-01T10:00"],
    ["publish", video(), "--to", "youtube", "--caption", "x", "--instagram-feed", "no"],
    ["publish", video(), "--to", "youtube", "--caption", "x", "--tiktok-privacy", "public"], ["publish", video(), "--to", "tiktok", "--caption", "x", "--tiktok-privacy", "everyone"],
    ["publish", video(), "--to", "tiktok", "--caption", "x", "--tiktok-privacy", "public", "--tiktok-allow", "likes"], ["publish", video(), "--to", "nobody", "--caption", "x"],
    ["constructor"], ["status"], ["list", "--limit", "0"],
  ]) {
    assert.equal((await run(...args)).code, 2, args.join(" "));
  }
  assert.ok(state.requests.every((r) => r === "GET /v1/accounts"));
});

test("the key never shows up in output and never goes to an unencrypted address", async () => {
  const wrong = await runWith({ TAPEWING_KEY: "tapewing_sk_wrong" }, "accounts");
  assert.equal(wrong.code, 1);
  assert.doesNotMatch(wrong.err + wrong.out, /tapewing_sk_wrong/);
  assert.equal((await runWith({ TAPEWING_API_URL: "http://example.com" }, "accounts")).code, 2);
  assert.equal((await runWith({ TAPEWING_KEY: "" }, "accounts")).code, 2);
});

test("accounts are found by platform, handle or both, and never guessed", () => {
  const ids = (to, list = ACCOUNTS) => choose(to, list).map((a) => a.id);
  assert.deepEqual(ids("youtube, tiktok"), ["a-yt", "a-tt"]);
  assert.deepEqual(ids("Instagram:@LAB,@lab.tok,a-yt,youtube"), ["a-ig", "a-tt", "a-yt"]);
  assert.throws(() => ids("@lab"), /fits YouTube @lab and Instagram @lab/);
  assert.throws(() => ids("@old"), /isn’t connected/);
  assert.throws(() => ids("youtube", [...ACCOUNTS, { id: "b", platform: "YOUTUBE", handle: "two", status: "CONNECTED" }]), /Name the account/);
  assert.throws(() => ids("tiktok", [ACCOUNTS[3]]), /Connect TikTok @old first/);
});

test("times", () => {
  const now = Date.parse("2027-01-01T00:00:00Z");
  assert.equal(publishAt("2027-02-02T18:00", "Europe/Warsaw", now), "2027-02-02T17:00:00.000Z");
  assert.equal(publishAt("2027-07-02 18:00", "Europe/Warsaw", now), "2027-07-02T16:00:00.000Z");
  assert.equal(publishAt("2027-02-02T18:00:00+01:00", undefined, now), "2027-02-02T17:00:00.000Z");
  assert.equal(publishAt("2027-07-02T18:00", "Pacific/Kiritimati", now), "2027-07-02T04:00:00.000Z");
  assert.equal(publishAt("2027-10-31T02:30", "Europe/Warsaw", now), "2027-10-31T00:30:00.000Z"); // happens twice: the first
  assert.throws(() => publishAt("2027-03-28T02:30", "Europe/Warsaw", now), /doesn’t exist/);
  assert.throws(() => publishAt("2027-02-30T10:00", "Europe/Warsaw", now), /Can’t read/);
  assert.throws(() => publishAt("2027-02-02T18:00", undefined, now), /Which time zone/);
  assert.throws(() => publishAt("2027-02-02T18:00", "Warsaw", now), /isn’t a time zone/);
  assert.throws(() => publishAt("2026-02-02T18:00:00Z", undefined, now), /in the past/);
});

test("the package and the plugin have the same version", async () => {
  const [pkg, plugin] = await Promise.all(["../package.json", "../.claude-plugin/plugin.json"]
    .map(async (file) => JSON.parse(await readFile(new URL(file, import.meta.url), "utf8"))));
  assert.equal(plugin.version, pkg.version);
});
