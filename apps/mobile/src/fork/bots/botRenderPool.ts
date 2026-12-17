import type { BotChatMessage } from "@t3tools/fork-client/bots";

const MAX_ACTIVE = 4;

export const botRenderKey = (messageId: string, attachmentId: string) =>
  `${messageId}:${attachmentId}`;

export interface BotRenderPool {
  readonly latest: ReadonlyArray<string>;
  readonly manual: ReadonlyArray<string>;
  readonly active: ReadonlySet<string>;
}

export const emptyBotRenderPool: BotRenderPool = { latest: [], manual: [], active: new Set() };

export function updateBotRenderPool(
  pool: BotRenderPool,
  messages: ReadonlyArray<BotChatMessage>,
): BotRenderPool {
  const latest = messages
    .filter((message) => (message.renders?.length ?? 0) > 0)
    .slice(-2)
    .flatMap(
      (message) =>
        message.renders?.map((page) => botRenderKey(message.id, page.attachmentId)) ?? [],
    );
  if (latest.every((key) => pool.latest.includes(key))) return pool;
  const automatic = latest.filter((key) => !pool.manual.includes(key));
  return {
    latest,
    manual: pool.manual,
    active: new Set([...pool.manual, ...automatic.reverse()].slice(0, MAX_ACTIVE)),
  };
}

export function activateBotRender(pool: BotRenderPool, key: string): BotRenderPool {
  const manual = [key, ...pool.manual.filter((entry) => entry !== key)].slice(0, MAX_ACTIVE);
  return {
    ...pool,
    manual,
    active: new Set(
      [...manual, ...[...pool.active].filter((entry) => !manual.includes(entry))].slice(
        0,
        MAX_ACTIVE,
      ),
    ),
  };
}
