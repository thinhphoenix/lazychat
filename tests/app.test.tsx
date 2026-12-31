import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/app.tsx";
import { createBootstrap } from "../src/bootstrap.ts";
import {
  BitTorrentPresence,
  encodeBencode,
  type BtSnapshot,
} from "../src/bt-presence.ts";
import { LocalTracker } from "../src/tracker.ts";
import { openTempDb, sleep, waitFor, type TempDb } from "./helpers.ts";

type Setup = Awaited<ReturnType<typeof testRender>>;

const cleanups: Array<() => Promise<void> | void> = [];
const originalConsoleError = console.error;

beforeAll(() => {
  // OpenTUI's test input helpers fire real key events outside React's act();
  // React 19 logs a warning for every state update triggered that way.
  console.error = (...args: unknown[]) => {
    const text = args.map((value) => String(value)).join(" ");
    if (text.includes("not wrapped in act")) return;
    originalConsoleError(...args);
  };
});

afterAll(() => {
  console.error = originalConsoleError;
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup();
    } catch {
      // Best-effort cleanup; tests assert their own behavior.
    }
  }
});

function defer(cleanup: () => Promise<void> | void): void {
  cleanups.push(cleanup);
}

async function pump(setup: Setup, ms: number = 60): Promise<string> {
  await sleep(ms);
  await setup.renderOnce();
  return setup.captureCharFrame();
}

async function waitForFrameContaining(
  setup: Setup,
  expected: string | ((frame: string) => boolean),
  timeoutMs: number = 8_000,
): Promise<string> {
  const started = Date.now();
  let lastFrame = "";
  while (Date.now() - started < timeoutMs) {
    await setup.renderOnce();
    lastFrame = setup.captureCharFrame();
    const ok = typeof expected === "string" ? lastFrame.includes(expected) : expected(lastFrame);
    if (ok) return lastFrame;
    await sleep(30);
  }
  const label = typeof expected === "string" ? JSON.stringify(expected) : "predicate";
  throw new Error(`Timed out waiting for frame ${label}\n--- last frame ---\n${lastFrame}`);
}

async function openApp(
  options: {
    cliName?: string;
    width?: number;
    height?: number;
    kittyKeyboard?: boolean;
    btConfig?: { trackers: string[]; swarm?: string };
    onOpenUrl?: (url: string) => void | Promise<void>;
    beforeBootstrap?: (open: TempDb) => Promise<void>;
    setupDb?: (open: TempDb) => Promise<void>;
  } = {},
): Promise<{ open: TempDb; setup: Setup; exits: Array<number | undefined> }> {
  const open = await openTempDb();
  defer(open.cleanup);
  if (options.setupDb) await options.setupDb(open);
  if (options.beforeBootstrap) await options.beforeBootstrap(open);
  const bootstrap = await createBootstrap(open.db, {
    cliName: options.cliName,
    osUserName: "thinhphoenix",
  });
  const exits: Array<number | undefined> = [];
  const setup = await testRender(
    <App
      db={open.db}
      bootstrap={bootstrap}
      onExit={(code) => exits.push(code)}
      btConfig={options.btConfig}
      onOpenUrl={options.onOpenUrl}
    />,
    {
      width: options.width ?? 120,
      height: options.height ?? 34,
      kittyKeyboard: options.kittyKeyboard ?? true,
      useMouse: true,
    },
  );
  defer(async () => {
    await setup.dispose();
    await sleep(40);
  });
  return { open, setup, exits };
}

// Classic 10-frame six-dot Braille spinner: ⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏
const SPINNER_PATTERN = "[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]";

