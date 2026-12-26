import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { EmptyState } from "../../components/ui/EmptyState";
import { HtmlRenderWebView } from "../../features/threads/HtmlRenderWebView";
import { useBotWidgetDocument } from "./useBotWidgetDocument";

export function FullscreenBotWidget(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly botName: string;
  readonly widgetId: string;
  readonly title: string;
  readonly onCite: (text: string) => boolean;
}) {
  const navigation = useNavigation();
  const [failedUri, setFailedUri] = useState<string>();
  const { uri, retry, onBridgeMessage } = useBotWidgetDocument({
    environmentId: props.environmentId,
    botId: props.botId,
    botName: props.botName,
    widgetId: props.widgetId,
    isFocused: navigation.isFocused,
    onFilled: () => {
      const state = navigation.getState();
      const previous = state?.routes[state.index - 1];
      if (
        previous?.name === "Bot" &&
        previous.params &&
        "botId" in previous.params &&
        previous.params.botId === props.botId &&
        "environmentId" in previous.params &&
        previous.params.environmentId === props.environmentId
      ) {
        navigation.goBack();
      } else {
        navigation.navigate("Bot", { botId: props.botId, environmentId: props.environmentId });
      }
    },
  });
  if (uri === undefined) {
    return (
      <View className="flex-1 items-center justify-center">
        <AppActivityIndicator />
      </View>
    );
  }
  if (uri === null || uri === failedUri) {
    return (
      <View className="flex-1 items-center justify-center">
        <EmptyState
          title="Page unavailable"
          detail="The widget could not load."
          actionLabel="Try again"
          onAction={() => {
            setFailedUri(undefined);
            retry();
          }}
        />
      </View>
    );
  }
  return (
    <HtmlRenderWebView
      uri={uri}
      title={props.title}
      nested={false}
      sandboxV2
      onCite={props.onCite}
      onBridgeMessage={onBridgeMessage}
      onLoadError={() => setFailedUri(uri)}
    />
  );
}
