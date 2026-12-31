import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatDatabase } from "../src/db.ts";

export function makeTempDir(prefix: string = "lazychat-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export interface TempDb {
  db: ChatDatabase;
  dir: string;
  path: string;
  cleanup: () => Promise<void>;
}

export async function openTempDb(dir: string = makeTempDir()): Promise<TempDb> {
  const path = join(dir, "lazychat.db");
  const db = await ChatDatabase.open(path);
  return {
    db,
    dir,
    path,
    cleanup: async () => {
      await sleep(20);
      try {
        await db.close();
      } catch {
        // Already closed by a test.
      }
      await sleep(10);
      removeDir(dir);
    },
  };
}

export function removeDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows may briefly hold a WAL file; temp cleanup is best effort.
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs: number = 3_000,
  intervalMs: number = 25,
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}
