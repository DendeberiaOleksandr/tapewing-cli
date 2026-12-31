import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import { main } from "../src/cli.js";
import { dropped } from "../src/menu.js";
import { Cancelled, Prompt } from "../src/prompt.js";

const NEW_KEY = "tapewing_sk_made_by_login";
let dir, server, url, state;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "tapewing-login-"));
  state = { answers: ["PENDING", "PENDING", "APPROVED"], keys: new Set(["tapewing_sk_pasted"]), made: [], opened: [], canPublish: false };
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString();
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    const key = req.headers.authorization?.slice(7);
    const call = `${req.method} ${req.url.split("?")[0]}`;
    if (call === "POST /v1/cli-logins") {
      assert.equal(key, undefined);
      return send(201, { deviceCode: "device-secret", userCode: "BCDF-GHJK", verificationUrl: `${url}/cli/BCDF-GHJK`, expiresAt: new Date(Date.now() + 600_000), intervalSeconds: 3 });
    }
    if (call === "POST /v1/cli-logins/collect") {
      assert.deepEqual(JSON.parse(raw), { deviceCode: "device-secret" });
      const status = state.answers.shift() ?? "EXPIRED";
      if (status === "APPROVED") state.keys.add(NEW_KEY);
      return send(200, { status, secret: status === "APPROVED" ? NEW_KEY : null });
    }
    if (!state.keys.has(key)) return send(401, { detail: "This API key doesn’t work." });
    if (call === "GET /v1/key") return send(200, { name: "k", workspace: "Coffee Lab", canPublish: state.canPublish, appUrl: `${url}/app` });
    if (call === "DELETE /v1/key") return state.keys.delete(key), send(204);
    if (call === "GET /v1/accounts") {
      return send(200, { items: [{ id: "a-yt", platform: "YOUTUBE", handle: "lab", status: "CONNECTED" }, { id: "a-tt", platform: "TIKTOK", handle: "lab.tok", status: "CONNECTED", ...state.tiktok }] });
    }
    if (call === "POST /v1/publications/check") return send(204);
    if (call === "POST /v1/covers") return send(201, { id: "c1" });
    if (call === "POST /v1/media") return send(201, { media: { id: "m1" }, upload: { url: `${url}/storage`, method: "PUT", headers: {} } });
    if (call === "GET /v1/media/m1") return send(200, { id: "m1", status: "UPLOADED", issues: {} });
    if (call === "POST /v1/publications") {
      state.made.push(JSON.parse(raw));
      return send(201, { id: "p1", caption: "", dashboardUrl: url, destinations: [{ platform: "YOUTUBE", handle: "lab", status: state.canPublish ? "PUBLISHED" : "AWAITING_APPROVAL" }] });
    }
    send(404, { detail: "Not found." });
  });
  // Storage takes no key, so it answers before the check above.
  const [answer] = server.listeners("request");
  server.removeAllListeners("request");
  server.on("request", (req, res) => (req.url === "/storage" ? (req.resume(), req.on("end", () => res.end())) : answer(req, res)));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true });
});

const env = () => ({ TAPEWING_API_URL: url, TAPEWING_KEYCHAIN: "off", XDG_CONFIG_HOME: join(dir, "config"), XDG_STATE_HOME: join(dir, "state"), CLAUDE_CONFIG_DIR: join(dir, "claude") });
const saved = () => join(dir, "config", "tapewing", "credentials.json");

async function run(args, more = {}) {
  const out = [];
  const say = (s) => out.push(s);
  const code = await main(args, { env: { ...env(), ...more.env }, out: say, err: say, pause: async () => {}, open: async (u) => state.opened.push(u), prompt: more.prompt ?? null });
  return { code, text: out.join("\n") };
}

