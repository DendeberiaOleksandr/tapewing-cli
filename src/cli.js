import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Api, baseUrl } from "./api.js";
import { openInBrowser } from "./browser.js";
import { ClaudeSkill, SKILL } from "./claude.js";
import { Credentials } from "./credentials.js";
import { CliError, usage } from "./errors.js";
import { Uploads, sha256, uploaded, videoFile } from "./files.js";
import { login, logout } from "./login.js";
import { menu } from "./menu.js";
import { Prompt } from "./prompt.js";
import { publishAt } from "./time.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const PLATFORMS = ["TIKTOK", "YOUTUBE", "INSTAGRAM"];
/** Nothing more happens to a destination by itself: it is over, or a person has to act. */
const SETTLED = ["PUBLISHED", "FAILED", "UNKNOWN", "CANCELLED", "DRAFT", "AWAITING_APPROVAL"];

const HELP = `Publish short videos to YouTube Shorts, Instagram Reels and TikTok.

  tapewing                                  A menu, when you’re at a terminal
  tapewing login                            Connect this computer through your browser
  tapewing logout                           End its access
  tapewing accounts                         Accounts you can publish to
  tapewing upload <video>                   Upload and see what each platform says about the video
  tapewing publish <video> --to … --caption …
  tapewing status <id> [--wait]             Where a publication is, with links
  tapewing list [--limit 20] [--cursor …]   Latest publications
  tapewing cancel <id>                      Cancel one that hasn’t been sent

publish
  --to <list>              Platforms or accounts, separated by commas: youtube,instagram,@handle,tiktok:@handle
  --caption <text>         The text for every platform
  --caption-youtube <text> Other text on one platform; also --caption-instagram, --caption-tiktok
  --at <time>              When to post: 2027-02-02T18:00 with --tz, or 2027-02-02T18:00:00+01:00
                           Without it: as soon as possible
  --tz <zone>              Time zone of --at, such as Europe/Warsaw
  --for-approval           Don’t post yet: an owner or admin approves it in Tapewing first
  --youtube-privacy <v>    public, unlisted or private
  --made-for-kids <yes|no>      YouTube asks this about every video
  --synthetic <yes|no>          Realistic altered or AI-made content (YouTube)
  --paid-promotion <yes|no>     Paid placement or sponsor (YouTube)
  --youtube-title <text>   Without it: the first line of the text
  --youtube-tags <list>    Separated by commas
  --instagram-feed <yes|no>     Also show the reel in the feed and profile grid
  --instagram-cover-ms <n>      Cover frame, in milliseconds from the start
  --tiktok-privacy <v>     Who can see it on TikTok: public, friends, followers or private.
                           Or draft: it waits in the TikTok app, and you post it from there
  --tiktok-allow <list>    What viewers may do on TikTok: comment,duet,stitch. Without it: none of them
  --tiktok-disclose <list> If it promotes something: your-brand,branded-content
  --dry-run                Check the command and show what would be posted; uploads and posts nothing
  --wait                   Wait until it is posted, fails or needs a person
  --id <text>              Your own ID for this publication, instead of one made from its content
  --again                  Post the same thing once more on purpose

Everywhere
  --json                   One JSON document on stdout, errors too: {"error": {"message": …}}
  --timeout <minutes>      How long --wait waits (15)

YouTube needs --youtube-privacy, --made-for-kids and --synthetic; TikTok needs --tiktok-privacy. With --for-approval
you may leave them out, and whoever approves the post answers.
The same publish command run twice makes one publication. Posting to a TikTok profile means you agree to TikTok's
Music Usage Confirmation: https://www.tiktok.com/legal/page/global/music-usage-confirmation/en
On a server, set TAPEWING_KEY to an API key from https://tapewing.com/app/api-keys instead of signing in. It goes first.
Exit codes: 0 done, 1 failed, 2 wrong command, 3 still going when the wait ended.
AI agents: before you publish for someone, read ${SKILL}`;

const text = { type: "string" };
const flag = { type: "boolean" };
const COMMON = { json: flag, help: { ...flag, short: "h" } };
const WAIT = { wait: flag, timeout: text };
const COMMANDS = {
  login: { options: {}, open: true, run: signIn },
  logout: { options: {}, open: true, run: signOut },
  accounts: { options: {}, run: accounts },
  upload: { args: "<video>", options: {}, run: upload },
  publish: {
    args: "<video>",
    options: {
      to: text, caption: text, "caption-youtube": text, "caption-instagram": text, "caption-tiktok": text, at: text, tz: text,
      "youtube-privacy": text, "youtube-title": text, "youtube-tags": text, "made-for-kids": text, synthetic: text,
      "paid-promotion": text, "instagram-feed": text, "instagram-cover-ms": text,
      "tiktok-privacy": text, "tiktok-allow": text, "tiktok-disclose": text, id: text, again: flag, "dry-run": flag, "for-approval": flag, ...WAIT,
    },
    run: publish,
  },
  status: { args: "<id>", options: WAIT, run: status },
  list: { options: { limit: text, cursor: text }, run: list },
  cancel: { args: "<id>", options: {}, run: cancel },
};

