import { createHash, randomInt, randomBytes } from "node:crypto";
import { createSocket, type RemoteInfo, type Socket } from "node:dgram";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * BitTorrent tracker presence.
 *
 * SQLite stays the local source of truth for messages. This module only asks
 * public/private BitTorrent trackers (HTTP or UDP, the kind listed in
 * ngosang/trackerslist) who else is in the single "general" swarm, then uses a
 * tiny UDP presence/ping protocol between peers so sessions on other machines
 * appear in the online list and can show "đang nhập" (typing).
 *
 * A tracker only performs peer discovery. No chat message ever leaves the
 * local SQLite file.
 */

export type TrackerEvent = "started" | "stopped" | "update";

export interface AnnounceParams {
  infoHash: Buffer;
  peerId: Buffer;
  port: number;
  key: number;
  event: TrackerEvent;
  numWant?: number;
}

export interface PeerAddress {
  host: string;
  port: number;
}

export interface AnnounceResult {
  interval: number;
  peers: PeerAddress[];
}

export interface BtConfig {
  trackers: string[];
  /** Optional namespace mixed into the info hash, for a private swarm. */
  swarm?: string;
}

// ---------------------------------------------------------------------------
// Tracker list
// ---------------------------------------------------------------------------

const MAX_TRACKERS = 30;

/** Parse tracker URLs copied from ngosang/trackerslist (one per line, blanks/comments allowed). */
export function parseTrackerList(text: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    // Strip whole-line and trailing comments first, so a URL mentioned in a
    // comment (for example the trackerslist repo link) is never treated as a tracker.
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    for (const token of line.split(/[\s,]+/)) {
      const value = token.trim();
      if (!value) continue;
      if (!/^(udp|https?):\/\/[^\s]+$/i.test(value)) continue;
      if (seen.has(value)) continue;
      seen.add(value);
      result.push(value);
      if (result.length >= MAX_TRACKERS) return result;
    }
  }
  return result;
}

export interface TrackerConfigOptions {
  env?: NodeJS.ProcessEnv;
  cliTrackers?: string[];
  trackersFile?: string;
  noTracker?: boolean;
  swarm?: string;
  cwd?: string;
}

/**
 * Priority: --no-tracker > --tracker flags > LAZYCHAT_TRACKERS > trackers file
 * > built-in DEFAULT_TRACKERS. An empty or comment-only file also falls back
 * to the built-ins, so only `--no-tracker` turns presence sync off.
 * Default file: ~/.lazychat/trackers.txt
 */
export function resolveTrackerConfig(options: TrackerConfigOptions = {}): BtConfig {
  const env = options.env ?? process.env;
  const swarm = options.swarm?.trim() || env.LAZYCHAT_SWARM?.trim() || "v1";
  if (options.noTracker) return { trackers: [], swarm };
  const fallback = [...DEFAULT_TRACKERS];

  if (options.cliTrackers && options.cliTrackers.length > 0) {
    const parsed = parseTrackerList(options.cliTrackers.join("\n"));
    return { trackers: parsed.length > 0 ? parsed : fallback, swarm };
  }
  if (env.LAZYCHAT_TRACKERS?.trim()) {
    const parsed = parseTrackerList(env.LAZYCHAT_TRACKERS);
    return { trackers: parsed.length > 0 ? parsed : fallback, swarm };
  }

  const configuredFile = options.trackersFile?.trim();
  const filePath = configuredFile
    ? resolve(options.cwd ?? process.cwd(), expandHome(configuredFile))
    : join(homedir(), ".lazychat", "trackers.txt");
  if (existsSync(filePath)) {
    try {
      const parsed = parseTrackerList(readFileSync(filePath, "utf8"));
      if (parsed.length > 0) return { trackers: parsed, swarm };
    } catch {
      // Unreadable tracker file: keep going with the built-ins.
    }
  }
  return { trackers: fallback, swarm };
}

function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return path;
}

/**
 * Built-in public trackers (from ngosang/trackerslist's trackers_best) live in
 * the repository's trackers.txt so they are easy to see and edit. They are
 * loaded once at startup; override with ~/.lazychat/trackers.txt, env var or
 * --tracker flags, or disable with --no-tracker.
 */
