# lazychat

A local-first, single-room terminal chat app built with [OpenTUI](https://github.com/anomalyco/opentui), React, and a local SQLite database (via Bun's built-in `bun:sqlite`). The interface follows opencode's quiet dark TUI: warm peach accent, transcript on the left, status sidebar on the right, and a rounded composer at the bottom.

**Zero setup:** type `lazychat` and chat. No account, no wizard, no room code, no tracker file to create. Messages live in a local SQLite file, and a set of public BitTorrent trackers (from [ngosang/trackerslist](https://github.com/ngosang/trackerslist)) is built in and enabled by default to sync presence and typing state between sessions.

```
┌──────────────────────────────────────────────────────────────┬──────────────────────────┐
│ # general                     v1.0.0 · ● 2 online            │ lazychat                 │
│ ──────────────────────────────────────────────────────────── │ local-only terminal chat │
│                                                              │                          │
│ ─────────────────────────── Today ────────────────────────── │ ROOM                     │
│                                                              │ # general                │
│ │ You 15:23                                                  │ one room · no connections│
│ │  hello from lazychat                                       │                          │
│                                                              │ ONLINE              ● 2  │
│ ● thinhphoenix  15:23                                        │ ● alice (you)            │
│   hi there                                                   │ ● thinhphoenix           │
│                                                              │                          │
│ ⠋ thinhphoenix đang nhập                                     │ TRACKER                  │
│ ╭──────────────────────────────────────────────────────────╮ │ bittorrent 8/12 · 1 remote│
│ │ › Message #general                                       │ │ ~/.lazychat/lazychat.db  │
│ │ enter send · shift+enter newline      ctrl+p commands    │ │ sqlite · 12 messages     │
│ ╰──────────────────────────────────────────────────────────╯ │                          │
└──────────────────────────────────────────────────────────────┴──────────────────────────┘
```

## Quick start

Requirements: [Bun](https://bun.sh) 1.3.14 or newer. Tested on Windows with Bun 1.4.3.

Install the npm package [`@thinhphoenix/lazychat`](https://www.npmjs.com/package/@thinhphoenix/lazychat) globally with Bun (Bun's global bin folder must be on PATH):

```bash
bun add -g @thinhphoenix/lazychat
```

Then, from any terminal, in any folder:

```bash
lazychat
```

Or run it straight from this repo while developing:

```bash
cd chattui # this project folder
bun install
bun link    # registers the global `lazychat` command pointing at this folder
bun run src/index.tsx      # or: bun run dev (watch mode)
```

`bun link` is already done on this machine, so typing `lazychat` opens the chat immediately. If you move the project folder, run `bun link` again.

### Updating

```bash
lazychat update --check   # ask npm whether a newer version exists
lazychat update           # install the latest version globally
```

`lazychat update` reads the `latest` dist-tag of `@thinhphoenix/lazychat` from the npm registry and, when it is newer than the running version, installs it with `bun add -g @thinhphoenix/lazychat@<version>`. On Windows the running `lazychat.exe` launcher cannot overwrite itself, so if the direct install fails the command schedules a hidden background install that finishes a moment after the process exits; start `lazychat` again to use the new version. `--check` never installs anything. Running `lazychat --version` prints the current version.

### Your name, automatically

- On the first launch, lazychat uses your lowercased OS username (for example `ThinhPhoenix` on Windows becomes `thinhphoenix`) and saves it as the default. You land directly in `#general`.
- If that name is already online in another running session, a plain `lazychat` automatically becomes `name-2` (then `name-3`, ...) for that session only. The saved default is not changed.
- To pick your own name, use `/nick <name>` inside the app, or start with `lazychat --name alice` for a session-only name.
- To chat with two differently named sessions on this machine:

```bash
lazychat --name alice
lazychat --name bob
```

## What it does

- **One room, no room codes.** The room is always `#general`.
- **Zero-config launch.** `lazychat` goes straight into the chat. Built-in public trackers and an automatic display name mean there is nothing to configure before typing.
- **Local SQLite storage.** Messages, the saved default name, and local presence live in `~/.lazychat/lazychat.db` (SQLite via Bun's built-in `bun:sqlite`, WAL mode + 5 s busy timeout). Several OS processes can open and write the file at once, so running `lazychat` in multiple terminals just works. Override with `--db <path>` or `LAZYCHAT_DB`.
- **Multi-session sync on one machine.** Any number of terminals share the SQLite file. New messages, online names and typing state update every ~160 ms.
- **Typing indicator.** When another session is typing, a **six-dot Braille spinner** (`⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏`, 10 frames, six-dot cell U+2800–U+283F — never eight-dot glyphs like `⣾`) appears **inside the chat transcript** right after the newest message, not in a bar under the chat, with `thinhphoenix đang nhập`. It scrolls with the conversation, and stops as soon as that session sends, clears the draft, or its 2.4 s typing lease expires.
- **BitTorrent tracker presence, built in.** Public trackers from trackerslist are enabled by default to discover sessions on other machines and show their online/typing state. No file or flag is needed; override or disable later only if you want to. See [BitTorrent presence](#bittorrent-presence).
- **Newest messages load first.** The initial load is only the newest page of 30 messages. Scrolling to the top fetches the next older page while keeping your reading position anchored. On very tall terminals lazychat fills the viewport with older pages only if the newest page does not fill it.
- **Markdown messages.** Bold, lists, quotes, links, inline code, and fenced code blocks with syntax highlighting.
- **Clickable links.** URLs and `[named links](https://...)` in messages are underlined. Left-click one in the transcript and lazychat opens it with your default browser/mail handler (`http`, `https`, `mailto`; bare `www.` gets `https://`). Unsafe schemes like `javascript:` or `file:` are refused. Clicking the transcript never steals focus from the composer.
- **Self-update.** `lazychat update` compares the local version with npm's `latest` and installs the newer release globally; `lazychat update --check` only reports whether an update exists.
- **opencode-style UI.** Dark palette (`#0a0a0a` canvas, `#141414` sidebar, peach `#fab283` accent), right-hand status sidebar on wide terminals (≥104 cols), centered rounded dialogs with a dimmed backdrop, command palette, and status toasts. The app version (`v1.0.0`) is shown in the header on every width, in the sidebar footer, in the Help dialog, and via `lazychat --version`.
- **Resilient terminal handling.** The sidebar hides on narrower terminals, and a friendly "Terminal too small" screen appears below 50×20.

## Keyboard

| Key | Action |
| --- | --- |
| `Enter` | Send the message (or run a `/command`) |
| `Shift+Enter` | Insert a new line |
| `Alt+Enter` / `Ctrl+Enter` / `Ctrl+J` | Insert a new line when `Shift+Enter` is not distinguishable |
| `Up` / `Down` (empty composer) | Recall previously sent messages in this session |
| `Ctrl+P` | Open the command palette |
| `PageUp` / `PageDown` | Scroll the transcript; reaching the top loads older messages |
| `Esc` | Close a dialog, or clear the current draft |
| `Ctrl+C` | Leave the room and quit |
| Left click on a link | Open it in your default browser / mail app |

`Shift+Enter` needs a terminal that reports modified Enter keys (Kitty keyboard protocol, enabled by OpenTUI when supported). Windows Terminal, WezTerm, Kitty, foot, Ghostty and similar modern terminals work; in older terminals use `Ctrl+J` or `Alt+Enter`.

Inside the clear-room dialog: `←`/`→` or `Tab` chooses, `Enter` confirms the selected button (`Cancel` is selected first), `y` confirms clearing, `Esc`/`n` cancels.

## Commands

| Command | Description |
| --- | --- |
| `/help` | Show commands and shortcuts |
| `/nick <name>` | Change your display name, saved default, and past messages authored by you. Refuses a name that is online in another session. |
| `/nick` | Open the display-name dialog |
| `/clear` | Open the confirmation dialog to delete every message in `#general` for all sessions. A system note (`Room cleared by <name>`) remains. |
| `/export [path]` | Export the **entire** conversation from SQLite as Markdown. Default: `./lazychat-export-<timestamp>.md`. A directory path writes the default filename inside it. |
| `/quit`, `/exit` | Leave and exit |

`Ctrl+P` opens the same actions as a palette: Change display name, Export conversation, Clear room, Help, Quit.

## BitTorrent presence

SQLite stays the source of truth for messages. BitTorrent trackers are used only as a **local tracker for sessions**: who is online and who is typing.

### Built in — nothing to add

`lazychat` ships with public trackers from [ngosang/trackerslist](https://github.com/ngosang/trackerslist) (`trackers_best`). They are announced automatically on every launch, alongside the local SQLite presence tracker. The sidebar shows the live state, for example `bittorrent 8/12 · 1 remote`, or `bittorrent searching · 12 trackers` while the first announces are in flight. You never need to create a file or pass a flag.

The built-in URLs are kept in the visible [`trackers.txt`](./trackers.txt) file at the project root (with comments explaining the format), loaded once at startup. For reference, they are:

```text
udp://tracker.opentrackr.org:1337/announce
udp://open.stealth.si:80/announce
udp://tracker.torrent.eu.org:451/announce
udp://exodus.desync.com:6969/announce
udp://tracker.qu.ax:6969/announce
udp://tracker.theoks.net:6969/announce
udp://tracker-udp.gbitt.info:80/announce
udp://tracker.corpscorp.online:80/announce
udp://tracker.startwork.cv:1337/announce
udp://tracker.bittor.pw:1337/announce
http://tracker.dler.com:6969/announce
https://tracker.aburaya.live:443/announce
```

### Overrides (optional)

Only if you want different trackers or want to stay offline:

```bash
lazychat --tracker udp://tracker.opentrackr.org:1337/announce   # repeatable; replaces built-ins
lazychat --trackers /path/to/trackers.txt                      # replaces built-ins
LAZYCHAT_TRACKERS="udp://a.example:80/announce,https://b.example/announce" lazychat
lazychat --no-tracker                                          # no network at all; local SQLite presence only
```

A default override file at `~/.lazychat/trackers.txt` is also read if present: one `udp://`, `http://` or `https://` URL per line (up to 30; blank lines and `#` comments are ignored). If the file is missing or empty, the built-in list is used. Priority: `--no-tracker` > `--tracker` > `LAZYCHAT_TRACKERS` > file > built-ins.

### How it works

- The single room maps to a deterministic 20-byte BitTorrent info hash: `sha1("lazychat/room/general/<swarm>")`. The default swarm is `v1`; use `--swarm <key>` or `LAZYCHAT_SWARM` to isolate a private swarm. Sessions only see peers that announce the same info hash to the same tracker.
- Every instance opens one UDP socket and reuses it for tracker announces **and** peer presence.
- Tracker support: BEP 15 UDP trackers (`connect` + `announce`, compact IPv4 peer lists) and HTTP/HTTPS trackers (bencoded response, compact and dictionary peer lists). Trackers are announced in parallel; dead ones are retried every 60 s, live ones follow the tracker's interval (clamped to 60–1800 s). A `stopped` announce is sent on clean exit.
- A newly announced peer receives `CTP1` hello datagrams on its UDP port. Sessions answer with their name, instance id, and remaining typing lease. Presence heartbeats repeat every 2 s; peers expire after 7 s without a packet. No message body, message ID, or transcript is ever sent to trackers or peers.
- Local SQLite presence and BitTorrent presence are merged by instance id, so a local session seen through both paths appears once.
- The sidebar shows `bittorrent off · local only` only when trackers are disabled (`--no-tracker` or no valid trackers).

Privacy notes: because built-in public trackers are on by default, launching `lazychat` normally announces the room's info hash and your IP/UDP port to those public trackers and to other lazychat sessions in the same swarm. The default swarm (`v1`) is shared, so any two lazychat instances using the same trackers can discover each other. Use `--swarm` for a private namespace, or `--no-tracker` for a completely offline local-only session. Messages are stored only in your local SQLite file; cross-machine sessions exchange only presence/typing, not chat history.

## CLI reference

```text
lazychat [options]
lazychat update [--check]

  -n, --name <name>     Use a display name for this session only
      --db <path>       Use a specific SQLite database file
      --tracker <url>   Use this BitTorrent tracker (repeatable); replaces built-ins
      --trackers <file> Read tracker URLs from a file; replaces built-ins
      --no-tracker      Disable built-in BitTorrent presence; local SQLite only
      --swarm <key>     Namespace the room's tracker swarm (default: v1)
      --check           With update: only check npm, do not install
  -h, --help            Show help
  -v, --version         Show version

UPDATE
  lazychat update           Install the latest @thinhphoenix/lazychat from npm
  lazychat update --check   Only report whether a newer version exists

Environment:
  LAZYCHAT_NAME         Default per-session display name
  LAZYCHAT_DB           Database path (default: ~/.lazychat/lazychat.db)
  LAZYCHAT_TRACKERS     Separated tracker URLs; replaces the built-in list
  LAZYCHAT_SWARM        Same as --swarm
```

`--name` / `LAZYCHAT_NAME` take precedence over the saved default and are never written back to it. A plain `lazychat` with a free default enters as that default; if it is busy, the session gets a numeric suffix.

## Storage

Default database: `~/.lazychat/lazychat.db` (plus SQLite `-wal` / `-shm` sidecar files while running).

| Table | Purpose |
| --- | --- |
| `meta` | `room_name`, `room_version` (bumped on new messages and renames), `room_epoch` (bumped on clear so sessions drop cached pages), `default_name`, `schema_version` |
| `messages` | `id`, `author`, `body`, `kind` (`user`/`system`), `created_at` (Unix ms). One implicit room; auto-increment id defines order. |
| `presence` | Local session tracker: `instance_id`, `name`, `pid`, `started_at`, `last_seen`, `typing_until` |

Why `room_epoch`: clients keep a sliding window of loaded messages. A clear resets ids and inserts the system note; the epoch mismatch tells other sessions to discard cached pages and reload the newest page. Renames bump `room_version` so other sessions reload authors.

## Architecture

```
trackers.txt           Built-in BitTorrent tracker URL list (loaded at startup)
src/
  index.tsx            CLI entry: args, DB, bootstrap, OpenTUI renderer, shutdown
  app.tsx              React state: paging, polling, typing, commands, dialogs, keyboard
  db.ts                SQLite layer (bun:sqlite built-in, WAL): messages, pages, meta, presence, rename, clear
  tracker.ts           Local SQLite tracker: presence heartbeats + throttled typing leases
  bt-presence.ts       Built-in/public BitTorrent trackers (HTTP/UDP), bencode, UDP peer presence
  bootstrap.ts         Zero-setup naming (OS name, busy-name suffix) + newest-page snapshot
  export.ts            Markdown transcript export
  open-url.ts          Link validation + opening http/https/mailto in the OS handler
  update.ts            `lazychat update`: npm registry check, semver, global install
  cli.ts               Argument parsing, help/version text
  format.ts            Names, timestamps, paths, peer grouping, status-line fitting
  theme.ts             Palette, syntax highlighting, spinner frames, layout constants
  components/
    Sidebar.tsx        Right-hand room/online/tracker/storage sidebar
    Transcript.tsx     Scrollbox transcript, markdown message items, empty state, older-page indicator
    Composer.tsx       Rounded textarea composer, key bindings, hint row
    Modals.tsx         Help, command palette, display name, clear confirmation
tests/
  fixtures/hold-db.ts  Child process that keeps a second connection open for the lock regression test
  db.test.ts           Paging, rename, clear/epoch, presence SQL, default name, cross-process access
  tracker.test.ts      Local presence/typing leases, zero-setup naming, suffix collisions, formatting
  bt-presence.test.ts  Built-in fallback/config, bencode, HTTP/UDP protocol, peer presence integration
  cli-export.test.ts   CLI parsing (incl. update), link-open safety and Markdown export
  update.test.ts       Semver comparison, npm registry lookup, update/--check and Windows fallback
  app.test.tsx         End-to-end TUI flows with OpenTUI's headless test renderer (incl. link clicks)
```

Sync loop timing:

- `POLL_INTERVAL_MS = 160` — read room info + presence from SQLite, update UI only when something changed.
- `HEARTBEAT_INTERVAL_MS = 1000` — refresh local presence; stale sessions expire after `PRESENCE_TTL_MS = 6500`.
- `TYPING_TTL_MS = 2400`, writing throttled to once per 250 ms per session; sending clears it immediately.
- `MESSAGE_PAGE_SIZE = 30` — initial newest page and each older page; one extra row is read to know whether more history exists.

Shutdown order: stop BitTorrent presence (bye datagrams + tracker `stopped` announces, bounded by a short timeout), leave local presence, destroy renderer, close SQLite. `Ctrl+C` and `/quit` both go through this path.

## Development

```bash
bun run typecheck   # tsc --noEmit
bun test            # 63 tests across 6 files
bun run src/index.tsx --help
```

`bunfig.toml` raises the per-test timeout to 20 s because several end-to-end TUI flows depend on real timers (SQLite polling, UDP presence, renderer frames). Tests use OpenTUI's headless test renderer (`@opentui/react/test-utils`) with temporary SQLite files, a local fake HTTP tracker and a local fake UDP tracker. No public network access is needed for the test suite. `tests/db.test.ts` spawns a real child process that keeps the database open while the parent and a third connection write, guarding against cross-process lock regressions. A manual smoke test against public UDP/HTTP/HTTPS trackers from trackerslist is how the built-in list was validated.

## Known limits / notes

- Exactly one room (`#general`) by design; there is no room list, joining flow, or server to connect to.
- Messages are local to the machine's SQLite file. BitTorrent presence syncs who is online/typing across sessions, not chat history. Two machines with separate databases will see each other's presence but not each other's messages.
- Built-in public trackers can be slow, rate-limited, or unreachable; NAT/firewalls may block direct presence datagrams even when tracker announces succeed. Use a tracker you trust via `--tracker`, or `--no-tracker`.
- UDP trackers are IPv4-only in this implementation (the UDP socket is `udp4`).
- Multi-process access uses Bun's built-in `bun:sqlite` with WAL + busy timeout. Two Turso drivers were tried and dropped: `@tursodatabase/database` 0.8.x locked the file exclusively across processes on Windows (second terminal got `Locking error: Failed locking file`), and `@libsql/client`'s native addon crashed Bun intermittently when loaded alongside OpenTUI. The SQLite file stays in the standard format at `~/.lazychat/lazychat.db`.
- Minimum terminal size is 50×20. The sidebar needs at least 104 columns.
- Markdown is rendered by OpenTUI. Links are clickable and open in the OS default browser/mail app; images, attachments, and in-terminal web views are not supported.
- The project folder is still named `chattui`; the package, command, database, env vars, and UI are all `lazychat`.
