/**
 * The wake packet: everything a fresh provider session needs, so no turn depends on what an
 * earlier session left; within a session, only what changed. Pure, so its shape and caps are
 * tested without a server.
 */
import {
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  type ChatAttachment,
} from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import {
  collectAssistantCitations,
  expandAssistantCitationsForProvider,
} from "@t3tools/shared/assistantCitations";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { shellQuote } from "./shellQuote.ts";
import { describeSchedule } from "./routines.ts";
import type { Skill } from "./BotFiles.ts";
import type {
  ChatMessage,
  InboxFollowUp,
  Item,
  OwnedThread,
  Question,
  Routine,
  WorkerUserWords,
} from "./store.ts";

/** Chat before the new messages; older chat lives in the work thread or is not needed. */
export const RECENT_CHAT_LIMIT = 10;
/** One chat message in the packet; a longer one is cut, its rest stays in the chat. */
const MESSAGE_CHARS = 2_000;
/** Events past this many are counted, not listed. */
export const EVENT_LIMIT = 30;
const STALE_AFTER_DAYS = 7;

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
  const title = `Its title is pending. This turn, run \`${tool} item edit ${itemId} --title <title>\` with one line naming the user's goal in their language.`;
  const direction = `For a reply, run \`${tool} ${shellQuote(followUp.channelId)} send --reply-to ${shellQuote(followUp.anchorMessageId)} -- ${shellQuote(followUp.conversationId)} <text>\` to ask for approval.`;
  return [assignment, title, ...(note ? [`Note: ${JSON.stringify(note)}.`] : []), direction].join(
    " ",
  );
};

