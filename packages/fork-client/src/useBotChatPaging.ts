import type { EnvironmentId } from "@t3tools/contracts";
import { mergeBotChat, type BotChatPage, type BotChatView, type LoadedBotChat } from "./bots.ts";
import { useCallback, useEffect, useRef, useState } from "react";

const EMPTY_CHAT: LoadedBotChat["chat"] = [];

type PageRequest = {
  readonly generation: number;
  readonly cursor: number;
  readonly controller: AbortController;
};

export function useBotChatPaging(
  environmentId: EnvironmentId,
  botId: string,
  detail: BotChatView | null,
  forkRequest: (
    environmentId: EnvironmentId,
    path: string,
    init: { readonly signal: AbortSignal },
  ) => Promise<BotChatPage>,
) {
  const key = JSON.stringify([environmentId, botId]);
  const [snapshot, setSnapshot] = useState<{
    detail: BotChatView | null;
    loaded: LoadedBotChat | null;
  }>({
    detail: null,
    loaded: null,
  });
  let loaded = snapshot.loaded;
  if (detail !== snapshot.detail) {
    loaded = detail === null ? null : mergeBotChat(loaded, key, detail);
    setSnapshot({ detail, loaded });
  }

  const request = useRef<PageRequest | null>(null);
  const [loading, setLoading] = useState<PageRequest | null>(null);
  const [failed, setFailed] = useState<PageRequest | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the history request when this bot unmounts
  useEffect(
    () => () => {
      request.current?.controller.abort();
      request.current = null;
    },
    [],
  );

  const cursor = loaded?.beforeSeq ?? null;
  const generation = loaded?.generation;
  const loadOlder = useCallback(() => {
    if (cursor === null || generation === undefined) return;
    if (request.current?.generation === generation && request.current.cursor === cursor) return;
    request.current?.controller.abort();
    const current = { generation, cursor, controller: new AbortController() };
    request.current = current;
    setLoading(current);
    setFailed(null);
    const path = `/bots/chat?botId=${encodeURIComponent(botId)}&beforeSeq=${cursor}`;
    void forkRequest(environmentId, path, {
      signal: current.controller.signal,
    }).then(
      (page) => {
        if (request.current !== current || current.controller.signal.aborted) return;
        setSnapshot((state) => {
          if (
            state.loaded?.key !== key ||
            state.loaded.generation !== generation ||
            state.loaded.beforeSeq !== cursor
          )
            return state;
          return { ...state, loaded: mergeBotChat(state.loaded, key, page, true) };
        });
        setLoading(null);
      },
      () => {
        if (request.current !== current || current.controller.signal.aborted) return;
        request.current = null;
        setLoading(null);
        setFailed(current);
      },
    );
  }, [botId, cursor, environmentId, forkRequest, generation, key, setSnapshot]);

  return {
    chat: loaded?.chat ?? EMPTY_CHAT,
    beforeSeq: cursor,
    loadOlder,
    loadingOlder:
      loading !== null &&
      loading.generation === loaded?.generation &&
      loading.cursor === loaded.beforeSeq,
    olderFailed:
      failed !== null &&
      failed.generation === loaded?.generation &&
      failed.cursor === loaded.beforeSeq,
  };
}
