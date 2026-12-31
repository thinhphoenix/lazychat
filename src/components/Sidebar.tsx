import { SIDEBAR_WIDTH, theme, authorColor, APP_VERSION } from "../theme.ts";
import {
  displayPath,
  groupPeers,
  textWidth,
  truncateMiddle,
  truncateText,
} from "../format.ts";
import type { TrackerPeer } from "../tracker.ts";
import { ROOM_NAME } from "../db.ts";

interface SidebarProps {
  name: string;
  peers: readonly TrackerPeer[];
  messageCount: number;
  dbPath: string;
  height: number;
  /** Short summary of BitTorrent tracker state. */
  syncLine: string;
  syncTone: string;
}

function SectionLabel({ children }: { children: string }) {
  return (
    <text fg={theme.textFaint}>
      <span>{children}</span>
    </text>
  );
}

export function Sidebar({
  name,
  peers,
  messageCount,
  dbPath,
  height,
  syncLine,
  syncTone,
}: SidebarProps) {
  const innerWidth = SIDEBAR_WIDTH - 5; // border + horizontal padding
  const groups = groupPeers(peers, name);
  const maxGroups = Math.max(1, Math.min(6, height - 21));
  const visibleGroups = groups.slice(0, maxGroups);
  const hiddenGroups = groups.length - visibleGroups.length;
  const showHints = height >= 27;
  const pathLabel = truncateMiddle(displayPath(dbPath), innerWidth);
  const messageLabel = `sqlite · ${messageCount} ${messageCount === 1 ? "message" : "messages"}`;
  const compactMessageLabel = truncateText(messageLabel, innerWidth);

  return (
    <box
      style={{
        width: SIDEBAR_WIDTH,
        height: "100%",
        backgroundColor: theme.panel,
        border: ["left"],
        borderColor: theme.borderSubtle,
        paddingX: 2,
        paddingTop: 1,
        flexDirection: "column",
        flexShrink: 0,
      }}
    >
      <ascii-font text="lazychat" font="tiny" color={theme.primary} />
      <text fg={theme.textMuted}>local-only terminal chat</text>

      <box style={{ height: 1 }} />

      <SectionLabel>ROOM</SectionLabel>
      <text>
        <span fg={theme.primary}>#</span>
        <span fg={theme.text}> {ROOM_NAME}</span>
      </text>
      <text fg={theme.textMuted}>one room · no connections</text>

      <box style={{ height: 1 }} />

      <box style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <SectionLabel>ONLINE</SectionLabel>
        <text fg={theme.success}>● {groups.reduce((sum, group) => sum + group.count, 0)}</text>
      </box>

      {visibleGroups.map((group) => {
        const suffix = `${group.isSelf ? " (you)" : ""}${group.count > 1 ? ` ×${group.count}` : ""}`;
        const nameBudget = Math.max(4, innerWidth - textWidth(suffix) - 2);
        const displayName = truncateText(group.name, nameBudget);
        return (
          <text key={group.name}>
            <span fg={group.isSelf ? theme.primary : authorColor(group.name)}>●</span>
            <span fg={group.isSelf ? theme.text : theme.text}> {displayName}</span>
            <span fg={theme.textFaint}>{suffix}</span>
          </text>
        );
      })}
      {hiddenGroups > 0 ? (
        <text fg={theme.textFaint}> +{hiddenGroups} more online</text>
      ) : null}

      {groups.length <= 1 ? (
        <text fg={theme.textFaint}>Run lazychat in another terminal to chat.</text>
      ) : null}

      <box style={{ height: 1 }} />

      <SectionLabel>TRACKER</SectionLabel>
      <text fg={syncTone}>{truncateText(syncLine, innerWidth)}</text>
      <text fg={theme.textMuted}>{pathLabel}</text>
      <text fg={theme.textFaint}>{compactMessageLabel}</text>

      <box style={{ flexGrow: 1 }} />

      {showHints ? (
        <>
          <text fg={theme.textFaint}>ctrl+p  commands</text>
          <text fg={theme.textFaint}>pgup/dn  scroll</text>
          <text fg={theme.textFaint}>ctrl+c  quit</text>
          <box style={{ height: 1 }} />
        </>
      ) : null}
      <text fg={theme.textFaint}>lazychat v{APP_VERSION}</text>
    </box>
  );
}
