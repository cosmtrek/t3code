import type { BotChatRow } from "@t3tools/fork-client/bots";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { IconButton } from "../../components/ui/IconButton";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { GROUP_RADIUS } from "./BotCard";

export function BotInboxCard({
  row,
  time,
}: {
  readonly row: Extract<BotChatRow, { kind: "handoff" | "sent" }>;
  readonly time: string;
}) {
  const preview = (
    <Text numberOfLines={2} className="text-xs text-foreground-muted">
      {row.message.text}
    </Text>
  );
  if (row.kind === "sent") {
    return (
      <View className="gap-2 bg-grouped-card px-3.5 py-3" style={{ borderRadius: GROUP_RADIUS }}>
        <View className="flex-row items-center gap-2">
          <View className="flex-row items-center gap-1 rounded-md bg-adaptive-emerald-500-a12-a16 px-1.5 py-0.5">
            <SymbolView
              name="checkmark"
              size={12}
              tintColorClassName="accent-adaptive-emerald-700-300"
            />
            <Text className="font-t3-medium text-2xs text-adaptive-emerald-700-300">Sent</Text>
          </View>
          <Text className="text-xs text-foreground-muted tabular-nums opacity-70">{time}</Text>
        </View>
        {preview}
      </View>
    );
  }
  const { channelName, conversationName, instructions, openUrl } = row.message.event;
  return (
    <View className="gap-2 bg-grouped-card px-3.5 py-3" style={{ borderRadius: GROUP_RADIUS }}>
      <View className="flex-row items-center gap-2">
        <Text numberOfLines={1} className="min-w-0 flex-1 font-t3-medium text-xs">
          {channelName} · {conversationName}
        </Text>
        {openUrl ? (
          <IconButton
            accessibilityLabel="Open original message"
            icon="arrow.up.right.square"
            tintColorClassName="accent-icon-muted"
            onPress={() => void tryOpenExternalUrl(openUrl)}
          />
        ) : null}
      </View>
      {preview}
      {instructions ? <Text className="text-xs">{instructions}</Text> : null}
    </View>
  );
}
