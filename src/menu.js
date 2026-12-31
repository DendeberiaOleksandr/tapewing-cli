import { access, copyFile, mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CliError } from "./errors.js";
import { login, logout, remember } from "./login.js";
import { Cancelled, bold, dim } from "./prompt.js";
import { publishAt } from "./time.js";

const SKILL = fileURLToPath(new URL("../skills/publish-video/SKILL.md", import.meta.url));
const NAMES = { TIKTOK: "TikTok", YOUTUBE: "YouTube", INSTAGRAM: "Instagram" };

/** What `tapewing` shows a person who typed nothing else. `run` runs a command as if it had been typed. */
export async function menu(ctx, run) {
  const { prompt } = ctx;
  prompt.say(`\n${bold("Tapewing")}  ${dim("Publish short videos to YouTube Shorts, Instagram Reels and TikTok")}\n`);
  for (;;) {
    try {
      const next = await screen(ctx, run);
      if (next === "quit") return 0;
      prompt.say("");
    } catch (e) {
      if (e instanceof Cancelled) return 0;
      throw e;
    }
  }
}

async function screen(ctx, run) {
  const { prompt } = ctx;
  const api = await ctx.signedIn();
  if (!api) return welcome(ctx);
  let about, accounts;
  try {
    [about, accounts] = await Promise.all([api.key(), api.accounts()]);
  } catch (e) {
    if (e.status !== 401) throw e;
    if (ctx.env.TAPEWING_KEY) throw new CliError("The key in TAPEWING_KEY doesn’t work any more. Change it, or unset it to sign in here.");
    prompt.say("Your access was ended in Tapewing. Sign in again.");
    await ctx.credentials.forget(ctx.base);
    return welcome(ctx);
  }
  const connected = accounts.filter((a) => a.status === "CONNECTED");
  prompt.say(`${bold(about.workspace)}  ${dim(connected.length ? connected.map((a) => `${NAMES[a.platform]} @${a.handle}`).join(" · ") : "no accounts connected yet")}`);
  if (accounts.length > connected.length) prompt.say(dim(`Not connected: ${accounts.filter((a) => a.status !== "CONNECTED").map((a) => `${NAMES[a.platform]} @${a.handle}`).join(", ")}`));
  const publish = { label: "Publish a video", value: "publish" };
  const connect = { label: "Connect an account", value: "connect", hint: "opens Tapewing in your browser" };
  const choice = await prompt.select("What would you like to do?", [
    ...(connected.length ? [publish, connect] : [connect]),
    { label: "Latest publications", value: "list" },
    { label: "Set up an AI agent", value: "agent" },
    ...(ctx.env.TAPEWING_KEY ? [] : [{ label: "Sign out", value: "logout" }]),
    { label: "Quit", value: "quit" },
  ]);
  prompt.say("");
  if (choice === "publish") await back(ctx, () => publishVideo(ctx, run, about, connected));
  if (choice === "connect") await back(ctx, () => connectAccount(ctx, about));
  if (choice === "list") await run(["list", "--limit", "10"]);
  if (choice === "agent") await back(ctx, () => setUpAgent(ctx));
  if (choice === "logout") await logout(ctx);
  return choice;
}

/** Leaving a question returns to the menu. */
async function back({ prompt }, step) {
  try {
    await step();
  } catch (e) {
    if (e instanceof Cancelled) prompt.say(dim("Never mind."));
    else if (e instanceof CliError) prompt.say(e.message);
    else throw e;
  }
}

async function welcome(ctx) {
  const { prompt } = ctx;
  const choice = await prompt.select("Connect this computer to Tapewing", [
    { label: "Sign in with your browser", value: "login" },
    { label: "Paste an API key", value: "paste" },
    { label: "Quit", value: "quit" },
  ]);
  if (choice === "login") await back(ctx, () => login(ctx));
  if (choice === "paste") {
    await back(ctx, async () => {
      const key = await prompt.text("API key", { secret: true, hint: "it stays hidden while you paste" });
      await remember(ctx, { key, made: "pasted" });
    });
  }
  return choice;
}

async function connectAccount({ prompt, open }, about) {
  const url = `${about.appUrl}/accounts`;
  prompt.say(`TikTok, YouTube and Instagram ask you to sign in on their own pages, so this happens in your browser:\n${url}`);
  await open(url);
  await prompt.select("When you’re done there", [{ label: "Refresh", value: true }]);
}

