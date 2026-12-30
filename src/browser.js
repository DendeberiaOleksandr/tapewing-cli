import { spawn } from "node:child_process";

/** Opens a page in the person's browser. False when there is none to open; the address is always printed too. */
export function openInBrowser(url) {
  const { protocol } = new URL(url);
  if (protocol !== "https:" && protocol !== "http:") return Promise.resolve(false);
  const [command, ...args] = process.platform === "darwin" ? ["open", url]
    : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", url] : ["xdg-open", url];
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => resolve(false));
    child.on("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}
