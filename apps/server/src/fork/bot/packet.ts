/**
 * The wake packet: everything a fresh provider session needs, so no turn depends on what an
 * earlier session left; within a session, only what changed. Pure, so its shape and caps are
 * tested without a server.
 */
import {
  getProviderAttachmentLimitError,
  type ChatAttachment,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import {
  collectAssistantCitations,
  expandAssistantCitationsForProvider,
} from "@t3tools/shared/assistantCitations";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { describeSchedule } from "./routines.ts";
import type { NoteFile, Skill } from "./BotFiles.ts";
import type {
  ChatMessage,
  InboxFollowUp,
  Item,
  MemoryNote,
  OwnedThread,
  Question,
  Routine,
} from "./store.ts";

/** Chat before the new messages; older chat lives in the work thread or is not needed. */
export const RECENT_CHAT_LIMIT = 10;
/** One chat message in the packet; a longer one is cut, its rest stays in the chat. */
const MESSAGE_CHARS = 2_000;
/** Events past this many are counted, not listed. */
const EVENT_LIMIT = 30;
const STALE_AFTER_DAYS = 7;
/** Note files named in the packet; the bot lists the folder for the rest. */
const NOTES_LISTED = 20;

/** Share of a thread's context past which it should start on a fresh one. */
export const FRESH_AT = 0.7;

/**
 * How full a thread's current provider session is, from its latest reported usage; null when
 * its provider reports none. A fresh send starts a new session, which starts from empty.
 */
export function contextFill(
  records: Pick<OrchestrationV2ThreadProjection, "thread" | "providerTurns">,
): { readonly used: number; readonly max: number } | null {
  const usage = records.providerTurns
    .filter(
      (turn) =>
        turn.providerThreadId === records.thread.activeProviderThreadId &&
        turn.tokenUsage !== undefined,
    )
    .map((turn) => turn.tokenUsage!)
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];
  const max = usage?.autoCompactThreshold ?? usage?.maxTokens;
  return usage === undefined || !max ? null : { used: usage.usedTokens, max };
}

export const followUpAssigned = (
  itemId: number,
  followUp: InboxFollowUp,
  note: string,
  tool: string,
) => {
  const assignment = `followup.assigned item #${itemId} ${JSON.stringify(followUp)}`;
  const direction = `For a reply, run \`${tool} ${followUp.channelId} draft ${itemId} <text>\` to ask for approval.`;
  return [assignment, ...(note ? [`Note: ${JSON.stringify(note)}.`] : []), direction].join(" ");
};

export interface Notebook {
  readonly items: ReadonlyArray<Item>;
  readonly threads: ReadonlyArray<OwnedThread & { readonly title: string | null }>;
  readonly routines: ReadonlyArray<Routine>;
  readonly memory: ReadonlyArray<MemoryNote>;
}

export interface PacketInput {
  readonly name: string;
  readonly role: string;
  /** The tool command, ready to run: the CLI's path and this bot's id. */
  readonly tool: string;
  readonly notebook: Notebook;
  /** The bot's notes folder and what is in it, newest first. */
  readonly notesPath: string;
  readonly notes: ReadonlyArray<NoteFile>;
  /** Where it writes its own skills and shared ones, and those it has. */
  readonly skillsPath: string;
  readonly sharedSkillsPath: string;
  readonly skills: ReadonlyArray<Pick<Skill, "name" | "description" | "path" | "shared">>;
  /** Its questions the user has not answered yet. */
  readonly questions: ReadonlyArray<Pick<Question, "id" | "text">>;
  /** Messages already answered, oldest first. */
  readonly recentChat: ReadonlyArray<ChatMessage>;
  /** User messages this turn answers, oldest first. */
  readonly newMessages: ReadonlyArray<ChatMessage>;
  readonly attachmentsDir: string;
  /** What happened since the last turn, oldest first. */
  readonly events: ReadonlyArray<string>;
  /** Set on the first turn of a day: list items untouched for a week. */
  readonly now: Date;
  readonly firstTurnToday: boolean;
  /** Brief lines for the connectors it has on, such as chat channels. */
  readonly connectors: ReadonlyArray<string>;
  /** The flags of the model its threads run on unless it names another. */
  readonly threadModel: string;
}

