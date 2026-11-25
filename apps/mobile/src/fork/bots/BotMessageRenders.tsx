import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { useState } from "react";
import { View } from "react-native";
import { useResolveClassNames } from "uniwind";

import { ThreadHtmlRender } from "../../features/threads/HtmlRenderWebView";

/** Pages a bot's work thread showed with `html_render`, drawn above the post's text like the thread feed does. */
export function BotMessageRenders(props: {
  readonly environmentId: EnvironmentId;
  readonly workThreadId: ThreadId | undefined;
  readonly renders: ReadonlyArray<HtmlRenderReference>;
}) {
  const iconColor = String(useResolveClassNames("text-icon-subtle").color);
  const [width, setWidth] = useState(0);
  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {width > 0
        ? props.renders.map((render) => (
            <ThreadHtmlRender
              key={render.attachmentId}
              environmentId={props.environmentId}
              threadId={props.workThreadId}
              render={render}
              frameWidth={width}
              iconColor={iconColor}
            />
          ))
        : null}
    </View>
  );
}
