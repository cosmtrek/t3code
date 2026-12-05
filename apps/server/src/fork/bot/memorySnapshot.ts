// @effect-diagnostics nodeBuiltinImport:off -- Snapshot validation needs no-follow filesystem operations.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { BOT_MEMORY_INDEX } from "@t3tools/fork-client/bots";
import { parseDocument } from "yaml";
import type { MemoryChange } from "./store.ts";

export const FORGOTTEN = "_forgotten.md";

const MAX_BYTES = 16 * 1024;
const MAX_FILES = 10;
export const MEMORY_SECRET =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,})\b/;
const TYPES = new Set(["user", "feedback", "context", "reference"]);

function validEntry(text: string) {
  const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(text);
  if (header?.index !== 0) return false;
  const doc = parseDocument(header[1] ?? "");
  if (doc.errors.length > 0) return false;
  const name: unknown = doc.get("name");
  const description: unknown = doc.get("description");
  const type: unknown = doc.get("type");
  return (
    typeof name === "string" &&
    name.trim() !== "" &&
    typeof description === "string" &&
    description.trim() !== "" &&
    typeof type === "string" &&
    TYPES.has(type)
  );
}

async function stat(path: string) {
  try {
    return await NodeFSP.lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function names(path: string) {
  return (await stat(path))?.isDirectory() ? (await NodeFSP.readdir(path)).sort() : [];
}

const copy = (from: string, to: string) =>
  NodeFSP.cp(from, to, { recursive: true, verbatimSymlinks: true });
const remove = (path: string) => NodeFSP.rm(path, { force: true, recursive: true });

async function replace(from: string, to: string) {
  await remove(to);
  if ((await stat(from)) !== null) await copy(from, to);
}

async function fingerprint(path: string): Promise<string | null> {
  const info = await stat(path);
  if (info === null) return null;
  if (info.isSymbolicLink()) return `link:${await NodeFSP.readlink(path)}`;
  const hash = NodeCrypto.createHash("sha256");
  if (info.isFile()) {
    for await (const chunk of (await NodeFSP.open(path)).createReadStream()) hash.update(chunk);
    return `file:${hash.digest("hex")}`;
  }
  if (info.isDirectory()) {
    for (const name of await names(path)) {
      hash.update(JSON.stringify([name, await fingerprint(NodePath.join(path, name))]));
    }
    return `dir:${hash.digest("hex")}`;
  }
  return `special:${info.mode}`;
}

export async function memoryDigest(base: string) {
  const hash = NodeCrypto.createHash("sha256");
  for (const name of await names(base)) {
    if (name !== BOT_MEMORY_INDEX) {
      hash.update(JSON.stringify([name, await fingerprint(NodePath.join(base, name))]));
    }
  }
  return hash.digest("hex");
}

export const emptyMemoryDigest = NodeCrypto.createHash("sha256").digest("hex");

export async function takeMemorySnapshot(base: string, snapshot: string) {
  if (!(await stat(base))?.isDirectory()) throw new Error("Expected a memory directory.");
  await replace(base, snapshot);
}

export const dropMemorySnapshot = remove;
export async function restoreMemorySnapshot(snapshot: string, base: string) {
  if (!(await stat(snapshot))?.isDirectory())
    throw new Error("Memory snapshot directory is missing.");
  await replace(snapshot, base);
}

export async function readMemoryInstructions(file: string) {
  const info = await stat(file);
  if (info === null) return { text: "", invalid: false };
  if (!info.isFile() || info.nlink !== 1) return { text: null, invalid: true };
  return { text: await NodeFSP.readFile(file, "utf8"), invalid: false };
}

export async function restoreMemoryChange(snapshot: string, base: string, file: string) {
  if (file === ".") return restoreMemorySnapshot(snapshot, base);
  await replace(NodePath.join(snapshot, file), NodePath.join(base, file));
}

export async function removeUnsafeInstructions(file: string) {
  if ((await stat(file))?.isDirectory()) await remove(file);
}

async function logText(path: string, info: Awaited<ReturnType<typeof stat>>) {
  if (info === null) return null;
  if (!info.isFile())
    return `[${info.isSymbolicLink() ? "Symbolic link" : info.isDirectory() ? "Directory" : "Special file"}]`;
  if (info.size > MAX_BYTES) return `[File exceeds ${MAX_BYTES} bytes]`;
  const text = await NodeFSP.readFile(path, "utf8");
  return MEMORY_SECRET.test(text) ? "[Redacted credential]" : text;
}

export async function validateMemorySnapshot(snapshot: string, base: string) {
  const changes: Array<MemoryChange> = [];
  const baseInfo = await stat(base);
  if (!baseInfo?.isDirectory()) {
    return [
      {
        file: ".",
        operation: baseInfo === null ? "delete" : "edit",
        before: "[Memory directory]",
        after: baseInfo === null ? null : "[Invalid memory directory]",
        restored: true,
        flagged: baseInfo === null,
      },
    ] satisfies Array<MemoryChange>;
  }
  const files = [...new Set([...(await names(snapshot)), ...(await names(base))])].sort();
  let accepted = 0;
  for (const file of files) {
    const before = NodePath.join(snapshot, file);
    const after = NodePath.join(base, file);
    const previous = await stat(before);
    const current = await stat(after);
    const same = (await fingerprint(before)) === (await fingerprint(after));
    if (same && (!current?.isFile() || current.nlink === 1)) continue;
    const beforeText = await logText(before, previous);
    const afterText = await logText(after, current);
    const recognized = !file.startsWith(".") && NodePath.extname(file).toLowerCase() === ".md";
    const allowed =
      recognized &&
      file.toLowerCase() !== BOT_MEMORY_INDEX.toLowerCase() &&
      (previous === null || previous.isFile()) &&
      (current === null ||
        (current.isFile() &&
          current.nlink === 1 &&
          current.size <= MAX_BYTES &&
          afterText !== null &&
          afterText !== "[Redacted credential]" &&
          (file === FORGOTTEN || validEntry(afterText))));
    const restored = !allowed || accepted >= MAX_FILES;
    if (!restored) accepted++;
    changes.push({
      file,
      operation: previous === null ? "add" : current === null ? "delete" : "edit",
      before: beforeText,
      after: afterText,
      restored,
      flagged: current === null || (previous !== null && current.size * 2 < previous.size),
    });
  }
  return changes;
}