export async function main(argv, { env = process.env, out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`), pause = sleep, open = openInBrowser, prompt = person(env) } = {}) {
  const json = argv.includes("--json");
  try {
    const [name, ...rest] = argv;
    if (name === "--version" || name === "-v") return out(version), 0;
    if (!name && prompt) {
      const ctx = context({ env, pause, open, say: prompt.say });
      return await menu({ ...ctx, prompt, zone: Intl.DateTimeFormat().resolvedOptions().timeZone }, (args) => main(args, { env, out, err, pause, open, prompt }));
    }
    if (!name || name === "help" || name === "--help" || name === "-h") return out(HELP), 0;
    const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null;
    if (!command) throw usage(`There is no command “${name}”. Run tapewing --help.`);
    let parsed;
    try {
      parsed = parseArgs({ args: rest, options: { ...COMMON, ...command.options }, allowPositionals: true });
    } catch (e) {
      throw usage(`${e.message} Run tapewing --help.`);
    }
    const { values, positionals } = parsed;
    if (values.help) return out(HELP), 0;
    if (positionals.length !== (command.args ? 1 : 0)) {
      throw usage(`Usage: tapewing ${name}${command.args ? ` ${command.args}` : ""}. Put texts with spaces in quotes.`);
    }
    const ctx = {
      ...context({ env, pause, open, say: err }),
      uploads: new Uploads(env),
      print: (data, human) => out(json ? JSON.stringify(data, null, 2) : human()),
    };
    if (!command.open) {
      ctx.api = await ctx.signedIn();
      if (!ctx.api) throw usage("Sign in first: tapewing login. On a server, set TAPEWING_KEY to a key from https://tapewing.com/app/api-keys instead.");
      await ctx.claude.refresh();
    }
    return (await command.run(ctx, values, positionals[0])) ?? 0;
  } catch (e) {
    const known = e instanceof CliError;
    const message = known ? e.message : `Unexpected error: ${e.message}`;
    // With --json, stdout is always one JSON document; progress and warnings stay on stderr.
    if (json) out(JSON.stringify({ error: { message, ...(e.status && { status: e.status }) } }, null, 2));
    else err(message);
    return known ? e.exitCode : 1;
  }
}

/** A person who can answer questions, or null: agents, scripts and pipes never get a menu. */
function person(env) {
  return process.stdin.isTTY && process.stdout.isTTY && !env.CI && env.TERM !== "dumb" ? new Prompt() : null;
}

function context({ env, pause, open, say }) {
  const base = baseUrl(env.TAPEWING_API_URL || "https://api.tapewing.com");
  const credentials = new Credentials(env);
  const signedIn = async () => {
    const key = env.TAPEWING_KEY?.trim() || (await credentials.load(base))?.key;
    return key ? new Api({ key, base, version, pause }) : null;
  };
  return { env, pause, open, say, base, version, credentials, claude: new ClaudeSkill(env), signedIn };
}

/* ─────────────── Commands ─────────────── */

async function signIn(ctx) {
  if (ctx.env.TAPEWING_KEY) ctx.say("TAPEWING_KEY is set in this terminal and goes before signing in. Unset it to use the access you’re about to give.");
  const about = await login(ctx);
  ctx.print({ workspace: about.workspace, canPublish: about.canPublish }, () => "Next: tapewing accounts, or just tapewing for the menu.");
}

async function signOut(ctx) {
  const was = await logout(ctx);
  ctx.print({ signedOut: was }, () => "Done.");
}

async function accounts({ api, print }) {
  const items = await api.accounts();
  print({ items }, () => items.length
    ? items.map((a) => `${a.platform.padEnd(9)}  @${a.handle}  ${a.status === "CONNECTED" ? "connected" : "not connected"}  ${a.id}`).join("\n")
    : "No accounts yet. Connect one at https://tapewing.com/app/accounts.");
}

async function upload({ api, uploads, say, print }, _, path) {
  const media = await uploaded(api, await videoFile(path), uploads, say);
  print(media, () => [`${media.filename} is uploaded: ${media.id}`, ...issueLines(media.issues, PLATFORMS)].join("\n"));
}

async function publish(ctx, v, path) {
  const { api, uploads, say, print } = ctx;
  if (!v.to) throw usage("Say where to post it: --to youtube,instagram. Run tapewing accounts to see your accounts.");
  if (!v.caption?.trim()) throw usage("Add --caption.");
  if (v.id && v.again) throw usage("Use --id or --again, not both.");
  if (v.tz && !v.at) throw usage("--tz goes with --at.");
  if (v.id !== undefined && (!v.id.trim() || v.id.length > 200)) throw usage("--id has to be 1 to 200 characters.");
  const timeout = minutes(v.timeout);
  const at = v.at && publishAt(v.at, v.tz);
  const youtube = compact({
    title: v["youtube-title"],
    privacy: oneOf(v, "youtube-privacy", ["public", "unlisted", "private"]),
    madeForKids: yesNo(v, "made-for-kids"),
    syntheticMedia: yesNo(v, "synthetic"),
    paidPromotion: yesNo(v, "paid-promotion"),
    tags: v["youtube-tags"]?.split(",").map((t) => t.trim()).filter(Boolean),
  });
  const instagram = compact({ shareToFeed: yesNo(v, "instagram-feed"), coverOffsetMs: whole(v, "instagram-cover-ms", 0) });
  const allowed = someOf(v, "tiktok-allow", ["comment", "duet", "stitch"]);
  const disclosed = someOf(v, "tiktok-disclose", ["your-brand", "branded-content"]);
  const tiktok = compact({
    privacy: oneOf(v, "tiktok-privacy", ["public", "friends", "followers", "private", "draft"]),
    allowComment: allowed?.includes("comment"), allowDuet: allowed?.includes("duet"), allowStitch: allowed?.includes("stitch"),
    yourBrand: disclosed?.includes("your-brand"), brandedContent: disclosed?.includes("branded-content"),
  });
  if ((allowed || disclosed) && [undefined, "draft"].includes(tiktok.privacy)) {
    throw usage("--tiktok-allow and --tiktok-disclose are for posts on the TikTok profile. Say who can see it: --tiktok-privacy public|friends|followers|private.");
  }
  const captions = compact({ tiktok: v["caption-tiktok"], youtube: v["caption-youtube"], instagram: v["caption-instagram"] });

  const file = await videoFile(path);
  const [accounts, about] = await Promise.all([api.accounts(), api.key()]);
  const destinations = choose(v.to, accounts);
  const platforms = PLATFORMS.filter((p) => destinations.some((a) => a.platform === p));
  for (const [platform, given] of [["YOUTUBE", youtube ?? captions?.youtube], ["INSTAGRAM", instagram ?? captions?.instagram], ["TIKTOK", tiktok ?? captions?.tiktok]]) {
    if (given !== undefined && !platforms.includes(platform)) throw usage(`There are options for ${label(platform)}, but --to doesn’t include it.`);
  }
  const waits = !!v["for-approval"] || !about.canPublish;
  const missing = waits ? [] : [
    platforms.includes("YOUTUBE") && [youtube?.privacy, youtube?.madeForKids, youtube?.syntheticMedia].includes(undefined)
      && "YouTube needs --youtube-privacy public|unlisted|private, --made-for-kids yes|no and --synthetic yes|no.",
    platforms.includes("TIKTOK") && !tiktok?.privacy
      && "TikTok needs --tiktok-privacy public|friends|followers|private, or --tiktok-privacy draft to finish it in the TikTok app.",
  ].filter(Boolean);
  if (missing.length) throw usage([...missing, "To let whoever approves the post answer instead, add --for-approval."].join("\n"));
  const request = compact({
    accountIds: destinations.map((a) => a.id).sort(), caption: v.caption.trim(), captions, publishAt: at, youtube, instagram, tiktok, waitForApproval: v["for-approval"],
  });
  if (v["dry-run"]) {
    print({ dryRun: true, file: file.path, destinations, waitsForApproval: waits, request }, () =>
      [`Nothing was sent. This would post ${file.filename}`, `  to    ${destinations.map(where).join(", ")}`, `  when  ${at ?? "as soon as possible"}${waits ? ", once an owner or admin approves it" : ""}`,
        ...platforms.map((p) => `  ${label(p)}: ${captions?.[p.toLowerCase()] ?? request.caption}`),
        ...(platforms.includes("TIKTOK") ? [`  on TikTok: ${onTikTok(tiktok, allowed, disclosed, waits)}`] : [])].join("\n"));
    return 0;
  }

  const media = await uploaded(api, file, uploads, say);
  const refused = issueLines(media.issues, platforms, "ERROR");
  if (refused.length) throw new CliError(["Nothing was posted. The video has to change first:", ...refused].join("\n"));
  issueLines(media.issues, platforms, "WARNING").forEach(say);

  // Made from the content, so a command repeated after a timeout, or by an agent that lost track, finds the first one.
  const id = v.id ?? `cli-${v.again ? randomUUID() : sha256(JSON.stringify([file.hash, request]))}`;
  let result;
  try {
    result = await api.publish({ mediaId: media.id, ...request }, id);
  } catch (e) {
    if (e.status === 409 && !v.id) {
      throw new CliError("This exact publication was already made, from another computer or key, or was deleted since. Look at tapewing list; to post it once more, add --again.", { status: 409 });
    }
    throw e.status === 422 ? new CliError(inFlags(e.message), { status: 422 }) : e;
  }
  if (result.created && !waits && tiktok && tiktok.privacy !== "draft" && !allowed) say("Comments, duets and stitches are off on TikTok. To allow them, add --tiktok-allow comment,duet,stitch.");
  if (!result.created) say("This was already made earlier, so nothing new was posted. To post it once more, add --again.");
  const publication = v.wait ? await waitFor(ctx, result.publication, timeout) : result.publication;
  print({ created: result.created, publication }, () => describe(publication));
  return outcome(publication, v.wait);
}

async function status(ctx, v, id) {
  const timeout = minutes(v.timeout);
  let publication = await ctx.api.publication(id);
  if (v.wait) publication = await waitFor(ctx, publication, timeout);
  ctx.print(publication, () => describe(publication));
  return outcome(publication, v.wait);
}

async function list({ api, print }, v) {
  const limit = whole(v, "limit", 1) ?? 20;
  const page = await api.publications(compact({ limit, cursor: v.cursor }));
  print(page, () => [
    ...(page.items.length ? page.items.map((p) => `${p.id}  ${p.status.padEnd(17)}  ${p.caption.split("\n")[0].slice(0, 60)}`) : ["No publications yet."]),
    ...(page.nextCursor ? [`More: tapewing list --cursor ${page.nextCursor}`] : []),
  ].join("\n"));
}

async function cancel({ api, print }, _, id) {
  await api.cancel(id);
  print({ id, cancelled: true }, () => `Cancelled ${id}. It won’t go out.`);
}

/* ─────────────── Pieces ─────────────── */

/** Accounts named by platform, handle, platform:handle or id. Never guesses between two. */
export function choose(to, accounts) {
  const chosen = new Map();
  for (const name of to.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [, platform, handle] = /^(?:(tiktok|youtube|instagram)(?::|$))?@?(.*)$/i.exec(name);
    const found = accounts.filter((a) => a.id === name
      || ((!platform || a.platform === platform.toUpperCase()) && (!handle ? platform : a.handle.toLowerCase() === handle.toLowerCase())));
    // Asking for a platform means one that can post; a handle means exactly that account.
    const usable = platform && !handle ? found.filter((a) => a.status === "CONNECTED") : found;
    if (!usable.length) {
      throw usage(found.length ? `Connect ${found.map(where).join(" or ")} first, at https://tapewing.com/app/accounts.`
        : `There is no account “${name}”. ${accounts.length ? `You have ${accounts.map(where).join(", ")}.` : "Connect one at https://tapewing.com/app/accounts."}`);
    }
    if (usable.length > 1) throw usage(`“${name}” fits ${usable.map(where).join(" and ")}. Name the account, such as --to ${usable[0].platform.toLowerCase()}:@${usable[0].handle}.`);
    if (usable[0].status !== "CONNECTED") throw usage(`${where(usable[0])} isn’t connected. Connect it at https://tapewing.com/app/accounts.`);
    chosen.set(usable[0].id, usable[0]);
  }
  if (!chosen.size) throw usage("Say where to post it: --to youtube,instagram.");
  return [...chosen.values()];
}

