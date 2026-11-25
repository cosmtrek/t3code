import type { BotChatRow } from "@t3tools/fork-client/bots";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { BotCard, BotCardAction } from "./BotCard";

export function BotInboxCard({
  row,
  time,
}: {
  readonly row: Extract<BotChatRow, { kind: "handoff" | "sent" }>;
  readonly time: string;
}) {
  const preview = row.message.text.trim() ? (
    <Text numberOfLines={2} className="text-xs text-foreground-muted">
      {row.message.text}
    </Text>
  ) : null;
  if (row.kind === "sent") {
    return (
      <BotCard
        icon={
          <SymbolView
            name="checkmark"
            size={13}
            tintColorClassName="accent-adaptive-emerald-700-300"
          />
        }
        title="Sent"
        meta={row.message.event.channelName ? `${time} · ${row.message.event.channelName}` : time}
      >
        {preview}
      </BotCard>
    );
  }
  const { channelName, conversationName, instructions, openUrl } = row.message.event;
  return (
    <BotCard
      icon={
        <SymbolView name="tray.and.arrow.down" size={13} tintColorClassName="accent-icon-muted" />
      }
      title="Handoff"
      meta={`${time} · ${channelName} · ${conversationName}`}
      headerActions={
        openUrl ? (
          <BotCardAction
            accessibilityLabel="Open original message"
            icon="arrow.up.right.square"
            onPress={() => void tryOpenExternalUrl(openUrl)}
          />
        ) : null
      }
    >
      {preview || instructions ? (
        <>
          {preview}
          {instructions ? <Text className="text-xs">{instructions}</Text> : null}
        </>
      ) : null}
    </BotCard>
  );
}