const BUILTIN_TRACKERS_FILE = new URL("../trackers.txt", import.meta.url);

function loadDefaultTrackers(): string[] {
  try {
    return parseTrackerList(readFileSync(BUILTIN_TRACKERS_FILE, "utf8"));
  } catch {
    return [];
  }
}

export const DEFAULT_TRACKERS: readonly string[] = loadDefaultTrackers();

// ---------------------------------------------------------------------------
// Room identity + bencode
// ---------------------------------------------------------------------------

/** Deterministic 20-byte info hash for the one room. */
export function roomInfoHash(swarm: string = "v1"): Buffer {
  return createHash("sha1").update(`lazychat/room/general/${swarm}`).digest();
}

/** Azureus-style 20-byte peer id. */
export function makePeerId(): Buffer {
  const suffix = randomBytes(12);
  return Buffer.concat([Buffer.from("-CT0100-", "ascii"), suffix]);
}

export type BValue = number | Buffer | BValue[] | { [key: string]: BValue };

function decodeAt(buffer: Buffer, offset: number): [BValue, number] {
  if (offset >= buffer.length) throw new Error("Unexpected end of bencode");
  const byte = buffer[offset]!;
  if (byte === 0x69 /* i */) {
    const end = buffer.indexOf(0x65 /* e */, offset + 1);
    if (end < 0) throw new Error("Unterminated bencode integer");
    const value = Number.parseInt(buffer.subarray(offset + 1, end).toString("ascii"), 10);
    if (Number.isNaN(value)) throw new Error("Invalid bencode integer");
    return [value, end + 1];
  }
  if (byte === 0x6c /* l */) {
    const list: BValue[] = [];
    let position = offset + 1;
    while (position < buffer.length && buffer[position] !== 0x65) {
      const [value, next] = decodeAt(buffer, position);
      list.push(value);
      position = next;
    }
    if (position >= buffer.length) throw new Error("Unterminated bencode list");
    return [list, position + 1];
  }
  if (byte === 0x64 /* d */) {
    const dict: { [key: string]: BValue } = {};
    let position = offset + 1;
    while (position < buffer.length && buffer[position] !== 0x65) {
      const [key, afterKey] = decodeAt(buffer, position);
      if (!Buffer.isBuffer(key)) throw new Error("Invalid bencode dictionary key");
      const [value, afterValue] = decodeAt(buffer, afterKey);
      dict[key.toString("utf8")] = value;
      position = afterValue;
    }
    if (position >= buffer.length) throw new Error("Unterminated bencode dictionary");
    return [dict, position + 1];
  }
  if (byte >= 0x30 && byte <= 0x39) {
    const colon = buffer.indexOf(0x3a /* : */, offset);
    if (colon < 0) throw new Error("Invalid bencode string length");
    const length = Number.parseInt(buffer.subarray(offset, colon).toString("ascii"), 10);
    if (Number.isNaN(length) || length < 0) throw new Error("Invalid bencode string length");
    const start = colon + 1;
    const end = start + length;
    if (end > buffer.length) throw new Error("Truncated bencode string");
    return [buffer.subarray(start, end), end];
  }
  throw new Error(`Invalid bencode byte at ${offset}`);
}

export function decodeBencode(buffer: Buffer): BValue {
  const [value] = decodeAt(buffer, 0);
  return value;
}

