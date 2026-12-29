import { UiStore } from "../ui/store.ts";
// oxlint-disable effecttsgo/node-builtin-import -- UUIDs remain synchronous.
/**
 * Bots: create one, talk to it, and run its turns. A turn starts when the user writes, a routine
 * comes due, or one of its threads needs it; it runs in the bot's one work thread and acts through
 * the `t3bot` tools.
 */
import * as NodeCrypto from "node:crypto";

import { BOT_MEMORY_INDEX, botShortcutStatus, isBotThreadSettled } from "@t3tools/fork-client/bots";
import { expandAssistantCitationsForProvider } from "@t3tools/shared/assistantCitations";
import type {
  BotShortcutSummary,
  BotSummary,
  ReorderBotsInput,
  RoutineWorkerRef,
} from "@t3tools/fork-client/bots";
import type { BotScope } from "@t3tools/fork-client/sse";
import { plainPreview } from "@t3tools/fork-client/text";
import { replaceThreadLinks, type ThreadLink } from "@t3tools/shared/threadLinks";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { latestRootProviderFailure } from "@t3tools/shared/orchestrationV2ThreadError";
import { latestRestartContinuation } from "../../orchestration-v2/RestartBackgroundNote.ts";
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";

import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ChatAttachment, getProviderAttachmentLimitError } from "@t3tools/contracts/chatAttachment";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  OrchestrationV2TurnItemJson,
  type OrchestrationV2Run,
  type OrchestrationV2RunStatus,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as HtmlRender from "../../htmlRender/HtmlRender.ts";
import { removeBotRenders } from "./render.ts";
import * as ServerConfig from "../../config.ts";
import { resolveRuntimeMode } from "../../mcp/delegatedTaskModes.ts";
import * as AttachmentClaims from "../../orchestration-v2/AttachmentClaims.ts";
import { OrchestratorProjectionError } from "../../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreThreadNotFoundError } from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessions from "../../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../../orchestration-v2/ThreadMessageIntake.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import { delegationIdFor } from "../inbox/derive.ts";
import { InboxRuntime } from "../inbox/InboxRuntime.ts";
import {
  delegationLock,
  FollowUpInput,
  InboxOperations,
  settleFromDelegate,
} from "../inbox/operations.ts";
import { chatConfig, configuredChannels } from "./connectors/chat/chat.ts";
import { BotOperationError, BotRejection } from "./errors.ts";
import { memoryThreadTitle, requestMemory, writeMemoryInstructions } from "./memoryRuns.ts";
import { makeToolOperations } from "./tools.ts";
import { firstProviderDefault } from "../threadLaunchDefaults.ts";
import * as Escalation from "./escalation.ts";
import { BotRuntime } from "./BotRuntime.ts";
import {
  attachmentLabels,
  buildPacket,
  chatPreview,
  contextFill,
  EVENT_LIMIT,
  followUpAssigned,
  FRESH_AT,
  RECENT_CHAT_LIMIT,
  type PacketInput,
} from "./packet.ts";
import { shellQuote } from "./shellQuote.ts";
import { nextDueAt } from "./routines.ts";
import { holdsCompletion } from "./userTurn.ts";
import { briefFor, listInstances } from "./connectors/registry.ts";
import {
  connectorSettings,
  EVENT_ATTEMPTS,
  HELD_RUN_SUFFIX,
  isRoutineFailureSuperseded,
  type Bot,
  type BotStoreError,
  type BotSettings,
  type ChatMessage,
  type NewChatMessage,
  type ConnectorSettings,
  type Turn,
  type Routine,
  TERMINAL_RUN_STATUSES,
} from "./store.ts";

const CHAT_PAGE = 50;
const CONTINUATION_RECHECK_MS = 250;
const CONTINUATION_MAX_BACKOFF_MS = 4_000;
const isOrchestratorProjectionError = Schema.is(OrchestratorProjectionError);
const isProjectionThreadNotFound = Schema.is(ProjectionStoreThreadNotFoundError);

const clipEvent = (event: string) => (event.length > 120 ? `${event.slice(0, 120)}…` : event);
const MAX_CHAT_PAGE = 100;
const NAME_CHARS = 60;
const MESSAGE_CHARS = 20_000;
export const INSTRUCTIONS_CHARS = 20_000;
const SET_ASIDE_AFTER_DAYS = 14;
/** A routine starting this much after its time tells the bot both times. */
const LATE_MS = 15 * 60_000;

const TERMINAL: ReadonlySet<string> = new Set(TERMINAL_RUN_STATUSES);

export const isTerminalRunStatus = (status: string) => TERMINAL.has(status);

const badRequest = (message: string, field?: string, cause?: unknown) =>
  new BotRejection({
    code: "bad_request",
    message,
    ...(field ? { field } : {}),
    ...(cause === undefined ? {} : { cause }),
  });

const notFound = () => new BotRejection({ code: "not_found", message: "That bot does not exist." });

export const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));
export const newId = (prefix: string) => `${prefix}_${NodeCrypto.randomUUID()}`;
export const localDay = (at: DateTime.Zoned) => {
  const parts = DateTime.toParts(at);
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
};
export const localTime = (at: DateTime.Zoned) => {
  const parts = DateTime.toParts(at);
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
};

export const decode = <S extends Schema.Top>(schema: S, input: unknown) =>
  Schema.decodeUnknownEffect(schema)(input).pipe(
    Effect.mapError((cause) => badRequest("The request is not valid.", undefined, cause)),
  );

const requireBot = Effect.fn("ForkBot.requireBot")(function* (botId: string) {
  const runtime = yield* BotRuntime;
  const bot = (yield* runtime.existingStore()?.getBot(botId) ?? Effect.undefined) ?? null;
  if (bot === null) return yield* notFound();
  return bot;
});

const handlersFor = Effect.fn("ForkBot.handlersFor")(function* (channelId: string) {
  const runtime = yield* BotRuntime;
  const channel = (yield* configuredChannels()).find(
    (entry) => entry.id === channelId && entry.status !== "disabled",
  );
  const bots = channel
    ? ((yield* runtime.existingStore()?.listBots() ?? Effect.undefined) ?? []).filter(
        (bot) => connectorSettings(bot.settings, channelId).enabled,
      )
    : [];
  const selected =
    bots.find((bot) => chatConfig(connectorSettings(bot.settings, channelId)).mentions) ??
    (bots.length === 1 ? bots[0]! : null);
  return { channel, bots, selected };
});

const listHandlers = Effect.fn("ForkBot.listHandlers")(function* (params: URLSearchParams) {
  const channelId = params.get("channelId");
  if (!channelId) return yield* badRequest("Name the channel.", "channelId");
  const { bots, selected } = yield* handlersFor(channelId);
  return {
    default: selected === null ? null : { id: selected.id, name: selected.name },
    bots: bots.map(({ id, name, paused }) => ({ id, name, paused })),
  };
});

const AssignInput = Schema.Struct({
  ...FollowUpInput.fields,
  botId: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(1000))),
});

const assignFollowUp = Effect.fn("ForkBot.assignFollowUp")(function* (body: unknown) {
  const input = yield* decode(AssignInput, body);
  const runtime = yield* BotRuntime;
  const inbox = yield* InboxOperations;
  const delegationId = delegationIdFor(input);
  const result = yield* delegationLock(delegationId).withPermit(
    Effect.gen(function* () {
      const { channel, bots, selected } = yield* handlersFor(input.channelId);
      if (!channel)
        return yield* new BotRejection({ code: "channel_off", message: "The channel is off." });
      const bot = input.botId === undefined ? selected : bots.find(({ id }) => id === input.botId);
      if (!bot)
        return yield* new BotRejection({
          code: "no_bot",
          message: "Choose a bot with this channel enabled.",
        });

      const { delegation, links, untilMessageId, source } = yield* inbox.openFollowUp(input, {
        kind: "bot",
        id: bot.id,
        name: bot.name,
      });
      const store = yield* runtime.store;
      const followUp = {
        channelId: delegation.channelId,
        delegationId,
        conversationId: delegation.conversationId,
        anchorMessageId: delegation.anchorMessageId,
        scope: delegation.scope ?? input.scope,
        untilMessageId,
        untilAt: delegation.untilAt,
        linkedThreadIds: links.map((link) => link.threadId),
      };
      const note = input.note?.trim() ?? "";
      const assigned = yield* store.assignFollowUp(
        bot.id,
        followUp,
        delegation.preview || "Inbox follow-up",
        note,
        yield* nowIso,
        (id) => followUpAssigned(id, followUp, note, toolCommand(runtime, bot.id)),
        {
          text: source?.preview ?? delegation.preview ?? "",
          event: {
            kind: "handoff",
            channelId: followUp.channelId,
            channelName: channel.config?.displayName ?? channel.name,
            conversationId: followUp.conversationId,
            conversationName: source?.name || followUp.conversationId,
            messageId: source?.messageId ?? followUp.anchorMessageId,
            ...(note === "" ? {} : { instructions: note }),
            ...(source?.openUrl ? { openUrl: source.openUrl } : {}),
          },
        },
      );
      yield* inbox.refreshFollowUp(followUp.channelId, followUp.conversationId);
      return assigned;
    }),
  );
  if (result.created) {
    runtime.publish(result.botId);
    yield* wake(result.botId).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not wake the bot for an inbox follow-up.", { cause }),
      ),
    );
  }
  return { delegationId, itemId: result.itemId, created: result.created };
});

/** Read the workspace entries needed by the wake packet and CLI. */
const readWorkspace = Effect.fn("ForkBot.readWorkspace")(function* (
  botId: string,
  includeSettled = true,
) {
  const runtime = yield* BotRuntime;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const store = yield* runtime.store;
  const owned = yield* store.listThreads(botId);
  const snapshot =
    owned.length === 0
      ? null
      : yield* threads
          .getShellSnapshot({
            location: "active",
            unsettledOnly: !includeSettled,
            threadIds: owned.map((thread) => ThreadId.make(thread.threadId)),
          })
          .pipe(Effect.orElseSucceed(() => null));
  const shells =
    snapshot === null ? null : new Map(snapshot.threads.map((thread) => [thread.id, thread]));
  return {
    items: yield* store.listItems(botId),
    threads: owned.flatMap((thread) => {
      const shell = shells?.get(ThreadId.make(thread.threadId));
      if (shells !== null && shell === undefined) return [];
      const {
        heldUserInput: _heldUserInput,
        heldSourceRunId: _heldSourceRunId,
        heldRoutineFiring: _heldRoutineFiring,
        routineFailureRunId: _routineFailureRunId,
        routineFailureFiring: _routineFailureFiring,
        ...visible
      } = thread;
      return [
        {
          ...visible,
          title: shell?.title ?? null,
          takenOver: false,
          ...(shell === undefined ? {} : { settled: isBotThreadSettled(shell) }),
        },
      ];
    }),
    routines: yield* store.listRoutines(botId),
  } satisfies PacketInput["workspace"];
});

/** What a message with no text shows in a preview, as the chat apps do: `[Image]`, `[File] name`. */
const attachmentPreview = (attachments: ReadonlyArray<ChatAttachment> | undefined) =>
  attachments
    ?.map((attachment) => (attachment.type === "image" ? "[Image]" : `[File] ${attachment.name}`))
    .join(" ") ?? "";

const PREVIEW_CHARS = 200;

const clipPreview = (text: string) => {
  if (text.length <= PREVIEW_CHARS) return text;
  const characters = Array.from(text);
  return characters.length <= PREVIEW_CHARS
    ? text
    : `${characters
        .slice(0, PREVIEW_CHARS - 1)
        .join("")
        .trimEnd()}…`;
};

function summarizeMessage(message: ChatMessage): NonNullable<BotSummary["lastMessage"]> {
  const text =
    chatPreview(message.text) ||
    attachmentPreview(message.attachments) ||
    (message.renders?.[0]?.title ?? "");
  const threadLinks: Array<ThreadLink & { label?: string }> = [];
  const withLinkLabels = replaceThreadLinks(text, (link, label) => {
    threadLinks.push({ ...link, ...(label ? { label: clipPreview(label.trim()) } : {}) });
    return label?.trim() || "Thread";
  });
  return {
    role: message.role,
    text: text.length > PREVIEW_CHARS ? clipPreview(plainPreview(withLinkLabels)) : text,
    createdAt: message.createdAt,
    ...(threadLinks.length === 0 ? {} : { threadLinks }),
  };
}

