import { htmlRenderCitation } from "@t3tools/client-runtime/html-render-citation";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { appAtomRegistry } from "../../state/atom-registry";
import { postingAtom } from "../bots/botComposerPosting";
import * as Dialog from "../../components/ui/Dialog";
import { appendComposerDraftText, getComposerDraftSnapshot } from "../../state/use-composer-drafts";
import { appendBotCitation } from "../bots/botCitation";
import { botDraftKey } from "../bots/botDraftKey";

export function citeBotHtmlRender(
  environmentId: EnvironmentId,
  botId: string,
  messageId: string,
  text: string,
): boolean {
  const key = botDraftKey(environmentId, botId);
  if (appAtomRegistry.get(postingAtom(key))) return false;
  const citation = htmlRenderCitation(
    { environmentId, threadId: ThreadId.make(botId) },
    messageId,
    text,
  );
  const draft = getComposerDraftSnapshot(key).text;
  const next = appendBotCitation(draft, citation);
  if (next === null) {
    Dialog.alert(
      "Could not add quote",
      "This quote would make the message too long to send. Shorten the draft or select less text.",
    );
    return false;
  }
  appendComposerDraftText(key, next.slice(draft.length));
  return true;
}