const clip = (value: string, chars = MESSAGE_CHARS) =>
  value.length > chars ? `${value.slice(0, chars)}… (cut)` : value;

const speaker = (message: ChatMessage) =>
  message.role === "user" ? "the user" : message.role === "bot" ? "you" : "error";

/** Citations expand as they do for a thread turn; only the user's own words are cut. */
const line = (
  message: ChatMessage,
  attachmentsDir: string,
  nativeIds?: ReadonlySet<ChatAttachment["id"]>,
) => {
  const expanded = expandAssistantCitationsForProvider(message.text);
  const data = expanded.indexOf("\n\n<assistant_citations>");
  const words = data === -1 ? expanded : expanded.slice(0, data);
  const citations = data === -1 ? "" : expanded.slice(data);
  const pages = (message.renders ?? []).map((render) => ` [page shown: ${render.title}]`).join("");
  return `- ${speaker(message)} (${message.createdAt}):${pages} ${clip(words)}${attachmentLabels(message.attachments ?? [], attachmentsDir, nativeIds)}${citations}`;
};

export function attachmentLabels(
  attachments: ReadonlyArray<ChatAttachment>,
  attachmentsDir: string,
  nativeIds?: ReadonlySet<ChatAttachment["id"]>,
): string {
  return attachments
    .map((attachment) => {
      const path = resolveAttachmentPath({ attachmentsDir, attachment });
      const delivery = nativeIds?.has(attachment.id) === false ? "path only: " : "";
      return ` [attachment: ${JSON.stringify(attachment.name)} (${delivery}${path === null ? "path unavailable" : JSON.stringify(path)})]`;
    })
    .join("");
}

/** A message as one line of plain text, its citations as their quoted words and comments. */
export function chatPreview(text: string): string {
  let plain = "";
  let cursor = 0;
  for (const { citation, start, end } of collectAssistantCitations(text)) {
    const comment = citation.comment ? ` (${citation.comment})` : "";
    plain += `${text.slice(cursor, start)} "${citation.text.trim()}"${comment} `;
    cursor = end;
  }
  return `${plain}${text.slice(cursor)}`.replace(/\s+/g, " ").trim();
}

/** The open notebook: what `t3bot notebook` prints and every packet carries. */
export function renderNotebook(notebook: Notebook): string {
  const open = notebook.items.filter((item) => item.status !== "done" && !item.setAside);
  const threadsOf = (itemId: number) =>
    notebook.threads
      .filter((thread) => thread.itemId === itemId)
      .map(
        (thread) =>
          `    thread ${thread.threadId} "${thread.title ?? "untitled"}" (follow ${thread.follow})`,
      );
  const itemLines = open.flatMap((item) => [
    `  #${item.id} [${item.status}] ${item.title}${item.note ? ` - ${item.note}` : ""}`,
    ...threadsOf(item.id),
  ]);
  const otherThreads = notebook.threads
    .filter((thread) => thread.itemId === null)
    .map(
      (thread) =>
        `  thread ${thread.threadId} "${thread.title ?? "untitled"}" (follow ${thread.follow})`,
    );
  return [
    "Items:",
    ...(itemLines.length === 0 ? ["  (none)"] : itemLines),
    ...(otherThreads.length > 0 ? ["Threads not tied to an item:", ...otherThreads] : []),
    "Routines:",
    ...(notebook.routines.length === 0
      ? ["  (none)"]
      : notebook.routines.map(
          (routine) =>
            `  ${routine.id}: ${describeSchedule(routine.schedule)} "${routine.title}" - ${clip(routine.prompt, 300)}`,
        )),
    "Memory:",
    ...(notebook.memory.length === 0
      ? ["  (none)"]
      : notebook.memory.map((note) => `  ${note.id}: ${note.text}`)),
  ].join("\n");
}

