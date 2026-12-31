import { userInfo } from "node:os";
import type { ChatDatabase, ChatMessage } from "./db.ts";
import { normalizeDisplayName, MAX_NAME_LENGTH } from "./format.ts";
import { LocalTracker } from "./tracker.ts";

export interface AppBootstrap {
  kind: "chat";
  name: string;
  tracker: LocalTracker;
  /** Newest page only, in oldest-to-newest order. */
  messages: ChatMessage[];
  roomVersion: number;
  roomEpoch: number;
  totalCount: number;
  hasOlder: boolean;
}

export interface BootstrapOptions {
  /** Per-session name from --name / LAZYCHAT_NAME. Never saved as the default. */
  cliName?: string;
  /** Injectable for tests. When omitted, the lowercased OS username is used. */
  osUserName?: string;
}

function defaultOsName(): string {
  try {
    // Chat-handle style: "ThinhPhoenix" on Windows becomes "thinhphoenix".
    return normalizeDisplayName(userInfo().username.toLowerCase()) ?? "you";
  } catch {
    return "you";
  }
}

function withSuffix(base: string, suffix: string): string {
  const chars = Array.from(base);
  const budget = Math.max(1, MAX_NAME_LENGTH - suffix.length);
  return `${chars.slice(0, budget).join("").trim()}${suffix}`;
}

/** Pick `base`, or `base-2`, `base-3`, ... while another live session holds it. */
async function chooseAvailableName(db: ChatDatabase, base: string): Promise<string> {
  if (!(await LocalTracker.isNameOnline(db, base))) return base;
  for (let index = 2; index <= 99; index += 1) {
    const candidate = withSuffix(base, `-${index}`);
    if (!(await LocalTracker.isNameOnline(db, candidate))) return candidate;
  }
  return withSuffix(base, `-${Date.now().toString(36).slice(-4)}`);
}

async function chatBootstrap(db: ChatDatabase, name: string): Promise<AppBootstrap> {
  const tracker = new LocalTracker(db, name);
  await tracker.announce();
  const snapshot = await db.getSnapshot();
  return {
    kind: "chat",
    name,
    tracker,
    messages: snapshot.messages,
    roomVersion: snapshot.version,
    roomEpoch: snapshot.epoch,
    totalCount: snapshot.total,
    hasOlder: snapshot.hasOlder,
  };
}

/**
 * Zero-setup entry: `lazychat` always goes straight into the room.
 *
 *  - --name / LAZYCHAT_NAME: enter as that session-only name (no suffix).
 *  - First ever launch: use the lowercased OS username, save it as the default.
 *  - Saved default, nobody using it: enter under that name.
 *  - Saved default already online: use it with a "-2", "-3", ... suffix for
 *    this session only; the saved default stays untouched.
 */
export async function createBootstrap(
  db: ChatDatabase,
  options: BootstrapOptions = {},
): Promise<AppBootstrap> {
  const cliName = normalizeDisplayName(options.cliName ?? "");
  const osName = normalizeDisplayName(options.osUserName ?? "") ?? defaultOsName();

  await LocalTracker.pruneStale(db);

  if (cliName) {
    return chatBootstrap(db, cliName);
  }

  const rawDefault = await db.getDefaultName();
  const savedDefault = rawDefault ? normalizeDisplayName(rawDefault) : null;

  if (savedDefault) {
    const name = await chooseAvailableName(db, savedDefault);
    return chatBootstrap(db, name);
  }

  const name = await chooseAvailableName(db, osName);
  await db.setDefaultName(osName);
  return chatBootstrap(db, name);
}
