import type { ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { MOBILE_SHAPE } from "../../lib/designTokens";

export const GROUP_RADIUS = MOBILE_SHAPE.group[Platform.OS === "android" ? "android" : "ios"];

export function BotCard({
  icon,
  title,
  headerActions,
  children,
  meta,
  footerActions,
  wrapTitle = false,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly headerActions?: ReactNode;
  readonly children?: ReactNode;
  readonly meta?: ReactNode;
  readonly footerActions?: ReactNode;
  readonly wrapTitle?: boolean;
}) {
  return (
    <View
      className="gap-2 border-continuous bg-grouped-card px-3.5 py-3"
      style={{ borderRadius: GROUP_RADIUS }}
    >
      <View className="flex-row items-center gap-2">
        {icon}
        <Text
          numberOfLines={wrapTitle ? undefined : 1}
          className="min-w-0 flex-1 font-t3-medium text-xs text-foreground"
        >
          {title}
        </Text>
        {headerActions ? (
          <View className="shrink-0 flex-row items-center">{headerActions}</View>
        ) : null}
      </View>
      {children ? <View className="gap-2">{children}</View> : null}
      {meta || footerActions ? (
        <View className="flex-row items-center gap-2">
          {meta ? (
            <Text
              numberOfLines={1}
              className="min-w-0 flex-1 text-xs text-foreground-muted tabular-nums opacity-70"
            >
              {meta}
            </Text>
          ) : null}
          {footerActions ? (
            <View className="ml-auto shrink-0 flex-row items-center gap-2">{footerActions}</View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function BotCardAction(props: {
  readonly icon: AppSymbolName;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  readonly expanded?: boolean;
}) {
  return (
    <Pressable
      accessibilityLabel={props.accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={props.expanded === undefined ? undefined : { expanded: props.expanded }}
      hitSlop={{ top: 14, bottom: 14, left: 12, right: 12 }}
      onPress={props.onPress}
      className="size-11 items-center justify-center rounded-md active:opacity-50"
    >
      <SymbolView name={props.icon} size={15} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
}

export function ShowMoreButton({
  expanded,
  onPress,
  className,
}: {
  readonly expanded: boolean;
  readonly onPress: () => void;
  readonly className?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      hitSlop={4}
      onPress={onPress}
      className={cn("min-h-11 items-center justify-center px-3 active:opacity-70", className)}
    >
      <Text className="text-xs text-foreground-muted">{expanded ? "Show less" : "Show more"}</Text>
    </Pressable>
  );
}
