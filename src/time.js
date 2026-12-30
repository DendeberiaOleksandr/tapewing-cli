import { usage } from "./errors.js";

const WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/;

/**
 * The moment to post, in UTC. A time without an offset is refused unless the time zone is named: servers and agents
 * often run in UTC, and a silent guess would post hours off.
 */
export function publishAt(at, timeZone, now = Date.now()) {
  let ms;
  if (WITH_OFFSET.test(at)) {
    if (timeZone) throw usage("--at already has an offset. Leave out --tz.");
    ms = Date.parse(at);
  } else if (WALL_CLOCK.test(at)) {
    if (!timeZone) {
      throw usage(`Which time zone is ${at} in? Add --tz, such as --tz Europe/Warsaw, or an offset: ${at.replace(" ", "T")}:00+01:00.`);
    }
    ms = inZone(at, timeZone);
  }
  if (ms === undefined || Number.isNaN(ms)) {
    throw usage(`Can’t read the time “${at}”. Use 2027-02-02T18:00 with --tz Europe/Warsaw, or 2027-02-02T18:00:00+01:00.`);
  }
  if (ms <= now) throw usage(`${at} is in the past. Pick a later time, or leave out --at to post as soon as possible.`);
  return new Date(ms).toISOString();
}

function inZone(at, timeZone) {
  const [, y, mo, d, h, mi] = WALL_CLOCK.exec(at).map(Number);
  const wanted = Date.UTC(y, mo - 1, d, h, mi);
  const check = new Date(wanted);
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || check.getUTCHours() !== h) return NaN;
  let format;
  try {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
    });
  } catch {
    throw usage(`“${timeZone}” isn’t a time zone. Use a name such as Europe/Warsaw.`);
  }
  const wallClock = (ms) => {
    const p = Object.fromEntries(format.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  };
  // Try the offsets in force around that day; when clocks go back, the earlier of the two moments wins.
  const fits = [-1, 0, 1]
    .map((days) => { const near = wanted + days * 86_400_000; return wanted - (wallClock(near) - near); })
    .filter((ms) => wallClock(ms) === wanted);
  if (!fits.length) throw usage(`${at} doesn’t exist in ${timeZone}: the clocks skip it that night. Pick another time.`);
  return Math.min(...fits);
}
