import { APP_VERSION } from "./theme.ts";

export const NPM_PACKAGE = "@thinhphoenix/lazychat";
/** `latest` dist-tag endpoint (scoped slash percent-encoded for the registry). */
export const REGISTRY_LATEST_URL = `https://registry.npmjs.org/${NPM_PACKAGE.replace("/", "%2F")}/latest`;

interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

export function parseVersion(raw: string): ParsedVersion | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

/** Compare semver strings: > 0 when a is newer than b, < 0 when older, 0 when equal. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) throw new Error(`Invalid version: ${!left ? a : b}`);

  for (const key of ["major", "minor", "patch"] as const) {
    if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1;
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1; // release > prerelease
  if (right.prerelease.length === 0) return -1;

  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const x = left.prerelease[index];
    const y = right.prerelease[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) return Number(x) > Number(y) ? 1 : -1;
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

/** Read the `latest` version from the npm registry. */
export async function fetchLatestVersion(
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = 10_000,
): Promise<string> {
  const response = await fetchImpl(REGISTRY_LATEST_URL, {
    headers: { accept: "application/json", "user-agent": `lazychat/${APP_VERSION}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`npm registry returned HTTP ${response.status}`);
  const payload = (await response.json()) as { version?: unknown };
  if (typeof payload.version !== "string" || !parseVersion(payload.version)) {
    throw new Error("npm registry response has no valid version");
  }
  return payload.version;
}

export interface InstallOutcome {
  ok: boolean;
  detail?: string;
}

/** Install an exact version globally with Bun: `bun add -g @thinhphoenix/lazychat@<version>`. */
export async function installGlobally(version: string): Promise<InstallOutcome> {
  try {
    const child = Bun.spawn([process.execPath, "add", "-g", `${NPM_PACKAGE}@${version}`], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const detail = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
    return { ok: exitCode === 0, detail };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

const DETACHED_INSTALL_SCRIPT = `
  await Bun.sleep(1500);
  const spec = process.env.LAZYCHAT_UPDATE_SPEC;
  if (spec) {
    const child = Bun.spawn([process.execPath, "add", "-g", spec], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    await child.exited;
  }
`;

/**
 * Windows cannot overwrite a running .exe shim. If the in-process `bun add -g`
 * fails (typically because lazychat.exe is in use), spawn a hidden helper that
 * waits for this process to exit and then installs the new version.
 */
export function scheduleDetachedInstall(version: string): boolean {
  try {
    const child = Bun.spawn([process.execPath, "-e", DETACHED_INSTALL_SCRIPT], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
      detached: true,
      env: { ...process.env, LAZYCHAT_UPDATE_SPEC: `${NPM_PACKAGE}@${version}` },
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export interface RunUpdateOptions {
  /** Only report whether a newer version exists; do not install. */
  check?: boolean;
  currentVersion?: string;
  fetchImpl?: typeof fetch;
  install?: (version: string) => Promise<InstallOutcome>;
  scheduleDetachedInstall?: (version: string) => boolean;
  platform?: NodeJS.Platform;
  out?: (line: string) => void;
}

/**
 * `lazychat update` / `lazychat update --check`.
 * Returns a process exit code: 0 on success / up-to-date / check-complete, 1 on error.
 */
export async function runUpdate(options: RunUpdateOptions = {}): Promise<number> {
  const out = options.out ?? ((line: string) => console.log(line));
  const currentVersion = options.currentVersion ?? APP_VERSION;
  const platform = options.platform ?? process.platform;

  let latestVersion: string;
  try {
    latestVersion = await fetchLatestVersion(options.fetchImpl ?? fetch);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    out(`Could not check npm for updates: ${reason}`);
    return 1;
  }

  let comparison: number;
  try {
    comparison = compareVersions(latestVersion, currentVersion);
  } catch (error) {
    out(`Update check failed: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  if (comparison <= 0) {
    out(
      comparison < 0
        ? `lazychat v${currentVersion} is newer than npm latest v${latestVersion}.`
        : `lazychat v${currentVersion} is already up to date.`,
    );
    return 0;
  }

  if (options.check) {
    out(`Update available: v${currentVersion} → v${latestVersion}. Run \`lazychat update\` to install.`);
    return 0;
  }

  out(`Updating lazychat v${currentVersion} → v${latestVersion}...`);
  const outcome = await (options.install ?? installGlobally)(latestVersion);
  if (outcome.ok) {
    out(`Updated to v${latestVersion}. Restart lazychat to use the new version.`);
    return 0;
  }

  if (platform === "win32") {
    const scheduled = (options.scheduleDetachedInstall ?? scheduleDetachedInstall)(latestVersion);
    if (scheduled) {
      out("The lazychat launcher is currently in use, so the update is finishing in the background.");
      out(`Wait a second, then start lazychat again (v${latestVersion}).`);
      return 0;
    }
  }

  out(`Update failed${outcome.detail ? `: ${outcome.detail}` : "."}`);
  out(`Install manually with: bun add -g ${NPM_PACKAGE}@latest`);
  return 1;
}