const listBots = Effect.fn("ForkBot.listBots")(function* () {
  const store = (yield* BotRuntime).existingStore();
  if (store === null) return { bots: [] };
  const threads = yield* ThreadManagement.ThreadManagementService;
  const rows = yield* store.listBotSummaries();
  const owned = yield* store.listThreads();
  const snapshot =
    owned.length === 0
      ? null
      : yield* threads
          .getShellSnapshot({
            location: "active",
            threadIds: owned.map((thread) => ThreadId.make(thread.threadId)),
          })
          .pipe(
            Effect.mapError(
              (cause) => new BotOperationError({ stage: "list-owned-threads", cause }),
            ),
          );
  const shells = new Map(snapshot?.threads.map((shell) => [shell.id, shell]));
  const ownedByBot = Map.groupBy(owned, (thread) => thread.botId);
  const activeItems = new Set(yield* store.listActiveItemIds());
  const successfulFirings = new Map(yield* store.listSuccessfulRoutineFirings());
  return {
    bots: rows.map(({ last, ...bot }): BotSummary => {
      const managedThreadIds: string[] = [];
      const shortcuts: BotShortcutSummary[] = [];
      for (const thread of (ownedByBot.get(bot.id) ?? []).toReversed()) {
        const shell = shells.get(ThreadId.make(thread.threadId));
        if (shell === undefined) continue;
        managedThreadIds.push(thread.threadId);
        if (isBotThreadSettled(shell)) continue;
        const itemActive = thread.itemId !== null && activeItems.has(thread.itemId);
        const held =
          thread.heldSourceRunId !== null || thread.lastRunKey?.endsWith(HELD_RUN_SUFFIX) === true;
        const status = botShortcutStatus(shell, held);
        if (status === "idle" && (thread.routineId !== null || !itemActive)) continue;
        if (
          status === "failed" &&
          isRoutineFailureSuperseded(thread, shell.latestRunId, successfulFirings)
        )
          continue;
        shortcuts.push({
          threadId: thread.threadId,
          projectId: thread.projectId,
          itemId: thread.itemId,
          routineId: thread.routineId,
          follow: thread.follow,
          status: shell.status,
          itemActive,
          held,
        });
      }
      return {
        ...bot,
        lastMessage: last === null ? null : summarizeMessage(last),
        managedThreadIds,
        shortcuts,
      };
    }),
  };
});

const ReorderInput: Schema.Codec<ReorderBotsInput, ReorderBotsInput> = Schema.Struct({
  positions: Schema.Array(
    Schema.Struct({
      botId: Schema.String,
      index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    }),
  ),
});

const reorderBots = Effect.fn("ForkBot.reorderBots")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const { positions } = yield* decode(ReorderInput, input);
  const store = runtime.existingStore();
  if (store !== null) {
    const changedBotId = yield* store.reorderBots(positions);
    if (changedBotId !== null) runtime.publish(changedBotId);
  }
  return {};
});

const ACTIVITY_CHARS = 240;
/** A step's item stays small on the wire; a bigger one goes as its text alone. */
const STEP_JSON_CHARS = 8_192;

/** What a thread item gives the bot chat's status: a finished message's line, or a tool step. */
export interface ActivityLine {
  /** Repeats of the same key are not pushed again. */
  readonly key: string;
  readonly text: string;
  /** The tool item, JSON-encoded without its output, so clients label it as the timeline does. */
  readonly step?: unknown;
}

const STEP_TYPES = new Set<OrchestrationV2TurnItem["type"]>([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
  "subagent",
]);

const encodeStep = Schema.encodeUnknownOption(OrchestrationV2TurnItemJson);

function withoutOutput(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  switch (item.type) {
    case "command_execution":
    case "dynamic_tool": {
      const { output: _output, ...bare } = item;
      return bare;
    }
    case "file_change": {
      const { diffStr: _diff, oldStr: _old, newStr: _new, ...bare } = item;
      return bare;
    }
    default:
      return item;
  }
}

function stepOf(item: OrchestrationV2TurnItem): unknown {
  const bare = withoutOutput(item);
  const encoded = encodeStep(bare);
  if (encoded._tag === "None") return undefined;
  return JSON.stringify(encoded.value).length > STEP_JSON_CHARS ? undefined : encoded.value;
}

const clip = (line: string) =>
  line.length > ACTIVITY_CHARS ? `${line.slice(0, ACTIVITY_CHARS - 1)}…` : line;

/**
 * The first line of a finished assistant message, or a tool call once as it starts. Streamed
 * text, reasoning and NO_REPLY are left out, so it moves once per message or tool.
 */
