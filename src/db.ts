import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Database as SqliteDatabase } from "bun:sqlite";

export const ROOM_NAME = "general";
/** How many messages a transcript page holds. Newest page loads first; older pages load on scroll-up. */
export const MESSAGE_PAGE_SIZE = 30;

export type MessageKind = "user" | "system";

export interface ChatMessage {
  id: number;
  author: string;
  body: string;
  kind: MessageKind;
  createdAt: number;
}

export interface PresenceRecord {
  instanceId: string;
  name: string;
  pid: number;
  startedAt: number;
  lastSeen: number;
  typingUntil: number;
}

export interface RoomInfo {
  version: number;
  /** Incremented when the room is cleared, so sessions know to discard cached pages. */
  epoch: number;
  count: number;
  maxId: number;
}

export interface MessagePage {
  /** Oldest-to-newest order. */
  messages: ChatMessage[];
  /** True when even older messages exist before this page. */
  hasOlder: boolean;
}

export interface RoomSnapshot extends RoomInfo, MessagePage {
  /** Same as count; kept as a named field for callers that only need the total. */
  total: number;
}

interface MessageRow {
  id: number;
  author: string;
  body: string;
  kind: string;
  created_at: number;
}

interface PresenceRow {
  instance_id: string;
  name: string;
  pid: number;
  started_at: number;
  last_seen: number;
  typing_until: number;
}

interface InfoRow {
  version: string | number | null;
  epoch: string | number | null;
  count: number;
  max_id: number | null;
}

