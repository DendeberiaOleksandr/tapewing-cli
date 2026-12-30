import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const SERVICE = "Tapewing command line";

/**
 * The key kept after signing in: in the macOS keychain, elsewhere in a file only this user can read. `made` says whether
 * the key was made for this computer ("login"), so signing out may revoke it, or pasted ("pasted"), when another
 * program may be using it too.
 */
export class Credentials {
  constructor(env, platform = process.platform) {
    this.file = join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "tapewing", "credentials.json");
    this.keychain = platform === "darwin" && env.TAPEWING_KEYCHAIN !== "off";
  }

  async load(base) {
    if (this.keychain) {
      const found = await security(["find-generic-password", "-s", SERVICE, "-a", base, "-w"]);
      const saved = found.code === 0 ? read(found.out.trim()) : null;
      if (saved) return saved;
    }
    return read((await this.#file())[base]);
  }

  /** Returns where it went, in words for a person. */
  async save(base, { key, made }) {
    const value = `${made}:${key}`;
    // Through stdin, so the key never shows in the list of running programs.
    if (this.keychain && (await security(["-i"], `add-generic-password -U -s "${SERVICE}" -a "${base}" -w "${value}"\n`)).code === 0
      && (await this.load(base))?.key === key) {
      await this.#forgetInFile(base);
      return "your macOS keychain";
    }
    await this.#write({ ...(await this.#file()), [base]: value });
    return this.file;
  }

  async forget(base) {
    if (this.keychain) await security(["delete-generic-password", "-s", SERVICE, "-a", base]);
    await this.#forgetInFile(base);
  }

  async #forgetInFile(base) {
    const { [base]: gone, ...rest } = await this.#file();
    if (gone === undefined) return;
    if (Object.keys(rest).length) await this.#write(rest);
    else await rm(this.file, { force: true });
  }

  async #file() {
    try {
      return JSON.parse(await readFile(this.file, "utf8")) ?? {};
    } catch {
      return {};
    }
  }

  async #write(all) {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const draft = `${this.file}.${process.pid}`;
    await writeFile(draft, JSON.stringify(all, null, 2), { mode: 0o600 });
    await chmod(draft, 0o600);
    await rename(draft, this.file);
  }
}

function read(value) {
  const [, made, key] = /^(login|pasted):(tapewing_sk_[\w-]+)$/.exec(value ?? "") ?? [];
  return key ? { key, made } : null;
}

function security(args, input) {
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/security", args, { stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("error", () => resolve({ code: 1, out: "" }));
    child.on("close", (code) => resolve({ code, out }));
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}