export function activityLine(
  item: OrchestrationV2TurnItem,
  /** The key last shown: a step already shown is not encoded again. */
  shownKey?: string,
): ActivityLine | null {
  if (STEP_TYPES.has(item.type)) {
    if (shownKey === `step:${item.id}`) return null;
    const fallback =
      item.type === "command_execution" ? item.input.split("\n")[0] : (item.title ?? item.type);
    const step = stepOf(item);
    return {
      key: `step:${item.id}`,
      text: clip(chatPreview(fallback ?? "") || item.type),
      ...(step === undefined ? {} : { step }),
    };
  }
  if (item.type !== "assistant_message" || item.streaming) return null;
  const line = (replyText(item.text) ?? "")
    .split("\n")
    .map((part) => chatPreview(part.replace(/^\s*(?:[#>*-]+|\d+\.)\s+/, "")))
    .find((part) => part !== "");
  if (line === undefined) return null;
  return { key: `text:${line}`, text: clip(line) };
}

/** The latest line since it started working, and the thread it came from. */
const activityOf = (runtime: BotRuntime["Service"], botId: string, since: string | null) => {
  const latest = runtime.activity.get(botId);
  return since === null || latest?.since !== since
    ? null
    : {
        text: latest.text,
        threadId: latest.threadId,
        ...(latest.step === undefined ? {} : { step: latest.step }),
      };
};

const recentActivityOf = (runtime: BotRuntime["Service"], botId: string, since: string | null) => {
  if (since === null) return [];
  const entries = (
    runtime as BotRuntime["Service"] & {
      readonly recentActivity?: BotRuntime["Service"]["recentActivity"];
    }
  ).recentActivity?.get(botId);
  if (!entries || entries.length === 0 || entries[0]?.since !== since) {
    const latest = activityOf(runtime, botId, since);
    return latest === null ? [] : [latest];
  }
  return entries.map((entry) => ({
    text: entry.text,
    threadId: entry.threadId,
    ...(entry.step === undefined ? {} : { step: entry.step }),
  }));
};

const routineWorkerShells = Effect.fn("ForkBot.routineWorkerShells")(function* (
  workers: ReadonlyArray<RoutineWorkerRef>,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  return new Map(
    yield* Effect.forEach(
      new Set(workers.map(({ threadId }) => threadId)),
      (id) =>
        threads.getThreadShell(ThreadId.make(id)).pipe(
          Effect.map((shell) => [id, shell] as const),
          Effect.orElseSucceed(() => [id, undefined] as const),
        ),
      { concurrency: 8 },
    ),
  );
});

const visibleRoutineWorker = (
  worker: RoutineWorkerRef,
  shells: Effect.Success<ReturnType<typeof routineWorkerShells>>,
  current?: RoutineWorkerRef | null,
): RoutineWorkerRef | null => {
  const live = current?.runId != null && current.runId !== worker.runId ? current : worker;
  const shell = shells.get(worker.threadId);
  if (shell === undefined) return live;
  if (shell === null || shell.deletedAt != null) return null;
  if (current != null) {
    if (shell.latestRunId == null) return { ...live, title: shell.title };
    const runAt =
      shell.latestRunCompletedAt ??
      shell.latestRunStartedAt ??
      shell.latestRunRequestedAt ??
      (shell.latestRunId !== worker.runId ? shell.updatedAt : undefined);
    const updatedAt = runAt == null ? live.updatedAt : DateTime.formatIso(runAt);
    return {
      ...live,
      title: shell.title,
      runId: shell.latestRunId,
      status:
        shell.status === "completed" && holdsCompletion(shell) ? current.status : shell.status,
      updatedAt:
        shell.latestRunId === worker.runId && worker.updatedAt > updatedAt
          ? worker.updatedAt
          : updatedAt,
    };
  }
  const latestRunAt =
    shell.latestRunCompletedAt ??
    shell.latestRunStartedAt ??
    shell.latestRunRequestedAt ??
    shell.updatedAt;
  const liveUpdatedAt = latestRunAt == null ? worker.updatedAt : DateTime.formatIso(latestRunAt);
  return {
    ...worker,
    title: shell.title,
    ...(worker.runId === null || worker.runId === shell.latestRunId
      ? {
          status:
            shell.status === "completed" && holdsCompletion(shell) ? worker.status : shell.status,
          runId: shell.latestRunId,
          updatedAt: liveUpdatedAt > worker.updatedAt ? liveUpdatedAt : worker.updatedAt,
        }
      : {}),
  };
};

const enrichRoutineChat = Effect.fn("ForkBot.enrichRoutineChat")(function* <
  Message extends ChatMessage,
>(page: {
  readonly chat: ReadonlyArray<Message>;
  readonly targetMessage?: Message | null;
  readonly hasOlder: boolean;
  readonly beforeSeq: number | null;
}) {
  const shells = yield* routineWorkerShells(
    [...page.chat, ...(page.targetMessage ? [page.targetMessage] : [])].flatMap(({ event }) =>
      event?.kind === "routine" ? (event.workers ?? []) : [],
    ),
  );
  const enrich = (message: Message) => {
    const event = message.event;
    if (event?.kind !== "routine" || event.workers === undefined) return message;
    return {
      ...message,
      event: {
        ...event,
        workers: event.workers
          .map((worker) => visibleRoutineWorker(worker, shells))
          .filter((worker) => worker !== null),
      },
    };
  };
  return {
    ...page,
    chat: page.chat.map(enrich),
    ...(page.targetMessage ? { targetMessage: enrich(page.targetMessage) } : {}),
  };
});

const readWorkspaceFields = Effect.fn("ForkBot.readWorkspaceFields")(function* (
  botId: string,
  includeRecentWorkers = false,
) {
  const runtime = yield* BotRuntime;
  const store = yield* runtime.store;
  const memory = yield* store.getMemoryState(botId);
  const workspace = yield* readWorkspace(botId);
  const workersByRoutine = new Map<number, RoutineWorkerRef[]>();
  if (includeRecentWorkers && workspace.routines.length > 0) {
    const candidates = yield* store.listRoutineWorkerCandidates(botId);
    const shells = yield* routineWorkerShells(candidates.map(({ worker }) => worker));
    const visible = candidates
      .flatMap(({ routineId, worker, current }) => {
        const resolved = visibleRoutineWorker(worker, shells, current);
        return resolved === null ? [] : [{ routineId, worker: resolved }];
      })
      .sort((left, right) => right.worker.updatedAt.localeCompare(left.worker.updatedAt));
    for (const { routineId, worker } of visible) {
      const recent = workersByRoutine.get(routineId) ?? [];
      if (recent.length >= 5) continue;
      recent.push(worker);
      workersByRoutine.set(routineId, recent);
    }
  }
  return {
    instructions: yield* runtime.files.readInstructions(runtime.botsDir, botId),
    ...workspace,
    routines: includeRecentWorkers
      ? workspace.routines.map((routine) => ({
          ...routine,
          recentWorkers: workersByRoutine.get(routine.id) ?? [],
        }))
      : workspace.routines,
    memory: {
      ...(yield* runtime.files.memory.summary(runtime.botsDir, botId)),
      threadId: memory?.threadId ?? null,
      lastRun: memory?.state.lastRun ?? null,
    },
    skills: yield* runtime.files.listSkills(runtime.botsDir, botId),
    connectors: yield* Effect.forEach(yield* listInstances(), ({ connector, instance }) =>
      (connector.info?.(instance.id) ?? Effect.succeed({})).pipe(
        Effect.map((info) => ({ ...instance, info })),
      ),
    ),
  };
});

const profileHeader = Effect.fn("ForkBot.profileHeader")(function* (bot: Bot) {
  const today = localDay(yield* DateTime.nowInCurrentZone.pipe(DateTime.withCurrentZoneLocal));
  return {
    createdAt: bot.createdAt,
    workProjectId: bot.workProjectId,
    settings: bot.settings,
    lastTurnDay: bot.lastTurnDay,
    turnsToday: bot.lastTurnDay === today ? bot.turnsToday : 0,
  };
});

const readChatFields = Effect.fn("ForkBot.readChatFields")(function* (
  botId: string,
  since: string | null,
) {
  const runtime = yield* BotRuntime;
  const store = yield* runtime.store;
  return {
    workingSince: since,
    activity: activityOf(runtime, botId, since),
    recentActivity: recentActivityOf(runtime, botId, since),
    ...(yield* store.chatPage(botId, CHAT_PAGE).pipe(Effect.flatMap(enrichRoutineChat))),
    questions: yield* store.openQuestions(botId),
    workspacePath: runtime.files.workspacePath(runtime.botsDir, botId),
  };
});

const readChatView = Effect.fn("ForkBot.readChatView")(function* (params: URLSearchParams) {
  const runtime = yield* BotRuntime;
  const botId = params.get("botId") ?? "";
  const header = yield* runtime.existingStore()?.getBotChatHeader(botId) ?? Effect.succeed(null);
  if (header === null) return yield* notFound();
  return { bot: header.bot, ...(yield* readChatFields(botId, header.workingSince)) };
});

const readBot = Effect.fn("ForkBot.readBot")(function* (params: URLSearchParams) {
  const bot = yield* requireBot(params.get("botId") ?? "");
  const header = yield* profileHeader(bot);
  const store = yield* (yield* BotRuntime).store;
  const chat = yield* readChatFields(bot.id, yield* store.workingSince(bot.id));
  const workspace = yield* readWorkspaceFields(bot.id);
  return {
    bot: {
      ...bot,
      workThreadId: bot.workProjectId === null ? null : bot.workThreadId,
      turnsToday: header.turnsToday,
    },
    ...chat,
    ...workspace,
  };
});

const readProfile = Effect.fn("ForkBot.readProfile")(function* (params: URLSearchParams) {
  const input = yield* decode(Schema.Struct({ botId: Schema.String }), Object.fromEntries(params));
  if (input.botId.trim() === "") return yield* badRequest("Name a bot.", "botId");
  const bot = yield* requireBot(input.botId);
  return { bot: yield* profileHeader(bot), ...(yield* readWorkspaceFields(bot.id, true)) };
});

const ChatPageInput = Schema.Struct({
  botId: Schema.String,
  beforeSeq: Schema.optional(Schema.String),
  aroundMessageId: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.String),
});

const positiveInteger = (value: string) =>
  /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0;

const readChatPage = Effect.fn("ForkBot.readChatPage")(function* (params: URLSearchParams) {
  const runtime = yield* BotRuntime;
  const input = yield* decode(ChatPageInput, Object.fromEntries(params));
  if (input.botId.trim() === "") return yield* badRequest("Name a bot.", "botId");
  if (input.beforeSeq !== undefined && !positiveInteger(input.beforeSeq)) {
    return yield* badRequest("Use a positive integer cursor.", "beforeSeq");
  }
  if (input.limit !== undefined && !positiveInteger(input.limit)) {
    return yield* badRequest("Use a positive integer limit.", "limit");
  }
  const bot = yield* requireBot(input.botId);
  const limit =
    input.limit === undefined ? CHAT_PAGE : Math.min(Number(input.limit), MAX_CHAT_PAGE);
  const store = yield* runtime.store;
  if (input.aroundMessageId !== undefined && input.aroundMessageId.trim() !== "") {
    return yield* store
      .chatPageAroundMessage(
        bot.id,
        input.aroundMessageId,
        Math.max(limit, MAX_CHAT_PAGE),
        input.beforeSeq === undefined ? undefined : Number(input.beforeSeq),
      )
      .pipe(Effect.flatMap(enrichRoutineChat));
  }
  if (input.beforeSeq === undefined) {
    return yield* badRequest("Use a positive integer cursor.", "beforeSeq");
  }
  return yield* store
    .chatPage(bot.id, limit, Number(input.beforeSeq))
    .pipe(Effect.flatMap(enrichRoutineChat));
});

const WorkspaceFileInput = Schema.Struct({
  botId: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["memory", "skill", "shared-skill"]),
});

const readWorkspaceFile = Effect.fn("ForkBot.readWorkspaceFile")(function* (
  params: URLSearchParams,
) {
  const runtime = yield* BotRuntime;
  const input = yield* decode(WorkspaceFileInput, Object.fromEntries(params));
  const bot = yield* requireBot(input.botId);
  if (!runtime.files.memory.validName(input.name)) {
    return yield* badRequest("Name a file in the bot's folder.", "name");
  }
  const base =
    input.kind === "skill"
      ? runtime.files.ownSkillsPath(runtime.botsDir, bot.id)
      : input.kind === "shared-skill"
        ? runtime.files.sharedSkillsPath(runtime.botsDir)
        : runtime.files.memory.memoryPath(runtime.botsDir, bot.id);
  const text = yield* runtime.files.memory.readFile(
    base,
    input.name,
    input.kind === "skill" || input.kind === "shared-skill",
  );
  if (text === null) {
    return yield* new BotRejection({
      code: "not_found",
      message: "No such file.",
    });
  }
  return { name: input.name, text: text.slice(0, WORKSPACE_FILE_CHARS) };
});

const WORKSPACE_FILE_CHARS = 200_000;

const CreateInput = Schema.Struct({
  name: Schema.String,
  modelSelection: Schema.optional(Schema.NullOr(Schema.Unknown)),
  runtimeMode: Schema.optional(RuntimeMode),
  brief: Schema.optional(Schema.NullOr(Schema.String)),
});

const createBot = Effect.fn("ForkBot.createBot")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const decoded = yield* decode(CreateInput, input);
  const name = decoded.name.trim();
  if (name === "" || name.length > NAME_CHARS) {
    return yield* badRequest(`Name the bot in 1 to ${NAME_CHARS} characters.`, "name");
  }
  const brief = decoded.brief?.trim() ?? "";
  if (brief.length > MESSAGE_CHARS) {
    return yield* badRequest(`Write 1 to ${MESSAGE_CHARS} characters.`, "brief");
  }
  // No pick means the model the picker shows first: the first ready provider's default.
  const picked =
    decoded.modelSelection === undefined || decoded.modelSelection === null
      ? firstProviderDefault(yield* (yield* ProviderRegistry.ProviderRegistry).getProviders)
      : decoded.modelSelection;
  const modelSelection = yield* decode(ModelSelection, picked).pipe(
    Effect.mapError((error) => badRequest("Choose a model.", "modelSelection", error.cause)),
  );
  // Its work thread lives in the scratch project; refuse now rather than on the first message.
  yield* (yield* ManagedProjectFolders).ensureScratchProject.pipe(
    Effect.mapError(
      (cause) =>
        new BotRejection({
          cause,
          code: "scratch_unavailable",
          message:
            "Bots need the No project folder, which is unavailable when T3's data directory is inside a Git checkout.",
        }),
    ),
  );
  const id = newId("bot");
  yield* runtime.files.ensureWorkspace(runtime.botsDir, id).pipe(
    Effect.andThen(runtime.files.memory.writeIndex(runtime.botsDir, id)),
    Effect.mapError((cause) => new BotOperationError({ stage: "create-workspace", cause })),
  );
  yield* runtime.files
    .writeToken(runtime.botsDir, id)
    .pipe(Effect.mapError((cause) => new BotOperationError({ stage: "write-token", cause })));
  yield* (yield* runtime.store).createBot(
    { id, name, modelSelection, createdAt: yield* nowIso },
    decoded.runtimeMode ?? (yield* runtimeModeFor(modelSelection, "auto")),
    brief === "" ? undefined : { id: newId("msg"), text: brief },
  );
  yield* runtime.active.open;
  runtime.publish(id);
  if (brief !== "") yield* wake(id);
  return { botId: id };
});

/** A rule goes on its own line at the end, as a list item unless it already is one. */
export function appendRule(instructions: string, rule: string): string {
  const line = /^\s*(?:[-*+]|\d+[.)])\s/.test(rule) ? rule.trim() : `- ${rule.trim()}`;
  return instructions.trim() === "" ? line : `${instructions.trimEnd()}\n${line}`;
}

const InstructionsInput = Schema.Struct({ botId: Schema.String, instructions: Schema.String });

const saveInstructions = Effect.fn("ForkBot.saveInstructions")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const decoded = yield* decode(InstructionsInput, input);
  const bot = yield* requireBot(decoded.botId);
  if (decoded.instructions.length > INSTRUCTIONS_CHARS) {
    return yield* badRequest(
      `Keep the instructions under ${INSTRUCTIONS_CHARS} characters.`,
      "instructions",
    );
  }
  yield* writeMemoryInstructions(bot.id, () => Effect.succeed(decoded.instructions)).pipe(
    Effect.mapError((cause) => new BotOperationError({ stage: "save-instructions", cause })),
  );
  yield* (yield* runtime.store).enqueue(
    bot.id,
    "The user edited your instructions.",
    false,
    yield* nowIso,
  );
  runtime.publish(bot.id, "profile");
  return {};
});

const BotIdInput = Schema.Struct({ botId: Schema.String });

/** Threads it started stay as ordinary threads; the bot, its work thread, and its workspace go. */
const deleteBot = Effect.fn("ForkBot.deleteBot")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const { botId } = yield* decode(BotIdInput, input);
  const widgets = yield* UiStore;
  const { bot, memoryThreadId } = yield* runtime.memoryLock.withPermit(
    runtime.turnLock.withPermit(
      Effect.gen(function* () {
        const bot = yield* requireBot(botId);
        const store = yield* runtime.store;
        const memoryThreadId =
          (yield* store.getMemoryState(botId))?.state.run?.threadId ?? bot.memoryThreadId;
        yield* Effect.uninterruptible(
          store.deleteBot(bot.id).pipe(
            Effect.flatMap((attachments) =>
              removeBotRenders(attachments).pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("Could not clean up Bot render attachments.", { botId, cause }),
                ),
              ),
            ),
            Effect.andThen(
              widgets
                .deleteByScope("bot", bot.id)
                .pipe(
                  Effect.catch((cause) =>
                    Effect.logWarning("Could not clean up Bot widget scope.", { botId, cause }),
                  ),
                ),
            ),
          ),
        );
        yield* cancelContinuationWait(runtime, bot.id);
        if (bot.workThreadId !== null) runtime.workThreads.delete(bot.workThreadId);
        for (const [threadId, owner] of runtime.ownedThreads) {
          if (owner === bot.id) runtime.ownedThreads.delete(threadId);
        }
        return { bot, memoryThreadId };
      }),
    ),
  );
  if (memoryThreadId !== null) {
    yield* (yield* ThreadManagement.ThreadManagementService)
      .dispatch({
        type: "thread.delete",
        commandId: CommandId.make(newId("fork-bot")),
        threadId: ThreadId.make(memoryThreadId),
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("A bot could not delete its memory thread.", { cause }),
        ),
      );
    runtime.memoryThreads.delete(memoryThreadId);
  }
  if (bot.workThreadId !== null && bot.workProjectId !== null) {
    yield* (yield* ThreadManagement.ThreadManagementService)
      .dispatch({
        type: "thread.delete",
        commandId: CommandId.make(newId("fork-bot")),
        threadId: ThreadId.make(bot.workThreadId),
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("A bot could not delete its work thread.", { cause }),
        ),
      );
  }
  yield* runtime.files.removeBot(runtime.botsDir, bot.id);
  runtime.publish(bot.id);
  return {};
});

