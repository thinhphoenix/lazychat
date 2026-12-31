#!/usr/bin/env bun
import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { App } from "./app.tsx";
import { createBootstrap } from "./bootstrap.ts";
import { resolveTrackerConfig } from "./bt-presence.ts";
import { HELP_TEXT, parseCliArgs, VERSION_TEXT } from "./cli.ts";
import { ChatDatabase, resolveDbPath } from "./db.ts";
import { formatErrors } from "./format.ts";
import { theme } from "./theme.ts";
import { runUpdate } from "./update.ts";

const cli = parseCliArgs(process.argv.slice(2));

if (cli.error) {
  console.error(`lazychat: ${cli.error}\nRun \`lazychat --help\` for usage.`);
  process.exit(1);
}
if (cli.help) {
  console.log(HELP_TEXT);
  process.exit(0);
}
if (cli.version) {
  console.log(VERSION_TEXT);
  process.exit(0);
}
if (cli.command === "update") {
  const code = await runUpdate({ check: cli.check });
  process.exit(code);
}

const env = process.env;
const dbPath = cli.db ? resolveDbPath({ ...env, LAZYCHAT_DB: cli.db }) : resolveDbPath(env);
const db = await ChatDatabase.open(dbPath).catch((error: unknown) => {
  console.error(`lazychat: could not open the local database at ${dbPath}\n${formatErrors(error)}`);
  process.exit(1);
});

const btConfig = resolveTrackerConfig({
  env,
  cliTrackers: cli.trackers,
  trackersFile: cli.trackersFile,
  noTracker: cli.noTracker,
  swarm: cli.swarm,
});

const envName = env.LAZYCHAT_NAME?.trim() || undefined;
const bootstrap = await createBootstrap(db, { cliName: cli.name ?? envName }).catch(
  (error: unknown) => {
    console.error(`lazychat: could not prepare the room\n${formatErrors(error)}`);
    process.exit(1);
  },
);

const renderer = await createCliRenderer({
  exitOnCtrlC: false,
  useMouse: true,
  targetFps: 60,
  backgroundColor: theme.bg,
  clearOnShutdown: true,
});

const root = createRoot(renderer);
let shuttingDown = false;

async function shutdown(code: number = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    root.unmount();
  } catch {
    // Renderer may already be tearing down.
  }
  try {
    renderer.destroy();
  } catch {
    // Ignore double-destroy.
  }
  // Let fire-and-forget unmount cleanups (presence leave) run before closing SQLite.
  await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 15));
  try {
    await db.close();
  } catch {
    // The connection may already be closed on a signal path.
  }
  process.exit(code);
}

root.render(
  <App
    db={db}
    bootstrap={bootstrap}
    btConfig={btConfig}
    onExit={(code) => void shutdown(code ?? 0)}
  />,
);

// If the renderer closes on its own (signal/terminal teardown), clean up too.
await renderer.closed.catch(() => {});
await shutdown(0);
