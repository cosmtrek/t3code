// oxlint-disable effecttsgo/node-builtin-import -- Compares tool tokens in constant time; times are ISO text.
/**
 * What `t3bot` does. The CLI sends its arguments as they are; parsing, checks, and effects all
 * happen here, so every action a bot takes passes the same place.
 */
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import {
  BOT_MEMORY_INDEX,
  isBotThreadGraduated,
  isBotThreadSettled,
} from "@t3tools/fork-client/bots";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ChatAttachmentId,
  ChatFileAttachment,
  ChatImageAttachment,
  getProviderAttachmentLimitError,
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ChatAttachment,
} from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { HTML_RENDER_LAYOUT_GUIDE, HTML_RENDER_THEME_GUIDE } from "@t3tools/shared/htmlRender";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  attachmentFileExtension,
  createPendingAttachmentId,
  resolveAttachmentPath,
} from "../../attachmentStore.ts";
import type * as HtmlRender from "../../htmlRender/HtmlRender.ts";
import { publishBotRender, workerRenderHints } from "./render.ts";
import * as ServerConfig from "../../config.ts";
import * as DocumentText from "../../provider/DocumentText.ts";

import * as AttachmentClaims from "../../orchestration-v2/AttachmentClaims.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../../orchestration-v2/ThreadMessageIntake.ts";
import * as Project from "../../project/ProjectService.ts";
import { InboxRuntime } from "../inbox/InboxRuntime.ts";
import { describeInboxError, settleFromDelegate } from "../inbox/operations.ts";
import { BotOperationError, BotRejection, describeBotError } from "./errors.ts";
import { requestMemory, writeMemoryInstructions } from "./memoryRuns.ts";
import { BotRuntime } from "./BotRuntime.ts";
import { enabledFor, helpFor, listInstances, RESERVED_COMMANDS } from "./connectors/registry.ts";
import { textOf, toolError, type FlagSpec } from "./connectors/types.ts";
import { decide, QUESTION_TTL_MS } from "./gate.ts";
import {
  decode,
  isTerminalRunStatus,
  newId,
  nowIso,
  modelFlags,
  INSTRUCTIONS_CHARS,
  appendRule,
  toolCommand,
  type BotCore,
} from "./operations.ts";
import { buildWorkerMessage, contextFill, FRESH_AT, renderWorkspace } from "./packet.ts";
import { describeSchedule, nextDueAt, parseSchedule } from "./routines.ts";
import {
  connectorSettings,
  followUpKey,
  type BotStoreError,
  type FollowUp,
  type Item,
  type ItemStatus,
  type OwnedThread,
  type Permission,
  type WorkerUserWords,
} from "./store.ts";

import { BOT_USER_TURN_BUSY, isDirectUserMessage, hasPendingDirectUserTurn } from "./userTurn.ts";

const SAY_CHARS = 20_000;
const READ_LIMIT = 20;
const READ_CHARS = 1_500;

/** The text of a thread command may also come as a flag, since bots reach for one. */
const TEXT_FLAGS = ["prompt", "message"];

const ROUTINE_FLAGS: FlagSpec = {
  values: ["title", "daily", "weekdays", "every", "cron"],
  strict: true,
};
const THREAD_CONTAINER_FLAGS = ["item", "new-item", "routine"];
const THREAD_CONTAINER_USAGE = "--item <id>, --new-item <title>, or --routine <id>";
/**
 * The flags each command takes. Elsewhere any other `--word` is text, so a note that mentions
 * `--dry-run` is kept whole; commands without an entry take only text. Strict specs keep typos
 * out of the prompt.
 */
const FLAGS: Readonly<Record<string, FlagSpec>> = {
  "item add": { values: ["note"] },
  "item edit": { values: ["title", "status", "note"] },
  "item done": { values: ["note"] },
  "item list": { booleans: ["all"] },
  "routine add": ROUTINE_FLAGS,
  "routine edit": ROUTINE_FLAGS,
  "thread start": {
    values: [
      ...TEXT_FLAGS,
      "attach",
      "project",
      ...THREAD_CONTAINER_FLAGS,
      "follow",
      "provider",
      "model",
      "title",
    ],
    lists: ["attach"],
    booleans: ["worktree"],
    strict: true,
  },
  "thread send": {
    values: [...TEXT_FLAGS, "attach", "follow"],
    lists: ["attach"],
    booleans: ["fresh"],
    strict: true,
  },
  "thread settle": { strict: true },
  "thread read": { values: ["limit"] },
};

export const BOT_HTML_SANDBOX_GUIDE = `HTML Sandbox 2.0 is offline. External resources, network APIs, popups, downloads,
and subframes are blocked. Use inline JavaScript, CSS, SVG, Canvas, and data URIs.
Read state synchronously with window.t3ui.getState(defaultState). Use setState(nextOrUpdater)
for full replacement or a function of the previous state, up to 64 KiB of UTF-8 JSON.
Subscribe with onStateChange(fn). fillDraft(text) fills the chat draft, and sendMessage(text)
asks the user to confirm before sending.`;

const CORE_HELP = new Map([
  [
    "render",
    `  render --title <title> [--height <px>] [- | --file <path>]
  render --from-thread <workerThreadId> [--attachment <attachmentId>] [--title <title>]
                                 prepare HTML pages for the next chat post (512,000 UTF-8 bytes)

  ${HTML_RENDER_THEME_GUIDE}
  ${HTML_RENDER_LAYOUT_GUIDE}
  ${BOT_HTML_SANDBOX_GUIDE}
  For interactive pages, use borderless soft cards with
  color-mix(in srgb, var(--foreground) 5%, transparent). Collapse columns at 540px,
  use inline SVG icons, and use tabular-nums for numbers.
`,
  ],
  ["say", `  say <text> | say -             post to your chat with the user (- reads stdin)`],
  [
    "workspace",
    `  workspace                      print your items, threads, routines, and the memory index`,
  ],
  ["instructions", `  instructions                   print your instructions`],
  ["instructions add", `  instructions add <rule>        append one rule the user gave you`],
  [
    "instructions edit",
    `  instructions edit -            replace all instructions from stdin when the user asks`,
  ],
  [
    "memory flush",
    `  memory flush -                 queue a memory update with the user's exact words on stdin`,
  ],
  ["item add", `  item add [--note <next step>] <title>`],
  ["item edit", `  item edit <id> [--title t] [--status open|waiting|done] [--note t]`],
  ["item done", `  item done <id> [--note t]`],
  ["item list", `  item list [--all]              --all includes done and set-aside items`],
  [
    "routine add",
    `  routine add --title <t> (--daily HH:MM [--weekdays 1-5] | --every <minutes> | --cron "<5-field>") <prompt>`,
  ],
  [
    "routine edit",
    `  routine edit <id> [--title t] [--daily HH:MM [--weekdays ..] | --every <min> | --cron "<5-field>"] [prompt]`,
  ],
  ["routine remove", `  routine remove <id>`],
  ["routine list", `  routine list`],
  [
    "thread start",
    `  thread start --project <path|name|id> (--item <id> | --new-item <title> | --routine <id>)
               [--follow now|attention|routine]
               [--worktree] [--provider <instance>] [--model <model>] [--title t]
               [--attach <file>]... <prompt> | - | --prompt-file <file>
               runs on {threadModel} unless you pass --provider and --model
               choose exactly one: continue an item, create an open item for a new goal
               with a title in the user's language, or name the routine this work serves
               starts a thread that works for you; it wakes you as --follow says:
               now = when it stops, attention (default) = when it fails or needs someone,
               routine = never, read it on your next routine`,
  ],
  [
    "thread send",
    `  thread send [--fresh] [--follow now|attention|routine] [--attach <file>]... <thread>
              <text> | - | --prompt-file <file>
                                 message a thread you own, unless the user took it over;
               --follow changes how it wakes you; omit it to keep the current mode.
               --fresh starts it on a clean context, keeping its folder, branch and history
               in T3, so the text must stand on its own: the goal, what is done, the branch
               and files that matter, and the next step. It can read its earlier work with
               t3_thread_read on its own thread when its tools have it.
               --attach sends a file or image with the message, as if the user attached it in
               that thread: give its path, such as the one an [attachment: ...] line in your
               chat shows. Repeat it for each file. Text is optional on send when you attach.`,
  ],
  [
    "thread settle",
    `  thread settle <thread>
                                 settle a worker you started, unless the user took it over`,
  ],
  [
    "thread read",
    `  thread read <thread> [--limit n]
                                 its messages, and how full its context is`,
  ],
  ["thread list", `  thread list`],
]);

