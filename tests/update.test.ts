import { describe, expect, test } from "bun:test";
import {
  compareVersions,
  fetchLatestVersion,
  NPM_PACKAGE,
  parseVersion,
  REGISTRY_LATEST_URL,
  runUpdate,
  type InstallOutcome,
} from "../src/update.ts";

function jsonResponse(body: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function latestFetch(version: string, status: number = 200): typeof fetch {
  return (async () => jsonResponse({ version }, status)) as unknown as typeof fetch;
}

describe("semver comparison", () => {
  test("parses plain and prerelease versions", () => {
    expect(parseVersion("1.2.3")).toEqual({ major: 1, minor: 2, patch: 3, prerelease: [] });
    expect(parseVersion("v2.0.0-beta.1")).toEqual({
      major: 2,
      minor: 0,
      patch: 0,
      prerelease: ["beta", "1"],
    });
    expect(parseVersion("1.2")).toBeNull();
    expect(parseVersion("latest")).toBeNull();
  });

  test("compares release and prerelease precedence", () => {
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.1", "1.0.0")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.1")).toBeLessThan(0);
    expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareVersions("2.0.0", "1.99.99")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-beta", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0", "1.0.0-rc.1")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0-beta.2", "1.0.0-beta.10")).toBeLessThan(0);
    expect(compareVersions("1.0.0-alpha", "1.0.0-alpha.1")).toBeLessThan(0);
    expect(() => compareVersions("nope", "1.0.0")).toThrow("Invalid version");
  });
});

describe("npm registry lookup", () => {
  test("requests the scoped package's latest dist-tag", async () => {
    let requestedUrl = "";
    let accept = "";
    const stub = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requestedUrl = String(input);
      accept = new Headers(init?.headers).get("accept") ?? "";
      return jsonResponse({ name: NPM_PACKAGE, version: "3.4.5" });
    }) as unknown as typeof fetch;

    expect(await fetchLatestVersion(stub, 1_000)).toBe("3.4.5");
    expect(REGISTRY_LATEST_URL).toBe("https://registry.npmjs.org/@thinhphoenix%2Flazychat/latest");
    expect(requestedUrl).toBe(REGISTRY_LATEST_URL);
    expect(accept).toBe("application/json");
  });

  test("reports HTTP failures and malformed payloads", async () => {
    await expect(fetchLatestVersion(latestFetch("1.0.0", 404), 1_000)).rejects.toThrow("HTTP 404");
    const malformed = (async () => jsonResponse({ version: "not-a-version" })) as unknown as typeof fetch;
    await expect(fetchLatestVersion(malformed, 1_000)).rejects.toThrow("no valid version");
  });
});

describe("runUpdate", () => {
  test("reports when already up to date and never installs", async () => {
    const output: string[] = [];
    let installs = 0;
    const code = await runUpdate({
      currentVersion: "1.0.0",
      fetchImpl: latestFetch("1.0.0"),
      install: async () => {
        installs += 1;
        return { ok: true };
      },
      out: (line) => output.push(line),
    });
    expect(code).toBe(0);
    expect(installs).toBe(0);
    expect(output.join("\n")).toContain("lazychat v1.0.0 is already up to date.");
  });

  test("--check only reports a newer version", async () => {
    const output: string[] = [];
    let installs = 0;
    const code = await runUpdate({
      check: true,
      currentVersion: "1.0.0",
      fetchImpl: latestFetch("1.2.0"),
      install: async () => {
        installs += 1;
        return { ok: true };
      },
      out: (line) => output.push(line),
    });
    expect(code).toBe(0);
    expect(installs).toBe(0);
    expect(output.join("\n")).toContain("Update available: v1.0.0 → v1.2.0.");
    expect(output.join("\n")).toContain("lazychat update");
  });

  test("installs the newer version globally and reports success", async () => {
    const output: string[] = [];
    const installed: string[] = [];
    const code = await runUpdate({
      currentVersion: "1.0.0",
      fetchImpl: latestFetch("1.2.0"),
      install: async (version): Promise<InstallOutcome> => {
        installed.push(version);
        return { ok: true };
      },
      out: (line) => output.push(line),
    });
    expect(code).toBe(0);
    expect(installed).toEqual(["1.2.0"]);
    expect(output[0]).toBe("Updating lazychat v1.0.0 → v1.2.0...");
    expect(output.join("\n")).toContain("Updated to v1.2.0. Restart lazychat to use the new version.");
  });

  test("a local/dev version newer than npm latest is left alone", async () => {
    const output: string[] = [];
    let installs = 0;
    const code = await runUpdate({
      currentVersion: "1.3.0",
      fetchImpl: latestFetch("1.2.0"),
      install: async () => {
        installs += 1;
        return { ok: true };
      },
      out: (line) => output.push(line),
    });
    expect(code).toBe(0);
    expect(installs).toBe(0);
    expect(output.join("\n")).toContain("is newer than npm latest v1.2.0");
  });

  test("a failed install exits 1 with a manual command on non-Windows", async () => {
    const output: string[] = [];
    const code = await runUpdate({
      currentVersion: "1.0.0",
      fetchImpl: latestFetch("1.2.0"),
      platform: "linux",
      install: async () => ({ ok: false, detail: "permission denied" }),
      out: (line) => output.push(line),
    });
    expect(code).toBe(1);
    expect(output.join("\n")).toContain("Update failed: permission denied");
    expect(output.join("\n")).toContain(`bun add -g ${NPM_PACKAGE}@latest`);
  });

  test("on Windows a locked launcher falls back to a detached background install", async () => {
    const output: string[] = [];
    const scheduled: string[] = [];
    const code = await runUpdate({
      currentVersion: "1.0.0",
      fetchImpl: latestFetch("1.2.0"),
      platform: "win32",
      install: async () => ({ ok: false, detail: "EPERM: lazychat.exe is in use" }),
      scheduleDetachedInstall: (version) => {
        scheduled.push(version);
        return true;
      },
      out: (line) => output.push(line),
    });
    expect(code).toBe(0);
    expect(scheduled).toEqual(["1.2.0"]);
    expect(output.join("\n")).toContain("finishing in the background");
    expect(output.join("\n")).toContain("start lazychat again (v1.2.0)");
  });

  test("on Windows, if the detached fallback cannot start it still exits 1", async () => {
    const output: string[] = [];
    const code = await runUpdate({
      currentVersion: "1.0.0",
      fetchImpl: latestFetch("1.2.0"),
      platform: "win32",
      install: async () => ({ ok: false, detail: "EPERM" }),
      scheduleDetachedInstall: () => false,
      out: (line) => output.push(line),
    });
    expect(code).toBe(1);
    expect(output.join("\n")).toContain("Install manually with");
  });

  test("network errors while checking exit 1", async () => {
    const output: string[] = [];
    const failingFetch = (async () => {
      throw new Error("getaddrinfo ENOTFOUND registry.npmjs.org");
    }) as unknown as typeof fetch;
    const code = await runUpdate({
      currentVersion: "1.0.0",
      fetchImpl: failingFetch,
      out: (line) => output.push(line),
    });
    expect(code).toBe(1);
    expect(output.join("\n")).toContain("Could not check npm for updates");
    expect(output.join("\n")).toContain("ENOTFOUND");
  });
});