const MessageInput = Schema.Struct({
  botId: Schema.String,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
});

const sendMessage = Effect.fn("ForkBot.sendMessage")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const decoded = yield* decode(MessageInput, input);
  const text = decoded.text.trim();
  const attachments = decoded.attachments ?? [];
  const messageId = newId("msg");
  yield* runtime.turnLock.withPermit(
    Effect.gen(function* () {
      const bot = yield* requireBot(decoded.botId);
      if (text.length > MESSAGE_CHARS) {
        return yield* badRequest(`Write 1 to ${MESSAGE_CHARS} characters.`, "text");
      }
      if (text === "" && attachments.length === 0) {
        return yield* badRequest("Write a message or attach a file.", "text");
      }
      const limitError = getProviderAttachmentLimitError(attachments);
      if (limitError !== undefined) return yield* badRequest(limitError, "attachments");
      if (
        attachments.some((attachment) => !AttachmentClaims.attachmentIsPendingUpload(attachment))
      ) {
        return yield* badRequest("Message attachments must be pending uploads.", "attachments");
      }

      const store = yield* runtime.store;
      const message = {
        id: messageId,
        botId: bot.id,
        role: "user" as const,
        text,
        createdAt: yield* nowIso,
      };
      yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          if (attachments.length === 0) {
            yield* store.addChat(message);
          } else {
            const threadId = bot.workThreadId ?? newId("fork-bot");
            if (bot.workThreadId === null) yield* store.setWorkThread(bot.id, threadId, null);
            const claimed = yield* restore(
              AttachmentClaims.claimPendingAttachments({ threadId, attachments }),
            ).pipe(
              Effect.mapError((cause) =>
                badRequest("Could not claim the message attachments.", "attachments", cause),
              ),
            );
            yield* store
              .addChat({ ...message, attachments: claimed.attachments })
              .pipe(
                Effect.onError(() =>
                  AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths),
                ),
              );
          }
          runtime.publish(bot.id, "chat");
          // Register while still holding the insert lock, in persisted chat order.
          yield* runtime.scheduleMessageDelivery(bot.id, deliverMessage(bot.id, messageId));
        }),
      );
    }),
  );
  return { messageId };
});

const deliverMessage = Effect.fn("ForkBot.deliverMessage")(
  function* (botId: string, messageId: string) {
    const runtime = yield* BotRuntime;
    const steered = yield* runtime.turnLock.withPermit(
      Effect.gen(function* () {
        const store = yield* runtime.store;
        const bot = yield* store.getBot(botId);
        if (bot === null) return true;
        const message = yield* store.waitingMessage(botId, messageId);
        // An earlier wake may already have taken this message into its packet.
        if (message === null) return true;
        return yield* steer(bot, messageId, message.text, message.attachments ?? []);
      }),
    );
    if (!steered) yield* wake(botId);
  },
  (effect, botId, messageId) =>
    effect.pipe(
      Effect.catchCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
        return Effect.gen(function* () {
          const runtime = yield* BotRuntime;
          yield* Effect.logWarning("A bot message could not be delivered.", {
            botId,
            messageId,
            cause,
          });
          yield* runtime.turnLock
            .withPermit(
              Effect.gen(function* () {
                if ((yield* (yield* runtime.store).getBot(botId)) !== null) {
                  yield* postError(botId, "Could not deliver the message to the bot.");
                }
              }),
            )
            .pipe(Effect.ignoreCause({ log: true }));
        });
      }),
    ),
);

const activeSteeringAcceptsAttachments = Effect.fn("ForkBot.activeSteeringAcceptsAttachments")(
  function* (turn: Turn) {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const records = yield* threads
      .getThreadRecords(ThreadId.make(turn.threadId), ["runs", "providerThreads"], {
        runIds: [RunId.make(turn.runId)],
      })
      .pipe(Effect.option);
    if (Option.isNone(records)) return undefined;
    const run = records.value.runs.find(({ id }) => id === turn.runId);
    const providerThread = records.value.providerThreads.find(
      ({ id }) => id === run?.providerThreadId,
    );
    if (providerThread?.providerSessionId == null) return undefined;
    const sessions = yield* ProviderSessions.ProviderSessionManagerV2;
    const session = yield* sessions
      .get(providerThread.providerSessionId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    return Option.getOrNull(session)?.providerSession.capabilities.turns
      .activeSteeringAcceptsAttachments;
  },
);

/** A message that arrives mid-turn joins that turn; false when there is none to join. */
const steer = Effect.fn("ForkBot.steer")(function* (
  bot: Bot,
  messageId: string,
  text: string,
  attachments: ReadonlyArray<ChatAttachment>,
) {
  const runtime = yield* BotRuntime;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const store = yield* runtime.store;
  const turn = yield* store.getTurn(bot.id);
  if (turn === null || bot.workProjectId === null) return false;
  if (attachments.length > 0 && (yield* activeSteeringAcceptsAttachments(turn)) === false)
    return false;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const sent = yield* Effect.result(
    threads.sendToThread({
      projectId: ProjectId.make(bot.workProjectId),
      commandId: CommandId.make(newId("fork-bot")),
      threadId: ThreadId.make(turn.threadId),
      messageId: MessageId.make(NodeCrypto.randomUUID()),
      text: `The user, while you work:\n${expandAssistantCitationsForProvider(text)}${attachmentLabels(attachments, attachmentsDir)}`,
      attachments,
      mode: "steer",
      createdBy: "system",
      creationSource: "server",
    }),
  );
  if (Result.isFailure(sent) || sent.success.delivery !== "steered") return false;
  yield* store.markAnswered(bot.id, turn.runId, [messageId]);
  runtime.publish(bot.id, "chat");
  return true;
});

const postError = Effect.fn("ForkBot.postError")(function* (botId: string, text: string) {
  const runtime = yield* BotRuntime;
  yield* (yield* runtime.store).addChat({
    id: newId("msg"),
    botId,
    role: "error",
    text,
    createdAt: yield* nowIso,
  });
  runtime.publish(botId, "chat");
});

/** The bot's chosen mode, or the broadest narrower one its provider offers. */
export const runtimeModeFor = Effect.fn("ForkBot.runtimeModeFor")(function* (
  modelSelection: ModelSelection,
  wanted: RuntimeMode,
) {
  const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
  return yield* resolveRuntimeMode(wanted, undefined, {
    modelSelection,
    supportedRuntimeModes: providers.find(
      (provider) => provider.instanceId === modelSelection.instanceId,
    )?.supportedRuntimeModes,
  }).pipe(Effect.orElseSucceed(() => wanted));
});

/** A model as the `thread start` flags that pick it. */
export const modelFlags = (selection: ModelSelection) =>
  `--provider ${selection.instanceId} --model ${selection.model}`;

/** What its threads run on unless it names another: its own model when the set one is gone. */
const configuredModel = Effect.fn("ForkBot.configuredModel")(function* (
  bot: Bot,
  wanted: ModelSelection | null,
) {
  if (wanted === null) return bot.modelSelection;
  const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
  return providers.some((provider) => provider.instanceId === wanted.instanceId)
    ? wanted
    : bot.modelSelection;
});

const threadModelFor = (bot: Bot) => configuredModel(bot, bot.settings.threadModel);
export const memoryModelFor = (bot: Bot) => configuredModel(bot, bot.settings.memoryModel);

/**
 * Puts the work thread in the bot's mode. The thread can drift from it: sending from its composer
 * sets the composer's mode, so each turn re-applies the bot's.
 */
const alignWorkThreadMode = Effect.fn("ForkBot.alignWorkThreadMode")(function* (bot: Bot) {
  if (bot.workThreadId === null || bot.workProjectId === null) return;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const threadId = ThreadId.make(bot.workThreadId);
  const shell = yield* threads.getThreadShell(threadId);
  const wanted = yield* runtimeModeFor(bot.modelSelection, bot.settings.runtimeMode);
  if (shell === null || shell.runtimeMode === wanted) return;
  yield* threads.dispatch({
    type: "thread.runtime-mode.set",
    commandId: CommandId.make(newId("fork-bot")),
    threadId,
    runtimeMode: wanted,
  });
});

/** Sends the packet as a new turn: launches the work thread on the first one. */
const dispatch = Effect.fn("ForkBot.dispatch")(function* (
  bot: Bot,
  packet: string,
  attachments: ReadonlyArray<ChatAttachment>,
  freshContext: boolean,
) {
  const runtime = yield* BotRuntime;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const commandId = CommandId.make(newId("fork-bot"));
  const messageId = MessageId.make(NodeCrypto.randomUUID());
  const modelSelection = bot.modelSelection;
  if (bot.workThreadId !== null && bot.workProjectId !== null) {
    yield* alignWorkThreadMode(bot).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("A bot could not set its work thread's mode.", { cause }),
      ),
    );
    const sent = yield* threads.sendToThread({
      projectId: ProjectId.make(bot.workProjectId),
      commandId,
      threadId: ThreadId.make(bot.workThreadId),
      messageId,
      text: packet,
      attachments,
      modelSelection,
      mode: "queue",
      ...(freshContext ? { freshContext: true } : {}),
      createdBy: "system",
      creationSource: "server",
    });
    return { threadId: bot.workThreadId, runId: sent.run.id };
  }
  const { projectId } = yield* (yield* ManagedProjectFolders).ensureScratchProject;
  const threadId = ThreadId.make(bot.workThreadId ?? commandId);
  const runtimeMode = yield* runtimeModeFor(modelSelection, bot.settings.runtimeMode);
  runtime.workThreads.set(threadId, bot.id);
  const launched = yield* ThreadMessageIntake.launchThread({
    commandId,
    threadId,
    projectId,
    title: workThreadTitle(bot.name),
    modelSelection,
    runtimeMode,
    interactionMode: "default",
    workspaceStrategy: {
      type: "existing_worktree",
      worktreePath: runtime.files.workspacePath(runtime.botsDir, bot.id),
    },
    initialMessage: { messageId, text: packet, attachments },
    createdBy: "system",
    creationSource: "server",
  }).pipe(
    Effect.onError(() =>
      Effect.sync(() => {
        runtime.workThreads.delete(threadId);
      }),
    ),
  );
  const run = launched.projection.runs.find((candidate) => candidate.userMessageId === messageId);
  if (run === undefined) {
    runtime.workThreads.delete(threadId);
    return yield* new BotRejection({
      code: "work_thread_no_run",
      message: "The work thread started no run.",
    });
  }
  yield* (yield* runtime.store).setWorkThread(bot.id, launched.threadId, projectId);
  return { threadId: launched.threadId, runId: run.id };
});

const workThreadTitle = (name: string) => `${name} (bot)`;

const sameModel = (left: ModelSelection, right: ModelSelection) =>
  JSON.stringify(left) === JSON.stringify(right);

export const toolCommand = (runtime: BotRuntime["Service"], botId: string) =>
  `${shellQuote(runtime.cliPath)} --bot ${shellQuote(botId)}`;

/** Whether the work thread's provider session is full enough that it should start over. */
const workThreadFull = Effect.fn("ForkBot.workThreadFull")(function* (bot: Bot) {
  if (bot.workThreadId === null || bot.workProjectId === null) return false;
  const records = yield* (yield* ThreadManagement.ThreadManagementService)
    .getProjectThreadRecords(
      { projectId: ProjectId.make(bot.workProjectId), threadId: ThreadId.make(bot.workThreadId) },
      ["providerTurns"],
    )
    .pipe(Effect.orElseSucceed(() => null));
  const fill = records === null ? null : contextFill(records);
  return fill !== null && fill.used / fill.max >= FRESH_AT;
});

const healWorkThreadGroup = Effect.fn("ForkBot.healWorkThreadGroup")(function* (
  threadId: ThreadId,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shell = yield* threads.getThreadShell(threadId);
  if (shell?.group == null) return;
  yield* threads.dispatch({
    type: "thread.group.set",
    commandId: CommandId.make(newId("fork-bot")),
    threadId,
    group: null,
    expectedGroup: shell.group,
  });
});

