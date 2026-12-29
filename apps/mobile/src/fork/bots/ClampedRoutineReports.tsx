import { useId, useState, type ReactNode } from "react";
import { View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { useResolveClassNames } from "uniwind";
import { ShowMoreButton } from "./BotCard";

const ROUTINE_REPORT_CLAMP_HEIGHT = 176;

export function ClampedRoutineReports({ children }: { readonly children: ReactNode }) {
  const gradientId = `routine-report-fade-${useId().replaceAll(":", "")}`;
  const surfaceColor = String(useResolveClassNames("bg-grouped-card").backgroundColor);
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
        {collapsed ? (
          <View
            pointerEvents="none"
            className="absolute inset-x-0 bottom-0"
            style={{ height: ROUTINE_REPORT_CLAMP_HEIGHT / 2 }}
          >
            <Svg width="100%" height="100%">
              <Defs>
                <LinearGradient id={gradientId} x1="0%" x2="0%" y1="0%" y2="100%">
                  <Stop offset={0} stopColor={surfaceColor} stopOpacity={0} />
                  <Stop offset={1} stopColor={surfaceColor} stopOpacity={1} />
                </LinearGradient>
              </Defs>
              <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
            </Svg>
          </View>
        ) : null}
      </View>
      {canCollapse ? (
        <ShowMoreButton
          expanded={expanded}
          onPress={() => setExpanded(!expanded)}
          className="self-center"
        />
      ) : null}
    </View>
  );
}
