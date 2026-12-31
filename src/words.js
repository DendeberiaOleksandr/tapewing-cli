export const NAMES = { TIKTOK: "TikTok", YOUTUBE: "YouTube", INSTAGRAM: "Instagram" };
export const PLATFORMS = Object.keys(NAMES);
/** Nothing more happens to a destination by itself: it is over, or a person has to act. */
const SETTLED = ["PUBLISHED", "FAILED", "UNKNOWN", "CANCELLED", "DRAFT", "AWAITING_APPROVAL"];

export const label = (platform) => NAMES[platform] ?? platform;
export const where = (a) => `${label(a.platform)} @${a.handle}`;
export const settled = (d) => SETTLED.includes(d.status);

/** What is happening on one platform, in words a person would use. */
export function state(d) {
  const later = d.publishAt && Date.parse(d.publishAt) > Date.now() + 60_000; // “now” is a few seconds ahead
  switch (d.status) {
    case "PUBLISHED": return d.toDrafts ? "in your TikTok drafts" : "published";
    case "FAILED": return "failed";
    case "UNKNOWN": return "sent, but the platform hasn’t confirmed it";
    case "AWAITING_APPROVAL": return "awaiting approval";
    case "SCHEDULED": return later ? `goes out ${moment(d.publishAt)}` : "waiting to be sent";
    case "VALIDATING":
    case "PUBLISHING": return "sending the video";
    case "PROCESSING": return `sent, ${label(d.platform)} is processing it`;
    case "RETRY_PENDING": return "didn’t go through yet, trying again soon";
    default: return d.status.toLowerCase().replaceAll("_", " ");
  }
}

export const mark = (d) => ({ PUBLISHED: "✓", FAILED: "✗", UNKNOWN: "?", CANCELLED: "–" })[d.status] ?? "…";

/** One line per platform, and under it what went wrong or what is left for a person to do. */
export function results(p) {
  return p.destinations.flatMap((d) => [
    `${mark(d)} ${where(d)}: ${state(d)}${d.url ? `  ${d.url}` : ""}`,
    ...[d.error, d.note].filter(Boolean).map((s) => `    ${s}`),
    ...(d.toDrafts && d.status === "PUBLISHED" ? ["    To post it, open the notification in the TikTok app. Drafts arrive without the text, so paste it there."] : []),
    ...(d.status === "UNKNOWN" ? ["    Look at the account before you post it again."] : []),
  ]);
}

export function describe(p) {
  const failed = p.destinations.filter((d) => d.status === "FAILED");
  return [
    ...results(p),
    "",
    ...(p.destinations.some((d) => d.status === "AWAITING_APPROVAL") ? [`An owner or admin approves it here: ${p.dashboardUrl}`] : [`In Tapewing: ${p.dashboardUrl}`]),
    ...(failed.length ? [`To try again once that’s fixed, repeat the command with --to ${failed.map((d) => `${d.platform.toLowerCase()}:@${d.handle}`).join(",")} --again`] : []),
    `ID: ${p.id}`,
  ].join("\n");
}

export function issueLines(issues, platforms, severity) {
  return platforms.flatMap((p) => (issues?.[p] ?? []).filter((i) => !severity || i.severity === severity)
    .map((i) => `  ${label(p)} ${i.severity === "ERROR" ? "refuses it" : "warning"}: ${i.message}`));
}

export function moment(iso, timeZone) {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(iso)) + (timeZone ? ` (${timeZone})` : "");
}

export function ago(iso) {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return "just now";
  return minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ago` : moment(iso);
}
