import { expect, it } from "vite-plus/test";
import { splitBotQuotes } from "./botQuotes";

it("folds authored quote blocks while retaining fences, reference links and surrounding prose", () => {
  const source =
    "Before\n\n```ts\n> code\n```\n\n> **Quoted** [thread][work]\n> continued\n\nAfter\n\n[work]: https://example.com";
  const parts = splitBotQuotes(source);
  expect(parts?.map((part) => part.preview)).toEqual([
    undefined,
    "Quoted thread continued",
    undefined,
  ]);
  expect(parts?.[0]?.markdown).toContain("```ts\n> code\n```");
  expect(parts?.[1]?.markdown).toContain("[work]: https://example.com");
  expect(parts?.[2]?.markdown).toContain("After");
  expect(splitBotQuotes("```\n> code\n```")).toBeNull();
  expect(splitBotQuotes("> [!NOTE]\n> Keep this notice visible")).toBeNull();
});

it("keeps authored dollar math literal in folded quote previews", () => {
  const parts = splitBotQuotes("> 请计算$x$的值\n\n好的");
  expect(parts?.map((part) => part.preview)).toEqual(["请计算$x$的值", undefined]);
});
