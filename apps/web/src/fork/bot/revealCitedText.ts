import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";

import { toastManager } from "../../components/ui/toast";
import { findAssistantCitationSourceAnchor } from "../../lib/assistantTextSelection";

const HIGHLIGHT = "t3-assistant-citation";
const OPACITY = "--assistant-citation-highlight-opacity";

function extractCitationFromTarget(target: EventTarget | null): AssistantCitation | null {
  if (!(target instanceof Element)) return null;
  const holder = target.closest("a")?.closest<HTMLElement>("[data-markdown-copy]");
  return collectAssistantCitations(holder?.dataset.markdownCopy ?? "")[0]?.citation ?? null;
}

export function highlightCitationInDocument(citation: AssistantCitation): boolean {
  const anchor = findAssistantCitationSourceAnchor(document, citation);
  if (!anchor) return false;
  anchor.source.scrollIntoView({ block: "center", behavior: "smooth" });
  if (typeof CSS === "undefined" || !("highlights" in CSS)) return true;
  const highlight = new Highlight(anchor.range);
  CSS.highlights.set(HIGHLIGHT, highlight);
  const fade = anchor.source.animate(
    [{ [OPACITY]: 0.45 }, { [OPACITY]: 0.45, offset: 0.7 }, { [OPACITY]: 0 }],
    {
      duration: 2_500,
      easing: "ease-out",
    },
  );
  fade.onfinish = () => {
    if (CSS.highlights.get(HIGHLIGHT) === highlight) CSS.highlights.delete(HIGHLIGHT);
  };
  return true;
}

/**
 * When `target` is a citation's link (a sent card or a composer chip), scrolls to the quoted text
 * in this page and highlights it as a thread does, and returns true. If the cited message is not
 * yet rendered in the DOM and `onUnavailable` is provided, delegates loading or fallback preview
 * instead of failing immediately with a toast.
 */
export function revealCitedText(
  target: EventTarget | null,
  options?: {
    readonly onUnavailable?: (citation: AssistantCitation) => void | Promise<void>;
  },
): boolean {
  const citation = extractCitationFromTarget(target);
  if (!citation) return false;
  if (highlightCitationInDocument(citation)) return true;
  if (options?.onUnavailable) {
    void options.onUnavailable(citation);
    return true;
  }
  toastManager.add({
    type: "warning",
    title: "The cited response is unavailable",
    description: "It is older than the chat shows, or no longer says this.",
  });
  return true;
}