/** Answers questions in order by their words, and fails on one it didn't expect. */
function scripted(...answers) {
  const said = [];
  const next = (question) => {
    if (!answers.length) throw new Cancelled();
    const [expected, answer] = answers.shift();
    assert.ok(question.startsWith(expected), `asked “${question}”, expected “${expected}”`);
    return answer;
  };
  return {
    said, left: answers,
    say: (s) => said.push(s),
    select: async (q, choices) => {
      const wanted = next(q);
      const found = choices.find((c) => c.label === wanted);
      assert.ok(found, `no “${wanted}” among ${choices.map((c) => c.label)}`);
      return found.value;
    },
    many: async (q, choices) => { const wanted = next(q); return choices.filter((c) => wanted.includes(c.label)).map((c) => c.value); },
    yes: async (q) => next(q),
    text: async (q, { check = (s) => s, suggested } = {}) => { const answer = next(q); return check(typeof answer === "function" ? answer(suggested) : answer); },
  };
}

test("signing in shows the code, opens the page and keeps the key to itself", async () => {
  const r = await run(["login"]);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /BCDF-GHJK/);
  assert.match(r.text, /Signed in to Coffee Lab/);
  assert.doesNotMatch(r.text, /tapewing_sk_|device-secret/);
  assert.deepEqual(state.opened, [`${url}/cli/BCDF-GHJK`]);
  // Windows has no such modes; there the file is private because the user's folder is.
  if (process.platform !== "win32") assert.equal((await stat(saved())).mode & 0o777, 0o600);
  assert.match((await run(["accounts"])).text, /YOUTUBE\s+@lab/);
});

test("a refused or expired code signs nobody in", async () => {
  for (const [answer, words] of [["DENIED", /refused/], ["EXPIRED", /expired/]]) {
    state.answers = ["PENDING", answer];
    const r = await run(["login"]);
    assert.equal(r.code, 1);
    assert.match(r.text, words);
  }
  assert.equal((await run(["accounts"])).code, 2);
});

test("signing in again ends the earlier access, signing out ends this one", async () => {
  await run(["login"]);
  const file = JSON.parse(await readFile(saved(), "utf8"));
  state.keys.add("tapewing_sk_earlier");
  await writeFile(saved(), JSON.stringify({ ...file, [url]: "login:tapewing_sk_earlier" }));
  state.answers = ["APPROVED"];
  await run(["login"]);
  assert.deepEqual([...state.keys], ["tapewing_sk_pasted", NEW_KEY]);
  assert.match((await run(["logout"])).text, /no longer works/);
  assert.deepEqual([...state.keys], ["tapewing_sk_pasted"]);
  assert.equal(await stat(saved()).catch(() => null), null);
});

test("TAPEWING_KEY goes before the saved key", async () => {
  await run(["login"]);
  assert.equal((await run(["accounts"], { env: { TAPEWING_KEY: "tapewing_sk_wrong" } })).code, 1);
});

test("the menu signs in with a pasted key, and signing out doesn't end that key for others", async () => {
  const prompt = scripted(["Connect this computer", "Paste an API key"], ["API key", "tapewing_sk_nope"], ["Connect this computer", "Paste an API key"],
    ["API key", "tapewing_sk_pasted"], ["What would you like", "Sign out"], ["Connect this computer", "Quit"]);
  assert.equal((await run([], { prompt })).code, 0);
  assert.equal(prompt.left.length, 0);
  assert.match(prompt.said.join("\n"), /doesn’t work[\s\S]*Signed in to Coffee Lab[\s\S]*still works/);
  assert.ok(state.keys.has("tapewing_sk_pasted"));
});

