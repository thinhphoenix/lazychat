import type { ReactNode } from "react";
import { ROOM_NAME } from "../db.ts";
import { APP_VERSION, SCRIM, theme } from "../theme.ts";

interface ModalShellProps {
  title: string;
  hint?: string;
  width: number;
  children: ReactNode;
  accent?: string;
}

function ModalShell({ title, hint, width, children, accent = theme.borderActive }: ModalShellProps) {
  return (
    <box
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width: "100%",
        height: "100%",
        zIndex: 100,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: SCRIM,
      }}
    >
      <box
        style={{
          width,
          flexDirection: "column",
          backgroundColor: theme.panel,
          border: true,
          borderStyle: "rounded",
          borderColor: accent,
          paddingX: 2,
          paddingY: 1,
        }}
      >
        <box
          style={{
            width: "100%",
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 1,
          }}
        >
          <text fg={theme.text}>
            <strong>{title}</strong>
          </text>
          {hint ? <text fg={theme.textFaint}>{hint}</text> : null}
        </box>
        {children}
      </box>
    </box>
  );
}

// ---------------------------------------------------------------------------
// Help
// ---------------------------------------------------------------------------

interface HelpModalProps {
  termWidth: number;
  termHeight: number;
}

interface HelpRow {
  key: string;
  description: string;
}

const COMMAND_ROWS: HelpRow[] = [
  { key: "/help", description: "Show commands and shortcuts" },
  { key: "/nick [name]", description: "Change your display name" },
  { key: "/clear", description: `Clear every message in #${ROOM_NAME}` },
  { key: "/export [path]", description: "Save the room as Markdown" },
  { key: "/quit", description: "Leave the room and exit" },
];

const KEY_ROWS: HelpRow[] = [
  { key: "Enter", description: "Send message" },
  { key: "Shift+Enter", description: "New line (Alt+Enter / Ctrl+J too)" },
  { key: "↑ / ↓", description: "Recall sent messages" },
  { key: "Ctrl+P", description: "Open command palette" },
  { key: "PgUp / PgDn", description: "Scroll (older loads at top)" },
  { key: "Esc", description: "Close dialog / clear draft" },
  { key: "Ctrl+C", description: "Quit lazychat" },
];

function HelpRows({ rows, keyWidth }: { rows: HelpRow[]; keyWidth: number }) {
  return (
    <>
      {rows.map((row) => (
        <box key={row.key} style={{ width: "100%", flexDirection: "row" }}>
          <box style={{ width: keyWidth, flexShrink: 0 }}>
            <text fg={theme.primary}>{row.key}</text>
          </box>
          <box style={{ flexGrow: 1, flexShrink: 1 }}>
            <text fg={theme.textMuted}>{row.description}</text>
          </box>
        </box>
      ))}
    </>
  );
}

export function HelpModal({ termWidth, termHeight }: HelpModalProps) {
  const width = Math.min(76, Math.max(40, termWidth - 8));
  // The full single-column help is 23 rows tall. On shorter terminals drop the
  // footer and the two least critical shortcut rows so it still fits.
  const compact = termHeight < 24;
  const keyWidth = compact ? 16 : 18;
  const keyboardRows = compact
    ? KEY_ROWS.filter((row) =>
        ["Enter", "Shift+Enter", "Ctrl+P", "PgUp / PgDn", "Ctrl+C"].includes(row.key),
      )
    : KEY_ROWS;

  return (
    <ModalShell title="Help" hint={`lazychat v${APP_VERSION} · esc close`} width={width}>
      <box style={{ width: "100%", flexDirection: "column" }}>
        <text fg={theme.textFaint}>COMMANDS</text>
        <HelpRows rows={COMMAND_ROWS} keyWidth={keyWidth} />
        <box style={{ height: 1 }} />
        <text fg={theme.textFaint}>KEYBOARD</text>
        <HelpRows rows={keyboardRows} keyWidth={keyWidth} />
        {!compact ? (
          <>
            <box style={{ height: 1 }} />
            <text fg={theme.textFaint}>Click links to open · wheel or PgUp/PgDn scrolls</text>
          </>
        ) : null}
      </box>
    </ModalShell>
  );
}

// ---------------------------------------------------------------------------
// Command palette
// ---------------------------------------------------------------------------

export type PaletteCommandId = "nick" | "export" | "clear" | "help" | "quit";

export interface PaletteCommand {
  id: PaletteCommandId;
  label: string;
  description: string;
  danger?: boolean;
}

export const PALETTE_COMMANDS: PaletteCommand[] = [
  {
    id: "nick",
    label: "Change display name",
    description: `Update how you appear in #${ROOM_NAME}`,
  },
  {
    id: "export",
    label: "Export conversation",
    description: `Save #${ROOM_NAME} as a Markdown file`,
  },
  {
    id: "clear",
    label: "Clear room",
    description: `Delete every message in #${ROOM_NAME}`,
    danger: true,
  },
  {
    id: "help",
    label: "Help",
    description: "Commands and keyboard shortcuts",
  },
  {
    id: "quit",
    label: "Quit lazychat",
    description: "Leave the room and close this session",
  },
];

interface PaletteModalProps {
  termWidth: number;
  commands: readonly PaletteCommand[];
  selectedIndex: number;
}