describe("App — chat flow", () => {
  test("first launch goes straight into chat; first message, typing indicator and incoming reply", async () => {
    const { open, setup } = await openApp();

    // No onboarding wizard: `lazychat` with no flags lands in #general as the OS name.
    let frame = await waitForFrameContaining(setup, "You're thinhphoenix in #general.");
    expect(frame).toContain("# general");
    expect(frame).toContain("thinhphoenix (you)");
    expect(await open.db.getDefaultName()).toBe("thinhphoenix");

    // Send a Markdown message with Enter.
    await setup.mockInput.typeText("hello **world**");
    await pump(setup, 80);
    setup.mockInput.pressEnter();
    frame = await waitForFrameContaining(setup, (value) => value.includes("hello world") && value.includes("You"));
    expect((await open.db.getMessages()).map((message) => message.body)).toEqual([
      "hello **world**",
    ]);
    expect(frame).toContain("1 message");

    // Another local session joins, types, and the indicator spins.
    const bob = new LocalTracker(open.db, "bob");
    await bob.announce();
    defer(() => bob.leave());
    frame = await waitForFrameContaining(setup, (value) => value.includes("2 online") && value.includes("bob"));
    await bob.typing(Date.now(), true);
    frame = await waitForFrameContaining(
      setup,
      (value) => new RegExp(`${SPINNER_PATTERN} bob đang nhập`).test(value),
    );
    // The indicator sits inside the transcript, after the newest message and
    // above the composer, not in a bar underneath the chat.
    const typingIndex = frame.indexOf("bob đang nhập");
    expect(typingIndex).toBeGreaterThan(frame.indexOf("hello world"));
    expect(typingIndex).toBeLessThan(frame.lastIndexOf("╭"));
    const firstSpinner = new RegExp(`${SPINNER_PATTERN} bob đang nhập`).exec(frame)?.[0]?.charAt(0);

    frame = await waitForFrameContaining(setup, (value) => {
      const match = new RegExp(`${SPINNER_PATTERN} bob đang nhập`).exec(value);
      return Boolean(match) && match?.[0]?.charAt(0) !== firstSpinner;
    }, 2_000);
    expect(frame).toContain("bob đang nhập");

    // Bob sends a message and stops typing: indicator goes away, reply appears.
    await bob.stopTyping();
    await open.db.sendMessage("bob", "hi **alice**");
    frame = await waitForFrameContaining(
      setup,
      (value) => value.includes("hi alice") && !value.includes("đang nhập"),
    );
    expect(frame).toContain("bob");
    expect(frame).toContain("2 messages");
  });

  test("Shift+Enter adds a line and Enter sends the multiline message", async () => {
    const { open, setup } = await openApp({
      cliName: "alice",
      kittyKeyboard: true,
      width: 100,
      height: 24,
    });
    await waitForFrameContaining(setup, "You're alice in #general.");

    // The header shows the app version even when the sidebar is hidden (width 100).
    let headerFrame = await pump(setup, 40);
    expect(headerFrame).toContain("v1.0.0");
    expect(headerFrame).not.toContain("lazychat v1.0.0");

    await setup.mockInput.typeText("line one");
    setup.mockInput.pressEnter({ shift: true });
    await setup.mockInput.typeText("line two");
    let frame = await pump(setup, 100);
    expect(frame).toContain("line one");
    expect(frame).toContain("line two");

    setup.mockInput.pressEnter();
    await waitForFrameContaining(setup, (value) => value.includes("line one") && value.includes("line two") && value.includes("You"));
    const messages = await open.db.getMessages();
    expect(messages).toHaveLength(1);
    expect(messages[0]?.body).toBe("line one\nline two");

    // Up recalls the last message when the input is empty.
    await waitForFrameContaining(setup, "Message #general");
    setup.mockInput.pressArrow("up");
    frame = await pump(setup, 80);
    expect(frame).toContain("line one");
    expect(frame).toContain("line two");
    // Escape clears the recalled draft without sending it.
    setup.mockInput.pressEscape();
    frame = await pump(setup, 80);
    expect(frame).toContain("Message #general");
    expect(await open.db.getMessages()).toHaveLength(1);
  });

  test("links in messages are clickable and open the URL under the pointer", async () => {
    const opened: string[] = [];
    const { open, setup } = await openApp({
      cliName: "alice",
      width: 100,
      height: 24,
      onOpenUrl: (url) => {
        opened.push(url);
      },
    });
    await waitForFrameContaining(setup, "You're alice in #general.");

    await open.db.sendMessage("bob", "docs: https://example.com/docs?q=1");
    await open.db.sendMessage("alice", "code [OpenTUI](https://github.com/anomalyco/opentui)");
    const frame = await waitForFrameContaining(
      setup,
      (value) => value.includes("https://example.com/docs?q=1") && value.includes("OpenTUI"),
    );

    const lines = frame.split("\n");
    const locate = (needle: string): { x: number; y: number } => {
      for (let y = 0; y < lines.length; y += 1) {
        const x = lines[y]!.indexOf(needle);
        if (x >= 0) return { x, y };
      }
      throw new Error(`Could not find ${needle} in frame:\n${frame}`);
    };

    // Bare autolink in someone else's message.
    const bare = locate("https://example.com/docs?q=1");
    await setup.mockMouse.click(bare.x + 8, bare.y);
    await waitFor(() => opened.length === 1);
    expect(opened[0]).toBe("https://example.com/docs?q=1");

    // Named markdown link in your own message.
    const named = locate("OpenTUI");
    await setup.mockMouse.click(named.x + 2, named.y);
    await waitFor(() => opened.length === 2);
    expect(opened[1]).toBe("https://github.com/anomalyco/opentui");

    // Clicking a non-link part of a message does nothing.
    const plain = locate("docs:");
    await setup.mockMouse.click(plain.x, plain.y);
    await pump(setup, 80);
    expect(opened).toHaveLength(2);

    // The composer still works after clicking around in the transcript.
    await setup.mockInput.typeText("after clicking links");
    await pump(setup, 60);
    setup.mockInput.pressEnter();
    await waitForFrameContaining(setup, "after clicking links");
    const messages = await open.db.getMessages();
    expect(messages.at(-1)?.body).toBe("after clicking links");
  });

  test("loads newest messages first and lazy-loads older pages while scrolling up", async () => {
    const { setup } = await openApp({
      cliName: "alice",
      width: 100,
      height: 24,
      setupDb: async (open) => {
        for (let i = 1; i <= 75; i += 1) {
          await open.db.sendMessage(i % 2 === 0 ? "alice" : "bob", `message-${String(i).padStart(3, "0")}`);
        }
      },
    });

    let frame = await waitForFrameContaining(setup, "message-075");
    // Newest page only (46..75); the oldest page must not be rendered yet.
    expect(frame).not.toContain("message-045");
    expect(frame).not.toContain("message-001");

    // Scroll up to the top; the next older page (16..45) is fetched lazily.
    for (let i = 0; i < 12; i += 1) {
      setup.mockInput.pressKey("\x1b[5~"); // PageUp
      await pump(setup, 35);
    }
    frame = await waitForFrameContaining(setup, (value) => {
      const ids = [...value.matchAll(/message-(\d{3})/g)].map((match) => Number(match[1]));
      return ids.some((id) => id >= 16 && id <= 45);
    });
    // Page 1 (1..15) should still be unloaded after only one older page.
    expect(frame).not.toContain("message-001");

    // Keep scrolling up until the very first message is loaded.
    const started = Date.now();
    while (Date.now() - started < 6_000) {
      setup.mockInput.pressKey("\x1b[5~");
      frame = await pump(setup, 45);
      if (frame.includes("message-001")) break;
    }
    await waitForFrameContaining(setup, "message-001");
    // Once everything is loaded, no older-page hint remains.
    expect(setup.captureCharFrame()).not.toContain("Load");
  });
});