function coreHelp(command: string, sub: string | undefined) {
  if (sub !== undefined) return CORE_HELP.get(`${command} ${sub}`);
  const lines = [...CORE_HELP].flatMap(([key, usage]) =>
    key === command || key.startsWith(`${command} `) ? [usage] : [],
  );
  return lines.length === 0 ? undefined : lines.join("\n");
}

const isHelpFlag = (arg: string | undefined) => arg === "--help" || arg === "-h";

const HELP_GROUP_STARTS = new Set(["item add", "routine add", "thread start"]);

export const HELP = `t3bot <command> - everything you do goes through these.

${[...CORE_HELP].map(([command, usage]) => (HELP_GROUP_STARTS.has(command) ? `\n${usage}` : usage)).join("\n")}
{connectors}
Use --help or -h after a command, or help <command> [subcommand], for its usage.
Flags take --name value or --name=value. Text that itself starts with -- goes after a bare --.
thread start and thread send refuse flags they do not take; their text may also be given as
--prompt <text> or --message <text>.

Put a prompt with code, backticks, $ or quotes on stdin, not in arguments: in bare or double-
quoted words the shell runs \`name\` and $(...), and those words vanish. Pass - and a heredoc:
  t3bot thread send <thread> - <<'EOF'
  Rename \`FooView\` to \`BarView\` in src/app.ts.
  EOF
or write it to a file and pass --prompt-file <file>. The same - works for say, instructions, item,
routine and memory text.

Some actions need the user's approval. Then the command does not run: it becomes a question in
your chat, and approving it runs exactly that command. You hear the answer on a later turn.`;

interface Parsed {
  readonly positional: ReadonlyArray<string>;
  readonly flags: ReadonlyMap<string, string>;
  /** Every value of each value flag, in order, so a list item may hold a comma. */
  readonly all: ReadonlyMap<string, ReadonlyArray<string>>;
  /** `--word`s a strict spec does not take. */
  readonly unknown: ReadonlyArray<string>;
  readonly missing: ReadonlyArray<string>;
  readonly shortHelpFlags: number;
}

/** `spec` defaults to the core command's; a connector passes its operation's. */
const RENDER_FLAGS: FlagSpec = {
  strict: true,
  values: ["title", "height", "from-thread", "attachment"],
};

export function parseArgs(
  argv: ReadonlyArray<string>,
  spec: FlagSpec = argv[0] === "render" ? RENDER_FLAGS : (FLAGS[`${argv[0]} ${argv[1]}`] ?? {}),
): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  const all = new Map<string, string[]>();
  const unknown: string[] = [];
  const missing: string[] = [];
  const routine = spec === ROUTINE_FLAGS;
  let shortHelpFlags = 0;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--") {
      positional.push(...argv.slice(index + 1));
      break;
    }
    const match = /^--([a-z][a-z-]*)(?:=([\s\S]*))?$/.exec(arg);
    const name = match?.[1];
    const inline = match?.[2];
    if (name !== undefined && spec.booleans?.includes(name) && inline === undefined) {
      flags.set(name, "true");
    } else if (name !== undefined && spec.values?.includes(name)) {
      const next = argv[index + 1];
      if (routine && inline === undefined && (next === undefined || next.startsWith("--"))) {
        missing.push(name);
        continue;
      }
      const missingValue =
        spec.strict &&
        (next === "--" ||
          ((argv[0] === "render" || THREAD_CONTAINER_FLAGS.includes(name)) &&
            next?.startsWith("--") &&
            !isHelpFlag(next)));
      const value = inline ?? (missingValue ? "" : (next ?? ""));
      if (inline === undefined && !missingValue) index += 1;
      const earlier = spec.lists?.includes(name) ? flags.get(name) : undefined;
      flags.set(name, earlier === undefined ? value : `${earlier},${value}`);
      all.set(name, [...(all.get(name) ?? []), value]);
    } else if (name !== undefined && spec.strict === true) {
      unknown.push(name === "help" ? arg : `--${name}`);
    } else if (routine && arg.startsWith("--")) {
      unknown.push(arg);
    } else {
      if (spec.strict && arg === "-h") shortHelpFlags += 1;
      positional.push(arg);
    }
  }
  return { positional, flags, all, unknown, missing, shortHelpFlags };
}

const sendWasNotAccepted = (
  cause: BotStoreError | Parameters<typeof ThreadMessageIntake.dispatchWasNotAccepted>[0],
) => cause._tag === "BotStoreError" || ThreadMessageIntake.dispatchWasNotAccepted(cause);

const fail = toolError;

/** A thread command's text: its words, or `--prompt` / `--message`, any of which may be `-`. */
const threadText = (
  words: ReadonlyArray<string>,
  flags: ReadonlyMap<string, string>,
  stdin: string,
) => {
  const named = TEXT_FLAGS.filter((name) => flags.has(name));
  if (named.length === 0) return Effect.succeed(textOf(words, stdin));
  if (named.length > 1 || words.length > 0) {
    return Effect.fail(
      fail("Give the text once: as words, as - for stdin, or as --prompt or --message."),
    );
  }
  return Effect.succeed(textOf([flags.get(named[0]!)!], stdin));
};

type AttachmentFile = { readonly path: string } & (
  | Omit<ChatImageAttachment, "id">
  | Omit<ChatFileAttachment, "id">
);

const isWorkerAttachment = Schema.is(Schema.Union([ChatImageAttachment, ChatFileAttachment]));

/** Checks the files `--attach` names before anything is sent or asked. */
const attachmentFiles = Effect.fn("ForkBot.attachmentFiles")(function* (
  paths: ReadonlyArray<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const files = yield* Effect.forEach(paths, (path) =>
    Effect.gen(function* () {
      if (!NodePath.isAbsolute(path)) {
        return yield* fail(`--attach takes an absolute path, not "${path}".`);
      }
      const info = yield* fileSystem.stat(path).pipe(Effect.orElseSucceed(() => null));
      if (info === null || info.type !== "File")
        return yield* fail(`No file to attach at ${path}.`);
      const sizeBytes = Number(info.size);
      if (sizeBytes === 0) return yield* fail(`${path} is empty; there is nothing to attach.`);
      const name = NodePath.basename(path);
      const mimeType = Option.getOrElse(Mime.getType(name), () => "application/octet-stream");
      const image =
        isProviderSendTurnSupportedImageMimeType(mimeType) &&
        sizeBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES;
      const source = yield* fileSystem
        .realPath(path)
        .pipe(Effect.orElseSucceed(() => NodePath.resolve(path)));
      return { path: source, name, type: image ? "image" : "file", mimeType, sizeBytes } as const;
    }),
  );
  const limit = getProviderAttachmentLimitError(files);
  if (limit !== undefined) return yield* fail(limit);
  return files;
});

/**
 * Copies each file in as a pending upload, as a client upload leaves it, so the thread's own
 * send claims it like any composer attachment.
 */
const stageAttachments = Effect.fn("ForkBot.stageAttachments")(function* (
  files: ReadonlyArray<AttachmentFile>,
) {
  if (files.length === 0) return [];
  const fileSystem = yield* FileSystem.FileSystem;
  const documents = yield* DocumentText.DocumentText;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const staged: string[] = [];
  return yield* Effect.forEach(files, ({ path, ...file }) =>
    Effect.gen(function* () {
      const attachment = {
        ...file,
        id: ChatAttachmentId.make(
          createPendingAttachmentId(
            file.type === "file" ? attachmentFileExtension(file.name) : undefined,
          ),
        ),
      };
      const target = resolveAttachmentPath({ attachmentsDir, attachment });
      if (target === null) return yield* fail(`${file.name} cannot be attached.`);
      yield* fileSystem.makeDirectory(NodePath.dirname(target), { recursive: true });
      staged.push(target);
      yield* fileSystem.copyFile(path, target);
      yield* documents.ensure(target);
      return attachment;
    }).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          Effect.fail(new BotOperationError({ stage: "stage-attachment", cause })),
      }),
    ),
  ).pipe(Effect.onError(() => AttachmentClaims.releaseClaimedAttachments(staged)));
});

