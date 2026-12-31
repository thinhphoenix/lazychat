import { memo, useCallback, type ReactNode, type RefObject } from "react";
import { useRenderer } from "@opentui/react";
import type { MouseEvent, ScrollBoxRenderable, SyntaxStyle } from "@opentui/core";
import type { ChatMessage } from "../db.ts";
import { ROOM_NAME } from "../db.ts";
import {
  authorColor,
  SPINNER_FRAMES,
  theme,
} from "../theme.ts";
import { dayKey, formatDayLabel, formatTime } from "../format.ts";

interface MessageItemProps {
  message: ChatMessage;
  isOwn: boolean;
  syntaxStyle: SyntaxStyle;
  width: number;
  /** Forwarded to markdown so clicking a link opens it in the browser. */
  onLinkMouseDown: (event: MouseEvent) => void;
}

const MessageItem = memo(function MessageItem({
  message,
  isOwn,
  syntaxStyle,
  onLinkMouseDown,
}: MessageItemProps) {
  if (message.kind === "system") {
    return (
      <box style={{ width: "100%", alignItems: "center", marginBottom: 1 }}>
        <text fg={theme.textFaint}>
          — {message.body} · {formatTime(message.createdAt)} —
        </text>
      </box>
    );
  }

  const time = formatTime(message.createdAt);

  if (isOwn) {
    return (
      <box
        style={{
          width: "100%",
          flexDirection: "column",
          border: ["left"],
          borderColor: theme.primary,
          paddingLeft: 1,
          marginBottom: 1,
        }}
      >
        <box style={{ flexDirection: "row", gap: 1 }}>
          <text fg={theme.primary}>
            <strong>You</strong>
          </text>
          <text fg={theme.textFaint}>{time}</text>
        </box>
        <box
          style={{
            width: "100%",
            backgroundColor: theme.element,
            paddingX: 1,
            paddingTop: 0,
            paddingBottom: 0,
          }}
        >
          <markdown
            content={message.body}
            syntaxStyle={syntaxStyle}
            fg={theme.text}
            bg={theme.element}
            conceal
            onMouseDown={onLinkMouseDown}
          />
        </box>
      </box>
    );
  }

  const color = authorColor(message.author);

  return (
    <box style={{ width: "100%", flexDirection: "row", gap: 1, marginBottom: 1 }}>
      <text fg={color}>●</text>
      <box style={{ flexGrow: 1, flexDirection: "column" }}>
        <text>
          <span fg={color}>
            <strong>{message.author}</strong>
          </span>
          <span fg={theme.textFaint}>  {time}</span>
        </text>
        <markdown
          content={message.body}
          syntaxStyle={syntaxStyle}
          fg={theme.text}
          bg={theme.bg}
          conceal
          onMouseDown={onLinkMouseDown}
        />
      </box>
    </box>
  );
});

/** Typing row shown inside the chat transcript, right after the newest message. */
function TypingIndicator({ names, frame }: { names: string; frame: string }) {
  return (
    <box
      style={{
        width: "100%",
        flexDirection: "row",
        alignItems: "center",
        gap: 1,
        marginBottom: 1,
      }}
    >
      <text fg={theme.primary}>{frame}</text>
      <text>
        <span fg={theme.text}>{names}</span>
        <span fg={theme.textMuted}> đang nhập</span>
      </text>
    </box>
  );
}

function DayDivider({ label }: { label: string }) {
  return (
    <box
      style={{
        width: "100%",
        flexDirection: "row",
        alignItems: "center",
        gap: 1,
        marginBottom: 1,
      }}
    >
      <box style={{ flexGrow: 1, height: 1, border: ["bottom"], borderColor: theme.borderSubtle }} />
      <text fg={theme.textFaint}>{label}</text>
      <box style={{ flexGrow: 1, height: 1, border: ["bottom"], borderColor: theme.borderSubtle }} />
    </box>
  );
}

export function EmptyState({ name, width }: { name: string; width: number }) {
  const useBlockLogo = width >= 80;
  return (
    <box
      style={{
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "column",
        paddingX: 2,
        paddingBottom: 1,
      }}
    >
      <ascii-font text="lazychat" font={useBlockLogo ? "block" : "tiny"} color={theme.primary} />
      <box style={{ height: 1 }} />
      <text fg={theme.text}>
        <strong>One room. Local only. Yours.</strong>
      </text>
      <box style={{ height: 1 }} />
      <text fg={theme.textMuted}>
        You're <span fg={theme.primary}>{name}</span> in <span fg={theme.text}>#{ROOM_NAME}</span>.
      </text>
      <text fg={theme.textFaint}>Type a message below and press enter to start the room.</text>
      <text fg={theme.textFaint}>
        Run <span fg={theme.primary}>lazychat</span> in another terminal to chat live.
      </text>
    </box>
  );
}

