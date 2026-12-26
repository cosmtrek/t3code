import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { relabelThreadLinks } from "@t3tools/shared/threadLinksCopy";
import { describe, expect, it } from "vite-plus/test";

import {
  ENRICHED_INLINE_FILE_LINK_REGEX,
  enrichedThreadLinkPresentation,
} from "./enrichedLinkPresentation";
import { markdownForNativeRendering, parseMarkdownDocument } from "./markdownDocument";

describe("Bot reply thread links", () => {
  const environmentId = EnvironmentId.make("local");
  const href = "t3-thread://v2/remote/worker";

  it.each([`[Worker](${href})`, `<${href}>`])(
    "keeps %s available to the native chip renderer without thread metadata",
    (source) => {
      const markdown = relabelThreadLinks(source, environmentId, () => undefined, undefined, {
        preserveUnresolved: true,
      });
      const native = markdownForNativeRendering(markdown, ENRICHED_INLINE_FILE_LINK_REGEX);
      expect(parseMarkdownDocument(native).children).toMatchObject([
        { type: "paragraph", children: [{ type: "link", url: href }] },
      ]);
      expect(enrichedThreadLinkPresentation(href)?.icon).toBeDefined();
    },
  );

  it("uses the live title when available and preserves literal examples", () => {
    const source = `[Worker](${href}) and \`<${href}>\``;
    expect(
      relabelThreadLinks(source, environmentId, () => "Live title", undefined, {
        preserveUnresolved: true,
      }),
    ).toBe(`[Live title](${href}) and \`<${href}>\``);
  });
});
