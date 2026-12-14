import { parseMarkdownWithMath } from "@t3tools/shared/markdownMath";
import type { Nodes } from "mdast";

function quoteText(node: Nodes, markdown: string, offset: number): string {
  if (node.type === "inlineMath" || node.type === "math") {
    return node.position
      ? markdown.slice(
          (node.position.start.offset ?? 0) + offset,
          (node.position.end.offset ?? 0) + offset,
        )
      : node.value;
  }
  if ("value" in node) return node.value;
  if ("alt" in node) return node.alt ?? "";
  return "children" in node
    ? node.children
        .map((child) => quoteText(child, markdown, offset))
        .join(node.type === "paragraph" ? "" : " ")
    : "";
}

export function splitBotQuotes(markdown: string) {
  if (!/^ {0,3}>/m.test(markdown)) return null;
  const { children } = parseMarkdownWithMath(markdown);
  const offset = markdown.startsWith("\uFEFF") ? 1 : 0;
  const source = (position: NonNullable<Nodes["position"]>) =>
    markdown.slice((position.start.offset ?? 0) + offset, (position.end.offset ?? 0) + offset);
  const definitions = children.flatMap((node) =>
    node.type === "definition" && node.position ? [source(node.position)] : [],
  );
  const parts: Array<{ start: number; markdown: string; preview?: string }> = [];
  const add = (start: number, part: string, preview?: string) => {
    if (part.trim() === "") return;
    parts.push({
      start,
      markdown: definitions.length ? [part, ...definitions].join("\n\n") : part,
      ...(preview ? { preview } : {}),
    });
  };
  let cursor = 0;
  for (const node of children) {
    if (node.type !== "blockquote") continue;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    const preview = quoteText(node, markdown, offset).replace(/\s+/g, " ").trim();
    if (
      start === undefined ||
      end === undefined ||
      !preview ||
      /^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?: |$)/i.test(preview)
    )
      continue;
    add(cursor, markdown.slice(cursor, start + offset));
    add(start + offset, markdown.slice(start + offset, end + offset), preview);
    cursor = end + offset;
  }
  if (cursor === 0) return null;
  add(cursor, markdown.slice(cursor));
  return parts;
}
