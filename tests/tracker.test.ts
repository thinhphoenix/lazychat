import { afterEach, describe, expect, test } from "bun:test";
import { createBootstrap } from "../src/bootstrap.ts";
import {
  LocalTracker,
  PRESENCE_TTL_MS,
  TYPING_THROTTLE_MS,
  TYPING_TTL_MS,
} from "../src/tracker.ts";
import { normalizeDisplayName, fitStatusLine, groupPeers } from "../src/format.ts";
import { SPINNER_FRAMES } from "../src/theme.ts";
import { openTempDb, type TempDb } from "./helpers.ts";

let open: TempDb | null = null;

afterEach(async () => {
  if (open) {
    await open.cleanup();
    open = null;
  }
});

function tracker(db: TempDb["db"], name: string, instanceId: string, startedAt: number): LocalTracker {
  return new LocalTracker(db, name, { instanceId, startedAt, pid: 100 });
}

describe("LocalTracker", () => {
  test("announces sessions and reports presence and typing across instances", async () => {
    open = await openTempDb();
    const now = 10_000;
    const alice = tracker(open.db, "alice", "inst-alice", now);
    const bob = tracker(open.db, "bob", "inst-bob", now + 10);

    await alice.announce(now);
    await bob.announce(now + 10);

    let poll = await alice.poll(now + 20);
    expect(poll.peers.map((peer) => peer.name)).toEqual(["alice", "bob"]);
    expect(poll.typers).toEqual([]);

    expect(await bob.typing(now + 30, true)).toBe(true);
    poll = await alice.poll(now + 40);
    expect(poll.typers).toEqual(["bob"]);
    // A session never sees itself as typing, even though its own lease is live.
    expect((await bob.poll(now + 40)).typers).toEqual([]);

    // Throttled calls do not hammer SQLite.
    expect(await bob.typing(now + 50)).toBe(false);
    expect(await bob.typing(now + 30 + TYPING_THROTTLE_MS)).toBe(true);

    // The typing lease expires even if no explicit stop arrives.
    poll = await alice.poll(now + 30 + TYPING_THROTTLE_MS + TYPING_TTL_MS + 1);
    expect(poll.typers).toEqual([]);

    await bob.typing(now + 3_000, true);
    await bob.stopTyping();
    poll = await alice.poll(now + 3_001);
    expect(poll.typers).toEqual([]);

    await bob.leave();
    await alice.heartbeat(now + 5_000);
    poll = await alice.poll(now + 5_001);
    expect(poll.peers.map((peer) => peer.name)).toEqual(["alice"]);

    // Without a heartbeat, presence expires after the TTL.
    poll = await alice.poll(now + 5_000 + PRESENCE_TTL_MS + 1);
    expect(poll.peers).toEqual([]);
  });

  test("deduplicates typing names and detects name collisions case-insensitively", async () => {
    open = await openTempDb();
    const now = Date.now();
    const first = tracker(open.db, "thinhphoenix", "inst-1", now);
    const second = tracker(open.db, "thinhphoenix", "inst-2", now + 1);
    const watcher = tracker(open.db, "alice", "inst-3", now + 2);
    await first.announce(now);
    await second.announce(now + 1);
    await watcher.announce(now + 2);
    await first.typing(now + 10, true);
    await second.typing(now + 10, true);

    const poll = await watcher.poll(now + 20);
    expect(poll.typers).toEqual(["thinhphoenix"]);
    expect(await LocalTracker.isNameOnline(open.db, "THINHPHOENIX", now + 20)).toBe(true);
    expect(await LocalTracker.isNameOnline(open.db, "nobody", now + 20)).toBe(false);

    await LocalTracker.pruneStale(open.db, now + 10_000);
    expect((await open.db.getPresence(0)).length).toBe(0);
  });
});

