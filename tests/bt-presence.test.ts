import { createSocket } from "node:dgram";
import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, test } from "bun:test";
import {
  BitTorrentPresence,
  DEFAULT_TRACKERS,
  EMPTY_BT_SNAPSHOT,
  announceHttp,
  buildHttpAnnounceUrl,
  buildUdpAnnounceRequest,
  buildUdpConnectRequest,
  decodeBencode,
  encodeBencode,
  escapeTrackerBytes,
  makePeerId,
  parseTrackerList,
  parseTrackerResponse,
  parseUdpAnnounceResponse,
  parseUdpConnectResponse,
  resolveTrackerConfig,
  roomInfoHash,
  type AnnounceParams,
  type BtSnapshot,
} from "../src/bt-presence.ts";
import { makeTempDir, removeDir, sleep, waitFor } from "./helpers.ts";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    try {
      await fn();
    } catch {
      // best-effort cleanup
    }
  }
});

describe("tracker list + config", () => {
  test("parses trackerslist-style lines and ignores comments, blanks and duplicates", () => {
    const list = parseTrackerList(`
      # Source: https://github.com/ngosang/trackerslist
      udp://tracker.opentrackr.org:1337/announce # inline note

      https://tracker.example.org/announce
      http://tracker.example.net:80/announce
      udp://tracker.opentrackr.org:1337/announce
      not-a-tracker
      // another comment
    `);
    expect(list).toEqual([
      "udp://tracker.opentrackr.org:1337/announce",
      "https://tracker.example.org/announce",
      "http://tracker.example.net:80/announce",
    ]);
  });

  test("accepts comma or whitespace separated lists and caps the count", () => {
    const list = parseTrackerList(
      Array.from({ length: 40 }, (_, i) => `udp://tracker${i}.example:80/announce`).join(", "),
    );
    expect(list).toHaveLength(30);
    expect(parseTrackerList("udp://a.example:80/x,http://b.example/x")).toHaveLength(2);
  });

  test("zero setup gets built-in trackers, even when the file is missing or empty", () => {
    const dir = makeTempDir("lazychat-trackers-");
    cleanups.push(() => removeDir(dir));
    const env = {} as NodeJS.ProcessEnv;
    const missing = resolveTrackerConfig({ env, trackersFile: `${dir}/does-not-exist.txt` });
    expect(missing.trackers).toEqual([...DEFAULT_TRACKERS]);
    expect(missing.swarm).toBe("v1");
    expect(DEFAULT_TRACKERS).toHaveLength(12);
    expect(DEFAULT_TRACKERS[0]).toBe("udp://tracker.opentrackr.org:1337/announce");
    expect(DEFAULT_TRACKERS.some((url) => url.includes("github.com"))).toBe(false);
    expect(DEFAULT_TRACKERS.every((url) => /^(udp|https?):\/\/[^/]+\/announce$/i.test(url))).toBe(true);
    expect(DEFAULT_TRACKERS.some((url) => url.startsWith("udp://"))).toBe(true);
    expect(DEFAULT_TRACKERS.some((url) => url.startsWith("https://"))).toBe(true);

    const emptyFile = `${dir}/empty.txt`;
    writeFileSync(emptyFile, "# no extra trackers here\n\n");
    expect(resolveTrackerConfig({ env, trackersFile: emptyFile }).trackers).toEqual([
      ...DEFAULT_TRACKERS,
    ]);
  });

  test("config priority is --no-tracker > --tracker > env > file", () => {
    const dir = makeTempDir("lazychat-trackers-");
    cleanups.push(() => removeDir(dir));
    const file = `${dir}/trackers.txt`;
    writeFileSync(file, "udp://file.example:80/announce\n");
    const env = {
      LAZYCHAT_TRACKERS: "udp://env.example:80/announce",
      LAZYCHAT_SWARM: "env-swarm",
    } as NodeJS.ProcessEnv;

    expect(resolveTrackerConfig({ env, trackersFile: file })).toEqual({
      trackers: ["udp://env.example:80/announce"],
      swarm: "env-swarm",
    });
    expect(
      resolveTrackerConfig({
        env,
        trackersFile: file,
        cliTrackers: ["udp://cli.example:80/announce"],
        swarm: "cli-swarm",
      }),
    ).toEqual({ trackers: ["udp://cli.example:80/announce"], swarm: "cli-swarm" });

    const fileOnly = resolveTrackerConfig({ env: {} as NodeJS.ProcessEnv, trackersFile: file });
    expect(fileOnly.trackers).toEqual(["udp://file.example:80/announce"]);
    expect(fileOnly.swarm).toBe("v1");

    expect(
      resolveTrackerConfig({ env, trackersFile: file, noTracker: true }).trackers,
    ).toEqual([]);
  });
});

