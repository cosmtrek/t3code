import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { htmlRenderFileName, type HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useResolveClassNames } from "uniwind";

import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ThreadHtmlRender } from "../../features/threads/HtmlRenderWebView";
import { botRenderKey } from "./botRenderPool";

export function BotMessageRenders(props: {
  readonly environmentId: EnvironmentId;
  readonly workThreadId: ThreadId | undefined;
  readonly renders: ReadonlyArray<HtmlRenderReference>;
  readonly messageId: string;
  readonly activeRenders: ReadonlySet<string>;
  readonly onActivate: (key: string) => void;
}) {
  const navigation = useNavigation();
  const iconColor = String(useResolveClassNames("text-icon-subtle").color);
  const [width, setWidth] = useState(0);
  return (
    <View className="gap-2" onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {props.renders.map((render) => {
        const key = botRenderKey(props.messageId, render.attachmentId);
        if (props.activeRenders.has(key)) {
          return width === 0 ? null : (
            <ThreadHtmlRender
              key={key}
              environmentId={props.environmentId}
              threadId={props.workThreadId}
              citeItemId={undefined}
              render={render}
              frameWidth={width}
              iconColor={iconColor}
              dynamicHeight
            />
          );
        }
        return (
          <View key={key} className="flex-row items-center rounded-xl bg-grouped-card">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Load ${render.title} inline`}
              className="min-h-14 min-w-0 flex-1 flex-row items-center gap-3 rounded-xl px-3 active:bg-row-hover"
              onPress={() => props.onActivate(key)}
            >
              <SymbolView name="doc.text" size={17} tintColor={iconColor} />
              <View className="min-w-0 flex-1">
                <AppText numberOfLines={1} className="text-sm font-t3-medium text-foreground">
                  {render.title}
                </AppText>
                <AppText className="text-xs text-foreground-muted">Load inline</AppText>
              </View>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Open ${render.title} fullscreen`}
              className="m-1 size-11 items-center justify-center rounded-lg active:bg-row-hover"
              onPress={() =>
                navigation.navigate("ThreadAttachment", {
                  environmentId: String(props.environmentId),
                  ...(props.workThreadId === undefined
                    ? {}
                    : { threadId: String(props.workThreadId) }),
                  attachmentId: render.attachmentId,
                  name: htmlRenderFileName(render.title),
                  mimeType: "text/html",
                  sizeBytes: "0",
                  htmlRender: "1",
                })
              }
            >
              <SymbolView
                name="arrow.up.left.and.arrow.down.right"
                size={14}
                tintColor={iconColor}
              />
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}
