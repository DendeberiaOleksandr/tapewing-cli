import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { teachClaude } from "./claude.js";
import { CliError } from "./errors.js";
import { login, logout, remember } from "./login.js";
import { Cancelled, bold, dim } from "./prompt.js";
import { CATEGORIES, LANGUAGE, TITLE_MAX } from "./publish.js";
import { publishAt } from "./time.js";
import { PLATFORMS, label, where } from "./words.js";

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
  // For those who signed in before tapewing did this by itself.
  if (!ctx.env.TAPEWING_KEY) await teachClaude(ctx);
  const connected = accounts.filter((a) => a.status === "CONNECTED");
  prompt.say(`${bold(about.workspace)}  ${dim(connected.length ? connected.map(where).join(" · ") : "no accounts connected yet")}`);
  if (accounts.length > connected.length) prompt.say(dim(`Not connected: ${accounts.filter((a) => a.status !== "CONNECTED").map(where).join(", ")}`));
  const publish = { label: "Publish a video", value: "publish" };
  const connect = { label: "Connect an account", value: "connect", hint: "opens Tapewing in your browser" };
  const choice = await prompt.select("What would you like to do?", [
    ...(connected.length ? [publish, connect] : [connect]),
    { label: "Latest publications", value: "list" },
    ...(ctx.env.TAPEWING_KEY ? [] : [{ label: "Sign out", value: "logout" }]),
    { label: "Quit", value: "quit" },
  ]);
  prompt.say("");
  if (choice === "publish") await back(ctx, () => publishVideo(ctx, run, about, connected));
  if (choice === "connect") await back(ctx, () => connectAccount(ctx, about));
  if (choice === "list") await run(["list", "--limit", "10"]);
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
  const file = await existing(prompt, "Video", "MP4, MOV or WebM; you can drag the file here");
  const chosen = await prompt.many("Where to?", accounts.map((a) => ({ label: where(a), value: a })));
  const platforms = PLATFORMS.filter((p) => chosen.some((a) => a.platform === p));
  const args = ["publish", file, "--to", chosen.map((a) => a.id).join(",")];
  const flag = (name, value) => args.push(`--${name}=${value}`);
  const caption = await askTexts(prompt, platforms, flag);
  if (platforms.includes("YOUTUBE")) await askYouTube(prompt, caption, flag);
  // While a post waits, its approver answers this in Tapewing.
  const audience = platforms.includes("TIKTOK") && about.canPublish ? await askTikTok(prompt, chosen, flag) : null;
  await askCover(prompt, { picture: platforms.some((p) => p !== "TIKTOK"), profile: platforms.includes("TIKTOK") && audience !== "draft", instagram: platforms.includes("INSTAGRAM") }, flag);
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
  prompt.say("");
  if (send) await run(send);
}

/** The text for TikTok and Instagram. YouTube has a title and a description instead. */
async function askTexts(prompt, platforms, flag) {
  const others = platforms.filter((p) => p !== "YOUTUBE");
  if (!others.length) return "";
  const caption = await prompt.text("Caption", { hint: `for ${others.map(label).join(" and ")}; \\n starts a new line`, check: needed });
  flag("caption", unfold(caption));
  if (others.length > 1 && !(await prompt.yes(`The same text on ${others.map(label).join(" and ")}?`))) {
    for (const p of others) {
      const own = await prompt.text(`Text for ${label(p)}`, { suggested: caption, check: needed });
      if (own !== caption) flag(`caption-${p.toLowerCase()}`, unfold(own));
    }
  }
  return caption;
}

async function askYouTube(prompt, caption, flag) {
  const first = [...caption.split("\\n")[0].trim()].slice(0, TITLE_MAX).join("");
  flag("youtube-title", await prompt.text("YouTube title", { hint: `up to ${TITLE_MAX} characters`, suggested: first, check: (s) => {
    if ([...needed(s)].length > TITLE_MAX) throw new Error(`That has ${[...s].length} characters. YouTube takes ${TITLE_MAX}.`);
    return s;
  } }));
  flag("youtube-description", unfold(await prompt.text("YouTube description", { hint: "\\n starts a new line", suggested: caption, check: needed })));
  const tags = await prompt.text("YouTube tags", { hint: "separated by commas, or leave it empty" });
  if (tags) flag("youtube-tags", tags);
  const language = await prompt.text("Language of the video", { hint: "a code such as en, ru or es, or leave it empty", check: (s) => {
    if (s && !LANGUAGE.test(s)) throw new Error("Use a code, such as en for English or ru for Russian.");
    return s;
  } });
  if (language) ["youtube-language", "youtube-audio-language"].forEach((name) => flag(name, language));
  flag("youtube-privacy", await prompt.select("Who can watch it on YouTube?", ["public", "unlisted", "private"].map((v) => ({ label: v[0].toUpperCase() + v.slice(1), value: v }))));
  flag("made-for-kids", (await prompt.yes("Is it made for kids?", false)) ? "yes" : "no");
  flag("synthetic", (await prompt.yes("Does it show realistic altered or AI-made content?", false)) ? "yes" : "no");
  if (!(await prompt.yes("Set the category, a paid promotion or other YouTube details?", false))) return;
  const category = await prompt.select("Category", Object.entries(CATEGORIES).map(([value, name]) => ({ label: name, value })).sort((a, b) => (b.value === "22") - (a.value === "22")));
  flag("youtube-category", category);
  const extras = await prompt.many("Mark what applies", [
    { label: "It has a paid promotion", value: ["paid-promotion", "yes"] }, { label: "Creative Commons license", value: ["youtube-license", "creative-commons"] },
    { label: "Don’t let other sites embed it", value: ["youtube-embeddable", "no"] }, { label: "Hide the number of likes", value: ["youtube-public-stats", "no"] },
    { label: "Don’t notify subscribers", value: ["youtube-notify", "no"] },
  ], { none: true });
  extras.forEach(([name, value]) => flag(name, value));
}

