import type { ReactNode } from "react";
import { Platform, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { MOBILE_SHAPE } from "../../lib/designTokens";
import { cn } from "../../lib/cn";

export const GROUP_RADIUS = MOBILE_SHAPE.group[Platform.OS === "android" ? "android" : "ios"];

export function BotCard({
  icon,
  title,
  note,
  time,
  footerTime,
  headerAction,
  children,
  actions,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly note?: string | null;
  readonly time?: string;
  readonly footerTime?: boolean;
  readonly headerAction?: ReactNode;
  readonly children?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <View
      className={cn(
        "border-continuous bg-grouped-card",
        children || actions || footerTime ? "gap-2 px-3.5 py-3" : "px-3 py-1.5",
      )}
      style={{ borderRadius: GROUP_RADIUS }}
    >
      <View className="flex-row items-center gap-2">
        {icon}
        <View className="min-w-0 flex-1 flex-row items-baseline gap-1.5">
          <Text numberOfLines={1} className="min-w-0 shrink font-t3-medium text-xs text-foreground">
            {title}
          </Text>
          {note ? (
            <Text numberOfLines={1} className="max-w-[65%] text-xs text-foreground-muted">
              · {note}
            </Text>
          ) : null}
        </View>
        {time && !footerTime ? (
          <Text
            numberOfLines={1}
            className="max-w-[55%] text-xs text-foreground-muted tabular-nums opacity-70"
          >
            {time}
          </Text>
        ) : null}
        {headerAction}
      </View>
      {children}
      {time && footerTime ? (
        <Text className="text-xs text-foreground-muted tabular-nums opacity-70">{time}</Text>
      ) : null}
      {actions ? <View className="flex-row items-center justify-end gap-2">{actions}</View> : null}
    </View>
  );
}