describe("BitTorrent tracker protocol helpers", () => {
  test("room info hash and peer id have fixed sizes and deterministic swarms", () => {
    const hash = roomInfoHash();
    expect(hash).toHaveLength(20);
    expect(roomInfoHash("v1").equals(hash)).toBe(true);
    expect(roomInfoHash("another").equals(hash)).toBe(false);
    const peerId = makePeerId();
    expect(peerId).toHaveLength(20);
    expect(peerId.subarray(0, 8).toString("ascii")).toBe("-CT0100-");
    expect(makePeerId().equals(peerId)).toBe(false);
  });

  test("bencode decodes and encodes dictionaries, lists, buffers and integers", () => {
    const compactPeers = Buffer.from([127, 0, 0, 1, 0x1a, 0xe1, 10, 0, 0, 2, 0x1a, 0xe2]);
    const encoded = encodeBencode({
      interval: 900,
      "failure reason": Buffer.from(""),
      peers: compactPeers,
      list: [1, Buffer.from("hi")],
    });
    const decoded = decodeBencode(encoded) as Record<string, unknown>;
    expect(decoded.interval).toBe(900);
    expect((decoded.peers as Buffer).equals(compactPeers)).toBe(true);
    expect(Array.isArray(decoded.list)).toBe(true);
  });

  test("parses compact and dictionary peer responses, and surfaces tracker failures", () => {
    const compact = Buffer.from([127, 0, 0, 1, 0x1a, 0xe1, 10, 0, 0, 2, 0x1a, 0xe2]);
    const parsed = parseTrackerResponse(encodeBencode({ interval: 1200, peers: compact }));
    expect(parsed.interval).toBe(1200);
    expect(parsed.peers).toEqual([
      { host: "127.0.0.1", port: 6881 },
      { host: "10.0.0.2", port: 6882 },
    ]);

    const dictPeers = parseTrackerResponse(
      encodeBencode({
        interval: 1800,
        peers: [{ ip: Buffer.from("192.168.1.5"), port: 51413 }],
      }),
    );
    expect(dictPeers.peers).toEqual([{ host: "192.168.1.5", port: 51413 }]);

    const failed = encodeBencode({ "failure reason": Buffer.from("torrent not registered") });
    expect(() => parseTrackerResponse(failed)).toThrow("torrent not registered");
  });

  test("builds percent-encoded HTTP announce URLs and performs announce", async () => {
    const params: AnnounceParams = {
      infoHash: Buffer.from([0, 1, 2, 255, 32]),
      peerId: Buffer.from("-CT0100-abcdefghijkl", "ascii"),
      port: 6881,
      key: 0xabc,
      event: "started",
    };
    expect(escapeTrackerBytes(Buffer.from([0, 255, 65, 32]))).toBe("%00%FFA%20");
    const url = buildHttpAnnounceUrl("https://tracker.example/announce?x=1", params);
    expect(url).toContain("info_hash=%00%01%02%FF%20");
    expect(url).toContain("peer_id=-CT0100-abcdefghijkl");
    expect(url).toContain("port=6881");
    expect(url).toContain("event=started");
    expect(url).toContain("compact=1");
    expect(url.startsWith("https://tracker.example/announce?x=1&")).toBe(true);

    const updateUrl = buildHttpAnnounceUrl("https://tracker.example/announce", {
      ...params,
      event: "update",
    });
    expect(updateUrl).not.toContain("event=");

    const fetchStub = (async () =>
      new Response(
        new Uint8Array(encodeBencode({ interval: 1800, peers: Buffer.alloc(0) })),
      )) as unknown as typeof fetch;
    const result = await announceHttp("https://tracker.example/announce", params, 1000, fetchStub);
    expect(result).toEqual({ interval: 1800, peers: [] });
  });

  test("builds and parses BEP 15 UDP connect and announce packets", () => {
    const connect = buildUdpConnectRequest(0x11223344);
    expect(connect).toHaveLength(16);
    expect(connect.readBigUInt64BE(0)).toBe(0x41727101980n);
    expect(connect.readUInt32BE(8)).toBe(0);
    expect(connect.readUInt32BE(12)).toBe(0x11223344);

    const connectResponse = Buffer.alloc(16);
    connectResponse.writeUInt32BE(0, 0);
    connectResponse.writeUInt32BE(0x11223344, 4);
    connectResponse.writeBigUInt64BE(0x0102030405060708n, 8);
    expect(parseUdpConnectResponse(connectResponse, 0x11223344)).toBe(0x0102030405060708n);

    const params: AnnounceParams = {
      infoHash: roomInfoHash(),
      peerId: makePeerId(),
      port: 6881,
      key: 0x1234,
      event: "started",
    };
    const announce = buildUdpAnnounceRequest(0x0102030405060708n, 0x55667788, params);
    expect(announce).toHaveLength(98);
    expect(announce.readBigUInt64BE(0)).toBe(0x0102030405060708n);
    expect(announce.readUInt32BE(8)).toBe(1);
    expect(announce.readUInt32BE(12)).toBe(0x55667788);
    expect(announce.subarray(16, 36).equals(params.infoHash)).toBe(true);
    expect(announce.subarray(36, 56).equals(params.peerId)).toBe(true);
    expect(announce.readUInt32BE(80)).toBe(2);
    expect(announce.readInt32BE(92)).toBe(50);
    expect(announce.readUInt16BE(96)).toBe(6881);

    const response = Buffer.alloc(20 + 6);
    response.writeUInt32BE(1, 0);
    response.writeUInt32BE(0x55667788, 4);
    response.writeUInt32BE(900, 8);
    response.writeUInt32BE(3, 12);
    response.writeUInt32BE(4, 16);
    response.set([127, 0, 0, 1, 0x1a, 0xe1], 20);
    expect(parseUdpAnnounceResponse(response, 0x55667788)).toEqual({
      interval: 900,
      peers: [{ host: "127.0.0.1", port: 6881 }],
    });

    const errorResponse = Buffer.concat([
      Buffer.from([0, 0, 0, 3, 0, 0, 0, 1]),
      Buffer.from("bad announce"),
    ]);
    expect(() => parseUdpAnnounceResponse(errorResponse, 1)).toThrow("bad announce");
  });
});