/** Starts a turn when the user wrote or something that wakes the bot is queued, unless one runs. */
const wake = Effect.fn("ForkBot.wake")(function* (botId: string) {
  const runtime = yield* BotRuntime;
  yield* runtime.turnLock.withPermit(
    Effect.gen(function* () {
      const store = yield* runtime.store;
      const bot = yield* store.getBot(botId);
      if (bot === null) return null;
      if (bot.workThreadId !== null) {
        yield* healWorkThreadGroup(ThreadId.make(bot.workThreadId)).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not clear a bot work thread group.", { cause }),
          ),
        );
      }
      if (bot.paused || (yield* store.getTurn(botId)) !== null) return null;
      const waiting = yield* store.waitingMessages(botId);
      const queued = yield* store.queued(botId);
      const wakingEvents = queued.filter((event) => event.wakes);
      if (waiting.length === 0 && wakingEvents.length === 0) return null;
      const pureRoutineWake =
        waiting.length === 0 && wakingEvents.every((event) => event.routineMessageId !== null);
      let eligibleEvents = queued;
      if (pureRoutineWake) {
        const wakingRoutineMessageIds = new Set(
          wakingEvents.map((event) => event.routineMessageId),
        );
        const wakingRoutineIds = new Set(wakingEvents.map((event) => event.routineId));
        eligibleEvents = queued.filter(
          (event) =>
            (event.routineMessageId !== null &&
              wakingRoutineMessageIds.has(event.routineMessageId)) ||
            event.passiveRoutineId === null ||
            (event.passiveRoutineId !== undefined && wakingRoutineIds.has(event.passiveRoutineId)),
        );
      }
      const prioritizedEvents = wakingEvents.slice(0, EVENT_LIMIT);
      const turnEvents =
        eligibleEvents.length <= EVENT_LIMIT
          ? eligibleEvents
          : [
              ...prioritizedEvents,
              ...eligibleEvents
                .filter((event) => !event.wakes)
                .slice(0, EVENT_LIMIT - prioritizedEvents.length),
            ].sort((left, right) => left.id - right.id);
      const now = yield* DateTime.nowInCurrentZone.pipe(DateTime.withCurrentZoneLocal);
      const today = localDay(now);
      const firstTurnToday = bot.lastTurnDay !== today;
      const turnsToday = firstTurnToday ? 0 : bot.turnsToday;
      if (turnsToday >= bot.settings.turnsPerDay) {
        return (yield* store.noteBudgetSpent(botId, today))
          ? `${bot.name} used its ${bot.settings.turnsPerDay} turns for today. What happens meanwhile waits for tomorrow, or raise its budget.`
          : null;
      }
      yield* runtime.ensureCli;
      yield* runtime.files.writeToken(runtime.botsDir, botId);
      yield* runtime.files.ensureWorkspace(runtime.botsDir, botId);
      const answered = (yield* store.recentConversation(
        botId,
        RECENT_CHAT_LIMIT + waiting.length,
      )).filter((message) => !waiting.some((candidate) => candidate.id === message.id));
      // A new day starts a fresh provider session; the full packet carries all a turn needs. So
      // does a move to another provider, rather than handing it this session's transcript.
      // And so does a session near compaction, which would summarize the instructions away.
      const seenModel = yield* store.seenModel(botId);
      const freshContext =
        (firstTurnToday && bot.lastTurnDay !== null) ||
        (bot.workThreadId !== null &&
          seenModel !== null &&
          seenModel.instanceId !== bot.modelSelection.instanceId) ||
        (yield* workThreadFull(bot));
      const seen =
        freshContext || bot.workProjectId === null
          ? null
          : yield* store.seenPacket(botId, bot.modelSelection);
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const memoryPath = runtime.files.memory.memoryPath(runtime.botsDir, botId);
      const packet = buildPacket(
        {
          name: bot.name,
          instructions: yield* runtime.files.readInstructions(runtime.botsDir, botId),
          tool: toolCommand(runtime, botId),
          workspace: yield* readWorkspace(botId, false),
          memoryPath,
          memoryIndex: (yield* runtime.files.memory.readFile(memoryPath, BOT_MEMORY_INDEX)) ?? "",
          skillsPath: runtime.files.ownSkillsPath(runtime.botsDir, botId),
          sharedSkillsPath: runtime.files.sharedSkillsPath(runtime.botsDir),
          skills: yield* runtime.files.listSkills(runtime.botsDir, botId),
          questions: yield* store.openQuestions(botId),
          recentChat: answered,
          newMessages: waiting,
          attachmentsDir,
          events: turnEvents.map((event) => event.text),
          now: DateTime.toDateUtc(now),
          firstTurnToday: !pureRoutineWake && bot.staleNoticedDay !== today,
          connectors: yield* briefFor(bot),
          threadModel: modelFlags(yield* threadModelFor(bot)),
        },
        seen,
      );
      const started = yield* Effect.result(
        dispatch(bot, packet.text, packet.attachments, freshContext).pipe(
          Effect.catchTags({ BotStoreError: Effect.die }),
        ),
      );
      if (Result.isFailure(started)) {
        yield* Effect.logWarning("A bot could not start its turn.", {
          botId,
          cause: started.failure,
        });
        return `Could not start a turn: ${started.failure.message}`;
      }
      yield* store.startTurn(
        {
          botId,
          runId: started.success.runId,
          threadId: started.success.threadId,
          startedAt: yield* nowIso,
        },
        waiting.map((message) => message.id),
        turnEvents.map((event) => event.id),
      );
      yield* store.setSeenPacket(botId, { model: bot.modelSelection, sections: packet.sections });
      yield* store.countTurn(botId, today, !pureRoutineWake);
      runtime.publish(botId);
      return null;
    }).pipe(Effect.tap((failure) => (failure === null ? Effect.void : postError(botId, failure)))),
  );
});

/** The text a run ended with: its last assistant message that has any. */
const replyOf = Effect.fn("ForkBot.replyOf")(function* (
  projectId: string,
  threadId: string,
  runId?: string,
  preserveWhitespace = false,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const records = yield* threads.getProjectThreadRecords(
    { projectId: ProjectId.make(projectId), threadId: ThreadId.make(threadId) },
    ["messages"],
    {
      messageRoles: ["assistant"],
      ...(runId === undefined ? {} : { messageRunIds: [RunId.make(runId)] }),
    },
  );
  const last = records.messages
    .filter((message) => message.text.trim() !== "")
    .toSorted(
      (left, right) =>
        DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt),
    )
    .at(-1);
  return (preserveWhitespace ? last?.text : last?.text.trim()) ?? null;
});

type ChatPost = NewChatMessage;

/**
 * What the agent showed the user in the work thread (`html_render` pages, `send_to_user` text)
 * that the chat does not have yet, posted in order before `last`. The chat is where the user
 * reads a bot, so what the thread shows must reach it too. A page goes with the next message.
 */
const withShown = Effect.fn("ForkBot.withShown")(function* (
  bot: Bot,
  turn: Turn,
  last: ChatPost | null,
  options: { readonly includeCli?: boolean; readonly includeThread?: boolean } = {},
) {
  const store = yield* (yield* BotRuntime).store;
  const items: OrchestrationV2TurnItem[] = [];
  if (bot.workProjectId !== null && options.includeThread !== false) {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const input = {
      projectId: ProjectId.make(bot.workProjectId),
      threadId: ThreadId.make(turn.threadId),
    };
    const runId = RunId.make(turn.runId);
    const encountered = new Set<RunId>();
    const groups: ReadonlyArray<OrchestrationV2TurnItem>[] = [];
    let id: RunId | undefined = runId;
    while (id !== undefined && !encountered.has(id)) {
      const currentId: RunId = id;
      encountered.add(currentId);
      const records = yield* threads
        .getProjectThreadRecords(input, ["runs", "turnItems"], {
          runIds: [currentId],
          turnItemRunId: currentId,
          turnItemTypes: ["dynamic_tool"],
          turnItemStatuses: ["completed"],
        })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not read bot work thread display items", {
              botId: bot.id,
              threadId: turn.threadId,
              runId: currentId,
              cause,
            }).pipe(Effect.as(null)),
          ),
        );
      if (records !== null) {
        groups.push(records.turnItems.toSorted((left, right) => left.ordinal - right.ordinal));
      }
      const runs =
        records?.runs ??
        (yield* threads
          .getProjectThreadRecords(input, ["runs"], {
            runIds: [currentId],
          })
          .pipe(
            Effect.map((fallback) => fallback.runs),
            Effect.catch((cause) =>
              Effect.logWarning("Could not read the preceding bot run for display items", {
                botId: bot.id,
                threadId: turn.threadId,
                runId: currentId,
                cause,
              }).pipe(Effect.as([])),
            ),
          ));
      id = runs.find((run) => run.id === currentId)?.restartContinuationOfRunId;
    }
    for (const group of groups.reverse()) items.push(...group);
  }
  const skipDisplayRead =
    <A>(fallback: A) =>
    (cause: BotStoreError) =>
      Effect.logWarning("Could not read bot display state", {
        botId: bot.id,
        runId: turn.runId,
        operation: cause.operation,
        cause,
      }).pipe(Effect.as(fallback));
  const includeCli = options.includeCli !== false;
  const renderedIds =
    items.length > 0 || includeCli
      ? yield* store
          .postedRenderIds(bot.id, turn.startedAt)
          .pipe(Effect.catch(skipDisplayRead(null)))
      : null;
  const postedPages = renderedIds === null ? null : new Set(renderedIds);
  const posts: ChatPost[] = [];
  let pages: Array<HtmlRenderReference> = [];
  const post = (message: ChatPost) => {
    posts.push(pages.length === 0 ? message : { ...message, renders: pages });
    pages = [];
  };
  for (const item of items) {
    if (item.type !== "dynamic_tool") continue;
    const page = htmlRenderFromToolItem(item);
    if (page !== undefined && postedPages !== null && !postedPages.has(page.attachmentId)) {
      postedPages.add(page.attachmentId);
      pages.push(page);
    }
    const sent = sentMessageFromToolItem(item)?.trim();
    // Its id comes from the tool call, so a later look at the same run finds it posted.
    const id = `msg_shown_${item.id}`;
    if (
      sent &&
      (yield* store.hasChat(id).pipe(
        Effect.map((posted) => !posted),
        Effect.catch(skipDisplayRead(false)),
      ))
    ) {
      post({ id, botId: bot.id, role: "bot", text: sent, createdAt: yield* nowIso });
    }
  }
  if (includeCli && postedPages !== null) {
    const pending = yield* store
      .pendingRenders(bot.id, turn.runId)
      .pipe(Effect.catch(skipDisplayRead([])));
    for (const page of pending) {
      if (postedPages.has(page.attachmentId)) continue;
      postedPages.add(page.attachmentId);
      pages.push(page);
    }
  }
  if (pages.length > 0 && last?.role !== "bot") {
    post({ id: newId("msg"), botId: bot.id, role: "bot", text: "", createdAt: yield* nowIso });
  }
  if (last !== null) post(last);
  return posts;
});

/** What a turn ends with when it has nothing worth telling the user. */
export const NO_REPLY = "NO_REPLY";

/**
 * The reply to post: models sometimes add a last line that starts with NO_REPLY to a real
 * reply. That line is for the service, never for the user; null when nothing is left.
 */
export function replyText(reply: string | null): string | null {
  if (reply === null) return null;
  const lines = reply.trimEnd().split("\n");
  while (lines.length > 0 && lines.at(-1)!.trim().startsWith(NO_REPLY)) lines.pop();
  const text = lines.join("\n").trim();
  return text === "" ? null : text;
}

/**
 * Ends the bot's turn when its run ends. Its last message is its reply, unless it already posted
 * with `say` or ended with NO_REPLY. Then the next turn may start.
 */