describe("createBootstrap", () => {
  test("first launch goes straight into the room and saves the name as default", async () => {
    open = await openTempDb();
    const bootstrap = await createBootstrap(open.db, { osUserName: "thinhphoenix" });
    expect(bootstrap.kind).toBe("chat");
    expect(bootstrap.name).toBe("thinhphoenix");
    expect(bootstrap.messages).toEqual([]);
    expect(bootstrap.totalCount).toBe(0);
    expect(bootstrap.hasOlder).toBe(false);
    expect(await open.db.getDefaultName()).toBe("thinhphoenix");
    expect(await LocalTracker.isNameOnline(open.db, "thinhphoenix")).toBe(true);
  });

  test("colliding OS username gets a session suffix and still becomes the saved default", async () => {
    open = await openTempDb();
    const other = tracker(open.db, "thinhphoenix", "other", Date.now());
    await other.announce();

    const bootstrap = await createBootstrap(open.db, { osUserName: "thinhphoenix" });
    expect(bootstrap.name).toBe("thinhphoenix-2");
    expect(await open.db.getDefaultName()).toBe("thinhphoenix");
  });

  test("saved default enters the room with only the newest page loaded", async () => {
    open = await openTempDb();
    await open.db.setDefaultName("alice");
    for (let i = 1; i <= 40; i += 1) {
      await open.db.sendMessage("bob", `msg-${i}`);
    }
    const bootstrap = await createBootstrap(open.db, { osUserName: "ignored" });
    expect(bootstrap.kind).toBe("chat");
    if (bootstrap.kind !== "chat") return;
    expect(bootstrap.name).toBe("alice");
    expect(bootstrap.messages).toHaveLength(30);
    expect(bootstrap.messages[0]?.body).toBe("msg-11");
    expect(bootstrap.messages.at(-1)?.body).toBe("msg-40");
    expect(bootstrap.totalCount).toBe(40);
    expect(bootstrap.hasOlder).toBe(true);
    expect(await LocalTracker.isNameOnline(open.db, "alice")).toBe(true);
  });

  test("saved default already online gets numeric suffixes without changing the default", async () => {
    open = await openTempDb();
    await open.db.setDefaultName("thinhphoenix");
    const first = tracker(open.db, "thinhphoenix", "first", Date.now());
    await first.announce();

    const second = await createBootstrap(open.db, { osUserName: "ignored" });
    expect(second.name).toBe("thinhphoenix-2");
    expect(await open.db.getDefaultName()).toBe("thinhphoenix");

    const third = await createBootstrap(open.db, { osUserName: "ignored" });
    expect(third.name).toBe("thinhphoenix-3");
    expect(await open.db.getDefaultName()).toBe("thinhphoenix");
    const online = (await open.db.getPresence(0)).map((peer) => peer.name).sort();
    expect(online).toEqual(["thinhphoenix", "thinhphoenix-2", "thinhphoenix-3"]);
  });

  test("--name enters directly as a session-only identity even when the default is online", async () => {
    open = await openTempDb();
    await open.db.setDefaultName("thinhphoenix");
    const other = tracker(open.db, "thinhphoenix", "other", Date.now());
    await other.announce();

    const bootstrap = await createBootstrap(open.db, { cliName: "  alice  ", osUserName: "ignored" });
    expect(bootstrap.kind).toBe("chat");
    if (bootstrap.kind !== "chat") return;
    expect(bootstrap.name).toBe("alice");
    expect(await open.db.getDefaultName()).toBe("thinhphoenix");
  });

  test("stale presence does not block the saved default", async () => {
    open = await openTempDb();
    await open.db.setDefaultName("alice");
    await open.db.setTyping("crashed", "alice", 1, 1, 1, 0);
    const bootstrap = await createBootstrap(open.db, { osUserName: "ignored" });
    expect(bootstrap.name).toBe("alice");
  });
});

describe("format helpers", () => {
  test("typing spinner uses the classic 10-frame six-dot Braille set", () => {
    expect([...SPINNER_FRAMES]).toEqual([
      "⠋",
      "⠙",
      "⠹",
      "⠸",
      "⠼",
      "⠴",
      "⠦",
      "⠧",
      "⠇",
      "⠏",
    ]);
    // Six-dot Braille only: U+2800–U+283F, never eight-dot glyphs like ⣾ (U+28FE).
    for (const frame of SPINNER_FRAMES) {
      const code = frame.codePointAt(0) ?? 0x2800;
      expect(code).toBeGreaterThanOrEqual(0x2800);
      expect(code).toBeLessThanOrEqual(0x283f);
    }
  });

  test("normalizes display names", () => {
    expect(normalizeDisplayName("  @Thinh   Phoenix  ")).toBe("Thinh Phoenix");
    expect(normalizeDisplayName("   ")).toBeNull();
    expect(normalizeDisplayName("@")).toBeNull();
    expect(Array.from(normalizeDisplayName("a".repeat(50)) ?? "")).toHaveLength(24);
    expect(normalizeDisplayName("Nguyễn Văn A")).toBe("Nguyễn Văn A");
  });

  test("groups peers with self first and counts duplicate names", () => {
    const groups = groupPeers(
      [
        { instanceId: "1", name: "bob", startedAt: 10 },
        { instanceId: "2", name: "alice", startedAt: 20 },
        { instanceId: "3", name: "Bob", startedAt: 15 },
      ],
      "alice",
    );
    expect(groups[0]).toMatchObject({ name: "alice", count: 1, isSelf: true });
    const bob = groups.find((group) => group.name.toLocaleLowerCase() === "bob");
    expect(bob?.count).toBe(2);
  });

  test("fits typing and toast into one row with typing taking priority", () => {
    expect(fitStatusLine(null, "✓ Exported", 40)).toEqual({ typing: null, toast: "✓ Exported" });
    expect(fitStatusLine("⣾ thinhphoenix đang nhập", null, 40)).toEqual({
      typing: "⣾ thinhphoenix đang nhập",
      toast: null,
    });
    const both = fitStatusLine("⣾ thinhphoenix đang nhập", "✓ Room exported to a file", 40);
    expect(both.typing).toBe("⣾ thinhphoenix đang nhập");
    expect(both.toast).not.toBeNull();
    expect(Array.from(both.toast ?? "").length).toBeLessThanOrEqual(16);
    expect(fitStatusLine("⣾ someone đang nhập", "✓ done", 20).toast).toBeNull();
  });
});