async function waitFor({ api, say, pause }, publication, timeout) {
  const until = Date.now() + timeout;
  let current = publication;
  let last = "";
  while (current.destinations.some((d) => !SETTLED.includes(d.status))) {
    const line = current.destinations.map((d) => `${where(d)} ${words(d.status)}`).join(", ");
    if (line !== last) say(line);
    last = line;
    if (Date.now() >= until) break;
    await pause(Math.min(15_000, Math.max(1, until - Date.now())));
    current = await api.publication(current.id);
  }
  return current;
}

function outcome(publication, waited) {
  const states = publication.destinations.map((d) => d.status);
  if (states.some((s) => s === "FAILED" || s === "UNKNOWN")) return 1;
  return waited && states.some((s) => !SETTLED.includes(s)) ? 3 : 0;
}

function describe(p) {
  const waits = p.destinations.some((d) => d.status === "AWAITING_APPROVAL");
  const unsure = p.destinations.some((d) => d.status === "UNKNOWN");
  const drafts = p.destinations.some((d) => d.toDrafts && d.status === "PUBLISHED");
  return [
    `Publication ${p.id}`,
    ...p.destinations.map((d) => `  ${where(d)}: ${d.toDrafts && d.status === "PUBLISHED" ? "in TikTok drafts" : words(d.status)}${d.status === "SCHEDULED" && d.publishAt ? ` for ${d.publishAt}` : ""}`
      + `${d.url ? `  ${d.url}` : ""}${d.error ? `\n    ${d.error}` : ""}`),
    ...(waits ? [`An owner or admin approves it here: ${p.dashboardUrl}`] : []),
    ...(drafts ? ["To post the draft, open the notification in the TikTok app. Drafts arrive without the text, so paste it there."] : []),
    ...(unsure ? ["The platform hasn’t confirmed the result. Look at the account before posting it again."] : []),
  ].join("\n");
}

