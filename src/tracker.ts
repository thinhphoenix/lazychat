import { randomUUID } from "node:crypto";
import type { ChatDatabase, PresenceRecord } from "./db.ts";

/**
 * The local tracker keeps sessions in sync through the shared SQLite file.
 * No sockets, ports or servers are involved: presence, heartbeats and the
 * "typing" lease all live in the `presence` table.
 */
export const PRESENCE_TTL_MS = 6_500;
export const HEARTBEAT_INTERVAL_MS = 1_000;
export const TYPING_TTL_MS = 2_400;
export const TYPING_THROTTLE_MS = 250;
export const POLL_INTERVAL_MS = 160;
export const PRUNE_INTERVAL_MS = 10_000;
const STALE_AFTER_MS = 30_000;

export interface TrackerPeer extends PresenceRecord {}

export interface TrackerPoll {
  /** Live sessions, including this one, sorted by start time. */
  peers: TrackerPeer[];
  /** Display names of *other* sessions that are typing right now. */
  typers: string[];
}

export interface TrackerOptions {
  instanceId?: string;
  pid?: number;
  startedAt?: number;
}

export class LocalTracker {
  readonly instanceId: string;
  readonly pid: number;
  readonly startedAt: number;
  private readonly db: ChatDatabase;
  private currentName: string;
  private lastTypingWrite = -Infinity;
  private lastPrune = -Infinity;

  constructor(db: ChatDatabase, name: string, options: TrackerOptions = {}) {
    this.db = db;
    this.currentName = name;
    this.instanceId = options.instanceId ?? randomUUID();
    this.pid = options.pid ?? process.pid;
    this.startedAt = options.startedAt ?? Date.now();
  }

  get name(): string {
    return this.currentName;
  }

  /** Register this session (and clear any typing lease) as soon as it starts. */
  async announce(now: number = Date.now()): Promise<void> {
    await this.db.setTyping(this.instanceId, this.currentName, this.pid, this.startedAt, now, 0);
    this.lastTypingWrite = -Infinity;
    await this.maybePrune(now);
  }

  /** Refresh the heartbeat. Deliberately does not touch typing_until. */
  async heartbeat(now: number = Date.now()): Promise<void> {
    await this.db.heartbeat(this.instanceId, this.currentName, this.pid, this.startedAt, now);
    await this.maybePrune(now);
  }

  /** Change the display name shown to other sessions using the tracker. */
  async setName(name: string, now: number = Date.now()): Promise<void> {
    this.currentName = name;
    await this.db.heartbeat(this.instanceId, name, this.pid, this.startedAt, now);
  }

  /**
   * Extend this session's typing lease. Calls are throttled so holding down a
   * key only writes to SQLite a few times per second.
   * Returns true when a write happened.
   */
  async typing(now: number = Date.now(), force: boolean = false): Promise<boolean> {
    if (!force && now - this.lastTypingWrite < TYPING_THROTTLE_MS) return false;
    this.lastTypingWrite = now;
    await this.db.setTyping(
      this.instanceId,
      this.currentName,
      this.pid,
      this.startedAt,
      now,
      now + TYPING_TTL_MS,
    );
    return true;
  }

  async stopTyping(): Promise<void> {
    this.lastTypingWrite = -Infinity;
    await this.db.clearTyping(this.instanceId);
  }

  async leave(): Promise<void> {
    await this.db.removePresence(this.instanceId);
  }

  /** Read the tracker: who is online, and which other sessions are typing. */
  async poll(now: number = Date.now()): Promise<TrackerPoll> {
    const peers = await this.db.getPresence(now - PRESENCE_TTL_MS);
    const seen = new Set<string>();
    const typers: string[] = [];
    for (const peer of peers) {
      if (peer.instanceId === this.instanceId) continue;
      if (peer.typingUntil <= now) continue;
      if (seen.has(peer.name)) continue;
      seen.add(peer.name);
      typers.push(peer.name);
    }
    return { peers, typers };
  }

  private async maybePrune(now: number): Promise<void> {
    if (now - this.lastPrune < PRUNE_INTERVAL_MS) return;
    this.lastPrune = now;
    await this.db.prunePresence(now - STALE_AFTER_MS);
  }

  /** Is another live session currently using this display name? */
  static async isNameOnline(
    db: ChatDatabase,
    name: string,
    now: number = Date.now(),
  ): Promise<boolean> {
    const peers = await db.getPresence(now - PRESENCE_TTL_MS);
    const needle = name.toLocaleLowerCase();
    return peers.some((peer) => peer.name.toLocaleLowerCase() === needle);
  }

  /** Remove tracker rows left behind by crashed sessions. */
  static async pruneStale(db: ChatDatabase, now: number = Date.now()): Promise<void> {
    await db.prunePresence(now - PRESENCE_TTL_MS);
  }
}