/**
 * The parts of a packet the provider session keeps once it has seen them: a turn in the same
 * session repeats only those that changed since.
 */
export type PacketSections = Readonly<
  Record<"brief" | "notebook" | "notes" | "skills" | "questions", string>
>;

export interface Packet {
  readonly text: string;
  readonly sections: PacketSections;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}

/**
 * The full packet when `seen` is null (a fresh provider session), otherwise only what is new to
 * a session that holds the earlier turns: changed sections, events, and the new messages.
 */
export function buildPacket(input: PacketInput, seen: PacketSections | null = null): Packet {
  const attachments: ChatAttachment[] = [];
  const nativeIds = new Set<ChatAttachment["id"]>();
  for (const message of input.newMessages) {
    for (const attachment of message.attachments ?? []) {
      if (
        nativeIds.has(attachment.id) ||
        getProviderAttachmentLimitError([...attachments, attachment])
      )
        continue;
      attachments.push(attachment);
      nativeIds.add(attachment.id);
    }
  }
  const role = input.role.trim();
  const recent = input.recentChat
    .slice(-RECENT_CHAT_LIMIT)
    .filter((message) => message.role !== "error");
  const staleBefore = input.now.getTime() - STALE_AFTER_DAYS * 86_400_000;
  const stale = input.firstTurnToday
    ? input.notebook.items.filter(
        (item) =>
          item.status !== "done" && !item.setAside && Date.parse(item.updatedAt) < staleBefore,
      )
    : [];
  const events = input.events.slice(0, EVENT_LIMIT);
  const moreEvents = input.events.length - events.length;
  const sections: PacketSections = {
    brief: [
      role === ""
        ? "The user has not written your role yet. Work from the chat and your notebook, and ask when your job is unclear."
        : `Your role, in the user's words:\n${role}`,
      "",
      `How to act: only through \`${input.tool}\` from your shell (\`${input.tool} help\` lists commands).`,
      "- This thread is your workspace; the user does not read it. Your last message in a turn is",
      "  posted to the user. When nothing is worth telling them, end with exactly NO_REPLY.",
      "  Use `say` only to post something before the turn ends.",
      "- Your conversation here is reset often. Before you stop, write down what you must remember,",
      "  each in its one place:",
      "  - role: what the user wants from you - your job, scope, and rules for how to act",
      '    ("always...", "never...", "ask me before..."). The user owns it: when they give you',
      "    a rule, add it with `role add` (they approve it), never as memory. A rule says what",
      "    to do or not; steps for how to do a task go in a skill (below), even when the user gave",
      "    them and wants them followed every time.",
      "  - memory: facts you found about the world - paths, ids, who owns what, how things are set",
      "    up. One per line; rewrite one that changed, remove one that no longer holds.",
      "  - items for work in progress, routines for anything periodic. When talking to the user,",
      "    refer to items by their title, never by internal numeric IDs like `Item #7` or `#7`",
      "    (use numeric IDs only in CLI commands like `item edit <id>` or `item done <id>`).",
      "    Keep item notes short and human-readable (current progress or next step); never dump",
      "    raw internal thread IDs (like `mcp:launch:...`) into notes, since threads are already",
      "    linked to the item.",
      `  - notes: longer findings, checklists, drafts, as Markdown files in ${input.notesPath},`,
      "    read when needed; a memory line can point to one. Keep nothing in other memory tools.",
      "- Skills are how-tos you write for yourself: when you have worked out a procedure you will",
      `  repeat, write it as ${input.skillsPath}/<name>/SKILL.md, starting with frontmatter`,
      "  (`name:` and a one-line `description:` saying when it applies). Put one useful to every",
      `  bot in ${input.sharedSkillsPath}/<name>/ instead. Fix a skill when it turns out wrong.`,
      "  Every turn lists your skills, so they need no memory line. Read a skill's SKILL.md",
      "  before a task it applies to.",
      "- Do real work in threads you start with `thread start`, not here. They wake you when they",
      "  stop, so start one and end your turn; never wait on it. They run on",
      `  \`${input.threadModel}\` unless you pass others.`,
      "- While a thread you follow `now` runs, the chat shows the user you are working and its",
      "  latest progress. So when you hand it what they asked, end with NO_REPLY rather than",
      "  saying you started; reply when it reports back.",
      "- A thread that stopped reports its last message to you. Trust what it found and pass it",
      "  on; check again only what looks wrong or is missing.",
      "- Before giving a thread more work, see how full its context is with `thread read`; when",
      "  `thread send` or `thread read` says so, send with `--fresh` so it does not compact.",
      "- A thread you start, or send with `--fresh`, gets a read-only block before your text: the",
      "  `## For workers` section of your role (rules every worker must follow; keep it short),",
      "  and the notes and skills you name with `--context note:<file>` or `skill:<name>`, by",
      "  path only. Name only what the task needs; put everything else in the prompt itself.",
      "- Give a prompt or message on stdin with `-` and a quoted heredoc (`<<'EOF'`), or with",
      "  `--prompt-file <file>`, never as shell arguments: the shell runs backticks and `$(...)`",
      "  in them, so code names vanish from the text the worker gets.",
      "- To pass the user's image or file on to a thread, add `--attach <path>` to `thread start`",
      "  or `thread send`, with the path its attachment line shows; describing it is not enough.",
      ...input.connectors,
    ].join("\n"),
    notebook: renderNotebook(input.notebook),
    notes: [
      `Notes (${input.notesPath}):`,
      ...(input.notes.length === 0
        ? ["  (none)"]
        : input.notes
            .slice(0, NOTES_LISTED)
            // The edit time is shown so an edit that keeps the size still refreshes this section.
            .map((note) => `  ${note.name} (${note.bytes} bytes, edited ${note.updatedAt})`)),
    ].join("\n"),
    skills: [
      "Skills:",
      ...(input.skills.length === 0
        ? ["  (none yet)"]
        : input.skills.map(
            (skill) =>
              `  ${skill.name}${skill.shared ? " (shared)" : ""}: ${skill.description || "(no description)"} - ${skill.path}`,
          )),
    ].join("\n"),
    questions:
      input.questions.length > 0
        ? [
            "Waiting for the user's answer:",
            ...input.questions.map(
              (question) =>
                `  question ${question.id}: ${clip(question.text.split("\n", 1)[0]!, 200)}`,
            ),
          ].join("\n")
        : seen !== null && seen.questions !== ""
          ? "Waiting for the user's answer: (nothing now)"
          : "",
  };
  const changed = (key: keyof PacketSections) =>
    sections[key] !== "" && (seen === null || sections[key] !== seen[key]) ? [sections[key]] : [];
  const fresh = seen === null;
  const text = [
    fresh
      ? `You are ${input.name}, a bot working for the user in T3 Code. It is ${input.now.toString()}.`
      : `It is ${input.now.toString()}. Your role and rules are as earlier in this conversation; only what changed since your last turn follows. Your last message still goes to the user, or NO_REPLY.`,
    ...(fresh
      ? [sections.brief, ""]
      : changed("brief").map((brief) => `Your brief changed:\n${brief}\n`)),
    ...changed("notebook"),
    ...changed("notes"),
    ...changed("skills"),
    ...changed("questions"),
    ...(stale.length > 0
      ? [
          "",
          `Stale (untouched for ${STALE_AFTER_DAYS} days; take a step, ask, or close it):`,
          ...stale.map((item) => `  #${item.id} ${item.title}`),
        ]
      : []),
    // A continuing session already holds the chat; only a fresh one needs it back.
    ...(fresh && recent.length > 0
      ? [
          "",
          "Recent chat with the user:",
          ...recent.map((message) => line(message, input.attachmentsDir)),
        ]
      : []),
    ...(events.length > 0
      ? [
          "",
          "What happened since your last turn:",
          ...events.map((event) => `- ${event}`),
          ...(moreEvents > 0 ? [`- and ${moreEvents} more`] : []),
        ]
      : []),
    ...(input.newMessages.length > 0
      ? [
          "",
          "New from the user:",
          ...input.newMessages.map((message) => line(message, input.attachmentsDir, nativeIds)),
        ]
      : []),
  ].join("\n");
  return { text, sections, attachments };
}