/** Minimal bencode encoder (used by tests and local tracker helpers). */
export function encodeBencode(value: BValue): Buffer {
  if (typeof value === "number") {
    return Buffer.from(`i${Math.trunc(value)}e`, "ascii");
  }
  if (Buffer.isBuffer(value)) {
    return Buffer.concat([Buffer.from(`${value.length}:`, "ascii"), value]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([Buffer.from("l", "ascii"), ...value.map(encodeBencode), Buffer.from("e", "ascii")]);
  }
  const keys = Object.keys(value).sort();
  const parts: Buffer[] = [Buffer.from("d", "ascii")];
  for (const key of keys) {
    const entry = value[key];
    if (entry === undefined) continue;
    parts.push(encodeBencode(Buffer.from(key, "utf8")), encodeBencode(entry));
  }
  parts.push(Buffer.from("e", "ascii"));
  return Buffer.concat(parts);
}

function isDict(value: BValue): value is { [key: string]: BValue } {
  return typeof value === "object" && value !== null && !Buffer.isBuffer(value) && !Array.isArray(value);
}

function valueToString(value: BValue | undefined): string {
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  if (typeof value === "number") return String(value);
  return "";
}

function parsePeers(value: BValue | undefined): PeerAddress[] {
  const peers: PeerAddress[] = [];
  if (!value) return peers;
  if (Buffer.isBuffer(value)) {
    for (let i = 0; i + 6 <= value.length; i += 6) {
      const host = `${value[i]}.${value[i + 1]}.${value[i + 2]}.${value[i + 3]}`;
      const port = value.readUInt16BE(i + 4);
      if (port > 0) peers.push({ host, port });
    }
    return peers;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!isDict(entry)) continue;
      const host = valueToString(entry.ip);
      const port = typeof entry.port === "number" ? entry.port : 0;
      if (host && port > 0 && port <= 65535) peers.push({ host, port });
    }
  }
  return peers;
}

export function parseTrackerResponse(buffer: Buffer): AnnounceResult {
  const decoded = decodeBencode(buffer);
  if (!isDict(decoded)) throw new Error("Tracker response was not a dictionary");
  if (decoded["failure reason"] !== undefined) {
    throw new Error(`Tracker failure: ${valueToString(decoded["failure reason"])}`);
  }
  const interval = typeof decoded.interval === "number" ? decoded.interval : 1800;
  return { interval, peers: parsePeers(decoded.peers) };
}

// ---------------------------------------------------------------------------
// HTTP(S) tracker announce
// ---------------------------------------------------------------------------

export function escapeTrackerBytes(bytes: Buffer): string {
  let output = "";
  for (const byte of bytes) {
    const char = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-_.~]/.test(char)) {
      output += char;
    } else {
      output += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return output;
}

export function buildHttpAnnounceUrl(base: string, params: AnnounceParams): string {
  const query = [
    `info_hash=${escapeTrackerBytes(params.infoHash)}`,
    `peer_id=${escapeTrackerBytes(params.peerId)}`,
    `port=${params.port}`,
    "uploaded=0",
    "downloaded=0",
    "left=0",
    "compact=1",
    `numwant=${params.numWant ?? 50}`,
    `key=${params.key.toString(16)}`,
  ];
  if (params.event !== "update") query.push(`event=${params.event}`);
  return `${base}${base.includes("?") ? "&" : "?"}${query.join("&")}`;
}

