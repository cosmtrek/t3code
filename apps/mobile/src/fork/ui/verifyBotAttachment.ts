import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BotChatPage, BotChatView } from "@t3tools/fork-client/bots";

import type { forkRequest } from "../forkApi";
import type { readBotWidgetState } from "./botWidgetStateStore";

export type BotAttachmentRoute = {
  readonly attachmentId: string;
  readonly forkBotId?: string;
  readonly forkMessageId?: string;
  readonly forkWidgetId?: string;
  readonly forkSandboxVersion?: string;
};

export async function verifyBotAttachment(
  environmentId: EnvironmentId,
  route: BotAttachmentRoute,
  signal: AbortSignal,
  transport: {
    readonly request: typeof forkRequest;
    readonly readWidget: typeof readBotWidgetState;
  },
) {
  const {
    forkBotId: botId,
    forkMessageId: messageId,
    attachmentId,
    forkWidgetId,
    forkSandboxVersion,
  } = route;
  if (!botId || !messageId) return null;
  const bot = encodeURIComponent(botId);
  const page = await transport.request<BotChatPage>(
    environmentId,
    `/bots/chat?botId=${bot}&aroundMessageId=${encodeURIComponent(messageId)}`,
    { signal },
  );
  const render = page.chat
    .find((message) => message.id === messageId)
    ?.renders?.find((item) => item.attachmentId === attachmentId);
  if (!render) return null;
  const widgetId = render.sandboxVersion === 2 ? render.widgetId : undefined;
  if (!widgetId) {
    return forkWidgetId || forkSandboxVersion ? null : { botId, messageId };
  }
  if (widgetId !== forkWidgetId || forkSandboxVersion !== "2") return null;
  const [state, view] = await Promise.all([
    transport.readWidget(environmentId, widgetId, signal),
    transport.request<BotChatView>(environmentId, `/bots/bot?botId=${bot}&view=chat`, { signal }),
  ]);
  if (
    state.widgetId !== widgetId ||
    state.scopeKind !== "bot" ||
    state.scopeId !== botId ||
    state.attachmentId !== attachmentId ||
    state.sandboxVersion !== 2
  )
    return null;
  return { botId, messageId, widgetId, botName: view.bot.name };
}
