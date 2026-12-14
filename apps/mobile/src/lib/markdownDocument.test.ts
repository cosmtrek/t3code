import { describe, expect, it } from "vite-plus/test";

import { ENRICHED_INLINE_FILE_LINK_REGEX } from "./enrichedLinkPresentation";
import { markdownForNativeRendering, markdownWithNativeMath } from "./markdownDocument";
import { parseEnrichedMarkdown } from "./parseEnrichedMarkdown.test-support";

const render = (markdown: string) =>
  markdownForNativeRendering(markdown, ENRICHED_INLINE_FILE_LINK_REGEX);

describe("bare URLs next to CJK text", () => {
  it.each([
    [
      "参考链接：https://github.com/pingdotgg/t3code",
      "参考链接：<https://github.com/pingdotgg/t3code>",
    ],
    [
      "详见 https://github.com/pingdotgg/t3code，这里有说明",
      "详见 <https://github.com/pingdotgg/t3code>，这里有说明",
    ],
  ])("are wrapped for the native renderer: %s", (markdown, expected) => {
    expect(render(markdown)).toBe(expected);
  });

  it.each(["Control: see https://github.com/pingdotgg/t3code here", "参考：<https://example.com>"])(
    "are left alone when md4c already decides them: %s",
    (markdown) => {
      expect(render(markdown)).toBe(markdown);
    },
  );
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
        markdownForNativeRendering(markdown, ENRICHED_INLINE_FILE_LINK_REGEX, { math: true }),
      );
    expect(renderWithMath("求$\\text{ /tmp/a.ts }$的值")).toBe("求\\(\\text{ /tmp/a.ts }\\)的值");
    expect(renderWithMath("求$\\text{<b>abc</b>}$的值")).toBe("求\\(\\text{<b>abc</b>}\\)的值");
    expect(renderWithMath("查看 `/tmp/求$x$的值.ts` 文件")).toBe(
      "查看 [/tmp/求\\$x\\$的值.ts](</tmp/求$x$的值.ts>) 文件",
    );
  });
});
