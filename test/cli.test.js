import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { main } from "../src/cli.js";
import { choose } from "../src/publish.js";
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
  state = { media: new Map(), made: new Map(), requests: [], uploads: [], failNext: [], issues: {}, statuses: ["PUBLISHED"], canPublish: true, checked: [], covers: [], refuse: null };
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
    if (path === "/v1/key") return send(200, { name: "k", workspace: "Lab", canPublish: state.canPublish, appUrl: `${url}/app` });
    if (req.method === "POST" && path === "/v1/media") {
      const id = `m${state.media.size + 1}`;
      const media = { id, ...JSON.parse(raw), status: "PENDING_UPLOAD", issues: state.issues };
      state.media.set(id, media);
      return send(201, { media, upload: { url: `${url}/storage/${id}`, method: "PUT", headers: { "Content-Type": "video/mp4" } } });
    }
    if (path === "/v1/publications/check") {
      state.checked.push(JSON.parse(raw));
      return state.refuse ? send(422, { detail: state.refuse }) : send(204);
    }
    if (path === "/v1/covers") {
      state.covers.push({ type: req.headers["content-type"], size: raw.length });
      return send(201, { id: "c1", width: 1080, height: 1920 });
    }
    if (path.startsWith("/v1/media/")) {
      const media = state.media.get(path.slice(10));
      return media ? send(200, media) : send(404, { detail: "No such video." });
    }
    if (req.method === "POST" && path === "/v1/publications") {
      const { status, body } = make(raw, req);
      return send(status, body);
    }
    if (path === "/v1/publications") return send(200, { items: [...state.made.values()].map((m) => m.publication), nextCursor: null });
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
    id: `p${state.made.size + 1}`, status: "SCHEDULED", caption: request.caption, createdAt: new Date().toISOString(), dashboardUrl: "https://tapewing.com/app/new?post=p",
    destinations: request.accountIds.map((id) => {
      const a = ACCOUNTS.find((x) => x.id === id);
      return { accountId: id, platform: a.platform, handle: a.handle, status: request.waitForApproval ? "AWAITING_APPROVAL" : "SCHEDULED", publishAt: request.publishAt, url: null, error: null };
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
    "--at", "2099-07-01T18:00", "--tz", "Europe/Warsaw", "--youtube-title", "Five phrases", "--youtube-privacy", "unlisted", "--made-for-kids", "no", "--synthetic", "yes", "--json");
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).created, true);
  const [{ request }] = state.made.values();
  assert.deepEqual(request, {
    mediaId: "m1", accountIds: ["a-ig", "a-yt"], caption: "Everyone", captions: { youtube: "For YouTube" }, publishAt: "2099-07-01T16:00:00.000Z",
    youtube: { title: "Five phrases", privacy: "unlisted", madeForKids: false, syntheticMedia: true },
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
  const r = await run("publish", video(), "--to", "youtube", "--caption", "Try", "--for-approval", "--dry-run");
  assert.equal(r.code, 0);
  assert.match(r.out, /Nothing was sent/);
  assert.match(r.out, /as soon as possible, once an owner or admin approves it/);
  assert.deepEqual(state.requests.toSorted(), ["GET /v1/accounts", "GET /v1/key", "POST /v1/publications/check"]);
});

test("each command decides whether someone approves the post first", async () => {
  const args = ["publish", video(), "--to", "instagram,tiktok", "--caption", "Look", "--tiktok-privacy", "draft"];
  const dry = async (...more) => JSON.parse((await run(...args, "--dry-run", "--json", ...more)).out);
  assert.equal((await dry()).waitsForApproval, false);
  assert.equal((await dry("--for-approval")).waitsForApproval, true);
  assert.match((await run(...args, "--for-approval", "--dry-run")).out, /TikTok @lab\.tok\n.*you ask for a draft/);
  assert.match((await run(...args.slice(0, 6), "--for-approval", "--dry-run")).out, /whoever approves it chooses/);
  await run(...args, "--for-approval");
  await run(...args);
  assert.deepEqual([...state.made.values()].map((m) => m.request.waitForApproval), [true, undefined]);
  state.canPublish = false;
  assert.equal((await dry()).waitsForApproval, true);
});