describe("App — commands and dialogs", () => {
  test("command palette and /help open and close cleanly", async () => {
    const { setup } = await openApp({ cliName: "alice" });
    await waitForFrameContaining(setup, "You're alice in #general.");

    // Ctrl+P palette
    setup.mockInput.pressKey("p", { ctrl: true });
    let frame = await waitForFrameContaining(setup, "Change display name");
    expect(frame).toContain("Commands");
    expect(frame).toContain("Clear room");
    expect(frame).toContain("Export conversation");

    setup.mockInput.pressEscape();
    frame = await waitForFrameContaining(setup, (value) => !value.includes("Change display name"));
    expect(frame).toContain("You're alice in #general.");

    // Slash command opens the help dialog; Esc returns focus to the composer.
    await setup.mockInput.typeText("/help");
    setup.mockInput.pressEnter();
    frame = await waitForFrameContaining(setup, (value) => value.includes("COMMANDS") && value.includes("KEYBOARD"));
    expect(frame).toContain("/export [path]");
    expect(frame).toContain("Shift+Enter");
    expect(frame).toContain("lazychat v1.0.0");
    setup.mockInput.pressEscape();
    await waitForFrameContaining(setup, (value) => !value.includes("COMMANDS"));

    // Composer works again after the overlay closes.
    await setup.mockInput.typeText("after help");
    await pump(setup, 60);
    setup.mockInput.pressEnter();
    await waitForFrameContaining(setup, "after help");
  });

  test("/nick renames history and rejects a name that is online in another session", async () => {
    const { open, setup } = await openApp({ cliName: "alice" });
    await waitForFrameContaining(setup, "You're alice in #general.");

    await open.db.sendMessage("alice", "my message");
    await waitForFrameContaining(setup, "my message");

    await setup.mockInput.typeText("/nick bob");
    setup.mockInput.pressEnter();
    let frame = await waitForFrameContaining(setup, "bob (you)");
    expect(frame).toContain("my message");
    expect(await open.db.getDefaultName()).toBe("bob");
    expect((await open.db.getMessages())[0]?.author).toBe("bob");

    // Another session already uses "carol": the rename is refused, draft stays.
    const carol = new LocalTracker(open.db, "carol");
    await carol.announce();
    defer(() => carol.leave());
    await waitForFrameContaining(setup, "carol");
    await setup.mockInput.typeText("/nick carol");
    await pump(setup, 50);
    setup.mockInput.pressEnter();
    frame = await waitForFrameContaining(setup, "carol is already online in another session");
    expect(frame).toContain("/nick carol");
    expect(await open.db.getDefaultName()).toBe("bob");

    setup.mockInput.pressEscape();
    await waitForFrameContaining(setup, (value) => !value.includes("/nick carol"));
  });

  test("clear room asks for confirmation, defaults to cancel, and can be confirmed", async () => {
    const { open, setup } = await openApp({ cliName: "alice" });
    await waitForFrameContaining(setup, "You're alice in #general.");
    await open.db.sendMessage("alice", "keep this");
    await waitForFrameContaining(setup, "keep this");

    // Palette -> Clear room -> dialog with Cancel selected by default.
    setup.mockInput.pressKey("p", { ctrl: true });
    await waitForFrameContaining(setup, "Change display name");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    let frame = await waitForFrameContaining(setup, "Clear room?");
    expect(frame).toContain("permanently deletes all 1 message");

    setup.mockInput.pressEnter(); // Cancel
    frame = await waitForFrameContaining(setup, (value) => !value.includes("Clear room?"));
    expect(frame).toContain("keep this");
    expect((await open.db.getMessages()).map((message) => message.body)).toEqual(["keep this"]);

    // Again, this time toggling to "Clear room" and confirming.
    setup.mockInput.pressKey("p", { ctrl: true });
    await waitForFrameContaining(setup, "Change display name");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressArrow("down");
    setup.mockInput.pressEnter();
    await waitForFrameContaining(setup, "Clear room?");
    setup.mockInput.pressArrow("right");
    await pump(setup, 50);
    setup.mockInput.pressEnter();

    frame = await waitForFrameContaining(setup, "Room cleared by alice");
    expect(frame).not.toContain("Clear room?");
    expect(frame).toContain("Room cleared");
    const remaining = await open.db.getMessages();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({ author: "alice", kind: "system", body: "Room cleared by alice" });
  });

  test("Ctrl+C quits through onExit and removes local presence", async () => {
    const { open, setup, exits } = await openApp({ cliName: "alice" });
    await waitForFrameContaining(setup, "You're alice in #general.");
    expect((await open.db.getPresence(0)).map((peer) => peer.name)).toContain("alice");

    setup.mockInput.pressKey("c", { ctrl: true });
    await waitFor(() => exits.length === 1);
    expect(exits[0]).toBe(0);
    await waitFor(async () => !(await open.db.getPresence(0)).some((peer) => peer.name === "alice"));
  });
});

