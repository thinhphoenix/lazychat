import { spawn } from "node:child_process";

const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** Only web and mail links may be handed to the operating system. */
export function isOpenableUrl(raw: string): boolean {
  return normalizeOpenableUrl(raw) !== null;
}

/**
 * Validate a URL discovered in a message and return the string to open.
 * Bare "www.example.com" targets get https://; unsupported schemes return null.
 */
export function normalizeOpenableUrl(raw: string): string | null {
  let value = raw.trim();
  if (!value) return null;
  if (/^www\./i.test(value)) value = `https://${value}`;
  try {
    const parsed = new URL(value);
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) return null;
    return value;
  } catch {
    return null;
  }
}

/** Open a validated link with the operating system's default handler. */
export function openExternalUrl(raw: string): void {
  const url = normalizeOpenableUrl(raw);
  if (!url) throw new Error("Only http, https and mailto links can be opened");

  const child =
    process.platform === "win32"
      ? // rundll32 avoids cmd.exe parsing, so '&' and '%' in URLs are safe.
        spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        })
      : process.platform === "darwin"
        ? spawn("open", [url], { detached: true, stdio: "ignore" })
        : spawn("xdg-open", [url], { detached: true, stdio: "ignore" });

  child.on("error", () => {
    // There is no useful terminal UI left to show this on if the opener is missing.
  });
  child.unref();
}
