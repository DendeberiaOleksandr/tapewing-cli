import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

const STYLE = process.env.NO_COLOR ? (s) => s : (s, code) => `\x1b[${code}m${s}\x1b[0m`;
export const bold = (s) => STYLE(s, 1);
export const dim = (s) => STYLE(s, 2);
const accent = (s) => STYLE(s, 36);

/** Ctrl+C or Esc: leave the question, not a failure. */
export class Cancelled extends Error {}

/** Questions for a person at a terminal. Everything a menu needs, and no dependency. */
export class Prompt {
  constructor(input = process.stdin, output = process.stdout) {
    this.input = input;
    this.output = output;
  }

  say = (text) => this.output.write(`${text}\n`);

  /** One of `choices` ({label, value, hint}); arrows or a number. */
  select(question, choices) {
    return this.#keys(question, choices, (at) => choices[at].value);
  }

  /** Any of `choices`; space marks, `a` marks all, Enter confirms at least one, or `none` too when that is an answer. */
  many(question, choices, { none = false } = {}) {
    const marked = new Set(choices.length === 1 ? [0] : []);
    return this.#keys(question, choices, () => (marked.size || none ? choices.filter((_, i) => marked.has(i)).map((c) => c.value) : undefined), marked);
  }

  yes = (question, preferred = true) => this.select(question, preferred
    ? [{ label: "Yes", value: true }, { label: "No", value: false }] : [{ label: "No", value: false }, { label: "Yes", value: true }]);

  /** A line of text, starting from `suggested`. `check` returns what to use, or throws with what is wrong. */
  async text(question, { check = (s) => s, secret = false, hint, suggested = "" } = {}) {
    const shown = `${bold(question)}${hint ? ` ${dim(hint)}` : ""}\n${secret ? `${accent("›")} ` : ""}`;
    for (let start = suggested; ;) {
      const answer = await this.#line(shown, secret, start);
      try {
        return await check(answer.trim());
      } catch (e) {
        this.say(e.message);
        if (!secret) start = answer; // correct it, don't type it again
      }
    }
  }

  async #line(shown, secret, start) {
    const quiet = new Writable({ write: (_chunk, _encoding, done) => done() });
    this.output.write(shown);
    const lines = createInterface({ input: this.input, output: secret ? quiet : this.output, terminal: true, historySize: 0 });
    const stop = new AbortController();
    lines.on("SIGINT", () => stop.abort());
    lines.on("close", () => stop.abort());
    try {
      const answer = lines.question(secret ? "" : `${accent("›")} `, { signal: stop.signal });
      if (start) lines.write(start);
      return await answer;
    } catch {
      throw new Cancelled();
    } finally {
      lines.close();
      if (secret) this.output.write("\n");
    }
  }

  #keys(question, choices, answer, marked) {
    const { input, output } = this;
    let at = 0;
    const lines = () => choices.map((c, i) => {
      const box = marked ? (marked.has(i) ? "◉ " : "◯ ") : "";
      return `${i === at ? accent(`› ${box}${c.label}`) : `  ${box}${c.label}`}${c.hint ? ` ${dim(c.hint)}` : ""}`;
    });
    // One screen line per choice, or moving back up would miscount.
    const draw = () => lines().map((l) => `\x1b[2K${fit(l, (output.columns || 80) - 1)}\n`).join("");
    output.write(`${bold(question)}${marked ? ` ${dim("space to mark, a for all, enter to go on")}` : ""}\n\x1b[?25l${draw()}`);
    return new Promise((resolve, reject) => {
      emitKeypressEvents(input);
      input.setRawMode?.(true);
      input.resume();
      const finish = (settle, value) => {
        input.off("keypress", press);
        input.setRawMode?.(false);
        input.pause();
        output.write("\x1b[?25h");
        settle(value);
      };
      const choose = () => {
        const value = answer(at);
        if (value !== undefined) finish(resolve, value);
      };
      const press = (text, key = {}) => {
        if (key.name === "escape" || (key.ctrl && (key.name === "c" || key.name === "d"))) return finish(reject, new Cancelled());
        if (key.name === "return" || key.name === "enter") return choose();
        const number = Number(text);
        if (key.name === "up" || key.name === "k") at = (at + choices.length - 1) % choices.length;
        else if (key.name === "down" || key.name === "j") at = (at + 1) % choices.length;
        else if (marked && key.name === "space") marked.has(at) ? marked.delete(at) : marked.add(at);
        else if (marked && key.name === "a") marked.size === choices.length ? marked.clear() : choices.forEach((_, i) => marked.add(i));
        else if (number >= 1 && number <= choices.length && Number.isInteger(number)) at = number - 1;
        else return;
        output.write(`\x1b[${choices.length}A${draw()}`);
      };
      input.on("keypress", press);
    });
  }
}

/** Cuts styled text to a width, leaving the styling codes whole. */
export function fit(text, width) {
  let seen = 0;
  let cut = "";
  for (const part of text.split(/(\x1b\[\d+m)/)) {
    if (part.startsWith("\x1b")) cut += part;
    else {
      const room = [...part].slice(0, Math.max(0, width - seen));
      cut += room.join("");
      seen += room.length;
    }
  }
  return cut;
}
