import { mkdir, readFile, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256 } from "./files.js";

/** What an agent needs to know to publish for someone: when, how, and what to ask first. */
export const SKILL = fileURLToPath(new URL("../skills/publish-video/SKILL.md", import.meta.url));

/**
 * The same instructions where Claude Code looks for them. Signing in adds the file, so people can just ask Claude to
 * publish; signing out takes it away. A note with its hash tells our file from one somebody changed or deleted, and
 * those are left alone. Nothing here may stop a command: Claude can also learn from `tapewing --help`.
 */
export class ClaudeSkill {
  constructor(env) {
    this.home = env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
    this.file = join(this.home, "skills", "tapewing-publish-video", "SKILL.md");
    this.note = join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "tapewing", "claude-skill");
  }

  /** Once per sign-in, and only where Claude Code is used. True when it was added just now. */
  async add() {
    try {
      const [noted, theirs, plugins] = await Promise.all([this.note, this.file, join(this.home, "plugins", "installed_plugins.json")].map(read));
      if (noted !== null) return await this.refresh(), false;
      if (theirs !== null || plugins?.includes('"tapewing@') || !(await stat(this.home).catch(() => null))?.isDirectory()) return false;
      await this.#write();
      return true;
    } catch {
      return false;
    }
  }

  /** After tapewing was updated, its instructions are updated too. */
  async refresh() {
    try {
      if ((await this.#ours()) && (await read(this.file)) !== (await read(SKILL))) await this.#write();
    } catch {
      // The older instructions still work.
    }
  }

  async remove() {
    try {
      if (await this.#ours()) {
        await rm(this.file);
        await rmdir(dirname(this.file));
      }
    } catch {
      // Without access the instructions only lead to "Sign in first".
    }
    await rm(this.note, { force: true }).catch(() => {});
  }

  async #ours() {
    const [noted, theirs] = await Promise.all([this.note, this.file].map(read));
    return noted !== null && theirs !== null && sha256(theirs) === noted;
  }

  async #write() {
    const skill = await readFile(SKILL, "utf8");
    await mkdir(dirname(this.note), { recursive: true, mode: 0o700 });
    await mkdir(dirname(this.file), { recursive: true });
    await writeFile(this.file, skill);
    await writeFile(this.note, sha256(skill));
  }
}

/** Lets Claude Code on this computer publish, and says so when that is new. */
export async function teachClaude({ claude, say }) {
  if (await claude.add()) say(`Claude Code can publish for you now: open a new session and ask it to post a video.\nIt learns how from ${claude.file}, which signing out removes.`);
}

const read = (path) => readFile(path, "utf8").catch(() => null);