export async function announceHttp(
  base: string,
  params: AnnounceParams,
  timeoutMs: number = 5_000,
  fetchImpl: typeof fetch = fetch,
): Promise<AnnounceResult> {
  const response = await fetchImpl(buildHttpAnnounceUrl(base, params), {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "user-agent": "lazychat/1.0" },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = Buffer.from(await response.arrayBuffer());
  return parseTrackerResponse(body);
}

// ---------------------------------------------------------------------------
// UDP tracker announce (BEP 15)
// ---------------------------------------------------------------------------

const UDP_PROTOCOL_ID = 0x41727101980n;

export function buildUdpConnectRequest(transactionId: number): Buffer {
  const buffer = Buffer.alloc(16);
  buffer.writeBigUInt64BE(UDP_PROTOCOL_ID, 0);
  buffer.writeUInt32BE(0, 8);
  buffer.writeUInt32BE(transactionId >>> 0, 12);
  return buffer;
}

export function parseUdpConnectResponse(buffer: Buffer, expectedTx: number): bigint {
  if (buffer.length < 16) throw new Error("Short UDP connect response");
  const action = buffer.readUInt32BE(0);
  const tx = buffer.readUInt32BE(4);
  if (action === 3) throw new Error(`Tracker failure: ${buffer.subarray(8).toString("utf8")}`);
  if (action !== 0 || tx !== (expectedTx >>> 0)) throw new Error("Unexpected UDP connect response");
  return buffer.readBigUInt64BE(8);
}

export function buildUdpAnnounceRequest(
  connectionId: bigint,
  transactionId: number,
  params: AnnounceParams,
): Buffer {
  const buffer = Buffer.alloc(98);
  buffer.writeBigUInt64BE(connectionId, 0);
  buffer.writeUInt32BE(1, 8);
  buffer.writeUInt32BE(transactionId >>> 0, 12);
  params.infoHash.copy(buffer, 16, 0, 20);
  params.peerId.copy(buffer, 36, 0, 20);
  buffer.writeBigUInt64BE(0n, 56); // downloaded
  buffer.writeBigUInt64BE(0n, 64); // left
  buffer.writeBigUInt64BE(0n, 72); // uploaded
  const eventCode = params.event === "started" ? 2 : params.event === "stopped" ? 3 : 0;
  buffer.writeUInt32BE(eventCode, 80);
  buffer.writeUInt32BE(0, 84); // ip
  buffer.writeUInt32BE(params.key >>> 0, 88);
  buffer.writeInt32BE(params.numWant ?? 50, 92);
  buffer.writeUInt16BE(params.port & 0xffff, 96);
  return buffer;
}

export function parseUdpAnnounceResponse(buffer: Buffer, expectedTx: number): AnnounceResult {
  if (buffer.length < 20) throw new Error("Short UDP announce response");
  const action = buffer.readUInt32BE(0);
  const tx = buffer.readUInt32BE(4);
  if (action === 3) throw new Error(`Tracker failure: ${buffer.subarray(8).toString("utf8")}`);
  if (action !== 1 || tx !== (expectedTx >>> 0)) throw new Error("Unexpected UDP announce response");
  const interval = buffer.readUInt32BE(8);
  const peers: PeerAddress[] = [];
  for (let i = 20; i + 6 <= buffer.length; i += 6) {
    const host = `${buffer[i]}.${buffer[i + 1]}.${buffer[i + 2]}.${buffer[i + 3]}`;
    const port = buffer.readUInt16BE(i + 4);
    if (port > 0) peers.push({ host, port });
  }
  return { interval, peers };
}

export function parseUdpTrackerUrl(url: string): { host: string; port: number } {
  const parsed = new URL(url);
  if (parsed.protocol !== "udp:") throw new Error("Not a UDP tracker URL");
  return {
    host: parsed.hostname.replace(/^\[|\]$/g, ""),
    port: parsed.port ? Number(parsed.port) : 80,
  };
}

interface PendingUdpRequest {
  resolve: (data: Buffer) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Matches tracker responses on the shared UDP socket and routes them by transaction id. */
class UdpRpc {
  private readonly pending = new Map<number, PendingUdpRequest>();
  private readonly socket: Socket;

  constructor(socket: Socket) {
    this.socket = socket;
  }

  request(packet: Buffer, transactionId: number, host: string, port: number, timeoutMs: number): Promise<Buffer> {
    return new Promise<Buffer>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(transactionId);
        rejectPromise(new Error("UDP tracker timed out"));
      }, timeoutMs);
      this.pending.set(transactionId, { resolve: resolvePromise, reject: rejectPromise, timer });
      this.socket.send(packet, port, host, (error) => {
        if (!error) return;
        this.pending.delete(transactionId);
        clearTimeout(timer);
        rejectPromise(error);
      });
    });
  }

  handle(data: Buffer): boolean {
    if (data.length < 8) return false;
    const action = data.readUInt32BE(0);
    if (action !== 0 && action !== 1 && action !== 3) return false;
    const tx = data.readUInt32BE(4);
    const pending = this.pending.get(tx);
    if (!pending) return false;
    this.pending.delete(tx);
    clearTimeout(pending.timer);
    pending.resolve(data);
    return true;
  }

  close(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("UDP tracker closed"));
    }
    this.pending.clear();
  }
}