interface TranscriptProps {
  messages: readonly ChatMessage[];
  name: string;
  syntaxStyle: SyntaxStyle;
  scrollRef: RefObject<ScrollBoxRenderable | null>;
  width: number;
  hasOlder: boolean;
  loadingOlder: boolean;
  /** Called with the vertical scroll offset whenever the transcript scrolls. */
  onScrollChange: (position: number) => void;
  /** Called with the URL under a left-clicked markdown link. */
  onOpenLink: (url: string) => void;
  /** Called for left clicks on message text/background so the composer can regain focus. */
  onBackgroundClick: () => void;
  /** Comma-separated names of sessions typing right now, or null when nobody is. */
  typingNames: string | null;
  /** Current index into SPINNER_FRAMES (10-frame six-dot Braille spinner). */
  spinnerFrame: number;
}

export function Transcript({
  messages,
  name,
  syntaxStyle,
  scrollRef,
  width,
  hasOlder,
  loadingOlder,
  onScrollChange,
  onOpenLink,
  onBackgroundClick,
  typingNames,
  spinnerFrame,
}: TranscriptProps) {
  const spinnerChar = SPINNER_FRAMES[spinnerFrame % SPINNER_FRAMES.length] ?? SPINNER_FRAMES[0];
  const renderer = useRenderer();
  const onLinkMouseDown = useCallback(
    (event: MouseEvent) => {
      if (event.button !== 0) return; // left click only
      const url = renderer.getLinkAt(event.x, event.y);
      if (url) {
        event.preventDefault();
        event.stopPropagation();
        onOpenLink(url);
        return;
      }
      onBackgroundClick();
    },
    [onBackgroundClick, onOpenLink, renderer],
  );

  if (messages.length === 0) {
    return (
      <box style={{ flexGrow: 1, width: "100%", flexDirection: "column" }}>
        <EmptyState name={name} width={width} />
        {typingNames ? (
          <box style={{ width: "100%", paddingX: 2, paddingBottom: 1 }}>
            <TypingIndicator names={typingNames} frame={spinnerChar} />
          </box>
        ) : null}
      </box>
    );
  }

  const rows: ReactNode[] = [];
  if (hasOlder || loadingOlder) {
    rows.push(
      <box key="older-indicator" style={{ width: "100%", alignItems: "center", marginBottom: 1 }}>
        <text fg={loadingOlder ? theme.primary : theme.textFaint}>
          {loadingOlder ? "Loading older messages…" : "↑ scroll up for older messages"}
        </text>
      </box>,
    );
  }
  let previousDay = "";
  for (const message of messages) {
    const key = dayKey(message.createdAt);
    if (key !== previousDay) {
      rows.push(
        <DayDivider
          key={`day-${key}-${message.id}`}
          label={formatDayLabel(message.createdAt)}
        />,
      );
      previousDay = key;
    }
    rows.push(
      <MessageItem
        key={message.id}
        message={message}
        isOwn={message.kind === "user" && message.author === name}
        syntaxStyle={syntaxStyle}
        width={width}
        onLinkMouseDown={onLinkMouseDown}
      />,
    );
  }
  if (typingNames) {
    rows.push(<TypingIndicator key="typing-indicator" names={typingNames} frame={spinnerChar} />);
  }

  return (
    <scrollbox
      ref={scrollRef}
      stickyScroll
      stickyStart="bottom"
      focusable={false}
      onMouseDown={(event: MouseEvent) => {
        if (event.button === 0) onBackgroundClick();
      }}
      scrollbarOptions={{
        showArrows: false,
        onChange: onScrollChange,
        trackOptions: {
          foregroundColor: "#3a3a3a",
          backgroundColor: theme.bg,
        },
      }}
      style={{ flexGrow: 1, flexShrink: 1, minHeight: 0, width: "100%", backgroundColor: theme.bg }}
    >
      <box
        style={{
          width: "100%",
          flexDirection: "column",
          paddingX: 2,
          paddingTop: 1,
          paddingBottom: 1,
        }}
      >
        {rows}
      </box>
    </scrollbox>
  );
}