export function PaletteModal({ termWidth, commands, selectedIndex }: PaletteModalProps) {
  const width = Math.min(64, Math.max(40, termWidth - 8));
  return (
    <ModalShell title="Commands" hint="esc close" width={width}>
      <box style={{ width: "100%", flexDirection: "column" }}>
        {commands.map((command, index) => {
          const selected = index === selectedIndex;
          const accent = command.danger ? theme.error : theme.primary;
          return (
            <box
              key={command.id}
              style={{
                width: "100%",
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 1,
                paddingX: 1,
                backgroundColor: selected ? theme.element : theme.panel,
              }}
            >
              <text fg={selected ? accent : theme.panel}>{selected ? "▌" : " "}</text>
              <box style={{ flexGrow: 1, flexDirection: "column" }}>
                <text fg={command.danger ? theme.error : selected ? theme.text : theme.textMuted}>
                  <strong>{command.label}</strong>
                </text>
                <text fg={theme.textFaint}>{command.description}</text>
              </box>
              {selected ? <text fg={theme.textFaint}>enter</text> : null}
            </box>
          );
        })}
      </box>
      <box style={{ height: 1 }} />
      <text fg={theme.textFaint}>↑↓ navigate · enter select · esc close</text>
    </ModalShell>
  );
}

// ---------------------------------------------------------------------------
// Display name dialog
// ---------------------------------------------------------------------------

interface NicknameModalProps {
  termWidth: number;
  initialName: string;
  error: string | null;
  onSubmit: (value: string) => void;
  onDraftChange: () => void;
}

export function NicknameModal({
  termWidth,
  initialName,
  error,
  onSubmit,
  onDraftChange,
}: NicknameModalProps) {
  const width = Math.min(58, Math.max(40, termWidth - 8));
  return (
    <ModalShell title="Display name" hint="esc cancel" width={width}>
      <text fg={theme.textMuted} style={{ width: "100%" }}>
        Pick a name between 1 and 24 characters. It is saved for future sessions.
      </text>
      <box style={{ height: 1 }} />
      <box
        style={{
          width: "100%",
          border: true,
          borderStyle: "rounded",
          borderColor: error ? theme.error : theme.borderActive,
          backgroundColor: theme.element,
          paddingX: 1,
        }}
      >
        <box style={{ width: "100%", flexDirection: "row", gap: 1 }}>
          <text fg={theme.primary}>›</text>
          <input
            focused
            value={initialName}
            placeholder="Your name"
            onInput={onDraftChange}
            onSubmit={onSubmit}
            backgroundColor={theme.element}
            focusedBackgroundColor={theme.element}
            textColor={theme.text}
            focusedTextColor={theme.text}
            placeholderColor={theme.textFaint}
            cursorColor={theme.primary}
            style={{ flexGrow: 1 }}
          />
        </box>
      </box>
      <box style={{ height: 1 }} />
      {error ? (
        <text fg={theme.error} style={{ width: "100%" }}>
          {error}
        </text>
      ) : (
        <text fg={theme.textFaint}>enter save · esc cancel</text>
      )}
    </ModalShell>
  );
}

// ---------------------------------------------------------------------------
// Clear-room confirmation
// ---------------------------------------------------------------------------

interface ConfirmClearModalProps {
  termWidth: number;
  count: number;
  selectedIndex: number; // 0 = cancel, 1 = clear
}

export function ConfirmClearModal({ termWidth, count, selectedIndex }: ConfirmClearModalProps) {
  const width = Math.min(62, Math.max(40, termWidth - 8));
  const noun = count === 1 ? "message" : "messages";
  const cancelSelected = selectedIndex === 0;
  const clearSelected = selectedIndex === 1;

  return (
    <ModalShell title="Clear room?" hint="esc cancel" width={width} accent={theme.error}>
      <text fg={theme.text} style={{ width: "100%" }}>
        This permanently deletes all {count} {noun} in #{ROOM_NAME} for every local session.
      </text>
      <text fg={theme.textMuted} style={{ width: "100%" }}>
        A “Room cleared” note stays in the transcript. This cannot be undone.
      </text>
      <box style={{ height: 1 }} />
      <box style={{ width: "100%", flexDirection: "row", justifyContent: "flex-end", gap: 2 }}>
        <box
          style={{
            border: true,
            borderStyle: "rounded",
            borderColor: cancelSelected ? theme.primary : theme.border,
            backgroundColor: cancelSelected ? theme.element : theme.panel,
            paddingX: 2,
          }}
        >
          <text fg={cancelSelected ? theme.primary : theme.textMuted}>
            <strong>Cancel</strong>
          </text>
        </box>
        <box
          style={{
            border: true,
            borderStyle: "rounded",
            borderColor: clearSelected ? theme.error : theme.border,
            backgroundColor: clearSelected ? theme.element : theme.panel,
            paddingX: 2,
          }}
        >
          <text fg={clearSelected ? theme.error : theme.textMuted}>
            <strong>Clear room</strong>
          </text>
        </box>
      </box>
      <box style={{ height: 1 }} />
      <text fg={theme.textFaint}>←/→ or tab choose · enter confirm · esc cancel</text>
    </ModalShell>
  );
}