const workerMessage = (...args: Parameters<typeof buildWorkerMessage>) => {
  const message = buildWorkerMessage(...args);
  return message === null
    ? fail(
        "The message and bot context exceed the provider input limit. Shorten the message or the bot's context and try again.",
      )
    : Effect.succeed(message);
};

const workerAttachmentFiles = Effect.fn("ForkBot.workerAttachmentFiles")(function* (
  explicit: ReadonlyArray<AttachmentFile>,
  userWords: ReadonlyArray<WorkerUserWords>,
) {
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const picked: AttachmentFile[] = [];
  const seenPaths = new Set(explicit.map((file) => file.path));
  const seenIds = new Set<ChatAttachment["id"]>();
  const omitted: string[] = [];
  // Messages are picked newest first, so a fresh send over the attachment limit drops the oldest files.
  for (const { messages } of userWords.toReversed()) {
    for (const message of messages.toReversed()) {
      const own: AttachmentFile[] = [];
      for (const attachment of message.attachments ?? []) {
        if (seenIds.has(attachment.id)) continue;
        seenIds.add(attachment.id);
        if (!isWorkerAttachment(attachment)) {
          omitted.push(attachment.name);
          continue;
        }
        const source = resolveAttachmentPath({ attachmentsDir, attachment });
        const path =
          source === null
            ? null
            : yield* fileSystem.realPath(source).pipe(Effect.orElseSucceed(() => null));
        if (path !== null && seenPaths.has(path)) continue;
        if (
          path === null ||
          getProviderAttachmentLimitError([...explicit, ...own, ...picked, attachment]) !==
            undefined
        ) {
          omitted.push(attachment.name);
          continue;
        }
        const { id: _id, ...file } = attachment;
        own.push({ ...file, path });
        seenPaths.add(path);
      }
      picked.unshift(...own);
    }
  }
  const files = [...explicit, ...picked];
  return {
    files,
    notice:
      omitted.length === 0
        ? ""
        : ` User attachments omitted (unavailable, unsupported, or over the limit): ${omitted.map((name) => JSON.stringify(name)).join(", ")}.`,
  };
});

const idOf = (value: string | undefined, what: string) => {
  const id = Number(value?.replace(/^#/, ""));
  return Number.isInteger(id) && id > 0
    ? Effect.succeed(id)
    : Effect.fail(fail(`Give the ${what} id.`));
};

const ToolRequest = Schema.Struct({
  bot: Schema.String,
  argv: Schema.Array(Schema.String),
  stdin: Schema.String,
  stdinEncoding: Schema.optional(Schema.Literals(["utf8", "base64"])),
});

/** Checks the caller's token against the bot it names. */
const authenticateTool = Effect.fn("ForkBot.authenticateTool")(function* (
  authorization: string | undefined,
  input: unknown,
) {
  const runtime = yield* BotRuntime;
  const request = yield* decode(ToolRequest, input);
  const given = authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
  // Only a stored bot's id becomes a path, so the request cannot point the read elsewhere.
  const known = (yield* runtime.existingStore()?.getBot(request.bot) ?? Effect.undefined) != null;
  const expected = known ? yield* runtime.files.readToken(runtime.botsDir, request.bot) : null;
  const ok =
    expected !== null &&
    given.length === expected.length &&
    NodeCrypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  if (!ok) {
    return yield* new BotRejection({
      code: "unauthorized",
      message: "This bot's token was not accepted.",
    });
  }
  if (request.stdinEncoding !== "base64") return request;
  const bytes = Buffer.from(request.stdin, "base64");
  if (bytes.toString("base64") !== request.stdin) {
    return yield* fail("stdin is not valid Base64.");
  }
  return { ...request, stdin: bytes.toString("utf8") };
});

export interface ToolCall {
  readonly bot: string;
  readonly argv: ReadonlyArray<string>;
  readonly stdin: string;
  /** The user approved exactly this call: it runs without asking again. */
  readonly approved?: boolean;
  /** When the approved question was asked. */
  readonly askedAt?: string;
  readonly approvedConversationId?: string;
  readonly settle?: boolean;
  readonly onSentReceipt?: () => void;
}

const askForApproval = Effect.fn("ForkBot.askForApproval")(function* (
  call: ToolCall,
  what: string,
  detail: string,
  chat?: { readonly conversationId: string; readonly canSettle: boolean },
) {
  const runtime = yield* BotRuntime;
  const store = yield* runtime.store;
  const now = yield* Clock.currentTimeMillis;
  const id = yield* store.addQuestion({
    botId: call.bot,
    text: detail === "" ? what : `${what}\n\n${detail}`,
    argv: call.argv,
    stdin: call.stdin,
    createdAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
    expiresAt: DateTime.formatIso(DateTime.makeUnsafe(now + QUESTION_TTL_MS)),
    ...chat,
  });
  runtime.publish(call.bot, "chat");
  return `Not done yet: the user must approve this (question ${id}). Approving runs exactly this command; you hear the answer on a later turn, and the question lapses after 24 hours. Say why you need it in your reply, then end your turn.`;
});

/**
 * Null when the call may run now. Otherwise it is refused, or stored as a question whose answer
 * runs this exact call, and the bot is told so.
 */
const gate = Effect.fn("ForkBot.gate")(function* (
  call: ToolCall,
  permission: Permission,
  overBudget: boolean,
  what: string,
  detail: string,
  chat?: { readonly conversationId: string; readonly canSettle: boolean },
) {
  if (
    call.approved === true ||
    (!chat?.canSettle && decide({ permission, overBudget }) === "allow")
  ) {
    return null;
  }
  return yield* askForApproval(call, what, detail, chat);
});

const routineCommand = Effect.fn("ForkBot.routineCommand")(function* (
  botId: string,
  sub: string | undefined,
  rest: ReadonlyArray<string>,
  flags: ReadonlyMap<string, string>,
  stdin: string,
) {
  const runtime = yield* BotRuntime;
  const store = yield* runtime.store;
  const now = yield* DateTime.nowInCurrentZone.pipe(DateTime.withCurrentZoneLocal);
  if (sub === "list") {
    const routines = yield* store.listRoutines(botId);
    return routines.length === 0
      ? "(no routines)"
      : routines
          .map(
            (routine) =>
              `${routine.id}: ${describeSchedule(routine.schedule)} "${routine.title}", next ${routine.nextDueAt ?? "never"} - ${routine.prompt}`,
          )
          .join("\n");
  }
  if (sub === "add") {
    const schedule = parseSchedule(flags, now.zone, DateTime.getPart(now, "year"));
    if (typeof schedule === "string") return yield* fail(schedule);
    const title = flags.get("title")?.trim() ?? "";
    const prompt = textOf(rest, stdin);
    if (title === "" || prompt === "") return yield* fail("Give --title and the prompt it runs.");
    const id = yield* store.addRoutine(botId, {
      title,
      prompt,
      schedule,
      nextDueAt: nextDueAt(schedule, now)?.pipe(DateTime.formatIso) ?? null,
    });
    runtime.publish(botId, "profile");
    return `Routine ${id} added: ${describeSchedule(schedule)}.`;
  }
  const id = yield* idOf(rest[0], "routine");
  if (sub === "remove") {
    if (!(yield* store.removeRoutine(botId, id))) return yield* fail(`You have no routine ${id}.`);
    runtime.publish(botId, "profile");
    return `Routine ${id} removed.`;
  }
  if (sub !== "edit") return yield* fail("routine add | edit | remove | list");
  const changesSchedule = ["daily", "every", "cron", "weekdays"].some((flag) => flags.has(flag));
  const schedule = changesSchedule
    ? parseSchedule(flags, now.zone, DateTime.getPart(now, "year"))
    : undefined;
  if (typeof schedule === "string") return yield* fail(schedule);
  const prompt = textOf(rest.slice(1), stdin);
  const changed = yield* store.updateRoutine(botId, id, {
    ...(flags.has("title") ? { title: flags.get("title")! } : {}),
    ...(prompt !== "" ? { prompt } : {}),
    ...(schedule !== undefined
      ? { schedule, nextDueAt: nextDueAt(schedule, now)?.pipe(DateTime.formatIso) ?? null }
      : {}),
  });
  if (!changed) return yield* fail(`You have no routine ${id}.`);
  runtime.publish(botId, "profile");
  return `Routine ${id} updated.`;
});

const threadUserMessages = Effect.fn("ForkBot.threadUserMessages")(function* (
  projectId: string,
  threadId: string,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { messages } = yield* threads.getProjectThreadRecords(
    { projectId: ProjectId.make(projectId), threadId: ThreadId.make(threadId) },
    ["messages"],
    { messageRoles: ["user"] },
  );
  return messages;
});

const yieldToUser = Effect.fn("ForkBot.yieldToUser")(function* (owned: OwnedThread) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const input = {
    projectId: ProjectId.make(owned.projectId),
    threadId: ThreadId.make(owned.threadId),
  };
  const pending = yield* hasPendingDirectUserTurn((fields, filter) =>
    threads.getProjectThreadRecords(input, fields, filter),
  ).pipe(Effect.mapError((cause) => new BotOperationError({ stage: "read-owned-thread", cause })));
  if (pending) return yield* fail(BOT_USER_TURN_BUSY);
});

const contextLine = (fill: ReturnType<typeof contextFill>) => {
  if (fill === null) return "Its provider does not report context size.";
  const share = fill.used / fill.max;
  const line = `Context ${Math.round(fill.used / 1000)}k of ${Math.round(fill.max / 1000)}k tokens (${Math.round(share * 100)}%).`;
  return share < FRESH_AT
    ? line
    : `${line} Give it more work with \`thread send --fresh\`, so it does not compact.`;
};

const threadContext = Effect.fn("ForkBot.threadContext")(function* (
  projectId: string,
  threadId: string,
) {
  const records = yield* (yield* ThreadManagement.ThreadManagementService)
    .getProjectThreadRecords(
      { projectId: ProjectId.make(projectId), threadId: ThreadId.make(threadId) },
      ["providerTurns"],
    )
    .pipe(Effect.orElseSucceed(() => null));
  return records === null ? null : contextFill(records);
});

/** Earlier builds had one `chat` command for every channel; each channel is its own now. */
const chatMoved = Effect.fn("ForkBot.chatMoved")(function* (botId: string) {
  const bot = (yield* (yield* (yield* BotRuntime).store).getBot(botId))!;
  const chats = (yield* enabledFor(bot)).filter((entry) => entry.instance.kind === "chat");
  return yield* fail(
    chats.length === 0
      ? "No chat channel is on for you; the user can turn one on in your settings."
      : `Each chat channel is its own command now: ${chats.map((entry) => `\`${entry.instance.id} …\` for ${entry.instance.name}`).join(", ")}. Run help, and fix any skill or note that says \`chat\`.`,
  );
});

