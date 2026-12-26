import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  parseT3UiGuestMessage,
  T3UI_FILL_DRAFT_METHOD,
  T3UI_READY_METHOD,
  T3UI_STATE_CHANGE_METHOD,
  type T3UiHostMessage,
} from "@t3tools/fork-client/ui";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { useStableCallback } from "../../lib/useStableCallback";
import { forkWidgetDocumentUri } from "../forkApi";
import { createBotWidgetActions } from "./botWidgetActions";
import { botWidgetStateStore } from "./botWidgetStateStore";

type Post = (message: T3UiHostMessage) => void;

let nextInstance = 0;

function allocateHostInstance() {
  nextInstance += 1;
  return String(nextInstance);
}

export function useBotWidgetDocument(input: {
  readonly environmentId: EnvironmentId | null;
  readonly widgetId: string | undefined;
  readonly botId: string;
  readonly botName: string;
  readonly isFocused: () => boolean;
  readonly onFilled?: () => void;
}) {
  const { environmentId, widgetId, botId } = input;
  const key = JSON.stringify([environmentId, widgetId, botId]);
  const [attempt, setAttempt] = useState(0);
  const [document, setDocument] = useState<{ key: string; attempt: number; uri: string | null }>();
  const receive = useRef<(message: unknown, post: Post, isCurrent: () => boolean) => void>(
    () => undefined,
  );
  const getBotName = useStableCallback(() => input.botName);
  const isFocused = useStableCallback(input.isFocused);
  const onFilled = useStableCallback(() => input.onFilled?.());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the scoped document request and WebView bridge subscription
  useEffect(() => {
    if (!environmentId || !widgetId) return;
    const abort = new AbortController();
    const hostInstanceId = allocateHostInstance();
    let postToGuest: Post | undefined;
    let guest:
      | {
          isCurrent: () => boolean;
          actions: ReturnType<typeof createBotWidgetActions>;
        }
      | undefined;
    const isMounted = () => !abort.signal.aborted;
    const unmount = botWidgetStateStore.mount(environmentId, widgetId, {
      hostInstanceId,
      postSync: (message) => postToGuest?.(message),
    });
    receive.current = (raw, post, isCurrent) => {
      if (!isMounted() || !isCurrent()) return;
      const message = parseT3UiGuestMessage(raw);
      if (message?.params.widgetId !== widgetId) return;
      if (message.method === T3UI_READY_METHOD) {
        if (!guest?.isCurrent()) {
          guest = {
            isCurrent,
            actions: createBotWidgetActions({
              environmentId,
              botId,
              botName: getBotName,
              isActive: () =>
                isMounted() && isCurrent() && isFocused() && AppState.currentState !== "background",
            }),
          };
        }
        postToGuest = post;
        botWidgetStateStore.handleGuestReady(
          environmentId,
          widgetId,
          hostInstanceId,
          message.params.revision,
        );
        return;
      }
      if (!guest?.isCurrent()) return;
      if (message.method === T3UI_STATE_CHANGE_METHOD) {
        botWidgetStateStore.handleGuestStateChange(
          environmentId,
          widgetId,
          hostInstanceId,
          message.params.state,
        );
        return;
      }
      const reply = (
        result: { ok: boolean; reason?: string } | { sent: boolean; reason?: string },
      ) => {
        if (isMounted()) post({ jsonrpc: "2.0", id: message.id, result });
      };
      if (message.method === T3UI_FILL_DRAFT_METHOD) {
        const result = guest.actions.fillDraft(message.params.text);
        reply(result);
        if (result.ok) onFilled();
      } else {
        void guest.actions.sendMessage(message.params.text).then(reply);
      }
    };
    const show = (uri: string | null) => {
      if (isMounted()) setDocument({ key, attempt, uri });
    };
    void forkWidgetDocumentUri(environmentId, widgetId, abort.signal).then(show, () => show(null));
    return () => {
      abort.abort();
      unmount();
    };
  }, [environmentId, widgetId, botId, getBotName, key, attempt, isFocused, onFilled]);

  const current = document?.key === key && document.attempt === attempt ? document : undefined;
  return {
    uri: current?.uri,
    retry: () => setAttempt((value) => value + 1),
    onBridgeMessage: (message: unknown, post: Post, isCurrent: () => boolean) =>
      receive.current(message, post, isCurrent),
  };
}
