import { unified } from "unified";
import { describe, expect, it, vi } from "vite-plus/test";

import { ENRICHED_INLINE_FILE_LINK_REGEX } from "./enrichedLinkPresentation";
import {
  markdownForNativeParsing,
  markdownForNativeRendering,
  markdownWithInlineFileLinks,
  markdownWithNativeMath,
} from "./markdownDocument";
import { parseEnrichedMarkdown } from "./parseEnrichedMarkdown.test-support";
const render = (markdown: string) =>
  markdownForNativeRendering(markdown, ENRICHED_INLINE_FILE_LINK_REGEX);

describe("bare URLs", () => {
  it.each([
    [
      "参考链接：https://github.com/pingdotgg/t3code",
      "参考链接：<https://github.com/pingdotgg/t3code>",
    ],
    [
      "详见 https://github.com/pingdotgg/t3code，这里有说明",
      "详见 <https://github.com/pingdotgg/t3code>，这里有说明",
    ],
    [
      "Preview: https://demo--app.example.xyz/path.",
      "Preview: <https://demo--app.example.xyz/path>.",
    ],
    [
      "| Link | Status |\n| --- | --- |\n| https://demo--app.example.xyz|live|",
      "| Link | Status |\n| --- | --- |\n| <https://demo--app.example.xyz>|live|",
    ],
    ["Siehe https://de.example.org/wiki/Straße.", "Siehe <https://de.example.org/wiki/Straße>."],
    [
      "Log in at https://example.xyz/login?next=/repos/3 now",
      "Log in at <https://example.xyz/login?next=/repos/3> now",
    ],
    ["See **https://example.xyz/glob/*.ts**", "See **<https://example.xyz/glob/*.ts>**"],
    ["See https://example.xyz/price/$5 now", "See <https://example.xyz/price/$5> now"],
    ["参考链接：https://example.xyz/price/$5 。", "参考链接：<https://example.xyz/price/$5> 。"],
    [
      "Costs $5 to $10, see https://example.xyz/price/$5 now",
      "Costs $5 to $10, see <https://example.xyz/price/$5> now",
    ],
    [
      'Use URL="https://demo--app.example.xyz/path"',
      'Use URL="<https://demo--app.example.xyz/path>"',
    ],
  ])("are wrapped for the native renderer: %s", (markdown, expected) => {
    expect(render(markdown)).toBe(expected);
  });

  it.each([
    "参考：<https://example.com>",
    "[demo](https://demo--app.example.xyz) and `https://demo--app.example.xyz`",
    '<img src="https://example.xyz/a.png?a=',
    "Between $a$ and https://example.xyz/$b$",
  ])("are left alone in links, code, HTML attributes and math: %s", (markdown) => {
    expect(render(markdown)).toBe(markdown);
  });
});

it.each([
  ["finished paragraphs", "", (n: number) => `See https://a.dev/${n}\n\n`, 2],
  // A preprocessing pass already parses the growing paragraph; reuse its tree.
  [
    "one growing paragraph",
    "See <https://example.com> and https://a.dev",
    () => " for details",
    10,
  ],
])("parses each streamed snapshot at most once: %s", (_, head, chunk, budget) => {
  const reply = [head, ...Array.from({ length: 12 }, (_, n) => chunk(n))];
  using parse = vi.spyOn(Object.getPrototypeOf(unified()) as ReturnType<typeof unified>, "parse");
  for (let end = 1; end <= reply.length; end++) {
    const text = reply.slice(0, end).join("");
    render(text);
    markdownWithInlineFileLinks(markdownForNativeParsing(text), ENRICHED_INLINE_FILE_LINK_REGEX);
  }
  const parsed = parse.mock.calls.reduce((sum, [file]) => sum + String(file).length, 0);
  expect(parsed, "characters reparsed while streaming").toBeLessThan(
    reply.join("").length * budget,
  );
});

describe("ruby annotations", () => {
  it("keep readings apart from their base text when the markup has no rp", () => {
    expect(render("お<ruby>茶<rt>ちゃ</rt></ruby>を<ruby>飲<rt>の</rt></ruby>みます")).toBe(
      "お茶 (ちゃ) を飲 (の) みます",
    );
  });
});