const finishRunLocked = Effect.fn("ForkBot.finishRunLocked")(function* (
  bot: Bot,
  turn: Turn,
  status: OrchestrationV2RunStatus,
  endingPost?: Pick<ChatPost, "role" | "text" | "event">,
  includeThread = true,
) {
  const runtime = yield* BotRuntime;
  const store = yield* runtime.store;
  const botId = bot.id;
  const runId = turn.runId;
  const reply =
    status === "completed" && bot.workProjectId !== null
      ? yield* replyOf(bot.workProjectId, turn.threadId, runId).pipe(
          Effect.orElseSucceed(() => null),
        )
      : null;
  const ending = replyText(reply);
  const silent = reply !== null && ending === null;
  // A `say` mid-turn does not swallow the reply; only one it already said word for word.
  const text =
    ending !== null && turn.said && (yield* store.turnPosted(botId, runId, ending)) ? null : ending;
  const post =
    status !== "completed"
      ? (endingPost ?? turnEndedPost(status, turn.said))
      : text !== null
        ? { role: "bot" as const, text }
        : null;
  const routineMessageId =
    status === "completed" && !turn.answersUser
      ? yield* store.turnReplyRoutineMessageId(botId, runId)
      : undefined;
  const posts = (yield* withShown(
    bot,
    turn,
    post === null ? null : { id: newId("msg"), botId, createdAt: yield* nowIso, ...post },
    { includeCli: status === "completed", includeThread },
  )).map((message) =>
    routineMessageId !== undefined && message.role === "bot"
      ? { ...message, routineMessageId }
      : message,
  );
  const owed = turn.answersUser && !turn.said && !silent && status === "completed";
  const quietRoutineIds =
    status === "completed" && posts.length === 0 && !turn.answersUser && !turn.said
      ? yield* store.quietRoutineMessageIds(botId, runId)
      : [];
  const closing = (post: Pick<ChatPost, "role" | "text" | "event" | "routineMessageId">) =>
    Effect.map(nowIso, (createdAt) => [{ id: newId("msg"), botId, createdAt, ...post }]);
  const quietPosts =
    quietRoutineIds.length === 0
      ? []
      : yield* Effect.forEach(quietRoutineIds, (routineId) =>
          Effect.map(nowIso, (createdAt) => ({
            id: newId("msg"),
            botId,
            createdAt,
            role: "event" as const,
            text: "Nothing new to report",
            event: { kind: "routine-quiet" as const },
            routineMessageId: routineId,
          })),
        );
  // A turn that did not complete may have lost what it was sent; the next one resends it all.
  if (status !== "completed") yield* store.setSeenPacket(botId, null);
  const dropped = yield* Effect.uninterruptible(
    store
      .endTurn(
        botId,
        runId,
        posts.length > 0
          ? posts
          : owed
            ? yield* closing(turnEndedPost("failed", turn.said, "no-reply"))
            : quietPosts,
        yield* nowIso,
        status !== "completed",
      )
      .pipe(
        Effect.tap(({ renders }) => removeBotRenders(renders)),
        Effect.map(({ dropped }) => dropped),
      ),
  );
  if (dropped.length > 0) {
    yield* store.addChat({
      id: newId("msg"),
      botId,
      role: "error",
      text: `Dropped ${dropped.length} event${dropped.length === 1 ? "" : "s"} after ${EVENT_ATTEMPTS} failed turns: ${dropped.map((event) => clipEvent(event)).join("; ")}`,
      createdAt: yield* nowIso,
    });
  }
});

const turnEndedPost = (
  status: OrchestrationV2RunStatus,
  replied: boolean,
  reason?: "server-restart" | "server-shutdown" | "no-reply",
  detail?: string,
): Pick<ChatPost, "role" | "text" | "event"> => {
  const ending =
    status === "cancelled" || status === "interrupted" || status === "rolled_back"
      ? status
      : "failed";
  const text =
    reason === "server-restart"
      ? "Interrupted by server restart"
      : reason === "server-shutdown"
        ? "Interrupted by server shutdown"
        : reason === "no-reply"
          ? "The turn ended without a reply."
          : ending === "cancelled"
            ? "Turn cancelled"
            : ending === "interrupted"
              ? "Turn interrupted"
              : ending === "rolled_back"
                ? "Turn rolled back"
                : "Turn failed";
  return {
    role:
      (ending === "failed" && reason === undefined) || reason === "no-reply" ? "error" : "event",
    text,
    event: {
      kind: "turn-ended",
      status: ending,
      replied,
      ...(reason === undefined ? {} : { reason }),
      ...(detail ? { detail } : {}),
    },
  };
};

const finishRun = Effect.fn("ForkBot.finishRun")(function* (
  botId: string,
  runId: string,
  status: OrchestrationV2RunStatus,
) {
  const runtime = yield* BotRuntime;
  const ended = yield* runtime.turnLock.withPermit(
    Effect.gen(function* () {
      const store = yield* runtime.store;
      const bot = yield* store.getBot(botId);
      const turn = yield* store.getTurn(botId);
      if (bot === null || turn?.runId !== runId) return false;
      yield* finishRunLocked(bot, turn, status);
      return true;
    }),
  );
  if (ended) {
    runtime.publish(botId, "chat");
    yield* wake(botId);
  }
});

/** Queues an event for the bot and wakes it if the event should. */
const notify = Effect.fn("ForkBot.notify")(function* (
  botId: string,
  text: string,
  wakes: boolean,
  scope?: BotScope,
  routine?: { readonly messageId: string; readonly routineId: number },
  passiveRoutineId?: number | null,
) {
  const runtime = yield* BotRuntime;
  yield* (yield* runtime.store).enqueue(
    botId,
    text,
    wakes,
    yield* nowIso,
    routine,
    passiveRoutineId,
  );
  runtime.publish(botId, scope);
  if (wakes) yield* wake(botId);
});

/** Fires every routine due by `now` once, however many times it was due, and sets the next. */
const fireDueRoutines = Effect.fn("ForkBot.fireDueRoutines")(function* (at?: DateTime.Zoned) {
  const now = at ?? (yield* DateTime.nowInCurrentZone.pipe(DateTime.withCurrentZoneLocal));
  const runtime = yield* BotRuntime;
  const store = runtime.existingStore();
  if (store === null) return;
  yield* requestMemory();
  for (const botId of yield* store.setAsideStale(
    DateTime.formatIso(DateTime.subtractDuration(now, SET_ASIDE_AFTER_DAYS * 86_400_000)),
  )) {
    runtime.publish(botId, "profile");
  }
  for (const question of yield* store.expireQuestions(DateTime.formatIso(now))) {
    yield* notify(
      question.botId,
      `Your question ${question.id} lapsed unanswered after 24 hours; it did not run. Ask again only if it still holds.`,
      false,
      "chat",
    );
  }
  for (const routine of yield* store.listRoutines()) {
    if (routine.nextDueAt === null || Date.parse(routine.nextDueAt) > DateTime.toEpochMillis(now))
      continue;
    yield* fireRoutine(
      routine,
      DateTime.makeZonedUnsafe(routine.nextDueAt, { timeZone: now.zone }),
      now,
      {
        expected: routine.nextDueAt,
        next: nextDueAt(routine.schedule, now)?.pipe(DateTime.formatIso) ?? null,
      },
    );
  }
});

/** The id prefix of the chat line a routine firing writes; the turn that runs it closes it. */
const ROUTINE_EVENT_ID = "msg_routine";

const fireRoutine = Effect.fn("ForkBot.fireRoutine")(function* (
  routine: Routine,
  dueAt: DateTime.Zoned,
  now: DateTime.Zoned,
  cursor?: { readonly expected: string; readonly next: string | null },
) {
  const { botId } = routine;
  const manual = cursor === undefined;
  const late =
    DateTime.toEpochMillis(now) - DateTime.toEpochMillis(dueAt) > LATE_MS
      ? ` It was due at ${localTime(dueAt)} and starts late, at ${localTime(now)}.`
      : "";
  const runtime = yield* BotRuntime;
  const store = yield* runtime.store;
  const at = yield* nowIso;
  // Without this a bot that already ran the routine today reads a manual run as a duplicate.
  const why = manual
    ? `The user ran routine ${routine.id} "${routine.title}" by hand: run it now, even if it already ran today.`
    : `Routine ${routine.id} "${routine.title}" is due.${late}`;
  const text = `${why} ${routine.prompt}`;
  const firing = {
    routineId: routine.id,
    chat: {
      id: newId(ROUTINE_EVENT_ID),
      botId,
      role: "event",
      text: `Routine "${routine.title}" ${manual ? "run by hand" : "triggered"}`,
      createdAt: at,
      event: { kind: "routine", routineId: routine.id },
    },
  } satisfies { readonly routineId: number; readonly chat: NewChatMessage };
  if (cursor === undefined) {
    yield* store.enqueue(botId, text, true, at, firing);
  } else if (
    !(yield* store.enqueueDueRoutine(botId, text, at, firing, cursor.expected, cursor.next))
  ) {
    return;
  }
  runtime.publish(botId, manual ? "chat" : undefined);
  yield* wake(botId);
});

const RunRoutineInput = Schema.Struct({ botId: Schema.String, routineId: Schema.Number });

const runRoutineNow = Effect.fn("ForkBot.runRoutineNow")(function* (input: unknown) {
  const decoded = yield* decode(RunRoutineInput, input);
  yield* requireBot(decoded.botId);
  const now = yield* DateTime.nowInCurrentZone.pipe(DateTime.withCurrentZoneLocal);
  const store = yield* (yield* BotRuntime).store;
  const routine = (yield* store.listRoutines(decoded.botId)).find(
    ({ id }) => id === decoded.routineId,
  );
  if (routine === undefined) {
    return yield* new BotRejection({
      code: "not_found",
      message: "That routine does not exist.",
    });
  }
  yield* fireRoutine(routine, now, now);
  return {};
});

/** The user removes a routine; it stops firing and leaves the profile. */
const removeRoutine = Effect.fn("ForkBot.removeRoutine")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const decoded = yield* decode(RunRoutineInput, input);
  const bot = yield* requireBot(decoded.botId);
  if (!(yield* (yield* runtime.store).removeRoutine(bot.id, decoded.routineId))) {
    return yield* new BotRejection({
      code: "not_found",
      message: "That routine does not exist.",
    });
  }
  runtime.publish(bot.id, "profile");
  return {};
});

const ItemInput = Schema.Struct({ botId: Schema.String, itemId: Schema.Number });

/** Brings a set-aside item back to the bot's open list. */
const reopenItem = Effect.fn("ForkBot.reopenItem")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const decoded = yield* decode(ItemInput, input);
  const bot = yield* requireBot(decoded.botId);
  const store = yield* runtime.store;
  const item = (yield* store.listItems(bot.id)).find(
    (candidate) => candidate.id === decoded.itemId,
  );
  if (item?.followUp && item.status === "done") {
    return yield* new BotRejection({
      code: "bad_request",
      message: "A settled follow-up cannot be reopened.",
    });
  }
  const patch = item?.status === "done" ? { status: "open" as const } : {};
  if (!item || !(yield* store.updateItem(bot.id, item.id, patch, yield* nowIso))) {
    return yield* new BotRejection({
      code: "not_found",
      message: "That item does not exist.",
    });
  }
  runtime.publish(bot.id, "profile");
  return {};
});

/** Marks an active or waiting item done and settles any linked inbox follow-up. */
const settleItem = Effect.fn("ForkBot.settleItem")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const decoded = yield* decode(ItemInput, input);
  const bot = yield* requireBot(decoded.botId);
  const store = yield* runtime.store;
  const at = yield* nowIso;
  const item = (yield* store.listItems(bot.id)).find(
    (candidate) => candidate.id === decoded.itemId,
  );
  if (!item || !(yield* store.updateItem(bot.id, item.id, { status: "done" }, at))) {
    return yield* new BotRejection({
      code: "not_found",
      message: "That item does not exist.",
    });
  }
  const inbox = yield* Effect.serviceOption(InboxRuntime);
  if (item.followUp && Option.isSome(inbox)) {
    const itemIsCurrent = store
      .listFollowUps(item.followUp.channelId)
      .pipe(
        Effect.map((followUps) =>
          followUps.some((entry) => entry.item.id === item.id && entry.item.status === "done"),
        ),
      );
    yield* settleFromDelegate(item.followUp, { botId: bot.id, itemIsCurrent }, at).pipe(
      Effect.provideService(InboxRuntime, inbox.value),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not settle inbox follow-up from bot item settle.", {
          botId: bot.id,
          itemId: item.id,
          cause,
        }),
      ),
    );
  } else {
    yield* requestMemory();
  }
  runtime.publish(bot.id, "profile");
  return {};
});