test("the menu publishes only after showing the post and hearing yes", async () => {
  await run(["login"]);
  // Both a video by name and a picture by content, so one path serves both questions.
  await writeFile(join(dir, "my clip.mp4"), Buffer.from("ffd8ffe0", "hex"));
  const clip = join(dir, "my clip.mp4");
  const pasted = process.platform === "win32" ? `"${clip}"` : clip.replaceAll(" ", "\\ ");
  const steps = (last) => [["What would you like", "Publish a video"], ["Video", pasted], ["Where to", ["YouTube @lab", "TikTok @lab.tok"]],
    ["Caption", "--not a flag\\nSecond line"], ["YouTube title", (suggested) => `${suggested}!`], ["YouTube description", "Hello"], ["YouTube tags", "a, b"], ["Language", "en"],
    ["Who can watch", "Unlisted"], ["Is it made for kids", false], ["Does it show", true], ["Set the category", true], ["Category", "Education"], ["Mark what applies", ["Don’t notify subscribers"]],
    ["Cover", "A picture"], ["Picture", pasted], ["Which second of the video for TikTok", "1,5"], ["When", "At a set time"], ["Date and time", "2099-01-02 18:00"], ["Send it", last], ["What would you like", "Quit"]];
  const no = scripted(...steps(false));
  assert.match((await run([], { prompt: no })).text, /Nothing was sent/);
  assert.equal(state.made.length, 0);
  const yes = scripted(...steps(true));
  const r = await run([], { prompt: yes });
  assert.equal(yes.left.length, 0, r.text);
  assert.equal(state.made.length, 1);
  const { publishAt, ...rest } = state.made[0];
  assert.match(publishAt, /^2099-01-0[123]T/);
  assert.deepEqual(rest, { mediaId: "m1", accountIds: ["a-tt", "a-yt"], caption: "--not a flag\nSecond line", captions: { youtube: "Hello" }, cover: { imageId: "c1", atMs: 1500 },
    youtube: { title: "--not a flag!", tags: ["a", "b"], language: "en", audioLanguage: "en", privacy: "unlisted", madeForKids: false, syntheticMedia: true, categoryId: "27", notifySubscribers: false } });
});

test("the menu asks who sees the video on TikTok when nobody approves it", async () => {
  state.canPublish = true;
  await run(["login"]);
  await writeFile(join(dir, "clip.mp4"), "video");
  const steps = (ready, ...tiktok) => scripted(["What would you like", "Publish a video"], ["Video", join(dir, "clip.mp4").replaceAll("\\", process.platform === "win32" ? "\\" : "\\\\")],
    ["Where to", ["TikTok @lab.tok"]], ["Caption", "Hello"], ...tiktok, ["When", "Now"], ["Ready", ready], ["What would you like", "Quit"]);
  const draft = steps("Publish it", ["Who can see it", "Nobody yet, send a draft"]);
  assert.match((await run([], { prompt: draft })).text, /sent to your drafts/);
  const profile = steps("Send it for approval first", ["Who can see it", "Everyone"], ["What may viewers", ["Comment"]], ["Does it promote", []], ["Cover", "A frame of the video"], ["Which second", "0"]);
  await run([], { prompt: profile });
  await run([], { prompt: steps("Don’t post it", ["Who can see it", "Nobody yet, send a draft"]) });
  assert.equal(draft.left.length + profile.left.length, 0);
  // Before TikTok's audit only what works is offered, with the reason.
  state.tiktok = { tiktokPrivacy: ["draft", "private"], note: "TikTok hasn’t approved Tapewing for public posts yet." };
  assert.match((await run([], { prompt: steps("Publish it", ["Who can see it", "Everyone"]) })).text, /no “Everyone” among Only me,Nobody yet/);
  const limited = steps("Don’t post it", ["Who can see it", "Nobody yet, send a draft"]);
  await run([], { prompt: limited });
  assert.match(limited.said.join("\n"), /hasn’t approved Tapewing for public posts/);
  assert.deepEqual(state.made.map((m) => m.waitForApproval), [undefined, true]);
  assert.deepEqual(state.made.map((m) => m.tiktok), [{ privacy: "draft" }, { privacy: "public", allowComment: true, allowDuet: false, allowStitch: false }]);
});