/**
 * `<instance> <operation> …`: the connector resolves the call, and every write it resolves to
 * passes the gate here, so no connector can write without the user's say.
 */
const connectorCommand = Effect.fn("ForkBot.connectorCommand")(function* (call: ToolCall) {
  const [command, operation] = call.argv;
  const bot = (yield* (yield* (yield* BotRuntime).store).getBot(call.bot))!;
  const entry = (yield* listInstances()).find(
    (candidate) => candidate.callable && candidate.instance.id === command,
  );
  if (entry === undefined) return yield* fail(`Unknown command "${command}". Run help.`);
  const { connector, instance } = entry;
  const settings = connectorSettings(bot.settings, instance.id);
  if (!settings.enabled) {
    return yield* fail(
      `${instance.name} is off for you; the user can turn it on in your settings.`,
    );
  }
  const help =
    isHelpFlag(operation) && call.argv.length === 2
      ? connector.help(instance)
      : operation !== undefined &&
          Object.hasOwn(connector.flags, operation) &&
          isHelpFlag(call.argv[2]) &&
          call.argv.length === 3
        ? connector.help(instance, operation)
        : undefined;
  if (help !== undefined) return help;
  if (instance.status === "down" && call.approvedConversationId === undefined) {
    return yield* fail(`${instance.name} cannot be used now: ${instance.reason ?? "it is down"}.`);
  }
  const { positional, flags } = parseArgs(
    call.argv,
    operation === undefined ? {} : (connector.flags[operation] ?? {}),
  );
  const action = yield* connector.resolve({
    bot,
    instance,
    settings,
    operation: positional[1],
    args: positional.slice(2),
    flags,
    stdin: call.stdin,
    ...(call.approvedConversationId === undefined
      ? {}
      : { approvedConversationId: call.approvedConversationId }),
  });
  if (action.effect === "read") return yield* action.run;
  const chatSend = action.chatSend;
  const asked = yield* gate(
    chatSend === undefined ? call : { ...call, argv: chatSend.argv, stdin: action.detail },
    settings.permissions[action.operation] ?? "ask",
    false,
    `${instance.name}: ${action.what}`,
    action.detail,
    chatSend === undefined
      ? undefined
      : {
          conversationId: chatSend.conversationId,
          canSettle: action.forceApproval === true,
        },
  );
  if (asked !== null) return asked;
  return yield* action.run({
    ...(call.askedAt === undefined ? {} : { askedAt: call.askedAt }),
    ...(call.settle ? { settle: true } : {}),
    ...(call.onSentReceipt === undefined ? {} : { onSentReceipt: call.onSentReceipt }),
  });
});

const AnswerInput = Schema.Struct({
  botId: Schema.String,
  questionId: Schema.Number,
  approve: Schema.Boolean,
  settle: Schema.optional(Schema.Boolean),
});