describe("ruby annotations inside emphasis", () => {
  it.each([
    ["**<ruby>茶<rt>ちゃ</rt></ruby>**を", "**茶 (ちゃ)​**を"],
    ["~~<ruby>茶<rt>ちゃ</rt></ruby>~~", "~~茶 (ちゃ)​~~"],
  ])("keep the closing delimiter able to close: %s", (markdown, expected) => {
    expect(render(markdown)).toBe(expected);
  });
});

describe("math next to CJK text", () => {
  it.each([
    ["求$x$的值", "求\\(x\\)的值", ["LatexMathInline"]],
    ["求$x$，再求$y$", "求\\(x\\)，再求\\(y\\)", ["LatexMathInline", "LatexMathInline"]],
    ["求 $x$的值", "求 \\(x\\)的值", ["LatexMathInline"]],
    ["求$$x^2$$的值", "求\\[x^2\\]的值", ["LatexMathDisplay"]],
    ["求$x\\\\$的值", "求\\(x\\\\\\)的值", ["LatexMathInline"]],
    ["\uFEFF求$x$的值", "\uFEFF求\\(x\\)的值", ["LatexMathInline"]],
  ])(
    "rewrites CJK-adjacent dollar math so md4c parses it: %s",
    async (markdown, expected, mathTypes) => {
      const rewritten = markdownWithNativeMath(markdown);
      expect(rewritten).toBe(expected);
      const ast = await parseEnrichedMarkdown(rewritten.replace(/^\uFEFF/, ""), {
        latexMath: true,
      });
      const found = (ast.children?.[0]?.children ?? [])
        .filter((node) => node.type === "LatexMathInline" || node.type === "LatexMathDisplay")
        .map((node) => node.type);
      expect(found).toEqual(mathTypes);
    },
  );

  it.each([
    "求 $x$ 的值",
    "（$\\lambda$，“踩脚效应”）",
    "价格$34.58元，优惠$15.00元",
    "售价$5和$10",
    "`求$x$的值`",
    "```\n求$x$的值\n```",
    "求\\$x\\$的值",
    "求$\\text{a \\) b}$的值",
    "foo$x$bar",
    "求$x$foo",
    "foo$x$的值",
    "变量$HOME和$PATH",
    "abc$$x$$中文",
    "前面未闭合 \\(abc，后面求$x$的值",
    "前面未闭合 \\[abc，后面求$$x$$的值",
    "求\\(x\\)的值",
  ])(
    "leaves non-CJK-blocked, mixed ASCII, unclosed bracket, currency, code, and unsafe formulas untouched: %s",
    (markdown) => {
      expect(markdownWithNativeMath(markdown)).toBe(markdown);
    },
  );

  it("still rewrites CJK math when earlier bracket openers are closed, in code, or in a prior block", () => {
    expect(markdownWithNativeMath("前面闭合 \\(a\\)，后面求$x$的值")).toBe(
      "前面闭合 \\(a\\)，后面求\\(x\\)的值",
    );
    expect(markdownWithNativeMath("前面 `\\(abc` 代码，后面求$x$的值")).toBe(
      "前面 `\\(abc` 代码，后面求\\(x\\)的值",
    );
    expect(markdownWithNativeMath("第一段未闭合 \\(abc\n\n第二段求$x$的值")).toBe(
      "第一段未闭合 \\(abc\n\n第二段求\\(x\\)的值",
    );
  });

  it("keeps TeX formulas intact through HTML and file-link preprocessing without turning code paths into math", () => {
    const renderWithMath = (markdown: string) =>
      markdownWithNativeMath(
        markdownForNativeRendering(markdown, ENRICHED_INLINE_FILE_LINK_REGEX, undefined, {
          math: true,
        }),
      );
    expect(renderWithMath("求$\\text{ /tmp/a.ts }$的值")).toBe("求\\(\\text{ /tmp/a.ts }\\)的值");
    expect(renderWithMath("求$\\text{<b>abc</b>}$的值")).toBe("求\\(\\text{<b>abc</b>}\\)的值");
    expect(renderWithMath("查看 `/tmp/求$x$的值.ts` 文件")).toBe(
      "查看 [/tmp/求\\$x\\$的值.ts](</tmp/求$x$的值.ts>) 文件",
    );
  });
});