/** Asks for what `tapewing publish` takes, shows it, and runs it only after a yes. */
async function publishVideo({ prompt, zone }, run, about, accounts) {
  const file = await prompt.text("Video", {
    hint: "MP4, MOV or WebM; you can drag the file here",
    check: async (typed) => {
      const path = resolve(dropped(typed));
      if (!typed || !(await access(path).then(() => true, () => false))) throw new Error(`There is no file at ${typed || "that path"}.`);
      return path;
    },
  });
  const chosen = await prompt.many("Where to?", accounts.map((a) => ({ label: `${NAMES[a.platform]} @${a.handle}`, value: a })));
  const platforms = Object.keys(NAMES).filter((p) => chosen.some((a) => a.platform === p));
  const needed = (s) => {
    if (!s) throw new Error("Write something here.");
    return s;
  };
  const args = ["publish", file, "--to", chosen.map((a) => a.id).join(",")];
  const flag = (name, value) => args.push(`--${name}=${value}`);
  flag("caption", await prompt.text("Caption", { check: needed }));
  if (platforms.length > 1 && !(await prompt.yes("The same text on every platform?"))) {
    for (const p of platforms) {
      const own = await prompt.text(`Text for ${NAMES[p]}`, { hint: "leave empty to use the caption" });
      if (own) flag(`caption-${p.toLowerCase()}`, own);
    }
  }
  if (platforms.includes("YOUTUBE")) {
    flag("youtube-privacy", await prompt.select("Who can watch it on YouTube?", ["public", "unlisted", "private"].map((v) => ({ label: v[0].toUpperCase() + v.slice(1), value: v }))));
    flag("made-for-kids", (await prompt.yes("Is it made for kids?", false)) ? "yes" : "no");
    flag("synthetic", (await prompt.yes("Does it show realistic altered or AI-made content?", false)) ? "yes" : "no");
  }
  // While a post waits, its approver answers this in Tapewing.
  const audience = platforms.includes("TIKTOK") && about.canPublish && await prompt.select("Who can see it on TikTok?", [
    { label: "Everyone", value: "public" }, { label: "Friends", value: "friends" }, { label: "Followers", value: "followers" }, { label: "Only me", value: "private" },
    { label: "Nobody yet, send a draft", value: "draft", hint: "you add the text and post it from the TikTok app" },
  ]);
  if (audience) flag("tiktok-privacy", audience);
  if (audience && audience !== "draft") {
    prompt.say(dim("Posting to TikTok means you agree to its Music Usage Confirmation: https://www.tiktok.com/legal/page/global/music-usage-confirmation/en"));
    const allow = await prompt.many("What may viewers do?", [["Comment", "comment"], ["Duet", "duet"], ["Stitch", "stitch"]].map(([label, value]) => ({ label, value })), { none: true });
    if (allow.length) flag("tiktok-allow", allow.join(","));
    const promotes = await prompt.many("Does it promote anything?", [{ label: "Your own brand", value: "your-brand" }, { label: "Another brand, for something of value", value: "branded-content" }], { none: true });
    if (promotes.length) flag("tiktok-disclose", promotes.join(","));
  }
  if (await prompt.select("When?", [{ label: about.canPublish ? "Now" : "As soon as it’s approved", value: false }, { label: "At a set time", value: true }])) {
    flag("at", await prompt.text("Date and time", { hint: `such as 2027-02-02 18:00, ${zone} time`, check: (s) => publishAt(s, /(Z|[+-]\d{2}:\d{2})$/.test(s) ? undefined : zone) }));
  }
  prompt.say("");
  if ((await run([...args, "--dry-run"])) !== 0) return;
  prompt.say("");
  if (!about.canPublish) {
    if (await prompt.yes("Send it for approval?")) await run(args);
    return;
  }
  const send = await prompt.select("Ready?", [
    { label: "Publish it", value: args },
    { label: "Send it for approval first", value: [...args, "--for-approval"], hint: "an owner or admin approves it in Tapewing" },
    { label: "Don’t post it", value: null },
  ]);
  if (send) await run(send);
}

/** The path as the terminal pastes a dropped file: quoted, or with escaped spaces. */
export function dropped(typed) {
  const quoted = /^(['"])(.*)\1$/.exec(typed);
  if (quoted) return quoted[2];
  const path = process.platform === "win32" ? typed : typed.replace(/\\(.)/g, "$1");
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

async function setUpAgent({ prompt, env }) {
  const target = join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills", "tapewing-publish-video", "SKILL.md");
  const agent = await prompt.select("Which agent?", [
    { label: "Claude Code", value: "claude", hint: "adds a skill for all your projects" },
    { label: "Another agent", value: "other" },
  ]);
  if (agent === "other") {
    prompt.say(`Give your agent these instructions:\n${SKILL}\nIt needs to be able to run commands on this computer.`);
    return;
  }
  const [mine, theirs] = await Promise.all([SKILL, target].map((p) => readFile(p, "utf8").catch(() => null)));
  if (theirs !== null && theirs !== mine && !(await prompt.yes(`${target} is different from this version. Replace it?`, false))) return;
  await mkdir(join(target, ".."), { recursive: true });
  await copyFile(SKILL, target);
  prompt.say(`Added ${target}\nStart a new Claude Code session and ask it to publish a video. It can use the access you gave this computer.`);
}