export interface PacketInput {
  readonly name: string;
  readonly instructions: string;
  /** The tool command, ready to run: the CLI's path and this bot's id. */
  readonly tool: string;
  readonly workspace: {
    readonly items: ReadonlyArray<Item>;
    readonly threads: ReadonlyArray<
      Pick<OwnedThread, "threadId" | "itemId" | "routineId" | "follow"> & {
        readonly title: string | null;
      }
    >;
    readonly routines: ReadonlyArray<Routine>;
  };
  readonly memoryPath: string;
  readonly memoryIndex: string;
  /** Where it writes its own skills and shared ones, and those it has. */
  readonly skillsPath: string;
  readonly sharedSkillsPath: string;
  readonly skills: ReadonlyArray<Pick<Skill, "name" | "description" | "path" | "bytes" | "shared">>;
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

const section = (title: string, lines: ReadonlyArray<string>) =>
  `## ${title}\n\n${lines.length === 0 ? "(none)" : lines.join("\n")}`;

type ItemSummary = Pick<Item, "id" | "status" | "title" | "titlePending" | "note">;

const renderItem = (item: ItemSummary) =>
  `#${item.id} [${item.status}${item.titlePending ? ", title pending" : ""}] ${item.title}${item.note ? ` - ${item.note}` : ""}`;

const renderThread = (thread: PacketInput["workspace"]["threads"][number]) =>
  `thread ${thread.threadId} "${thread.title ?? "untitled"}"${thread.routineId === null ? "" : ` for routine #${thread.routineId}`} (follow ${thread.follow})`;

function itemLists(workspace: PacketInput["workspace"]) {
  const open = workspace.items.filter((item) => item.status !== "done" && !item.setAside);
  const items = open.flatMap((item) => [
    `  ${renderItem(item)}`,
    ...workspace.threads
      .filter((thread) => thread.itemId === item.id)
      .map((thread) => `    ${renderThread(thread)}`),
  ]);
  const unlinked = workspace.threads
    .filter((thread) => thread.itemId === null)
    .map((thread) => `  ${renderThread(thread)}`);
  return { items, unlinked };
}

const routineLine = (routine: Routine) =>
  `  ${routine.id}: ${describeSchedule(routine.schedule)} "${routine.title}"`;

const renderMemory = ({
  memoryPath,
  memoryIndex,
}: Pick<PacketInput, "memoryPath" | "memoryIndex">) =>
  section("Memory", [
    `Read individual files from ${memoryPath} when needed. This directory is read-only to you.`,
    "",
    memoryIndex || "(none)",
  ]);

const renderInstructions = (instructions: string, worker = false) =>
  section(
    "Instructions",
    worker
      ? ["(Rules about how the bot hands off work do not apply to you.)", "", instructions]
      : ["In the user's words:", "", instructions],
  );

function renderReferences({ skills }: Pick<PacketInput, "skills">) {
  return section(
    "Reference files",
    skills.map(
      (skill) =>
        `- skill ${skill.name}${skill.shared ? " (shared)" : ""} (${skill.description || `${skill.bytes} bytes`}): ${skill.path}`,
    ),
  );
}

/** The open workspace printed by `t3bot workspace`. */
export function renderWorkspace(workspace: PacketInput["workspace"], memoryIndex: string): string {
  const { items, unlinked } = itemLists(workspace);
  const routines = workspace.routines.map(
    (routine) => `${routineLine(routine)} - ${clip(routine.prompt, 300)}`,
  );
  return [
    "Items:",
    ...(items.length === 0 ? ["  (none)"] : items),
    ...(unlinked.length > 0 ? ["Threads not tied to an item:", ...unlinked] : []),
    "Routines:",
    ...(routines.length === 0 ? ["  (none)"] : routines),
    "Memory:",
    memoryIndex || "  (none)",
  ].join("\n");
}

/**
 * The parts of a packet the provider session keeps once it has seen them: a turn in the same
 * session repeats only those that changed since.
 */
export type PacketSections = Readonly<
  Record<
    "howToAct" | "instructions" | "items" | "routines" | "memory" | "referenceFiles" | "questions",
    string
  >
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
export function buildPacket(
  input: PacketInput,
  seen: Partial<PacketSections> | null = null,
): Packet {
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
  const instructions = input.instructions.trim();
  const recent = input.recentChat
    .slice(-RECENT_CHAT_LIMIT)
    .filter((message) => message.role !== "error");
  const staleBefore = input.now.getTime() - STALE_AFTER_DAYS * 86_400_000;
  const stale = input.firstTurnToday
    ? input.workspace.items.filter(
        (item) =>
          item.status !== "done" && !item.setAside && Date.parse(item.updatedAt) < staleBefore,
      )
    : [];
  const events = input.events.slice(0, EVENT_LIMIT);
  const moreEvents = input.events.length - events.length;
  const { items, unlinked } = itemLists(input.workspace);
  const questionsTitle = "Waiting for the user's answer";
  const sections: PacketSections = {
    instructions: renderInstructions(
      instructions ||
        "The user has not given you instructions yet. Work from the chat and your workspace, and ask when your job is unclear.",
    ),
    howToAct: section("How to act", [
      `How to act: only through \`${input.tool}\` from your shell (\`${input.tool} help\` lists commands).`,
      `For multidimensional comparisons, architecture or flow diagrams, and structured long-form breakdowns, prefer \`${input.tool} render\`. Wait for it to succeed before saying anything with say or ending the turn. Use \`${input.tool} render --from-thread\` to publish a Worker's page. HTML Sandbox 2.0 is offline: use inline JS/CSS/SVG, Canvas, and data URIs. External resources, network APIs, popups, downloads, and subframes are blocked. Read with window.t3ui.getState(defaultState), replace state or pass an updater to setState(nextOrUpdater) (64 KiB UTF-8 JSON max), and subscribe with onStateChange(fn). Use fillDraft(text) to populate the draft and sendMessage(text) to request user confirmation.`,
      `When writing HTML, use T3's \`:root\` theme CSS variables instead of fixed colors. See \`${input.tool} render --help\` for the variable list and layout rules.`,
      "- This thread is where you think. The user does not read it. Your last message in a turn is",
      "  posted to the user. When nothing is worth telling them, end with exactly NO_REPLY.",
      "  Use `say` only to post something before the turn ends.",
      "- Use `instructions add <rule>` to append each rule the user gives you about how to act.",
      "  Use `instructions edit -` to change or remove instructions only when the user asks.",
      "  Instructions contain only explicit directions about how to act. Never put facts in",
      "  instructions, even as context beside a rule. Ownership, project IDs, paths, and details",
      "  about the current setup are facts. If a message mixes rules and facts, append only the",
      `  rules with \`instructions add\` and run \`${input.tool} memory flush -\` once with the user's entire`,
      "  message verbatim on stdin so the memory thread can keep the facts. For example, save",
      "  'ask me before releasing' as a rule and leave who owns staging for the memory thread.",
      "  Facts and lessons are otherwise recorded automatically. Do not write to the memory directory.",
      "  - items for work in progress, routines for anything periodic. When talking to the user,",
      "    refer to items by their title, never by internal numeric IDs like `Item #7` or `#7`",
      "    (use numeric IDs only in CLI commands like `item edit <id>` or `item done <id>`).",
      "    Keep item notes short and human-readable (current progress or next step); never dump",
      "    raw internal thread IDs (like `mcp:launch:...`) into notes, since threads are already",
      "    linked to the item.",
      "    Judge done by what the user meant, which may be before release. Ask the user if unsure.",
      "    When marking done, write the result in the note, leaving out the process and original request.",
      "    If an Inbox item's title is pending, use `item edit <id> --title <title>` this turn to name the user's goal in their language.",
      "- Write repeatable procedures as skills, including step-by-step procedures the user gives",
      "  you to follow every time. Keep those steps in a skill and use instructions for standing rules.",
      `  Write skills as ${input.skillsPath}/<name>/SKILL.md, starting with frontmatter`,
      "  (`name:` and a one-line `description:` saying when it applies). Put one useful to every",
      `  bot in ${input.sharedSkillsPath}/<name>/ instead. Fix a skill when it turns out wrong.`,
      "  `## Reference files` lists your skills every turn, so they need no memory or instructions entry. Read a skill's SKILL.md",
      "  before a task it applies to.",
      "What you do yourself, and what goes to a thread:",
      "- Yourself: answer from your workspace and the chat, look things up with a few read-only",
      "  commands, and keep your workspace. Do not edit files or run long work here: this thread",
      "  is reset often, and while a turn runs everything else waits.",
      "- A thread: work that changes things or takes long, and only when you can say what done",
      "  looks like. When you cannot, ask the user one question first. When the user has to look",
      "  and decide as it goes (design, exploring options), tell them it is better done in a",
      "  thread they drive themselves, and do not start or relay it.",
      "- Handing off: the user's words and files from this turn, your instructions, the memory index,",
      "  and skill references reach the thread on their own. Write the goal, what done",
      "  looks like. In the brief, only requirements in the user's own words are binding.",
      "  Label anything you add as a suggestion the worker may overrule. Give it a short",
      "  `--title` in the user's language.",
      "  Before `thread start`, decide which item this continues and pass `--item <id>`.",
      "  For a new goal use `--new-item <title>` and name the user's goal in their language.",
      "  For work a routine triggers for itself, pass `--routine <id>`. Choose one container.",
      `- Threads run on \`${input.threadModel}\` unless you pass others. They wake you when they`,
      "  stop, so start one and end your turn; never wait on it. When something waits for a",
      "  thread to finish, follow that thread `now`.",
      "- While a thread you follow `now` runs, the chat shows the user you are working and its",
      "  latest progress. So when you hand it what they asked, end with NO_REPLY rather than",
      "  saying you started; reply when it reports back.",
      "- When a thread reports back, check its Report against what done looks like. Use",
      "  `thread read <id>` if the Report is cut, missing, or you need more evidence. Tell the",
      "  user what the worker left unverified, what you could not check, and which questions",
      "  they need to answer. Use repeatable procedures from the Report to improve your skills.",
      `- When the user asks you to remember, forget, or correct something, run \`${input.tool} memory flush -\` with the user's exact words on stdin and reply briefly. Do not write to the memory directory yourself.`,
      "- Same goal and a full context: `thread send --fresh` (see `thread read` for how full it",
      "  is). A new goal: a new thread.",
      "- Give a prompt or message on stdin with `-` and a quoted heredoc (`<<'EOF'`), or with",
      "  `--prompt-file <file>`, never as shell arguments: the shell runs backticks and `$(...)`",
      "  in them, so code names vanish from the text the worker gets.",
      "- To pass any other file on to a thread, add `--attach <path>` to `thread start` or",
      "  `thread send`; describing it is not enough.",
      ...input.connectors,
    ]),
    items: section("Items", [
      ...(items.length === 0 && unlinked.length > 0 ? ["  (none)"] : items),
      ...(unlinked.length > 0 ? ["Threads not tied to an item:", ...unlinked] : []),
    ]),
    routines: section("Routines", input.workspace.routines.map(routineLine)),
    memory: renderMemory(input),
    referenceFiles: renderReferences(input),
    questions:
      input.questions.length === 0
        ? ""
        : section(
            questionsTitle,
            input.questions.map(
              (question) =>
                `  question ${question.id}: ${clip(question.text.split("\n", 1)[0]!, 200)}`,
            ),
          ),
  };
  const fresh = seen === null;
  const changed = Object.entries(sections).flatMap(([key, value]) => {
    const previous = seen?.[key as keyof PacketSections];
    if (value === previous) return [];
    if (value !== "") return [value];
    return previous ? [section(questionsTitle, ["(nothing now)"])] : [];
  });
  const text = [
    fresh
      ? `You are ${input.name}, a bot working for the user in T3 Code. It is ${input.now.toString()}.`
      : `It is ${input.now.toString()}. Only what changed since your last turn follows. End with your reply to the user or NO_REPLY.`,
    ...changed,
    ...(stale.length > 0
      ? [
          section("Stale", [
            `Untouched for ${STALE_AFTER_DAYS} days; take a step, ask, or close it.`,
            ...stale.map((item) => `  #${item.id} ${item.title}`),
          ]),
        ]
      : []),
    // A continuing session already holds the chat; only a fresh one needs it back.
    ...(fresh
      ? [
          section(
            "Recent chat",
            recent.map((message) => line(message, input.attachmentsDir)),
          ),
        ]
      : []),
    ...(fresh || events.length > 0
      ? [
          section("What happened", [
            ...events.map((event) => `- ${event}`),
            ...(moreEvents > 0 ? [`- and ${moreEvents} more`] : []),
          ]),
        ]
      : []),
    ...(fresh || input.newMessages.length > 0
      ? [
          section(
            "New from the user",
            input.newMessages.map((message) => line(message, input.attachmentsDir, nativeIds)),
          ),
        ]
      : []),
  ].join("\n\n");
  return { text, sections, attachments };
}

export interface WorkerContext {
  readonly workspacePath: string;
  readonly item: ItemSummary | null;
  readonly history: ReadonlyArray<{ readonly title: string; readonly reply: string | null }>;
  readonly instructions: string;
  readonly memoryPath: string;
  readonly memoryIndex: string;
  readonly skills: PacketInput["skills"];
}

export function buildWorkerMessage(
  prompt: string,
  userWords: ReadonlyArray<WorkerUserWords>,
  context?: WorkerContext,
): string | null {
  const fits = (message: string) =>
    expandAssistantCitationsForProvider(message).length <= PROVIDER_SEND_TURN_MAX_INPUT_CHARS;
  if (context === undefined && userWords.length === 0) return fits(prompt) ? prompt : null;

  const words = userWords.flatMap(({ messages, source }) =>
    messages.map(({ text }) => ({ text, source })),
  );
  const isFreshHistory = words[0]?.source !== undefined;
  const render = (userChars: (index: number) => number, historyChars: number) =>
    [
      '<bot_context readonly="true">',
      ...(words.length === 0
        ? []
        : [
            "",
            "## User's words",
            ...words.flatMap(({ text, source }, index) => {
              const label =
                source !== undefined && source !== words[index - 1]?.source
                  ? ["", source === "bot chat" ? "In bot chat:" : "In the thread:"]
                  : [];
              const chars = userChars(index);
              const location = source === "in the thread" ? "in the thread" : "in bot chat";
              const suffix = `… (full message ${location})`;
              const clipAt = isFreshHistory ? chars + suffix.length : chars;
              return [
                ...label,
                "",
                text === ""
                  ? "[The user sent an attachment.]"
                  : text.length <= clipAt
                    ? text
                    : text.slice(0, chars) + suffix,
              ];
            }),
          ]),
      ...(context?.item == null
        ? []
        : [
            "",
            section("Item", [
              renderItem(context.item),
              ...(context.history.length === 0
                ? []
                : [
                    "",
                    "Earlier threads:",
                    ...context.history.map(
                      ({ title, reply }) =>
                        `- ${clip(title, historyChars)}${reply ? `\n${clip(reply, historyChars)}` : ""}`,
                    ),
                  ]),
            ]),
          ]),
      ...(context === undefined || context.instructions.trim() === ""
        ? []
        : ["", renderInstructions(context.instructions.trim(), true)]),
      ...(context === undefined ? [] : ["", renderMemory(context)]),
      ...(context === undefined || context.skills.length === 0
        ? []
        : ["", renderReferences(context)]),
      ...(context === undefined
        ? []
        : [
            "",
            "End your final reply with a section headed exactly `## Report` (keep that heading as",
            "is), written in the user's language. Give the status (done, partly done, blocked, or",
            "needs the user), what changed with links to PRs, commits, or files, what you verified",
            "and where the evidence is, what remains unverified, decisions you made beyond the",
            "brief, and any questions the user needs to answer.",
            "Include a Worth remembering item for durable facts future workers need, such as paths,",
            "how to test, ownership, or pitfalls. Omit the item if there are none.",
            "",
            `These files are read-only to you: do not create, edit, or delete anything under ${context.workspacePath}.`,
          ]),
      "",
      "</bot_context>",
      ...(prompt === "" ? [] : ["", prompt]),
    ].join("\n");

  if (isFreshHistory) {
    const full = render(() => Infinity, MESSAGE_CHARS);
    if (fits(full)) return full;

    const compressed = render(() => 0, MESSAGE_CHARS);
    if (fits(compressed)) {
      // Find the shortest prefix to compress, keeping the newest messages whole.
      let low = 1;
      let high = words.length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (fits(render((index) => (index < middle ? 0 : Infinity), MESSAGE_CHARS))) {
          high = middle;
        } else {
          low = middle + 1;
        }
      }
      const boundary = low - 1;
      for (const chars of [MESSAGE_CHARS, 500, 120, 0]) {
        const message = render(
          (index) => (index < boundary ? 0 : index === boundary ? chars : Infinity),
          MESSAGE_CHARS,
        );
        if (fits(message)) return message;
      }
    }

    for (const historyChars of [250, 0]) {
      const message = render(() => 0, historyChars);
      if (fits(message)) return message;
    }
    return null;
  }

  for (const [userChars, historyChars] of [
    [Infinity, MESSAGE_CHARS],
    [MESSAGE_CHARS, MESSAGE_CHARS],
    [500, MESSAGE_CHARS],
    [120, MESSAGE_CHARS],
    [0, MESSAGE_CHARS],
    [0, 250],
    [0, 0],
  ] as const) {
    const message = render(() => userChars, historyChars);
    if (fits(message)) return message;
  }
  return null;
}
