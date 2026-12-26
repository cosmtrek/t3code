import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { pendingBotMessage } from "@t3tools/fork-client/bots";
import * as Atom from "effect/reactivity/Atom";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { readEnvironmentScope } from "../../state/session";
import { appendComposerDraftText, getComposerDraftSnapshot } from "../../state/use-composer-drafts";
import { workspaceConnections } from "../../state/workspace";
import { sendPendingBotMessage } from "../bots/botComposerSend";
import { postingAtom } from "../bots/botComposerPosting";
import { botDraftKey } from "../bots/botDraftKey";

import {
  botWidgetDraftSuffix,
  confirmBotWidgetSend,
  createBotWidgetActionController,
} from "./botWidgetActionController";

export const botComposerFocusAtom = Atom.family((key: string) =>
  Atom.make(false).pipe(Atom.keepAlive, Atom.withLabel(`bot-composer-focus:${key}`)),
);

export function createBotWidgetActions(input: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly botName: () => string;
  readonly isActive: () => boolean;
}) {
  const { environmentId, botId, botName, isActive } = input;
  const key = botDraftKey(environmentId, botId);
  return createBotWidgetActionController({
    isActive,
    isPosting: () => appAtomRegistry.get(postingAtom(key)),
    sendUnavailable: () => {
      if (
        !appAtomRegistry
          .get(workspaceConnections.environmentsAtom)
          .some(
            (entry) =>
              entry.environmentId === environmentId && entry.connectionState === "connected",
          )
      )
        return "disconnected";
      if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return "forbidden";
      return undefined;
    },
    fill: (text) => {
      const existing = getComposerDraftSnapshot(key).text;
      appendComposerDraftText(key, botWidgetDraftSuffix(existing, text));
      appAtomRegistry.set(botComposerFocusAtom(key), true);
    },
    confirm: (text) => confirmBotWidgetSend(Dialog.alert, botName(), text),
    send: (text) => sendPendingBotMessage(environmentId, botId, pendingBotMessage(text)),
  });
}