const ThreadActionInput = Schema.Struct({ botId: Schema.String, threadId: Schema.String });

/** Settles an owned worker thread from the Workspace panel. */
const settleThread = Effect.fn("ForkBot.settleThread")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const decoded = yield* decode(ThreadActionInput, input);
  const bot = yield* requireBot(decoded.botId);
  const store = yield* runtime.store;
  const registered = yield* store.getThread(decoded.threadId);
  if (registered?.botId !== bot.id) {
    return yield* new BotRejection({
      code: "not_found",
      message: "That thread does not belong to this bot.",
    });
  }
  const id = ThreadId.make(decoded.threadId);
  const shell = yield* threads.getThreadShell(id).pipe(Effect.orElseSucceed(() => null));
  if (shell === null || shell.deletedAt != null) {
    return yield* new BotRejection({ code: "not_found", message: "That thread does not exist." });
  }
  if (shell.archivedAt == null && !isBotThreadSettled(shell)) {
    yield* threads
      .closeThread({
        action: "settle",
        threadId: id,
        commandId: CommandId.make(newId("fork-bot")),
        byOwnAgent: false,
      })
      .pipe(
        Effect.mapError((cause) => new BotOperationError({ stage: "settle-owned-thread", cause })),
      );
  }
  runtime.publish(bot.id, "profile");
  return {};
});

const StopInput = Schema.Struct({ botId: Schema.String });

/** Interrupts the bot's currently running turn on its work thread. */
const stopTurn = Effect.fn("ForkBot.stopTurn")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const decoded = yield* decode(StopInput, input);
  const result = yield* runtime.turnLock.withPermit(
    Effect.gen(function* () {
      const bot = yield* requireBot(decoded.botId);
      const store = yield* runtime.store;
      const turn = yield* store.getTurn(bot.id);
      const threadId = turn?.threadId ?? bot.workThreadId;
      if (threadId === null || bot.workProjectId === null) return null;
      const outcome = yield* threads
        .interruptThread({
          projectId: ProjectId.make(bot.workProjectId),
          commandId: CommandId.make(newId("fork-bot")),
          threadId: ThreadId.make(threadId),
          followRestart: true,
          ...(turn ? { runId: RunId.make(turn.runId) } : {}),
        })
        .pipe(
          Effect.mapError((cause) => new BotOperationError({ stage: "interrupt-turn", cause })),
        );
      yield* cancelContinuationWait(runtime, bot.id);
      const ended =
        turn === null
          ? false
          : yield* reconcileTurnLocked(
              bot.id,
              threadId,
              turn.runId,
              outcome.type === "no_active_run" ? undefined : outcome.run,
            );
      return { botId: bot.id, ended, stopped: outcome.type !== "no_active_run" };
    }),
  );
  if (result === null) return { stopped: false };
  runtime.publish(result.botId, "chat");
  if (result.ended) yield* wake(result.botId);
  return { stopped: result.stopped };
});

const CancelMessageInput = Schema.Struct({ botId: Schema.String, messageId: Schema.String });

/** Cancels a queued user message that no bot turn has taken yet. */
const cancelWaitingMessage = Effect.fn("ForkBot.cancelWaitingMessage")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const decoded = yield* decode(CancelMessageInput, input);
  const bot = yield* requireBot(decoded.botId);
  const cancelled = yield* runtime.turnLock.withPermit(
    Effect.gen(function* () {
      return yield* (yield* runtime.store).cancelWaitingMessage(bot.id, decoded.messageId);
    }),
  );
  if (cancelled) runtime.publish(bot.id, "chat");
  return { cancelled };
});

const cancelContinuationWait = Effect.fn("ForkBot.cancelContinuationWait")(function* (
  runtime: BotRuntime["Service"],
  botId: string,
) {
  const wait = runtime.continuationWaits.get(botId);
  if (wait === undefined) return;
  runtime.continuationWaits.delete(botId);
  yield* Fiber.interrupt(wait.fiber);
});

const reconcileTurnLocked = Effect.fn("ForkBot.reconcileTurnLocked")(function* (
  botId: string,
  threadId: string,
  expectedRunId?: string,
  stoppedRun?: OrchestrationV2Run,
  retryDelay?: number,
): Effect.fn.Return<
  boolean,
  Effect.Error<ReturnType<typeof finishRunLocked> | ReturnType<typeof wake>>,
  Effect.Services<ReturnType<typeof finishRunLocked> | ReturnType<typeof wake>>
> {
  const runtime = yield* BotRuntime;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const schedule = Effect.fnUntraced(function* (runId: string, run?: OrchestrationV2Run) {
    const kind = run === undefined ? "backoff" : "continuation";
    const previous = runtime.continuationWaits.get(botId);
    if (previous?.runId === runId && (kind === "continuation" || previous.kind === "backoff"))
      return;
    yield* cancelContinuationWait(runtime, botId);
    let entry: ReturnType<typeof runtime.continuationWaits.get>;
    let ownsWait = false;
    const delay = retryDelay ?? CONTINUATION_RECHECK_MS;
    const backedOff = Effect.sleep(delay).pipe(
      Effect.as(Math.min(delay * 2, CONTINUATION_MAX_BACKOFF_MS)),
    );
    const waiting = Effect.gen(function* () {
      if (run === undefined) return yield* backedOff;
      if (yield* threads.restartContinuationPending(run)) {
        yield* threads.awaitRestartContinuation(run);
        if (yield* threads.restartContinuationPending(run)) {
          // The outbox wait can return early when its read fails.
          yield* Effect.logWarning("Bot restart continuation is still pending after its wait", {
            botId,
            threadId,
            runId,
          });
          return yield* backedOff;
        }
      } else if (yield* threads.restartContinuationBlocksSettlement(run)) {
        // No outbox signal exists until the failure reactor queues the retry.
        yield* Effect.sleep(CONTINUATION_RECHECK_MS);
      }
      return CONTINUATION_RECHECK_MS;
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("Could not check a waiting bot restart continuation", {
              botId,
              threadId,
              runId,
              cause,
            }).pipe(Effect.andThen(backedOff)),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (entry !== undefined && runtime.continuationWaits.get(botId) === entry) {
            ownsWait = true;
            runtime.continuationWaits.delete(botId);
          }
        }),
      ),
      Effect.flatMap((delay) =>
        ownsWait ? reconcileActiveTurn(botId, threadId, runId, delay) : Effect.void,
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("Could not reconcile a bot after waiting for restart continuation", {
              botId,
              threadId,
              runId,
              cause,
            }),
      ),
    );
    yield* Effect.gen(function* () {
      const fiber = yield* waiting.pipe(
        Effect.forkIn(runtime.continuationScope, {
          startImmediately: false,
          uninterruptible: false,
        }),
      );
      entry = { runId, kind, fiber };
      runtime.continuationWaits.set(botId, entry);
    }).pipe(Effect.uninterruptible);
  });
  let retryRunId = expectedRunId ?? runtime.continuationWaits.get(botId)?.runId;
  return yield* Effect.gen(function* () {
    const store = runtime.existingStore();
    if (store === null) return false;
    const bot = yield* store.getBot(botId);
    const turn = yield* store.getTurn(botId);
    if (
      bot?.workProjectId == null ||
      bot.workThreadId !== threadId ||
      turn?.threadId !== threadId ||
      (expectedRunId !== undefined && turn.runId !== expectedRunId)
    )
      return false;

    const input = {
      projectId: ProjectId.make(bot.workProjectId),
      threadId: ThreadId.make(threadId),
    };
    const read = (runId: string) =>
      threads
        .getProjectThreadRecords(input, ["runs"], {
          runIds: [RunId.make(runId)],
          includeRestartContinuations: true,
        })
        .pipe(
          Effect.catchTags({
            ThreadManagementThreadNotFoundError: () => Effect.succeed({ runs: [] }),
          }),
          Effect.catch((cause) =>
            isOrchestratorProjectionError(cause.cause) &&
            isProjectionThreadNotFound(cause.cause.cause)
              ? Effect.succeed({ runs: [] })
              : Effect.logWarning("Could not read the bot work turn", {
                  botId,
                  threadId,
                  runId,
                  cause,
                }).pipe(Effect.as(null)),
          ),
        );
    const resolve = (runs: ReadonlyArray<OrchestrationV2Run>, runId: string) => {
      const source = runs.find((run) => run.id === runId);
      return source && latestRestartContinuation(runs, source);
    };
    const readEnding = (runId: RunId) =>
      threads
        .getProjectThreadRecords(input, ["turnItems"], {
          turnItemRunId: runId,
          turnItemTypes: ["error", "system_notice", "run_interrupt_request"],
        })
        .pipe(
          Effect.map((records) => records.turnItems),
          Effect.catch((cause) =>
            Effect.logWarning("Could not read the bot work turn ending", {
              botId,
              threadId,
              runId,
              cause,
            }).pipe(Effect.as(null)),
          ),
        );
    const wasInterrupted = (items: ReadonlyArray<OrchestrationV2TurnItem>) =>
      items.some((item) => item.type === "run_interrupt_request" && item.status === "completed");
    let activeRunId = turn.runId;
    retryRunId = activeRunId;
    for (;;) {
      const records = stoppedRun === undefined ? yield* read(activeRunId) : { runs: [] };
      if (records === null) {
        yield* schedule(activeRunId);
        return false;
      }
      const run = stoppedRun ?? resolve(records.runs, activeRunId);
      if (run !== undefined && activeRunId !== run.id) {
        if (!(yield* store.rebindTurnRun(botId, activeRunId, run.id))) return false;
        activeRunId = run.id;
        retryRunId = activeRunId;
        yield* cancelContinuationWait(runtime, botId);
        runtime.publish(botId, "chat");
      }
      if (run !== undefined && !isTerminalRunStatus(run.status)) return false;
      const status = run?.status ?? "failed";
      let items = run === undefined || stoppedRun !== undefined ? [] : yield* readEnding(run.id);
      if (items === null) {
        yield* schedule(activeRunId);
        return false;
      }
      if (run !== undefined && stoppedRun === undefined && !wasInterrupted(items)) {
        const blocked = yield* threads.restartContinuationBlocksSettlement(run).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not check the bot restart continuation", {
              botId,
              threadId,
              cause,
            }).pipe(Effect.as(null)),
          ),
        );
        if (blocked === null || blocked) {
          yield* schedule(activeRunId, blocked ? run : undefined);
          return false;
        }
        // The successor can commit just before the outbox settles.
        const verified = yield* read(run.id);
        if (verified === null) {
          yield* schedule(activeRunId);
          return false;
        }
        if (resolve(verified.runs, run.id)?.id !== run.id) continue;
        yield* cancelContinuationWait(runtime, botId);
        // Stop may have cleared the retry window after the first read of the ending.
        items = yield* readEnding(run.id);
        if (items === null) {
          yield* schedule(activeRunId);
          return false;
        }
      } else {
        yield* cancelContinuationWait(runtime, botId);
      }
      const interrupted = stoppedRun !== undefined || wasInterrupted(items);
      const recovery =
        run === undefined
          ? undefined
          : items.find(
              (item) =>
                item.id ===
                  derive.runSignalTurnItem({ runId: run.id, signal: "server-recovery" }) &&
                item.type === "system_notice",
            );
      const reason =
        recovery?.title === "Server restarted"
          ? "server-restart"
          : recovery?.title === "Server shut down"
            ? "server-shutdown"
            : undefined;
      const failure =
        status === "failed" && !interrupted ? latestRootProviderFailure(run ?? null, items) : null;
      const detail =
        failure === null
          ? undefined
          : makeProviderFailure({
              message: failure.message
                .split(/\r?\n\s+at\s/u)[0]
                ?.replace(/\s+/gu, " ")
                .trim(),
            }).message.slice(0, 300);
      const endStatus = interrupted ? "interrupted" : status;
      yield* finishRunLocked(
        bot,
        { ...turn, runId: activeRunId },
        endStatus,
        turnEndedPost(endStatus, turn.said, interrupted ? undefined : reason, detail),
        run !== undefined,
      );
      return true;
    }
  }).pipe(
    Effect.catchTags({
      BotStoreError: Effect.fnUntraced(function* (cause: BotStoreError) {
        if (stoppedRun !== undefined || retryRunId === undefined) return yield* cause;
        yield* Effect.logWarning("Could not read or settle a bot work turn", {
          botId,
          threadId,
          runId: retryRunId,
          cause,
        });
        yield* schedule(retryRunId);
        return false;
      }),
    }),
  );
});