test("TikTok gets what the command says, and nothing without it", async () => {
  const silent = await run("publish", video(), "--to", "tiktok", "--caption", "Try");
  assert.equal(silent.code, 2);
  assert.match(silent.err, /--tiktok-privacy public\|friends\|followers\|private, or --tiktok-privacy draft/);
  const both = await run("publish", video(), "--to", "tiktok,youtube", "--caption", "Try");
  assert.match(both.err, /YouTube needs[\s\S]*TikTok needs[\s\S]*--for-approval/);
  const args = ["publish", video(), "--to", "tiktok", "--caption", "Try", "--tiktok-privacy", "public"];
  assert.match((await run(...args)).err, /TikTok needs --tiktok-allow: what viewers may do/);
  assert.deepEqual(state.checked, []);
  const draft = ["publish", video(), "--to", "tiktok", "--caption", "Try", "--tiktok-privacy", "draft", "--dry-run"];
  assert.deepEqual(JSON.parse((await run(...draft, "--json")).out).request.tiktok, { privacy: "draft" });
  assert.match((await run(...draft)).out, /sent to your drafts, without the text/);
  const allows = async (...given) => JSON.parse((await run(...args, "--tiktok-allow", ...given, "--dry-run", "--json")).out).request.tiktok;
  assert.deepEqual(await allows("all"), { privacy: "public", allowComment: true, allowDuet: true, allowStitch: true });
  assert.deepEqual(await allows("none"), { privacy: "public", allowComment: false, allowDuet: false, allowStitch: false });
  assert.deepEqual(await allows("stitch, comment", "--tiktok-disclose", "your-brand"),
    { privacy: "public", allowComment: true, allowDuet: false, allowStitch: true, yourBrand: true, brandedContent: false });
  assert.match((await run(...args, "--tiktok-allow", "stitch,comment", "--tiktok-disclose", "your-brand", "--dry-run")).out,
    /visible to everyone, viewers may leave comments, stitches, promotes your own brand/);
  assert.match((await run(...args, "--tiktok-allow", "none", "--dry-run")).out, /no comments, duets or stitches$/m);
  assert.equal((await run(...args, "--tiktok-allow", "all")).code, 0);
  state.made.values().next().value.publication.destinations[0].toDrafts = true;
  assert.match((await run("status", "p1")).out, /in your TikTok drafts[\s\S]*paste it there/);
  for (const more of [[], ["--tiktok-privacy", "draft"], ["--for-approval"]]) {
    const refused = await run("publish", video(), "--to", "tiktok", "--caption", "Try", "--tiktok-allow", "comment", ...more);
    assert.equal(refused.code, 2);
    assert.match(refused.err, /for posts on the TikTok profile/);
  }
});

test("a rule is found out before the video is uploaded", async () => {
  state.refuse = "TikTok hasn’t approved Tapewing for public posts yet. Send the video as a draft.";
  const args = ["publish", video(), "--to", "tiktok", "--caption", "Try", "--tiktok-privacy", "public", "--tiktok-allow", "all"];
  for (const more of [[], ["--dry-run"]]) {
    const r = await run(...args, ...more);
    assert.equal(r.code, 1);
    assert.match(r.err, /^Nothing was posted\. TikTok hasn’t approved Tapewing/);
  }
  assert.equal(state.uploads.length + state.made.size, 0);
  assert.equal(state.checked[0].mediaId, undefined);
});

