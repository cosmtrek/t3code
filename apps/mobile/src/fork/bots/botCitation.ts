import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";

import { assistantCitationDraftWithinLimit } from "../../lib/composerContext";

/**
 * The bot draft with the quote appended, as a thread's composer places one; null when the
 * message would grow past what a send accepts. The bot composer keeps no caret, so it goes last.
 */
export function appendBotCitation(draft: string, citation: AssistantCitation): string | null {
  const prefix = draft !== "" && !/\s$/.test(draft) ? " " : "";
  const next = `${draft}${prefix}${serializeAssistantCitation(citation)} `;
  return assistantCitationDraftWithinLimit(next) ? next : null;
}