type SqlValue = string | number;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('user', 'system')),
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_messages_created ON messages (created_at);

  CREATE TABLE IF NOT EXISTS presence (
    instance_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    pid INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    typing_until INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_presence_seen ON presence (last_seen);

  INSERT INTO meta (key, value) VALUES ('room_name', 'general') ON CONFLICT(key) DO NOTHING;
  INSERT INTO meta (key, value) VALUES ('room_version', '0') ON CONFLICT(key) DO NOTHING;
  INSERT INTO meta (key, value) VALUES ('room_epoch', '0') ON CONFLICT(key) DO NOTHING;
  INSERT INTO meta (key, value) VALUES ('schema_version', '2') ON CONFLICT(key) DO NOTHING;
`;

function mapMessage(row: MessageRow): ChatMessage {
  return {
    id: Number(row.id),
    author: row.author,
    body: row.body,
    kind: row.kind === "system" ? "system" : "user",
    createdAt: Number(row.created_at),
  };
}

function mapPresence(row: PresenceRow): PresenceRecord {
  return {
    instanceId: row.instance_id,
    name: row.name,
    pid: Number(row.pid),
    startedAt: Number(row.started_at),
    lastSeen: Number(row.last_seen),
    typingUntil: Number(row.typing_until),
  };
}

/**
 * Default database location: ~/.lazychat/lazychat.db
 * Override with LAZYCHAT_DB for tests or for keeping separate rooms on disk.
 */
export function resolveDbPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.LAZYCHAT_DB?.trim();
  if (override) {
    if (override === ":memory:") return ":memory:";
    return resolve(override.startsWith("~") ? join(homedir(), override.slice(1)) : override);
  }
  return join(homedir(), ".lazychat", "lazychat.db");
}

/**
 * Single-room chat storage on a local SQLite file using Bun's built-in
 * `bun:sqlite`. Each terminal process opens its own connection; WAL mode plus
 * a 5 s busy timeout lets several lazychat processes read and write
 * concurrently without an exclusive cross-process file lock.
 */
export class ChatDatabase {
  readonly path: string;
  private readonly db: SqliteDatabase;
  private closed = false;

  private constructor(db: SqliteDatabase, path: string) {
    this.db = db;
    this.path = path;
  }

  static async open(path: string = resolveDbPath()): Promise<ChatDatabase> {
    if (path !== ":memory:") {
      mkdirSync(dirname(path), { recursive: true });
    }
    const db = new SqliteDatabase(path, { create: true });
    try {
      // busy_timeout first, so WAL/schema setup waits for another session's write.
      db.exec("PRAGMA busy_timeout = 5000");
      // WAL lets several lazychat processes read while one writes.
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA synchronous = NORMAL");
      db.exec(SCHEMA);
    } catch (error) {
      try {
        db.close();
      } catch {
        // Ignore cleanup failure and surface the original error.
      }
      throw error;
    }
    return new ChatDatabase(db, path);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("Chat database is closed");
  }

  private all<T>(sql: string, ...args: SqlValue[]): T[] {
    this.assertOpen();
    return this.db.query(sql).all(...args) as T[];
  }

  private get<T>(sql: string, ...args: SqlValue[]): T | null {
    this.assertOpen();
    return (this.db.query(sql).get(...args) as T | null) ?? null;
  }

  private run(sql: string, ...args: SqlValue[]): void {
    this.assertOpen();
    this.db.query(sql).run(...args);
  }

  /** Run several writes atomically; BEGIN IMMEDIATE avoids upgrade deadlocks. */
  private immediate<T>(work: () => T): T {
    this.assertOpen();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore rollback errors and surface the original failure.
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------------------
  // Room + messages
  // ---------------------------------------------------------------------------

  async getRoomInfo(): Promise<RoomInfo> {
    const row = this.get<InfoRow>(
      `SELECT
         (SELECT value FROM meta WHERE key = 'room_version') AS version,
         (SELECT value FROM meta WHERE key = 'room_epoch') AS epoch,
         (SELECT COUNT(*) FROM messages) AS count,
         (SELECT MAX(id) FROM messages) AS max_id`,
    );

    return {
      version: Number(row?.version ?? 0),
      epoch: Number(row?.epoch ?? 0),
      count: Number(row?.count ?? 0),
      maxId: Number(row?.max_id ?? 0),
    };
  }

  async getMessages(): Promise<ChatMessage[]> {
    const rows = this.all<MessageRow>(
      "SELECT id, author, body, kind, created_at FROM messages ORDER BY id ASC",
    );
    return rows.map(mapMessage);
  }

  async getMessagesAfter(id: number): Promise<ChatMessage[]> {
    const rows = this.all<MessageRow>(
      "SELECT id, author, body, kind, created_at FROM messages WHERE id > ? ORDER BY id ASC",
      id,
    );
    return rows.map(mapMessage);
  }

  /**
   * A page of history in oldest-to-newest order.
   *  - beforeId == null: the newest `limit` messages (initial load)
   *  - beforeId > 0:     the `limit` messages immediately older than beforeId
   * One extra row is fetched to know whether an even older page exists.
   */
  async getMessagePage(
    beforeId: number | null = null,
    limit: number = MESSAGE_PAGE_SIZE,
  ): Promise<MessagePage> {
    const pageSize = Math.max(1, Math.trunc(limit));
    const rows =
      beforeId === null
        ? this.all<MessageRow>(
            "SELECT id, author, body, kind, created_at FROM messages ORDER BY id DESC LIMIT ?",
            pageSize + 1,
          )
        : this.all<MessageRow>(
            "SELECT id, author, body, kind, created_at FROM messages WHERE id < ? ORDER BY id DESC LIMIT ?",
            beforeId,
            pageSize + 1,
          );

    const hasOlder = rows.length > pageSize;
    const messages = rows
      .slice(0, pageSize)
      .reverse()
      .map(mapMessage);
    return { messages, hasOlder };
  }

  /** Latest page plus the room metadata a session needs to start rendering. */
  async getSnapshot(limit: number = MESSAGE_PAGE_SIZE): Promise<RoomSnapshot> {
    const info = await this.getRoomInfo();
    const page = await this.getMessagePage(null, limit);
    return { ...info, total: info.count, ...page };
  }

  async sendMessage(author: string, body: string, kind: MessageKind = "user"): Promise<ChatMessage> {
    const createdAt = Date.now();
    // Inserting the message and bumping the room version together means polling
    // sessions either see both or neither.
    return this.immediate(() => {
      const result = this.db
        .query("INSERT INTO messages (author, body, kind, created_at) VALUES (?, ?, ?, ?)")
        .run(author, body, kind, createdAt);
      this.run("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'room_version'");
      return {
        id: Number(result.lastInsertRowid),
        author,
        body,
        kind,
        createdAt,
      };
    });
  }

  /**
   * Rename every user message authored under a display name. Used by /nick so
   * your earlier messages stay yours after a rename, and other sessions refresh.
   */
  async renameAuthor(oldName: string, newName: string): Promise<void> {
    if (oldName === newName) return;
    this.immediate(() => {
      this.run(
        "UPDATE messages SET author = ? WHERE kind = 'user' AND author = ?",
        newName,
        oldName,
      );
      this.run("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'room_version'");
    });
  }

  async clearRoom(byName: string): Promise<void> {
    const createdAt = Date.now();
    this.immediate(() => {
      this.run("DELETE FROM messages");
      this.run(
        "INSERT INTO messages (author, body, kind, created_at) VALUES (?, ?, 'system', ?)",
        byName,
        `Room cleared by ${byName}`,
        createdAt,
      );
      this.run("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'room_version'");
      this.run("UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'room_epoch'");
    });
  }

  // ---------------------------------------------------------------------------
  // Local settings
  // ---------------------------------------------------------------------------

  async getDefaultName(): Promise<string | null> {
    const row = this.get<{ value: string }>("SELECT value FROM meta WHERE key = 'default_name'");
    const value = row?.value?.trim();
    return value ? value : null;
  }

  async setDefaultName(name: string): Promise<void> {
    this.run(
      `INSERT INTO meta (key, value) VALUES ('default_name', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      name,
    );
  }

  // ---------------------------------------------------------------------------
  // Presence + typing tracker (lives in the same SQLite file)
  // ---------------------------------------------------------------------------

  async heartbeat(
    instanceId: string,
    name: string,
    pid: number,
    startedAt: number,
    now: number,
  ): Promise<void> {
    this.run(
      `INSERT INTO presence (instance_id, name, pid, started_at, last_seen, typing_until)
       VALUES (?, ?, ?, ?, ?, 0)
       ON CONFLICT(instance_id) DO UPDATE SET
         name = excluded.name,
         last_seen = excluded.last_seen`,
      instanceId,
      name,
      pid,
      startedAt,
      now,
    );
  }

  async setTyping(
    instanceId: string,
    name: string,
    pid: number,
    startedAt: number,
    now: number,
    typingUntil: number,
  ): Promise<void> {
    this.run(
      `INSERT INTO presence (instance_id, name, pid, started_at, last_seen, typing_until)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(instance_id) DO UPDATE SET
         name = excluded.name,
         last_seen = excluded.last_seen,
         typing_until = excluded.typing_until`,
      instanceId,
      name,
      pid,
      startedAt,
      now,
      typingUntil,
    );
  }

  async clearTyping(instanceId: string): Promise<void> {
    this.run("UPDATE presence SET typing_until = 0 WHERE instance_id = ?", instanceId);
  }

  async removePresence(instanceId: string): Promise<void> {
    this.run("DELETE FROM presence WHERE instance_id = ?", instanceId);
  }

  async getPresence(seenAfter: number): Promise<PresenceRecord[]> {
    const rows = this.all<PresenceRow>(
      `SELECT instance_id, name, pid, started_at, last_seen, typing_until
       FROM presence
       WHERE last_seen >= ?
       ORDER BY started_at ASC`,
      seenAfter,
    );
    return rows.map(mapPresence);
  }

  async prunePresence(seenBefore: number): Promise<void> {
    this.run("DELETE FROM presence WHERE last_seen < ?", seenBefore);
  }
}