test("YouTube has its own title, description and details", async () => {
  const answers = ["--youtube-privacy", "public", "--made-for-kids", "no", "--synthetic", "no"];
  const args = ["publish", video(), "--to", "youtube", ...answers, "--youtube-title", "Ordering coffee", "--youtube-description", "Five phrases.\nToday.",
    "--youtube-tags", "coffee, spanish lesson,", "--youtube-language", "en", "--youtube-audio-language", "es-MX", "--youtube-category", "howto",
    "--youtube-license", "creative-commons", "--youtube-embeddable", "yes", "--youtube-public-stats", "no", "--youtube-notify", "no", "--paid-promotion", "no"];
  assert.match((await run(...args, "--dry-run")).out, /title +Ordering coffee\n +description +Five phrases\.\n +Today\.\n +tags +coffee, spanish lesson\n[\s\S]*category +Howto & Style/);
  assert.equal((await run(...args)).code, 0);
  const [{ request }] = state.made.values();
  assert.deepEqual(request, {
    mediaId: "m1", accountIds: ["a-yt"], caption: "Five phrases.\nToday.", captions: { youtube: "Five phrases.\nToday." },
    youtube: { title: "Ordering coffee", privacy: "public", madeForKids: false, syntheticMedia: false, paidPromotion: false, tags: ["coffee", "spanish lesson"], categoryId: "26",
      language: "en", audioLanguage: "es-MX", license: "creativeCommon", embeddable: true, publicStats: false, notifySubscribers: false },
  });
  const refused = async (words, ...more) => {
    const r = await run("publish", video(), "--to", "youtube", ...answers, ...more);
    assert.equal(r.code, 2, r.out);
    assert.match(r.err, words);
  };
  await refused(/YouTube needs --youtube-title <text>\./, "--caption", "x");
  await refused(/Add the text: --caption for every platform or --youtube-description/, "--youtube-title", "x");
  await refused(/up to 100 characters; this one has 101/, "--caption", "x", "--youtube-title", "я".repeat(101));
  await refused(/--youtube-category can be Film & Animation/, "--caption", "x", "--youtube-title", "x", "--youtube-category", "cooking");
  await refused(/language code/, "--caption", "x", "--youtube-title", "x", "--youtube-language", "english");
  await refused(/older name/, "--youtube-title", "x", "--youtube-description", "x", "--caption-youtube", "y");
});

test("a cover goes to each platform the way it takes one", async () => {
  const picture = join(dir, "cover.png");
  await writeFile(picture, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(100)]));
  const profile = ["--tiktok-privacy", "public", "--tiktok-allow", "all"];
  const answers = ["--youtube-title", "T", "--youtube-privacy", "public", "--made-for-kids", "no", "--synthetic", "no"];
  const to = (platforms, ...more) => run("publish", video(), "--to", platforms, "--caption", "Cover", ...more);
  const all = ["youtube,instagram,tiktok", ...answers, ...profile, "--cover", picture, "--cover-at", "2.5"];
  assert.match((await to(...all, "--dry-run")).out, /YouTube @lab[\s\S]*cover +cover\.png[\s\S]*Instagram @lab[\s\S]*cover +cover\.png[\s\S]*TikTok @lab\.tok[\s\S]*cover +the frame at 2\.5 s/);
  assert.equal(state.covers.length, 0);
  assert.equal((await to(...all)).code, 0);
  await to(...all);
  assert.equal(state.made.size, 1, "the same picture makes the same publication");
  assert.deepEqual([...state.made.values()][0].request.cover, { atMs: 2500, imageId: "c1" });
  assert.deepEqual(state.covers[0], { type: "image/png", size: 108 });
  await writeFile(picture, Buffer.concat([Buffer.from("ffd8ffe0", "hex"), Buffer.alloc(100)]));
  await to(...all);
  assert.equal(state.made.size, 2, "another picture is another publication");
  assert.equal(state.covers.at(-1).type, "image/jpeg");

  assert.match((await to("youtube,instagram", ...answers, "--cover-at", "1", "--dry-run")).out, /YouTube takes only a picture[\s\S]*--cover <image>/);
  assert.match((await to("instagram,tiktok", "--tiktok-privacy", "draft", "--cover", picture, "--dry-run")).out, /cover of the TikTok draft in the TikTok app/);
  await writeFile(join(dir, "cover.gif"), "GIF89a");
  for (const [words, ...args] of [
    [/not a picture\. Say which one, in seconds: --cover-at 2\.5, or --cover-at 0/, "youtube,tiktok", ...answers, ...profile, "--cover", picture],
    [/TikTok takes a frame/, "tiktok", ...profile, "--cover", picture], [/YouTube takes a picture as the cover, not a frame/, "youtube", ...answers, "--cover-at", "1"],
    [/in the TikTok app, so leave/, "tiktok", "--tiktok-privacy", "draft", "--cover-at", "1"], [/not both: Instagram takes the picture/, "instagram", "--cover", picture, "--cover-at", "1"],
    [/isn’t a JPEG or PNG/, "instagram", "--cover", join(dir, "cover.gif")], [/no picture at/, "instagram", "--cover", "nope.png"], [/in seconds, such as 2\.5/, "instagram", "--cover-at", "1:20"],
  ]) {
    const r = await to(...args);
    assert.equal(r.code, 2, r.out);
    assert.match(r.err, words);
  }
});