async function announceUdp(
  rpc: UdpRpc,
  url: string,
  params: AnnounceParams,
  timeoutMs: number,
): Promise<AnnounceResult> {
  const { host, port } = parseUdpTrackerUrl(url);
  const connectTx = randomInt(1, 0x7fffffff);
  const connectResponse = await rpc.request(
    buildUdpConnectRequest(connectTx),
    connectTx,
    host,
    port,
    timeoutMs,
  );
  const connectionId = parseUdpConnectResponse(connectResponse, connectTx);

  const announceTx = randomInt(1, 0x7fffffff);
  const announceResponse = await rpc.request(
    buildUdpAnnounceRequest(connectionId, announceTx, params),
    announceTx,
    host,
    port,
    timeoutMs,
  );
  return parseUdpAnnounceResponse(announceResponse, announceTx);
}

// ---------------------------------------------------------------------------
// Peer presence protocol (tiny UDP packets on the same socket)
// ---------------------------------------------------------------------------

const PRESENCE_MAGIC = Buffer.from("CTP1", "ascii");
const PRESENCE_PACKET_KIND = { hello: "h", presence: "p", bye: "b" } as const;
type PresenceKind = (typeof PRESENCE_PACKET_KIND)[keyof typeof PRESENCE_PACKET_KIND];

interface PresencePacket {
  /** Room tag: first 8 bytes of the info hash, hex. */
  r: string;
  /** Instance id, shared with the local SQLite tracker to de-duplicate sessions. */
  i: string;
  /** Display name. */
  n: string;
  /** Packet kind: hello (please answer), presence heartbeat, bye. */
  t: PresenceKind;
  /** Remaining typing lease in milliseconds (not an absolute timestamp, so clock skew is harmless). */
  y?: number;
}

export interface BtPeer {
  instanceId: string;
  name: string;
  host: string;
  port: number;
  firstSeen: number;
  lastSeen: number;
  typingUntil: number;
}

export interface BtTyper {
  instanceId: string;
  name: string;
}

export interface BtTrackerStatus {
  url: string;
  protocol: "http" | "udp";
  ok: boolean;
  lastError: string | null;
  interval: number | null;
  lastAnnounceAt: number | null;
  peers: number;
}

export interface BtSnapshot {
  peers: BtPeer[];
  typers: BtTyper[];
  trackers: BtTrackerStatus[];
}

export const EMPTY_BT_SNAPSHOT: BtSnapshot = {
  peers: [],
  typers: [],
  trackers: [],
};

export interface BitTorrentPresenceOptions {
  trackers: string[];
  instanceId: string;
  name: string;
  swarm?: string;
  onUpdate: (snapshot: BtSnapshot) => void;
  fetchImpl?: typeof fetch;
  announceTimeoutMs?: number;
  presenceIntervalMs?: number;
  peerTimeoutMs?: number;
  typingTtlMs?: number;
}

function clampAnnounceInterval(seconds: number): number {
  if (!Number.isFinite(seconds)) return 1_800;
  return Math.min(1_800, Math.max(60, Math.trunc(seconds)));
}

function encodePresence(packet: PresencePacket): Buffer {
  return Buffer.concat([PRESENCE_MAGIC, Buffer.from(JSON.stringify(packet), "utf8")]);
}

function decodePresence(data: Buffer): PresencePacket | null {
  if (data.length < 5 || data.length > 1_200) return null;
  if (!data.subarray(0, 4).equals(PRESENCE_MAGIC)) return null;
  try {
    const value = JSON.parse(data.subarray(4).toString("utf8")) as Partial<PresencePacket>;
    if (typeof value.r !== "string" || typeof value.i !== "string" || typeof value.n !== "string") return null;
    if (value.t !== "h" && value.t !== "p" && value.t !== "b") return null;
    if (!value.i || !value.n || value.n.length > 64) return null;
    return {
      r: value.r,
      i: value.i,
      n: value.n,
      t: value.t,
      y: typeof value.y === "number" && Number.isFinite(value.y) ? Math.max(0, value.y) : 0,
    };
  } catch {
    return null;
  }
}