/** TikTok wants a person to choose all of this, so nothing is marked beforehand. */
async function askTikTok(prompt, chosen, flag) {
  const accounts = chosen.filter((a) => a.platform === "TIKTOK");
  accounts.map((a) => a.note).filter((note, i, all) => note && all.indexOf(note) === i).forEach((note) => prompt.say(dim(note)));
  const audience = await prompt.select("Who can see it on TikTok?", [
    { label: "Everyone", value: "public" }, { label: "Friends", value: "friends" }, { label: "Followers", value: "followers" }, { label: "Only me", value: "private" },
    { label: "Nobody yet, send a draft", value: "draft", hint: "you add the text and post it from the TikTok app" },
  ].filter((c) => accounts.every((a) => !a.tiktokPrivacy || a.tiktokPrivacy.includes(c.value))));
  flag("tiktok-privacy", audience);
  if (audience === "draft") return audience;
  prompt.say(dim("Posting to TikTok means you agree to its Music Usage Confirmation: https://www.tiktok.com/legal/page/global/music-usage-confirmation/en"));
  const allow = await prompt.many("What may viewers do on TikTok?", [["Comment", "comment"], ["Duet", "duet"], ["Stitch", "stitch"]].map(([name, value]) => ({ label: name, value })), { none: true });
  flag("tiktok-allow", allow.join(",") || "none");
  const promotes = await prompt.many("Does it promote anything?", [{ label: "Your own brand", value: "your-brand" }, { label: "Another brand, for something of value", value: "branded-content" }], { none: true });
  if (promotes.length) flag("tiktok-disclose", promotes.join(","));
  return audience;
}

async function askCover(prompt, { picture, profile, instagram }, flag) {
  const kinds = [
    { label: "Let each platform choose", value: null },
    ...(picture ? [{ label: "A picture", value: "picture", hint: profile ? "and a frame for TikTok, which takes no pictures" : "JPEG or PNG" }] : []),
    ...(profile || instagram ? [{ label: "A frame of the video", value: "frame" }] : []),
  ];
  if (kinds.length === 1) return;
  const kind = await prompt.select("Cover", kinds);
  if (kind === "picture") flag("cover", await existing(prompt, "Picture", "JPEG or PNG, best 1080×1920; you can drag the file here"));
  if (kind === "frame" || (kind && profile)) {
    flag("cover-at", await prompt.text(kind === "frame" ? "Which second of the video?" : "Which second of the video for TikTok?", { hint: "such as 2.5; 0 is the first frame", check: (s) => {
      const second = s.replace(",", ".");
      if (!/^\d+(\.\d+)?$/.test(second)) throw new Error("Write a number of seconds, such as 2.5.");
      return second;
    } }));
  }
}

const existing = (prompt, question, hint) => prompt.text(question, {
  hint,
  check: async (typed) => {
    const path = resolve(dropped(typed));
    if (!typed || !(await access(path).then(() => true, () => false))) throw new Error(`There is no file at ${typed || "that path"}.`);
    return path;
  },
});

function needed(s) {
  if (!s) throw new Error("Write something here.");
  return s;
}

/** A question takes one line, so people write \n where a new one starts. */
const unfold = (s) => s.replaceAll("\\n", "\n");

/** The path as the terminal pastes a dropped file: quoted, or with escaped spaces. */
export function dropped(typed) {
  const quoted = /^(['"])(.*)\1$/.exec(typed);
  if (quoted) return quoted[2];
  const path = process.platform === "win32" ? typed : typed.replace(/\\(.)/g, "$1");
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}