/** The role's `## For workers` section: rules the bot wants every thread it starts to follow. */
const WORKER_RULES_CHARS = 1_500;

export function workerRules(role: string): string {
  const lines = role.split("\n");
  const start = lines.findIndex((text) => /^##\s+for workers\s*$/i.test(text.trim()));
  if (start === -1) return "";
  const end = lines.findIndex((text, index) => index > start && /^#{1,2}\s/.test(text.trim()));
  return clip(
    lines
      .slice(start + 1, end === -1 ? undefined : end)
      .join("\n")
      .trim(),
    WORKER_RULES_CHARS,
  );
}

export interface WorkerPreambleInput {
  readonly botName: string;
  readonly role: string;
  /** `note:<file>`, `skill:<name>`, or a bare name, tried as a note and then as a skill. */
  readonly context: ReadonlyArray<string>;
  readonly workspacePath: string;
  readonly notesPath: string;
  readonly notes: ReadonlyArray<Pick<NoteFile, "name" | "bytes">>;
  readonly skills: ReadonlyArray<Pick<Skill, "name" | "description" | "path">>;
}

/** Splits repeated or comma-separated `--context` values into specs. */
export const contextSpecs = (values: ReadonlyArray<string>) =>
  values.flatMap((value) => value.split(",").map((spec) => spec.trim())).filter(Boolean);

/**
 * What a thread a bot starts needs from the bot, and only that: its rules for workers, and an
 * index of the notes and skills it named, by path, never their contents. Context flows one way;
 * the worker reads, and never writes, the bot's workspace. Empty when there is nothing to add.
 */
export function buildWorkerPreamble(
  input: WorkerPreambleInput,
): { readonly text: string } | { readonly unknown: ReadonlyArray<string> } {
  const references: string[] = [];
  const unknown: string[] = [];
  const noteLine = (name: string) => {
    const note = input.notes.find(
      (candidate) => candidate.name === name || candidate.name === `${name}.md`,
    );
    return note === undefined
      ? null
      : `- note ${note.name} (${note.bytes} bytes): ${input.notesPath}/${note.name}`;
  };
  const skillLine = (name: string) => {
    const skill = input.skills.find((candidate) => candidate.name === name);
    return skill === undefined
      ? null
      : `- skill ${skill.name}: ${clip(skill.description || "(no description)", 200)} - ${skill.path}`;
  };
  for (const spec of new Set(input.context)) {
    const [kind, name] = /^(note|skill):(.+)$/.exec(spec)?.slice(1) ?? [null, spec];
    const found =
      kind === "note"
        ? noteLine(name!)
        : kind === "skill"
          ? skillLine(name!)
          : (noteLine(spec) ?? skillLine(spec));
    if (found === null) unknown.push(spec);
    else if (!references.includes(found)) references.push(found);
  }
  if (unknown.length > 0) return { unknown };
  const rules = workerRules(input.role);
  if (rules === "" && references.length === 0) return { text: "" };
  return {
    text: [
      '<bot_context readonly="true">',
      `${input.botName}, the bot that started this thread, gives you this context.`,
      ...(rules === "" ? [] : ["", "Rules for this work:", rules]),
      ...(references.length === 0
        ? []
        : ["", "Reference files: read the ones your task needs.", ...references]),
      "",
      `These files are read-only to you: do not create, edit, or delete anything under ${input.workspacePath}.`,
      "</bot_context>",
    ].join("\n"),
  };
}
