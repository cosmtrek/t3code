import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";

const ROUTINE_REPORT_CLAMP_HEIGHT = 176;

export function ClampedRoutineReports({ children }: { readonly children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const [height, setHeight] = useState(0);
  const canCollapse = height > ROUTINE_REPORT_CLAMP_HEIGHT;
  const collapsed = canCollapse && !expanded;
  // Scroll overflow lets Yoga measure the inner view at its natural height while clipped.
  return (
    <View className="gap-1.5">
      <View
        style={
          collapsed ? { maxHeight: ROUTINE_REPORT_CLAMP_HEIGHT, overflow: "scroll" } : undefined
        }
      >
        <View
          onLayout={(event) => {
            setHeight(event.nativeEvent.layout.height);
          }}
        >
          {children}
        </View>
      </View>
      {canCollapse ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          className="min-h-8 items-center justify-center self-center active:opacity-70"
        >
          <Text className="text-xs text-foreground-muted">
            {expanded ? "Show less" : "Show more"}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
