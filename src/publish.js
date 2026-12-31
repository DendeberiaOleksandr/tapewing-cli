import { randomUUID } from "node:crypto";
import { CliError, usage } from "./errors.js";
import { pictureFile, sha256, uploaded, videoFile } from "./files.js";
import { follow } from "./progress.js";
import { publishAt } from "./time.js";
import { PLATFORMS, describe, issueLines, label, moment, settled, where } from "./words.js";

const text = { type: "string" };
const flag = { type: "boolean" };
export const PUBLISH_OPTIONS = {
  to: text, caption: text, "caption-instagram": text, "caption-tiktok": text, "caption-youtube": text, at: text, tz: text,
  cover: text, "cover-at": text,
  "youtube-title": text, "youtube-description": text, "youtube-privacy": text, "made-for-kids": text, synthetic: text,
  "youtube-tags": text, "youtube-language": text, "youtube-audio-language": text, "youtube-category": text, "paid-promotion": text,
  "youtube-license": text, "youtube-embeddable": text, "youtube-public-stats": text, "youtube-notify": text,
  "instagram-feed": text,
  "tiktok-privacy": text, "tiktok-allow": text, "tiktok-disclose": text,
  "for-approval": flag, "dry-run": flag, "no-wait": flag, id: text, again: flag,
};

/** YouTube's categories. Their numbers have stayed the same for years. */
export const CATEGORIES = {
  1: "Film & Animation", 2: "Autos & Vehicles", 10: "Music", 15: "Pets & Animals", 17: "Sports", 19: "Travel & Events", 20: "Gaming",
  22: "People & Blogs", 23: "Comedy", 24: "Entertainment", 25: "News & Politics", 26: "Howto & Style", 27: "Education",
  28: "Science & Technology", 29: "Nonprofits & Activism",
};
export const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
export const TITLE_MAX = 100;

export async function publish(ctx, v, path) {
  const { api, uploads, say, print, progress } = ctx;
  if (!v.to) throw usage("Say where to post it: --to youtube,instagram. Run tapewing accounts to see your accounts.");
  if (v.id && v.again) throw usage("Use --id or --again, not both.");
  if (v.wait && v["no-wait"]) throw usage("Use --wait or --no-wait, not both.");
  if (v.tz && !v.at) throw usage("--tz goes with --at.");
  if (v.id !== undefined && (!v.id.trim() || v.id.length > 200)) throw usage("--id has to be 1 to 200 characters.");
  const timeout = minutes(v.timeout);
  const at = v.at && publishAt(v.at, v.tz);
  const youtube = youtubeOptions(v);
  const instagram = compact({ shareToFeed: yesNo(v, "instagram-feed") });
  const tiktok = tiktokOptions(v);
  if (v["youtube-description"] && v["caption-youtube"]) throw usage("--caption-youtube is the older name of --youtube-description. Use one of them.");
  const own = compact({ tiktok: said(v["caption-tiktok"]), youtube: said(v["youtube-description"] ?? v["caption-youtube"]), instagram: said(v["caption-instagram"]) });
  const frame = seconds(v, "cover-at");

  const file = await videoFile(path);
  const picture = v.cover === undefined ? null : await pictureFile(v.cover);
  const [accounts, about] = await Promise.all([api.accounts(), api.key()]);
  const destinations = choose(v.to, accounts);
  const platforms = PLATFORMS.filter((p) => destinations.some((a) => a.platform === p));
  for (const [platform, given] of [["YOUTUBE", youtube ?? own?.youtube], ["INSTAGRAM", instagram ?? own?.instagram], ["TIKTOK", tiktok ?? own?.tiktok]]) {
    if (given !== undefined && !platforms.includes(platform)) throw usage(`There are options for ${label(platform)}, but --to doesn’t include it.`);
  }
  const waits = !!v["for-approval"] || !about.canPublish;
  requireAnswers(platforms, { v, own, youtube, tiktok, waits });
  const notes = checkCover(platforms, { picture, frame, tiktok });
  const request = compact({
    accountIds: destinations.map((a) => a.id).sort(), caption: said(v.caption) ?? own[platforms.map((p) => p.toLowerCase()).find((p) => own[p])],
    captions: own, publishAt: at, youtube, instagram, tiktok, waitForApproval: v["for-approval"], cover: compact({ atMs: frame }),
  });

  // Everything Tapewing and the platforms can say no to is asked before a long upload, not after it.
  try {
    await api.check(request);
  } catch (e) {
    throw e.status === 422 ? new CliError(`Nothing was posted. ${inFlags(e.message)}`, { status: 422 }) : e;
  }
  if (v["dry-run"]) {
    print({ dryRun: true, file: file.path, cover: picture?.path, destinations, waitsForApproval: waits, notes, request }, () =>
      preview({ file, picture, frame, destinations, request, at, tz: v.tz, waits, notes }));
    return 0;
  }
  notes.forEach(say);

  const cover = picture && await api.addCover(picture);
  const media = await uploaded(api, file, uploads, { say, progress });
  const refused = issueLines(media.issues, platforms, "ERROR");
  if (refused.length) throw new CliError(["Nothing was posted. The video has to change first:", ...refused].join("\n"));
  issueLines(media.issues, platforms, "WARNING").forEach(say);

  // Made from the content, so a command repeated after a timeout, or by an agent that lost track, finds the first one.
  const id = v.id ?? `cli-${v.again ? randomUUID() : sha256(JSON.stringify([file.hash, request, ...(picture ? [picture.hash] : [])]))}`;
  let result;
  try {
    result = await api.publish({ mediaId: media.id, ...request, ...(cover && { cover: { ...request.cover, imageId: cover.id } }) }, id);
  } catch (e) {
    if (e.status === 409 && !v.id) {
      throw new CliError("This exact publication was already made, from another computer or key, or was deleted since. Look at tapewing list; to post it once more, add --again.", { status: 409 });
    }
    throw e.status === 422 ? new CliError(`Nothing was posted. ${inFlags(e.message)}`, { status: 422 }) : e;
  }
  if (!result.created) say("This was already made earlier, so nothing new was posted. To post it once more, add --again.");
  // Someone who posts now wants to know how it went; a post for next week or for an approver has nothing to wait for.
  const wait = v.wait || (!v["no-wait"] && !at && !waits);
  const publication = wait ? await follow(ctx, result.publication, timeout) : result.publication;
  return finish({ print, data: { created: result.created, publication }, publication, wait });
}