function issueLines(issues, platforms, severity) {
  return platforms.flatMap((p) => (issues?.[p] ?? []).filter((i) => !severity || i.severity === severity)
    .map((i) => `  ${label(p)} ${i.severity === "ERROR" ? "refuses it" : "warning"}: ${i.message}`));
}

/** What a dry run says about TikTok, where nothing is assumed and the text stays behind with drafts. */
const onTikTok = (options, allowed, disclosed, waits) => (options && options.privacy !== "draft"
  ? `${waits ? "you ask for a post on" : "posted to"} the profile, visible to ${{ public: "everyone", friends: "friends", followers: "followers", private: "only the account" }[options.privacy]}, `
    + `${allowed?.length ? allowed.join(", ") : "comments, duets and stitches"} ${allowed?.length ? "on" : "off"}${disclosed?.length ? `, disclosed as ${disclosed.join(", ")}` : ""}`
  : options ? `${waits ? "you ask for a draft" : "sent to drafts"}, without the text; you post it from the TikTok app`
    : "whoever approves it chooses who can see it, or a draft");

/** The API names JSON fields; people here typed flags. */
const inFlags = (message) => message.replaceAll("youtube.privacy", "--youtube-privacy").replaceAll("youtube.madeForKids", "--made-for-kids yes|no")
  .replaceAll("youtube.syntheticMedia", "--synthetic yes|no").replace("(true for", "(yes for")
  .replaceAll("tiktok.privacy", "--tiktok-privacy");