interface PresenceProbe {
  presence: BitTorrentPresence;
  snapshot: () => BtSnapshot;
}

function makeProbe(trackerUrl: string, instanceId: string, name: string): PresenceProbe {
  let latest = EMPTY_BT_SNAPSHOT;
  const presence = new BitTorrentPresence({
    trackers: [trackerUrl],
    instanceId,
    name,
    onUpdate: (snapshot) => {
      latest = snapshot;
    },
    announceTimeoutMs: 1_200,
    presenceIntervalMs: 180,
    peerTimeoutMs: 1_200,
    typingTtlMs: 700,
  });
  cleanups.push(() => presence.stop());
  return { presence, snapshot: () => latest };
}

describe("BitTorrent presence integration", () => {
  test("discovers peers through a local HTTP tracker and syncs name, typing and bye", async () => {
    const peers = new Map<string, number>();
    const server = Bun.serve({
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
    cleanups.push(() => server.stop(true));

    const url = `http://127.0.0.1:${server.port}/announce`;
    const alice = makeProbe(url, "instance-alice", "alice");
    const bob = makeProbe(url, "instance-bob", "bob");

    await alice.presence.start();
    await waitFor(() => alice.snapshot().trackers[0]?.ok === true);
    expect(alice.snapshot().peers).toHaveLength(0);

    await bob.presence.start();
    await waitFor(
      () =>
        alice.snapshot().peers.some((peer) => peer.instanceId === "instance-bob") &&
        bob.snapshot().peers.some((peer) => peer.instanceId === "instance-alice"),
    );
    expect(alice.snapshot().peers[0]?.name).toBe("bob");
    expect(bob.snapshot().peers[0]?.name).toBe("alice");

    // Typing lease reaches the other session...
    bob.presence.setTyping(Date.now() + 700);
    await waitFor(() => alice.snapshot().typers.some((typer) => typer.name === "bob"));
    // ...and expires on its own.
    await waitFor(() => alice.snapshot().typers.length === 0, 2_500);

    // Stopping typing clears it immediately.
    bob.presence.setTyping(Date.now() + 700);
    await waitFor(() => alice.snapshot().typers.length === 1);
    bob.presence.setTyping(0);
    await waitFor(() => alice.snapshot().typers.length === 0, 1_000);

    // Renames propagate over presence packets.
    bob.presence.setName("bobby");
    await waitFor(() =>
      alice.snapshot().peers.some((peer) => peer.instanceId === "instance-bob" && peer.name === "bobby"),
    );

    // A clean stop says goodbye; the peer disappears without waiting for TTL.
    await bob.presence.stop();
    await waitFor(() => alice.snapshot().peers.length === 0, 1_000);
    await alice.presence.stop();
  });

  test("discovers peers through a local UDP tracker (BEP 15)", async () => {
    const peers = new Map<string, number>();
    const tracker = createSocket("udp4");
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          try {
            tracker.close(() => resolve());
          } catch {
            resolve();
          }
        }),
    );
    await new Promise<void>((resolve) => tracker.bind(0, "127.0.0.1", () => resolve()));

    tracker.on("message", (message, remote) => {
      const transaction = message.readUInt32BE(12);
      const reply = (payload: Buffer) => tracker.send(payload, remote.port, remote.address);

      if (message.length === 16) {
        const response = Buffer.alloc(16);
        response.writeUInt32BE(0, 0);
        response.writeUInt32BE(transaction, 4);
        response.writeBigUInt64BE(0x1122334455667788n, 8);
        reply(response);
        return;
      }

      if (message.length >= 98 && message.readUInt32BE(8) === 1) {
        const key = message.subarray(36, 56).toString("hex");
        const port = message.readUInt16BE(96);
        const event = message.readUInt32BE(80);
        if (event === 3) peers.delete(key);
        else if (port > 0) peers.set(key, port);

        const others = [...peers.entries()].filter(([otherKey]) => otherKey !== key);
        const response = Buffer.alloc(20 + others.length * 6);
        response.writeUInt32BE(1, 0);
        response.writeUInt32BE(transaction, 4);
        response.writeUInt32BE(60, 8);
        response.writeUInt32BE(0, 12);
        response.writeUInt32BE(0, 16);
        others.forEach(([, peerPort], index) => {
          response.set([127, 0, 0, 1], 20 + index * 6);
          response.writeUInt16BE(peerPort, 20 + index * 6 + 4);
        });
        reply(response);
      }
    });

    const trackerPort = tracker.address().port;
    const url = `udp://127.0.0.1:${trackerPort}/announce`;
    const alice = makeProbe(url, "udp-alice", "alice");
    const bob = makeProbe(url, "udp-bob", "bob");

    await alice.presence.start();
    await waitFor(() => alice.snapshot().trackers[0]?.ok === true);
    await bob.presence.start();
    await waitFor(
      () =>
        alice.snapshot().peers.some((peer) => peer.instanceId === "udp-bob") &&
        bob.snapshot().peers.some((peer) => peer.instanceId === "udp-alice"),
    );

    bob.presence.setTyping(Date.now() + 700);
    await waitFor(() => alice.snapshot().typers.some((typer) => typer.name === "bob"));
    await bob.presence.stop();
    await sleep(50);
    await alice.presence.stop();
  });
});