test("posting now waits for the platforms and shows how it went", async () => {
  state.statuses = ["PROCESSING", "PROCESSING", "PUBLISHED"];
  const done = await run("publish", video(), "--to", "instagram", "--caption", "Wait");
  assert.equal(done.code, 0);
  assert.match(done.err, /Uploading clip\.mp4 \(0\.3 MB\)…\nUploaded clip\.mp4 \(0\.3 MB\)\.\nInstagram @lab: waiting to be sent\nInstagram @lab: sent, Instagram is processing it$/);
  assert.match(done.out, /^✓ Instagram @lab: published/);
  const asked = () => state.requests.filter((r) => r === "GET /v1/publications/p2").length;
  assert.equal(JSON.parse((await run("publish", video(), "--to", "instagram", "--caption", "Leave", "--no-wait", "--json")).out).publication.destinations[0].status, "SCHEDULED");
  assert.equal(asked(), 0);
  for (const more of [["--at", "2099-01-01T10:00:00Z"], ["--for-approval"]]) {
    const r = await run("publish", video(), "--to", "instagram", "--caption", "Later", ...more);
    assert.equal(r.code, 0);
    assert.match(r.out, more.length === 2 ? /goes out 1 Jan 2099/ : /awaiting approval[\s\S]*approves it here/);
  }
  assert.ok(!state.requests.includes("GET /v1/publications/p3") && !state.requests.includes("GET /v1/publications/p4"));
});