const label = (platform) => ({ TIKTOK: "TikTok", YOUTUBE: "YouTube", INSTAGRAM: "Instagram" })[platform] ?? platform;
const where = (a) => `${label(a.platform)} @${a.handle}`;
const words = (state) => state.toLowerCase().replaceAll("_", " ");

/** Without what wasn't given; undefined when nothing was. */
function compact(object) {
  const kept = Object.entries(object).filter(([, value]) => value !== undefined);
  return kept.length ? Object.fromEntries(kept) : undefined;
}

function oneOf(v, name, allowed) {
  if (v[name] !== undefined && !allowed.includes(v[name])) throw usage(`--${name} can be ${allowed.join(", ")}.`);
  return v[name];
}

/** A list of words from `allowed`, or undefined when the flag is missing. */
function someOf(v, name, allowed) {
  if (v[name] === undefined) return undefined;
  const given = v[name].split(",").map((s) => s.trim()).filter(Boolean);
  if (!given.length || given.some((g) => !allowed.includes(g))) throw usage(`--${name} can be ${allowed.join(", ")}, separated by commas.`);
  return allowed.filter((a) => given.includes(a));
}

function yesNo(v, name) {
  const answer = oneOf(v, name, ["yes", "no"]);
  return answer && answer === "yes";
}

function whole(v, name, least) {
  if (v[name] === undefined) return undefined;
  if (!/^\d+$/.test(v[name]) || Number(v[name]) < least) throw usage(`--${name} has to be a whole number from ${least}.`);
  return Number(v[name]);
}

function minutes(raw) {
  const n = Number(raw ?? 15);
  if (!(n > 0 && n <= 1440)) throw usage("--timeout is in minutes, up to 1440.");
  return n * 60_000;
}