/**
 * Announces the room to the configured BitTorrent trackers and exchanges
 * presence/typing packets with discovered peers over UDP.
 */
export class BitTorrentPresence {
  private readonly trackers: BtTrackerStatus[];
  private readonly infoHash: Buffer;
  private readonly roomTag: string;
  private readonly peerId: Buffer;
  private readonly key: number;
  private readonly instanceId: string;
  private readonly swarm: string;
  private readonly onUpdate: (snapshot: BtSnapshot) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly announceTimeoutMs: number;
  private readonly presenceIntervalMs: number;
  private readonly peerTimeoutMs: number;
  private readonly typingTtlMs: number;

  private name: string;
  private typingUntil = 0;
  private lastTypingBroadcast = -Infinity;

  private socket: Socket | null = null;
  private rpc: UdpRpc | null = null;
  private port = 0;
  private started = false;
  private stopped = false;
  private readonly peers = new Map<string, BtPeer>();
  private readonly announceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly lastHelloAt = new Map<string, number>();
  private presenceTimer: ReturnType<typeof setInterval> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private lastSignature = "";

  constructor(options: BitTorrentPresenceOptions) {
    this.swarm = options.swarm ?? "v1";
    this.infoHash = roomInfoHash(this.swarm);
    this.roomTag = this.infoHash.subarray(0, 8).toString("hex");
    this.peerId = makePeerId();
    this.key = randomInt(1, 0x7fffffff);
    this.instanceId = options.instanceId;
    this.name = options.name;
    this.onUpdate = options.onUpdate;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.announceTimeoutMs = options.announceTimeoutMs ?? 5_000;
    this.presenceIntervalMs = options.presenceIntervalMs ?? 2_000;
    this.peerTimeoutMs = options.peerTimeoutMs ?? 7_000;
    this.typingTtlMs = options.typingTtlMs ?? 2_400;
    this.trackers = parseTrackerList(options.trackers.join("\n")).map((url) => ({
      url,
      protocol: url.toLowerCase().startsWith("udp:") ? "udp" : "http",
      ok: false,
      lastError: null,
      interval: null,
      lastAnnounceAt: null,
      peers: 0,
    }));
  }

  get localPort(): number {
    return this.port;
  }