describe("App — multi-session and onboarding edge cases", () => {
  test("a second default launch automatically gets a -2 suffix and goes straight into chat", async () => {
    const open = await openTempDb();
    defer(open.cleanup);
    await open.db.setDefaultName("alice");
    const first = new LocalTracker(open.db, "alice");
    await first.announce();
    defer(() => first.leave());

    const bootstrap = await createBootstrap(open.db, { osUserName: "ignored" });
    expect(bootstrap.name).toBe("alice-2");
    expect(await open.db.getDefaultName()).toBe("alice");

    const setup = await testRender(
      <App db={open.db} bootstrap={bootstrap} onExit={() => {}} />,
      { width: 120, height: 34, kittyKeyboard: true },
    );
    defer(async () => {
      await setup.dispose();
      await sleep(40);
    });

    // No prompt: the second session is already in the room and can type right away.
    await waitForFrameContaining(setup, "You're alice-2 in #general.");
    const frame = setup.captureCharFrame();
    expect(frame).toContain("alice-2 (you)");
    expect(frame).toContain("2 online");
    expect(await open.db.getDefaultName()).toBe("alice");
    const names = (await open.db.getPresence(0)).map((peer) => peer.name).sort();
    expect(names).toEqual(["alice", "alice-2"]);
  });

  test("BitTorrent tracker discovers a remote session and shows its typing indicator", async () => {
    const peers = new Map<string, number>();
    const trackerServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        const key = url.searchParams.get("peer_id") ?? "";
        const event = url.searchParams.get("event") ?? "";
        const peerPort = Number(url.searchParams.get("port") ?? 0);
        if (event === "stopped") peers.delete(key);
        else if (peerPort > 0) peers.set(key, peerPort);
        const others = [...peers.entries()].filter(([otherKey]) => otherKey !== key);
        const compact = Buffer.alloc(others.length * 6);
        others.forEach(([, port], index) => {
          compact.set([127, 0, 0, 1], index * 6);
          compact.writeUInt16BE(port, index * 6 + 4);
        });
        return new Response(new Uint8Array(encodeBencode({ interval: 60, peers: compact })));
      },
    });
    defer(() => trackerServer.stop(true));

    const trackerUrl = `http://127.0.0.1:${trackerServer.port}/announce`;
    const { setup } = await openApp({
      cliName: "alice",
      btConfig: { trackers: [trackerUrl], swarm: "app-test-swarm" },
    });
    await waitForFrameContaining(setup, "You're alice in #general.");

    // A remote session (another machine in real life) announces to the same swarm.
    const remoteState: { snapshot: BtSnapshot | null } = { snapshot: null };
    const remote = new BitTorrentPresence({
      trackers: [trackerUrl],
      swarm: "app-test-swarm",
      instanceId: "remote-bob",
      name: "bob",
      onUpdate: (snapshot) => {
        remoteState.snapshot = snapshot;
      },
      announceTimeoutMs: 1_200,
      presenceIntervalMs: 180,
      peerTimeoutMs: 1_500,
      typingTtlMs: 1_000,
    });
    defer(() => remote.stop());
    await remote.start();

    let frame = await waitForFrameContaining(
      setup,
      (value) => value.includes("2 online") && value.includes("bob") && value.includes("bittorrent 1/1"),
      6_000,
    );
    expect(frame).toContain("1 remote");
    expect(remoteState.snapshot?.peers.some((peer) => peer.name === "alice")).toBe(true);

    remote.setTyping(Date.now() + 1_000);
    frame = await waitForFrameContaining(
      setup,
      (value) => new RegExp(`${SPINNER_PATTERN} bob đang nhập`).test(value),
    );
    expect(frame).toContain("bob đang nhập");

    await remote.stop();
    frame = await waitForFrameContaining(
      setup,
      (value) => !value.includes("bob") && value.includes("1 online") && !value.includes("đang nhập"),
      3_000,
    );
    expect(frame).toContain("bittorrent 1/1");
  });
});