test("at a terminal the progress is drawn over itself and gives way to the result", async () => {
  state.statuses = ["PROCESSING", "PUBLISHED"];
  const drawn = [];
  const out = [];
  const code = await main(["publish", video(), "--to", "instagram", "--caption", "Watch"], {
    env: { TAPEWING_KEY: KEY, TAPEWING_API_URL: url, XDG_STATE_HOME: join(dir, "state"), XDG_CONFIG_HOME: join(dir, "config"), TAPEWING_KEYCHAIN: "off" },
    out: (s) => out.push(s), err: (s) => drawn.push(`${s}\n`), pause: async () => {}, screen: { columns: 60, write: (s) => drawn.push(s) },
  });
  assert.equal(code, 0);
  // What a person sees once everything is redrawn: a small terminal in five lines.
  let screen = [""];
  for (const part of drawn.join("").split(/(\x1b\[\d+A\x1b\[0J|\n)/)) {
    const up = /^\x1b\[(\d+)A/.exec(part);
    if (up) screen = [...screen.slice(0, -1 - Number(up[1])), ""];
    else if (part === "\n") screen.push("");
    else screen[screen.length - 1] += part;
  }
  assert.deepEqual(screen, ["Uploaded clip.mp4 (0.3 MB).", ""]);
  assert.match(drawn.join(""), /█{20} 100% of 0\.3 MB[\s\S]*Instagram is processing it[\s\S]*Ctrl\+C/);
  assert.ok(drawn.join("").split("\n").every((l) => l.replace(/\x1b\[\d*[a-zA-Z]/g, "").length < 60));
  assert.match(out.join("\n"), /✓ Instagram @lab: published/);
});

test("failures and time running out have their own exit codes", async () => {
  state.statuses = ["FAILED"];
  const failed = await run("publish", video(), "--to", "instagram", "--caption", "Fails");
  assert.equal(failed.code, 1);
  assert.match(failed.out, /✗ Instagram @lab: failed[\s\S]*--to instagram:@lab --again/);
  const latest = (await run("list")).out;
  assert.match(latest, /^Fails {2}\(just now, p1\)\n {2}✗ Instagram @lab: failed$/);
  state.statuses = ["PROCESSING"];
  const late = await run("status", "p1", "--wait", "--timeout", "0.001");
  assert.equal(late.code, 3);
  assert.match(late.out, /Not finished yet\. See how it ends: tapewing status p1 --wait/);
  assert.equal((await run("status", "p1")).code, 0);
});

test("YouTube's missing answers are named as flags", async () => {
  const early = await run("publish", video(), "--to", "youtube", "--caption", "x", "--youtube-privacy", "public");
  assert.equal(early.code, 2);
  assert.match(early.err, /YouTube needs --youtube-title <text>, --made-for-kids yes\|no, --synthetic yes\|no[\s\S]*--for-approval/);
  assert.equal(state.uploads.length, 0);
  state.failNext.push({ path: "POST /v1/publications/check", status: 422, detail: "YouTube needs youtube.privacy (public, unlisted or private), youtube.madeForKids and youtube.syntheticMedia (true for realistic altered or AI-made content)." });
  const r = await run("publish", video(), "--to", "youtube", "--caption", "x", "--for-approval", "--json");
  assert.match(JSON.parse(r.out).error.message, /--youtube-privacy .*--made-for-kids yes\|no and --synthetic yes\|no \(yes for/);
});

test("wrong commands are refused before anything is sent", async () => {
  for (const args of [
    ["publish", video(), "--caption", "x"], ["publish", video(), "--to", "youtube"], ["publish", "missing.mp4", "--to", "youtube", "--caption", "x"],
    ["publish", video(), "--to", "youtube", "--caption", "x", "--capton-youtube", "typo"], ["publish", video(), "--to", "youtube", "--caption", "two", "words"],
    ["publish", video(), "--to", "youtube", "--caption", "x", "--made-for-kids", "maybe"], ["publish", video(), "--to", "youtube", "--caption", "x", "--at", "2099-01-01T10:00"],
    ["publish", video(), "--to", "youtube", "--caption", "x", "--instagram-feed", "no"], ["publish", video(), "--to", "instagram", "--caption", "x", "--wait", "--no-wait"],
    ["publish", video(), "--to", "youtube", "--caption", "x", "--tiktok-privacy", "public"], ["publish", video(), "--to", "tiktok", "--caption", "x", "--tiktok-privacy", "everyone"],
    ["publish", video(), "--to", "tiktok", "--caption", "x", "--tiktok-privacy", "public", "--tiktok-allow", "likes"], ["publish", video(), "--to", "nobody", "--caption", "x"],
    ["constructor"], ["status"], ["list", "--limit", "0"],
  ]) {
    assert.equal((await run(...args)).code, 2, args.join(" "));
  }
  assert.ok(state.requests.every((r) => ["GET /v1/accounts", "GET /v1/key"].includes(r)));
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