  async start(): Promise<void> {
    if (this.started || this.stopped) return;
    this.started = true;
    if (this.trackers.length === 0) {
      this.emit();
      return;
    }

    const socket = createSocket({ type: "udp4" });
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const onBindError = (error: Error) => rejectPromise(error);
      socket.once("error", onBindError);
      socket.bind(0, "0.0.0.0", () => {
        socket.off("error", onBindError);
        resolvePromise();
      });
    }).catch((error) => {
      this.stopped = true;
      this.started = false;
      throw error;
    });

    this.socket = socket;
    this.port = socket.address().port;
    this.rpc = new UdpRpc(socket);
    socket.on("error", () => {
      // Keep running; individual announces will surface their own errors.
    });
    socket.on("message", (message, remote) => this.handleDatagram(message, remote));

    this.emit();
    for (const tracker of this.trackers) {
      void this.announceTracker(tracker, "started");
    }
    this.presenceTimer = setInterval(() => this.broadcastPresence("p"), this.presenceIntervalMs);
    this.sweepTimer = setInterval(() => this.sweep(), 1_000);
  }

  setName(name: string): void {
    if (name === this.name) return;
    this.name = name;
    this.broadcastPresence("p", true);
  }

  /**
   * `typingUntil` is an absolute local epoch timestamp; pass 0 to stop typing.
   * Broadcasts are throttled, and stopping is sent immediately.
   */
  setTyping(typingUntil: number): void {
    const now = Date.now();
    const next = typingUntil > now ? typingUntil : 0;
    this.typingUntil = next;
    if (next === 0) {
      this.broadcastPresence("p", true);
      this.lastTypingBroadcast = now;
      return;
    }
    if (now - this.lastTypingBroadcast < 250) return;
    this.lastTypingBroadcast = now;
    this.broadcastPresence("p", true);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.presenceTimer) clearInterval(this.presenceTimer);
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.presenceTimer = null;
    this.sweepTimer = null;
    for (const timer of this.announceTimers.values()) clearTimeout(timer);
    this.announceTimers.clear();

    const socket = this.socket;
    if (!socket) return;

    // Say goodbye to peers first.
    for (const peer of this.peers.values()) {
      this.sendRaw(
        encodePresence({ r: this.roomTag, i: this.instanceId, n: this.name, t: "b", y: 0 }),
        peer.host,
        peer.port,
      );
    }
    this.peers.clear();

    // Best-effort tracker "stopped" announces. Never block exit for long.
    if (this.port > 0 && this.trackers.length > 0 && this.rpc) {
      const params: AnnounceParams = {
        infoHash: this.infoHash,
        peerId: this.peerId,
        port: this.port,
        key: this.key,
        event: "stopped",
        numWant: 0,
      };
      const rpc = this.rpc;
      const stopped = this.trackers.map((tracker) =>
        tracker.protocol === "udp"
          ? announceUdp(rpc, tracker.url, params, 600).catch(() => undefined)
          : announceHttp(tracker.url, params, 600, this.fetchImpl).catch(() => undefined),
      );
      // Keep quitting snappy: reachable trackers answer in milliseconds, slow
      // HTTP trackers are cut off here (their peer TTL handles the rest).
      await Promise.race([
        Promise.allSettled(stopped),
        new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 700)),
      ]);
    }

    this.rpc?.close();
    this.rpc = null;
    this.socket = null;
    await new Promise<void>((resolvePromise) => {
      try {
        socket.close(() => resolvePromise());
      } catch {
        resolvePromise();
      }
    });
  }

  // -------------------------------------------------------------------------
  // Announce scheduling
  // -------------------------------------------------------------------------

  private async announceTracker(tracker: BtTrackerStatus, event: TrackerEvent): Promise<void> {
    if (this.stopped || !this.rpc) return;
    const params: AnnounceParams = {
      infoHash: this.infoHash,
      peerId: this.peerId,
      port: this.port,
      key: this.key,
      event,
      numWant: 50,
    };

    try {
      const result =
        tracker.protocol === "udp"
          ? await announceUdp(this.rpc, tracker.url, params, this.announceTimeoutMs)
          : await announceHttp(tracker.url, params, this.announceTimeoutMs, this.fetchImpl);
      if (this.stopped) return;

      tracker.ok = true;
      tracker.lastError = null;
      tracker.interval = clampAnnounceInterval(result.interval);
      tracker.lastAnnounceAt = Date.now();
      tracker.peers = result.peers.length;
      this.emit();
      this.sayHelloTo(result.peers);
      this.scheduleNext(tracker, tracker.interval * 1_000);
    } catch (error) {
      if (this.stopped) return;
      tracker.ok = false;
      tracker.lastError = error instanceof Error ? error.message : String(error);
      tracker.lastAnnounceAt = Date.now();
      tracker.peers = 0;
      this.emit();
      // Dead or temporarily unreachable trackers are retried gently.
      this.scheduleNext(tracker, 60_000);
    }
  }

  private scheduleNext(tracker: BtTrackerStatus, delayMs: number): void {
    const existing = this.announceTimers.get(tracker.url);
    if (existing) clearTimeout(existing);
    if (this.stopped) return;
    const timer = setTimeout(() => {
      this.announceTimers.delete(tracker.url);
      void this.announceTracker(tracker, "update");
    }, delayMs);
    // Do not keep a CLI process alive solely for a future tracker announce.
    timer.unref?.();
    this.announceTimers.set(tracker.url, timer);
  }

  private sayHelloTo(peers: readonly PeerAddress[]): void {
    const now = Date.now();
    for (const peer of peers) {
      if (!peer.host || peer.port <= 0 || peer.port > 65535) continue;
      const endpoint = `${peer.host}:${peer.port}`;
      const last = this.lastHelloAt.get(endpoint) ?? 0;
      if (now - last < 5_000) continue;
      this.lastHelloAt.set(endpoint, now);
      this.sendPacket(peer.host, peer.port, "h", true);
    }
  }

  // -------------------------------------------------------------------------
  // UDP datagrams
  // -------------------------------------------------------------------------

  private handleDatagram(message: Buffer, remote: RemoteInfo): void {
    if (this.stopped) return;
    if (message.length >= 4 && message.subarray(0, 4).equals(PRESENCE_MAGIC)) {
      this.handlePresence(message, remote);
      return;
    }
    this.rpc?.handle(message);
  }

  private sendRaw(packet: Buffer, host: string, port: number): void {
    const socket = this.socket;
    if (!socket) return;
    try {
      socket.send(packet, port, host, () => {});
    } catch {
      // Socket may be closing during shutdown.
    }
  }

  private sendPacket(host: string, port: number, kind: PresenceKind, force = false): void {
    if (this.stopped && kind !== "b") return;
    if (!force && !this.socket) return;
    const now = Date.now();
    const remaining = this.typingUntil > now ? Math.min(this.typingTtlMs, this.typingUntil - now) : 0;
    const packet: PresencePacket = {
      r: this.roomTag,
      i: this.instanceId,
      n: this.name.slice(0, 64),
      t: kind,
      y: kind === "b" ? 0 : remaining,
    };
    this.sendRaw(encodePresence(packet), host, port);
  }

  private broadcastPresence(kind: PresenceKind, force = false): void {
    if (!this.socket) return;
    for (const peer of this.peers.values()) {
      this.sendPacket(peer.host, peer.port, kind, force);
    }
  }

  private handlePresence(message: Buffer, remote: RemoteInfo): void {
    const packet = decodePresence(message);
    if (!packet) return;
    if (packet.r !== this.roomTag) return;
    if (packet.i === this.instanceId) return;

    if (packet.t === "b") {
      if (this.peers.delete(packet.i)) this.emit();
      return;
    }

    const now = Date.now();
    const existing = this.peers.get(packet.i);
    const ttl = packet.y && packet.y > 0 ? Math.min(packet.y, this.typingTtlMs + 1_000) : 0;
    const peer: BtPeer = {
      instanceId: packet.i,
      name: packet.n.slice(0, 64),
      host: remote.address,
      port: remote.port,
      firstSeen: existing?.firstSeen ?? now,
      lastSeen: now,
      typingUntil: ttl > 0 ? now + ttl : 0,
    };
    this.peers.set(packet.i, peer);

    if (packet.t === "h") {
      // A newly discovered peer asked us to introduce ourselves.
      this.sendPacket(remote.address, remote.port, "p", true);
    }
    this.emit();
  }

  private sweep(): void {
    if (this.stopped) return;
    const now = Date.now();
    for (const [id, peer] of this.peers) {
      if (now - peer.lastSeen > this.peerTimeoutMs) this.peers.delete(id);
    }
    for (const [endpoint, at] of this.lastHelloAt) {
      if (now - at > 300_000) this.lastHelloAt.delete(endpoint);
    }
    this.emit();
  }

  private emit(): void {
    if (this.stopped) return;
    const now = Date.now();
    const peers = [...this.peers.values()]
      .sort((a, b) => a.firstSeen - b.firstSeen)
      .map((peer) => ({ ...peer }));
    const typers = peers
      .filter((peer) => peer.typingUntil > now)
      .map((peer) => ({ instanceId: peer.instanceId, name: peer.name }));
    const trackers = this.trackers.map((tracker) => ({ ...tracker }));
    const snapshot: BtSnapshot = { peers, typers, trackers };

    // Emit only when something visible changes; lastSeen refreshes every couple
    // of seconds should not cause needless React renders.
    const signature = JSON.stringify({
      peers: peers.map((peer) => [peer.instanceId, peer.name, peer.typingUntil > now]),
      typers,
      trackers: trackers.map((tracker) => [
        tracker.ok,
        tracker.lastError,
        tracker.lastAnnounceAt,
        tracker.peers,
        tracker.interval,
      ]),
    });
    if (signature === this.lastSignature) return;
    this.lastSignature = signature;
    this.onUpdate(snapshot);
  }
}
