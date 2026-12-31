import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCliArgs } from "../src/cli.ts";
import { defaultExportName, exportConversation, formatTranscript } from "../src/export.ts";
import { isOpenableUrl, normalizeOpenableUrl } from "../src/open-url.ts";
import type { ChatMessage } from "../src/db.ts";
import { makeTempDir, removeDir } from "./helpers.ts";

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) removeDir(dirs.pop()!);
});

describe("CLI parsing", () => {
  test("parses name, db, tracker and swarm options", () => {
    const parsed = parseCliArgs([
      "--name",
      "Alice",
      "--db",
      "room.db",
      "--tracker",
      "udp://tracker.example:1337/announce",
      "--tracker=https://tracker.example/announce",
      "--trackers",
      "my-trackers.txt",
      "--swarm",
      "secret",
    ]);
    expect(parsed.error).toBeUndefined();
    expect(parsed.name).toBe("Alice");
    expect(parsed.db).toBe("room.db");
    expect(parsed.trackers).toEqual([
      "udp://tracker.example:1337/announce",
      "https://tracker.example/announce",
    ]);
    expect(parsed.trackersFile).toBe("my-trackers.txt");
    expect(parsed.swarm).toBe("secret");
  });

  test("supports short flags, help, version and --no-tracker", () => {
    expect(parseCliArgs(["-n", "bob"])).toMatchObject({ name: "bob" });
    expect(parseCliArgs(["-h"])).toMatchObject({ help: true });
    expect(parseCliArgs(["-v"])).toMatchObject({ version: true });
    expect(parseCliArgs(["--no-tracker"])).toMatchObject({ noTracker: true });
  });

  test("parses the update subcommand and its --check flag", () => {
    expect(parseCliArgs(["update"])).toMatchObject({ command: "update" });
    expect(parseCliArgs(["upgrade"])).toMatchObject({ command: "update" });
    expect(parseCliArgs(["update", "--check"])).toMatchObject({ command: "update", check: true });
    expect(parseCliArgs(["update", "--help"])).toMatchObject({ command: "update", help: true });
    expect(parseCliArgs(["update", "--wat"]).error).toContain("Unknown option");
    expect(parseCliArgs(["--check"]).error).toContain("only be used with `lazychat update`");
  });

  test("reports invalid input clearly", () => {
    expect(parseCliArgs(["--wat"]).error).toContain("Unknown option");
    expect(parseCliArgs(["--name"]).error).toContain("needs a value");
    expect(parseCliArgs(["--name="]).error).toContain("cannot be empty");
    expect(parseCliArgs(["--tracker"]).error).toContain("tracker URL");
    expect(parseCliArgs(["--trackers"]).error).toContain("file path");
  });
});

describe("link opening safety", () => {
  test("allows only http, https and mailto links", () => {
    expect(isOpenableUrl("https://example.com/docs?q=1&x=2")).toBe(true);
    expect(isOpenableUrl("http://example.com")).toBe(true);
    expect(isOpenableUrl("mailto:someone@example.com")).toBe(true);
    expect(isOpenableUrl("javascript:alert(1)")).toBe(false);
    expect(isOpenableUrl("file:///etc/passwd")).toBe(false);
    expect(isOpenableUrl("data:text/html,<h1>x</h1>")).toBe(false);
    expect(isOpenableUrl("not a url")).toBe(false);
    expect(isOpenableUrl("")).toBe(false);
  });

  test("normalizes bare www hosts to https", () => {
    expect(normalizeOpenableUrl("www.example.com/path")).toBe("https://www.example.com/path");
    expect(normalizeOpenableUrl("  https://example.com  ")).toBe("https://example.com");
    expect(normalizeOpenableUrl("ftp://example.com")).toBeNull();
  });
});

describe("transcript export", () => {
  const messages: ChatMessage[] = [
    { id: 1, author: "alice", body: "Hello **room**", kind: "user", createdAt: new Date(2026, 0, 2, 9, 5).getTime() },
    { id: 2, author: "bob", body: "Room cleared by bob", kind: "system", createdAt: new Date(2026, 0, 2, 9, 6).getTime() },
  ];

  test("formats markdown with authors, timestamps and system notes", () => {
    const text = formatTranscript(messages, { exportedAt: new Date(2026, 0, 2, 10, 0).getTime() });
    expect(text).toContain("# #general");
    expect(text).toContain("_Exported from lazychat · 2026-01-02 10:00 · 2 messages_");
    expect(text).toContain("**alice** · 2026-01-02 09:05");
    expect(text).toContain("Hello **room**");
    expect(text).toContain("_Room cleared by bob · 2026-01-02 09:06_");
  });

  test("writes to an explicit file, creating parent folders", async () => {
    const dir = makeTempDir("lazychat-export-");
    dirs.push(dir);
    const target = join(dir, "nested", "chat.md");
    const result = await exportConversation(messages, {
      target,
      now: new Date(2026, 0, 2, 10, 0).getTime(),
    });
    expect(result).toEqual({ path: target, count: 2 });
    expect(existsSync(target)).toBe(true);
    expect(readFileSync(target, "utf8")).toContain("Hello **room**");
  });

  test("treats an existing directory as the destination folder", async () => {
    const dir = makeTempDir("lazychat-export-");
    dirs.push(dir);
    const now = new Date(2026, 0, 2, 10, 0, 5).getTime();
    const result = await exportConversation(messages, { target: dir, now });
    expect(result.path).toBe(join(dir, defaultExportName(now)));
    expect(defaultExportName(now)).toBe("lazychat-export-20260102-100005.md");
    expect(existsSync(result.path)).toBe(true);
  });

  test("uses the current directory by default and handles tilde paths", async () => {
    const dir = makeTempDir("lazychat-export-");
    dirs.push(dir);
    const now = new Date(2026, 0, 2, 10, 0, 5).getTime();
    const result = await exportConversation(messages, { cwd: dir, now });
    expect(result.path).toBe(join(dir, "lazychat-export-20260102-100005.md"));
    expect(existsSync(result.path)).toBe(true);
  });
});