/** Prints how a publication stands and turns it into an exit code. */
export function finish({ print, data, publication, wait }) {
  const going = publication.destinations.some((d) => !settled(d));
  print(data, () => [describe(publication), ...(wait && going ? [`Not finished yet. See how it ends: tapewing status ${publication.id} --wait`] : [])].join("\n"));
  if (publication.destinations.some((d) => d.status === "FAILED" || d.status === "UNKNOWN")) return 1;
  return wait && going ? 3 : 0;
}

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

/* ─────────────── What the flags say ─────────────── */

function youtubeOptions(v) {
  const title = said(v["youtube-title"]);
  if (title && [...title].length > TITLE_MAX) throw usage(`--youtube-title can be up to ${TITLE_MAX} characters; this one has ${[...title].length}.`);
  const language = (name) => {
    if (v[name] !== undefined && !LANGUAGE.test(v[name])) throw usage(`--${name} takes a language code, such as en, ru or es-MX.`);
    return v[name];
  };
  return compact({
    title,
    privacy: oneOf(v, "youtube-privacy", ["public", "unlisted", "private"]),
    madeForKids: yesNo(v, "made-for-kids"),
    syntheticMedia: yesNo(v, "synthetic"),
    paidPromotion: yesNo(v, "paid-promotion"),
    tags: v["youtube-tags"]?.split(",").map((t) => t.trim()).filter(Boolean),
    categoryId: category(v["youtube-category"]),
    language: language("youtube-language"),
    audioLanguage: language("youtube-audio-language"),
    license: { youtube: "youtube", "creative-commons": "creativeCommon" }[oneOf(v, "youtube-license", ["youtube", "creative-commons"])],
    embeddable: yesNo(v, "youtube-embeddable"),
    publicStats: yesNo(v, "youtube-public-stats"),
    notifySubscribers: yesNo(v, "youtube-notify"),
  });
}

function category(name) {
  if (name === undefined) return undefined;
  const plain = (s) => s.toLowerCase().replaceAll("&", "and").replace(/[^a-z0-9]+/g, " ").trim();
  const found = Object.entries(CATEGORIES).filter(([id, title]) => id === name.trim() || plain(title) === plain(name)
    || title.split("&").some((part) => plain(part) === plain(name)));
  if (found.length !== 1) throw usage(`--youtube-category can be ${Object.values(CATEGORIES).join(", ")}.`);
  return found[0][0];
}

function tiktokOptions(v) {
  const allowed = v["tiktok-allow"] === undefined ? undefined
    : v["tiktok-allow"].trim() === "none" ? [] : v["tiktok-allow"].trim() === "all" ? ["comment", "duet", "stitch"]
      : someOf(v, "tiktok-allow", ["comment", "duet", "stitch"], "all, none, or some of comment, duet, stitch");
  const disclosed = someOf(v, "tiktok-disclose", ["your-brand", "branded-content"]);
  const options = compact({
    privacy: oneOf(v, "tiktok-privacy", ["public", "friends", "followers", "private", "draft"]),
    allowComment: allowed?.includes("comment"), allowDuet: allowed?.includes("duet"), allowStitch: allowed?.includes("stitch"),
    yourBrand: disclosed?.includes("your-brand"), brandedContent: disclosed?.includes("branded-content"),
  });
  if ((allowed || disclosed) && [undefined, "draft"].includes(options.privacy)) {
    throw usage("--tiktok-allow and --tiktok-disclose are for posts on the TikTok profile. Say who can see it: --tiktok-privacy public|friends|followers|private.");
  }
  return options;
}