const reconcileActiveTurn = Effect.fn("ForkBot.reconcileActiveTurn")(function* (
  botId: string,
  threadId: string,
  expectedRunId?: string,
  retryDelay?: number,
) {
  const runtime = yield* BotRuntime;
  const ended = yield* runtime.turnLock.withPermit(
    reconcileTurnLocked(botId, threadId, expectedRunId, undefined, retryDelay),
  );
  if (ended) {
    runtime.publish(botId, "chat");
    yield* wake(botId);
  }
});

const reconcile = Effect.fn("ForkBot.reconcile")(function* () {
  const runtime = yield* BotRuntime;
  const store = runtime.existingStore();
  if (store === null) return;
  for (const turn of yield* store.listTurns()) {
    yield* reconcileActiveTurn(turn.botId, turn.threadId, turn.runId).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not reconcile a bot work turn", {
          botId: turn.botId,
          threadId: turn.threadId,
          runId: turn.runId,
          cause,
        }),
      ),
    );
  }
  yield* requestMemory();
  for (const bot of yield* store.listBots()) yield* wake(bot.id);
});

const SeenInput = Schema.Struct({ botId: Schema.String });

/** The user saw the bot's chat up to its latest message. */
const markSeen = Effect.fn("ForkBot.markSeen")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const decoded = yield* decode(SeenInput, input);
  const bot = yield* requireBot(decoded.botId);
  if (yield* (yield* runtime.store).markSeen(bot.id)) runtime.publish(bot.id, "chat");
  return {};
});

const PauseInput = Schema.Struct({ botId: Schema.String, paused: Schema.Boolean });

/** A paused bot keeps queuing what happens and runs nothing until resumed. */
const setPaused = Effect.fn("ForkBot.setPaused")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const decoded = yield* decode(PauseInput, input);
  const bot = yield* requireBot(decoded.botId);
  yield* (yield* runtime.store).setPaused(bot.id, decoded.paused);
  runtime.publish(bot.id, "chat");
  if (!decoded.paused) {
    yield* requestMemory();
    yield* wake(bot.id);
  }
  return {};
});

const Permission = Schema.Literals(["allow", "ask"]);
const SettingsInput = Schema.Struct({
  botId: Schema.String,
  name: Schema.optional(Schema.String),
  modelSelection: Schema.optional(Schema.Unknown),
  settings: Schema.Struct({
    turnsPerDay: Schema.Number,
    runtimeMode: Schema.optional(RuntimeMode),
    /** Left out keeps it; null runs its threads on its own model. */
    threadModel: Schema.optional(Schema.NullOr(Schema.Unknown)),
    memoryModel: Schema.optional(Schema.NullOr(Schema.Unknown)),
    /** By instance id; instances left out keep what they had. */
    connectors: Schema.optional(
      Schema.Record(
        Schema.String,
        Schema.Struct({
          enabled: Schema.Boolean,
          permissions: Schema.optional(Schema.Record(Schema.String, Permission)),
          config: Schema.optional(Schema.Unknown),
        }),
      ),
    ),
  }),
});

/** Only the user sets these; the bot has no tool for them. */
const saveSettings = Effect.fn("ForkBot.saveSettings")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const decoded = yield* decode(SettingsInput, input);
  const bot = yield* requireBot(decoded.botId);
  const store = yield* runtime.store;
  const { turnsPerDay } = decoded.settings;
  const runtimeMode = decoded.settings.runtimeMode ?? bot.settings.runtimeMode;
  if (!Number.isInteger(turnsPerDay) || turnsPerDay < 1 || turnsPerDay > 10_000) {
    return yield* badRequest("Give 1 to 10,000 turns a day.", "turnsPerDay");
  }
  const name = decoded.name?.trim() ?? bot.name;
  if (name === "" || name.length > NAME_CHARS) {
    return yield* badRequest(`Name the bot in 1 to ${NAME_CHARS} characters.`, "name");
  }
  const pickModel = (value: unknown, field: string) =>
    decode(ModelSelection, value).pipe(
      Effect.mapError((error) => badRequest("Choose a model.", field, error.cause)),
    );
  const modelSelection =
    decoded.modelSelection === undefined
      ? bot.modelSelection
      : yield* pickModel(decoded.modelSelection, "modelSelection");
  const wantedThreadModel = decoded.settings.threadModel;
  const threadModel =
    wantedThreadModel === undefined
      ? bot.settings.threadModel
      : wantedThreadModel === null
        ? null
        : yield* pickModel(wantedThreadModel, "threadModel");
  const wantedMemoryModel = decoded.settings.memoryModel;
  const memoryModel =
    wantedMemoryModel === undefined
      ? bot.settings.memoryModel
      : wantedMemoryModel === null
        ? null
        : yield* pickModel(wantedMemoryModel, "memoryModel");
  const instances = yield* listInstances();
  const now = yield* nowIso;
  const connectors: Record<string, ConnectorSettings> = Object.fromEntries(
    // Settings of instances the environment no longer has are dropped.
    Object.entries(bot.settings.connectors).filter(([id]) =>
      instances.some((entry) => entry.instance.id === id),
    ),
  );
  const saved: Array<(typeof instances)[number]> = [];
  for (const [instanceId, wanted] of Object.entries(decoded.settings.connectors ?? {})) {
    const entry = instances.find((candidate) => candidate.instance.id === instanceId);
    if (entry === undefined) return yield* badRequest(`No connector "${instanceId}" here.`);
    const before = connectorSettings(bot.settings, instanceId);
    const operations = new Set(entry.instance.operations.map((operation) => operation.id));
    connectors[instanceId] = {
      enabled: wanted.enabled,
      permissions: Object.fromEntries(
        Object.entries({ ...before.permissions, ...wanted.permissions }).filter(([operation]) =>
          operations.has(operation),
        ),
      ),
      config: yield* entry.connector.config(wanted.config ?? {}, {
        before,
        enabled: wanted.enabled,
        now,
      }),
    };
    saved.push(entry);
  }
  const settings: BotSettings = {
    turnsPerDay,
    runtimeMode,
    threadModel,
    memoryModel,
    connectors,
  };
  yield* alignWorkThreadMode({ ...bot, modelSelection, settings }).pipe(
    Effect.mapError((cause) => new BotOperationError({ stage: "set-runtime-mode", cause })),
  );
  yield* store.setSettings(bot.id, settings);
  if (name !== bot.name || !sameModel(modelSelection, bot.modelSelection)) {
    yield* store.setProfile(bot.id, name, modelSelection);
  }
  if (name !== bot.name) yield* renamed(bot, name);
  for (const { connector, instance } of saved) {
    if (connector.afterSave !== undefined) yield* connector.afterSave(bot.id, instance.id);
  }
  runtime.publish(
    bot.id,
    name !== bot.name || !sameModel(modelSelection, bot.modelSelection) ? undefined : "profile",
  );
  // A raised budget may let a held wake run now.
  yield* wake(bot.id);
  return {};
});

/**
 * Its work thread's title follows the name. A running session met the bot under its old name,
 * which only a fresh packet repeats, so it hears of the new one.
 */
const renamed = Effect.fn("ForkBot.renamed")(function* (bot: Bot, name: string) {
  if (bot.workThreadId !== null && bot.workProjectId !== null) {
    yield* (yield* ThreadManagement.ThreadManagementService)
      .dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(newId("fork-bot")),
        threadId: ThreadId.make(bot.workThreadId),
        title: workThreadTitle(name),
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("A bot could not retitle its work thread.", { cause }),
        ),
      );
  }
  const runtime = yield* BotRuntime;
  yield* runtime.memoryLock.withPermit(
    Effect.gen(function* () {
      const current = yield* (yield* runtime.store).getBot(bot.id);
      if (!current?.memoryThreadId) return;
      yield* (yield* ThreadManagement.ThreadManagementService)
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(newId("fork-bot")),
          threadId: ThreadId.make(current.memoryThreadId),
          title: memoryThreadTitle(current.name),
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("A bot could not retitle its memory thread.", { cause }),
          ),
        );
    }),
  );
  yield* notify(bot.id, `The user renamed you from ${bot.name} to ${name}.`, false);
});

const HandBackInput = Schema.Struct({ botId: Schema.String, threadId: Schema.String });

const handBack = Effect.fn("ForkBot.handBack")(function* (input: unknown) {
  const runtime = yield* BotRuntime;
  const decoded = yield* decode(HandBackInput, input);
  const bot = yield* requireBot(decoded.botId);
  const store = yield* runtime.store;
  const owned = yield* store.getThread(decoded.threadId);
  if (owned === null || owned.botId !== bot.id) {
    return yield* badRequest("That thread is not this bot's.", "threadId");
  }
  return {};
});

const makeCore = Effect.gen(function* () {
  const runtime = yield* BotRuntime;
  const widgets = yield* UiStore;
  const bind =
    <Args extends ReadonlyArray<unknown>, A, E, R>(
      operation: (...args: Args) => Effect.Effect<A, E, R>,
    ) =>
    (...args: Args) =>
      operation(...args).pipe(
        Effect.provideService(BotRuntime, runtime),
        Effect.provideService(UiStore, widgets),
      );

  return {
    bind,
    core: {
      readWorkspace: bind(readWorkspace),
      listBots: bind(listBots),
      reorderBots: bind(reorderBots),
      listHandlers: bind(listHandlers),
      assignFollowUp: bind(assignFollowUp),
      readBot: bind(readBot),
      readChatView: bind(readChatView),
      readProfile: bind(readProfile),
      readChatPage: bind(readChatPage),
      readWorkspaceFile: bind(readWorkspaceFile),
      createBot: bind(createBot),
      saveInstructions: bind(saveInstructions),
      deleteBot: bind(deleteBot),
      sendMessage: bind(sendMessage),
      postError: bind(postError),
      runtimeModeFor: bind(runtimeModeFor),
      threadModelFor: bind(threadModelFor),
      replyOf: bind(replyOf),
      withShown: bind(withShown),
      finishRun: bind(finishRun),
      reconcileActiveTurn: bind(reconcileActiveTurn),
      notify: bind(notify),
      fireDueRoutines: bind(fireDueRoutines),
      runRoutineNow: bind(runRoutineNow),
      removeRoutine: bind(removeRoutine),
      reopenItem: bind(reopenItem),
      settleItem: bind(settleItem),
      settleThread: bind(settleThread),
      stopTurn: bind(stopTurn),
      cancelWaitingMessage: bind(cancelWaitingMessage),
      reconcile: bind(reconcile),
      markSeen: bind(markSeen),
      setPaused: bind(setPaused),
      saveSettings: bind(saveSettings),
      handBack: bind(handBack),
    },
  };
});

export type BotCore = Effect.Success<typeof makeCore>["core"];

const make = Effect.gen(function* () {
  const { bind, core } = yield* makeCore;
  const tools = makeToolOperations(core, yield* HtmlRender.HtmlRender);
  return {
    ...core,
    continueOptions: bind(Escalation.continueOptions),
    continueInThread: bind(Escalation.continueInThread),
    authenticateTool: bind(tools.authenticateTool),
    runTool: bind(tools.runTool),
    answerQuestion: bind(tools.answerQuestion),
  };
});

export class BotOperations extends Context.Service<BotOperations, Effect.Success<typeof make>>()(
  "t3/fork/bot/operations/BotOperations",
) {}

export const layer = Layer.effect(BotOperations, make);
