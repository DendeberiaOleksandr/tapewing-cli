import { hostname } from "node:os";
import { Api } from "./api.js";
import { teachClaude } from "./claude.js";
import { CliError } from "./errors.js";

/** Signs in through the browser: shows a code, waits until a person allows it, and keeps the key it gets. */
export async function login(ctx) {
  const { credentials, say, pause, open, base, version } = ctx;
  const anyone = new Api({ base, version, pause });
  const started = await anyone.startLogin(hostname().replace(/\.(local|lan|home)$/, ""));
  say(`\nYour code: ${started.userCode}\n`);
  say(`Allow it here, if the page shows the same code:\n${started.verificationUrl}\n`);
  if (!(await open(started.verificationUrl))) say("Open that address in a browser, on any device.");
  say("Waiting for you to allow it…");
  const until = Date.parse(started.expiresAt);
  for (;;) {
    await pause(started.intervalSeconds * 1000);
    const { status, secret } = await anyone.collectLogin(started.deviceCode);
    if (status === "APPROVED") return remember(ctx, { key: secret, made: "login" });
    if (status === "DENIED") throw new CliError("You refused it on the site, so nothing was connected.");
    if (status !== "PENDING" || Date.now() > until + 60_000) throw new CliError("The code expired. Run tapewing login to get a new one.");
  }
}

/** Checks a key before keeping it, then ends the one this computer had before. */
export async function remember(ctx, saved) {
  const { credentials, base, version, pause, say } = ctx;
  const about = await new Api({ key: saved.key, base, version, pause }).key();
  const before = await credentials.load(base);
  const place = await credentials.save(base, saved);
  if (before?.made === "login" && before.key !== saved.key) await revoke({ base, version, pause }, before.key);
  say(`Signed in to ${about.workspace}. The key is in ${place}.`);
  await teachClaude(ctx);
  return about;
}

/** Forgets the key here. A key made by signing in is revoked too; a pasted one may be in use elsewhere, so it stays. */
export async function logout({ credentials, claude, base, version, pause, say, env }) {
  const saved = await credentials.load(base);
  if (!saved) {
    say("You’re not signed in on this computer.");
  } else {
    const ended = saved.made === "login" && (await revoke({ base, version, pause }, saved.key));
    await credentials.forget(base);
    await claude.remove();
    say(ended ? "Signed out. The key no longer works."
      : `Signed out here. The key ${saved.made === "pasted" ? "you pasted still works" : "may still work"}; revoke it under API keys in Tapewing if nothing else needs it.`);
  }
  if (env.TAPEWING_KEY) say("TAPEWING_KEY is still set in this terminal, so commands go on using it.");
  return !!saved;
}

async function revoke({ base, version, pause }, key) {
  try {
    await new Api({ key, base, version, pause }).revokeKey();
    return true;
  } catch (e) {
    return e.status === 401; // it had stopped working already
  }
}
