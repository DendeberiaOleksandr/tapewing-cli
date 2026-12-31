import { dim, fit } from "./prompt.js";
import { settled, mark, state, where } from "./words.js";

const SPINNER = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

/** What is going on right now. A person's screen is redrawn in place; a log or an agent gets a line when something changes. */
export class Progress {
  #drawn = 0;
  #last = [];

  /** `screen` is a terminal's stream, or null when nobody watches one. */
  constructor(say, screen) {
    this.say = say;
    this.screen = screen;
  }

  /** `log`: the same without what changes every second. */
  show(lines, log = lines) {
    if (this.screen) {
      const width = (this.screen.columns || 80) - 1;
      this.screen.write(this.#back() + lines.map((l) => `${fit(l, width)}\n`).join(""));
      this.#drawn = lines.length;
    } else {
      log.filter((l) => !this.#last.includes(l)).forEach(this.say);
      this.#last = log;
    }
  }

  /** Takes the lines off the screen, so the result can be printed in their place. */
  clear() {
    this.screen?.write(this.#back());
    this.#drawn = 0;
  }

  #back = () => (this.#drawn ? `\x1b[${this.#drawn}A\x1b[0J` : "");
}

/** Follows a publication until nothing more happens by itself, or the time is up. */
export async function follow({ api, pause, progress }, publication, timeout) {
  const started = Date.now();
  let current = publication;
  for (let second = 1; current.destinations.some((d) => !settled(d)); second++) {
    const spent = Date.now() - started;
    progress.show([
      ...current.destinations.map((d) => (settled(d) ? `${mark(d)} ${where(d)}: ${state(d)}${d.url ? `  ${d.url}` : ""}`
        : `${SPINNER[second % SPINNER.length]} ${where(d)}: ${state(d)} ${dim(clock(spent))}`)),
      dim("You can leave with Ctrl+C: publishing goes on without this window."),
    ], current.destinations.map((d) => `${where(d)}: ${state(d)}`));
    if (spent >= timeout) break;
    await pause(Math.min(1000, Math.max(1, timeout - spent)));
    // Most posts are out within two minutes; long ones don't need as many questions.
    if (second % (spent < 120_000 ? 3 : 10) === 0) current = await api.publication(current.id);
  }
  progress.clear();
  return current;
}

const clock = (ms) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
