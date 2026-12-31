import { mkdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ChatMessage } from "./db.ts";
import { ROOM_NAME } from "./db.ts";
import { formatDateTime, timestampForFile } from "./format.ts";

export interface ExportOptions {
  /** Destination file or directory. Defaults to ./lazychat-export-<timestamp>.md */
  target?: string;
  now?: number;
  cwd?: string;
}

export interface ExportResult {
  path: string;
  count: number;
}

export function formatTranscript(
  messages: readonly ChatMessage[],
  options: { exportedAt?: number; room?: string } = {},
): string {
  const room = options.room ?? ROOM_NAME;
  const exportedAt = options.exportedAt ?? Date.now();
  const noun = messages.length === 1 ? "message" : "messages";
  const lines: string[] = [
    `# #${room}`,
    "",
    `_Exported from lazychat · ${formatDateTime(exportedAt)} · ${messages.length} ${noun}_`,
  ];

  for (const message of messages) {
    lines.push("", "---", "");
    if (message.kind === "system") {
      lines.push(`_${message.body} · ${formatDateTime(message.createdAt)}_`);
    } else {
      lines.push(`**${message.author}** · ${formatDateTime(message.createdAt)}`, "", message.body);
    }
  }

  lines.push("");
  return lines.join("\n");
}

export function defaultExportName(now: number = Date.now()): string {
  return `lazychat-export-${timestampForFile(now)}.md`;
}

function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return path;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export async function resolveExportPath(options: ExportOptions = {}): Promise<string> {
  const now = options.now ?? Date.now();
  const cwd = options.cwd ?? process.cwd();
  const raw = options.target?.trim();
  const fallback = join(cwd, defaultExportName(now));

  if (!raw) return fallback;

  const expanded = expandHome(raw);
  const resolved = resolve(cwd, expanded);
  if (await isDirectory(resolved)) {
    return join(resolved, defaultExportName(now));
  }
  return resolved;
}

export async function exportConversation(
  messages: readonly ChatMessage[],
  options: ExportOptions = {},
): Promise<ExportResult> {
  const now = options.now ?? Date.now();
  const path = await resolveExportPath({ ...options, now });
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, formatTranscript(messages, { exportedAt: now }), "utf8");
  return { path, count: messages.length };
}
