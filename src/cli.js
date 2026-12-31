import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Api, baseUrl } from "./api.js";
import { openInBrowser } from "./browser.js";
import { ClaudeSkill, SKILL } from "./claude.js";
import { Credentials } from "./credentials.js";
import { CliError, usage } from "./errors.js";
import { Uploads, uploaded, videoFile } from "./files.js";
import { login, logout } from "./login.js";
import { menu } from "./menu.js";
import { Progress, follow } from "./progress.js";
import { Prompt } from "./prompt.js";
import { PUBLISH_OPTIONS, compact, finish, minutes, publish, whole } from "./publish.js";
import { PLATFORMS, ago, issueLines, results } from "./words.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const HELP = `Publish short videos to YouTube Shorts, Instagram Reels and TikTok.

  tapewing                                  A menu, when you’re at a terminal
  tapewing login                            Connect this computer through your browser
  tapewing logout                           End its access
  tapewing accounts                         Accounts you can publish to
  tapewing upload <video>                   Upload and see what each platform says about the video
  tapewing publish <video> --to … --caption …
                                            Post it, and see how it went on each platform
  tapewing status <id> [--wait]             Where a publication is, with links
  tapewing list [--limit 20] [--cursor …]   Latest publications
  tapewing cancel <id>                      Cancel one that hasn’t been sent

publish
  --to <list>              Platforms or accounts, separated by commas: youtube,instagram,@handle,tiktok:@handle
  --caption <text>         The text for every platform. For other text on one of them:
                           --caption-instagram, --caption-tiktok, --youtube-description
  --at <time>              When to post: 2027-02-02T18:00 with --tz, or 2027-02-02T18:00:00+01:00
                           Without it: as soon as possible
  --tz <zone>              Time zone of --at, such as Europe/Warsaw

publish: cover
  --cover <image>          A JPEG or PNG picture, best 1080×1920. For YouTube and Instagram
  --cover-at <seconds>     A frame of the video, such as 2.5. For TikTok and Instagram
                           TikTok takes only a frame, YouTube only a picture

publish: YouTube
  --youtube-title <text>        Required. Up to 100 characters
  --youtube-privacy <v>         Required. public, unlisted or private
  --made-for-kids <yes|no>      Required. YouTube asks this about every video
  --synthetic <yes|no>          Required. Realistic altered or AI-made content
  --youtube-description <text>  Without it: the caption
  --youtube-tags <list>         Separated by commas
  --youtube-language <code>     Language of the title and description, such as en
  --youtube-audio-language <code>   Language spoken in the video
  --youtube-category <name>     Such as Education or Comedy. Without it: People & Blogs
  --paid-promotion <yes|no>     Paid placement or sponsor
  --youtube-license <v>         youtube or creative-commons
  --youtube-embeddable <yes|no>, --youtube-public-stats <yes|no>, --youtube-notify <yes|no>
                                Embedding on other sites, visible likes, a notice to subscribers

publish: TikTok
  --tiktok-privacy <v>     Required. Who can see it: public, friends, followers or private.
                           Or draft: it waits in the TikTok app, and you post it from there
  --tiktok-allow <list>    Required, but not for drafts. What viewers may do: all, none, or some of comment,duet,stitch
  --tiktok-disclose <list> If it promotes something: your-brand,branded-content

publish: Instagram
  --instagram-feed <yes|no>     Also show the reel in the feed and profile grid

publish: how
  --dry-run                Check everything and show what would be posted; uploads and posts nothing
  --for-approval           Don’t post yet: an owner or admin approves it in Tapewing first. They can also give the
                           required answers you leave out
  --no-wait                Come back as soon as Tapewing has the video, without waiting for the platforms
  --wait                   Wait for a post with --at too
  --id <text>              Your own ID for this publication, instead of one made from its content
  --again                  Post the same thing once more on purpose

Everywhere
  --json                   One JSON document on stdout, errors too: {"error": {"message": …}}
  --timeout <minutes>      How long to wait for the platforms (15)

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
  publish: { args: "<video>", options: { ...PUBLISH_OPTIONS, ...WAIT }, run: publish },
  status: { args: "<id>", options: WAIT, run: status },
  list: { options: { limit: text, cursor: text }, run: list },
  cancel: { args: "<id>", options: {}, run: cancel },
};

export async function main(argv, {
  env = process.env, out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`), pause = sleep,
  open = openInBrowser, prompt = person(env), screen = process.stderr.isTTY && !env.CI && env.TERM !== "dumb" ? process.stderr : null,
} = {}) {
  const json = argv.includes("--json");
  try {
    const [name, ...rest] = argv;
    if (name === "--version" || name === "-v") return out(version), 0;
    if (!name && prompt) {
      const ctx = context({ env, pause, open, say: prompt.say });
      return await menu({ ...ctx, prompt, zone: Intl.DateTimeFormat().resolvedOptions().timeZone }, (args) => main(args, { env, out, err, pause, open, prompt, screen }));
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
      progress: new Progress(err, screen),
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
    ? items.flatMap((a) => [`${a.platform.padEnd(9)}  @${a.handle}  ${a.status === "CONNECTED" ? "connected" : "not connected"}  ${a.id}`, ...(a.note ? [`           ${a.note}`] : [])]).join("\n")
    : "No accounts yet. Connect one at https://tapewing.com/app/accounts.");
}

async function upload(ctx, _, path) {
  const media = await uploaded(ctx.api, await videoFile(path), ctx.uploads, ctx);
  ctx.print(media, () => [`${media.filename} is uploaded: ${media.id}`, ...issueLines(media.issues, PLATFORMS)].join("\n"));
}

async function status(ctx, v, id) {
  const timeout = minutes(v.timeout);
  let publication = await ctx.api.publication(id);
  if (v.wait) publication = await follow(ctx, publication, timeout);
  return finish({ print: ctx.print, data: publication, publication, wait: v.wait });
}

async function list({ api, print }, v) {
  const limit = whole(v, "limit", 1) ?? 20;
  const page = await api.publications(compact({ limit, cursor: v.cursor }));
  print(page, () => [
    ...(page.items.length ? page.items.flatMap((p) => [`${p.caption.split("\n")[0].slice(0, 60)}  (${ago(p.createdAt)}, ${p.id})`, ...results(p).map((l) => `  ${l}`)]) : ["No publications yet."]),
    ...(page.nextCursor ? [`More: tapewing list --cursor ${page.nextCursor}`] : []),
  ].join("\n"));
}

async function cancel({ api, print }, _, id) {
  await api.cancel(id);
  print({ id, cancelled: true }, () => `Cancelled ${id}. It won’t go out.`);
}
