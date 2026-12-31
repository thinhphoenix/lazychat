import { APP_VERSION } from "./theme.ts";

export interface CliOptions {
  name?: string;
  db?: string;
  /** Extra BitTorrent tracker URLs passed with --tracker (repeatable). */
  trackers?: string[];
  /** Path to a tracker list file, overriding ~/.lazychat/trackers.txt. */
  trackersFile?: string;
  /** Disable BitTorrent tracker presence entirely. */
  noTracker?: boolean;
  /** Namespace for the room's tracker swarm. */
  swarm?: string;
  /** Positional subcommand: `lazychat update` (alias: `upgrade`). */
  command?: "update";
  /** With `update`: only check npm for a newer version. */
  check?: boolean;
  help: boolean;
  version: boolean;
  error?: string;
}

/**
 * Parse `lazychat` arguments without a dependency.
 * Supported: --name/-n, --db, --help/-h, --version/-v, update [--check].
 */
export function parseCliArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = { help: false, version: false };
  const args = [...argv];
  if (args[0] === "update" || args[0] === "upgrade") {
    options.command = "update";
    args.shift();
  }

  const setValue = (key: "name" | "db", value: string | undefined, flag: string): boolean => {
    if (value === undefined) {
      options.error = `${flag} needs a value`;
      return false;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      options.error = `${flag} cannot be empty`;
      return false;
    }
    options[key] = trimmed;
    return true;
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      return options;
    }
    if (arg === "--version" || arg === "-v") {
      options.version = true;
      return options;
    }
    if (arg === "--check") {
      if (options.command !== "update") {
        options.error = "--check can only be used with `lazychat update`";
        return options;
      }
      options.check = true;
      continue;
    }
    if (arg === "--name" || arg === "-n") {
      if (!setValue("name", args[i + 1], arg)) return options;
      i += 1;
      continue;
    }
    if (arg.startsWith("--name=")) {
      if (!setValue("name", arg.slice("--name=".length), "--name")) return options;
      continue;
    }
    if (arg === "--db") {
      if (!setValue("db", args[i + 1], arg)) return options;
      i += 1;
      continue;
    }
    if (arg.startsWith("--db=")) {
      if (!setValue("db", arg.slice("--db=".length), "--db")) return options;
      continue;
    }
    if (arg === "--no-tracker") {
      options.noTracker = true;
      continue;
    }
    if (arg === "--tracker") {
      const value = args[i + 1];
      if (!value || !value.trim()) {
        options.error = "--tracker needs a tracker URL";
        return options;
      }
      options.trackers = [...(options.trackers ?? []), value.trim()];
      i += 1;
      continue;
    }
    if (arg.startsWith("--tracker=")) {
      const value = arg.slice("--tracker=".length).trim();
      if (!value) {
        options.error = "--tracker needs a tracker URL";
        return options;
      }
      options.trackers = [...(options.trackers ?? []), value];
      continue;
    }
    if (arg === "--trackers") {
      const value = args[i + 1];
      if (!value || !value.trim()) {
        options.error = "--trackers needs a file path";
        return options;
      }
      options.trackersFile = value.trim();
      i += 1;
      continue;
    }
    if (arg.startsWith("--trackers=")) {
      const value = arg.slice("--trackers=".length).trim();
      if (!value) {
        options.error = "--trackers needs a file path";
        return options;
      }
      options.trackersFile = value;
      continue;
    }
    if (arg === "--swarm") {
      const value = args[i + 1];
      if (!value || !value.trim()) {
        options.error = "--swarm needs a value";
        return options;
      }
      options.swarm = value.trim();
      i += 1;
      continue;
    }
    if (arg.startsWith("--swarm=")) {
      const value = arg.slice("--swarm=".length).trim();
      if (!value) {
        options.error = "--swarm needs a value";
        return options;
      }
      options.swarm = value;
      continue;
    }
    options.error = `Unknown option: ${arg}`;
    return options;
  }

  return options;
}

export const HELP_TEXT = `lazychat ${APP_VERSION} — local-only terminal chat

USAGE
  lazychat [options]
  lazychat update [--check]

UPDATE
  lazychat update         Update to the latest npm version of @thinhphoenix/lazychat
  lazychat update --check Only check whether a newer version exists

OPTIONS
  -n, --name <name>     Use a display name for this session only
      --db <path>       Use a specific SQLite database file
      --tracker <url>   Use this BitTorrent tracker (repeatable); replaces built-ins
      --trackers <file> Read tracker URLs from a file; replaces built-ins
      --no-tracker      Disable built-in BitTorrent presence; local SQLite only
      --swarm <key>     Namespace the room's tracker swarm (default: v1)
      --check           With update: only check npm, do not install
  -h, --help            Show this help
  -v, --version         Show the version

ENVIRONMENT
  LAZYCHAT_NAME          Default per-session display name
  LAZYCHAT_DB            Database path (default: ~/.lazychat/lazychat.db)
  LAZYCHAT_TRACKERS      Separated tracker URLs; replaces the built-in list
  LAZYCHAT_SWARM         Same as --swarm

BITTORRENT PRESENCE
  Built-in public trackers from https://github.com/ngosang/trackerslist are
  enabled by default, so just run \`lazychat\` and chat. They only sync who is
  online and "đang nhập" (typing) between sessions; messages always stay in
  the local SQLite database. To customize, put udp:// or http(s):// URLs
  in ~/.lazychat/trackers.txt (one per line), or pass --no-tracker to stay
  fully offline.

CHAT COMMANDS
  /help               Show commands and keyboard shortcuts
  /nick [name]        Change your display name
  /clear              Clear every message in #general
  /export [path]      Export the conversation as Markdown
  /quit               Leave #general and exit

KEYBOARD
  Enter               Send message
  Shift+Enter         New line (Alt+Enter / Ctrl+J also work)
  Up / Down           Recall previously sent messages
  Ctrl+P              Open the command palette
  PageUp / PageDown   Scroll the transcript
  Esc                 Close a dialog, or clear the draft
  Ctrl+C              Quit

Messages stay on this machine. Open a second terminal and run \`lazychat\`
again to chat with another session in the same room.
`;

export const VERSION_TEXT = `lazychat ${APP_VERSION}`;
