import { homedir } from "node:os";
import { relative, sep } from "node:path";

export const MAX_NAME_LENGTH = 24;

/** Collapse whitespace and keep a friendly display name, or return null when unusable. */
export function normalizeDisplayName(input: string): string | null {
  const cleaned = Array.from(input)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code >= 0x20 && code !== 0x7f;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^@+/, "")
    .trim();

  if (!cleaned) return null;
  const limited = Array.from(cleaned).slice(0, MAX_NAME_LENGTH).join("").trim();
  return limited.length > 0 ? limited : null;
}

/** Convert an arbitrary string into a valid, readable CLI argument value. */
export function previewName(input: string): string {
  return normalizeDisplayName(input) ?? "";
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function dayKey(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function formatDayLabel(timestamp: number, now: number = Date.now()): string {
  const date = new Date(timestamp);
  const today = startOfDay(new Date(now));
  const day = startOfDay(date);
  const dayMs = 24 * 60 * 60 * 1000;
  if (day === today) return "Today";
  if (day === today - dayMs) return "Yesterday";
  if (day === today + dayMs) return "Tomorrow";
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

export function formatDateTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function timestampForFile(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

/** Count above-BMP code points as one cell, which is good enough for our labels. */
export function textWidth(text: string): number {
  return Array.from(text).length;
}

export function truncateText(text: string, maxWidth: number): string {
  const chars = Array.from(text);
  if (maxWidth <= 0) return "";
  if (chars.length <= maxWidth) return text;
  if (maxWidth === 1) return "…";
  return `${chars.slice(0, maxWidth - 1).join("")}…`;
}

export function truncateMiddle(text: string, maxWidth: number): string {
  const chars = Array.from(text);
  if (maxWidth <= 0) return "";
  if (chars.length <= maxWidth) return text;
  if (maxWidth <= 3) return truncateText(text, maxWidth);
  const left = Math.ceil((maxWidth - 1) / 2);
  const right = Math.floor((maxWidth - 1) / 2);
  return `${chars.slice(0, left).join("")}…${chars.slice(chars.length - right).join("")}`;
}

/** Show paths inside the home directory as ~/... for a compact sidebar. */
export function displayPath(path: string, home: string = homedir()): string {
  const normalizedPath = path.replace(/\\/g, "/");
  const normalizedHome = home.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalizedPath === normalizedHome) return "~";
  if (normalizedPath.startsWith(`${normalizedHome}/`)) {
    return `~/${normalizedPath.slice(normalizedHome.length + 1)}`;
  }
  return normalizedPath;
}

/** Show short relative paths in toasts when the export landed in the current folder. */
export function shortOutputPath(path: string, cwd: string = process.cwd()): string {
  const rel = relative(cwd, path).replaceAll(sep, "/");
  if (rel && !rel.startsWith("..") && rel !== ".") return rel;
  return displayPath(path);
}

/**
 * Fit a typing indicator and a toast onto one status row without them colliding.
 * Typing gets priority; the toast is shortened to whatever room is left.
 */
export function fitStatusLine(
  typingText: string | null,
  toastText: string | null,
  maxWidth: number,
): { typing: string | null; toast: string | null } {
  const budget = Math.max(0, maxWidth);
  if (!typingText) {
    return { typing: null, toast: toastText ? truncateText(toastText, budget) : null };
  }
  if (!toastText) {
    return { typing: truncateText(typingText, budget), toast: null };
  }
  const typing = truncateText(typingText, budget);
  const remaining = budget - textWidth(typing) - 2;
  if (remaining < 4) return { typing, toast: null };
  return { typing, toast: truncateText(toastText, remaining) };
}

export interface PeerLike {
  instanceId: string;
  name: string;
  startedAt: number;
}

export interface PeerGroup {
  name: string;
  count: number;
  isSelf: boolean;
  firstStartedAt: number;
}

/** Group sessions by display name; the current user comes first, then join order. */
export function groupPeers(peers: readonly PeerLike[], selfName: string): PeerGroup[] {
  const groups = new Map<string, PeerGroup>();
  const selfKey = selfName.toLocaleLowerCase();
  for (const peer of peers) {
    const key = peer.name.toLocaleLowerCase();
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      existing.firstStartedAt = Math.min(existing.firstStartedAt, peer.startedAt);
      existing.isSelf = existing.isSelf || key === selfKey;
    } else {
      groups.set(key, {
        name: peer.name,
        count: 1,
        isSelf: key === selfKey,
        firstStartedAt: peer.startedAt,
      });
    }
  }
  return [...groups.values()].sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
    if (a.firstStartedAt !== b.firstStartedAt) return a.firstStartedAt - b.firstStartedAt;
    return a.name.localeCompare(b.name);
  });
}

export function formatErrors(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