/** What nobody may guess for the person who posts. All that is missing is named at once. */
function requireAnswers(platforms, { v, own, youtube, tiktok, waits }) {
  const flagFor = { YOUTUBE: "--youtube-description", INSTAGRAM: "--caption-instagram", TIKTOK: "--caption-tiktok" };
  const silent = said(v.caption) ? [] : platforms.filter((p) => !own?.[p.toLowerCase()]);
  if (silent.length) throw usage(`Add the text: --caption for every platform${platforms.length > 1 ? "," : ""} or ${silent.map((p) => flagFor[p]).join(" and ")}.`);
  if (waits) return;
  const missing = [];
  if (platforms.includes("YOUTUBE")) {
    const unsaid = [
      [youtube?.title, "--youtube-title <text>"], [youtube?.privacy, "--youtube-privacy public|unlisted|private"],
      [youtube?.madeForKids, "--made-for-kids yes|no"], [youtube?.syntheticMedia, "--synthetic yes|no (realistic altered or AI-made content)"],
    ].filter(([answer]) => answer === undefined).map(([, name]) => name);
    if (unsaid.length) missing.push(`YouTube needs ${unsaid.join(", ")}.`);
  }
  if (platforms.includes("TIKTOK")) {
    if (!tiktok?.privacy) missing.push("TikTok needs --tiktok-privacy public|friends|followers|private, or --tiktok-privacy draft to finish it in the TikTok app.");
    else if (tiktok.privacy !== "draft" && tiktok.allowComment === undefined) {
      missing.push("TikTok needs --tiktok-allow: what viewers may do. Use all, none, or some of comment,duet,stitch.");
    }
  }
  if (missing.length) throw usage([...missing, "To let whoever approves the post answer instead, add --for-approval."].join("\n"));
}

/** Platforms take different covers. Refuses what can't work, and returns what the person should know about the rest. */
function checkCover(platforms, { picture, frame, tiktok }) {
  if (!picture && frame === undefined) return [];
  const youtube = platforms.includes("YOUTUBE");
  const instagram = platforms.includes("INSTAGRAM");
  const draft = platforms.includes("TIKTOK") && tiktok?.privacy === "draft";
  const profile = platforms.includes("TIKTOK") && !draft;
  if (draft && !youtube && !instagram) throw usage("You choose the cover of a draft in the TikTok app, so leave --cover and --cover-at out.");
  if (picture && !youtube && !instagram) throw usage("TikTok takes a frame of the video as the cover, not a picture. Say which one, in seconds: --cover-at 2.5");
  if (picture && profile && frame === undefined) {
    throw usage("TikTok takes a frame of the video as the cover, not a picture. Say which one, in seconds: --cover-at 2.5, or --cover-at 0 for the first.");
  }
  if (frame !== undefined && youtube && !instagram && !profile) throw usage("YouTube takes a picture as the cover, not a frame of the video: --cover <image>.");
  if (picture && frame !== undefined && !profile) throw usage(`Use --cover or --cover-at, not both: ${youtube && instagram ? "YouTube and Instagram take" : youtube ? "YouTube takes" : "Instagram takes"} the picture.`);
  return [
    ...(youtube && !picture ? ["YouTube takes only a picture as the cover, so it picks a frame itself. To choose, add --cover <image>."] : []),
    ...(draft ? ["You choose the cover of the TikTok draft in the TikTok app."] : []),
  ];
}

