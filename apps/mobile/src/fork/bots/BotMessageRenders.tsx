import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { htmlRenderFileName } from "@t3tools/shared/htmlRender";
import type { BotHtmlRenderReference } from "@t3tools/fork-client/bots";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useResolveClassNames } from "uniwind";

import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ThreadHtmlRender } from "../../features/threads/HtmlRenderWebView";
import { botWidgetStateStore } from "../ui/botWidgetStateStore";
import { citeBotHtmlRender } from "../ui/citeBotHtmlRender";
import { useBotWidgetDocument } from "../ui/useBotWidgetDocument";
import { botRenderKey } from "./botRenderPool";

export function BotMessageRenders(props: {
  readonly environmentId: EnvironmentId;
  readonly workThreadId: ThreadId | undefined;
  readonly renders: ReadonlyArray<BotHtmlRenderReference>;
  readonly messageId: string;
  readonly botId: string;
  readonly botName: string;
  readonly activeRenders: ReadonlySet<string>;
  readonly onActivate: (key: string) => void;
}) {
  const navigation = useNavigation();
  const iconColor = String(useResolveClassNames("text-icon-subtle").color);
  const [width, setWidth] = useState(0);
  const openFullscreen = (render: BotHtmlRenderReference) => {
    if (render.sandboxVersion === 2 && render.widgetId) {
      void botWidgetStateStore.flush(props.environmentId, render.widgetId);
    }
    navigation.navigate("ThreadAttachment", {
      environmentId: String(props.environmentId),
      ...(props.workThreadId === undefined ? {} : { threadId: String(props.workThreadId) }),
      attachmentId: render.attachmentId,
      name: htmlRenderFileName(render.title),
      mimeType: "text/html",
      sizeBytes: "0",
      htmlRender: "1",
      forkBotId: props.botId,
      forkMessageId: props.messageId,
      ...(render.sandboxVersion === 2 && render.widgetId
        ? { forkWidgetId: render.widgetId, forkSandboxVersion: "2" }
        : {}),
    });
  };
  return (
    <View className="gap-2" onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {props.renders.map((render) => {
        const key = botRenderKey(props.messageId, render.attachmentId);
        if (props.activeRenders.has(key)) {
          return width === 0 ? null : (
            <InlineBotRender
              key={key}
              environmentId={props.environmentId}
              threadId={props.workThreadId}
              botId={props.botId}
              botName={props.botName}
              messageId={props.messageId}
              onOpenFullscreen={() => openFullscreen(render)}
              render={render}
              frameWidth={width}
              iconColor={iconColor}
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
              onPress={() => openFullscreen(render)}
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

function InlineBotRender(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | undefined;
  readonly botId: string;
  readonly botName: string;
  readonly messageId: string;
  readonly render: BotHtmlRenderReference;
  readonly frameWidth: number;
  readonly iconColor: string;
  readonly onOpenFullscreen: () => void;
}) {
  const navigation = useNavigation();
  const { environmentId, botId, botName, messageId, render, ...frame } = props;
  const widgetId = render.sandboxVersion === 2 ? render.widgetId : undefined;
  const sandboxDocument = useBotWidgetDocument({
    environmentId,
    widgetId,
    botId,
    botName,
    isFocused: navigation.isFocused,
  });
  return (
    <ThreadHtmlRender
      {...frame}
      render={render}
      environmentId={environmentId}
      citeItemId={undefined}
      onCite={(text) => citeBotHtmlRender(environmentId, botId, messageId, text)}
      {...(widgetId ? { sandboxDocument } : {})}
      dynamicHeight
    />
  );
}
