import type { RefObject } from "react";
import type { KeyBinding, KeyEvent, TextareaRenderable } from "@opentui/core";
import { ROOM_NAME } from "../db.ts";
import { theme } from "../theme.ts";

/**
 * Enter sends, while Shift/Alt/Ctrl+Enter and Ctrl+J insert a newline.
 * Terminals without the Kitty keyboard protocol cannot tell Shift+Enter from
 * Enter, so the extra newline bindings are the fallback there.
 */
const COMPOSER_KEY_BINDINGS = [
  { name: "return", action: "submit" },
  { name: "kpenter", action: "submit" },
  { name: "return", shift: true, action: "newline" },
  { name: "return", meta: true, action: "newline" },
  { name: "return", ctrl: true, action: "newline" },
  { name: "kpenter", shift: true, action: "newline" },
  { name: "kpenter", meta: true, action: "newline" },
  { name: "kpenter", ctrl: true, action: "newline" },
  { name: "linefeed", action: "newline" },
] satisfies KeyBinding[];

interface ComposerProps {
  textareaRef: RefObject<TextareaRenderable | null>;
  focused: boolean;
  compact: boolean;
  onSubmit: () => void;
  onContentChange: () => void;
  onKeyDown: (key: KeyEvent) => void;
}

export function Composer({
  textareaRef,
  focused,
  compact,
  onSubmit,
  onContentChange,
  onKeyDown,
}: ComposerProps) {
  return (
    <box
      style={{
        width: "100%",
        flexDirection: "column",
        border: true,
        borderStyle: "rounded",
        borderColor: focused ? theme.borderActive : theme.border,
        backgroundColor: theme.element,
        paddingX: 1,
        marginTop: 0,
      }}
    >
      <box style={{ width: "100%", flexDirection: "row", alignItems: "flex-start", gap: 1 }}>
        <text fg={theme.primary}>
          <strong>›</strong>
        </text>
        <textarea
          ref={textareaRef}
          focused={focused}
          placeholder={`Message #${ROOM_NAME}`}
          keyBindings={COMPOSER_KEY_BINDINGS}
          onSubmit={onSubmit}
          onContentChange={onContentChange}
          onKeyDown={onKeyDown}
          backgroundColor={theme.element}
          focusedBackgroundColor={theme.element}
          textColor={theme.text}
          focusedTextColor={theme.text}
          placeholderColor={theme.textFaint}
          cursorColor={theme.primary}
          selectionBg={theme.borderActive}
          selectionFg={theme.text}
          style={{ flexGrow: 1, minHeight: 1, maxHeight: 6 }}
        />
      </box>
      <box
        style={{
          width: "100%",
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <text fg={theme.textFaint}>
          {compact ? "enter send · shift+enter newline" : "enter send · shift+enter newline · ↑ history"}
        </text>
        <text fg={theme.textFaint}>{compact ? "/help" : "ctrl+p commands · /help"}</text>
      </box>
    </box>
  );
}