export const makeToolOperations = (
  {
    notify,
    readWorkspace,
    replyOf,
    runtimeModeFor,
    threadModelFor,
    withShown,
  }: Pick<
    BotCore,
    "notify" | "readWorkspace" | "replyOf" | "runtimeModeFor" | "threadModelFor" | "withShown"
  >,
  renderer: HtmlRender.HtmlRender["Service"],
) => {
  const showHelp = Effect.fn("ForkBot.showHelp")(function* (
    botId: string,
    command: string | undefined,
    sub: string | undefined,
  ) {
    const store = yield* (yield* BotRuntime).store;
    const bot = (yield* store.getBot(botId))!;
    if (command !== undefined) {
      const usage = coreHelp(command, sub);
      if (usage !== undefined) {
        return usage.includes("{threadModel}")
          ? usage.replace("{threadModel}", modelFlags(yield* threadModelFor(bot)))
          : usage;
      }
      if (!RESERVED_COMMANDS.has(command)) {
        const entry = (yield* enabledFor(bot)).find(({ instance }) => instance.id === command);
        if (
          entry !== undefined &&
          (sub === undefined || Object.hasOwn(entry.connector.flags, sub))
        ) {
          return entry.connector.help(entry.instance, sub);
        }
      }
    }
    return HELP.replace("{connectors}", yield* helpFor(bot)).replace(
      "{threadModel}",
      modelFlags(yield* threadModelFor(bot)),
    );
  });

  const runTool = Effect.fn("ForkBot.runTool")(function* (input: ToolCall) {
    const [head, subject, topic] = input.argv;
    if (head === undefined || head === "help" || isHelpFlag(head)) {
      return yield* showHelp(
        input.bot,
        head === "help" ? subject : undefined,
        head === "help" ? topic : undefined,
      );
    }
    if (!RESERVED_COMMANDS.has(head)) {
      return yield* connectorCommand(input);
    }
    const usage =
      input.argv.length === 2 && isHelpFlag(subject)
        ? coreHelp(head, undefined)
        : input.argv.length === 3 && subject !== undefined && isHelpFlag(topic)
          ? coreHelp(head, subject)
          : undefined;
    if (usage !== undefined) {
      if (!usage.includes("{threadModel}")) return usage;
      return yield* showHelp(input.bot, head, input.argv.length === 3 ? subject : undefined);
    }
    const parsed = parseArgs(input.argv);
    const { positional, flags } = parsed;
    const [command, sub, ...rest] = positional;
    const missing = parsed.missing[0];
    if (missing !== undefined) return yield* fail(`Give --${missing} a value.`);
    const spec = command === "render" ? RENDER_FLAGS : (FLAGS[`${command} ${sub}`] ?? {});
    if (spec === ROUTINE_FLAGS) {
      for (const [name, values] of parsed.all) {
        if (values.length > 1) return yield* fail(`Give --${name} only once.`);
      }
    }
    const strictCommandWords = head === "render" ? 1 : 2;
    const wantsHelp =
      parsed.unknown.includes("--help") ||
      (parsed.shortHelpFlags > 0 &&
        positional.length === strictCommandWords + parsed.shortHelpFlags);
    if (wantsHelp && (spec !== ROUTINE_FLAGS || parsed.unknown.every(isHelpFlag))) {
      return yield* showHelp(input.bot, head, head === "render" ? undefined : subject);
    }
    if (command === "thread" && parsed.unknown.includes("--context")) {
      return yield* fail(
        "--context was removed. The memory index and skill references are always included in thread start and thread send --fresh.",
      );
    }
    if (parsed.unknown.length > 0) {
      const flag = parsed.unknown.find((arg) => !isHelpFlag(arg))!;
      return yield* fail(
        spec.booleans?.includes(flag.slice(2))
          ? `${flag} takes no value.`
          : `${command === "render" ? command : `${command} ${sub}`} has no ${flag} flag; it takes ${[...(spec.values ?? []), ...(spec.booleans ?? [])].map((name) => `--${name}`).join(", ")}. Nothing was sent. Text that starts with -- goes after a bare --.`,
      );
    }
    const botId = input.bot;
    const runtime = yield* BotRuntime;
    const store = yield* runtime.store;
    const at = yield* nowIso;
    const touched = (output: string) => {
      runtime.publish(botId, "profile");
      return output;
    };

    switch (command) {
      case "render": {
        const title = flags.get("title")?.trim();
        const fromThread = flags.get("from-thread");
        const attachment = flags.get("attachment");
        const heightFlag = flags.get("height");
        if ([...parsed.all.values()].some((values) => values.length !== 1) || title === "") {
          return yield* fail("Give each render flag once, with a value.");
        }
        if (fromThread !== undefined) {
          if (
            !fromThread ||
            sub !== undefined ||
            heightFlag !== undefined ||
            input.stdin !== "" ||
            attachment === ""
          ) {
            return yield* fail(
              "Use render --from-thread <workerThreadId> [--attachment <attachmentId>] [--title <title>].",
            );
          }
          return yield* publishBotRender(
            botId,
            {
              fromThread,
              ...(attachment === undefined ? {} : { attachment }),
              ...(title === undefined ? {} : { title }),
            },
            renderer,
          );
        }
        if (
          attachment !== undefined ||
          (sub !== undefined && sub !== "-") ||
          rest.length > 0 ||
          !title
        ) {
          return yield* fail("Use render --title <title> [--height <px>] [- | --file <path>].");
        }
        const height = heightFlag === undefined ? 480 : Number(heightFlag);
        if (!Number.isSafeInteger(height) || height <= 0)
          return yield* fail("--height must be a positive integer.");
        const html = input.stdin;
        if (Buffer.byteLength(html, "utf8") > 512_000)
          return yield* fail("HTML must be at most 512,000 UTF-8 bytes.");
        if (html.trim() === "") return yield* fail("Give HTML through stdin or --file.");
        return yield* publishBotRender(botId, { html, title, height }, renderer);
      }
      case "say": {
        const text = textOf([sub ?? "", ...rest].filter(Boolean), input.stdin);
        if (text === "" || text.length > SAY_CHARS)
          return yield* fail(`Say 1 to ${SAY_CHARS} characters.`);
        const said = { id: newId("msg"), botId, role: "bot" as const, text, createdAt: at };
        yield* runtime.turnLock.withPermit(
          Effect.gen(function* () {
            const bot = yield* store.getBot(botId);
            const turn = yield* store.getTurn(botId);
            const routineMessageId =
              turn === null || turn.answersUser
                ? undefined
                : yield* store.turnReplyRoutineMessageId(botId, turn.runId);
            const posts =
              bot === null || turn === null ? [said] : yield* withShown(bot, turn, said);
            yield* store.say(
              botId,
              turn?.runId,
              posts.map((post) =>
                routineMessageId === undefined ? post : { ...post, routineMessageId },
              ),
              at,
            );
          }),
        );
        runtime.publish(botId, "chat");
        return "Posted.";
      }
      case "workspace": {
        const memoryPath = runtime.files.memory.memoryPath(runtime.botsDir, botId);
        return renderWorkspace(
          yield* readWorkspace(botId, false),
          (yield* runtime.files.memory.readFile(memoryPath, BOT_MEMORY_INDEX)) ?? "",
        );
      }
      case "instructions": {
        if (sub === undefined) {
          return (
            (yield* runtime.files.readInstructions(runtime.botsDir, botId)) ||
            "(no instructions yet)"
          );
        }
        if (sub !== "edit" && sub !== "add")
          return yield* fail("instructions | instructions add <rule> | instructions edit -");
        const text = textOf(rest, input.stdin);
        const changed = yield* writeMemoryInstructions(botId, (current) => {
          const instructions = sub === "add" ? appendRule(current, text) : text;
          if (text === "" || instructions.length > INSTRUCTIONS_CHARS) {
            return fail(
              sub === "add"
                ? `Give the rule, keeping the instructions under ${INSTRUCTIONS_CHARS} characters.`
                : `Give the whole instructions on stdin, under ${INSTRUCTIONS_CHARS} characters.`,
            );
          }
          return Effect.succeed(instructions.trim() === current.trim() ? current : instructions);
        });
        if (!changed) return "Instructions unchanged.";
        return touched(
          sub === "add" ? "Rule added to your instructions." : "Instructions replaced.",
        );
      }
      case "memory": {
        if (sub !== "flush") return yield* fail("memory flush - | memory flush <text>");
        const words = rest.length === 1 && rest[0] === "-" ? input.stdin : rest.join(" ");
        if (words.trim() === "" || words.length > SAY_CHARS) {
          return yield* fail(`Give 1 to ${SAY_CHARS} characters of the user's exact words.`);
        }
        yield* store.addMemoryInput(botId, "flush", words);
        yield* requestMemory();
        return "Memory update queued.";
      }
      case "item": {
        if (sub === "add") {
          const title = textOf(rest, input.stdin);
          if (title === "") return yield* fail("Give the item a title.");
          const id = yield* store.addItem(botId, { title, note: flags.get("note") ?? "" }, at);
          return touched(`Item #${id} added.`);
        }
        if (sub === "list") {
          const items = (yield* store.listItems(botId)).filter(
            (item) => flags.has("all") || (item.status !== "done" && !item.setAside),
          );
          return items.length === 0
            ? "(no items)"
            : items
                .map(
                  (item) =>
                    `#${item.id} [${item.status}${item.setAside ? ", set aside" : ""}${item.titlePending ? ", title pending" : ""}] ${item.title}${item.note ? ` - ${item.note}` : ""}`,
                )
                .join("\n");
        }
        const id = yield* idOf(rest[0], "item");
        const status = sub === "done" ? "done" : flags.get("status");
        if (status !== undefined && !["open", "waiting", "done"].includes(status)) {
          return yield* fail("--status is open, waiting or done.");
        }
        if (sub !== "edit" && sub !== "done") return yield* fail("item add | edit | done | list");
        const changed = yield* store.updateItem(
          botId,
          id,
          {
            ...(flags.has("title") ? { title: flags.get("title")! } : {}),
            ...(status !== undefined ? { status: status as ItemStatus } : {}),
            ...(flags.has("note") ? { note: flags.get("note")! } : {}),
          },
          at,
        );
        if (changed && status === "done") {
          const followUp = (yield* store.listItems(botId)).find((item) => item.id === id)?.followUp;
          const inbox = yield* Effect.serviceOption(InboxRuntime);
          if (followUp && Option.isSome(inbox)) {
            const itemIsCurrent = store
              .listFollowUps(followUp.channelId)
              .pipe(
                Effect.map((followUps) =>
                  followUps.some(({ item }) => item.id === id && item.status === "done"),
                ),
              );
            yield* settleFromDelegate(followUp, { botId, itemIsCurrent }, at).pipe(
              Effect.provideService(InboxRuntime, inbox.value),
            );
          } else yield* requestMemory();
        }
        return changed ? touched(`Item #${id} updated.`) : yield* fail(`You have no item #${id}.`);
      }
      case "routine":
        return yield* routineCommand(botId, sub, rest, flags, input.stdin);
      case "thread":
        return yield* threadCommand(input, sub, rest, parsed);
      case "chat":
        return yield* chatMoved(botId);
      default:
        return yield* fail(`Unknown command "${command}". Run help.`);
    }
  });

  const workerContext = Effect.fn("ForkBot.workerContext")(function* (
    botId: string,
    item: Item | null,
    earlierThreads: ReadonlyArray<OwnedThread>,
  ) {
    const runtime = yield* BotRuntime;
    const { files, botsDir } = runtime;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const history = yield* Effect.forEach(
      earlierThreads
        .filter((thread) => thread.itemId === item?.id)
        .slice(-3)
        .reverse(),
      (thread) =>
        Effect.gen(function* () {
          const shell = yield* threads
            .getThreadShell(ThreadId.make(thread.threadId))
            .pipe(Effect.orElseSucceed(() => null));
          if (shell === null) return null;
          const reply = yield* replyOf(thread.projectId, thread.threadId).pipe(
            Effect.orElseSucceed(() => null),
          );
          return { title: shell.title, reply };
        }),
    );
    const memoryPath = files.memory.memoryPath(botsDir, botId);
    return {
      workspacePath: files.workspacePath(botsDir, botId),
      item,
      history: history.filter((thread) => thread !== null),
      instructions: yield* files.readInstructions(botsDir, botId),
      memoryPath,
      memoryIndex: (yield* files.memory.readFile(memoryPath, BOT_MEMORY_INDEX)) ?? "",
      skills: yield* files.listSkills(botsDir, botId, true),
    };
  });

  const currentUserWords = Effect.fn("ForkBot.currentUserWords")(function* (call: ToolCall) {
    if (call.approved === true) return null;
    const runtime = yield* BotRuntime;
    return yield* runtime.turnLock.withPermit(
      Effect.gen(function* () {
        const store = yield* runtime.store;
        // Use the current turn at request time; a CLI call arriving late can see the next turn.
        const turn = yield* store.getTurn(call.bot);
        return turn === null ? null : yield* store.turnUserWords(call.bot, turn.runId);
      }),
    );
  });

  const freshUserWords = Effect.fn("ForkBot.freshUserWords")(function* (
    owned: OwnedThread,
    current: Effect.Success<ReturnType<typeof currentUserWords>>,
  ) {
    const store = yield* (yield* BotRuntime).store;
    const legacy = yield* store.firstUserWords(owned.threadId);
    const forwarded = yield* store.forwardedUserWords(owned.threadId);
    const inThread = yield* threadUserMessages(owned.projectId, owned.threadId).pipe(
      Effect.mapError(
        (cause) => new BotOperationError({ stage: "read-worker-user-messages", cause }),
      ),
    );

    const entries = [
      ...[...forwarded, ...(current?.messages ?? [])].map((message) => ({
        message,
        at: Date.parse(message.createdAt),
        source: "bot chat" as const,
      })),
      ...inThread.filter(isDirectUserMessage).map(({ id, text, attachments, createdAt }) => ({
        message: { id, text, attachments },
        at: DateTime.toEpochMillis(createdAt),
        source: "in the thread" as const,
      })),
    ].sort((left, right) => left.at - right.at);

    const seen = new Set<string>();
    const history: WorkerUserWords[] = [];
    // Legacy first handoffs have no per-message timestamps and precede the worker transcript.
    const first = (legacy?.messages ?? []).map((message) => ({
      message,
      source: "bot chat" as const,
    }));
    for (const { message, source } of [...first, ...entries]) {
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      history.push({ source, messages: [message] });
    }
    return history;
  });

  /** Launches a thread the bot starts, under the id it already owns. */
  const launchOwned = Effect.fn("ForkBot.launchOwned")(function* (
    commandId: CommandId,
    threadId: ThreadId,
    projectId: string,
    modelSelection: ModelSelection,
    runtimeMode: RuntimeMode,
    prompt: string,
    message: string,
    flags: ReadonlyMap<string, string>,
    attachments: ReadonlyArray<ChatAttachment>,
    messageId: MessageId,
  ) {
    return yield* ThreadMessageIntake.launchThread({
      commandId,
      threadId,
      projectId: ProjectId.make(projectId),
      title: flags.get("title") ?? prompt.split("\n", 1)[0]!.slice(0, 80),
      modelSelection,
      runtimeMode: yield* runtimeModeFor(modelSelection, runtimeMode),
      interactionMode: "default",
      workspaceStrategy: flags.has("worktree")
        ? { type: "worktree", baseRef: "HEAD" }
        : { type: "root" },
      initialMessage: {
        messageId,
        text: message,
        attachments,
      },
      createdBy: "system",
      creationSource: "server",
    }).pipe(
      Effect.mapError((cause) => new BotOperationError({ stage: "launch-owned-thread", cause })),
    );
  });

  const threadCommand = Effect.fn("ForkBot.threadCommand")(function* (
    call: ToolCall,
    sub: string | undefined,
    rest: ReadonlyArray<string>,
    parsed: Parsed,
  ) {
    const { flags } = parsed;
    const attachPaths = parsed.all.get("attach") ?? [];
    const botId = call.bot;
    const stdin = call.stdin;
    const runtime = yield* BotRuntime;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const store = yield* runtime.store;
    const bot = (yield* store.getBot(botId))!;

    if (sub === "list") {
      const workspace = yield* readWorkspace(botId, false);
      return workspace.threads.length === 0
        ? "(no threads)"
        : workspace.threads
            .map(
              (thread) =>
                `${thread.threadId} "${thread.title ?? "untitled"}"${thread.itemId === null ? "" : ` for #${thread.itemId}`}${thread.routineId === null ? "" : ` for routine #${thread.routineId}`} (follow ${thread.follow})`,
            )
            .join("\n");
    }

    if (sub === "start") {
      const containers = THREAD_CONTAINER_FLAGS.flatMap((name) => parsed.all.get(name) ?? []);
      if (containers.length === 0) {
        const open = (yield* store.listItems(botId)).filter(
          (item) => item.status !== "done" && !item.setAside,
        );
        const items = open.map((item) => `#${item.id} ${JSON.stringify(item.title)}`).join("\n");
        return yield* fail(
          `Choose exactly one: ${THREAD_CONTAINER_USAGE}.\nOpen items:\n${items || "(none)"}`,
        );
      }
      if (containers.length > 1)
        return yield* fail(`Choose exactly one: ${THREAD_CONTAINER_USAGE}.`);
      const item = flags.get("item");
      const itemId = item === undefined ? null : yield* idOf(item, "item");
      const newItemTitle = flags.get("new-item")?.trim();
      if (newItemTitle === "") return yield* fail("Give --new-item a title.");
      const routine = flags.get("routine");
      const routineId = routine === undefined ? null : yield* idOf(routine, "routine");
      const prompt = yield* threadText(rest, flags, stdin);
      if (prompt === "") return yield* fail("Give the thread its task.");
      const firstUserWords = yield* currentUserWords(call);
      const files = yield* attachmentFiles(attachPaths);
      const follow = (flags.get("follow") ?? "attention") as FollowUp;
      if (!["now", "attention", "routine"].includes(follow)) {
        return yield* fail("--follow is now, attention or routine.");
      }
      const wanted = flags.get("project")?.trim() ?? "";
      if (wanted === "") return yield* fail("Name the project with --project.");
      const projects = (yield* (yield* Project.ProjectService)
        .listShells()
        .pipe(Effect.orElseSucceed(() => []))).filter((shell) => !shell.archivedAt);
      const project = projects.find(
        (shell) =>
          shell.id === wanted ||
          shell.workspaceRoot === wanted ||
          shell.title.toLowerCase() === wanted.toLowerCase(),
      );
      if (project === undefined) {
        return yield* fail(
          `No project "${wanted}". Projects: ${projects.map((shell) => `${shell.title} (${shell.workspaceRoot})`).join(", ")}`,
        );
      }
      const preset = yield* threadModelFor(bot);
      const picked = {
        instanceId: flags.get("provider") ?? preset.instanceId,
        model: flags.get("model") ?? (flags.has("provider") ? "" : preset.model),
      } as ModelSelection;
      if (picked.model === "") return yield* fail("With --provider, give --model too.");
      // The preset keeps its options, effort among them; another starts at that model's defaults.
      const modelSelection =
        picked.instanceId === preset.instanceId && picked.model === preset.model ? preset : picked;
      const userWords = firstUserWords === null ? [] : [firstUserWords];
      return yield* runtime.threadStartLock.withPermit(
        Effect.gen(function* () {
          const currentItem =
            itemId === null
              ? null
              : (yield* store.listItems(botId)).find((candidate) => candidate.id === itemId);
          if (currentItem === undefined) return yield* fail(`You have no item #${itemId}.`);
          if (currentItem?.status === "done" && currentItem.followUp) {
            const ref = currentItem.followUp;
            const current = (yield* store.listFollowUps(ref.channelId)).find(
              ({ item }) =>
                item.status !== "done" &&
                item.followUp &&
                followUpKey(item.followUp) === followUpKey(ref),
            );
            return yield* fail(
              `Inbox follow-up item #${itemId} has ended. Use --new-item <title> for new work.${
                current
                  ? ` This handoff has an unfinished item #${current.item.id}${current.botId === botId ? `; use --item ${current.item.id} to continue it.` : " owned by another bot."}`
                  : ""
              }`,
            );
          }
          if (
            routineId !== null &&
            !(yield* store.listRoutines(botId)).some(({ id }) => id === routineId)
          ) {
            return yield* fail(`You have no routine #${routineId}.`);
          }
          const reopenedItem =
            currentItem !== null && (currentItem.status === "done" || currentItem.setAside)
              ? { ...currentItem, status: "open" as const, setAside: false }
              : null;
          const earlier = currentItem === null ? [] : yield* store.listThreads(botId);
          const turn = routineId === null ? null : yield* store.getTurn(botId);
          const routineMessageId =
            routineId === null || turn === null || turn.answersUser
              ? null
              : yield* store.turnRoutineMessageIdForRoutine(botId, turn.runId, routineId);
          const commandId = CommandId.make(newId("fork-bot"));
          const threadId = ThreadId.make(commandId);
          // Owned before it launches: a run that ends at once is still reported.
          const newItem = yield* store.addThread(
            {
              threadId,
              botId,
              projectId: project.id,
              itemId,
              routineId,
              routineMessageId,
              follow,
              createdAt: yield* nowIso,
            },
            firstUserWords,
            newItemTitle,
          );
          runtime.ownedThreads.set(threadId, botId);
          const notice = yield* Effect.gen(function* () {
            const context = yield* workerContext(
              botId,
              newItem ?? reopenedItem ?? currentItem,
              earlier,
            );
            const message = yield* workerMessage(prompt, userWords, context);
            const forwarded = yield* workerAttachmentFiles(files, userWords);
            const attachments = yield* stageAttachments(forwarded.files);
            const messageId = MessageId.make(NodeCrypto.randomUUID());
            if (routineMessageId !== null)
              yield* store.recordRoutineWorkerMessage(threadId, messageId, routineMessageId);
            yield* launchOwned(
              commandId,
              threadId,
              project.id,
              modelSelection,
              bot.settings.runtimeMode,
              prompt,
              message,
              flags,
              attachments,
              messageId,
            );
            return forwarded.notice;
          }).pipe(
            Effect.onError(() =>
              Effect.gen(function* () {
                yield* store.removeThread(threadId, yield* nowIso, newItem !== null);
                runtime.ownedThreads.delete(threadId);
              }).pipe(Effect.orDie),
            ),
          );
          if (currentItem !== null) {
            yield* store.updateItem(
              botId,
              currentItem.id,
              reopenedItem === null ? {} : { status: reopenedItem.status },
              yield* nowIso,
            );
          }
          runtime.publish(botId, follow === "now" ? undefined : "profile");
          return `Thread ${threadId} started in ${project.title}.${newItem === null ? "" : ` Opened item #${newItem.id}: ${newItem.title}.`} ${
            follow === "now"
              ? "It will wake you when it stops; meanwhile the chat shows the user its progress. End your turn now, with NO_REPLY unless you have more to tell them."
              : `It will wake you ${follow === "attention" ? "if it fails or needs someone" : "never; read it on a routine"}. End your turn now.`
          }${notice}`;
        }),
      );
    }

    if (sub === "settle") {
      const threadId = rest[0];
      if (threadId === undefined || rest.length > 1)
        return yield* fail("Use thread settle <thread>.");
      const registered = yield* store.getThread(threadId);
      if (registered?.botId !== botId)
        return yield* fail("You can only settle threads you started.");
      const id = ThreadId.make(threadId);
      const shell = yield* threads.getThreadShell(id).pipe(Effect.orElseSucceed(() => null));
      if (shell === null || shell.deletedAt != null) return yield* fail(`No thread ${threadId}.`);
      if (isBotThreadGraduated(shell, yield* Clock.currentTimeMillis)) {
        return yield* fail(
          `The user took over thread ${threadId} by pinning, grouping, or snoozing it.`,
        );
      }
      if (shell.archivedAt == null && isBotThreadSettled(shell)) {
        return `Thread ${threadId} is already settled.`;
      }
      yield* threads
        .closeThread({
          action: "settle",
          threadId: id,
          commandId: CommandId.make(newId("fork-bot")),
          byOwnAgent: false,
        })
        .pipe(
          Effect.mapError(
            (cause) => new BotOperationError({ stage: "settle-owned-thread", cause }),
          ),
        );
      runtime.publish(botId, "profile");
      return `Thread ${threadId} settled.`;
    }

    if (sub !== "send" && sub !== "read")
      return yield* fail("thread start | send | settle | read | list");

    const threadId = rest[0];
    if (threadId === undefined) return yield* fail("Name the thread.");

    if (sub === "send") {
      const follow = flags.get("follow");
      if ((parsed.all.get("follow")?.length ?? 0) > 1) return yield* fail("Give --follow once.");
      if (
        follow !== undefined &&
        follow !== "now" &&
        follow !== "attention" &&
        follow !== "routine"
      ) {
        return yield* fail("--follow is now, attention or routine.");
      }
      const registered = yield* store.getThread(threadId);
      if (registered?.botId !== botId)
        return yield* fail("You can only message threads you started.");
      const shell = yield* threads
        .getThreadShell(ThreadId.make(threadId))
        .pipe(Effect.orElseSucceed(() => null));
      const owned = { ...registered, projectId: shell?.projectId ?? registered.projectId };
      const text = yield* threadText(rest.slice(1), flags, stdin);
      const current = yield* currentUserWords(call);
      const files = yield* attachmentFiles(attachPaths);
      if (text === "" && files.length === 0) return yield* fail("Write the message.");
      const fresh = flags.has("fresh");
      const userWords = fresh
        ? yield* freshUserWords(owned, current)
        : current === null
          ? []
          : [current];
      const item =
        !fresh || owned.itemId === null
          ? null
          : ((yield* store.listItems(botId)).find((candidate) => candidate.id === owned.itemId) ??
            null);
      const earlierThreads = item === null ? [] : yield* store.listThreads(botId);
      const ownedIndex = earlierThreads.findIndex((thread) => thread.threadId === threadId);
      const context = fresh
        ? yield* workerContext(
            botId,
            item,
            ownedIndex < 0 ? [] : earlierThreads.slice(0, ownedIndex),
          )
        : undefined;
      const message = yield* workerMessage(text, userWords, context);
      const forwarded = yield* workerAttachmentFiles(files, userWords);
      const routineTurn = owned.routineId === null ? null : yield* store.getTurn(botId);
      const nextRoutineMessageId =
        owned.routineId === null || routineTurn === null || routineTurn.answersUser
          ? null
          : yield* store.turnRoutineMessageIdForRoutine(botId, routineTurn.runId, owned.routineId);
      const resetRoutineBeforeSend = owned.routineId !== null && isTerminalRunStatus(owned.status);
      yield* yieldToUser(owned);
      const messageId = MessageId.make(NodeCrypto.randomUUID());
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const attachments = yield* stageAttachments(forwarded.files);
      const sent = yield* Effect.gen(function* () {
        if (nextRoutineMessageId !== null)
          yield* store.recordRoutineWorkerMessage(threadId, messageId, nextRoutineMessageId);
        if (resetRoutineBeforeSend) {
          yield* store.updateThread(
            threadId,
            { routineMessageId: nextRoutineMessageId },
            yield* nowIso,
          );
        }
        const send = ThreadMessageIntake.sendToThread({
          projectId: ProjectId.make(owned.projectId),
          commandId: CommandId.make(newId("fork-bot")),
          threadId: ThreadId.make(threadId),
          messageId,
          text: message,
          attachments,
          yieldToDirectUser: true,
          // A fresh start cannot join a running turn, so it waits for that turn to end.
          ...(fresh ? { mode: "queue", freshContext: true } : { mode: "auto" }),
          createdBy: "system",
          creationSource: "server",
        });
        if (follow === undefined) return yield* send;
        const previousFollow = yield* store.updateThread(threadId, { follow }, yield* nowIso);
        if (previousFollow === null || previousFollow === follow) return yield* send;
        const sent = yield* send.pipe(
          Effect.tapError((cause) =>
            sendWasNotAccepted(cause)
              ? nowIso.pipe(
                  Effect.flatMap((now) =>
                    store.updateThread(threadId, { follow: previousFollow }, now, follow),
                  ),
                  Effect.orDie,
                )
              : Effect.void,
          ),
        );
        runtime.publish(
          botId,
          follow === "now" || previousFollow === "now" ? undefined : "profile",
        );
        return sent;
      }).pipe(
        Effect.onError(() =>
          resetRoutineBeforeSend
            ? nowIso.pipe(
                Effect.flatMap((now) =>
                  store
                    .updateThread(threadId, { routineMessageId: owned.routineMessageId }, now)
                    .pipe(Effect.asVoid),
                ),
                Effect.orDie,
              )
            : Effect.void,
        ),
        Effect.ensuring(
          AttachmentClaims.releaseClaimedAttachments(
            attachments.flatMap((attachment) => {
              const path = resolveAttachmentPath({ attachmentsDir, attachment });
              return path === null ? [] : [path];
            }),
          ),
        ),
        Effect.catch((cause): Effect.Effect<never, BotOperationError | BotRejection> => {
          const forget =
            nextRoutineMessageId !== null && sendWasNotAccepted(cause)
              ? store.recordRoutineWorkerMessage(threadId, messageId, null).pipe(Effect.orDie)
              : Effect.void;
          const rejection =
            cause._tag === "OrchestratorCommandRejectedError" && cause.cause === BOT_USER_TURN_BUSY
              ? toolError(BOT_USER_TURN_BUSY)
              : new BotOperationError({ stage: "send-to-owned-thread", cause });
          return forget.pipe(Effect.andThen(Effect.fail(rejection)));
        }),
      );
      if (current !== null) yield* store.recordForwardedUserWords(threadId, current);
      if (owned.routineId !== null) {
        if (
          nextRoutineMessageId !== null &&
          sent.delivery === "steered" &&
          sent.read === true &&
          sent.run.userMessageId !== messageId
        ) {
          yield* store.recordRoutineWorkerMessage(threadId, messageId, null);
        }
        yield* store.recordRoutineSend(
          threadId,
          sent.run.id,
          nextRoutineMessageId,
          sent.delivery,
          yield* nowIso,
        );
      }
      if (fresh) return `Sent (${sent.delivery}), on a clean context.${forwarded.notice}`;
      const fill = yield* threadContext(owned.projectId, threadId);
      const status = `Sent (${sent.delivery}).${forwarded.notice}`;
      return fill === null || fill.used / fill.max < FRESH_AT
        ? status
        : `${status} ${contextLine(fill)}`;
    }

    // Another bot's work thread is its private workspace, not something in scope.
    const workOf = runtime.workThreads.get(threadId);
    if (workOf !== undefined && workOf !== botId) return yield* fail(`No thread ${threadId}.`);
    const shell = yield* threads
      .getThreadShell(ThreadId.make(threadId))
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null) return yield* fail(`No thread ${threadId}.`);
    const limit = Math.min(Number(flags.get("limit") ?? READ_LIMIT) || READ_LIMIT, 100);
    const records = yield* threads
      .getProjectThreadRecords(
        { projectId: shell.projectId, threadId: ThreadId.make(threadId) },
        ["messages", "runs", "providerTurns"],
        { messageRoles: ["user", "assistant"] },
      )
      .pipe(
        Effect.mapError((cause) => new BotOperationError({ stage: "read-owned-thread", cause })),
      );
    const latestRun = records.runs.toSorted((left, right) => right.ordinal - left.ordinal)[0];
    const owned = yield* store.getThread(threadId);
    const hints =
      owned?.botId === botId && latestRun?.status === "completed"
        ? yield* workerRenderHints(toolCommand(runtime, botId), shell.projectId, threadId, [
            latestRun.id,
          ])
        : [];
    const messages = records.messages
      .filter((message) => message.text.trim() !== "")
      .toSorted(
        (left, right) =>
          DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt),
      )
      .slice(-limit);
    return [
      `"${shell.title}" - latest run ${latestRun?.status ?? "none"}. ${contextLine(contextFill(records))}`,
      ...messages.map(
        (message) =>
          `[${message.role}${message.role === "user" && message.createdBy !== "user" ? ` (${message.createdBy})` : ""}] ${
            message.text.length > READ_CHARS
              ? `${message.text.slice(0, READ_CHARS)}… (cut)`
              : message.text
          }`,
      ),
      ...hints,
    ].join("\n\n");
  });

  /**
   * The user's answer to a question. Approving claims it once and runs the stored call, whose own
   * ownership and permission checks run again; the bot hears the outcome on its next turn.
   */
  const answerQuestion = Effect.fn("ForkBot.answerQuestion")(function* (input: unknown) {
    const runtime = yield* BotRuntime;
    const decoded = yield* decode(AnswerInput, input);
    const store = runtime.existingStore();
    const question =
      (yield* (
        store?.answerQuestion(
          decoded.botId,
          decoded.questionId,
          decoded.approve ? "approved" : "declined",
          yield* nowIso,
        ) ?? Effect.undefined
      )) ?? null;
    if (question === null) {
      return yield* new BotRejection({
        code: "question_closed",
        message: "That question was already answered or has lapsed.",
      });
    }
    if (!decoded.approve) {
      yield* notify(
        question.botId,
        `The user declined your question ${question.id}; it did not run.`,
        true,
        "chat",
      );
      return {};
    }
    let showedReceipt = false;
    const outcome = yield* runTool({
      bot: question.botId,
      onSentReceipt: () => {
        showedReceipt = true;
      },
      argv: question.argv,
      stdin: question.stdin,
      approved: true,
      askedAt: question.createdAt,
      ...(question.conversationId === undefined
        ? {}
        : { approvedConversationId: question.conversationId }),
      ...(decoded.settle && question.canSettle ? { settle: true } : {}),
    }).pipe(
      Effect.map((output) => ({ ok: true, output })),
      Effect.catchTags({
        BotRejection: (error) => Effect.succeed({ ok: false, output: error.message }),
        BotOperationError: (error) =>
          Effect.succeed({ ok: false, output: describeBotError(error) }),
        InboxOperationError: (error) =>
          Effect.succeed({ ok: false, output: describeInboxError(error) }),
        InboxRejection: (error) => Effect.succeed({ ok: false, output: error.message }),
        InboxStoreError: (error) => Effect.succeed({ ok: false, output: error.message }),
        InboxContextError: () =>
          Effect.succeed({ ok: false, output: "The Inbox operation could not be completed." }),
      }),
    );
    yield* store!.setQuestionResult(question.id, outcome.output);
    yield* notify(
      question.botId,
      outcome.ok
        ? `The user approved your question ${question.id}, and it ran: ${outcome.output}${
            showedReceipt
              ? " The user already sees a Sent receipt in chat; no further confirmation is needed."
              : ""
          }`
        : `The user approved your question ${question.id}, but it failed: ${outcome.output}`,
      true,
      "chat",
    );
    return { ok: outcome.ok, output: outcome.output };
  });

  return { authenticateTool, runTool, answerQuestion };
};
