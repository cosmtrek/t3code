import { isMap, parseDocument, type Document } from "yaml";

const MEMORY_TYPES = ["user", "feedback", "project", "reference"] as const;

export function parseMemoryEntry(text: string) {
  const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(text);
  if (header?.index !== 0) return null;
  const doc = parseDocument(header[1] ?? "");
  return { doc, body: text.slice(header[0].length) };
}

export function memoryType(doc: Document) {
  const value: unknown = doc.has("type") ? doc.get("type") : doc.getIn(["metadata", "type"]);
  return MEMORY_TYPES.find((type) => type === (value === "context" ? "project" : value));
}

export function normalizeMemoryEntry({
  doc,
  body,
}: NonNullable<ReturnType<typeof parseMemoryEntry>>) {
  const type = memoryType(doc);
  if (doc.errors.length > 0 || type === undefined) return null;
  if (!doc.has("type") && doc.getIn(["metadata", "type"]) === type) return {};
  doc.delete("type");
  if (!isMap(doc.get("metadata", true))) doc.set("metadata", doc.createNode({}));
  doc.setIn(["metadata", "type"], type);
  return { normalized: `---\n${doc.toString({ directives: false })}---\n${body}` };
}