/** What a dry run shows: each platform with everything it would get. */
function preview({ file, picture, frame, destinations, request, at, tz, waits, notes }) {
  const yes = (on, words) => (on === undefined ? [] : [on ? words[0] : words[1]]);
  const row = (name, value) => (value ? [`    ${name.padEnd(12)} ${value.replaceAll("\n", `\n${" ".repeat(17)}`)}`] : []);
  const own = (p) => request.captions?.[p.toLowerCase()] ?? request.caption;
  const shown = {
    YOUTUBE: () => {
      const y = request.youtube ?? {};
      return [
        ...row("title", y.title ?? "whoever approves it writes one, or the first line of the text"), ...row("description", own("YOUTUBE")),
        ...row("tags", y.tags?.join(", ")), ...row("language", y.language), ...row("spoken", y.audioLanguage), ...row("category", CATEGORIES[y.categoryId]),
        ...row("settings", [...(y.privacy ? [y.privacy] : []), ...yes(y.madeForKids, ["made for kids", "not made for kids"]),
          ...yes(y.syntheticMedia, ["altered or AI-made content", "no altered or AI-made content"]), ...yes(y.paidPromotion, ["paid promotion", "no paid promotion"]),
          ...(y.license === "creativeCommon" ? ["Creative Commons"] : []), ...yes(y.embeddable, ["embedding allowed", "no embedding"]),
          ...yes(y.publicStats, ["likes shown", "likes hidden"]), ...yes(y.notifySubscribers, ["subscribers notified", "subscribers not notified"])].join(", ")),
        ...row("cover", picture?.filename),
      ];
    },
    INSTAGRAM: () => [...row("text", own("INSTAGRAM")),
      ...row("settings", yes(request.instagram?.shareToFeed, ["also in the feed", "only in Reels"]).join("")),
      ...row("cover", picture?.filename ?? frameWords(frame))],
    TIKTOK: () => {
      const t = request.tiktok;
      if (!t) return [...row("text", own("TIKTOK")), ...row("settings", "whoever approves it chooses who can see it, or a draft"), ...row("cover", frameWords(frame))];
      if (t.privacy === "draft") return row("settings", `${waits ? "you ask for a draft" : "sent to your drafts"}, without the text; you post it from the TikTok app`);
      const allowed = [["comments", t.allowComment], ["duets", t.allowDuet], ["stitches", t.allowStitch]].filter(([, on]) => on).map(([name]) => name);
      const promotes = [["your own brand", t.yourBrand], ["another brand", t.brandedContent]].filter(([, on]) => on).map(([name]) => name);
      return [...row("text", own("TIKTOK")),
        ...row("settings", [`visible to ${{ public: "everyone", friends: "friends", followers: "followers", private: "only you" }[t.privacy]}`,
          allowed.length ? `viewers may leave ${allowed.join(", ")}` : "no comments, duets or stitches", ...(promotes.length ? [`promotes ${promotes.join(" and ")}`] : [])].join(", ")),
        ...row("cover", frameWords(frame))];
    },
  };
  return [
    `Nothing was sent. This would post ${file.filename} ${at ? moment(at, tz) : "as soon as possible"}${waits ? ", once an owner or admin approves it" : ""}`,
    ...destinations.flatMap((a) => [`  ${where(a)}`, ...shown[a.platform]()]),
    ...notes,
  ].join("\n");
}

const frameWords = (ms) => (ms === undefined ? undefined : ms === 0 ? "the first frame" : `the frame at ${ms / 1000} s`);

/** The API names JSON fields; people here typed flags. */
const inFlags = (message) => message.replaceAll("youtube.privacy", "--youtube-privacy").replaceAll("youtube.madeForKids", "--made-for-kids yes|no")
  .replaceAll("youtube.syntheticMedia", "--synthetic yes|no").replace("(true for", "(yes for")
  .replaceAll("tiktok.privacy", "--tiktok-privacy");

/* ─────────────── Reading flags ─────────────── */

const said = (words) => words?.trim() || undefined;

/** Without what wasn't given; undefined when nothing was. */
export function compact(object) {
  const kept = Object.entries(object).filter(([, value]) => value !== undefined);
  return kept.length ? Object.fromEntries(kept) : undefined;
}

function oneOf(v, name, allowed) {
  if (v[name] !== undefined && !allowed.includes(v[name])) throw usage(`--${name} can be ${allowed.join(", ")}.`);
  return v[name];
}

/** A list of words from `allowed`, or undefined when the flag is missing. */
function someOf(v, name, allowed, hint = `${allowed.join(", ")}, separated by commas`) {
  if (v[name] === undefined) return undefined;
  const given = v[name].split(",").map((s) => s.trim()).filter(Boolean);
  if (!given.length || given.some((g) => !allowed.includes(g))) throw usage(`--${name} can be ${hint}.`);
  return allowed.filter((a) => given.includes(a));
}

function yesNo(v, name) {
  const answer = oneOf(v, name, ["yes", "no"]);
  return answer && answer === "yes";
}

/** Seconds as people say them, milliseconds as the API takes them. */
function seconds(v, name) {
  if (v[name] === undefined) return undefined;
  if (!/^\d+(\.\d+)?$/.test(v[name]) || Number(v[name]) > 14_400) throw usage(`--${name} is a moment of the video in seconds, such as 2.5.`);
  return Math.round(Number(v[name]) * 1000);
}

export function whole(v, name, least) {
  if (v[name] === undefined) return undefined;
  if (!/^\d+$/.test(v[name]) || Number(v[name]) < least) throw usage(`--${name} has to be a whole number from ${least}.`);
  return Number(v[name]);
}

export function minutes(raw) {
  const n = Number(raw ?? 15);
  if (!(n > 0 && n <= 1440)) throw usage("--timeout is in minutes, up to 1440.");
  return n * 60_000;
}
