import { RGBA, SyntaxStyle, type CliRenderer } from "@opentui/core";

/**
 * A dark, warm palette inspired by opencode's built-in theme:
 * near-black canvas, soft panel greys, peach primary and restrained accents.
 */
export const theme = {
  bg: "#0a0a0a",
  panel: "#141414",
  element: "#1e1e1e",
  elementHover: "#262626",
  border: "#3a3a3a",
  borderSubtle: "#262626",
  borderActive: "#606060",
  text: "#eeeeee",
  textMuted: "#9a9a9a",
  textFaint: "#666666",
  primary: "#fab283",
  secondary: "#5c9cf5",
  accent: "#9d7cd8",
  success: "#7fd88f",
  warning: "#f5a742",
  error: "#e06c75",
  info: "#56b6c2",
  onPrimary: "#1a1208",
} as const;

/** Colours used for other people's names. The first tone stays reserved for "You". */
const AUTHOR_COLORS = [
  theme.secondary,
  theme.accent,
  theme.success,
  theme.info,
  theme.warning,
  "#d19a66",
  "#c678dd",
  "#e5c07b",
  "#61afef",
  "#98c379",
] as const;

export function authorColor(name: string): string {
  let hash = 0;
  for (const char of name) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  }
  return AUTHOR_COLORS[hash % AUTHOR_COLORS.length] ?? theme.secondary;
}

/**
 * Classic six-dot Braille spinner for the "đang nhập" typing indicator:
 * ⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏ — every frame uses only the six-dot Braille cell
 * (U+2800–U+283F), unlike eight-dot glyphs such as ⣾.
 */
export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/** Semi-transparent black scrim shown behind modal dialogs. */
export const SCRIM = RGBA.fromInts(0, 0, 0, 168);

export const APP_VERSION = "1.0.0";

export const SIDEBAR_WIDTH = 36;
export const SIDEBAR_MIN_WIDTH = 104;
export const MIN_TERMINAL_WIDTH = 50;
export const MIN_TERMINAL_HEIGHT = 16;

/**
 * Syntax highlighting for markdown code fences and prose.
 * Create one per renderer and destroy it with the renderer.
 */
export function createSyntaxStyle(renderer: CliRenderer): SyntaxStyle {
  const fg = (hex: string) => RGBA.fromHex(hex);
  return SyntaxStyle.fromStyles(
    {
      default: { fg: fg(theme.text) },
      keyword: { fg: fg(theme.primary), bold: true },
      "keyword.function": { fg: fg(theme.primary), bold: true },
      "keyword.return": { fg: fg(theme.primary), bold: true },
      "keyword.operator": { fg: fg(theme.error) },
      "keyword.import": { fg: fg(theme.accent), bold: true },
      string: { fg: fg(theme.success) },
      "string.escape": { fg: fg(theme.warning) },
      "string.special": { fg: fg(theme.success) },
      comment: { fg: fg(theme.textFaint), italic: true },
      "comment.documentation": { fg: fg(theme.textFaint), italic: true },
      number: { fg: fg(theme.warning) },
      boolean: { fg: fg(theme.warning) },
      constant: { fg: fg(theme.warning) },
      "constant.builtin": { fg: fg(theme.warning) },
      function: { fg: fg(theme.secondary) },
      "function.call": { fg: fg(theme.secondary) },
      "function.method": { fg: fg(theme.secondary) },
      "function.builtin": { fg: fg(theme.secondary) },
      type: { fg: fg(theme.accent) },
      "type.builtin": { fg: fg(theme.accent) },
      constructor: { fg: fg(theme.accent) },
      variable: { fg: fg(theme.text) },
      "variable.parameter": { fg: fg(theme.warning) },
      "variable.builtin": { fg: fg(theme.primary), italic: true },
      property: { fg: fg(theme.info) },
      operator: { fg: fg(theme.textMuted) },
      punctuation: { fg: fg(theme.textMuted) },
      "punctuation.bracket": { fg: fg(theme.textMuted) },
      "punctuation.delimiter": { fg: fg(theme.textMuted) },
      tag: { fg: fg(theme.primary) },
      attribute: { fg: fg(theme.info) },
      label: { fg: fg(theme.primary) },
      module: { fg: fg(theme.accent) },
      namespace: { fg: fg(theme.accent) },
      "markup.heading": { fg: fg(theme.primary), bold: true },
      "markup.heading.1": { fg: fg(theme.primary), bold: true },
      "markup.heading.2": { fg: fg(theme.primary), bold: true },
      "markup.heading.3": { fg: fg(theme.text), bold: true },
      "markup.bold": { fg: fg(theme.text), bold: true },
      "markup.italic": { fg: fg(theme.text), italic: true },
      "markup.strikethrough": { fg: fg(theme.textMuted), strikethrough: true },
      "markup.raw": { fg: fg(theme.success) },
      "markup.raw.block": { fg: fg(theme.text) },
      "markup.quote": { fg: fg(theme.textMuted), italic: true },
      "markup.list": { fg: fg(theme.primary) },
      "markup.link": { fg: fg(theme.info), underline: true },
      "markup.link.url": { fg: fg(theme.info), underline: true },
      "text.title": { fg: fg(theme.primary), bold: true },
      "text.uri": { fg: fg(theme.info), underline: true },
      "text.literal": { fg: fg(theme.success) },
      "text.reference": { fg: fg(theme.info) },
      "diff.plus": { fg: fg(theme.success) },
      "diff.minus": { fg: fg(theme.error) },
      "diff.delta": { fg: fg(theme.info) },
    },
    renderer.nativeScene,
  );
}
