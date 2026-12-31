import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import type { KeyEvent, ScrollBoxRenderable, TextareaRenderable } from "@opentui/core";
import type { AppBootstrap } from "./bootstrap.ts";
import { ROOM_NAME, type ChatDatabase, type ChatMessage, type RoomInfo } from "./db.ts";
import { exportConversation } from "./export.ts";
import { normalizeOpenableUrl, openExternalUrl } from "./open-url.ts";
import {
  fitStatusLine,
  formatErrors,
  normalizeDisplayName,
  shortOutputPath,
  truncateText,
} from "./format.ts";
import {
  HEARTBEAT_INTERVAL_MS,
  LocalTracker,
  POLL_INTERVAL_MS,
  TYPING_TTL_MS,
  type TrackerPeer,
} from "./tracker.ts";
import {
  BitTorrentPresence,
  EMPTY_BT_SNAPSHOT,
  type BtConfig,
  type BtPeer,
  type BtSnapshot,
} from "./bt-presence.ts";
import {
  APP_VERSION,
  createSyntaxStyle,
  MIN_TERMINAL_HEIGHT,
  MIN_TERMINAL_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_WIDTH,
  SPINNER_FRAMES,
  theme,
} from "./theme.ts";
import { Composer } from "./components/Composer.tsx";
import {
  ConfirmClearModal,
  HelpModal,
  NicknameModal,
  PALETTE_COMMANDS,
  PaletteModal,
  type PaletteCommandId,
} from "./components/Modals.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { Transcript } from "./components/Transcript.tsx";

type ToastTone = "info" | "success" | "error";

interface Toast {
  id: number;
  text: string;
  tone: ToastTone;
}

type Overlay =
  | { type: "none" }
  | { type: "help" }
  | { type: "palette"; index: number }
  | { type: "nick"; error: string | null }
  | { type: "clear"; selected: 0 | 1 };

interface SessionState {
  name: string;
  tracker: LocalTracker;
}

export interface AppProps {
  db: ChatDatabase;
  bootstrap: AppBootstrap;
  onExit: (code?: number) => void;
  /** BitTorrent trackers for cross-machine presence sync. Omit or leave empty for local-only. */
  btConfig?: BtConfig;
  /** Injectable link opener for tests; defaults to the OS browser/mail handler. */
  onOpenUrl?: (url: string) => void | Promise<void>;
}

function uniqueNames(names: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const key = name.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(name);
  }
  return result;
}

function selfPeer(tracker: LocalTracker, name: string): TrackerPeer {
  const now = Date.now();
  return {
    instanceId: tracker.instanceId,
    name,
    pid: tracker.pid,
    startedAt: tracker.startedAt,
    lastSeen: now,
    typingUntil: 0,
  };
}

function samePeers(a: readonly TrackerPeer[], b: readonly TrackerPeer[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.instanceId !== right.instanceId ||
      left.name !== right.name ||
      left.startedAt !== right.startedAt
    ) {
      return false;
    }
  }
  return true;
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function toastToneColor(tone: ToastTone): string {
  if (tone === "error") return theme.error;
  if (tone === "success") return theme.success;
  return theme.textMuted;
}

