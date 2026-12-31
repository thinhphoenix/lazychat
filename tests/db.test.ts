import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ChatDatabase } from "../src/db.ts";
import { openTempDb, type TempDb } from "./helpers.ts";

let open: TempDb | null = null;

afterEach(async () => {
  if (open) {
    await open.cleanup();
    open = null;
  }
});

describe("ChatDatabase", () => {
  test("starts with one empty room and no default name", async () => {
    open = await openTempDb();
    const info = await open.db.getRoomInfo();
    expect(info).toEqual({ version: 0, epoch: 0, count: 0, maxId: 0 });
    expect(await open.db.getDefaultName()).toBeNull();
    const snapshot = await open.db.getSnapshot();
    expect(snapshot.messages).toEqual([]);
    expect(snapshot.hasOlder).toBe(false);
    expect(snapshot.total).toBe(0);
  });

  test("persists messages and bumps the room version", async () => {
    open = await openTempDb();
    const first = await open.db.sendMessage("alice", "hello");
    const second = await open.db.sendMessage("bob", "hi", "system");
    expect(first.id).toBeGreaterThan(0);
    expect(second.id).toBeGreaterThan(first.id);
    expect(first.kind).toBe("user");
    expect(second.kind).toBe("system");

    const all = await open.db.getMessages();
    expect(all.map((message) => message.body)).toEqual(["hello", "hi"]);
    const info = await open.db.getRoomInfo();
    expect(info.count).toBe(2);
    expect(info.version).toBe(2);
    expect(info.maxId).toBe(second.id);
    expect(await open.db.getMessagesAfter(first.id)).toHaveLength(1);
  });

  test("loads the newest page first and pages backward on demand", async () => {
    open = await openTempDb();
    for (let i = 1; i <= 35; i += 1) {
      await open.db.sendMessage(i % 2 === 0 ? "bob" : "alice", `message-${String(i).padStart(3, "0")}`);
    }

    const snapshot = await open.db.getSnapshot(10);
    expect(snapshot.total).toBe(35);
    expect(snapshot.epoch).toBe(0);
    expect(snapshot.hasOlder).toBe(true);
    expect(snapshot.messages.map((message) => message.body)).toEqual(
      Array.from({ length: 10 }, (_, i) => `message-${String(i + 26).padStart(3, "0")}`),
    );

    const page2 = await open.db.getMessagePage(26, 10);
    expect(page2.hasOlder).toBe(true);
    expect(page2.messages[0]?.body).toBe("message-016");
    expect(page2.messages.at(-1)?.body).toBe("message-025");

    const page3 = await open.db.getMessagePage(16, 10);
    expect(page3.hasOlder).toBe(true);
    expect(page3.messages[0]?.body).toBe("message-006");
    expect(page3.messages.at(-1)?.body).toBe("message-015");

    const page4 = await open.db.getMessagePage(6, 10);
    expect(page4.hasOlder).toBe(false);
    expect(page4.messages.map((message) => message.body)).toEqual([
      "message-001",
      "message-002",
      "message-003",
      "message-004",
      "message-005",
    ]);

    const exact = await open.db.getMessagePage(31, 30);
    expect(exact.messages).toHaveLength(30);
    expect(exact.hasOlder).toBe(false);
  });

  test("rename keeps history under the new display name", async () => {
    open = await openTempDb();
    const mine = await open.db.sendMessage("alice", "from alice");
    const theirs = await open.db.sendMessage("bob", "from bob");
    const versionBefore = (await open.db.getRoomInfo()).version;

    await open.db.renameAuthor("alice", "alicia");
    const all = await open.db.getMessages();
    expect(all.find((message) => message.id === mine.id)?.author).toBe("alicia");
    expect(all.find((message) => message.id === theirs.id)?.author).toBe("bob");
    expect((await open.db.getRoomInfo()).version).toBe(versionBefore + 1);
  });

  test("clear removes history, leaves a system note and bumps the epoch", async () => {
    open = await openTempDb();
    await open.db.sendMessage("alice", "one");
    await open.db.sendMessage("alice", "two");
    const before = await open.db.getRoomInfo();

    await open.db.clearRoom("alice");
    const after = await open.db.getRoomInfo();
    expect(after.epoch).toBe(before.epoch + 1);
    expect(after.version).toBe(before.version + 1);
    expect(after.count).toBe(1);
    const snapshot = await open.db.getSnapshot();
    expect(snapshot.messages).toHaveLength(1);
    expect(snapshot.messages[0]?.kind).toBe("system");
    expect(snapshot.messages[0]?.body).toBe("Room cleared by alice");
    expect(snapshot.hasOlder).toBe(false);
  });

  test("another OS process can open and write while this one stays connected", async () => {
    open = await openTempDb();
    const script = join(import.meta.dir, "fixtures", "hold-db.ts");
    // `open` already holds a live connection in this process. The child opens
    // the same file, writes, and keeps its connection open.
    const child = Bun.spawn([process.execPath, script, open.path, "2500"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let stdout = "";
    const deadline = Date.now() + 6_000;
    while (!stdout.includes("READY")) {
      if (Date.now() > deadline) throw new Error(`holder process did not start: ${stdout}`);
      const { value, done } = await reader.read();
      if (done) break;
      stdout += decoder.decode(value, { stream: true });
    }
    reader.releaseLock();
    if (!stdout.includes("READY")) {
      const stderr = await new Response(child.stderr).text();
      throw new Error(`holder process failed: ${stderr}`);
    }

    // Writes from the original connection and a third connection both work
    // while the child process is still connected.
    await open.db.sendMessage("parent", "while holder is connected");
    const second = await ChatDatabase.open(open.path);
    try {
      await second.sendMessage("third", "from a second connection");
      expect((await second.getMessages()).map((message) => message.body)).toEqual([
        "from holder process",
        "while holder is connected",
        "from a second connection",
      ]);
    } finally {
      await second.close();
    }

    const exitCode = await child.exited;
    if (exitCode !== 0) {
      const stderr = await new Response(child.stderr).text();
      throw new Error(`holder process exited with ${exitCode}: ${stderr}`);
    }
    expect((await open.db.getMessages()).map((message) => message.body)).toEqual([
      "from holder process",
      "while holder is connected",
      "from a second connection",
    ]);
  }, 12_000);

  test("default name is stored in meta", async () => {
    open = await openTempDb();
    await open.db.setDefaultName("thinhphoenix");
    expect(await open.db.getDefaultName()).toBe("thinhphoenix");
    await open.db.setDefaultName("alice");
    expect(await open.db.getDefaultName()).toBe("alice");
  });

  test("presence rows heartbeat, type, expire and get pruned", async () => {
    open = await openTempDb();
    await open.db.setTyping("a", "alice", 1, 100, 1_000, 0);
    await open.db.setTyping("b", "bob", 2, 200, 1_000, 3_500);
    let rows = await open.db.getPresence(1_000);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ instanceId: "a", name: "alice", typingUntil: 0 });
    expect(rows[1]).toMatchObject({ instanceId: "b", name: "bob", typingUntil: 3_500 });

    // Heartbeats refresh last_seen without clearing a typing lease.
    await open.db.heartbeat("b", "bobby", 2, 200, 2_000);
    rows = await open.db.getPresence(2_000);
    const bob = rows.find((row) => row.instanceId === "b");
    expect(bob).toMatchObject({ name: "bobby", lastSeen: 2_000, typingUntil: 3_500 });

    await open.db.clearTyping("b");
    rows = await open.db.getPresence(2_000);
    expect(rows.find((row) => row.instanceId === "b")?.typingUntil).toBe(0);

    await open.db.removePresence("b");
    await open.db.prunePresence(1_500);
    rows = await open.db.getPresence(0);
    expect(rows).toEqual([]);
  });
});
