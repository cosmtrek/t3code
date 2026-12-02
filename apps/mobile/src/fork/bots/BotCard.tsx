import type { ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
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
  readonly icon?: ReactNode;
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
        {icon ?? <SymbolView name="bell" size={13} tintColorClassName="accent-icon-muted" />}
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

/** Sized to the title line; the hit slop keeps a comfortable tap target. */
export function BotCardAction(props: {
  readonly icon: AppSymbolName;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      hitSlop={{ top: 14, bottom: 14, left: 6, right: 6 }}
      onPress={props.onPress}
      className="size-5 items-center justify-center rounded-md active:opacity-50"
    >
      <SymbolView name={props.icon} size={15} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
}