export function App({ db, bootstrap, onExit, btConfig, onOpenUrl }: AppProps) {
  const renderer = useRenderer();
  const syntaxStyle = useMemo(() => createSyntaxStyle(renderer), [renderer]);
  useEffect(() => {
    return () => syntaxStyle.destroy();
  }, [syntaxStyle]);

  const { width, height } = useTerminalDimensions();

  const [session, setSession] = useState<SessionState>(() => ({
    name: bootstrap.name,
    tracker: bootstrap.tracker,
  }));
  const [messages, setMessages] = useState<ChatMessage[]>(bootstrap.messages);
  const [totalCount, setTotalCount] = useState(bootstrap.totalCount);
  const [hasOlder, setHasOlder] = useState(bootstrap.hasOlder);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [peers, setPeers] = useState<TrackerPeer[]>(() => [
    selfPeer(bootstrap.tracker, bootstrap.name),
  ]);
  const [typers, setTypers] = useState<string[]>([]);
  const [btSnapshot, setBtSnapshot] = useState<BtSnapshot>(EMPTY_BT_SNAPSHOT);
  const [overlay, setOverlay] = useState<Overlay>({ type: "none" });
  const [toast, setToast] = useState<Toast | null>(null);
  const [spinnerFrame, setSpinnerFrame] = useState(0);

  // Room sync refs. Messages are kept as a sliding window: the newest page
  // loads first, and older pages are prepended only when the user scrolls up.
  const versionRef = useRef(bootstrap.roomVersion);
  const epochRef = useRef(bootstrap.roomEpoch);
  const countRef = useRef(bootstrap.totalCount);
  const lastIdRef = useRef(bootstrap.messages.at(-1)?.id ?? 0);
  const oldestIdRef = useRef(bootstrap.messages[0]?.id ?? 0);
  const hasOlderRef = useRef(bootstrap.hasOlder);
  const loadingOlderRef = useRef(false);
  const loadSeqRef = useRef(0);

  const sessionRef = useRef<SessionState>({
    name: bootstrap.name,
    tracker: bootstrap.tracker,
  });
  sessionRef.current = session;

  const quittingRef = useRef(false);
  const nickBusyRef = useRef(false);
  const typingRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastSeqRef = useRef(0);
  const textareaRef = useRef<TextareaRenderable | null>(null);
  const scrollRef = useRef<ScrollBoxRenderable | null>(null);
  const pendingAnchorRef = useRef<{ scrollTop: number; scrollHeight: number } | null>(null);
  const pendingBottomRef = useRef(false);
  const bottomRequestRef = useRef(0);
  const historyRef = useRef<string[]>([]);
  const historyIndexRef = useRef<number | null>(null);
  const btPresenceRef = useRef<BitTorrentPresence | null>(null);

  const showSidebar = width >= SIDEBAR_MIN_WIDTH;
  const mainWidth = Math.max(1, width - (showSidebar ? SIDEBAR_WIDTH : 0));
  const tooSmall = width < MIN_TERMINAL_WIDTH || height < MIN_TERMINAL_HEIGHT;

  // Merge the local SQLite tracker with BitTorrent-discovered sessions. Local
  // rows win when the same instance shows up through both channels.
  const localInstanceIds = new Set(peers.map((peer) => peer.instanceId));
  const remotePeers: BtPeer[] = btSnapshot.peers.filter(
    (peer) => !localInstanceIds.has(peer.instanceId),
  );
  const mergedPeers: TrackerPeer[] = [
    ...peers,
    ...remotePeers.map<TrackerPeer>((peer) => ({
      instanceId: peer.instanceId,
      name: peer.name,
      pid: 0,
      startedAt: peer.firstSeen,
      lastSeen: peer.lastSeen,
      typingUntil: peer.typingUntil,
    })),
  ];
  const remoteTypers = btSnapshot.typers
    .filter((typer) => !localInstanceIds.has(typer.instanceId))
    .map((typer) => typer.name);
  const allTypers = uniqueNames([...typers, ...remoteTypers]);
  const hasTypers = allTypers.length > 0;

  const btTrackers = btConfig?.trackers ?? [];
  const btEnabled = btTrackers.length > 0;
  const btKey = `${btConfig?.swarm ?? "v1"}|${btTrackers.join(" ")}`;
  const btTrackersOk = btSnapshot.trackers.filter((tracker) => tracker.ok).length;
  const btRemoteCount = remotePeers.length;
  const syncLine = !btEnabled
    ? "bittorrent off · local only"
    : btTrackersOk === 0
      ? `bittorrent searching · ${btTrackers.length} trackers`
      : `bittorrent ${btTrackersOk}/${btTrackers.length} · ${btRemoteCount} remote`;
  const syncTone = !btEnabled
    ? theme.textFaint
    : btTrackersOk > 0
      ? theme.success
      : theme.textMuted;

  // -------------------------------------------------------------------------
  // Toasts + spinner animation
  // -------------------------------------------------------------------------

  const showToast = useCallback((text: string, tone: ToastTone = "info"): void => {
    const id = ++toastSeqRef.current;
    setToast({ id, text, tone });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToast((current) => (current?.id === id ? null : current));
    }, 3600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!hasTypers) {
      setSpinnerFrame(0);
      return;
    }
    const timer = setInterval(() => {
      setSpinnerFrame((frame) => (frame + 1) % SPINNER_FRAMES.length);
    }, 85);
    return () => clearInterval(timer);
  }, [hasTypers]);

  // -------------------------------------------------------------------------
  // Room sync: newest page first, incremental new messages, lazy older pages
  // -------------------------------------------------------------------------

  const resetToLatest = useCallback(async (): Promise<void> => {
    const snapshot = await db.getSnapshot();
    loadSeqRef.current += 1;
    versionRef.current = snapshot.version;
    epochRef.current = snapshot.epoch;
    countRef.current = snapshot.total;
    lastIdRef.current = snapshot.messages.at(-1)?.id ?? 0;
    oldestIdRef.current = snapshot.messages[0]?.id ?? 0;
    hasOlderRef.current = snapshot.hasOlder;
    loadingOlderRef.current = false;
    pendingAnchorRef.current = null;
    setMessages(snapshot.messages);
    setTotalCount(snapshot.total);
    setHasOlder(snapshot.hasOlder);
    setLoadingOlder(false);
  }, [db]);

  const applyRoomInfo = useCallback(
    async (info: RoomInfo, forceReset = false): Promise<void> => {
      const resetNeeded =
        forceReset ||
        info.epoch !== epochRef.current ||
        info.count < countRef.current ||
        info.maxId < lastIdRef.current;

      if (resetNeeded) {
        await resetToLatest();
        return;
      }

      if (info.version === versionRef.current) {
        if (info.count !== countRef.current) {
          countRef.current = info.count;
          setTotalCount(info.count);
        }
        return;
      }

      const lastKnown = lastIdRef.current;

      // The room was empty when this session loaded and has just received its
      // first messages: start with a newest page, not the entire history.
      if (lastKnown === 0) {
        const page = await db.getMessagePage(null);
        if (info.epoch !== epochRef.current) {
          await resetToLatest();
          return;
        }
        versionRef.current = info.version;
        countRef.current = info.count;
        lastIdRef.current = page.messages.at(-1)?.id ?? 0;
        oldestIdRef.current = page.messages[0]?.id ?? 0;
        hasOlderRef.current = page.hasOlder;
        setMessages(page.messages);
        setHasOlder(page.hasOlder);
        setTotalCount(info.count);
        return;
      }

      const fresh = await db.getMessagesAfter(lastKnown);
      // A clear resets ids below lastKnown; fall back to a full newest-page reload.
      if (fresh.some((message) => message.id <= lastKnown)) {
        await resetToLatest();
        return;
      }

      versionRef.current = info.version;
      countRef.current = info.count;
      setTotalCount(info.count);
      if (fresh.length > 0) {
        lastIdRef.current = fresh[fresh.length - 1]!.id;
        setMessages((previous) => {
          const lastInView = previous.length > 0 ? previous[previous.length - 1]!.id : 0;
          const additions = fresh.filter((message) => message.id > lastInView);
          return additions.length > 0 ? [...previous, ...additions] : previous;
        });
      }
    },
    [db, resetToLatest],
  );

  const syncRoom = useCallback(
    async (forceReset = false): Promise<void> => {
      const info = await db.getRoomInfo();
      await applyRoomInfo(info, forceReset);
    },
    [applyRoomInfo],
  );

  /** Fetch the next older page and prepend it without moving the viewport. */
  const loadOlder = useCallback(async (): Promise<void> => {
    if (loadingOlderRef.current || !hasOlderRef.current) return;
    const before = oldestIdRef.current;
    if (before <= 0) {
      hasOlderRef.current = false;
      setHasOlder(false);
      return;
    }

    const epochAtStart = epochRef.current;
    const token = ++loadSeqRef.current;
    loadingOlderRef.current = true;
    setLoadingOlder(true);

    try {
      const page = await db.getMessagePage(before);
      if (token !== loadSeqRef.current || epochRef.current !== epochAtStart) return;

      if (page.messages.length === 0) {
        hasOlderRef.current = false;
        setHasOlder(false);
        return;
      }

      const currentOldest = oldestIdRef.current;
      const prefix = page.messages.filter((message) => message.id < currentOldest);
      hasOlderRef.current = page.hasOlder;
      setHasOlder(page.hasOlder);
      if (prefix.length === 0) return;

      const scrollBox = scrollRef.current;
      if (scrollBox) {
        pendingAnchorRef.current = {
          scrollTop: scrollBox.scrollTop,
          scrollHeight: scrollBox.scrollHeight,
        };
      }
      oldestIdRef.current = prefix[0]!.id;
      setMessages((previous) => {
        const existing = new Set(previous.map((message) => message.id));
        const additions = prefix.filter((message) => !existing.has(message.id));
        return additions.length > 0 ? [...additions, ...previous] : previous;
      });
    } catch {
      // Keep hasOlder true so the next scroll gesture retries.
    } finally {
      if (token === loadSeqRef.current) {
        loadingOlderRef.current = false;
        setLoadingOlder(false);
      }
    }
  }, [db]);

  const handleScrollChange = useCallback(
    (position: number): void => {
      if (!sessionRef.current) return;
      if (position <= 2) void loadOlder();
    },
    [loadOlder],
  );

  // Keep the reading position stable when older messages are prepended.
  useLayoutEffect(() => {
    const scrollBox = scrollRef.current;
    const anchor = pendingAnchorRef.current;
    if (anchor && scrollBox) {
      pendingAnchorRef.current = null;
      scrollBox.afterLayout(() => {
        const delta = scrollBox.scrollHeight - anchor.scrollHeight;
        if (delta > 0) {
          scrollBox.scrollTo({ x: 0, y: anchor.scrollTop + delta });
        }
      });
    }
    if (pendingBottomRef.current && scrollBox) {
      pendingBottomRef.current = false;
      scrollBox.afterLayout(() => scrollBox.scrollTo(Number.POSITIVE_INFINITY));
    }
  }, [messages]);

  // If the newest page is shorter than the viewport, there is nothing to
  // scroll yet. Fill the screen with older pages until a scrollbar exists.
  useEffect(() => {
    if (messages.length === 0) return;
    const scrollBox = scrollRef.current;
    if (!scrollBox) return;
    scrollBox.afterLayout(() => {
      if (
        hasOlderRef.current &&
        !loadingOlderRef.current &&
        scrollBox.scrollHeight <= scrollBox.viewport.height + 1
      ) {
        void loadOlder();
      }
    });
  }, [messages.length, loadOlder]);

  const scrollToBottom = useCallback((): void => {
    pendingBottomRef.current = true;
    const token = ++bottomRequestRef.current;
    setTimeout(() => {
      if (bottomRequestRef.current === token) pendingBottomRef.current = false;
    }, 400);
    const scrollBox = scrollRef.current;
    if (scrollBox) {
      scrollBox.scrollTo(Number.POSITIVE_INFINITY);
      scrollBox.afterLayout(() => scrollBox.scrollTo(Number.POSITIVE_INFINITY));
    }
  }, []);

  // -------------------------------------------------------------------------
  // Local tracker polling: new messages, presence, typing leases
  // -------------------------------------------------------------------------

  const tracker = session.tracker;

  useEffect(() => {
    if (!tracker) return;

    let cancelled = false;
    let polling = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const pollOnce = async (): Promise<void> => {
      if (cancelled || polling) return;
      polling = true;
      try {
        const now = Date.now();
        const [info, presence] = await Promise.all([db.getRoomInfo(), tracker.poll(now)]);
        if (cancelled) return;
        await applyRoomInfo(info);
        if (cancelled) return;
        setPeers((previous) => (samePeers(previous, presence.peers) ? previous : presence.peers));
        setTypers((previous) => (sameStrings(previous, presence.typers) ? previous : presence.typers));
      } catch {
        // Transient SQLite busy errors are expected now and then; retry next tick.
      } finally {
        polling = false;
        if (!cancelled) {
          timer = setTimeout(() => void pollOnce(), POLL_INTERVAL_MS);
        }
      }
    };

    void pollOnce();
    const heartbeat = setInterval(() => {
      void tracker.heartbeat().catch(() => {});
    }, HEARTBEAT_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      clearInterval(heartbeat);
    };
  }, [applyRoomInfo, db, tracker]);

  // Leave the tracker as soon as this session unmounts.
  useEffect(() => {
    if (!tracker) return;
    return () => {
      void tracker.leave().catch(() => {});
    };
  }, [tracker]);

  // BitTorrent presence: announce the single room to user-configured trackers
  // and exchange online/typing state with discovered peers. SQLite messages
  // stay local; this only syncs who is here.
  useEffect(() => {
    if (!tracker || !btConfig || btConfig.trackers.length === 0) {
      setBtSnapshot(EMPTY_BT_SNAPSHOT);
      return;
    }

    let cancelled = false;
    const presence = new BitTorrentPresence({
      trackers: btConfig.trackers,
      swarm: btConfig.swarm,
      instanceId: tracker.instanceId,
      name: tracker.name,
      onUpdate: (snapshot) => {
        if (!cancelled) setBtSnapshot(snapshot);
      },
    });
    btPresenceRef.current = presence;
    setBtSnapshot(EMPTY_BT_SNAPSHOT);
    void presence.start().catch(() => {});

    return () => {
      cancelled = true;
      if (btPresenceRef.current === presence) btPresenceRef.current = null;
      void presence.stop().catch(() => {});
    };
    // btKey captures the tracker list and swarm; tracker is stable for a session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracker, btKey]);

  // Give the textarea focus whenever a dialog closes or the name changes.
  useEffect(() => {
    if (overlay.type === "none") {
      textareaRef.current?.focus();
    }
  }, [overlay.type, session]);

  // -------------------------------------------------------------------------
  // Quit, typing, draft helpers
  // -------------------------------------------------------------------------

  const requestQuit = useCallback((): void => {
    if (quittingRef.current) return;
    quittingRef.current = true;
    void (async () => {
      try {
        await btPresenceRef.current?.stop();
      } catch {
        // Best effort: presence vanishes with the process.
      }
      try {
        await sessionRef.current?.tracker.leave();
      } catch {
        // Best effort: stale rows expire after the tracker TTL anyway.
      }
      onExit(0);
    })();
  }, [onExit]);

  const stopLocalTyping = (force = false): void => {
    const current = sessionRef.current;
    if (!current) return;
    if (!force && !typingRef.current) return;
    const wasTyping = typingRef.current || force;
    typingRef.current = false;
    void current.tracker.stopTyping().catch(() => {});
    if (wasTyping) btPresenceRef.current?.setTyping(0);
  };

  const handleDraftChange = (): void => {
    const current = sessionRef.current;
    if (!current) return;
    const text = textareaRef.current?.plainText ?? "";
    const trimmed = text.trim();
    const shouldType = trimmed.length > 0 && !text.trimStart().startsWith("/");
    if (shouldType) {
      typingRef.current = true;
      void current.tracker.typing().catch(() => {});
      btPresenceRef.current?.setTyping(Date.now() + TYPING_TTL_MS);
    } else {
      stopLocalTyping();
    }
  };

  const clearDraft = useCallback((): void => {
    const textarea = textareaRef.current;
    if (textarea) textarea.editBuffer.setText("");
    historyIndexRef.current = null;
  }, []);

  const pushHistory = useCallback((body: string): void => {
    const history = historyRef.current;
    if (history[history.length - 1] !== body) history.push(body);
    if (history.length > 100) history.splice(0, history.length - 100);
    historyIndexRef.current = null;
  }, []);

  const handleComposerKeyDown = (key: KeyEvent): void => {
    if (key.shift || key.ctrl || key.meta || key.option) return;
    const textarea = textareaRef.current;
    if (!textarea) return;

    if (key.name === "up") {
      const history = historyRef.current;
      if (history.length === 0) return;
      const index = historyIndexRef.current;
      if (index === null) {
        if (textarea.plainText.length > 0) return;
        historyIndexRef.current = history.length - 1;
        textarea.editBuffer.setText(history[history.length - 1] ?? "");
      } else if (index > 0) {
        historyIndexRef.current = index - 1;
        textarea.editBuffer.setText(history[index - 1] ?? "");
      }
      key.preventDefault();
      key.stopPropagation();
      handleDraftChange();
      return;
    }

    if (key.name === "down") {
      const index = historyIndexRef.current;
      if (index === null) return;
      const history = historyRef.current;
      if (index < history.length - 1) {
        historyIndexRef.current = index + 1;
        textarea.editBuffer.setText(history[index + 1] ?? "");
      } else {
        historyIndexRef.current = null;
        textarea.editBuffer.setText("");
      }
      key.preventDefault();
      key.stopPropagation();
      handleDraftChange();
    }
  };

  // -------------------------------------------------------------------------
  // Commands and dialogs
  // -------------------------------------------------------------------------

  const openOverlay = (next: Overlay): void => {
    stopLocalTyping(true);
    setOverlay(next);
  };

  const closeOverlay = (): void => {
    setOverlay({ type: "none" });
  };

  const exportNow = async (target?: string): Promise<boolean> => {
    try {
      // Export reads every message, not just the pages currently on screen.
      const allMessages = await db.getMessages();
      const result = await exportConversation(allMessages, { target });
      const noun = result.count === 1 ? "message" : "messages";
      showToast(`Exported ${result.count} ${noun} → ${shortOutputPath(result.path)}`, "success");
      return true;
    } catch (error) {
      showToast(`Export failed: ${formatErrors(error)}`, "error");
      return false;
    }
  };

  // Mouse clicks in the transcript must not permanently steal keyboard focus
  // from the composer; refocus it once the current click event has finished.
  const scheduleComposerFocus = useCallback((): void => {
    setTimeout(() => {
      textareaRef.current?.focus();
    }, 0);
  }, []);

  /** Called when a markdown link in a message is clicked. */
  const handleOpenLink = useCallback(
    (rawUrl: string): void => {
      scheduleComposerFocus();
      const url = normalizeOpenableUrl(rawUrl);
      if (!url) {
        showToast("Only http, https and mailto links can be opened", "error");
        return;
      }
      try {
        if (onOpenUrl) {
          void Promise.resolve(onOpenUrl(url)).catch((error: unknown) => {
            showToast(`Could not open link: ${formatErrors(error)}`, "error");
          });
        } else {
          openExternalUrl(url);
        }
      } catch (error) {
        showToast(`Could not open link: ${formatErrors(error)}`, "error");
      }
    },
    [onOpenUrl, scheduleComposerFocus, showToast],
  );

  /** Returns null on success, or a user-facing error message. */
  const applyNameChange = async (raw: string): Promise<string | null> => {
    const current = sessionRef.current;
    if (!current) return "Session is not ready.";
    const next = normalizeDisplayName(raw);
    if (!next) return "Enter a name between 1 and 24 characters.";
    if (next === current.name) {
      setOverlay({ type: "none" });
      return null;
    }

    try {
      const presence = await current.tracker.poll();
      const needle = next.toLocaleLowerCase();
      const collision = presence.peers.some(
        (peer) =>
          peer.instanceId !== current.tracker.instanceId &&
          peer.name.toLocaleLowerCase() === needle,
      );
      if (collision) {
        return `${next} is already online in another session. Pick another name.`;
      }

      // /nick updates both this session and the saved default for future launches.
      await db.setDefaultName(next);
      // Rename your past messages too, so history stays yours after /nick.
      await db.renameAuthor(current.name, next);
      await current.tracker.setName(next);
      btPresenceRef.current?.setName(next);
      const updated: SessionState = { name: next, tracker: current.tracker };
      sessionRef.current = updated;
      setSession(updated);
      setPeers((previous) =>
        previous.map((peer) =>
          peer.instanceId === current.tracker.instanceId ? { ...peer, name: next } : peer,
        ),
      );
      await resetToLatest();
      setOverlay({ type: "none" });
      showToast(`You're now ${next}`, "success");
      return null;
    } catch (error) {
      return `Could not change name: ${formatErrors(error)}`;
    }
  };

  const handleNicknameSubmit = (value: string): void => {
    if (nickBusyRef.current) return;
    nickBusyRef.current = true;
    void (async () => {
      const error = await applyNameChange(value);
      if (error) setOverlay({ type: "nick", error });
      nickBusyRef.current = false;
    })();
  };

  const handleNicknameDraftChange = (): void => {
    setOverlay((current) =>
      current.type === "nick" && current.error ? { type: "nick", error: null } : current,
    );
  };

  const clearRoomNow = async (): Promise<void> => {
    const current = sessionRef.current;
    if (!current) return;
    try {
      await db.clearRoom(current.name);
      setOverlay({ type: "none" });
      await syncRoom(true);
      scrollToBottom();
      showToast("Room cleared", "success");
    } catch (error) {
      setOverlay({ type: "none" });
      showToast(`Could not clear room: ${formatErrors(error)}`, "error");
    }
  };

  const runPaletteCommand = async (id: PaletteCommandId): Promise<void> => {
    switch (id) {
      case "nick":
        openOverlay({ type: "nick", error: null });
        return;
      case "export":
        setOverlay({ type: "none" });
        await exportNow();
        return;
      case "clear":
        openOverlay({ type: "clear", selected: 0 });
        return;
      case "help":
        openOverlay({ type: "help" });
        return;
      case "quit":
        requestQuit();
        return;
    }
  };

  /** Returns true when the command was handled and the draft should be cleared. */
  const runCommand = async (body: string): Promise<boolean> => {
    if (body === "/") {
      showToast("Type a command after / — try /help", "info");
      return false;
    }
    const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(body);
    if (!match) return false;
    const command = (match[1] ?? "").toLowerCase();
    const argument = (match[2] ?? "").trim();

    switch (command) {
      case "help":
        openOverlay({ type: "help" });
        return true;
      case "nick": {
        if (!argument) {
          openOverlay({ type: "nick", error: null });
          return true;
        }
        const error = await applyNameChange(argument);
        if (error) {
          showToast(error, "error");
          return false;
        }
        return true;
      }
      case "clear":
        openOverlay({ type: "clear", selected: 0 });
        return true;
      case "export":
        return exportNow(argument || undefined);
      case "quit":
      case "exit":
        requestQuit();
        return true;
      default:
        showToast(`Unknown command /${command} · try /help`, "error");
        return false;
    }
  };

  const handleSubmitDraft = async (): Promise<void> => {
    const current = sessionRef.current;
    const textarea = textareaRef.current;
    if (!current || !textarea) return;

    const raw = textarea.plainText;
    const body = raw.trim();
    if (!body) {
      clearDraft();
      return;
    }

    if (body.startsWith("/")) {
      const handled = await runCommand(body);
      if (handled) clearDraft();
      return;
    }

    typingRef.current = false;
    try {
      await current.tracker.stopTyping();
      btPresenceRef.current?.setTyping(0);
      await db.sendMessage(current.name, body, "user");
      pushHistory(body);
      clearDraft();
      await syncRoom();
      scrollToBottom();
    } catch (error) {
      showToast(`Message not sent: ${formatErrors(error)}`, "error");
    }
  };

  // -------------------------------------------------------------------------
  // Global keyboard handling
  // -------------------------------------------------------------------------

  const handleOverlayKey = (key: KeyEvent): void => {
    switch (overlay.type) {
      case "help":
        if (["escape", "return", "kpenter", "linefeed", "q", "?"].includes(key.name)) {
          key.preventDefault();
          key.stopPropagation();
          closeOverlay();
        }
        return;

      case "palette": {
        const total = PALETTE_COMMANDS.length;
        if (key.name === "escape") {
          key.preventDefault();
          key.stopPropagation();
          closeOverlay();
          return;
        }
        if (key.name === "up" || key.name === "k") {
          key.preventDefault();
          key.stopPropagation();
          setOverlay({ type: "palette", index: (overlay.index - 1 + total) % total });
          return;
        }
        if (key.name === "down" || key.name === "j") {
          key.preventDefault();
          key.stopPropagation();
          setOverlay({ type: "palette", index: (overlay.index + 1) % total });
          return;
        }
        if (key.name === "return" || key.name === "kpenter" || key.name === "linefeed") {
          key.preventDefault();
          key.stopPropagation();
          const command = PALETTE_COMMANDS[overlay.index];
          if (command) void runPaletteCommand(command.id);
        }
        return;
      }

      case "nick":
        // The focused input owns text entry and Enter; only Esc is handled here.
        if (key.name === "escape") {
          key.preventDefault();
          key.stopPropagation();
          closeOverlay();
        }
        return;

      case "clear":
        if (key.name === "escape" || key.name === "n") {
          key.preventDefault();
          key.stopPropagation();
          closeOverlay();
          return;
        }
        if (
          key.name === "left" ||
          key.name === "right" ||
          key.name === "tab" ||
          key.name === "h" ||
          key.name === "l"
        ) {
          key.preventDefault();
          key.stopPropagation();
          setOverlay({ type: "clear", selected: overlay.selected === 0 ? 1 : 0 });
          return;
        }
        if (key.name === "y") {
          key.preventDefault();
          key.stopPropagation();
          void clearRoomNow();
          return;
        }
        if (key.name === "return" || key.name === "kpenter" || key.name === "linefeed") {
          key.preventDefault();
          key.stopPropagation();
          if (overlay.selected === 1) void clearRoomNow();
          else closeOverlay();
        }
        return;

      default:
        return;
    }
  };

  useKeyboard((key) => {
    if (key.eventType === "release") return;

    // Ctrl+C always quits, even while a dialog is open.
    if (key.ctrl && key.name === "c") {
      key.preventDefault();
      key.stopPropagation();
      requestQuit();
      return;
    }

    if (overlay.type !== "none") {
      handleOverlayKey(key);
      return;
    }

    if (key.ctrl && key.name === "p") {
      key.preventDefault();
      key.stopPropagation();
      openOverlay({ type: "palette", index: 0 });
      return;
    }

    if (key.name === "escape") {
      const textarea = textareaRef.current;
      if (textarea && textarea.plainText.length > 0) {
        key.preventDefault();
        key.stopPropagation();
        clearDraft();
        stopLocalTyping(true);
      }
      return;
    }

    if (key.name === "pageup") {
      key.preventDefault();
      key.stopPropagation();
      scrollRef.current?.scrollBy(-0.85, "viewport");
      return;
    }

    if (key.name === "pagedown") {
      key.preventDefault();
      key.stopPropagation();
      scrollRef.current?.scrollBy(0.85, "viewport");
    }
  });

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  if (tooSmall) {
    return (
      <box
        style={{
          width: "100%",
          height: "100%",
          flexGrow: 1,
          backgroundColor: theme.bg,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "column",
          paddingX: 2,
        }}
      >
        <text fg={theme.primary}>
          <strong>Terminal too small</strong>
        </text>
        <box style={{ height: 1 }} />
        <text fg={theme.textMuted} style={{ width: "100%", textAlign: "center" }}>
          lazychat needs at least {MIN_TERMINAL_WIDTH}×{MIN_TERMINAL_HEIGHT} cells.
        </text>
        <text fg={theme.textFaint} style={{ width: "100%", textAlign: "center" }}>
          Current size: {width}×{height}. Resize the window or press ctrl+c to quit.
        </text>
      </box>
    );
  }

  // The typing indicator lives inside the transcript; the strip above the
  // composer is reserved for transient toasts only.
  const typingNames = allTypers.length > 0 ? truncateText(allTypers.join(", "), 24) : null;
  const toastRaw = toast
    ? `${toast.tone === "error" ? "!" : toast.tone === "success" ? "✓" : "·"} ${toast.text}`
    : null;
  const status = fitStatusLine(null, toastRaw, Math.max(12, mainWidth - 4));

  const toastNode =
    toast && status.toast ? (
      <text fg={toastToneColor(toast.tone)}>{status.toast}</text>
    ) : null;

  return (
    <box
      style={{
        width: "100%",
        height: "100%",
        flexGrow: 1,
        flexDirection: "row",
        backgroundColor: theme.bg,
      }}
    >
      <box style={{ flexGrow: 1, flexDirection: "column", minWidth: 0 }}>
        {/* Room header */}
        <box
          style={{
            width: "100%",
            paddingX: 2,
            paddingTop: 1,
            paddingBottom: 1,
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <box style={{ flexDirection: "row", gap: 1, alignItems: "center" }}>
            <text fg={theme.primary}>
              <strong>#</strong>
            </text>
            <text fg={theme.text}>
              <strong>{ROOM_NAME}</strong>
            </text>
            {mainWidth >= 72 ? <text fg={theme.textFaint}>/ one room · local only</text> : null}
          </box>
          <box style={{ flexDirection: "row", gap: 1, alignItems: "center" }}>
            <text fg={theme.textFaint}>v{APP_VERSION}</text>
            <text fg={theme.border}>·</text>
            <text fg={theme.success}>●</text>
            <text fg={theme.textMuted}>{Math.max(mergedPeers.length, 1)} online</text>
          </box>
        </box>
        <box style={{ width: "100%", height: 1, paddingX: 2 }}>
          <text fg={theme.borderSubtle}>{"─".repeat(Math.max(1, mainWidth - 4))}</text>
        </box>

        {/* Transcript: newest page first, older pages load on scroll-up */}
        <Transcript
          messages={messages}
          name={session.name}
          syntaxStyle={syntaxStyle}
          scrollRef={scrollRef}
          width={mainWidth}
          hasOlder={hasOlder}
          loadingOlder={loadingOlder}
          onScrollChange={handleScrollChange}
          onOpenLink={handleOpenLink}
          onBackgroundClick={scheduleComposerFocus}
          typingNames={typingNames}
          spinnerFrame={spinnerFrame}
        />

        {/* Toast strip + composer */}
        <box
          style={{
            width: "100%",
            paddingX: 2,
            paddingBottom: 1,
            flexDirection: "column",
            flexShrink: 0,
          }}
        >
          <box
            style={{
              width: "100%",
              height: 1,
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <box style={{ flexGrow: 1 }} />
            {toastNode ? <box style={{ flexShrink: 1 }}>{toastNode}</box> : null}
          </box>
          <Composer
            textareaRef={textareaRef}
            focused={overlay.type === "none"}
            compact={mainWidth < 76}
            onSubmit={() => void handleSubmitDraft()}
            onContentChange={handleDraftChange}
            onKeyDown={handleComposerKeyDown}
          />
        </box>
      </box>

      {showSidebar ? (
        <Sidebar
          name={session.name}
          peers={mergedPeers}
          messageCount={totalCount}
          dbPath={db.path}
          height={height}
          syncLine={truncateText(syncLine, SIDEBAR_WIDTH - 5)}
          syncTone={syncTone}
        />
      ) : null}

      {/* Modal overlays */}
      {overlay.type === "help" ? <HelpModal termWidth={width} termHeight={height} /> : null}
      {overlay.type === "palette" ? (
        <PaletteModal termWidth={width} commands={PALETTE_COMMANDS} selectedIndex={overlay.index} />
      ) : null}
      {overlay.type === "nick" ? (
        <NicknameModal
          termWidth={width}
          initialName={session.name}
          error={overlay.error}
          onSubmit={handleNicknameSubmit}
          onDraftChange={handleNicknameDraftChange}
        />
      ) : null}
      {overlay.type === "clear" ? (
        <ConfirmClearModal termWidth={width} count={totalCount} selectedIndex={overlay.selected} />
      ) : null}
    </box>
  );
}
