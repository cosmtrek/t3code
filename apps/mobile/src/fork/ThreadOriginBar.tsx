import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  formatThreadOriginLabel,
  mayHaveForkThreadOrigin,
  type ThreadOriginResponse,
} from "@t3tools/fork-client/thread-origin";
import { Pressable, View } from "react-native";

import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { useBarOverlap } from "../components/ui/useBarInset";
import { useSelectWorkspaceDetail } from "../features/layout/workspace/useSelectWorkspaceDetail";
import { useForkResource } from "./useForkResource";

type OriginProps = {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly threadTitle?: string | null;
  readonly inFlow?: boolean;
};

export function ThreadOriginBar(props: OriginProps) {
  if (!mayHaveForkThreadOrigin(props.threadId)) return null;
  return <ForkThreadOriginBar key={`${props.environmentId}:${props.threadId}`} {...props} />;
}

const ORIGIN_ROW = "flex-row items-center gap-1.5 border-b border-border/50 px-4 py-1.5";

function ForkThreadOriginBar({ environmentId, threadId, threadTitle, inFlow }: OriginProps) {
  const selectDetail = useSelectWorkspaceDetail();
  const overlap = useBarOverlap();
  const { data } = useForkResource<ThreadOriginResponse>(
    environmentId,
    `/thread-origin?threadId=${encodeURIComponent(threadId)}`,
    () => false,
  );
  const origin = data?.origin;
  if (!origin) return null;

  // Reserve only the row's height in flow. The feed already applies the native bar inset.
  const top = inFlow ? 0 : overlap;
  const style = top > 0 ? { top, zIndex: 1 } : undefined;
  const rowClass = top > 0 ? `${ORIGIN_ROW} bg-screen` : ORIGIN_ROW;
  const label = formatThreadOriginLabel(origin, threadTitle);
  if (origin.kind === "inbox") {
    return (
      <View className={rowClass} style={style}>
        <Text numberOfLines={1} className="flex-1 text-xs text-foreground-muted">
          {label} · Web Inbox
        </Text>
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open Bot: ${label}`}
      className={`${rowClass} active:bg-row-hover`}
      style={style}
      onPress={() => selectDetail({ name: "Bot", params: { environmentId, botId: origin.botId } })}
    >
      <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
        {label}
      </Text>
      <SymbolView name="chevron.right" size={11} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
}