test("signing in lets Claude Code publish, and signing out takes that back", async () => {
  const skill = join(dir, "claude", "skills", "tapewing-publish-video", "SKILL.md");
  const read = () => readFile(skill, "utf8").catch(() => null);
  const login = () => ((state.answers = ["APPROVED"]), run(["login"]));
  // Nobody uses Claude Code here, so there is nothing to add and nothing to say.
  assert.doesNotMatch((await login()).text, /Claude/);
  assert.equal(await read(), null);

  // The menu catches up for those who signed in earlier, once.
  await mkdir(join(dir, "claude"));
  const visit = async () => { const prompt = scripted(["What would you like", "Quit"]); await run([], { prompt }); return prompt.said.join("\n"); };
  assert.match(await visit(), /Claude Code can publish for you now/);
  assert.match(await read(), /name: publish-video/);
  assert.doesNotMatch(await visit(), /Claude/);

  await run(["logout"]);
  assert.equal(await read(), null);
  const again = await login();
  assert.match(again.text, /Claude Code can publish for you now[\s\S]*signing out removes/);

  // An older version's instructions follow an update; a person's own changes and deletions stay.
  const note = join(dir, "state", "tapewing", "claude-skill");
  await writeFile(skill, "from an older version");
  await writeFile(note, createHash("sha256").update("from an older version").digest("hex"));
  await run(["accounts"]);
  assert.match(await read(), /name: publish-video/);
  await writeFile(skill, "my own notes");
  await run(["accounts"]);
  await visit();
  await run(["logout"]);
  assert.equal(await read(), "my own notes");
  assert.doesNotMatch((await login()).text, /Claude/);
  await rm(skill);
  await run(["logout"]);
  await login();
  await rm(skill);
  await visit();
  assert.equal(await read(), null);
});

test("Claude Code isn't told twice, or on servers", async () => {
  await mkdir(join(dir, "claude", "plugins"), { recursive: true });
  const skill = join(dir, "claude", "skills");
  await run([], { prompt: scripted(["What would you like", "Quit"]), env: { TAPEWING_KEY: "tapewing_sk_pasted" } });
  await writeFile(join(dir, "claude", "plugins", "installed_plugins.json"), '{"plugins":{"tapewing@tapewing":[{}]}}');
  assert.doesNotMatch((await run(["login"])).text, /Claude/);
  assert.equal(await stat(skill).catch(() => null), null);
  assert.match((await run(["--help"])).text, /AI agents: .*SKILL\.md$/);
});

test("without a person there is no menu", async () => {
  assert.match((await run([])).text, /tapewing login/);
});

test("arrows, space and Esc", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  output.resume();
  const prompt = new Prompt(input, output);
  const choices = ["one", "two", "three"].map((label) => ({ label, value: label }));
  const press = async (...keys) => { for (const k of keys) { await new Promise((r) => setImmediate(r)); input.write(k); } };
  const down = "\x1b[B", up = "\x1b[A";
  const answers = [];
  for (const [keys, ask] of [[[down, down, up, "\r"], () => prompt.select("?", choices)], [["3", "\r"], () => prompt.select("?", choices)], [["\r", " ", down, down, " ", "\r"], () => prompt.many("?", choices)]]) {
    const answer = ask();
    await press(...keys);
    answers.push(await answer);
  }
  assert.deepEqual(answers, ["two", "three", ["one", "three"]]);
  const all = prompt.many("?", choices);
  await press("a", " ", "\r");
  assert.deepEqual(await all, ["two", "three"]);
  const edited = prompt.text("?", { suggested: "Hello", check: (s) => { if (s === "Hello!") throw new Error("Not that."); return s; } });
  await press("!", "\r", "?", "\r");
  assert.equal(await edited, "Hello!?");
  const none = prompt.many("?", choices, { none: true });
  await press("\r");
  assert.deepEqual(await none, []);
  const left = prompt.select("?", choices);
  await press("\x03");
  await assert.rejects(left, Cancelled);
});

test("paths as terminals paste them", { skip: process.platform === "win32" }, () => {
  assert.equal(dropped("/a/my\\ clip\\(1\\).mp4"), "/a/my clip(1).mp4");
  assert.equal(dropped("'/a/my clip.mp4'"), "/a/my clip.mp4");
  assert.ok(dropped("~/x.mp4").endsWith("/x.mp4") && !dropped("~/x.mp4").startsWith("~"));
});
