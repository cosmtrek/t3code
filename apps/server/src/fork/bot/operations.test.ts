import * as Context from "effect/Context";
import { UiStore, UiStoreError, uiStoreLayer } from "../ui/store.ts";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Option from "effect/Option";
import * as PreviewBrowser from "../../preview/PreviewBrowser.ts";
import * as ThreadViewers from "../../orchestration-v2/ThreadViewers.ts";
import * as HtmlRender from "../../htmlRender/HtmlRender.ts";
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date-in-effect -- Bots keep their role in a temporary folder; routines run on local wall-clock dates.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodeSqlite from "node:sqlite";
import { vi } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as NodePath from "node:path";

import { EventId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ChatAttachmentId,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type ChatAttachment,
} from "@t3tools/contracts/chatAttachment";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2RunStatus,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "@effect/vitest";
import { groupBotChat, partitionBotWorkspace } from "@t3tools/fork-client/bots";
import { HTML_RENDER_LAYOUT_GUIDE, HTML_RENDER_THEME_GUIDE } from "@t3tools/shared/htmlRender";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Artifacts from "../inbox/artifacts.ts";
import * as BotFiles from "./BotFiles.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Chat from "./connectors/chat/chat.ts";
import { reconcileFollowUps } from "./connectors/chat/connector.ts";
import { delegationIdFor } from "../inbox/derive.ts";

import * as ServerConfig from "../../config.ts";
import {
  createAttachmentId,
  resolveAttachmentPathById,
  createPendingAttachmentId,
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPath,
} from "../../attachmentStore.ts";
import {
  OrchestratorCommandRejectedError,
  OrchestratorProjectionError,
} from "../../orchestration-v2/Orchestrator.ts";
import * as AttachmentClaims from "../../orchestration-v2/AttachmentClaims.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessions from "../../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as Project from "../../project/ProjectService.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ChannelHub from "../channels/hub.ts";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Inbox from "../inbox/operations.ts";
import { InboxRuntime } from "../inbox/InboxRuntime.ts";
import * as InboxStore from "../inbox/store.ts";
import {
  BotRuntime,
  makeMemoryScheduler,
  makeMessageDelivery,
  type BotEvent,
} from "./BotRuntime.ts";
import { takeMemorySnapshot } from "./memorySnapshot.ts";
import { followThreads, reconcileThreads } from "./events.ts";
import { shellQuote } from "./shellQuote.ts";
import * as Bots from "./operations.ts";
import { HELP, parseArgs } from "./tools.ts";
import { BotRejection, BotOperationError } from "./errors.ts";
import { botErrorResponse } from "../http.ts";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as BotStore from "./store.ts";

const isBotRejection = Schema.is(BotRejection);
const isBotOperationError = Schema.is(BotOperationError);

const httpFailure = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect).pipe(
    Effect.flatMap((error) =>
      Effect.gen(function* () {
        if (!isBotRejection(error) && !isBotOperationError(error)) throw error;
        expect(error).toBeInstanceOf(
          error._tag === "BotRejection" ? BotRejection : BotOperationError,
        );
        const response = HttpServerResponse.toWeb(botErrorResponse(error));
        const body = yield* Effect.promise(
          async () =>
            (await response.json()) as {
              readonly message: string;
              readonly code: string;
              readonly field?: string;
            },
        );
        return {
          status: response.status,
          code: body.code,
          detail: body.message,
          field: body.field,
        };
      }),
    ),
  );

const MODEL = { instanceId: "claudeAgent", model: "claude-haiku-5-5" };
const SCRATCH = ProjectId.make("scratch");

import { BOT_USER_TURN_BUSY, hasPendingDirectUserTurn } from "./userTurn.ts";

interface Shell {
  readonly latestRunId: string;
  readonly latestRunStartedAt?: DateTime.Utc;
  readonly projectId?: ProjectId;
  readonly pendingGuestMessageCount?: number;
  readonly status: string;
  readonly title?: string;
  readonly archived?: boolean;
  readonly deletedAt?: DateTime.Utc;
  readonly pinnedAt?: DateTime.Utc;
  readonly snoozedUntil?: DateTime.Utc;
  readonly deleted?: boolean;
  readonly settledOverride?: "settled" | "active";
  readonly group?: OrchestrationV2AppThread["group"];
  readonly pendingBackgroundTasks?: ReadonlyArray<{
    readonly taskId: string;
    readonly kind: string;
    readonly awaited?: boolean;
    readonly description?: string;
  }>;
}

interface Harness {
  readonly runtime: BotRuntime["Service"];
  readonly bot: Bots.BotOperations["Service"];
  readonly widgets: UiStore["Service"];
  readonly deliveryScope: Scope.Closeable;
  readonly sendAndDrain: Bots.BotOperations["Service"]["sendMessage"];
  readonly drainDeliveries: Effect.Effect<void>;
  readonly drainMemory: Effect.Effect<void>;
  memoryEnabled?: boolean;
  waitMemory?: (runId: string) => Effect.Effect<"completed" | "failed" | "timedOut">;
  readonly memoryLaunches: Array<{
    readonly threadId: string;
    readonly title: string;
    readonly workspaceStrategy: unknown;
  }>;
  readonly stoppedThreads: string[];
  readonly runMessages: Map<string, string>;
  beforeDelivery?: Effect.Effect<void>;
  beforeMeasure?: Effect.Effect<void>;
  beforeLaunch?: Effect.Effect<void>;
  beforeOwnedSend?: (
    input: ThreadManagement.ThreadManagementSendInput,
  ) => Effect.Effect<
    void | ThreadManagement.ThreadManagementSendResult,
    OrchestratorCommandRejectedError | ThreadManagement.ThreadManagementProjectionLoadError
  >;
  /** Every packet the bot was sent, launch or send, in order. */
  readonly packets: string[];
  readonly packetAttachments: Array<ReadonlyArray<ChatAttachment>>;
  readonly steeredMessages: string[];
  readonly steeredAttachments: Array<ReadonlyArray<ChatAttachment>>;
  readonly attachmentsDir: string;
  /** Thread id and run id of each turn, in order. */
  readonly runs: Array<{ readonly threadId: string; readonly runId: string }>;
  /** Runs and their assistant replies, as T3 would answer for them. */
  readonly runStatus: Map<string, OrchestrationV2RunStatus>;
  readonly replies: Map<string, string>;
  readonly restartSources: Map<string, string>;
  readonly restartBlocked: Set<string>;
  readonly unavailableShownRuns: Set<string>;
  checkRestart?: (runId: string) => Effect.Effect<boolean, OrchestratorProjectionError>;

  readonly restartChecks: Map<string, Deferred.Deferred<void>>;
  readonly restartOutbox: Map<string, Deferred.Deferred<void>>;
  readonly endingItems: Map<string, ReadonlyArray<OrchestrationV2TurnItem>>;
  readonly stopCalls: Array<boolean | undefined>;
  stopResult?: { readonly id: string; readonly status: OrchestrationV2RunStatus };

  /** What each run showed with `html_render` (a page) or `send_to_user` (text), in order. */
  readonly pages: Map<
    string,
    Array<{ attachmentId: string; title: string; height: number } | string>
  >;
  /** Thread shells, as reconcile reads them after a restart. */
  readonly shells: Map<string, Shell>;
  /** Messages with the user role in a thread. */
  readonly userMessages: Map<string, Array<UserMessage>>;
  readonly steerItems: Map<
    string,
    Array<{
      messageId: string;
      runId: string;
      type: "user_message";
      status: "pending" | "completed";
      inputIntent: "steer" | "promoted_queued_to_steer";
    }>
  >;
  /** The runtime mode of each launch, and each later switch of one, in order. */
  readonly modes: string[];
  /** Each thread's runtime mode, as its shell reads. */
  readonly threadModes: Map<string, string>;
  /** The model selection of each launch, in order. */
  readonly models: unknown[];
  /** Each non-steer send's mode and whether it asked for a fresh context, in order. */
  readonly sends: Array<{ readonly mode: string; readonly freshContext: boolean }>;
  /** Titles set on threads with a metadata update, in order. */
  readonly titles: Array<{ readonly threadId: string; readonly title: string | undefined }>;
  /** Thread ids deleted via `thread.delete`, in order. */
  readonly deletedThreads: string[];
  /** A thread's latest context usage, as its provider reported it. */
  readonly usage: Map<string, { usedTokens: number; maxTokens: number }>;
  /** What T3 answers a steer with: a provider turn to join, or only the queue. */
  steerDelivery: "steered" | "queued";
  steeringAcceptsAttachments?: boolean;
  /** Projects `thread start` may name, and whether each worker launch saw its thread owned. */
  readonly projects: Array<{ id: string; title: string; workspaceRoot: string }>;
  readonly ownedAtLaunch: boolean[];
  readonly workAtLaunch: ReadonlyArray<string | undefined>;
  readonly clearedGroups: ReadonlyArray<OrchestrationV2AppThread["group"]>;
  readonly unavailableThreadRecords: Set<string>;
  readonly layer: Layer.Layer<HarnessServices>;
}

interface UserMessage {
  readonly runId?: string | null;
  readonly id?: string;
  readonly text?: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly createdBy: string;
  readonly createdAt: DateTime.Utc;
  readonly notification?: unknown;
  readonly delegatedCompletion?: unknown;
  readonly idleCompaction?: unknown;
}

type HarnessServices =
  | Bots.BotOperations
  | Inbox.InboxOperations
  | Artifacts.Artifacts
  | BotRuntime
  | ThreadManagement.ThreadManagementService
  | ThreadLaunch.ThreadLaunchService
  | ProviderSessions.ProviderSessionManagerV2
  | ManagedProjectFolders
  | ProviderRegistry.ProviderRegistry
  | ServerConfig.ServerConfig
  | DocumentText.DocumentText
  | FileSystem.FileSystem
  | Project.ProjectService;

const harness = (
  providedStore?: BotStore.BotStore["Service"],
  providedBotsDir?: string,
  withRenderer = false,
) =>
  Effect.gen(function* () {
    const store =
      providedStore ?? (yield* BotStore.make(":memory:").pipe(Effect.provide(NodeServices.layer)));
    const botsDir =
      providedBotsDir ??
      (yield* Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-bots-"))));
    const deliveryScope = yield* Scope.make();
    const scheduleMessageDelivery = makeMessageDelivery(deliveryScope);
    const deliveries: Fiber.Fiber<void>[] = [];
    const memoryRuns: Fiber.Fiber<void>[] = [];
    const scheduleMemory = makeMemoryScheduler(deliveryScope);
    const drainMemory = Effect.suspend(() =>
      Effect.forEach(memoryRuns.splice(0), Fiber.join, { discard: true }),
    );
    const drainDeliveries = Effect.suspend(() =>
      Effect.forEach(deliveries.splice(0), Fiber.join, { discard: true }),
    );
    const listeners = new Set<(event: BotEvent) => void>();
    const runtime: BotRuntime["Service"] = {
      botsDir,
      files: yield* BotFiles.BotFiles.pipe(
        Effect.provide(BotFiles.layer.pipe(Layer.provideMerge(NodeServices.layer))),
      ),
      cliPath: "/bin/t3bot",
      ensureCli: Effect.void,
      ownedThreads: new Map(),
      existingStore: () => store,
      store: Effect.succeed(store),
      active: Latch.makeUnsafe(false),
      continuationScope: deliveryScope,
      continuationWaits: new Map(),
      turnLock: Semaphore.makeUnsafe(1),
      threadStartLock: Semaphore.makeUnsafe(1),
      memoryLock: Semaphore.makeUnsafe(1),
      memoryThreads: new Map(
        (yield* store.listBots()).flatMap((bot) =>
          bot.memoryThreadId === null ? [] : [[bot.memoryThreadId, bot.id] as const],
        ),
      ),
      scheduleMemory: (work) =>
        Effect.suspend(() =>
          h.memoryEnabled
            ? scheduleMemory(work).pipe(
                Effect.tap((fiber) =>
                  Effect.sync(() => {
                    if (fiber) memoryRuns.push(fiber);
                  }),
                ),
                Effect.asVoid,
              )
            : Effect.void,
        ),
      scheduleMessageDelivery: (botId, deliver) =>
        scheduleMessageDelivery(
          botId,
          Effect.suspend(() => h.beforeDelivery ?? Effect.void).pipe(Effect.andThen(deliver)),
        ).pipe(Effect.tap((fiber) => Effect.sync(() => deliveries.push(fiber)))),
      workThreads: new Map(
        (yield* store.listBots()).flatMap((bot) =>
          bot.workThreadId === null ? [] : [[bot.workThreadId, bot.id] as const],
        ),
      ),
      activity: new Map(),
      recentActivity: new Map(),
      publish: (botId, scope) => {
        const event = { type: "bots" as const, botId, ...(scope === undefined ? {} : { scope }) };
        for (const listener of listeners) listener(event);
      },
      publishActivity: (botId, activity) => runtime.activity.set(botId, activity),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    const packets: string[] = [];
    const attachmentsDir = NodePath.join(botsDir, "attachments");
    const packetAttachments: Harness["packetAttachments"] = [];
    const steeredMessages: string[] = [];
    const steeredAttachments: Harness["steeredAttachments"] = [];
    const runs: Array<{ threadId: string; runId: string }> = [];
    const runStatus = new Map<string, OrchestrationV2RunStatus>();
    const replies = new Map<string, string>();
    const restartSources: Harness["restartSources"] = new Map();
    const unavailableShownRuns = new Set<string>();
    const restartBlocked: Harness["restartBlocked"] = new Set();
    const restartChecks: Harness["restartChecks"] = new Map();
    const restartOutbox: Harness["restartOutbox"] = new Map();
    const endingItems: Harness["endingItems"] = new Map();
    const stopCalls: Harness["stopCalls"] = [];

    const pages: Harness["pages"] = new Map();
    const shells = new Map<string, Shell>();
    const userMessages = new Map<string, Array<UserMessage>>();
    const steerItems: Harness["steerItems"] = new Map();
    const projects: Harness["projects"] = [];
    const ownedAtLaunch: boolean[] = [];
    const workAtLaunch: Array<string | undefined> = [];
    const clearedGroups: Array<OrchestrationV2AppThread["group"]> = [];
    const modes: string[] = [];
    const threadModes = new Map<string, string>();
    const models: unknown[] = [];
    const sends: Harness["sends"] = [];
    const titles: Harness["titles"] = [];
    const deletedThreads: string[] = [];
    const stoppedThreads: string[] = [];
    const memoryLaunches: Harness["memoryLaunches"] = [];
    const runMessages = new Map<string, string>();
    const usage: Harness["usage"] = new Map();
    const unavailableThreadRecords = new Set<string>();
    const nextRun = (threadId: string) => {
      const runId = `run-${runs.length + 1}`;
      runs.push({ threadId, runId });
      runStatus.set(runId, "running");
      return runId;
    };
    const testConfig = ServerConfig.layerTest(process.cwd(), { prefix: "t3-bot-config-" });
    const renderLayer = withRenderer
      ? HtmlRender.layer.pipe(
          Layer.provideMerge(ThreadViewers.layer),
          Layer.provide(
            Layer.succeed(PreviewBrowser.PreviewBrowser, {
              executable: Effect.die("This test has no Chrome."),
              installed: Effect.suspend(() =>
                (h.beforeMeasure ?? Effect.void).pipe(Effect.as(Option.none())),
              ),
            }),
          ),
          Layer.provide(McpProviderSessions.layer),
          Layer.provide(
            Layer.effect(
              ServerConfig.ServerConfig,
              ServerConfig.ServerConfig.pipe(
                Effect.map((config) => ({ ...config, attachmentsDir })),
              ),
            ),
          ),
          Layer.provide(testConfig),
          Layer.provide(NodeServices.layer),
        )
      : Layer.mock(HtmlRender.HtmlRender)({});
    const widgets = Context.get(
      yield* Layer.build(
        uiStoreLayer.pipe(Layer.provide(testConfig), Layer.provide(NodeServices.layer)),
      ),
      UiStore,
    );
    const bot = yield* Bots.BotOperations.pipe(
      Effect.provide(
        Bots.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(BotRuntime, runtime),
              renderLayer,
              Layer.succeed(UiStore, widgets),
            ),
          ),
        ),
      ),
    );
    const layer = Layer.mergeAll(
      Layer.succeed(Bots.BotOperations, bot),
      Layer.mock(Inbox.InboxOperations)({}),
      Artifacts.layer.pipe(Layer.provide(NodeServices.layer)),
      Layer.succeed(BotRuntime, runtime),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getShellSnapshot: (options) =>
          Effect.succeed({
            schemaVersion: ProjectionStore.ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION,
            snapshotSequence: 0,
            threads: (options?.threadIds ?? []).flatMap((id) => {
              const shell = shells.get(id);
              return shell === undefined ||
                shell.archived ||
                shell.deleted ||
                (options?.unsettledOnly && shell.settledOverride === "settled")
                ? []
                : [{ id, ...shell } as never];
            }),
            archivedThreads: [],
          }),
        dispatch: (command) => {
          if (command.type === "thread.metadata.update") {
            titles.push({ threadId: command.threadId, title: command.title });
          }
          if (command.type === "thread.runtime-mode.set") {
            modes.push(command.runtimeMode);
            threadModes.set(command.threadId, command.runtimeMode);
          }
          if (command.type === "thread.group.set") {
            const shell = shells.get(command.threadId)!;
            expect(command.expectedGroup).toEqual(shell.group);
            clearedGroups.push(command.expectedGroup);
            shells.set(command.threadId, { ...shell, group: command.group });
          }
          if (command.type === "thread.stop") stoppedThreads.push(command.threadId);
          if (command.type === "thread.delete") {
            deletedThreads.push(command.threadId);
          }
          return Effect.succeed({} as never);
        },
        sendToThread: Effect.fnUntraced(function* (input) {
          if (input.yieldToDirectUser && h.beforeOwnedSend) {
            const override = yield* h.beforeOwnedSend(input);
            if (override !== undefined) return override;
          }
          // No turn is ever mid-provider-turn here, so a steer lands in the queue as T3 would.
          if (input.mode === "steer") {
            steeredMessages.push(input.text);
            steeredAttachments.push(input.attachments);
            return { delivery: h.steerDelivery, run: { id: "steer" } } as never;
          }
          packets.push(input.text);
          packetAttachments.push(input.attachments);
          sends.push({ mode: input.mode, freshContext: input.freshContext === true });
          const runId = nextRun(input.threadId);
          runMessages.set(runId, input.messageId);
          return {
            delivery: "queued",
            run: { id: runId },
            message: { attachments: input.attachments },
          } as never;
        }),
        closeThread: ({ action, threadId, commandId, byOwnAgent }) => {
          expect(action).toBe("settle");
          expect(byOwnAgent).toBe(false);
          const shell = shells.get(threadId)!;
          if (shell.archived) {
            return Effect.fail(
              new OrchestratorCommandRejectedError({
                commandId,
                commandType: "thread.settle",
                cause: "The thread is archived.",
              }),
            );
          }
          expect(shell.settledOverride).not.toBe("settled");
          shells.set(threadId, { ...shell, settledOverride: "settled" });
          return Effect.succeed({ sequence: 1 });
        },
        restartContinuationBlocksSettlement: (run) =>
          Effect.suspend(
            () => h.checkRestart?.(run.id) ?? Effect.succeed(restartBlocked.has(run.id)),
          ),
        restartContinuationPending: (run) =>
          Effect.sync(() => restartOutbox.has(run.id)).pipe(
            Effect.tap(() => {
              const checked = restartChecks.get(run.id);
              return checked === undefined ? Effect.void : Deferred.succeed(checked, undefined);
            }),
          ),
        awaitRestartContinuation: (run) =>
          Effect.suspend(() => {
            const done = restartOutbox.get(run.id);
            return done === undefined ? Effect.void : Deferred.await(done);
          }),
        interruptThread: ({ runId, followRestart }) => {
          stopCalls.push(followRestart);
          runStatus.set(runId!, "interrupted");
          return Effect.succeed({
            type: "interrupt_requested",
            run: h.stopResult ?? { id: runId, status: "running" },
          } as never);
        },
        waitForThread: ({ runId }) =>
          Effect.gen(function* () {
            if (runStatus.get(runId!) === "interrupted")
              return { timedOut: false, run: { id: runId, status: "interrupted" } } as never;
            const status = yield* h.waitMemory?.(runId!) ?? Effect.succeed("completed" as const);
            if (status !== "timedOut") runStatus.set(runId!, status);
            return { timedOut: status === "timedOut", run: { id: runId, status } } as never;
          }),
        getThreadShell: (threadId) => {
          const shell = shells.get(threadId);
          const runtimeMode = threadModes.get(threadId);
          if (shell === undefined && runtimeMode === undefined)
            return Effect.fail("missing" as never);
          return Effect.succeed({
            ...shell,
            archivedAt: shell?.archived ? DateTime.makeUnsafe(0) : null,
            runtimeMode,
            pendingRuntimeRequest: null,
          } as never);
        },
        getThreadRecords: (_threadId, _fields, filter) =>
          Effect.succeed({
            runs: (filter?.runIds ?? []).map((id) => ({ id, providerThreadId: "pt" })),
            providerThreads: [{ id: "pt", providerSessionId: "ps" }],
          } as never),
        getProjectThreadRecords: (input, _fields, filter) =>
          unavailableThreadRecords.has(input.threadId) ||
          (filter?.turnItemTypes?.includes("dynamic_tool") === true &&
            unavailableShownRuns.has(filter.turnItemRunId ?? ""))
            ? Effect.fail(
                new ThreadManagement.ThreadManagementProjectionLoadError({
                  ...input,
                  cause: "Temporary database read error",
                }),
              )
            : shells.get(input.threadId)?.projectId !== undefined &&
                shells.get(input.threadId)?.projectId !== input.projectId
              ? Effect.fail(new ThreadManagement.ThreadManagementThreadNotFoundError(input))
              : Effect.succeed({
                  thread: { activeProviderThreadId: "pt" },
                  providerTurns: usage.has(input.threadId)
                    ? [
                        {
                          providerThreadId: "pt",
                          tokenUsage: {
                            ...usage.get(input.threadId),
                            updatedAt: "2026-01-01T00:00:00Z",
                          },
                        },
                      ]
                    : [],
                  runs: (filter?.runIds === undefined
                    ? runs.filter((run) => run.threadId === input.threadId).map((run) => run.runId)
                    : filter.includeRestartContinuations === true
                      ? [...new Set([...filter.runIds, ...restartSources.keys()])]
                      : filter.runIds
                  ).flatMap((id) =>
                    runStatus.has(id)
                      ? [
                          {
                            id,
                            ordinal: runs.findIndex((run) => run.runId === id),
                            status: runStatus.get(id),
                            restartContinuationOfRunId: restartSources.get(id),
                            rootNodeId: "root",

                            userMessageId: runMessages.get(id),
                          },
                        ]
                      : [],
                  ),
                  messages:
                    filter?.messageRoles?.length === 1 && filter.messageRoles[0] === "assistant"
                      ? (
                          filter.messageRunIds ??
                          h.runs
                            .filter(({ threadId }) => threadId === input.threadId)
                            .map(({ runId }) => runId)
                        ).flatMap((id, index) =>
                          replies.has(id)
                            ? [{ text: replies.get(id), createdAt: DateTime.makeUnsafe(index) }]
                            : [],
                        )
                      : (userMessages.get(input.threadId) ?? [])
                          .filter(
                            (message) =>
                              filter?.messageRunIds === undefined ||
                              (message.runId != null &&
                                filter.messageRunIds.includes(RunId.make(message.runId))),
                          )
                          .map((message, index) => ({
                            id: `user-${index}`,
                            role: "user",
                            text: "",
                            attachments: [],
                            ...message,
                          })),
                  turnItems: filter?.turnItemTypes?.includes("user_message")
                    ? (steerItems.get(input.threadId) ?? [])
                    : filter?.turnItemTypes?.includes("run_interrupt_request")
                      ? (endingItems.get(filter.turnItemRunId ?? "") ?? [])
                      : (pages.get(filter?.turnItemRunId ?? "") ?? []).map((shown, ordinal) =>
                          typeof shown === "string"
                            ? {
                                id: `sent-${filter?.turnItemRunId}-${ordinal}`,
                                ordinal,
                                type: "dynamic_tool",
                                status: "completed",
                                toolName: "mcp__t3-code__send_to_user",
                                output: { sentMessage: shown },
                              }
                            : {
                                id: `page-${filter?.turnItemRunId}-${ordinal}`,
                                ordinal,
                                type: "dynamic_tool",
                                status: "completed",
                                toolName: "mcp__t3-code__html_render",
                                output: { structuredContent: { htmlRender: shown }, content: [] },
                              },
                        ),
                } as never),
      }),
      Layer.mock(ProviderSessions.ProviderSessionManagerV2)({
        get: () =>
          Effect.succeedSome({
            providerSession: {
              capabilities: {
                turns: {
                  activeSteeringAcceptsAttachments: h.steeringAcceptsAttachments,
                },
              },
            },
          } as never),
      }),
      Layer.mock(ThreadLaunch.ThreadLaunchService)({
        launch: (input) =>
          Effect.gen(function* () {
            if (input.projectId === SCRATCH && !runtime.memoryThreads.has(input.threadId!)) {
              workAtLaunch.push(runtime.workThreads.get(input.threadId!));
              if (h.beforeLaunch) yield* h.beforeLaunch;
            }
            if (input.projectId !== SCRATCH) {
              ownedAtLaunch.push(runtime.ownedThreads.has(input.threadId!));
              if (input.initialMessage?.text.endsWith("\n\nfail"))
                return yield* Effect.fail({ message: "no" } as never);
            }
            packets.push(input.initialMessage?.text ?? "");
            packetAttachments.push(input.initialMessage?.attachments ?? []);
            modes.push(input.runtimeMode);
            threadModes.set(input.threadId!, input.runtimeMode);
            models.push(input.modelSelection);
            const runId = nextRun(input.threadId!);
            if (input.initialMessage?.messageId)
              runMessages.set(runId, input.initialMessage.messageId);
            if (runtime.memoryThreads.has(input.threadId!)) {
              memoryLaunches.push({
                threadId: input.threadId!,
                title: input.title,
                workspaceStrategy: input.workspaceStrategy,
              });
            }
            return {
              threadId: input.threadId,
              projection: {
                runs: [{ id: runId, userMessageId: input.initialMessage?.messageId }],
                messages: [{ attachments: input.initialMessage?.attachments ?? [] }],
              },
            } as never;
          }),
      }),
      Layer.mock(ManagedProjectFolders)({
        namedProjectsRoot: botsDir,
        ensureScratchProject: Effect.succeed({ projectId: SCRATCH }),
      }),
      Layer.mock(DocumentText.DocumentText)({ ensure: () => Effect.undefined }),
      Layer.mock(Project.ProjectService)({ listShells: () => Effect.succeed(projects as never) }),
      // The model's provider, like Antigravity, offers every mode but auto.
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.succeed([
          {
            instanceId: MODEL.instanceId,
            supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
          },
          { instanceId: "codex", supportedRuntimeModes: ["auto", "full-access"] },
        ] as never),
      }),
      Layer.succeed(ServerConfig.ServerConfig, { attachmentsDir } as never),
      NodeServices.layer,
    );
    const h: Harness = {
      bot,
      widgets,
      runtime,
      deliveryScope,
      sendAndDrain: (input) => bot.sendMessage(input).pipe(Effect.tap(() => drainDeliveries)),
      drainDeliveries,
      drainMemory,
      memoryLaunches,
      unavailableThreadRecords,
      stoppedThreads,
      runMessages,
      packets,
      steeredMessages,
      attachmentsDir,
      packetAttachments,
      steeredAttachments,
      runs,
      runStatus,
      replies,
      restartSources,
      restartBlocked,
      unavailableShownRuns,
      restartOutbox,
      restartChecks,
      endingItems,
      stopCalls,
      pages,
      shells,
      userMessages,
      steerItems,
      steerDelivery: "queued",
      sends,
      titles,
      deletedThreads,
      usage,
      projects,
      ownedAtLaunch,
      workAtLaunch,
      clearedGroups,
      modes,
      threadModes,
      models,
      layer,
    };
    return h;
  });

const chatOf = Effect.fn("Test.chatOf")(function* (h: Harness, botId: string) {
  return (yield* h.runtime.existingStore()!.recentChat(botId, 100)).map((message) => [
    message.role,
    message.text,
  ]);
});

const pendingAttachment = (name: string): ChatAttachment => {
  const image = name.endsWith(".png");
  return {
    type: image ? "image" : "file",
    id: ChatAttachmentId.make(createPendingAttachmentId(image ? undefined : "txt")),
    name,
    mimeType: image ? "image/png" : "text/plain",
    sizeBytes: 1,
  };
};

const stageAttachments = Effect.fn("Test.stageAttachments")(function* (
  h: Harness,
  attachments: ReadonlyArray<ChatAttachment>,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(h.attachmentsDir, { recursive: true });
  for (const attachment of attachments) {
    const path = resolveAttachmentPath({ attachmentsDir: h.attachmentsDir, attachment });
    yield* fs.writeFileString(path!, "x");
  }
});

/** T3 ends the run with this reply, as the domain event follower would report it. */
const endRun = (h: Harness, botId: string, index: number, reply: string | null) => {
  const { runId } = h.runs[index]!;
  h.runStatus.set(runId, "completed");
  if (reply !== null) h.replies.set(runId, reply);
  return h.bot.finishRun(botId, runId, "completed");
};

const withHarness = <E>(
  program: (h: Harness) => Effect.Effect<void, E, HarnessServices>,
  store?: BotStore.BotStore["Service"],
  botsDir?: string,
  withRenderer = false,
) =>
  harness(store, botsDir, withRenderer).pipe(
    Effect.flatMap((h) =>
      program(h).pipe(
        Effect.provide(h.layer),
        Effect.ensuring(
          Scope.close(h.deliveryScope, Exit.void).pipe(
            Effect.andThen(
              botsDir === undefined
                ? Effect.promise(() =>
                    NodeFSP.rm(h.runtime.botsDir, { recursive: true, force: true }),
                  )
                : Effect.void,
            ),
          ),
        ),
      ),
    ),
  );

/** The harness plus the inbox, with the built-in example channel switched on. */
const withChat = <E>(
  program: (h: Harness) => Effect.Effect<void, E, HarnessServices | InboxRuntime>,
) =>
  withHarness((h) =>
    Effect.scoped(
      Effect.gen(function* () {
        const dir = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-bot-chat-")),
        );
        const hub = yield* ChannelHub.make({
          // Adapter fixtures stay independent of the bot scheduling clock.
          now: () => 1_795_824_000_000,
          configPath: NodePath.join(dir, "channels.json"),
          background: false,
        }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)));
        yield* hub.start();
        const example = hub.list().find((channel) => channel.id === "example")!;
        yield* hub.save(
          {
            id: example.id,
            kind: example.kind,
            name: example.name,
            baseUrl: example.baseUrl,
            tokenFile: example.tokenFile,
            enabled: true,
          },
          { create: false },
        );
        const inbox = yield* InboxStore.make(":memory:").pipe(Effect.provide(NodeServices.layer));
        yield* program(h).pipe(
          Effect.provide(Inbox.layer),
          Effect.provideService(InboxRuntime, {
            hub,
            store: inbox,
            channelsDir: dir,
            itemsDir: NodePath.join(dir, "items"),
            subscribe: (listener) => hub.subscribe(listener),
          }),
          Effect.ensuring(Effect.promise(() => NodeFSP.rm(dir, { recursive: true, force: true }))),
        );
      }),
    ),
  );

describe("bot workspace", () => {
  it.effect("shows all unarchived owned threads using current T3 state and titles", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const management = yield* ThreadManagement.ThreadManagementService;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const at = DateTime.makeUnsafe("2026-11-28T00:00:00Z");
        const providerInstanceId = ProviderInstanceId.make(MODEL.instanceId);
        const cases = {
          running: {},
          finished: {},
          archived: { archivedAt: at },
          deleted: { deletedAt: at },
          timestamp: { settledAt: at },
          override: { settledOverride: "settled" },
          unowned: {},
        } satisfies Record<string, Partial<OrchestrationV2AppThread>>;
        for (const [index, [name, state]] of Object.entries(cases).entries()) {
          const threadId = ThreadId.make(name);
          const createdAt = DateTime.formatIso(DateTime.add(at, { seconds: index }));
          if (name !== "unowned") {
            yield* store.addThread({
              threadId,
              botId,
              projectId: SCRATCH,
              itemId: null,
              follow: "routine",
              createdAt,
            });
            yield* store.updateThread(
              threadId,
              {
                status: name === "running" ? "running" : "completed",
                takenOver: name === "override",
              },
              createdAt,
            );
          }
          yield* projections.apply({
            id: EventId.make(`create:${name}`),
            type: "thread.created",
            threadId,
            occurredAt: at,
            payload: {
              id: threadId,
              title: `T3 ${name}`,
              projectId: SCRATCH,
              createdBy: "user",
              creationSource: "web",
              providerInstanceId,
              modelSelection: { instanceId: providerInstanceId, model: MODEL.model },
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              activeProviderThreadId: null,
              lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
              forkedFrom: null,
              createdAt: at,
              updatedAt: at,
              archivedAt: null,
              deletedAt: null,
              settledAt: null,
              settledOverride: null,
              lastVisitedAt: null,
              ...state,
            },
          });
        }
        const read = h.bot.readWorkspace(botId).pipe(
          Effect.provideService(ThreadManagement.ThreadManagementService, {
            ...management,
            getShellSnapshot: (options) => projections.getShellSnapshot(options).pipe(Effect.orDie),
          }),
        );
        const before = yield* read;
        expect(
          before.threads.map(({ threadId, title, status }) => [threadId, title, status]),
        ).toEqual([
          ["running", "T3 running", "running"],
          ["finished", "T3 finished", "completed"],
          ["timestamp", "T3 timestamp", "completed"],
          ["override", "T3 override", "completed"],
        ]);
        expect(
          before.threads.filter((thread) => thread.settled).map((thread) => thread.threadId),
        ).toEqual(["timestamp", "override"]);
        expect(
          partitionBotWorkspace(before).done.map(
            (card) => card.kind === "thread" && card.thread.threadId,
          ),
        ).toEqual(expect.arrayContaining(["timestamp", "override"]));
        const listed = yield* h.bot.listBots().pipe(
          Effect.provideService(ThreadManagement.ThreadManagementService, {
            ...management,
            getShellSnapshot: (options) => projections.getShellSnapshot(options).pipe(Effect.orDie),
          }),
        );
        expect(listed.bots[0]?.managedThreadIds).toEqual([
          "override",
          "timestamp",
          "finished",
          "running",
        ]);

        const archived = yield* projections.getThread(ThreadId.make("archived"));
        yield* projections.apply({
          id: EventId.make("unarchive"),
          type: "thread.unarchived",
          threadId: archived.id,
          occurredAt: at,
          payload: { ...archived, archivedAt: null },
        });
        const settled = yield* projections.getThread(ThreadId.make("timestamp"));
        yield* projections.apply({
          id: EventId.make("unsettle"),
          type: "thread.unsettled",
          threadId: settled.id,
          occurredAt: at,
          payload: { ...settled, settledAt: null, settledOverride: "active" },
        });
        expect((yield* read).threads.map((thread) => thread.threadId)).toEqual([
          "running",
          "finished",
          "archived",
          "timestamp",
          "override",
        ]);
        expect((yield* store.listThreads(botId)).map((thread) => thread.threadId)).toEqual([
          "running",
          "finished",
          "archived",
          "deleted",
          "timestamp",
          "override",
        ]);

        const fallback = yield* h.bot.readWorkspace(botId).pipe(
          Effect.provideService(ThreadManagement.ThreadManagementService, {
            ...management,
            getShellSnapshot: () =>
              Effect.fail(new OrchestratorProjectionError({ threadId: archived.id })),
          }),
        );
        expect(fallback.threads).toMatchObject(
          (yield* store.listThreads(botId)).map(({ threadId }) => ({
            threadId,
            title: null,
            takenOver: false,
          })),
        );
        expect(fallback.threads[0]).not.toHaveProperty("heldUserInput");
      }).pipe(
        Effect.provide(
          ProjectionStore.layer.pipe(
            Layer.provide(NodeCrypto.layerDigest),
            Layer.provide(SqlitePersistence.layerMemory),
          ),
        ),
      ),
    ),
  );
  it.effect(
    "keeps qualified failures until a newer firing succeeds, with no per-worker reads",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const at = "2026-11-28T00:00:00Z";
          const routineId = yield* store.addRoutine(botId, {
            title: "Routine",
            prompt: "Check it",
            schedule: { type: "every", minutes: 60 },
            nextDueAt: null,
          });
          const add = Effect.fnUntraced(function* (threadId: string, status: string) {
            yield* store.addThread({
              threadId,
              botId,
              projectId: "p",
              itemId: null,
              routineId,
              follow: "routine",
              createdAt: at,
            });
            h.runtime.ownedThreads.set(threadId, botId);
            h.shells.set(threadId, { latestRunId: `${threadId}-run`, status });
          });
          const emitResult = (
            threadId: string,
            runId: string,
            status: string,
            messageId: string,
          ) => {
            h.shells.set(threadId, { latestRunId: runId, status });
            return followThreads(
              Stream.make({
                type: "run.updated",
                threadId,
                payload: { id: runId, status, userMessageId: messageId },
              } as never),
            );
          };
          const ids = Effect.map(h.bot.listBots(), ({ bots }) =>
            bots[0]?.shortcuts?.map(({ threadId }) => threadId),
          );
          for (const threadId of ["failed", "same-firing", "later"])
            yield* add(threadId, "completed");
          for (const id of ["firing-one", "firing-two"]) {
            yield* store.addChat({
              id,
              botId,
              role: "event",
              text: "Routine fired",
              createdAt: at,
            });
          }
          yield* store.recordRoutineWorkerMessage("failed", "failed-root", "firing-one");
          yield* store.recordRoutineWorkerMessage("same-firing", "other-root", "firing-one");
          yield* emitResult("failed", "failure", "failed", "failed-root");
          yield* emitResult("same-firing", "sibling", "completed", "other-root");
          expect(yield* ids).toEqual(["failed"]);

          h.userMessages.set("later", [
            {
              id: "manual",
              runId: "manual-run",
              createdBy: "user",
              createdAt: DateTime.makeUnsafe(at),
            },
          ]);
          yield* emitResult("later", "manual-run", "completed", "manual");
          expect(yield* ids).toEqual(["failed"]);

          for (let i = 0; i < 50; i++) yield* add(`history-${i}`, "completed");
          const calls: string[] = [];
          const listed = yield* h.bot.listBots().pipe(
            Effect.provideService(ThreadManagement.ThreadManagementService, {
              ...threads,
              getThreadRecords: (...args) => {
                calls.push(args[0]);
                return threads.getThreadRecords(...args);
              },
              getProjectThreadRecords: (...args) => {
                calls.push(args[0].threadId);
                return threads.getProjectThreadRecords(...args);
              },
            }),
          );
          expect(listed.bots[0]?.managedThreadIds).toHaveLength(53);
          expect(calls).toEqual([]);

          yield* store.recordRoutineWorkerMessage("later", "next-root", "firing-two");
          yield* emitResult("later", "successful-firing", "completed", "next-root");
          expect(yield* ids).toEqual([]);
          yield* emitResult("later", "next-manual", "running", "next-manual-root");
          expect(yield* ids).toEqual(["later"]);
          expect((yield* h.bot.listBots()).bots[0]?.managedThreadIds).toContain("failed");
        }),
      ),
  );

  it.effect("invalidates listings and Workspace after each worker lifecycle event", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const at = "2026-11-28T00:00:00Z";
        const itemId = yield* store.addItem(botId, { title: "Open", note: "" }, at);
        yield* store.addThread({
          threadId: "worker",
          botId,
          projectId: "p",
          itemId,
          follow: "now",
          createdAt: at,
        });
        h.runtime.ownedThreads.set("worker", botId);
        const published: BotEvent[] = [];
        const unsubscribe = h.runtime.subscribe((event) => published.push(event));
        const transitions = [
          ["thread.archived", { archived: true }, [], []],
          ["thread.unarchived", {}, ["worker"], ["worker"]],
          ["thread.settled", { settledOverride: "settled" }, ["worker"], []],
          ["thread.unsettled", { settledOverride: "active" }, ["worker"], ["worker"]],
          ["thread.deleted", { deleted: true }, [], []],
        ] as const;
        yield* followThreads(
          Stream.fromIterable(transitions).pipe(
            Stream.flatMap(([type, shape, managedThreadIds, expectedShortcuts]) =>
              Stream.concat(
                Stream.fromEffect(
                  Effect.sync(() => {
                    h.shells.set("worker", { latestRunId: "run", status: "completed", ...shape });
                    return { type, threadId: "worker" } as never;
                  }),
                ),
                Stream.fromEffect(
                  Effect.gen(function* () {
                    const summary = (yield* h.bot.listBots()).bots[0]!;
                    expect(summary.managedThreadIds).toEqual(managedThreadIds);
                    expect(summary.shortcuts?.map(({ threadId }) => threadId)).toEqual(
                      expectedShortcuts,
                    );
                    expect(
                      (yield* h.bot.readWorkspace(botId)).threads.map(({ threadId }) => threadId),
                    ).toEqual(managedThreadIds);
                  }),
                ).pipe(Stream.drain),
              ),
            ),
          ),
        );
        unsubscribe();
        expect(published).toEqual(transitions.map(() => ({ type: "bots", botId })));
      }),
    ),
  );
});

describe("bot creation", () => {
  it.effect(
    "registers the work thread before launch, rolls back failed starts, and clears an old group",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          h.beforeLaunch = Effect.die("simulated launch defect");
          yield* h.sendAndDrain({ botId, text: "Start" });
          expect(h.runs).toHaveLength(0);
          expect(h.workAtLaunch).toEqual([botId]);
          expect(h.runtime.workThreads.size).toBe(0);
          delete h.beforeLaunch;
          yield* h.sendAndDrain({ botId, text: "Try again" });
          const { threadId, runId } = h.runs[0]!;
          const group = { id: "old-bot-group", name: "Bot (bot)" };
          h.shells.set(threadId, { latestRunId: runId, status: "running", group });
          yield* h.bot.finishRun(botId, runId, "completed");
          expect(h.clearedGroups).toEqual([group]);
          expect(h.shells.get(threadId)?.group).toBeNull();
          yield* h.sendAndDrain({ botId, text: "Again" });
          expect(h.clearedGroups).toEqual([group]);
        }),
      ),
  );

  it.effect("starts a turn with the brief as its first chat message", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const brief = "Watch for new releases.\nAsk me before merging.";
        const { botId } = yield* h.bot.createBot({
          name: "Release Watcher",
          modelSelection: MODEL,
          brief: `  ${brief}\n`,
        });

        expect(yield* chatOf(h, botId)).toEqual([["user", brief]]);
        expect(h.runs).toHaveLength(1);
        expect(h.packets[0]).toContain(brief);

        yield* endRun(h, botId, 0, "I'll watch for new releases.");

        expect(h.runs).toHaveLength(1);
        expect(yield* chatOf(h, botId)).toEqual([
          ["user", brief],
          ["bot", "I'll watch for new releases."],
        ]);
      }),
    ),
  );

  it.effect("creates an idle bot when the brief is omitted, null, or blank", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        for (const optional of [{}, { brief: null }, { brief: " \n\t " }]) {
          const { botId } = yield* h.bot.createBot({
            name: "Bot",
            modelSelection: MODEL,
            ...optional,
          });
          expect(yield* chatOf(h, botId)).toEqual([]);
        }
        expect(h.runs).toEqual([]);
      }),
    ),
  );

  it.effect("rejects an overlong brief before creating a bot or its files", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const error = yield* httpFailure(
          h.bot.createBot({ name: "Bot", modelSelection: MODEL, brief: "x".repeat(20_001) }),
        );

        expect(error).toMatchObject({ status: 400, code: "bad_request", field: "brief" });
        expect(yield* h.runtime.existingStore()!.listBots()).toEqual([]);
        expect(yield* Effect.promise(() => NodeFSP.readdir(h.runtime.botsDir))).toEqual([]);
        expect(h.runtime.active.isOpen()).toBe(false);
        expect(h.runs).toEqual([]);
      }),
    ),
  );
});

describe("bot chat paging", () => {
  it.effect("reads the recent page and caps requests for older messages", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Chat", modelSelection: MODEL });
        const runtimeStore = yield* h.runtime.store;
        for (let seq = 1; seq <= 151; seq++) {
          yield* runtimeStore.addChat({
            id: `page-message-${seq}`,
            botId,
            role: seq === 102 ? "event" : "bot",
            text: String(seq),
            createdAt: "2026-11-29T00:00:00.000Z",
          });
        }

        const detail = yield* h.bot.readBot(new URLSearchParams({ botId }));
        expect(detail.chat.map((message) => message.seq)).toEqual(
          Array.from({ length: 50 }, (_, index) => index + 102),
        );
        expect(detail.chat[0]?.role).toBe("event");
        expect(detail).toMatchObject({ hasOlder: true, beforeSeq: 102 });
        const readPage = (beforeSeq: string, limit?: string) =>
          h.bot.readChatPage(
            new URLSearchParams({ botId, beforeSeq, ...(limit ? { limit } : {}) }),
          );
        const defaultPage = yield* readPage("102");
        expect(defaultPage.chat).toHaveLength(50);
        expect(defaultPage).toMatchObject({ hasOlder: true, beforeSeq: 52 });
        const capped = yield* readPage("152", "200");
        expect(capped.chat.map((message) => message.seq)).toEqual(
          Array.from({ length: 100 }, (_, index) => index + 52),
        );
        expect(capped.chat.find((message) => message.seq === 102)?.role).toBe("event");
        expect(capped).toMatchObject({ hasOlder: true, beforeSeq: 52 });
      }),
    ),
  );

  it.effect("validates cursors and limits before reading chat", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Chat", modelSelection: MODEL });
        expect(yield* h.bot.readChatPage(new URLSearchParams({ botId, beforeSeq: "1" }))).toEqual({
          chat: [],
          hasOlder: false,
          beforeSeq: null,
        });
        for (const query of [
          { beforeSeq: "1" },
          { botId: "", beforeSeq: "1" },
          { botId },
          { botId, beforeSeq: "0" },
          { botId, beforeSeq: "1.5" },
          { botId, beforeSeq: "9007199254740992" },
          { botId, beforeSeq: "1", limit: "0" },
          { botId, beforeSeq: "1", limit: "bad" },
        ]) {
          const result = yield* Effect.flip(h.bot.readChatPage(new URLSearchParams(query)));
          expect(result).toMatchObject({ code: "bad_request" });
        }
        const missing = yield* Effect.flip(
          h.bot.readChatPage(new URLSearchParams({ botId: "missing", beforeSeq: "1" })),
        );
        expect(missing).toMatchObject({ code: "not_found" });
      }),
    ),
  );
});

describe("bot listings and invalidation", () => {
  it.effect("reads summary fields for each bot and preserves links past the preview limit", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const first = yield* h.bot.createBot({ name: "First", modelSelection: MODEL });
        yield* TestClock.adjust(1);
        const second = yield* h.bot.createBot({ name: "Second", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const at = "2026-11-29T00:00:00.000Z";
        yield* store.addChat({
          id: "seen",
          botId: first.botId,
          role: "bot",
          text: "Seen",
          createdAt: at,
        });
        yield* h.bot.markSeen(first);
        yield* store.addChat({
          id: "unread",
          botId: first.botId,
          role: "error",
          text: "Unread",
          createdAt: at,
        });
        yield* store.addChat({
          id: "summary",
          botId: first.botId,
          role: "user",
          text: `${"a".repeat(300)}\n [Build](t3-thread://v2/environment/build)`,
          createdAt: at,
        });
        yield* store.addChat({
          id: "event",
          botId: first.botId,
          role: "event",
          text: "Internal event",
          createdAt: at,
        });
        const addQuestion = (botId: string) =>
          store.addQuestion({
            botId,
            text: "Confirm",
            argv: [],
            stdin: "",
            createdAt: at,
            expiresAt: "2026-11-30T00:00:00.000Z",
          });
        yield* addQuestion(first.botId);
        const closed = yield* addQuestion(first.botId);
        yield* store.answerQuestion(first.botId, closed, "declined", at);
        yield* store.addThread({
          threadId: "followed",
          botId: first.botId,
          projectId: "project",
          itemId: null,
          follow: "now",
          createdAt: at,
        });

        const { bots } = yield* h.bot.listBots();
        expect(bots.map(({ id }) => id)).toEqual([first.botId, second.botId]);
        expect(bots[0]).toMatchObject({
          unread: 1,
          questions: 1,
          working: true,
          lastMessage: {
            role: "user",
            text: `${"a".repeat(199)}…`,
            createdAt: at,
            threadLinks: [{ environmentId: "environment", threadId: "build", label: "Build" }],
          },
        });
        expect(bots[1]).toMatchObject({
          unread: 0,
          questions: 0,
          working: false,
          lastMessage: null,
        });
        for (const bot of bots) {
          expect(bot.unread).toBe(yield* store.unseenCount(bot.id));
          expect(bot.questions).toBe((yield* store.openQuestions(bot.id)).length);
          expect(bot.working).toBe((yield* store.workingSince(bot.id)) !== null);
          expect(bot.lastMessage?.role).toBe((yield* store.recentConversation(bot.id, 1))[0]?.role);
        }
      }),
    ),
  );

  it.effect("scopes message, question, seen, pause, instructions and settings invalidations", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const publish = vi.spyOn(h.runtime, "publish");
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        expect(publish).toHaveBeenLastCalledWith(botId);
        yield* h.bot.setPaused({ botId, paused: true });
        expect(publish).toHaveBeenLastCalledWith(botId, "chat");
        yield* h.sendAndDrain({ botId, text: "Wait." });
        expect(publish).toHaveBeenLastCalledWith(botId, "chat");
        yield* h.bot.postError(botId, "An error");
        expect(publish).toHaveBeenLastCalledWith(botId, "chat");
        publish.mockClear();
        yield* h.bot.markSeen({ botId });
        expect(publish).toHaveBeenCalledExactlyOnceWith(botId, "chat");
        yield* h.bot.runTool({
          bot: botId,
          argv: ["instructions", "edit", "-"],
          stdin: "Watch CI.",
        });
        expect(publish).toHaveBeenLastCalledWith(botId, "profile");
        yield* h.bot.saveInstructions({ botId, instructions: "Watch CI." });
        expect(publish).toHaveBeenLastCalledWith(botId, "profile");
        const settings = { turnsPerDay: 2 };
        yield* h.bot.saveSettings({ botId, settings });
        expect(publish).toHaveBeenLastCalledWith(botId, "profile");
        yield* h.bot.saveSettings({ botId, name: "New name", settings });
        expect(publish).toHaveBeenLastCalledWith(botId, undefined);
      }),
    ),
  );
});

describe("bot chat attachments", () => {
  it.effect(
    "claims attachments-only and mixed messages before launch, then sends them in chat order",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          yield* h.bot.setPaused({ botId, paused: true });
          const image = pendingAttachment("draft.png");
          const file = pendingAttachment("notes.txt");
          yield* stageAttachments(h, [image, file]);
          const first = yield* h.sendAndDrain({ botId, text: " ", attachments: [image] });
          expect((yield* h.bot.listBots()).bots[0]?.lastMessage?.text).toBe("[Image]");
          const second = yield* h.sendAndDrain({
            botId,
            text: "  See notes.  ",
            attachments: [file],
          });
          const reserved = yield* h.runtime.existingStore()!.getBot(botId);
          const detail = yield* h.bot.readBot(new URLSearchParams({ botId }));
          expect(detail.bot.workProjectId).toBeNull();
          expect(detail.bot.workThreadId).toBeNull();
          expect((yield* h.bot.listBots()).bots[0]?.workThreadId).toBeNull();
          expect(reserved?.workThreadId).toEqual(expect.any(String));
          expect(detail.chat.map(({ id, text }) => ({ id, text }))).toEqual([
            { id: first.messageId, text: "" },
            { id: second.messageId, text: "See notes." },
          ]);
          expect(h.runs).toHaveLength(0);
          const claimed = detail.chat.flatMap(({ attachments }) => attachments ?? []);
          expect(claimed.map(({ name }) => name)).toEqual(["draft.png", "notes.txt"]);
          const fs = yield* FileSystem.FileSystem;
          const paths = [];
          for (const attachment of claimed) {
            expect(parseThreadSegmentFromAttachmentId(attachment.id)).toBe(reserved?.workThreadId);
            const path = resolveAttachmentPath({ attachmentsDir: h.attachmentsDir, attachment });
            expect(yield* fs.readFileString(path!)).toBe("x");
            paths.push(path);
          }
          yield* h.bot.setPaused({ botId, paused: false });
          expect(h.runs[0]?.threadId).toBe(reserved?.workThreadId);
          expect((yield* h.bot.readBot(new URLSearchParams({ botId }))).bot.workThreadId).toBe(
            reserved?.workThreadId,
          );
          expect(h.packetAttachments[0]).toEqual(claimed);
          expect(h.packets[0]).toContain(`[attachment: "draft.png" ("${paths[0]}")]`);
          expect(h.packets[0]).toContain(`See notes. [attachment: "notes.txt" ("${paths[1]}")]`);
        }),
      ),
  );

  it.effect("rejects a missing pending upload without posting or starting work", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const failure = yield* httpFailure(
          h.sendAndDrain({
            botId,
            text: "Look",
            attachments: [pendingAttachment("missing.png")],
          }),
        );
        expect(failure).toMatchObject({ status: 400, code: "bad_request", field: "attachments" });
        expect(yield* chatOf(h, botId)).toEqual([]);
        expect(h.runs).toHaveLength(0);
      }),
    ),
  );

  it.effect("rejects another thread's stored attachment id as a new bot upload", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const pending = pendingAttachment("notes.txt");
        const stored = {
          ...pending,
          id: ChatAttachmentId.make(pending.id.replace(/^pending-/, "other-thread-")),
        };
        yield* stageAttachments(h, [stored]);
        const failure = yield* httpFailure(
          h.sendAndDrain({ botId, text: "Look", attachments: [stored] }),
        );
        expect(failure).toMatchObject({ status: 400, code: "bad_request", field: "attachments" });
        expect(yield* chatOf(h, botId)).toEqual([]);
      }),
    ),
  );

  it.effect("keeps over-limit attachments as paths in a merged packet", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        yield* h.bot.setPaused({ botId, paused: true });
        const first = Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 }, (_, index) =>
          pendingAttachment(`file-${index}.txt`),
        );
        const second = [pendingAttachment("last-native.txt"), pendingAttachment("overflow.txt")];
        yield* stageAttachments(h, [...first, ...second]);
        yield* h.sendAndDrain({ botId, text: "First", attachments: first });
        yield* h.sendAndDrain({ botId, text: "Second", attachments: second });
        const detail = yield* h.bot.readBot(new URLSearchParams({ botId }));
        const [native, overflow] = detail.chat[1]!.attachments!;
        const overflowPath = resolveAttachmentPath({
          attachmentsDir: h.attachmentsDir,
          attachment: overflow!,
        });
        yield* h.bot.setPaused({ botId, paused: false });
        expect(h.packetAttachments[0]).toEqual([...detail.chat[0]!.attachments!, native]);
        expect(h.packets[0]).toContain(
          `[attachment: "overflow.txt" (path only: "${overflowPath}")]`,
        );
      }),
    ),
  );

  it.effect(
    "holds attachments for the next turn only when the active provider explicitly refuses them",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          yield* h.sendAndDrain({ botId, text: "Start." });
          h.steerDelivery = "steered";
          const supported = pendingAttachment("steer.png");
          const deferred = pendingAttachment("later.png");
          yield* stageAttachments(h, [supported, deferred]);
          yield* h.sendAndDrain({ botId, text: "", attachments: [supported] });
          h.steeringAcceptsAttachments = false;
          yield* h.sendAndDrain({ botId, text: "Next turn", attachments: [deferred] });
          const store = h.runtime.existingStore()!;
          const chat = yield* store.recentChat(botId, 10);
          expect(chat[1]?.turnRunId).toBe(h.runs[0]!.runId);
          expect(h.steeredAttachments).toEqual([chat[1]!.attachments]);
          expect(yield* store.waitingMessages(botId)).toEqual([chat[2]]);
          yield* endRun(h, botId, 0, "Done.");
          expect(h.runs).toHaveLength(2);
          expect(h.packetAttachments[1]).toEqual(chat[2]?.attachments);
          expect(yield* store.waitingMessages(botId)).toEqual([]);
        }),
      ),
  );
});

describe("bot turns", () => {
  it.effect("rejects a continuation whose Bot is deleted after reading the selected message", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        h.projects.push({ id: "p1", title: "Repo", workspaceRoot: "/repo" });
        const store = h.runtime.existingStore()!;
        yield* store.addChat({
          id: "report",
          botId,
          role: "bot",
          text: "Report",
          createdAt: "2026-12-18T10:00:00.000Z",
        });
        const sourceRead = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const readSource = store.conversationThroughMessage;
        using _source = vi
          .spyOn(store, "conversationThroughMessage")
          .mockImplementation((...args) =>
            readSource(...args).pipe(
              Effect.tap(() =>
                Deferred.succeed(sourceRead, undefined).pipe(
                  Effect.andThen(Deferred.await(resume)),
                ),
              ),
            ),
          );
        const continuation = yield* h.bot
          .continueInThread({
            botId,
            projectId: "p1",
            messageId: "report",
            modelSelection: MODEL,
            ownership: "bot",
          })
          .pipe(Effect.provide(ServerSettings.layerTest()), Effect.flip, Effect.forkChild);
        yield* Deferred.await(sourceRead);
        yield* h.bot.deleteBot({ botId });
        yield* Deferred.succeed(resume, undefined);
        expect(yield* Fiber.join(continuation)).toMatchObject({ code: "not_found" });
        expect(yield* store.listItems(botId)).toEqual([]);
        expect(yield* store.listThreads(botId)).toEqual([]);
        expect(h.runtime.ownedThreads.size).toBe(0);
        expect(h.runs).toHaveLength(0);
      }),
    ),
  );

  it.effect("acknowledges a claimed attachment before launch completes", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        h.beforeLaunch = Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        );
        const image = pendingAttachment("queued.png");
        yield* stageAttachments(h, [image]);
        const publish = vi.spyOn(h.runtime, "publish");

        const receipt = yield* Effect.scoped(
          h.bot.sendMessage({ botId, text: "", attachments: [image] }),
        );
        yield* Deferred.await(started);
        const store = h.runtime.existingStore()!;
        const [saved] = yield* store.waitingMessages(botId);
        expect(receipt).toEqual({ messageId: saved!.id });
        expect(saved!.attachments).toHaveLength(1);
        expect(saved!.attachments![0]!.id).not.toBe(image.id);
        expect(publish).toHaveBeenCalledExactlyOnceWith(botId, "chat");
        expect(h.runs).toHaveLength(0);
        yield* Deferred.succeed(release, undefined);
        yield* h.drainDeliveries;
        expect(h.packetAttachments).toEqual([saved!.attachments]);
        expect(yield* store.waitingMessages(botId)).toEqual([]);
      }),
    ),
  );

  it.effect(
    "steers queued deliveries in persisted order even when the bot is paused mid-turn",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          yield* h.sendAndDrain({ botId, text: "Start." });
          yield* h.bot.setPaused({ botId, paused: true });
          h.steerDelivery = "steered";
          const release = yield* Deferred.make<void>();
          h.beforeDelivery = Deferred.await(release);
          const first = yield* h.bot.sendMessage({ botId, text: "First." });
          const second = yield* h.bot.sendMessage({ botId, text: "Second." });
          const store = h.runtime.existingStore()!;
          expect((yield* store.waitingMessages(botId)).map(({ id }) => id)).toEqual([
            first.messageId,
            second.messageId,
          ]);
          yield* Deferred.succeed(release, undefined);
          yield* h.drainDeliveries;
          expect(h.steeredMessages).toEqual([
            "The user, while you work:\nFirst.",
            "The user, while you work:\nSecond.",
          ]);
          expect(h.runs).toHaveLength(1);
          expect(yield* store.waitingMessages(botId)).toEqual([]);
        }),
      ),
  );

  it.effect("does not steer a second message already taken by the first delivery's wake", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const release = yield* Deferred.make<void>();
        h.beforeDelivery = Deferred.await(release);
        yield* h.bot.sendMessage({ botId, text: "First." });
        yield* h.bot.sendMessage({ botId, text: "Second." });
        h.steerDelivery = "steered";
        yield* Deferred.succeed(release, undefined);
        yield* h.drainDeliveries;
        expect(h.runs).toHaveLength(1);
        expect(h.packets[0]).toMatch(/First\.[\s\S]*Second\./);
        expect(h.steeredMessages).toEqual([]);
        expect(yield* h.runtime.existingStore()!.waitingMessages(botId)).toEqual([]);
      }),
    ),
  );

  it.effect("recovers an acknowledged, untaken message from SQLite after runtime shutdown", () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-bot-restart-"))),
        (root) => Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true })),
      );
      const path = NodePath.join(root, "bots.sqlite");
      const botsDir = NodePath.join(root, "bots");
      let accepted!: { botId: string; messageId: string };
      yield* Effect.scoped(
        Effect.gen(function* () {
          const store = yield* BotStore.make(path);
          yield* withHarness(
            (h) =>
              Effect.gen(function* () {
                const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
                const started = yield* Deferred.make<void>();
                const interrupted = yield* Deferred.make<void>();
                h.beforeLaunch = Deferred.succeed(started, undefined).pipe(
                  Effect.andThen(Effect.never),
                  Effect.ensuring(Deferred.succeed(interrupted, undefined)),
                );
                const image = pendingAttachment("recover.png");
                yield* stageAttachments(h, [image]);
                const { messageId } = yield* h.bot.sendMessage({
                  botId,
                  text: "Recover me.",
                  attachments: [image],
                });
                yield* Deferred.await(started);
                yield* Scope.close(h.deliveryScope, Exit.void);
                yield* Deferred.await(interrupted);
                expect(yield* chatOf(h, botId)).toEqual([["user", "Recover me."]]);
                accepted = { botId, messageId };
              }),
            store,
            botsDir,
          );
        }),
      );
      const reopened = yield* BotStore.make(path);
      yield* withHarness(
        (h) =>
          Effect.gen(function* () {
            const [waiting] = yield* reopened.waitingMessages(accepted.botId);
            expect(waiting?.id).toBe(accepted.messageId);
            expect(waiting?.attachments).toHaveLength(1);
            yield* h.bot.reconcile();
            yield* h.bot.reconcile();
            expect(h.runs).toHaveLength(1);
            expect(h.packets[0]).toContain("Recover me.");
            expect(h.packetAttachments[0]).toEqual(waiting?.attachments);
            expect(yield* reopened.waitingMessages(accepted.botId)).toEqual([]);
          }),
        reopened,
        botsDir,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("answers each message in one turn at a time, in its one work thread", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({
          name: "Release Watcher",
          modelSelection: MODEL,
        });
        yield* h.bot.saveInstructions({ botId, instructions: "Keep fork releases healthy." });

        yield* h.sendAndDrain({ botId, text: "What do you do?" });
        // A second message while the turn runs waits for it.
        yield* h.sendAndDrain({ botId, text: "And how often?" });
        expect(h.runs).toHaveLength(1);
        expect(h.packets[0]).toContain("Keep fork releases healthy.");
        expect(h.packets[0]).toContain("What do you do?");

        yield* endRun(h, botId, 0, "I watch the fork's releases.");
        expect(h.runs).toHaveLength(2);
        expect(h.runs[1]!.threadId).toBe(h.runs[0]!.threadId);
        // The session holds the first turn, so the next carries only the waiting message.
        expect(h.packets[1]).toContain("And how often?");
        expect(h.packets[1]).not.toContain("What do you do?");
        expect(h.packets[1]).not.toContain("Keep fork releases healthy.");

        yield* endRun(h, botId, 1, null);
        expect(yield* chatOf(h, botId)).toEqual([
          ["user", "What do you do?"],
          ["user", "And how often?"],
          ["bot", "I watch the fork's releases."],
          ["error", "The turn ended without a reply."],
        ]);
        expect(yield* h.runtime.existingStore()!.getTurn(botId)).toBeNull();
        expect((yield* h.runtime.existingStore()!.recentChat(botId, 10)).at(-1)?.event).toEqual({
          kind: "turn-ended",
          status: "failed",
          reason: "no-reply",
          replied: false,
        });
        // Its posts count as unread on the Bots entry until the user sees its chat.
        const unread = () => h.bot.listBots().pipe(Effect.map(({ bots }) => bots[0]!.unread));
        expect(yield* unread()).toBe(2);
        yield* h.bot.markSeen({ botId });
        expect(yield* unread()).toBe(0);

        // A failed turn may have lost what it was sent, so the one after resends it all.
        // Nor does it lose the events it held: they wait for the next wake.
        const store = h.runtime.existingStore()!;
        yield* store.enqueue(botId, "thread t9 stopped: all green", false, "t");
        yield* h.sendAndDrain({ botId, text: "Still there?" });
        expect(yield* store.queued(botId)).toEqual([]);
        yield* h.bot.finishRun(botId, h.runs[2]!.runId, "failed");
        expect(h.runs).toHaveLength(3);
        expect((yield* store.queued(botId)).map((event) => event.text)).toEqual([
          "thread t9 stopped: all green",
        ]);
        yield* h.sendAndDrain({ botId, text: "Hello?" });
        expect(h.packets[3]).toContain("Keep fork releases healthy.");
        expect(h.packets[3]).toContain("thread t9 stopped: all green");
      }),
    ),
  );

  it.effect(
    "posts one chat error for a background dispatch store failure after acknowledging",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const prepare = NodeSqlite.DatabaseSync.prototype.prepare;
          using _prepare = vi
            .spyOn(NodeSqlite.DatabaseSync.prototype, "prepare")
            .mockImplementation(function (this: NodeSqlite.DatabaseSync, sql) {
              if (sql === "UPDATE bots SET work_thread_id = ?, work_project_id = ? WHERE id = ?")
                throw new Error("write failed");
              return prepare.call(this, sql);
            });
          const publish = vi.spyOn(h.runtime, "publish");
          const { messageId } = yield* h.bot.sendMessage({ botId, text: "Start." });
          yield* h.drainDeliveries;
          const store = h.runtime.existingStore()!;
          expect((yield* store.waitingMessages(botId)).map(({ id }) => id)).toEqual([messageId]);
          expect(yield* chatOf(h, botId)).toEqual([
            ["user", "Start."],
            ["error", "Could not deliver the message to the bot."],
          ]);
          expect(yield* store.getTurn(botId)).toBeNull();
          expect(publish.mock.calls).toEqual([
            [botId, "chat"],
            [botId, "chat"],
          ]);
        }),
      ),
  );

  it.effect("keeps one bot turn and its output across two restart continuations", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        yield* h.sendAndDrain({ botId, text: "Start." });
        const { runId: first, threadId } = h.runs[0]!;
        const store = h.runtime.existingStore()!;
        const page = { attachmentId: "page-a", title: "Chart", height: 480 };
        h.pages.set(first, [page, "First result"]);
        yield* h.bot.runTool({ bot: botId, argv: ["say", "Still working."], stdin: "" });
        const initial = yield* store.getTurn(botId);
        const outbox = yield* Deferred.make<void>();
        h.runStatus.set(first, "cancelled");
        h.restartBlocked.add(first);
        h.restartOutbox.set(first, outbox);
        yield* h.bot.reconcile();
        yield* h.bot.reconcile();
        expect(h.runtime.continuationWaits.size).toBe(1);
        expect(yield* store.getTurn(botId)).toEqual(initial);
        h.restartSources.set("second", first);
        h.runStatus.set("second", "cancelled");
        h.pages.set("second", [page, "Second result"]);
        h.restartSources.set("third", "second");
        h.runStatus.set("third", "running");
        const update = (id: string, status: string) =>
          followThreads(
            Stream.make({
              type: "run.updated",
              threadId,
              payload: { id, status, restartContinuationOfRunId: h.restartSources.get(id) },
            } as never),
          );
        yield* update("third", "running");
        expect(yield* store.getTurn(botId)).toEqual({ ...initial, runId: "third" });
        expect(h.runtime.continuationWaits.size).toBe(0);
        yield* Deferred.succeed(outbox, undefined);
        h.runStatus.set("third", "completed");
        h.replies.set("third", "Finished.");
        yield* update("third", "completed");
        yield* update("third", "completed");
        const chat = yield* store.recentChat(botId, 20);
        expect(chat.map(({ role, text, turnRunId }) => [role, text, turnRunId])).toEqual([
          ["user", "Start.", "third"],
          ["bot", "First result", "third"],
          ["bot", "Still working.", "third"],
          ["bot", "Second result", "third"],
          ["bot", "Finished.", "third"],
        ]);
        expect(chat.flatMap((message) => message.renders ?? [])).toEqual([page]);
        expect(yield* store.getTurn(botId)).toBeNull();
        expect(h.runs).toHaveLength(1);
      }),
    ),
  );

  it.effect(
    "stops a terminal retry target even if shown items cannot be read, and keeps queued messages",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          yield* h.sendAndDrain({ botId, text: "Start." });
          const { runId, threadId } = h.runs[0]!;
          const store = h.runtime.existingStore()!;
          const retry = "failed-start";
          h.restartSources.set(retry, runId);
          h.runStatus.set(runId, "cancelled");
          h.runStatus.set(retry, "failed");
          h.restartBlocked.add(retry);
          yield* h.bot.reconcile();
          expect((yield* store.getTurn(botId))?.runId).toBe(retry);
          expect(h.runtime.continuationWaits.size).toBe(1);
          yield* h.bot.setPaused({ botId, paused: true });
          yield* h.sendAndDrain({ botId, text: "Keep me queued." });
          expect(h.runs).toHaveLength(1);
          h.stopResult = { id: retry, status: "failed" };
          h.unavailableShownRuns.add(retry);
          h.pages.set(runId, ["Previous run output"]);
          expect(yield* h.bot.stopTurn({ botId })).toEqual({ stopped: true });
          expect(h.stopCalls).toEqual([true]);
          expect(h.runtime.continuationWaits.size).toBe(0);
          expect(yield* store.getTurn(botId)).toBeNull();
          expect((yield* store.waitingMessages(botId)).map(({ text }) => text)).toEqual([
            "Keep me queued.",
          ]);
          const chat = yield* store.recentChat(botId, 20);
          expect(chat.at(-2)).toMatchObject({ role: "bot", text: "Previous run output" });
          expect(chat.at(-1)).toMatchObject({
            role: "event",
            text: "Turn interrupted",
            event: { kind: "turn-ended", status: "interrupted", replied: false },
          });
          yield* h.bot.reconcileActiveTurn(botId, threadId);
          expect(h.runs).toHaveLength(1);
        }),
      ),
  );

  it.effect("skips transient reads and attaches only a safe root failure summary", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        yield* h.sendAndDrain({ botId, text: "Start." });
        const { runId, threadId } = h.runs[0]!;
        const store = h.runtime.existingStore()!;
        h.unavailableThreadRecords.add(threadId);
        h.runStatus.set(runId, "failed");
        yield* h.bot.reconcile();
        expect((yield* store.getTurn(botId))?.runId).toBe(runId);
        h.unavailableThreadRecords.delete(threadId);
        h.endingItems.set(runId, [
          {
            type: "error",
            status: "failed",
            runId,
            nodeId: "root",
            ordinal: 1,
            updatedAt: DateTime.makeUnsafe(0),
            failure: {
              message:
                "API failed   api_key=private-value " +
                "x".repeat(500) +
                "\n    at internal (stack)",
            },
          } as never,
        ]);
        yield* h.bot.reconcile();
        const result = (yield* store.recentChat(botId, 10)).at(-1);
        expect(result).toMatchObject({
          role: "error",
          text: "Turn failed",
          event: { kind: "turn-ended", status: "failed" },
        });
        const detail = result?.event?.kind === "turn-ended" ? result.event.detail : undefined;
        expect(detail).toHaveLength(300);
        expect(detail).toContain("API failed api_key=[REDACTED]");
        expect(detail).not.toContain("private-value");
      }),
    ),
  );

  it.effect("uses recovery notices for neutral endings and recognizes a work-thread Stop", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        for (const [index, title, reason] of [
          [0, "Server restarted", "server-restart"],
          [1, "Server shut down", "server-shutdown"],
          [2, "Server restarted", undefined],
        ] as const) {
          yield* h.sendAndDrain({ botId, text: "Start." });
          const { runId, threadId } = h.runs[index]!;
          if (index === 0) yield* h.bot.runTool({ bot: botId, argv: ["say", "Ready."], stdin: "" });
          h.runStatus.set(runId, "cancelled");
          const notice = {
            id: derive.runSignalTurnItem({ runId: RunId.make(runId), signal: "server-recovery" }),
            type: "system_notice",
            title,
          };
          const stop = { type: "run_interrupt_request", status: "completed", runId };
          h.endingItems.set(runId, (index === 2 ? [notice, stop] : [notice]) as never);
          if (index === 2) {
            h.restartBlocked.add(runId);
            yield* followThreads(
              Stream.make({ type: "turn-item.updated", threadId, payload: stop } as never),
            );
          } else {
            yield* h.bot.reconcile();
          }
          expect(yield* store.getTurn(botId)).toBeNull();
          expect((yield* store.recentChat(botId, 20)).at(-1)).toMatchObject({
            role: "event",
            event: {
              kind: "turn-ended",
              status: index === 2 ? "interrupted" : "cancelled",
              replied: index === 0,
              ...(reason === undefined ? {} : { reason }),
            },
          });
        }
      }),
    ),
  );

  it.effect("rechecks for Stop after the restart guard allows a failed run to settle", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        yield* h.sendAndDrain({ botId, text: "Start." });
        const { runId, threadId } = h.runs[0]!;
        h.runStatus.set(runId, "failed");
        const atGuard = yield* Deferred.make<void>();
        const stopped = yield* Deferred.make<void>();
        h.checkRestart = () =>
          Deferred.succeed(atGuard, undefined).pipe(
            Effect.andThen(Deferred.await(stopped)),
            Effect.as(false),
          );
        const settling = yield* h.bot
          .reconcileActiveTurn(botId, threadId)
          .pipe(Effect.forkIn(h.deliveryScope));
        yield* Deferred.await(atGuard);
        h.endingItems.set(runId, [
          { type: "run_interrupt_request", status: "completed", runId },
        ] as never);
        yield* Deferred.succeed(stopped, undefined);
        yield* Fiber.join(settling);
        const store = h.runtime.existingStore()!;
        expect(yield* store.getTurn(botId)).toBeNull();
        expect((yield* store.recentChat(botId, 20)).at(-1)).toMatchObject({
          role: "event",
          text: "Turn interrupted",
          event: { kind: "turn-ended", status: "interrupted" },
        });
      }),
    ),
  );

  it.effect(
    "recovers from transient reads during the restart wait and releases its registration",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          yield* h.sendAndDrain({ botId, text: "Start." });
          const { runId, threadId } = h.runs[0]!;
          h.runStatus.set(runId, "failed");
          const inWait = yield* Deferred.make<void>();
          let checks = 0;
          h.checkRestart = () =>
            Effect.suspend(() => {
              checks++;
              if (checks === 1) return Effect.succeed(true);
              return Deferred.succeed(inWait, undefined).pipe(
                Effect.andThen(
                  Effect.fail(
                    new OrchestratorProjectionError({
                      threadId: ThreadId.make(threadId),
                      cause: "Transient read",
                    }),
                  ),
                ),
              );
            });
          yield* h.bot.reconcileActiveTurn(botId, threadId);
          const waiting = h.runtime.continuationWaits.get(botId)!;
          yield* Deferred.await(inWait);
          h.unavailableThreadRecords.add(threadId);
          yield* TestClock.adjust("250 millis");
          yield* Fiber.join(waiting.fiber);
          const retry = h.runtime.continuationWaits.get(botId)!;
          expect(retry).toBeDefined();
          expect(retry).not.toBe(waiting);
          const store = h.runtime.existingStore()!;
          expect((yield* store.getTurn(botId))?.runId).toBe(runId);
          h.unavailableThreadRecords.delete(threadId);
          h.checkRestart = () => Effect.succeed(false);
          yield* TestClock.adjust("500 millis");
          yield* Fiber.join(retry.fiber);
          expect(h.runtime.continuationWaits.has(botId)).toBe(false);
          expect(yield* store.getTurn(botId)).toBeNull();
          expect((yield* store.recentChat(botId, 20)).at(-1)).toMatchObject({
            role: "error",
            text: "Turn failed",
          });
        }),
      ),
  );

  it.effect(
    "waits in the failed start gap and settles once after the retry succeeds or expires",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          for (const [index, outcome] of ["completed", "exhausted"].entries()) {
            yield* h.sendAndDrain({ botId, text: outcome });
            const { runId, threadId } = h.runs[index]!;
            const failed = `failed-start-${index}`;
            h.restartSources.set(failed, runId);
            h.runStatus.set(runId, "cancelled");
            h.runStatus.set(failed, "failed");
            h.restartBlocked.add(failed);
            const checked = yield* Deferred.make<void>();
            h.restartChecks.set(failed, checked);
            yield* h.bot.reconcile();
            yield* Deferred.await(checked);
            const gap = h.runtime.continuationWaits.get(botId);
            expect(gap?.runId).toBe(failed);
            expect((yield* store.recentChat(botId, 20)).at(-1)?.role).toBe("user");
            expect(h.runs).toHaveLength(index + 1);
            if (outcome === "completed") {
              const retry = yield* Deferred.make<void>();
              h.restartOutbox.set(failed, retry);
              yield* TestClock.adjust("250 millis");
              yield* Fiber.join(gap!.fiber);
              const waiting = h.runtime.continuationWaits.get(botId);
              expect(waiting?.runId).toBe(failed);
              const successor = `retry-${index}`;
              h.restartSources.set(successor, failed);
              h.runStatus.set(successor, "completed");
              h.replies.set(successor, "Retry succeeded.");
              h.restartBlocked.delete(failed);
              h.restartOutbox.delete(failed);
              yield* Deferred.succeed(retry, undefined);
              yield* Fiber.join(waiting!.fiber);
              expect((yield* store.recentChat(botId, 20)).at(-1)).toMatchObject({
                role: "bot",
                text: "Retry succeeded.",
              });
            } else {
              h.restartBlocked.delete(failed);
              yield* TestClock.adjust("250 millis");
              yield* Fiber.join(gap!.fiber);
              expect((yield* store.recentChat(botId, 20)).at(-1)).toMatchObject({
                role: "error",
                event: { kind: "turn-ended", status: "failed" },
              });
            }
            yield* h.bot.reconcileActiveTurn(botId, threadId);
            expect(yield* store.getTurn(botId)).toBeNull();
            expect(h.runs).toHaveLength(index + 1);
          }
        }),
      ),
  );

  it.effect("replaces a pending outbox wait when the work-thread Stop cannot read the run", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        yield* h.sendAndDrain({ botId, text: "Start." });
        const { runId, threadId } = h.runs[0]!;
        const outbox = yield* Deferred.make<void>();
        const pendingChecked = yield* Deferred.make<void>();
        h.runStatus.set(runId, "cancelled");
        h.restartBlocked.add(runId);
        h.restartOutbox.set(runId, outbox);
        h.restartChecks.set(runId, pendingChecked);
        yield* h.bot.reconcileActiveTurn(botId, threadId);
        yield* Deferred.await(pendingChecked);
        const waiting = h.runtime.continuationWaits.get(botId);
        const stop = { type: "run_interrupt_request", status: "completed", runId };
        h.endingItems.set(runId, [stop] as never);
        h.unavailableThreadRecords.add(threadId);
        yield* followThreads(
          Stream.make({ type: "turn-item.updated", threadId, payload: stop } as never),
        );
        const retry = h.runtime.continuationWaits.get(botId);
        expect(retry?.kind).toBe("backoff");
        expect(retry).not.toBe(waiting);
        expect(yield* Deferred.isDone(outbox)).toBe(false);
        h.unavailableThreadRecords.delete(threadId);
        yield* TestClock.adjust("250 millis");
        yield* Fiber.join(retry!.fiber);
        const store = h.runtime.existingStore()!;
        expect(yield* store.getTurn(botId)).toBeNull();
        expect(yield* Deferred.isDone(outbox)).toBe(false);
        expect((yield* store.recentChat(botId, 20)).at(-1)).toMatchObject({
          role: "event",
          text: "Turn interrupted",
          event: { kind: "turn-ended", status: "interrupted" },
        });
      }),
    ),
  );

  it.effect("retries a getTurn failure after the outbox settles without another thread event", () =>
    Effect.gen(function* () {
      const database = yield* BotStore.make(":memory:");
      let failTurnRead = false;
      let failedReads = 0;
      const store: BotStore.BotStore["Service"] = {
        ...database,
        getTurn: (botId) =>
          Effect.suspend(() => {
            if (!failTurnRead) return database.getTurn(botId);
            failTurnRead = false;
            failedReads++;
            return Effect.fail(
              new BotStore.BotStoreError({
                operation: "getTurn",
                path: ":memory:",
                cause: "Transient read",
              }),
            );
          }),
      };
      yield* withHarness(
        (h) =>
          Effect.gen(function* () {
            const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
            yield* h.sendAndDrain({ botId, text: "Start." });
            const { runId, threadId } = h.runs[0]!;
            const outbox = yield* Deferred.make<void>();
            const pendingChecked = yield* Deferred.make<void>();
            h.runStatus.set(runId, "cancelled");
            h.restartBlocked.add(runId);
            h.restartOutbox.set(runId, outbox);
            h.restartChecks.set(runId, pendingChecked);
            yield* h.bot.reconcileActiveTurn(botId, threadId);
            yield* Deferred.await(pendingChecked);
            const waiting = h.runtime.continuationWaits.get(botId)!;
            failTurnRead = true;
            h.restartBlocked.delete(runId);
            h.restartOutbox.delete(runId);
            yield* Deferred.succeed(outbox, undefined);
            yield* Fiber.join(waiting.fiber);
            expect(failedReads).toBe(1);
            expect((yield* database.getTurn(botId))?.runId).toBe(runId);
            const retry = h.runtime.continuationWaits.get(botId);
            expect(retry?.kind).toBe("backoff");
            yield* TestClock.adjust("250 millis");
            yield* Fiber.join(retry!.fiber);
            expect(h.runtime.continuationWaits.has(botId)).toBe(false);
            expect(yield* database.getTurn(botId)).toBeNull();
            expect((yield* database.recentChat(botId, 20)).at(-1)).toMatchObject({
              role: "event",
              text: "Turn cancelled",
            });
          }),
        store,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("settles Stop with a postedRenderIds failure without repeating prior output", () =>
    Effect.gen(function* () {
      const database = yield* BotStore.make(":memory:");
      let failRenderRead = false;
      let failedReads = 0;
      const store: BotStore.BotStore["Service"] = {
        ...database,
        postedRenderIds: (botId, startedAt) =>
          Effect.suspend(() => {
            if (!failRenderRead) return database.postedRenderIds(botId, startedAt);
            failedReads++;
            return Effect.fail(
              new BotStore.BotStoreError({
                operation: "postedRenderIds",
                path: ":memory:",
                cause: "Transient read",
              }),
            );
          }),
      };
      yield* withHarness(
        (h) =>
          Effect.gen(function* () {
            const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
            yield* h.sendAndDrain({ botId, text: "Start." });
            const { runId, threadId } = h.runs[0]!;
            const page = { attachmentId: "previous-page", title: "Chart", height: 480 };
            h.pages.set(runId, [page, "Prior tool output"]);
            yield* h.bot.runTool({ bot: botId, argv: ["say", "Already replied."], stdin: "" });
            h.runStatus.set(runId, "cancelled");
            h.restartBlocked.add(runId);
            yield* h.bot.reconcileActiveTurn(botId, threadId);
            h.stopResult = { id: runId, status: "cancelled" };
            failRenderRead = true;
            expect(yield* h.bot.stopTurn({ botId })).toEqual({ stopped: true });
            expect(failedReads).toBe(1);
            expect(yield* store.getTurn(botId)).toBeNull();
            const chat = yield* store.recentChat(botId, 20);
            expect(chat.flatMap((message) => message.renders ?? [])).toEqual([page]);
            expect(chat.map((message) => message.text)).toEqual([
              "Start.",
              "Prior tool output",
              "Already replied.",
              "Turn interrupted",
            ]);
            expect(chat.at(-1)).toMatchObject({
              role: "event",
              event: {
                kind: "turn-ended",
                status: "interrupted",
                replied: true,
              },
            });
          }),
        store,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("cancels the continuation waiter on deletion before late thread events", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        yield* h.sendAndDrain({ botId, text: "Start." });
        const { runId, threadId } = h.runs[0]!;
        const store = h.runtime.existingStore()!;
        h.runStatus.set(runId, "cancelled");
        h.restartBlocked.add(runId);
        const outbox = yield* Deferred.make<void>();
        h.restartOutbox.set(runId, outbox);
        yield* h.bot.reconcile();
        const waiter = h.runtime.continuationWaits.get(botId);
        expect(waiter?.runId).toBe(runId);
        yield* h.bot.deleteBot({ botId });
        expect(h.runtime.continuationWaits.size).toBe(0);
        h.runStatus.set(runId, "completed");
        h.replies.set(runId, "Late result.");
        yield* Deferred.succeed(outbox, undefined);
        yield* Fiber.await(waiter!.fiber);
        yield* h.bot.reconcileActiveTurn(botId, threadId, runId);
        expect(yield* store.recentChat(botId, 20)).toEqual([]);
      }),
    ),
  );

  it.effect("finishes a turn whose run ended while the server was down, once", () =>
    Effect.gen(function* () {
      const store = yield* BotStore.make(":memory:");
      yield* store.createBot(
        { id: "bot_1", name: "Bot", modelSelection: MODEL as never, createdAt: "t0" },
        "auto",
      );
      yield* store.setWorkThread("bot_1", "thread-1", SCRATCH);
      yield* store.addChat({ id: "m1", botId: "bot_1", role: "user", text: "Hi", createdAt: "t1" });
      yield* store.startTurn(
        { botId: "bot_1", runId: "run-down", threadId: "thread-1", startedAt: "t1" },
        ["m1"],
        [],
      );
      yield* withHarness(
        (h) =>
          Effect.gen(function* () {
            h.runStatus.set("run-down", "completed");
            h.replies.set("run-down", "Hello.");
            yield* h.bot.reconcile();
            // The event for the same run, arriving late, posts nothing more.
            yield* h.bot.finishRun("bot_1", "run-down", "completed");
            expect(yield* chatOf(h, "bot_1")).toEqual([
              ["user", "Hi"],
              ["bot", "Hello."],
            ]);
            expect(h.runs).toHaveLength(0);
          }),
        store,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "fires a routine missed while down once, saying it is late, then sets the next time",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          const id = yield* store.addRoutine(botId, {
            title: "PR check",
            prompt: "Check open PRs.",
            schedule: { type: "daily", time: "09:00" },
            // Missed on three mornings while the server was down.
            nextDueAt: new Date(2026, 10, 20, 9, 0).toISOString(),
          });
          yield* h.bot.fireDueRoutines(DateTime.makeZonedUnsafe(new Date(2026, 10, 23, 11, 40)));
          expect(h.runs).toHaveLength(1);
          expect(h.packets[0]).toContain(
            'Routine 1 "PR check" is due. It was due at 09:00 and starts late, at 11:40.',
          );
          expect(h.packets[0]?.split("Check open PRs.")).toHaveLength(2);
          expect(
            yield* h.bot.runTool({ bot: botId, argv: ["routine", "list"], stdin: "" }),
          ).toContain("Check open PRs.");
          expect(
            (yield* store.listRoutines(botId)).find((routine) => routine.id === id)?.nextDueAt,
          ).toBe(new Date(2026, 10, 24, 9, 0).toISOString());
          // A turn with nothing worth telling ends with NO_REPLY; the chat still shows it ran.
          yield* endRun(h, botId, 0, Bots.NO_REPLY);
          expect(yield* chatOf(h, botId)).toEqual([
            ["event", 'Routine "PR check" triggered'],
            ["event", "Nothing new to report"],
          ]);
          // Neither line is unread or the chat preview.
          expect(yield* store.unseenCount(botId)).toBe(0);
          expect((yield* h.bot.listBots()).bots[0]?.lastMessage).toBeNull();
        }),
      ),
  );

  it.effect("adds, edits, displays and fires cron routines through the bot workspace", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const tool = (...argv: string[]) => h.bot.runTool({ bot: botId, argv, stdin: "" });
        for (const argv of [
          ["routine", "--help"],
          ["help", "routine"],
        ]) {
          expect(yield* tool(...argv)).toContain('--cron "<5-field>"');
        }
        for (const [args, error] of [
          [["--crno", "0 8 * * *"], "has no --crno flag"],
          [["--context", "plan"], "has no --context flag"],
          [["--cron", "--title", "oops"], "Give --cron a value"],
          [["--daily", "--title", "oops"], "Give --daily a value"],
          [["--cron", "--", "prompt"], "Give --cron a value"],
          [["--cron", "0 8 * * *", "--cron=0 9 * * *"], "Give --cron only once"],
          [["--title", "First", "--title=Second", "--every", "5"], "Give --title only once"],
        ] as const) {
          expect((yield* httpFailure(tool("routine", "add", ...args))).detail).toContain(error);
        }
        expect(yield* store.listRoutines(botId)).toEqual([]);
        const now = DateTime.makeZonedUnsafe("2026-12-18T10:00:00Z");
        yield* TestClock.setTime(DateTime.toEpochMillis(now));
        const brokenId = yield* store.addRoutine(botId, {
          title: "Broken",
          prompt: "Legacy prompt.",
          schedule: { type: "cron", expression: "0 0 31 2 *" },
          nextDueAt: "2026-12-18T10:05:00.000Z",
        });
        for (const command of ["add", "edit"]) {
          expect(yield* tool("routine", command, "--help")).toContain('--cron "<5-field>"');
        }
        expect(
          yield* tool(
            "routine",
            "add",
            "--title",
            "PR check",
            "--cron",
            " */5  * * * * ",
            "Check PRs.",
          ),
        ).toContain("added: cron */5 * * * *.");
        const check = (yield* store.listRoutines(botId)).find(({ title }) => title === "PR check")!;
        const id = String(check.id);
        expect(check).toMatchObject({
          schedule: { type: "cron", expression: "*/5 * * * *" },
          nextDueAt: "2026-12-18T10:05:00.000Z",
        });
        expect(
          (yield* httpFailure(tool("routine", "edit", id, "--weekdays", "1-5"))).detail,
        ).toContain("--weekdays with --daily");
        expect(
          (yield* httpFailure(
            tool("routine", "edit", id, "--daily", "09:00", "--cron", "*/5 * * * *"),
          )).detail,
        ).toContain("only one");
        expect(
          (yield* store.listRoutines(botId)).find((routine) => routine.id === check.id),
        ).toEqual(check);

        expect(
          (yield* httpFailure(tool("routine", "edit", id, "--crno", "0 8 * * *"))).detail,
        ).toContain("has no --crno flag");
        expect(
          (yield* store.listRoutines(botId)).find((routine) => routine.id === check.id),
        ).toEqual(check);
        yield* tool("routine", "edit", id, "--", "--literal prompt");
        expect(
          (yield* store.listRoutines(botId)).find((routine) => routine.id === check.id)?.prompt,
        ).toBe("--literal prompt");
        yield* h.bot.runTool({
          bot: botId,
          argv: ["routine", "edit", id, "-"],
          stdin: "--stdin prompt",
        });
        expect(
          (yield* store.listRoutines(botId)).find((routine) => routine.id === check.id)?.prompt,
        ).toBe("--stdin prompt");
        yield* tool("routine", "edit", id, check.prompt);
        yield* tool("routine", "edit", id, "--every", "10");
        expect(yield* tool("routine", "list")).toContain(`${id}: every 10 min`);
        yield* tool("routine", "edit", id, "--daily", "09:00", "--weekdays", "1-5");
        expect(yield* tool("routine", "list")).toContain(`${id}: Mon,Tue,Wed,Thu,Fri 09:00`);
        yield* tool("routine", "edit", id, "--cron=*/5 * * * *");
        expect(yield* tool("routine", "list")).toContain(`${id}: cron */5 * * * *`);

        const due = DateTime.add(now, { minutes: 5 });
        yield* h.bot.fireDueRoutines(due);
        const routines = yield* store.listRoutines(botId);
        expect(routines.find((routine) => routine.id === brokenId)?.nextDueAt).toBeNull();
        expect(routines.find((routine) => routine.id === check.id)?.nextDueAt).toBe(
          "2026-12-18T10:10:00.000Z",
        );
        expect(h.packets.join("\n")).toContain(`${id}: cron */5 * * * * "PR check"`);
        expect(
          (yield* chatOf(h, botId)).filter(
            ([, message]) => message === 'Routine "PR check" triggered',
          ),
        ).toHaveLength(1);
      }),
    ),
  );

  it.effect("isolates a routine wake and leaves unrelated events for the next user turn", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const routineId = yield* store.addRoutine(botId, {
          title: "PR check",
          prompt: "Check open PRs.",
          schedule: { type: "daily", time: "09:00" },
          nextDueAt: null,
        });
        yield* store.addItem(
          botId,
          { title: "Old investigation", note: "" },
          "1900-01-01T00:00:00.000Z",
        );
        yield* h.bot.setPaused({ botId, paused: true });
        yield* store.enqueue(botId, "An unrelated worker completed", false, "t0");
        yield* h.bot.runRoutineNow({ botId, routineId });
        const [unrelated, trigger] = yield* store.queued(botId);
        yield* store.enqueue(botId, "Earlier firing result", false, "t0", {
          messageId: "earlier-firing",
          routineId,
        });
        yield* store.enqueue(botId, "Current firing result", false, "t0", {
          messageId: trigger!.routineMessageId!,
          routineId,
        });
        const earlier = (yield* store.queued(botId))[2]!;
        yield* h.bot.setPaused({ botId, paused: false });
        expect(h.packets[0]).toContain(
          'The user ran routine 1 "PR check" by hand: run it now, even if it already ran today. Check open PRs.',
        );
        expect(h.packets[0]).toContain("Current firing result");
        expect(h.packets[0]).not.toContain("An unrelated worker completed");
        expect(h.packets[0]).not.toContain("Earlier firing result");
        expect(h.packets[0]).not.toContain("## Stale");
        expect(yield* store.getBot(botId)).toMatchObject({
          turnsToday: 1,
          staleNoticedDay: null,
        });
        expect(yield* store.queued(botId)).toEqual([unrelated, earlier]);
        expect(yield* chatOf(h, botId)).toEqual([["event", 'Routine "PR check" run by hand']]);
        yield* endRun(h, botId, 0, "Two PRs wait for review.");
        expect(yield* chatOf(h, botId)).toEqual([
          ["event", 'Routine "PR check" run by hand'],
          ["bot", "Two PRs wait for review."],
        ]);
        expect(yield* store.queued(botId)).toEqual([unrelated, earlier]);
        yield* h.sendAndDrain({ botId, text: "What else happened?" });
        expect(h.packets[1]).toContain("An unrelated worker completed");
        expect(h.packets[1]).toContain("Earlier firing result");
        expect(h.packets[1]).toContain("## Stale");
        expect(yield* store.queued(botId)).toEqual([]);
        const counted = (yield* store.getBot(botId))!;
        expect(counted.staleNoticedDay).toBe(counted.lastTurnDay);
        yield* endRun(h, botId, 1, "The worker completed.");
        yield* h.sendAndDrain({ botId, text: "Thanks." });
        expect(h.packets[2]).not.toContain("## Stale");
      }),
    ),
  );

  it.effect(
    "delivers passive worker results to the next matching routine without moving workers",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          h.projects.push({ id: "p1", title: "Repo", workspaceRoot: "/repo" });
          const store = h.runtime.existingStore()!;
          const addRoutine = (title: string) =>
            store.addRoutine(botId, {
              title,
              prompt: title,
              schedule: { type: "every", minutes: 5 },
              nextDueAt: null,
            });
          const routineId = yield* addRoutine("Digest");
          const otherId = yield* addRoutine("Sweep");
          const itemId = yield* store.addItem(botId, { title: "Investigation", note: "" }, "t0");

          yield* h.bot.runRoutineNow({ botId, routineId });
          const firing = (yield* store.chatPage(botId, 10)).chat[0]!;
          const start = (destination: string, prompt: string) =>
            h.bot.runTool({
              bot: botId,
              argv: ["thread", "start", "--project=Repo", destination, "--follow=routine", prompt],
              stdin: "",
            });
          yield* start(`--routine=${routineId}`, "Digest worker");
          const routineWorker = h.runs.at(-1)!;
          yield* start(`--item=${itemId}`, "Item worker");
          const itemWorker = h.runs.at(-1)!;
          yield* endRun(h, botId, 0, null);

          const packetsBeforeCompletion = h.packets.length;
          const publish = vi.spyOn(h.runtime, "publish");
          for (const [worker, reply] of [
            [routineWorker, "Routine-only result"],
            [itemWorker, "Item result"],
          ] as const) {
            h.replies.set(worker.runId, reply);
            h.shells.set(worker.threadId, {
              latestRunId: worker.runId,
              title: reply,
              status: "completed",
            });
            yield* followThreads(
              Stream.make({
                type: "run.updated",
                threadId: worker.threadId,
                payload: { id: worker.runId, status: "completed" },
              } as never),
            );
          }
          expect(publish).toHaveBeenCalledWith(botId, undefined);
          expect(h.packets).toHaveLength(packetsBeforeCompletion);
          expect((yield* store.queued(botId)).map((event) => event.passiveRoutineId)).toEqual([
            routineId,
            null,
          ]);

          yield* h.bot.runRoutineNow({ botId, routineId: otherId });
          expect(h.packets.at(-1)).toContain("> Item result");
          expect(h.packets.at(-1)).not.toContain("> Routine-only result");
          yield* h.bot.finishRun(botId, h.runs.at(-1)!.runId, "completed");
          yield* h.bot.runRoutineNow({ botId, routineId });
          expect(h.packets.at(-1)).toContain("> Routine-only result");
          h.replies.set(h.runs.at(-1)!.runId, "Report using the earlier result.");
          yield* h.bot.finishRun(botId, h.runs.at(-1)!.runId, "completed");
          const grouped = groupBotChat((yield* store.chatPage(botId, 20)).chat);
          expect(
            grouped.find((row) => row.kind === "routine" && row.id === firing.id),
          ).toMatchObject({
            workers: [
              { threadId: routineWorker.threadId, runId: routineWorker.runId, status: "completed" },
            ],
          });
          expect(grouped.at(-1)).toMatchObject({
            kind: "routine",
            reports: [{ text: "Report using the earlier result." }],
          });
          expect(grouped.at(-1)).not.toHaveProperty("workers.0");
        }),
      ),
  );

  it.effect(
    "claims only the event batch sent to the model, with waking events first in selection",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          for (let index = 0; index < 31; index++) {
            yield* store.enqueue(botId, `Passive completion [${index}]`, false, "t0");
          }
          yield* store.enqueue(botId, "Wake for an item update", true, "t0");
          const queued = yield* store.queued(botId);
          yield* h.sendAndDrain({ botId, text: "What's new?" });
          const packet = h.packets[0]!;
          for (const event of [...queued.slice(0, 29), queued[31]!]) {
            expect(packet).toContain(event.text);
          }
          expect(packet.indexOf(queued[28]!.text)).toBeLessThan(packet.indexOf(queued[31]!.text));
          for (const event of queued.slice(29, 31)) {
            expect(packet).not.toContain(event.text);
          }
          expect(yield* store.queued(botId)).toEqual(queued.slice(29, 31));
          yield* endRun(h, botId, 0, "Here's the update.");
          yield* h.sendAndDrain({ botId, text: "Anything else?" });
          expect(h.packets[1]).toContain(queued[29]!.text);
          expect(h.packets[1]).toContain(queued[30]!.text);
          expect(yield* store.queued(botId)).toEqual([]);
        }),
      ),
  );

  it.effect(
    "caps profile workers after deduplication and deletion while keeping the packet workspace small",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          const routineId = yield* store.addRoutine(botId, {
            title: "Digest",
            prompt: "Summarize updates",
            schedule: { type: "every", minutes: 5 },
            nextDueAt: "2026-12-18T10:05:00.000Z",
          });
          yield* h.bot.setPaused({ botId, paused: true });
          const at = "2026-12-18T10:00:00.000Z";
          const worker = (index: number, second: number) => ({
            threadId: `worker-${index}`,
            runId: `run-${second}`,
            status: "completed",
            title: `Worker ${index}`,
            updatedAt: `2026-12-18T10:00:0${second}.000Z`,
          });
          yield* store.addChat({
            id: "firing",
            botId,
            role: "event",
            text: 'Routine "Digest" triggered',
            createdAt: at,
            event: {
              kind: "routine",
              routineId,
              workers: [
                ...Array.from({ length: 7 }, (_, index) => worker(index, index)),
                worker(2, 7),
              ],
            },
          });
          for (let index = 0; index < 7; index++) {
            const ref = worker(index, index);
            h.shells.set(ref.threadId, {
              title: ref.title,
              latestRunId: ref.runId,
              status: "completed",
              ...(index === 6 ? { deletedAt: DateTime.makeUnsafe(0) } : {}),
            });
          }
          const profile = yield* h.bot.readProfile(new URLSearchParams({ botId }));
          expect(profile.routines).toMatchObject([
            {
              id: routineId,
              recentWorkers: [2, 5, 4, 3, 1].map((index) => ({ threadId: `worker-${index}` })),
            },
          ]);
          const reused = worker(0, 0);
          yield* store.addThread({
            botId,
            routineId,
            threadId: reused.threadId,
            itemId: null,
            projectId: "project",
            follow: "routine",
            createdAt: at,
          });
          const reusedAt = "2026-12-18T10:00:10.000Z";
          yield* store.updateThread(
            reused.threadId,
            {
              lastRunKey: "run-new:running",
              status: "running",
            },
            reusedAt,
          );
          h.shells.set(reused.threadId, {
            latestRunId: "run-new",
            status: "running",
            title: "Reused worker",
            latestRunStartedAt: DateTime.makeUnsafe(reusedAt),
          });
          const reusedProfile = yield* h.bot.readProfile(new URLSearchParams({ botId }));
          expect(reusedProfile.routines).toMatchObject([
            {
              recentWorkers: [
                {
                  threadId: reused.threadId,
                  runId: "run-new",
                  status: "running",
                  updatedAt: reusedAt,
                },
                ...[2, 5, 4, 3].map((index) => ({ threadId: `worker-${index}` })),
              ],
            },
          ]);
          const historical = yield* h.bot.readChatPage(
            new URLSearchParams({ botId, aroundMessageId: "firing" }),
          );
          expect(historical.targetMessage).toMatchObject({
            event: { workers: expect.arrayContaining([{ ...reused, title: "Reused worker" }]) },
          });
          expect((yield* h.bot.readWorkspace(botId, false)).routines).toEqual(
            yield* store.listRoutines(botId),
          );
          yield* h.bot.runRoutineNow({ botId, routineId });
          expect((yield* store.listRoutines(botId))[0]?.nextDueAt).toBe("2026-12-18T10:05:00.000Z");
          expect((yield* store.chatPage(botId, 10)).chat.at(-1)?.event).toMatchObject({
            kind: "routine",
            routineId,
          });
        }),
      ),
  );

  it.effect("removes a routine the user deletes, and only that bot's", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const { botId: otherId } = yield* h.bot.createBot({ name: "Other", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const routine = {
          title: "PR check",
          prompt: "Check open PRs.",
          schedule: { type: "daily", time: "09:00" },
          nextDueAt: null,
        } as const;
        const dropped = yield* store.addRoutine(botId, routine);
        const other = yield* store.addRoutine(otherId, routine);

        const wrongBot = yield* httpFailure(h.bot.removeRoutine({ botId, routineId: other }));
        expect(wrongBot.status).toBe(404);
        yield* h.bot.removeRoutine({ botId, routineId: dropped });
        expect(yield* store.listRoutines(botId)).toEqual([]);
        expect((yield* store.listRoutines(otherId)).map((entry) => entry.id)).toEqual([other]);

        const missing = yield* httpFailure(h.bot.removeRoutine({ botId, routineId: dropped }));
        expect(missing.status).toBe(404);
      }),
    ),
  );

  it.effect("attributes queued routine titles and reports to the run that consumed them", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const addRoutine = (title: string) =>
          store.addRoutine(botId, {
            title,
            prompt: title,
            schedule: { type: "daily", time: "09:00" },
            nextDueAt: null,
          });
        const first = yield* addRoutine("First");
        const second = yield* addRoutine("Second");
        const fire = (routineId: number) => h.bot.runRoutineNow({ botId, routineId });
        yield* h.sendAndDrain({ botId, text: "Question for A" });
        yield* fire(first);
        yield* fire(second);
        const pending = (yield* store.chatPage(botId, 25)).chat;
        expect(
          pending.filter((line) => line.event?.kind === "routine").map((line) => line.turnRunId),
        ).toEqual([null, null]);

        yield* endRun(h, botId, 0, "Answer from A");
        const { runId: firstRun } = h.runs[0]!;
        const { runId: routineRun } = h.runs[1]!;
        expect((yield* store.chatPage(botId, 25)).chat).toMatchObject([
          { text: "Question for A", turnRunId: firstRun },
          { text: 'Routine "First" run by hand', turnRunId: routineRun },
          { text: 'Routine "Second" run by hand', turnRunId: routineRun },
          { text: "Answer from A", turnRunId: firstRun, turnAnswersUser: true },
        ]);
        yield* h.bot.runTool({
          bot: botId,
          argv: ["say", "Progress from the routines"],
          stdin: "",
        });
        yield* endRun(h, botId, 1, Bots.NO_REPLY);
        const chat = (yield* store.chatPage(botId, 25)).chat;
        expect(chat.at(-1)).toMatchObject({
          text: "Progress from the routines",
          turnRunId: routineRun,
        });
        expect(groupBotChat(chat)).toMatchObject([
          { kind: "message", message: { text: "Question for A" } },
          { kind: "routine", title: "First", reports: [] },
          {
            kind: "routine",
            title: "Second",
            quiet: false,
            reports: [{ text: "Progress from the routines" }],
          },
          { kind: "message", message: { text: "Answer from A" } },
        ]);

        yield* h.bot.setPaused({ botId, paused: true });
        yield* fire(first);
        yield* fire(second);
        yield* h.bot.setPaused({ botId, paused: false });
        yield* endRun(h, botId, 2, Bots.NO_REPLY);
        expect(groupBotChat((yield* store.chatPage(botId, 25)).chat).slice(-2)).toMatchObject([
          { kind: "routine", title: "First", quiet: true, reports: [] },
          { kind: "routine", title: "Second", quiet: true, reports: [] },
        ]);
      }),
    ),
  );

  it.effect(
    "merges replies and quiet completion from routine-linked child thread wakeups into the originating routine card",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          h.projects.push({ id: "p1", title: "Repo", workspaceRoot: "/repo" });
          const store = h.runtime.existingStore()!;
          const addRoutine = (title: string) =>
            store.addRoutine(botId, {
              title,
              prompt: title,
              schedule: { type: "daily", time: "09:00" },
              nextDueAt: null,
            });
          const digest = yield* addRoutine("Daily digest");
          const sweep = yield* addRoutine("Quiet sweep");
          const tool = (...argv: string[]) => h.bot.runTool({ bot: botId, argv, stdin: "" });
          const endWorker = (
            threadId: string,
            runId: string,
            reply: string,
            status = "completed",
          ) =>
            Effect.gen(function* () {
              h.replies.set(runId, reply);
              h.shells.set(threadId, { latestRunId: runId, title: "Worker", status });
              yield* followThreads(
                Stream.make({
                  type: "run.updated",
                  threadId,
                  payload: { id: runId, status },
                } as never),
              );
            });

          // Fire two routines in one turn: Digest spawns a --routine --follow now child thread,
          // while Sweep does nothing and closes quiet immediately.
          yield* h.bot.setPaused({ botId, paused: true });
          yield* h.bot.runRoutineNow({ botId, routineId: digest });
          yield* h.bot.runRoutineNow({ botId, routineId: sweep });
          yield* h.bot.setPaused({ botId, paused: false });
          const run1 = h.runs.at(-1)!.runId;
          yield* tool(
            "thread",
            "start",
            "--project=Repo",
            `--routine=${digest}`,
            "--follow=now",
            "Fetch articles",
          );
          const worker1 = h.runs.at(-1)!;
          yield* h.bot.finishRun(botId, run1, "completed");
          // Digest must not be marked quiet while its child thread is running; Sweep is quiet.
          const afterRun1 = (yield* store.chatPage(botId, 25)).chat;
          const digestEventId = afterRun1.find(
            (line) => line.text === 'Routine "Daily digest" run by hand',
          )!.id;
          expect(yield* store.getThread(worker1.threadId)).toMatchObject({
            routineId: digest,
            routineMessageId: digestEventId,
          });
          expect(
            (yield* h.bot.readChatPage(
              new URLSearchParams({ botId, aroundMessageId: digestEventId }),
            )).targetMessage,
          ).toMatchObject({
            event: { routineId: digest, workers: [{ threadId: worker1.threadId }] },
          });
          expect(groupBotChat(afterRun1, "last")).toMatchObject([
            {
              kind: "routine",
              id: digestEventId,
              title: "Daily digest",
              quiet: false,
              reports: [],
            },
            { kind: "routine", title: "Quiet sweep", quiet: true, reports: [] },
          ]);

          // An interleaved user exchange stays outside the routine card.
          yield* h.sendAndDrain({ botId, text: "How is disk?" });
          const userRun = h.runs.at(-1)!.runId;
          h.replies.set(userRun, "Disk is 40% used.");
          yield* h.bot.finishRun(botId, userRun, "completed");

          // Worker finishes -> wakes bot in a new turn -> bot posts digest via final reply.
          yield* endWorker(worker1.threadId, worker1.runId, "## Report\n5 articles ready.");
          const run2 = h.runs.at(-1)!.runId;
          expect(run2).not.toBe(run1);
          h.replies.set(run2, "Today's 5 articles are ready.");
          yield* h.bot.finishRun(botId, run2, "completed");
          const afterRun2 = (yield* store.chatPage(botId, 25)).chat;
          expect(afterRun2.at(-1)).toMatchObject({
            role: "bot",
            text: "Today's 5 articles are ready.",
            turnRunId: run2,
            routineMessageId: digestEventId,
          });
          expect(groupBotChat(afterRun2, "last")).toMatchObject([
            {
              kind: "routine",
              id: digestEventId,
              title: "Daily digest",
              quiet: false,
              reports: [{ text: "Today's 5 articles are ready." }],
            },
            { kind: "routine", title: "Quiet sweep", quiet: true, reports: [] },
            { kind: "message", message: { role: "user", text: "How is disk?" } },
            { kind: "message", message: { role: "bot", text: "Disk is 40% used." } },
          ]);

          const workerShell = h.shells.get(worker1.threadId)!;
          h.shells.set(worker1.threadId, { ...workerShell, archived: true });
          const readFiring = () =>
            h.bot.readChatPage(new URLSearchParams({ botId, aroundMessageId: digestEventId }));
          expect((yield* readFiring()).targetMessage).toMatchObject({
            event: {
              workers: [
                {
                  threadId: worker1.threadId,
                  runId: worker1.runId,
                  status: "completed",
                  title: "Worker",
                },
              ],
            },
          });
          h.shells.set(worker1.threadId, { ...workerShell, deletedAt: DateTime.makeUnsafe(0) });
          expect((yield* readFiring()).targetMessage).toMatchObject({ event: { workers: [] } });
          h.shells.set(worker1.threadId, workerShell);

          // Second firing of Digest chains via `thread send`, then ends with NO_REPLY -> marks quiet.
          yield* h.bot.runRoutineNow({ botId, routineId: digest });
          const run3 = h.runs.at(-1)!.runId;
          const publish = vi.spyOn(h.runtime, "publish");
          yield* tool("thread", "send", worker1.threadId, "Check again");
          expect(publish).toHaveBeenCalledWith(botId);
          const worker1FollowUp = h.runs.at(-1)!;
          yield* h.bot.finishRun(botId, run3, "completed");
          const afterRun3 = (yield* store.chatPage(botId, 25)).chat;
          const digestEvent2Id = afterRun3.findLast(
            (line) => line.text === 'Routine "Daily digest" run by hand',
          )!.id;
          expect(yield* store.getThread(worker1.threadId)).toMatchObject({
            routineMessageId: digestEvent2Id,
            status: "running",
          });
          expect(groupBotChat(afterRun3, "last").at(-1)).toMatchObject({
            kind: "routine",
            id: digestEvent2Id,
            quiet: false,
            reports: [],
          });
          yield* endWorker(worker1.threadId, worker1FollowUp.runId, "## Report\nNothing new.");
          const run4 = h.runs.at(-1)!.runId;
          h.replies.set(run4, Bots.NO_REPLY);
          yield* h.bot.finishRun(botId, run4, "completed");
          expect(
            groupBotChat((yield* store.chatPage(botId, 25)).chat, "last").at(-1),
          ).toMatchObject({
            kind: "routine",
            id: digestEvent2Id,
            title: "Daily digest",
            quiet: true,
            reports: [],
          });

          // A user-initiated `thread send` on the routine thread detaches it from old routine cards.
          yield* h.sendAndDrain({ botId, text: "Ask worker one more thing" });
          const userSendRun = h.runs.at(-1)!.runId;
          yield* tool("thread", "send", worker1.threadId, "Ad-hoc user check");
          const worker1AdHoc = h.runs.at(-1)!;
          h.replies.set(userSendRun, Bots.NO_REPLY);
          yield* h.bot.finishRun(botId, userSendRun, "completed");
          expect(yield* store.getThread(worker1.threadId)).toMatchObject({
            routineMessageId: null,
          });
          yield* endWorker(worker1.threadId, worker1AdHoc.runId, "## Report\nAd-hoc result.");
          const adHocWakeRun = h.runs.at(-1)!.runId;
          h.replies.set(adHocWakeRun, "Ad-hoc check finished.");
          yield* h.bot.finishRun(botId, adHocWakeRun, "completed");
          const finalChat = (yield* store.chatPage(botId, 50)).chat;
          expect(finalChat.at(-1)).toMatchObject({
            role: "bot",
            text: "Ad-hoc check finished.",
            turnRunId: adHocWakeRun,
          });
          expect(finalChat.at(-1)?.routineMessageId).toBeUndefined();
          expect(groupBotChat(finalChat, "last").at(-1)).toMatchObject({
            kind: "message",
            message: { text: "Ad-hoc check finished." },
          });
        }),
      ),
  );

  it.effect(
    "keeps a routine thread wakeup reply in main chat when mixed with an unrelated waking event or user message",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          h.projects.push({ id: "p1", title: "Repo", workspaceRoot: "/repo" });
          const store = h.runtime.existingStore()!;
          const digest = yield* store.addRoutine(botId, {
            title: "Daily digest",
            prompt: "Digest",
            schedule: { type: "daily", time: "09:00" },
            nextDueAt: null,
          });
          const itemId = yield* store.addItem(botId, { title: "Fix bug", note: "" }, "t0");
          const tool = (...argv: string[]) => h.bot.runTool({ bot: botId, argv, stdin: "" });

          yield* h.bot.runRoutineNow({ botId, routineId: digest });
          const run1 = h.runs.at(-1)!.runId;
          yield* tool(
            "thread",
            "start",
            "--project=Repo",
            `--routine=${digest}`,
            "--follow=now",
            "Fetch digest",
          );
          const routineWorker = h.runs.at(-1)!;
          yield* tool(
            "thread",
            "start",
            "--project=Repo",
            `--item=${itemId}`,
            "--follow=now",
            "Fix bug",
          );
          const itemWorker = h.runs.at(-1)!;
          yield* h.bot.finishRun(botId, run1, "completed");

          // Pause so both the routine thread and the unrelated item thread wake the same turn,
          // along with a fresh routine trigger in the same turn (R1).
          yield* h.bot.setPaused({ botId, paused: true });
          const otherRoutine = yield* store.addRoutine(botId, {
            title: "Other routine",
            prompt: "Other",
            schedule: { type: "daily", time: "10:00" },
            nextDueAt: null,
          });
          yield* h.bot.runRoutineNow({ botId, routineId: otherRoutine });
          for (const worker of [routineWorker, itemWorker]) {
            h.replies.set(worker.runId, "## Report\nDone.");
            h.shells.set(worker.threadId, {
              latestRunId: worker.runId,
              title: "Worker",
              status: "completed",
            });
            yield* followThreads(
              Stream.make({
                type: "run.updated",
                threadId: worker.threadId,
                payload: { id: worker.runId, status: "completed" },
              } as never),
            );
          }
          yield* h.bot.setPaused({ botId, paused: false });
          const mixedRun = h.runs.at(-1)!.runId;
          yield* tool("say", "Interim mixed update.");
          h.replies.set(mixedRun, "Both digest and bug fix finished.");
          yield* h.bot.finishRun(botId, mixedRun, "completed");
          const chat = (yield* store.chatPage(botId, 25)).chat;
          expect(chat.slice(-2)).toMatchObject([
            { text: "Interim mixed update.", routineMessageId: null },
            { text: "Both digest and bug fix finished.", routineMessageId: null },
          ]);
          expect(groupBotChat(chat, "last")).toMatchObject([
            { kind: "routine", title: "Daily digest", quiet: false, reports: [] },
            { kind: "routine", title: "Other routine", quiet: false, reports: [] },
            { kind: "message", message: { text: "Interim mixed update." } },
            { kind: "message", message: { text: "Both digest and bug fix finished." } },
          ]);

          // A user message arriving with a routine wakeup also keeps the reply in main chat, and a
          // `thread send` during that user-mixed turn detaches the worker from the old routine (R3).
          yield* h.bot.runRoutineNow({ botId, routineId: digest });
          const run2 = h.runs.at(-1)!.runId;
          yield* tool(
            "thread",
            "start",
            "--project=Repo",
            `--routine=${digest}`,
            "--follow=now",
            "Digest 2",
          );
          const worker2 = h.runs.at(-1)!;
          yield* h.bot.finishRun(botId, run2, "completed");
          yield* h.bot.setPaused({ botId, paused: true });
          h.replies.set(worker2.runId, "## Report\nDigest 2 done.");
          h.shells.set(worker2.threadId, {
            latestRunId: worker2.runId,
            title: "Worker",
            status: "completed",
          });
          yield* followThreads(
            Stream.make({
              type: "run.updated",
              threadId: worker2.threadId,
              payload: { id: worker2.runId, status: "completed" },
            } as never),
          );
          yield* h.sendAndDrain({ botId, text: "Reuse that thread for an ad-hoc check" });
          yield* h.bot.setPaused({ botId, paused: false });
          const userMixedRun = h.runs.at(-1)!.runId;
          yield* tool("thread", "send", worker2.threadId, "Ad-hoc check");
          const adHocRun = h.runs.at(-1)!;
          h.replies.set(userMixedRun, "Sent your ad-hoc check.");
          yield* h.bot.finishRun(botId, userMixedRun, "completed");
          expect(yield* store.getThread(worker2.threadId)).toMatchObject({
            routineMessageId: null,
          });
          h.replies.set(adHocRun.runId, "## Report\nAd-hoc done.");
          h.shells.set(worker2.threadId, {
            latestRunId: adHocRun.runId,
            title: "Worker",
            status: "completed",
          });
          yield* followThreads(
            Stream.make({
              type: "run.updated",
              threadId: worker2.threadId,
              payload: { id: adHocRun.runId, status: "completed" },
            } as never),
          );
          const adHocWake = h.runs.at(-1)!.runId;
          h.replies.set(adHocWake, "Ad-hoc result ready.");
          yield* h.bot.finishRun(botId, adHocWake, "completed");
          const afterAdHoc = (yield* store.chatPage(botId, 50)).chat;
          expect(afterAdHoc.at(-1)?.routineMessageId).toBeUndefined();
          expect(groupBotChat(afterAdHoc, "last").at(-1)).toMatchObject({
            kind: "message",
            message: { text: "Ad-hoc result ready." },
          });
        }),
      ),
  );

  it.effect(
    "handles multi-routine wakeups, failed-event retries, queued --fresh sends, fast completion, and hand-back cleanly",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          h.projects.push({ id: "p1", title: "Repo", workspaceRoot: "/repo" });
          const store = h.runtime.existingStore()!;
          const addRoutine = (title: string) =>
            store.addRoutine(botId, {
              title,
              prompt: title,
              schedule: { type: "daily", time: "09:00" },
              nextDueAt: null,
            });
          const routineA = yield* addRoutine("Routine A");
          const routineB = yield* addRoutine("Routine B");
          const itemId = yield* store.addItem(botId, { title: "Item", note: "" }, "t0");
          const tool = (...argv: string[]) => h.bot.runTool({ bot: botId, argv, stdin: "" });
          const emitRun = (
            threadId: string,
            runId: string,
            status: string,
            reply?: string,
            continues?: string,
          ) =>
            Effect.gen(function* () {
              if (reply !== undefined) h.replies.set(runId, reply);
              h.shells.set(threadId, { latestRunId: runId, title: "Worker", status });
              yield* followThreads(
                Stream.make({
                  type: "run.updated",
                  threadId,
                  payload: { id: runId, status, restartContinuationOfRunId: continues },
                } as never),
              );
            });

          // R2: Two different routine wakeups consumed in the same turn stay in main chat rather
          // than shoving both reports into Routine B.
          yield* h.bot.runRoutineNow({ botId, routineId: routineA });
          const runA = h.runs.at(-1)!.runId;
          yield* tool(
            "thread",
            "start",
            "--project=Repo",
            `--routine=${routineA}`,
            "--follow=now",
            "Work A",
          );
          const workerA = h.runs.at(-1)!;
          yield* h.bot.finishRun(botId, runA, "completed");

          yield* h.bot.runRoutineNow({ botId, routineId: routineB });
          const runB = h.runs.at(-1)!.runId;
          yield* tool(
            "thread",
            "start",
            "--project=Repo",
            `--routine=${routineB}`,
            "--follow=now",
            "Work B",
          );
          const workerB = h.runs.at(-1)!;
          yield* h.bot.finishRun(botId, runB, "completed");

          yield* h.bot.setPaused({ botId, paused: true });
          yield* emitRun(workerA.threadId, workerA.runId, "completed", "## Report\nA done.");
          yield* emitRun(workerB.threadId, workerB.runId, "completed", "## Report\nB done.");
          yield* h.bot.setPaused({ botId, paused: false });
          const combinedRun = h.runs.at(-1)!.runId;
          h.replies.set(combinedRun, "A and B both finished.");
          yield* h.bot.finishRun(botId, combinedRun, "completed");
          const afterCombined = (yield* store.chatPage(botId, 25)).chat;
          expect(afterCombined.at(-1)).toMatchObject({
            text: "A and B both finished.",
            routineMessageId: null,
          });
          expect(groupBotChat(afterCombined, "last")).toMatchObject([
            { kind: "routine", title: "Routine A", quiet: false, reports: [] },
            { kind: "routine", title: "Routine B", quiet: false, reports: [] },
            { kind: "message", message: { text: "A and B both finished." } },
          ]);

          // R4: Queued `thread send --fresh` on an active worker preserves the in-flight run's
          // attribution and attributes the queued run to the newer routine firing.
          yield* h.bot.runRoutineNow({ botId, routineId: routineA });
          const runA1 = h.runs.at(-1)!.runId;
          yield* tool(
            "thread",
            "start",
            "--project=Repo",
            `--routine=${routineA}`,
            "--follow=now",
            "A1",
          );
          const activeWorker = h.runs.at(-1)!;
          yield* h.bot.finishRun(botId, runA1, "completed");
          const routineA1Id = (yield* store.chatPage(botId, 50)).chat.findLast(
            (line) => line.text === 'Routine "Routine A" run by hand',
          )!.id;

          yield* h.bot.runRoutineNow({ botId, routineId: routineA });
          const runA2 = h.runs.at(-1)!.runId;
          yield* tool("thread", "send", "--fresh", activeWorker.threadId, "A2");
          const queuedWorkerRun = h.runs.at(-1)!;
          yield* h.bot.finishRun(botId, runA2, "completed");
          const routineA2Id = (yield* store.chatPage(botId, 50)).chat.findLast(
            (line) => line.text === 'Routine "Routine A" run by hand',
          )!.id;
          // Neither firing should be prematurely quiet, and old in-flight run keeps routineA1Id.
          expect(yield* store.getThread(activeWorker.threadId)).toMatchObject({
            routineMessageId: routineA1Id,
          });
          expect(
            groupBotChat((yield* store.chatPage(botId, 50)).chat, "last").slice(-2),
          ).toMatchObject([
            { kind: "routine", id: routineA1Id, quiet: false, reports: [] },
            { kind: "routine", id: routineA2Id, quiet: false, reports: [] },
          ]);

          // R1: A queued `run.updated` for the queued run (e.g. queue reorder) must not overwrite
          // the in-flight run's routine attribution or active status.
          yield* emitRun(activeWorker.threadId, queuedWorkerRun.runId, "queued");
          expect(yield* store.getThread(activeWorker.threadId)).toMatchObject({
            routineMessageId: routineA1Id,
            status: "running",
          });
          // Old run finishes -> wakes bot and merges into routineA1Id.
          yield* emitRun(
            activeWorker.threadId,
            activeWorker.runId,
            "completed",
            "## Report\nA1 ok.",
          );
          const wakeA1 = h.runs.at(-1)!.runId;
          h.replies.set(wakeA1, "Report for A1.");
          yield* h.bot.finishRun(botId, wakeA1, "completed");

          // Queued run starts and finishes -> wakes bot and merges into routineA2Id.
          yield* emitRun(activeWorker.threadId, queuedWorkerRun.runId, "running");
          expect(yield* store.getThread(activeWorker.threadId)).toMatchObject({
            routineMessageId: routineA2Id,
          });
          yield* emitRun(
            activeWorker.threadId,
            queuedWorkerRun.runId,
            "completed",
            "## Report\nA2 ok.",
          );
          const wakeA2 = h.runs.at(-1)!.runId;
          h.replies.set(wakeA2, "Report for A2.");
          yield* h.bot.finishRun(botId, wakeA2, "completed");
          expect(
            groupBotChat((yield* store.chatPage(botId, 50)).chat, "last").slice(-2),
          ).toMatchObject([
            { kind: "routine", id: routineA1Id, reports: [{ text: "Report for A1." }] },
            { kind: "routine", id: routineA2Id, reports: [{ text: "Report for A2." }] },
          ]);

          // R5: Recording a routine send after the run already reached a terminal key does not
          // clobber the terminal status back to `running`.
          yield* store.recordRoutineSend(
            activeWorker.threadId,
            queuedWorkerRun.runId,
            routineA2Id,
            "started",
            "t1",
          );
          expect(yield* store.getThread(activeWorker.threadId)).toMatchObject({
            status: "completed",
          });

          const beforeHandback = yield* store.getThread(activeWorker.threadId);
          const sentBeforeHandback = h.runs.length;
          yield* h.bot.handBack({ botId, threadId: activeWorker.threadId });
          yield* h.bot.handBack({ botId, threadId: activeWorker.threadId });
          expect(yield* store.getThread(activeWorker.threadId)).toEqual(beforeHandback);
          expect(h.runs).toHaveLength(sentBeforeHandback);

          // R6: A failed item event waits for a non-routine turn after its wake flag is cleared.
          yield* store.addThread({
            threadId: "item-retry-worker",
            botId,
            projectId: "p1",
            itemId,
            follow: "now",
            createdAt: "t3",
          });
          h.runtime.ownedThreads.set("item-retry-worker", botId);
          yield* emitRun(
            "item-retry-worker",
            "item-retry-run",
            "completed",
            "## Report\nItem done.",
          );
          const failedItemTurn = h.runs.at(-1)!.runId;
          yield* h.bot.finishRun(botId, failedItemTurn, "failed");

          yield* h.bot.runRoutineNow({ botId, routineId: routineB });
          const routineOnlyRun = h.runs.at(-1)!.runId;
          expect(h.packets.at(-1)).not.toContain("Item done.");
          h.replies.set(routineOnlyRun, "Handled Routine B.");
          yield* h.bot.finishRun(botId, routineOnlyRun, "completed");
          const finalChat = (yield* store.chatPage(botId, 50)).chat;
          expect(groupBotChat(finalChat, "last").at(-1)).toMatchObject({
            kind: "routine",
            title: "Routine B",
            reports: [{ text: "Handled Routine B." }],
          });
          expect(yield* store.queued(botId)).toMatchObject([
            { text: expect.stringContaining("Item done."), wakes: false, routineMessageId: null },
          ]);

          yield* h.sendAndDrain({ botId, text: "How did the item go?" });
          expect(h.packets.at(-1)).toContain("Item done.");
          const itemRetryRun = h.runs.at(-1)!.runId;
          h.replies.set(itemRetryRun, "The item is done.");
          yield* h.bot.finishRun(botId, itemRetryRun, "completed");
          const afterRetry = (yield* store.chatPage(botId, 50)).chat;
          expect(groupBotChat(afterRetry, "last").at(-1)).toMatchObject({
            kind: "message",
            message: { text: "The item is done." },
          });

          // R2: A reused routine thread whose run enters `held` (background tasks) and finishes on
          // a continuation run cleans up its `thread_routine_runs` row so quiet still works.
          yield* h.bot.runRoutineNow({ botId, routineId: routineA });
          const heldTriggerRun = h.runs.at(-1)!.runId;
          yield* tool("thread", "send", activeWorker.threadId, "Held check");
          const heldWorkerRun = h.runs.at(-1)!;
          yield* h.bot.finishRun(botId, heldTriggerRun, "completed");
          const heldRoutineId = (yield* store.chatPage(botId, 50)).chat.findLast(
            (line) => line.text === 'Routine "Routine A" run by hand',
          )!.id;
          const heldPage = {
            attachmentId: createAttachmentId(activeWorker.threadId, "html")!,
            title: "Held page",
            height: 420,
          };
          h.pages.set(heldWorkerRun.runId, [heldPage]);
          h.shells.set(activeWorker.threadId, {
            latestRunId: heldWorkerRun.runId,
            title: "Worker",
            status: "completed",
            pendingBackgroundTasks: [
              { taskId: "bg1", kind: "command", awaited: true, description: "Wait for deploy" },
            ] as never,
          });
          yield* followThreads(
            Stream.make({
              type: "run.updated",
              threadId: activeWorker.threadId,
              payload: { id: heldWorkerRun.runId, status: "completed" },
            } as never),
          );
          expect(yield* store.getThread(activeWorker.threadId)).toMatchObject({
            status: "running",
            lastRunKey: `${heldWorkerRun.runId}:held`,
            routineMessageId: heldRoutineId,
          });
          // Continuation run finishes the held work, bot says NO_REPLY -> card becomes quiet.
          yield* emitRun(
            activeWorker.threadId,
            "held-continuation-run",
            "completed",
            "## Report\nNothing new.",
            heldWorkerRun.runId,
          );
          expect(h.packets.at(-1)).toContain(
            `${Bots.toolCommand(h.runtime, botId)} render --from-thread ${activeWorker.threadId} --attachment ${heldPage.attachmentId}`,
          );
          const heldWakeRun = h.runs.at(-1)!.runId;
          h.replies.set(heldWakeRun, Bots.NO_REPLY);
          yield* h.bot.finishRun(botId, heldWakeRun, "completed");
          expect(
            groupBotChat((yield* store.chatPage(botId, 50)).chat, "last").at(-1),
          ).toMatchObject({
            kind: "routine",
            id: heldRoutineId,
            quiet: true,
            reports: [],
          });

          // R6: Duplicate fresh triggers of the same routine attach the spawned worker to the
          // latest trigger instead of marking both quiet prematurely.
          yield* h.bot.setPaused({ botId, paused: true });
          yield* h.bot.runRoutineNow({ botId, routineId: routineB });
          yield* h.bot.runRoutineNow({ botId, routineId: routineB });
          yield* h.bot.setPaused({ botId, paused: false });
          const dupRun = h.runs.at(-1)!.runId;
          yield* tool(
            "thread",
            "start",
            "--project=Repo",
            `--routine=${routineB}`,
            "--follow=now",
            "Dup B",
          );
          const dupWorker = h.runs.at(-1)!;
          yield* h.bot.finishRun(botId, dupRun, "completed");
          const dupLatestId = (yield* store.chatPage(botId, 50)).chat.findLast(
            (line) => line.text === 'Routine "Routine B" run by hand',
          )!.id;
          expect(yield* store.getThread(dupWorker.threadId)).toMatchObject({
            routineMessageId: dupLatestId,
          });
          expect(
            groupBotChat((yield* store.chatPage(botId, 50)).chat, "last").at(-1),
          ).toMatchObject({
            kind: "routine",
            id: dupLatestId,
            quiet: false,
            reports: [],
          });

          // R5: A failed trigger is consumed, but its worker can still wake alongside a new
          // routine trigger. The combined reply stays in main chat.
          yield* h.bot.runRoutineNow({ botId, routineId: routineA });
          const failRoutineRun = h.runs.at(-1)!.runId;
          yield* tool(
            "thread",
            "start",
            "--project=Repo",
            `--routine=${routineA}`,
            "--follow=now",
            "Fail A",
          );
          const failRoutineWorker = h.runs.at(-1)!;
          yield* h.bot.finishRun(botId, failRoutineRun, "failed");
          expect(yield* store.queued(botId)).toEqual([]);
          expect(
            groupBotChat((yield* store.chatPage(botId, 50)).chat, "last").slice(-2),
          ).toMatchObject([
            { kind: "routine", title: "Routine A", quiet: false, reports: [] },
            { kind: "failure", label: "Turn failed" },
          ]);
          yield* h.bot.setPaused({ botId, paused: true });
          yield* emitRun(
            failRoutineWorker.threadId,
            failRoutineWorker.runId,
            "completed",
            "## Report\nA recovered.",
          );
          yield* h.bot.runRoutineNow({ botId, routineId: routineB });
          yield* h.bot.setPaused({ botId, paused: false });
          expect(h.packets.at(-1)).toContain("A recovered.");
          expect(h.packets.at(-1)).not.toContain(
            `The user ran routine ${routineA} "Routine A" by hand`,
          );
          const retriedRoutineRun = h.runs.at(-1)!.runId;
          h.replies.set(retriedRoutineRun, "Combined retried A and new B.");
          yield* h.bot.finishRun(botId, retriedRoutineRun, "completed");
          const afterR5 = (yield* store.chatPage(botId, 50)).chat;
          expect(afterR5.at(-1)).toMatchObject({
            text: "Combined retried A and new B.",
            routineMessageId: null,
          });
          expect(groupBotChat(afterR5, "last").at(-1)).toMatchObject({
            kind: "message",
            message: { text: "Combined retried A and new B." },
          });
        }),
      ),
  );

  it.effect("queues a thread's end for the bot and wakes it only as its follow-up says", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        for (const [threadId, follow] of [
          ["t-attention", "attention"],
          ["t-now", "now"],
          ["t-direct", "now"],
        ] as const) {
          yield* store.addThread({
            threadId,
            botId,
            projectId: "p",
            itemId: null,
            follow,
            createdAt: "t0",
          });
          h.runtime.ownedThreads.set(threadId, botId);
          h.pages.set(`${threadId}-run`, [
            { attachmentId: createAttachmentId(threadId, "html")!, title: threadId, height: 480 },
          ]);
        }
        const ended = (threadId: string, status: string) =>
          ({ type: "run.updated", threadId, payload: { id: `${threadId}-run`, status } }) as never;
        // A finished attention thread waits for the next turn; repeated updates queue it once.
        yield* followThreads(
          Stream.make(ended("t-attention", "completed"), ended("t-attention", "completed")),
        );
        expect(h.runs).toHaveLength(0);
        expect((yield* store.queued(botId)).map((event) => event.wakes)).toEqual([false]);
        // A finished now thread wakes the bot, and that turn takes both events.
        h.replies.set("t-now-run", "Found it:\nthe cache was stale.  ");
        yield* followThreads(Stream.make(ended("t-now", "completed")));
        expect(h.runs).toHaveLength(1);
        expect(h.packets[0]).toContain("Thread t-attention completed. It left no message");
        expect(h.packets[0]).toContain(
          `Publish its page with \`${Bots.toolCommand(h.runtime, botId)} render --from-thread t-now --attachment`,
        );
        expect(h.packets[0]).not.toContain("render --from-thread t-attention");
        // Legacy replies still come along and prompt the bot to read the thread.
        expect(h.packets[0]).toContain(
          "Thread t-now completed. Its last message:\n  > Found it:\n  > the cache was stale.",
        );
        expect(h.packets[0]).toContain(
          "The worker left no report; read it with `thread read t-now`.",
        );
        expect((yield* store.memoryBatch(botId, 0)).inputs).toMatchObject([
          { kind: "worker", text: "Found it:\nthe cache was stale.  " },
        ]);
        expect(yield* store.queued(botId)).toEqual([]);
        yield* endRun(h, botId, 0, null);
        h.userMessages.set("t-direct", [
          {
            runId: "t-direct-run",
            text: "Draw the chart.",
            createdBy: "user",
            createdAt: DateTime.makeUnsafe(0),
          },
        ]);
        yield* followThreads(Stream.make(ended("t-direct", "completed")));
        expect(h.packets[1]).toContain("Draw the chart.");
        expect(h.packets[1]).not.toContain("Publish its page with");
      }),
    ),
  );

  it.effect.each([false, true])("includes the final report (long: %s)", (long) =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const threadId = "t-report";
        yield* store.addThread({
          threadId,
          botId,
          projectId: "p",
          itemId: null,
          follow: "attention",
          createdAt: "t0",
        });
        h.runtime.ownedThreads.set(threadId, botId);
        const report = "## Report\nStatus: done.\nTests passed.";
        const tail = long ? "\n" + "x".repeat(2_000) + "Full evidence." : "";
        h.replies.set(
          "r1",
          `Progress only. ${"x".repeat(900)}\n## Report\nSuperseded.\n${report}${tail}`,
        );
        yield* followThreads(
          Stream.make({
            type: "run.updated",
            threadId,
            payload: { id: "r1", status: "completed" },
          } as never),
        );
        const event = (yield* store.queued(botId))[0]!.text;
        expect(event).not.toContain("Progress only.");
        expect(event).not.toContain("Superseded.");
        expect(event).toContain("  > ## Report\n  > Status: done.\n  > Tests passed.");
        if (long) {
          expect(event).not.toContain("Full evidence.");
          expect(event).toContain("… (cut)\n  `thread read t-report` has the rest.");
          expect(
            event.replace(/^  > /gm, "").split("\n").slice(1).join("\n").split("… (cut)")[0],
          ).toHaveLength(2_000);
        } else {
          expect(event).not.toContain("thread read");
        }
      }),
    ),
  );

  it.effect(
    "keeps a thread running while awaited background work runs on, and finishes it once that work ends",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          for (const threadId of ["t-wait", "t-server"]) {
            yield* store.addThread({
              threadId,
              botId,
              projectId: "p",
              itemId: null,
              follow: "now",
              createdAt: "t0",
            });
            h.runtime.ownedThreads.set(threadId, botId);
          }
          const run = (threadId: string, id: string, status: string, continues?: string) =>
            ({
              type: "run.updated",
              threadId,
              payload: { id, status, restartContinuationOfRunId: continues },
            }) as never;
          const deploy = {
            taskId: "deploy",
            kind: "command",
            awaited: true,
            description: "Wait for lane deployment of pushed commit",
          };
          const statusOf = (threadId: string) =>
            store.getThread(threadId).pipe(Effect.map((thread) => thread?.status));

          // The turn ends while the thread waits on its deploy: still running, nobody is told.
          h.shells.set("t-wait", {
            latestRunId: "r1",
            status: "completed",
            pendingBackgroundTasks: [deploy],
          });
          yield* followThreads(Stream.make(run("t-wait", "r1", "completed")));
          yield* followThreads(
            Stream.make({ type: "provider-thread.updated", threadId: "t-wait" } as never),
          );
          expect(yield* statusOf("t-wait")).toBe("running");
          expect(h.runs).toHaveLength(0);
          expect(yield* store.queued(botId)).toEqual([]);

          // The deploy ends and wakes the thread: that run's end is the thread's end.
          h.shells.set("t-wait", { latestRunId: "r2", status: "running" });
          yield* followThreads(Stream.make(run("t-wait", "r2", "running")));
          expect(yield* statusOf("t-wait")).toBe("running");
          h.shells.set("t-wait", { latestRunId: "r2", status: "completed" });
          h.replies.set("r2", "Deployed.");
          yield* followThreads(Stream.make(run("t-wait", "r2", "completed", "r1")));
          expect(yield* statusOf("t-wait")).toBe("completed");
          expect(h.runs).toHaveLength(1);
          expect(h.packets[0]).toContain(
            "Thread t-wait completed. Its last message:\n  > Deployed.",
          );

          // A dev server left running does not hold the thread.
          h.shells.set("t-server", {
            latestRunId: "s1",
            status: "completed",
            title: "Dev server check",
            pendingBackgroundTasks: [{ taskId: "dev", kind: "command" }],
          });
          const tail = "End of the full reply.";
          h.replies.set("s1", `Summary.\n${"x\n".repeat(500)}${tail}`);
          yield* followThreads(Stream.make(run("t-server", "s1", "completed")));
          expect(yield* statusOf("t-server")).toBe("completed");
          const event = (yield* store.queued(botId))[0]?.text;
          expect(event?.split("\n")[0]).toBe(
            'Thread t-server "Dev server check" completed. Its last message:',
          );
          expect(event).toContain("  > Summary.");
          expect(event).not.toContain(tail);
          expect(event).toContain("… (cut)\n  `thread read t-server` has the rest.");
          expect(event).toContain("The worker left no report.");
          expect(event?.replace(/ The worker left no report\.$/, "").length).toBeLessThanOrEqual(
            920,
          );
        }),
      ),
  );

  it.effect(
    "finishes a held thread when the user stops its background work, or after a restart",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          for (const threadId of ["t-stop", "t-down"]) {
            yield* store.addThread({
              threadId,
              botId,
              projectId: "p",
              itemId: null,
              follow: "attention",
              createdAt: "t0",
            });
            h.runtime.ownedThreads.set(threadId, botId);
            h.shells.set(threadId, {
              latestRunId: `${threadId}-run`,
              status: "completed",
              pendingBackgroundTasks: [{ taskId: "child", kind: "subagent" }],
            });
            yield* followThreads(
              Stream.make({
                type: "run.updated",
                threadId,
                payload: { id: `${threadId}-run`, status: "completed" },
              } as never),
            );
          }
          const statusOf = (threadId: string) =>
            store.getThread(threadId).pipe(Effect.map((thread) => thread?.status));
          expect(yield* statusOf("t-stop")).toBe("running");
          expect(yield* statusOf("t-down")).toBe("running");

          // Stopped with no run to follow: the cancel event finishes it, once.
          h.shells.set("t-stop", { latestRunId: "t-stop-run", status: "completed" });
          const cancelled = { type: "run.background-work-cancelled", threadId: "t-stop" } as never;
          yield* followThreads(Stream.make(cancelled, cancelled));
          expect(yield* statusOf("t-stop")).toBe("completed");
          expect((yield* store.queued(botId)).map((event) => event.text)).toEqual([
            expect.stringContaining("Thread t-stop completed"),
          ]);

          // Its work ended while the server was down: catching up finishes it.
          h.shells.set("t-down", { latestRunId: "t-down-run", status: "completed" });
          yield* reconcileThreads();
          expect(yield* statusOf("t-down")).toBe("completed");
          expect(yield* store.queued(botId)).toHaveLength(2);
        }),
      ),
  );

  it.effect("posts what the bot says instead of its last message", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        yield* h.sendAndDrain({ botId, text: "Remember my timezone." });
        yield* h.bot.runTool({ bot: botId, argv: ["say", "Noted: UTC+8."], stdin: "" });
        // A `say` mid-turn does not swallow the reply it ends with.
        yield* endRun(h, botId, 0, "Saved it to memory.");
        expect(yield* chatOf(h, botId)).toEqual([
          ["user", "Remember my timezone."],
          ["bot", "Noted: UTC+8."],
          ["bot", "Saved it to memory."],
        ]);
        // Nor posts a reply twice when it ends with what it already said, or with NO_REPLY.
        yield* h.sendAndDrain({ botId, text: "Thanks." });
        yield* h.bot.runTool({ bot: botId, argv: ["say", "Any time."], stdin: "" });
        yield* endRun(h, botId, 1, "Any time.");
        yield* h.sendAndDrain({ botId, text: "Bye." });
        yield* h.bot.runTool({ bot: botId, argv: ["say", "Bye."], stdin: "" });
        yield* endRun(h, botId, 2, "NO_REPLY");
        expect((yield* chatOf(h, botId)).slice(3)).toEqual([
          ["user", "Thanks."],
          ["bot", "Any time."],
          ["user", "Bye."],
          ["bot", "Bye."],
        ]);
      }),
    ),
  );

  it.effect(
    "publishes without Chrome, consumes once, and cleans up unpublished or interrupted pages",
    () =>
      withHarness(
        (h) =>
          Effect.gen(function* () {
            const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
            const store = h.runtime.existingStore()!;
            const fs = yield* FileSystem.FileSystem;
            yield* fs.makeDirectory(h.attachmentsDir, { recursive: true });
            const source = "<p>你好</p>";
            const argv = ["render", "--title", "Page", "-"];
            const render = (stdin = source) => h.bot.runTool({ bot: botId, argv, stdin });
            const files = fs.readDirectory(h.attachmentsDir);
            const pending = (index: number) => store.pendingRenders(botId, h.runs[index]!.runId);
            const chatPages = store
              .recentChat(botId, 100)
              .pipe(Effect.map((chat) => chat.flatMap((message) => message.renders ?? [])));

            yield* h.sendAndDrain({ botId, text: "Show a chart." });
            expect(yield* Effect.flip(render("你".repeat(170_667)))).toMatchObject({
              message: expect.stringContaining("512,000 UTF-8 bytes"),
            });
            const token = yield* h.runtime.files.readToken(h.runtime.botsDir, botId);
            const authenticate = (stdin: string) =>
              h.bot.authenticateTool(`Bearer ${token}`, {
                bot: botId,
                argv,
                stdin,
                stdinEncoding: "base64",
              });
            expect(yield* Effect.flip(authenticate("%%%"))).toMatchObject({
              message: expect.stringContaining("not valid Base64"),
            });
            yield* h.bot.runTool(yield* authenticate(Buffer.from(source).toString("base64")));
            const [page] = yield* pending(0);
            expect(page).toEqual({
              attachmentId: expect.any(String),
              widgetId: expect.any(String),
              sandboxVersion: 2,
              title: "Page",
              height: 480,
            });
            expect(
              yield* fs.readFileString(
                resolveAttachmentPathById({
                  attachmentsDir: h.attachmentsDir,
                  attachmentId: page!.attachmentId,
                })!,
              ),
            ).toContain(source);
            yield* h.bot.runTool({ bot: botId, argv: ["say", "Ready."], stdin: "" });
            expect(yield* pending(0)).toEqual([]);
            yield* render();
            yield* endRun(h, botId, 0, "NO_REPLY");
            const displayed = yield* chatPages;
            expect(displayed).toHaveLength(2);
            expect(displayed[0]).toEqual(page);
            const publishedFiles = (yield* files).toSorted();

            for (const [index, status] of [
              [1, "failed"],
              [2, "interrupted"],
            ] as const) {
              yield* h.sendAndDrain({ botId, text: "Another chart." });
              yield* render();
              yield* h.bot.finishRun(botId, h.runs[index]!.runId, status);
              expect(yield* pending(index)).toEqual([]);
              expect((yield* files).toSorted()).toEqual(publishedFiles);
              expect(yield* chatPages).toEqual(displayed);
            }

            yield* h.sendAndDrain({ botId, text: "Race another chart." });
            const measuring = yield* Deferred.make<void>();
            const release = yield* Deferred.make<void>();
            h.beforeMeasure = Deferred.succeed(measuring, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
            );
            const publishing = yield* render().pipe(Effect.forkScoped);
            yield* Deferred.await(measuring);
            yield* endRun(h, botId, 3, "NO_REPLY");
            yield* h.sendAndDrain({ botId, text: "New turn." });
            yield* Deferred.succeed(release, undefined);
            expect(yield* Effect.flip(Fiber.join(publishing))).toMatchObject({
              message: expect.stringContaining("active turn ended"),
            });
            expect((yield* files).toSorted()).toEqual(publishedFiles);

            const interrupted = yield* Deferred.make<void>();
            h.beforeMeasure = Deferred.succeed(interrupted, undefined).pipe(
              Effect.andThen(Effect.never),
            );
            const inFlight = yield* render().pipe(Effect.forkScoped);
            yield* Deferred.await(interrupted);
            yield* Fiber.interrupt(inFlight);
            expect((yield* files).toSorted()).toEqual(publishedFiles);

            const removalError = PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "remove",
            });
            const failOneRemoval = (attachmentPath: () => string | undefined) => ({
              ...fs,
              remove: (...args: Parameters<typeof fs.remove>) =>
                args[0] === attachmentPath() ? Effect.fail(removalError) : fs.remove(...args),
            });
            delete h.beforeMeasure;
            let rolledBack: (typeof displayed)[number] | undefined;
            const register = vi
              .spyOn(store, "registerRenders")
              .mockImplementationOnce((_botId, _runId, pages) =>
                Effect.gen(function* () {
                  rolledBack = pages[0];
                  expect(
                    yield* h.widgets.get(rolledBack!.widgetId!).pipe(Effect.orDie),
                  ).not.toBeNull();
                  return yield* new BotStore.BotStoreError({
                    operation: "registerRenders",
                    path: "bots.sqlite",
                    cause: "test failure",
                  });
                }),
              );
            const rollbackPath = () =>
              rolledBack && NodePath.join(h.attachmentsDir, rolledBack.attachmentId + ".html");
            yield* Effect.flip(
              render().pipe(
                Effect.provideService(FileSystem.FileSystem, failOneRemoval(rollbackPath)),
              ),
            ).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  register.mockRestore();
                }),
              ),
            );
            expect(yield* fs.exists(rollbackPath()!)).toBe(true);
            expect(yield* h.widgets.get(rolledBack!.widgetId!)).toBeNull();
            yield* fs.remove(rollbackPath()!);

            const workThreadId = (yield* store.getBot(botId))!.workThreadId!;
            const blockedPath = NodePath.join(h.attachmentsDir, page!.attachmentId + ".html");
            yield* h.widgets.register([
              {
                widgetId: "detached-widget",
                attachmentId: "detached-page",
                scopeKind: "bot",
                scopeId: botId,
                stateJson: null,
                at: "now",
              },
            ]);
            yield* h.bot.deleteBot({ botId }).pipe(
              Effect.provideService(
                FileSystem.FileSystem,
                failOneRemoval(() => blockedPath),
              ),
            );
            expect(yield* files).toEqual([NodePath.basename(blockedPath)]);
            for (const render of displayed)
              expect(yield* h.widgets.get(render.widgetId!)).toBeNull();
            expect(yield* h.widgets.get("detached-widget")).toBeNull();
            expect(yield* store.getBot(botId)).toBeNull();
            expect(h.runtime.workThreads.has(workThreadId)).toBe(false);
            expect(h.deletedThreads).toContain(workThreadId);
          }).pipe(Effect.scoped),
        undefined,
        undefined,
        true,
      ),
  );

  it.effect("forwards only owned Worker pages from completed runs and preserves their bytes", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const { botId: other } = yield* h.bot.createBot({ name: "Other", modelSelection: MODEL });
        const fs = yield* FileSystem.FileSystem;
        const store = h.runtime.existingStore()!;
        const worker = "worker-html";
        const projectId = ProjectId.make("project-html");
        const oldPage = {
          attachmentId: createAttachmentId(worker, "html")!,
          title: "Old",
          height: 450,
          heights: [
            [360, 460],
            [720, 440],
          ] as const,
        };
        const newPage = {
          attachmentId: createAttachmentId(worker, "html")!,
          title: "New",
          height: 480,
        };
        const missing = { ...newPage, attachmentId: createAttachmentId(worker, "html")! };
        const inherited = { ...oldPage, attachmentId: createAttachmentId("parent", "html")! };
        yield* fs.makeDirectory(h.attachmentsDir, { recursive: true });
        for (const page of [oldPage, newPage, inherited]) {
          yield* fs.writeFileString(
            NodePath.join(h.attachmentsDir, page.attachmentId + ".html"),
            page.title,
          );
        }
        yield* store.addThread({
          botId,
          threadId: worker,
          projectId,
          itemId: null,
          follow: "now",
          createdAt: "t0",
        });
        h.shells.set(worker, { projectId, status: "completed", latestRunId: "new" });
        h.runs.push({ threadId: worker, runId: "old" }, { threadId: worker, runId: "new" });
        h.runStatus.set("old", "completed");
        h.runStatus.set("new", "completed");
        h.pages.set("old", [oldPage, inherited]);
        h.pages.set("new", [newPage, missing]);
        yield* h.sendAndDrain({ botId, text: "Forward the page." });
        yield* h.sendAndDrain({ botId: other, text: "Forward the same page." });
        const forward = (bot: string, ...flags: string[]) =>
          h.bot.runTool({ bot, argv: ["render", "--from-thread", worker, ...flags], stdin: "" });
        const before = (yield* fs.readDirectory(h.attachmentsDir)).toSorted();
        yield* Effect.flip(forward(botId));
        yield* Effect.flip(forward(other, "--attachment", oldPage.attachmentId));
        yield* Effect.flip(forward(botId, "--attachment", inherited.attachmentId));
        expect((yield* fs.readDirectory(h.attachmentsDir)).toSorted()).toEqual(before);
        yield* fs.writeFileString(
          NodePath.join(h.attachmentsDir, missing.attachmentId + ".html"),
          "Another",
        );
        const beforeCopy = (yield* fs.readDirectory(h.attachmentsDir)).toSorted();
        const copyFailure = PlatformError.systemError({
          _tag: "PermissionDenied",
          module: "FileSystem",
          method: "copyFile",
        });
        yield* Effect.flip(
          forward(botId).pipe(
            Effect.provideService(FileSystem.FileSystem, {
              ...fs,
              copyFile: (source, destination) =>
                source.endsWith(missing.attachmentId + ".html")
                  ? fs.copyFile(source, destination).pipe(Effect.andThen(Effect.fail(copyFailure)))
                  : fs.copyFile(source, destination),
            }),
          ),
        );
        expect((yield* fs.readDirectory(h.attachmentsDir)).toSorted()).toEqual(beforeCopy);
        const read = yield* h.bot.runTool({
          bot: botId,
          argv: ["thread", "read", worker],
          stdin: "",
        });
        expect(read).toContain(
          `${Bots.toolCommand(h.runtime, botId)} render --from-thread ${worker} --attachment ${newPage.attachmentId}`,
        );
        expect(read).not.toContain(oldPage.attachmentId);
        h.runs.push({ threadId: worker, runId: "latest" });
        for (const status of ["running", "failed"] as const) {
          h.runStatus.set("latest", status);
          const latestRead = yield* h.bot.runTool({
            bot: botId,
            argv: ["thread", "read", worker],
            stdin: "",
          });
          expect(latestRead).toContain(`latest run ${status}`);
          expect(latestRead).not.toContain("--attachment");
        }
        const readByOther = yield* h.bot.runTool({
          bot: other,
          argv: ["thread", "read", worker],
          stdin: "",
        });
        expect(readByOther).not.toContain("--attachment");
        yield* h.widgets.register([
          {
            widgetId: "worker-widget",
            attachmentId: oldPage.attachmentId,
            scopeKind: "thread",
            scopeId: worker,
            stateJson: "null",
            at: "t0",
          },
        ]);
        yield* forward(botId, "--attachment", oldPage.attachmentId, "--title", "Forwarded");
        yield* fs.remove(NodePath.join(h.attachmentsDir, oldPage.attachmentId + ".html"));
        yield* store.removeThread(worker, "t1", false);
        const turn = (yield* store.getTurn(botId))!;
        const [page] = yield* store.pendingRenders(botId, turn.runId);
        expect(page).toMatchObject({
          title: "Forwarded",
          height: oldPage.height,
          heights: oldPage.heights,
        });
        expect(page?.attachmentId).not.toBe(oldPage.attachmentId);
        expect(yield* h.widgets.get(page!.widgetId!)).toMatchObject({
          scopeKind: "bot",
          scopeId: botId,
          revision: 1,
          hasState: true,
          state: null,
        });
        yield* h.widgets.save("worker-widget", 1, "42", "t1");
        expect(yield* h.widgets.get(page!.widgetId!)).toMatchObject({ revision: 1, state: null });
        const pageFile = resolveAttachmentPathById({
          attachmentsDir: h.attachmentsDir,
          attachmentId: page!.attachmentId,
        });
        expect(yield* fs.readFileString(pageFile!)).toBe("Old");
      }),
    ),
  );

  it.effect("posts the pages its work thread showed with its reply, each once", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const page = (id: string) => ({ attachmentId: id, title: `Map ${id}`, height: 400 });
        const rendersOf = Effect.fn("Test.rendersOf")(function* () {
          return (yield* h.runtime.existingStore()!.recentChat(botId, 100)).map(
            (message) => message.renders?.map((render) => render.attachmentId) ?? [],
          );
        });

        yield* h.sendAndDrain({ botId, text: "Draw the map." });
        h.pages.set(h.runs[0]!.runId, [page("a")]);
        yield* h.bot.runTool({ bot: botId, argv: ["say", "Here it is."], stdin: "" });
        h.pages.set(h.runs[0]!.runId, [page("a"), page("b")]);
        yield* endRun(h, botId, 0, null);

        yield* h.sendAndDrain({ botId, text: "Again, plainly." });
        h.pages.set(h.runs[1]!.runId, [page("c")]);
        yield* endRun(h, botId, 1, "Redrawn.");

        expect(yield* chatOf(h, botId)).toEqual([
          ["user", "Draw the map."],
          ["bot", "Here it is."],
          ["bot", ""],
          ["user", "Again, plainly."],
          ["bot", "Redrawn."],
        ]);
        expect(yield* rendersOf()).toEqual([[], ["a"], ["b"], [], ["c"]]);
      }),
    ),
  );

  it.effect("posts what the work thread sent the user, a page with the text after it", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const page = { attachmentId: "p", title: "Plan", height: 400 };
        yield* h.sendAndDrain({ botId, text: "Show me, then wait." });
        h.pages.set(h.runs[0]!.runId, [page, "Here is the plan.", "Reply when ready."]);
        yield* h.bot.runTool({ bot: botId, argv: ["say", "Waiting."], stdin: "" });
        yield* endRun(h, botId, 0, null);

        const chat = yield* h.runtime.existingStore()!.recentChat(botId, 100);
        expect(chat.map((message) => [message.role, message.text])).toEqual([
          ["user", "Show me, then wait."],
          ["bot", "Here is the plan."],
          ["bot", "Reply when ready."],
          ["bot", "Waiting."],
        ]);
        expect(chat[1]!.renders?.map((render) => render.attachmentId)).toEqual(["p"]);
      }),
    ),
  );

  it.effect("counts a sent message as the reply a user message is owed", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        yield* h.sendAndDrain({ botId, text: "Ping." });
        h.pages.set(h.runs[0]!.runId, ["Pong."]);
        yield* endRun(h, botId, 0, null);
        expect(yield* chatOf(h, botId)).toEqual([
          ["user", "Ping."],
          ["bot", "Pong."],
        ]);
      }),
    ),
  );

  it.effect(
    "asks before a gated action, runs exactly that call once approved, and lets it lapse",
    () =>
      withChat((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          yield* h.bot.saveSettings({
            botId,
            settings: {
              turnsPerDay: 200,
              connectors: { example: { enabled: true, permissions: { send: "ask" }, config: {} } },
            },
          });
          const send = (text: string) =>
            h.bot.runTool({
              bot: botId,
              argv: ["example", "send", "c-dm-jordan", text],
              stdin: "",
            });
          const sent = (text: string) =>
            h.bot
              .runTool({ bot: botId, argv: ["example", "read", "c-dm-jordan"], stdin: "" })
              .pipe(Effect.map((read) => read.includes(text)));

          // Sending asks by default: nothing reaches the channel until the user approves.
          expect(yield* send("Watch CI.")).toContain("the user must approve");
          const [question] = yield* store.openQuestions(botId);
          expect(question).toMatchObject({
            createdAt: "1970-01-01T00:00:00.000Z",
            expiresAt: "1970-01-02T00:00:00.000Z",
          });
          expect(question?.text).toContain("Watch CI.");
          expect(yield* sent("Watch CI.")).toBe(false);
          // The sidebar shows a waiting question apart from unread posts.
          const counts = () =>
            h.bot.listBots().pipe(
              Effect.map(({ bots }) => ({
                questions: bots[0]!.questions,
                unread: bots[0]!.unread,
              })),
            );
          expect(yield* counts()).toEqual({ questions: 1, unread: 0 });
          yield* h.bot.answerQuestion({ botId, questionId: question!.id, approve: true });
          expect((yield* counts()).questions).toBe(0);
          expect(yield* sent("Watch CI.")).toBe(true);
          // The answer wakes the bot.
          expect(h.packets.at(-1)).toContain("approved your question 1, and it ran:");
          // A question is answered once.
          const again = yield* httpFailure(
            h.bot.answerQuestion({ botId, questionId: question!.id, approve: true }),
          );
          expect(again.code).toBe("question_closed");

          // Unanswered, it lapses after a day and its action never runs.
          yield* send("Watch nothing.");
          yield* TestClock.adjust(86_400_000 - 1);
          yield* h.bot.fireDueRoutines();
          expect(yield* store.openQuestions(botId)).toHaveLength(1);
          yield* TestClock.adjust(1);
          yield* h.bot.fireDueRoutines();
          expect(yield* store.openQuestions(botId)).toEqual([]);
          expect((yield* store.queued(botId)).at(-1)?.text).toContain("lapsed unanswered");
          expect(yield* sent("Watch nothing.")).toBe(false);
        }),
      ),
  );

  it.effect("returns the workspace before a bot has a work thread", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Files", modelSelection: MODEL });
        const detail = yield* h.bot.readBot(new URLSearchParams({ botId }));
        expect(detail.bot.workThreadId).toBeNull();
        expect(detail.workspacePath).toBe(NodePath.join(h.runtime.botsDir, botId, "workspace"));
        expect(detail.memory.path).toBe(NodePath.join(detail.workspacePath, "memory"));
      }),
    ),
  );

  it.effect("holds turns while paused and past the day's budget, saying so once", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const read = () => h.bot.readBot(new URLSearchParams({ botId }));
        expect((yield* read()).bot.settings.turnsPerDay).toBe(200);
        yield* h.bot.setPaused({ botId, paused: true });
        yield* h.sendAndDrain({ botId, text: "Hi" });
        expect(h.runs).toHaveLength(0);
        yield* h.bot.setPaused({ botId, paused: false });
        expect(h.runs).toHaveLength(1);

        yield* h.bot.saveSettings({
          botId,
          settings: { turnsPerDay: 1 },
        });
        yield* endRun(h, botId, 0, "Hello.");
        yield* h.sendAndDrain({ botId, text: "Still there?" });
        yield* h.sendAndDrain({ botId, text: "Hello?" });
        expect(h.runs).toHaveLength(1);
        expect((yield* chatOf(h, botId)).filter(([role]) => role === "error")).toEqual([
          [
            "error",
            "Bot used its 1 turns for today. What happens meanwhile waits for tomorrow, or raise its budget.",
          ],
        ]);
        expect((yield* read()).bot.turnsToday).toBe(1);

        // One more turn a day lets the held messages run now.
        yield* h.bot.saveSettings({
          botId,
          settings: { turnsPerDay: 2 },
        });
        expect(h.runs).toHaveLength(2);
        expect((yield* read()).bot.turnsToday).toBe(2);

        yield* endRun(h, botId, 1, "Done for today.");
        yield* TestClock.adjust("24 hours");
        expect((yield* read()).bot.turnsToday).toBe(0);
        yield* h.sendAndDrain({ botId, text: "A new day" });
        expect(h.runs).toHaveLength(3);
        expect((yield* read()).bot.turnsToday).toBe(1);

        // A count left from an earlier day reads as none used today.
        yield* h.runtime.existingStore()!.countTurn(botId, "2000-01-01", true);
        expect((yield* read()).bot.turnsToday).toBe(0);
      }),
    ),
  );

  it.effect("shows the latest line of its work thread while a turn runs", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        yield* h.sendAndDrain({ botId, text: "Clean up" });
        const threadId = (yield* h.runtime.existingStore()!.getBot(botId))!.workThreadId!;
        const runId = h.runs[0]!.runId;
        const item = (fields: Record<string, unknown>) =>
          ({ type: "turn-item.updated", threadId, payload: { runId, ...fields } }) as never;
        const read = () => h.bot.readBot(new URLSearchParams({ botId }));

        // Streamed text and NO_REPLY leave the line alone.
        yield* followThreads(
          Stream.make(
            item({ type: "assistant_message", streaming: true, text: "Half a thou" }),
            item({
              type: "assistant_message",
              streaming: false,
              text: "\n## Checking   the branch\nthen more",
            }),
            item({ type: "assistant_message", streaming: false, text: "NO_REPLY" }),
          ),
        );
        expect((yield* read()).activity).toEqual({ text: "Checking the branch", threadId });

        // A tool call shows as it starts, once; its output never reaches the line.
        const command = (status: string, output?: string) =>
          item({
            id: "item-1",
            type: "command_execution",
            status,
            input: "git status\n--short",
            ...(output === undefined ? {} : { output }),
          });
        yield* followThreads(Stream.make(command("running"), command("running", "M a.ts")));
        expect((yield* read()).activity).toEqual({ text: "git status", threadId });

        // The line belongs to the work: once it ends there is none.
        yield* endRun(h, botId, 0, "Done.");
        expect((yield* read()).workingSince).toBeNull();
        expect((yield* read()).activity).toBeNull();
      }),
    ),
  );

  it.effect("stays working from the ask to the answer while a thread it follows now runs", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const read = () => h.bot.readBot(new URLSearchParams({ botId }));
        yield* h.sendAndDrain({ botId, text: "Find old backups" });
        const since = (yield* read()).workingSince;
        expect(since).not.toBeNull();

        // The turn hands the work to a thread and ends without a word.
        for (const [threadId, follow] of [
          ["t-now", "now"],
          ["t-attention", "attention"],
        ] as const) {
          yield* store.addThread({
            threadId,
            botId,
            projectId: "p",
            itemId: null,
            follow,
            createdAt: "t0",
          });
          h.runtime.ownedThreads.set(threadId, botId);
        }
        yield* endRun(h, botId, 0, "NO_REPLY");
        expect((yield* chatOf(h, botId)).filter(([role]) => role !== "user")).toEqual([]);
        expect((yield* read()).workingSince).toBe(since);
        expect((yield* h.bot.listBots()).bots[0]!.working).toBe(true);

        // Its progress is the chat's line; a thread followed only on attention gives none.
        const said = (threadId: string, text: string) =>
          ({
            type: "turn-item.updated",
            threadId,
            payload: {
              runId: `${threadId}-run`,
              type: "assistant_message",
              streaming: false,
              text,
            },
          }) as never;
        yield* followThreads(
          Stream.make(said("t-now", "Scanning /home"), said("t-attention", "Elsewhere")),
        );
        expect((yield* read()).activity).toEqual({ text: "Scanning /home", threadId: "t-now" });

        // Its end wakes the bot, which takes up the answer in the same span.
        h.replies.set("t-now-run", "Found 3 GB.");
        yield* followThreads(
          Stream.make({
            type: "run.updated",
            threadId: "t-now",
            payload: { id: "t-now-run", status: "completed" },
          } as never),
        );
        expect(h.runs).toHaveLength(2);
        expect((yield* read()).workingSince).toBe(since);
        yield* endRun(h, botId, 1, "3 GB of old backups.");
        expect((yield* read()).workingSince).toBeNull();
        expect((yield* read()).activity).toBeNull();
      }),
    ),
  );

  it.effect("runs its work thread in the mode the user picks, and switches it on a change", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        // No pick: the broadest the provider offers up to auto, which it lacks.
        const unpicked = yield* h.bot.createBot({ name: "Default", modelSelection: MODEL });
        expect(
          (yield* h.runtime.existingStore()!.getBot(unpicked.botId))?.settings.runtimeMode,
        ).toBe("auto-accept-edits");
        const { botId } = yield* h.bot.createBot({
          name: "Ops",
          modelSelection: MODEL,
          runtimeMode: "full-access",
        });
        yield* h.sendAndDrain({ botId, text: "Hi" });
        yield* h.bot.saveSettings({
          botId,
          settings: { turnsPerDay: 100, runtimeMode: "auto" },
        });
        expect(h.modes).toEqual(["full-access", "auto-accept-edits"]);
        expect((yield* h.runtime.existingStore()!.getBot(botId))?.settings.runtimeMode).toBe(
          "auto",
        );

        // Sending from the thread's composer set its own mode; the next turn restores the bot's.
        const threadId = (yield* h.runtime.existingStore()!.getBot(botId))!.workThreadId!;
        h.threadModes.set(threadId, "full-access");
        yield* endRun(h, botId, h.runs.length - 1, "Hello");
        yield* h.sendAndDrain({ botId, text: "Again" });
        expect(h.threadModes.get(threadId)).toBe("auto-accept-edits");
      }),
    ),
  );

  it.effect("delays mention wakes by 30 seconds on the Effect clock", () =>
    withChat((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Mentions", modelSelection: MODEL });
        yield* h.bot.saveSettings({
          botId,
          settings: {
            turnsPerDay: 100,
            connectors: {
              example: { enabled: true, permissions: { send: "ask" }, config: { mentions: true } },
            },
          },
        });
        yield* Chat.scanMentions("example");
        const pending = (yield* h.runtime.existingStore()!.listMentions("example")).filter(
          (mark) => mark.dueAt !== null,
        );
        expect(pending.length).toBeGreaterThan(0);
        expect(pending.every((mark) => mark.dueAt === "1970-01-01T00:00:30.000Z")).toBe(true);
        yield* TestClock.adjust(29_999);
        yield* Chat.fireDueMentions();
        expect(h.runs).toHaveLength(0);
        yield* TestClock.adjust(1);
        yield* Chat.fireDueMentions();
        expect(h.runs).toHaveLength(1);
        expect(
          (yield* h.runtime.existingStore()!.listMentions("example")).every(
            (mark) => mark.dueAt === null,
          ),
        ).toBe(true);
      }),
    ),
  );

  it.effect("marks through the newest mention in detail when the conversation list lags", () =>
    withChat((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Mentions", modelSelection: MODEL });
        yield* h.bot.saveSettings({
          botId,
          settings: {
            turnsPerDay: 100,
            connectors: {
              example: { enabled: true, permissions: { send: "ask" }, config: { mentions: true } },
            },
          },
        });
        const inbox = yield* Inbox.InboxOperations;
        const conversationId = "c-platform";
        const page = yield* inbox.readConversation(
          new URLSearchParams({ channelId: "example", conversationId }),
        );
        const newest = page.messages.find((message) => message.id === "m-10")!.createdAt;
        const older = DateTime.formatIso(
          DateTime.subtract(DateTime.makeUnsafe(newest), { minutes: 1 }),
        );
        const staleInbox = {
          ...inbox,
          readChannel: (channelId: string) =>
            inbox.readChannel(channelId).pipe(
              Effect.map((listing) => ({
                ...listing,
                raw: listing.raw
                  .filter((conversation) => conversation.id === conversationId)
                  .map((conversation) => ({ ...conversation, lastMentionAt: older })),
              })),
            ),
        };
        const store = h.runtime.existingStore()!;
        yield* Chat.scanMentions("example").pipe(
          Effect.provideService(Inbox.InboxOperations, staleInbox),
        );
        expect(yield* store.listMentions("example")).toMatchObject([{ pendingAt: older }]);
        yield* TestClock.adjust(30_000);
        yield* Chat.fireDueMentions().pipe(
          Effect.provideService(Inbox.InboxOperations, staleInbox),
        );
        expect(yield* store.listMentions("example")).toMatchObject([
          { conversationId, handledThrough: newest, pendingAt: null },
        ]);
        expect(h.runs).toHaveLength(1);
      }),
    ),
  );

  it.effect(
    "gives one bot per channel the user's mentions, and none while the channel is off",
    () =>
      withChat((h) =>
        Effect.gen(function* () {
          const store = h.runtime.existingStore()!;
          const first = yield* h.bot.createBot({ name: "Inbox", modelSelection: MODEL });
          const second = yield* h.bot.createBot({ name: "Other", modelSelection: MODEL });
          const save = (botId: string, enabled: boolean, mentions: boolean) =>
            h.bot.saveSettings({
              botId,
              settings: {
                turnsPerDay: 100,
                connectors: {
                  example: { enabled, permissions: { send: "ask" }, config: { mentions } },
                },
              },
            });
          const example = Effect.fn("Test.example")(function* (botId: string) {
            return (yield* store.getBot(botId))!.settings.connectors.example;
          });
          expect(yield* example(first.botId)).toBeUndefined();

          yield* save(first.botId, true, true);
          const since = (yield* example(first.botId))?.config.mentionsSince;
          expect(since).toEqual(expect.any(String));
          // Saving again keeps when it took mentions on.
          yield* save(first.botId, true, true);
          expect((yield* example(first.botId))?.config.mentionsSince).toBe(since);

          yield* save(second.botId, true, true);
          expect((yield* example(first.botId))?.config.mentions).toBe(false);
          expect((yield* example(second.botId))?.config.mentions).toBe(true);

          yield* save(second.botId, false, true);
          expect((yield* example(second.botId))?.config.mentions).toBe(false);

          const unknown = yield* httpFailure(
            h.bot.saveSettings({
              botId: first.botId,
              settings: {
                turnsPerDay: 100,
                connectors: { lark: { enabled: true } },
              },
            }),
          );
          expect(unknown.detail).toBe('No connector "lark" here.');
        }),
      ),
  );

  it.effect("keeps legacy chat settings and drops obsolete thread permissions", () =>
    Effect.gen(function* () {
      const store = yield* BotStore.make(":memory:");
      yield* store.createBot(
        { id: "bot_1", name: "Old", modelSelection: MODEL as never, createdAt: "2026-11-01" },
        "auto",
      );
      yield* store.setSettings("bot_1", {
        threads: "ask",
        channelsEnabled: true,
        signature: "-- {bot}",
        channels: { lark: { send: "allow", mentions: true, mentionsSince: "2026-11-02" } },
      } as never);
      const settings = (yield* store.getBot("bot_1"))!.settings;
      expect(settings).not.toHaveProperty("threads");
      expect(settings.turnsPerDay).toBe(200);
      expect(settings.connectors).toEqual({
        lark: {
          enabled: true,
          permissions: { send: "allow" },
          config: { mentions: true, mentionsSince: "2026-11-02" },
        },
      });
      yield* store.setSettings("bot_1", {
        permissions: { "thread.start": "deny", "thread.send": "allow" },
      } as never);
      expect((yield* store.getBot("bot_1"))!.settings).not.toHaveProperty("threads");
      yield* store.close();
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("offers no chat where the environment has no chat channel", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        expect(yield* h.bot.runTool({ bot: botId, argv: ["help"], stdin: "" })).not.toContain(
          "send <conversation>",
        );
        const refused = yield* httpFailure(
          h.bot.runTool({ bot: botId, argv: ["chat", "unread"], stdin: "" }),
        );
        expect(refused.detail).toBe(
          "No chat channel is on for you; the user can turn one on in your settings.",
        );
        const unknown = yield* httpFailure(
          h.bot.runTool({ bot: botId, argv: ["example", "unread"], stdin: "" }),
        );
        expect(unknown.detail).toBe('Unknown command "example". Run help.');
      }),
    ),
  );

  it.effect("names each chat channel as its own command, and gates every send", () =>
    withChat((h) =>
      Effect.gen(function* () {
        const store = h.runtime.existingStore()!;
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const tool = (...argv: string[]) => h.bot.runTool({ bot: botId, argv, stdin: "" });
        const save = (enabled: boolean, send: "allow" | "ask", signature = "") =>
          h.bot.saveSettings({
            botId,
            settings: {
              turnsPerDay: 100,
              connectors: { example: { enabled, permissions: { send }, config: { signature } } },
            },
          });

        expect((yield* httpFailure(tool("example", "unread"))).detail).toBe(
          "Example is off for you; the user can turn it on in your settings.",
        );
        expect((yield* httpFailure(tool("example", "--help"))).detail).toContain("is off for you");
        yield* save(true, "ask", "-- {bot}");
        const help = yield* tool("help");
        expect(help).toContain("example send <conversation>");
        for (const flag of ["--help", "-h"]) {
          expect(yield* tool("example", flag)).toContain("example unread");
          const sendHelp = yield* tool("example", "send", flag);
          expect(sendHelp).toContain("example send <conversation>");
          expect(sendHelp).not.toContain("example unread");
        }
        expect(yield* tool("help", "example", "unread")).toContain("example unread");
        expect(yield* tool("help", "example", "unknown")).toBe(help);
        const inbox = yield* InboxRuntime;
        const downInbox = {
          ...inbox,
          hub: {
            ...inbox.hub,
            list: () =>
              inbox.hub.list().map((channel) => ({
                ...channel,
                status: "token_missing" as const,
              })),
          },
        };
        expect(
          yield* tool("example", "send", "-h").pipe(Effect.provideService(InboxRuntime, downInbox)),
        ).toContain("example send <conversation>");
        expect(
          (yield* httpFailure(
            tool("example", "unread").pipe(Effect.provideService(InboxRuntime, downInbox)),
          )).detail,
        ).toContain("cannot be used now");
        expect(yield* store.openQuestions(botId)).toEqual([]);
        expect((yield* httpFailure(tool("chat", "unread"))).detail).toContain(
          "`example …` for Example",
        );
        expect(yield* tool("example", "list")).toContain('c-dm-jordan "Jordan Lee"');

        // Asking stores the call; nothing reaches the channel until the user approves it.
        const asked = yield* tool("example", "send", "c-dm-jordan", "On", "it");
        expect(asked).toContain("the user must approve this");
        const [question] = yield* store.openQuestions(botId);
        expect(question?.text).toBe('Example: send as you to "Jordan Lee"\n\nOn it');
        expect(yield* tool("example", "read", "c-dm-jordan")).not.toContain("On it");
        const approved = yield* h.bot.answerQuestion({
          botId,
          questionId: question!.id,
          approve: true,
        });
        expect(approved.ok).toBe(true);
        expect(yield* tool("example", "read", "c-dm-jordan")).toContain("On it");

        // Approval resolves the call again: a channel turned off since runs nothing.
        yield* tool("example", "send", "c-dm-jordan", "Later");
        const [later] = yield* store.openQuestions(botId);
        yield* save(false, "ask");
        const lapsed = yield* h.bot.answerQuestion({ botId, questionId: later!.id, approve: true });
        expect(lapsed).toEqual({
          ok: false,
          output: "Example is off for you; the user can turn it on in your settings.",
        });

        yield* save(true, "allow");
        expect(yield* tool("example", "send", "Jordan Lee", "Sent", "now")).toContain(
          'Sent as the user to "Jordan Lee"',
        );
      }),
    ),
  );

  it.effect(
    "hands an Agent follow-up to a paused bot once and keeps its Agent link read-only",
    () =>
      withChat((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const other = yield* h.bot.createBot({ name: "Other", modelSelection: MODEL });
          const configure = (id: string, mentions: boolean) =>
            h.bot.saveSettings({
              botId: id,
              settings: {
                turnsPerDay: 100,
                connectors: {
                  example: {
                    enabled: true,
                    permissions: { send: "allow" },
                    config: { mentions },
                  },
                },
              },
            });
          const query = new URLSearchParams({ channelId: "example" });
          yield* configure(botId, false);
          expect((yield* h.bot.listHandlers(query)).default?.id).toBe(botId);
          yield* configure(other.botId, false);
          expect((yield* h.bot.listHandlers(query)).default).toBeNull();
          yield* configure(botId, true);
          yield* h.bot.setPaused({ botId, paused: true });
          expect(yield* h.bot.listHandlers(query)).toMatchObject({
            default: { id: botId, name: "Bot" },
            bots: [
              { id: botId, paused: true },
              { id: other.botId, paused: false },
            ],
          });
          const { store: inboxStore } = yield* InboxRuntime;
          const target = {
            channelId: "example",
            conversationId: "c-platform",
            anchorMessageId: "m-10",
            scope: "chain" as const,
          };
          const delegationId = delegationIdFor(target);
          const now = "2026-11-30T00:00:00.000Z";
          yield* inboxStore.saveDelegation({
            ...target,
            id: delegationId,
            createdAt: now,
            untilAt: null,
            preview: "Cache hit rate",
          });
          yield* inboxStore.addLink({
            ...target,
            delegationId,
            threadId: "agent-thread",
            projectId: "p",
            createdAt: now,
          });
          const attempts = yield* Effect.all(
            [
              h.bot.assignFollowUp({ ...target, pickedMessageId: "m-11", note: "Check the chart" }),
              h.bot.assignFollowUp({ ...target, pickedMessageId: "m-11", note: "Check the chart" }),
            ],
            { concurrency: 2 },
          );
          expect(attempts.map(({ created }) => created).sort()).toEqual([false, true]);
          expect(new Set(attempts.map(({ itemId }) => itemId)).size).toBe(1);
          expect(yield* inboxStore.getDelegation(delegationId)).toMatchObject({
            handler: { kind: "bot", id: botId, name: "Bot" },
          });
          expect(yield* inboxStore.linksForDelegation(delegationId)).toMatchObject([
            { threadId: "agent-thread" },
          ]);
          const store = h.runtime.existingStore()!;
          expect(yield* store.listThreads(botId)).toEqual([]);
          expect(yield* store.listItems(botId)).toMatchObject([
            { titlePending: true, note: "Check the chart", initialInstructions: "Check the chart" },
          ]);
          expect(yield* store.recentChat(botId, 10)).toMatchObject([
            {
              role: "event",
              text: "I saw the same on the staging cluster.",
              event: {
                kind: "handoff",
                channelId: "example",
                conversationId: "c-platform",
                conversationName: "Platform team",
                messageId: "m-11",
                instructions: "Check the chart",
              },
            },
          ]);
          h.shells.set("agent-thread", { latestRunId: "agent-run", status: "completed" });
          expect(
            yield* h.bot.runTool({
              bot: botId,
              argv: ["thread", "read", "agent-thread"],
              stdin: "",
            }),
          ).toContain("latest run");
          expect(
            (yield* httpFailure(
              h.bot.runTool({
                bot: botId,
                argv: ["thread", "send", "agent-thread", "Take over"],
                stdin: "",
              }),
            )).code,
          ).toBe("tool_error");
          expect(yield* store.queued(botId)).toMatchObject([
            {
              wakes: true,
              text: expect.stringMatching(/followup\.assigned .*agent-thread.*Check the chart/),
            },
          ]);
          expect(h.runs).toHaveLength(0);
          yield* h.bot.setPaused({ botId, paused: false });
          expect(h.runs).toHaveLength(1);
          expect(h.packets[0]).toContain("agent-thread");
          expect(h.packets[0]).toContain("send --reply-to m-10 -- c-platform");
          const { itemId } = attempts[0]!;
          expect(h.packets[0]).toContain(`item edit ${itemId} --title <title>`);
          yield* h.bot.runTool({
            bot: botId,
            argv: ["item", "edit", String(itemId), "--note", "Check staging"],
            stdin: "",
          });
          expect((yield* store.listItems(botId))[0]?.titlePending).toBe(true);
          yield* h.bot.runTool({
            bot: botId,
            argv: ["item", "edit", String(itemId), "--title", "Confirm the staging cache hit rate"],
            stdin: "",
          });
          expect((yield* store.listItems(botId))[0]).not.toHaveProperty("titlePending");
        }),
      ),
  );

  it.effect("refreshes Inbox handler status when the Bot changes its workspace item", () =>
    withChat((h) =>
      Effect.scoped(
        Effect.gen(function* () {
          const inbox = yield* Inbox.InboxOperations;
          const { store: inboxStore, hub } = yield* InboxRuntime;
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const target = {
            channelId: "example",
            conversationId: "c-platform",
            anchorMessageId: "m-10",
            scope: "chain" as const,
          };
          const delegationId = delegationIdFor(target);
          const at = "2026-11-30T00:00:00.000Z";
          yield* inboxStore.saveDelegation({
            ...target,
            id: delegationId,
            createdAt: at,
            untilAt: null,
            preview: "Cache hit rate",
            handler: { kind: "bot", id: botId, name: "Bot" },
          });
          const store = h.runtime.existingStore()!;
          const followUp = {
            ...target,
            delegationId,
            untilMessageId: null,
            untilAt: null,
            linkedThreadIds: [],
          };
          const { itemId: olderItem } = yield* store.assignFollowUp(
            botId,
            followUp,
            "Old item",
            "",
            at,
            () => "old",
          );
          yield* store.updateItem(botId, olderItem, { status: "done" }, at);
          const { itemId } = yield* store.assignFollowUp(
            botId,
            followUp,
            "Current item",
            "",
            at,
            () => "current",
          );
          const readStatus = inbox
            .listInbox(target.channelId)
            .pipe(
              Effect.map(({ delegations }) => delegations.find(({ id }) => id === delegationId)),
            );
          expect(yield* readStatus).toMatchObject({ handlerStatus: "open", settledAt: null });
          yield* Inbox.followBotFollowUps();
          const update = Effect.fnUntraced(function* (argv: string[]) {
            const refreshed = yield* Deferred.make<void>();
            yield* Effect.acquireRelease(
              hub.subscribe((event) => {
                if (event.type === "inbox" && event.channelId === target.channelId) {
                  Deferred.doneUnsafe(refreshed, Effect.void);
                }
              }),
              (unsubscribe) => unsubscribe,
            ).pipe(Effect.asVoid);
            yield* h.bot.runTool({ bot: botId, argv, stdin: "" });
            yield* Deferred.await(refreshed);
            return yield* readStatus;
          }, Effect.scoped);
          expect(
            yield* update(["item", "edit", String(itemId), "--status", "waiting"]),
          ).toMatchObject({ handlerStatus: "waiting", settledAt: null });
          expect(yield* update(["item", "done", String(olderItem)])).toMatchObject({
            handlerStatus: "waiting",
            settledAt: null,
          });
          expect(yield* update(["item", "done", String(itemId)])).toMatchObject({
            handlerStatus: "done",
            settledAt: expect.any(String),
          });
          const detail = yield* inbox.readDelegation(
            new URLSearchParams({
              channelId: target.channelId,
              delegationId,
            }),
          );
          expect(detail.delegation).toMatchObject({
            handlerStatus: "done",
            settledAt: expect.any(String),
          });
        }),
      ),
    ),
  );

  it.effect(
    "forces approval for follow-up sends, delivers the stored text, and settles the follow-up",
    () =>
      withChat((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          const inbox = yield* Inbox.InboxOperations;
          const inboxRuntime = yield* InboxRuntime;
          yield* h.bot.setPaused({ botId, paused: true });
          yield* h.bot.saveSettings({
            botId,
            settings: {
              turnsPerDay: 100,
              connectors: {
                example: {
                  enabled: true,
                  permissions: { send: "allow" },
                  config: { signature: "-- {bot}" },
                },
              },
            },
          });
          const channelId = "example";
          const conversationId = "c-dm-jordan";
          const { delegationId, itemId } = yield* h.bot.assignFollowUp({
            channelId,
            conversationId,
            anchorMessageId: "m-1",
            scope: "chain",
          });
          const tool = (...argv: string[]) =>
            h.bot.runTool({ bot: botId, argv: [channelId, ...argv], stdin: "" });
          expect(yield* tool("send", "c-random", "Unrelated")).toContain("Sent as the user");
          expect(yield* tool("send", conversationId, "Direct reply")).toContain(
            "the user must approve",
          );
          expect(yield* tool("read", conversationId)).not.toContain("Direct reply");
          const [direct] = yield* store.openQuestions(botId);
          yield* h.bot.answerQuestion({ botId, questionId: direct!.id, approve: false });

          expect(yield* tool("send", conversationId, "--reply-to", "m-1", "Stale reply")).toContain(
            "the user must approve",
          );
          const [stale] = yield* store.openQuestions(botId);
          yield* inbox.send({
            channelId,
            conversationId,
            text: "The user replied during approval.",
          });
          expect(
            yield* h.bot.answerQuestion({
              botId,
              questionId: stale!.id,
              approve: true,
            }),
          ).toMatchObject({
            ok: false,
            output: expect.stringContaining("the user wrote"),
          });
          expect(yield* tool("read", conversationId)).not.toContain("Stale reply");

          yield* TestClock.adjust(1_795_824_000_001);
          yield* tool("send", conversationId, "--reply-to", "m-1", "Approved reply");
          const [approved] = yield* store.openQuestions(botId);
          expect(approved).toMatchObject({
            canSettle: true,
            text: expect.stringContaining("Approved reply"),
            stdin: "Approved reply",
          });
          expect(
            yield* h.bot.answerQuestion({
              botId,
              questionId: approved!.id,
              approve: true,
              settle: true,
            }),
          ).toMatchObject({ ok: true });
          expect(yield* tool("read", conversationId, "--root", "m-1")).toContain("Approved reply");
          const receipts = (yield* store.recentChat(botId, 10)).filter(
            (line) => line.event?.kind === "sent",
          );
          expect(receipts).toMatchObject([
            {
              text: "Approved reply",
              event: {
                kind: "sent",
                channelId,
                channelName: expect.any(String),
                conversationId,
                messageId: expect.any(String),
              },
            },
          ]);
          expect((yield* store.queued(botId)).at(-1)?.text).toContain(
            "The user already sees a Sent receipt in chat; no further confirmation is needed.",
          );

          expect((yield* inboxRuntime.store.getDelegation(delegationId))?.settledAt).not.toBeNull();
          yield* reconcileFollowUps(channelId);
          expect((yield* store.listItems(botId))[0]?.status).toBe("done");
          yield* inbox.settle({ channelId, delegationId, settled: false });
          yield* reconcileFollowUps(channelId);
          yield* h.bot.runTool({ bot: botId, argv: ["item", "done", String(itemId)], stdin: "" });
          yield* reconcileFollowUps(channelId);
          expect((yield* inboxRuntime.store.getDelegation(delegationId))?.settledAt).not.toBeNull();
          expect((yield* store.listItems(botId))[0]?.status).toBe("done");
          yield* inbox.settle({ channelId, delegationId, settled: false });
          yield* reconcileFollowUps(channelId);
          expect((yield* store.listItems(botId))[0]?.status).toBe("open");
          expect((yield* store.getMemoryState(botId))?.done).toBe(2);
          yield* inbox.settle({ channelId, delegationId, settled: true });
          yield* reconcileFollowUps(channelId);
          expect((yield* store.getMemoryState(botId))?.done).toBe(3);
          yield* reconcileFollowUps(channelId);
          expect((yield* store.getMemoryState(botId))?.done).toBe(3);
          expect(
            (yield* store.queued(botId)).filter((event) =>
              event.text.startsWith("followup.assigned"),
            ),
          ).toHaveLength(1);
          expect(h.runs).toHaveLength(0);
        }),
      ),
  );

  it.effect("joins a message to the running turn when T3 steers it in", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        yield* h.sendAndDrain({ botId, text: "Start." });
        h.steerDelivery = "steered";
        const { messageId } = yield* h.sendAndDrain({ botId, text: "Also this." });
        const steered = (yield* h.runtime.existingStore()!.recentChat(botId, 10)).find(
          (message) => message.id === messageId,
        );
        expect(steered?.turnRunId).toBe(h.runs[0]!.runId);
        // Nothing waits, so the end of the turn starts no other.
        yield* endRun(h, botId, 0, "Done both.");
        expect(h.runs).toHaveLength(1);
      }),
    ),
  );

  it.effect("owns a thread before it launches, and lets it go when the launch fails", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const ownModel = { ...MODEL, options: [{ id: "effort", value: "medium" }] };
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: ownModel });
        const store = h.runtime.existingStore()!;
        const legacySettings = { ...(yield* store.getBot(botId))!.settings, threads: "ask" };
        yield* store.setSettings(botId, legacySettings);
        h.projects.push({ id: "p1", title: "Repo", workspaceRoot: "/repo" });
        const start = (prompt: string) =>
          h.bot.runTool({
            bot: botId,
            argv: [
              "thread",
              "start",
              "--project=Repo",
              "--new-item",
              prompt,
              "--follow",
              "now",
              prompt,
            ],
            stdin: "",
          });
        expect(yield* start("Fix --flaky tests")).toContain("started in Repo");
        expect(h.ownedAtLaunch).toEqual([true]);
        const [owned] = yield* store.listThreads(botId);
        expect(owned?.follow).toBe("now");
        expect(yield* store.listItems(botId)).toMatchObject([
          { id: owned?.itemId, title: "Fix --flaky tests", status: "open" },
        ]);
        expect(h.packets.at(-1)).toMatch(/<\/bot_context>\n\nFix --flaky tests$/);
        expect(h.packets.at(-1)).toContain(`## Item\n\n#${owned?.itemId} [open] Fix --flaky tests`);
        // Its own model, so its own effort rather than the provider's default.
        expect(h.models.at(-1)).toEqual(ownModel);

        const failed = yield* httpFailure(start("fail"));
        expect(failed.detail).toContain("did not start");
        expect(yield* store.listThreads(botId)).toHaveLength(1);
        expect(yield* store.listItems(botId)).toHaveLength(1);
        expect(h.runtime.ownedThreads.size).toBe(1);

        const oldLimits = { ...legacySettings, maxThreads: 1 };
        yield* store.setSettings(botId, oldLimits);
        expect(yield* store.getBot(botId)).toMatchObject({ settings: { turnsPerDay: 200 } });
        expect((yield* store.getBot(botId))?.settings).not.toHaveProperty("maxThreads");
        expect(yield* start("Another task")).toContain("started in Repo");
        expect(yield* store.openQuestions(botId)).toEqual([]);
        expect(yield* store.listThreads(botId)).toHaveLength(2);
      }),
    ),
  );

  it.effect("requires one bot-owned item or routine, and reopens items after launch", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Ops", modelSelection: MODEL });
        const other = yield* h.bot.createBot({ name: "Other", modelSelection: MODEL });
        h.projects.push({ id: "p1", title: "Repo", workspaceRoot: "/repo" });
        const store = h.runtime.existingStore()!;
        const old = "2000-01-01T00:00:00.000Z";
        const note = "";
        const done = yield* store.addItem(botId, { title: "Done", note }, old);
        yield* store.updateItem(botId, done, { status: "done" }, old);
        const aside = yield* store.addItem(botId, { title: "Waiting", note }, old);
        yield* store.updateItem(botId, aside, { status: "waiting" }, old);
        yield* store.setAsideStale("2001-01-01T00:00:00.000Z");
        const open = yield* store.addItem(botId, { title: "Check CI", note }, old);
        const foreignItem = yield* store.addItem(other.botId, { title: "Private", note }, old);
        const routine = {
          title: "Daily check",
          prompt: "Check CI",
          schedule: { type: "every", minutes: 60 },
          nextDueAt: null,
        } as const;
        const routineId = yield* store.addRoutine(botId, routine);
        const foreignRoutine = yield* store.addRoutine(other.botId, routine);
        const tool = (...argv: string[]) => h.bot.runTool({ bot: botId, argv, stdin: "" });
        const start = (flags: string[], prompt = "Go") =>
          tool("thread", "start", "--project=Repo", ...flags, prompt);
        const missing = (yield* httpFailure(start([]))).detail;
        expect(missing).toContain("--item <id>, --new-item <title>, or --routine <id>");
        expect(missing).toContain(`#${open} "Check CI"`);
        expect(missing).not.toMatch(/Done|Waiting|Private/);
        for (const flags of [
          [`--item=${done}`, `--routine=${routineId}`],
          [`--item=${done}`, `--item=${aside}`],
          ["--new-item", `--routine=${routineId}`],
          [`--item=${foreignItem}`],
          [`--routine=${foreignRoutine}`],
          ["--new-item=  "],
        ])
          yield* httpFailure(start(flags));
        expect(yield* store.listThreads(botId)).toEqual([]);
        yield* httpFailure(start([`--item=${done}`], "fail"));
        expect((yield* store.listItems(botId))[0]?.status).toBe("done");
        yield* start([`--item=#${done}`]);
        yield* start([`--item=${aside}`]);
        yield* start([`--routine=#${routineId}`]);
        const { threadId, runId } = h.runs.at(-1)!;
        h.shells.set(threadId, { latestRunId: runId, title: "Routine worker", status: "idle" });
        expect((yield* store.listItems(botId)).slice(0, 2)).toMatchObject([
          { status: "open", setAside: false },
          { status: "open", setAside: false },
        ]);
        expect(yield* store.listThreads(botId)).toMatchObject([
          { itemId: done, routineId: null },
          { itemId: aside, routineId: null },
          { itemId: null, routineId },
        ]);
        expect(yield* tool("workspace")).toContain(`for routine #${routineId}`);
        expect(yield* tool("thread", "list")).toContain(`for routine #${routineId}`);
      }),
    ),
  );

  it.effect("refuses a completed Inbox handoff and identifies its unfinished replacement", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Ops", modelSelection: MODEL });
        h.projects.push({ id: "p1", title: "Repo", workspaceRoot: "/repo" });
        const store = h.runtime.existingStore()!;
        const at = "2000-01-01T00:00:00.000Z";
        const assign = () =>
          store.assignFollowUp(
            botId,
            {
              channelId: "example",
              delegationId: "del-1",
              conversationId: "conv-1",
              anchorMessageId: "msg-1",
              scope: "chain",
              untilMessageId: null,
              untilAt: null,
              linkedThreadIds: [],
            },
            "Inbox follow-up",
            "",
            at,
            () => "assigned",
          );
        const { itemId } = yield* assign();
        yield* store.updateItem(botId, itemId, { status: "done" }, at);
        const start = h.bot.runTool({
          bot: botId,
          argv: ["thread", "start", "--project=Repo", `--item=${itemId}`, "Go"],
          stdin: "",
        });
        const blocked = (yield* httpFailure(start)).detail;
        expect(blocked).toContain(`Inbox follow-up item #${itemId} has ended`);
        expect(blocked).toContain("--new-item <title>");
        const replacement = yield* assign();
        expect((yield* httpFailure(start)).detail).toContain(
          `unfinished item #${replacement.itemId}`,
        );
        expect(yield* store.listThreads(botId)).toEqual([]);
      }),
    ),
  );

  it.effect("tells the bot when a thread's context fills, and sends fresh on --fresh", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const legacySettings = { ...(yield* store.getBot(botId))!.settings, threads: "ask" };
        yield* store.setSettings(botId, legacySettings);
        yield* store.addThread({
          threadId: "t1",
          botId,
          projectId: "p",
          itemId: null,
          follow: "now",
          createdAt: "t0",
        });
        h.shells.set("t1", { latestRunId: "r", status: "idle" });
        const tool = (...argv: string[]) => h.bot.runTool({ bot: botId, argv, stdin: "" });

        expect(yield* tool("thread", "read", "t1")).toContain("does not report context size");
        h.usage.set("t1", { usedTokens: 50_000, maxTokens: 200_000 });
        expect(yield* tool("thread", "send", "t1", "Next")).toBe("Sent (queued).");
        h.usage.set("t1", { usedTokens: 150_000, maxTokens: 200_000 });
        expect(yield* tool("thread", "read", "t1")).toContain("(75%). Give it more work with");
        expect(yield* tool("thread", "send", "t1", "Next")).toContain("--fresh");

        expect(yield* tool("thread", "send", "--fresh", "t1", "Goal: ship it")).toContain(
          "on a clean context",
        );
        expect(h.packets.at(-1)).toContain("</bot_context>\n\nGoal: ship it");
        expect(
          (yield* httpFailure(tool("thread", "send", "--context", "plan", "t1", "More"))).detail,
        ).toContain("The memory index and skill references are always included");
        // A fresh start never joins a running turn.
        expect(h.sends.map((send) => [send.mode, send.freshContext])).toEqual([
          ["auto", false],
          ["auto", false],
          ["queue", true],
        ]);
      }),
    ),
  );

  it.effect("persists the first user words and sends only the current words on a plain send", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Ops", modelSelection: MODEL });
        h.projects.push({ id: "p1", title: "Repo", workspaceRoot: "/repo" });
        const { files, botsDir } = h.runtime;
        const store = h.runtime.existingStore()!;
        yield* files.ensureWorkspace(botsDir, botId);
        yield* files.writeInstructions(botsDir, botId, "Keep releases healthy.");
        const fs = yield* FileSystem.FileSystem;
        const memory = files.memory.memoryPath(botsDir, botId);
        yield* fs.writeFileString(
          NodePath.join(memory, "plan.md"),
          "---\nname: Plan\ndescription: Release plan\nmetadata:\n  type: project\n---\ninternal plan content",
        );
        yield* files.memory.writeIndex(botsDir, botId);
        const entry = "- [Plan](plan.md) — Release plan";
        const tool = (...argv: string[]) => h.bot.runTool({ bot: botId, argv, stdin: "" });
        const at = "1970-01-01T00:00:00.000Z";
        yield* store.addChat({
          id: "before",
          botId,
          role: "bot",
          text: "Which release?",
          createdAt: at,
        });
        const original = "Ship  stable.\nUse the attached plan.";
        const unique = pendingAttachment("plan.png");
        const duplicate = pendingAttachment("same.txt");
        yield* stageAttachments(h, [unique, duplicate]);
        const { messageId } = yield* h.sendAndDrain({
          botId,
          text: original,
          attachments: [unique, duplicate],
        });
        h.steerDelivery = "steered";
        yield* h.sendAndDrain({ botId, text: "And keep staging." });
        const chat = yield* store.recentChat(botId, 10);
        const userFiles = chat.find((message) => message.id === messageId)!.attachments!;
        const explicitPath = resolveAttachmentPath({
          attachmentsDir: h.attachmentsDir,
          attachment: userFiles[1]!,
        })!;
        yield* tool(
          "thread",
          "start",
          "--project=Repo",
          "--new-item=Ship it",
          "--attach",
          explicitPath,
          "Ship it",
        );
        const launched = h.packets.at(-1)!;
        const [thread] = yield* store.listThreads(botId);
        const first = yield* store.forwardedUserWords(thread!.threadId);
        expect(first).toEqual([
          { id: messageId, text: original, attachments: userFiles, createdAt: at },
          { id: expect.any(String), text: "And keep staging.", createdAt: at },
        ]);
        expect(launched).toContain(`${original}\n\nAnd keep staging.`);
        expect(launched).not.toContain("Which release?");
        expect(launched).toContain("Keep releases healthy.");
        expect(launched).toContain(entry);
        expect(launched).not.toContain("internal plan content");
        expect(launched).not.toContain("t3bot");
        expect(launched).toContain(`under ${files.workspacePath(botsDir, botId)}`);
        expect(launched.endsWith("</bot_context>\n\nShip it")).toBe(true);
        expect(h.packetAttachments.at(-1)).toHaveLength(2);
        expect(h.packetAttachments.at(-1)?.[1]).toMatchObject({ name: "plan.png", type: "image" });

        yield* endRun(h, botId, 0, "Released. Should I announce it?");
        const delta = {
          ...pendingAttachment("announcement.txt"),
          type: "file",
          source: { _tag: "pasted-text" },
        } as const;
        yield* stageAttachments(h, [delta]);
        yield* h.sendAndDrain({ botId, text: "Announce it tomorrow.", attachments: [delta] });
        yield* tool("thread", "send", thread!.threadId, "Plain");
        const plain = h.packets.at(-1)!;
        expect(plain).toContain("Announce it tomorrow.");
        expect(plain).not.toContain("Released. Should I announce it?");
        expect(plain).not.toContain(original);
        expect(plain).not.toContain("Keep releases healthy.");
        expect(plain).not.toContain(entry);
        expect(h.packetAttachments.at(-1)).toMatchObject([
          { name: "announcement.txt", source: { _tag: "pasted-text" } },
        ]);
        const workThreadId = h.runs[0]!.threadId;
        const endBotTurn = (reply: string) =>
          endRun(
            h,
            botId,
            h.runs.findLastIndex((run) => run.threadId === workThreadId),
            reply,
          );
        yield* endBotTurn("Queued the announcement.");
        yield* TestClock.adjust(1);
        yield* h.sendAndDrain({ botId, text: "This was never forwarded." });
        yield* endBotTurn("Noted.");
        yield* TestClock.adjust(1);
        h.userMessages.set(thread!.threadId, [
          {
            id: "direct",
            text: "Do the announcement in this thread.",
            createdBy: "user",
            createdAt: DateTime.makeUnsafe(2),
            attachments: [],
          },
          {
            id: "notice",
            text: "Do not include this notice.",
            createdBy: "user",
            createdAt: DateTime.makeUnsafe(2),
            notification: {},
          },
          {
            id: "completion",
            text: "Do not include this completion.",
            createdBy: "user",
            createdAt: DateTime.makeUnsafe(2),
            delegatedCompletion: {},
          },
          {
            id: "compaction",
            text: "Do not include this compaction.",
            createdBy: "user",
            createdAt: DateTime.makeUnsafe(2),
            idleCompaction: {},
          },
          {
            id: "system",
            text: "Do not include this system message.",
            createdBy: "system",
            createdAt: DateTime.makeUnsafe(2),
          },
        ]);
        yield* TestClock.adjust(1);
        yield* h.bot.handBack({ botId, threadId: thread!.threadId });
        yield* endBotTurn("Ready.");
        yield* h.sendAndDrain({ botId, text: "Then publish the changelog." });
        yield* tool("thread", "send", "--fresh", thread!.threadId, "Again");
        const firstFresh = h.packets.at(-1)!;
        yield* tool("thread", "send", "--fresh", thread!.threadId, "Again");
        expect(h.packets.at(-1)).toBe(firstFresh);
        yield* endBotTurn("Changelog assigned.");
        yield* tool("thread", "send", "--fresh", thread!.threadId, "Again");
        const fresh = h.packets.at(-1)!;
        expect(fresh).toBe(firstFresh);
        const expected = [
          original,
          "And keep staging.",
          "Announce it tomorrow.",
          "Do the announcement in this thread.",
          "Then publish the changelog.",
        ];
        const positions = expected.map((words) => {
          expect(fresh.split(words)).toHaveLength(2);
          return fresh.indexOf(words);
        });
        expect(positions).toEqual(positions.toSorted((a, b) => a - b));
        expect(fresh).not.toContain("This was never forwarded.");
        expect(fresh).not.toContain("Do not include this");
        expect(fresh).not.toContain("Which release?");
        expect(fresh).not.toContain("Released. Should I announce it?");
        expect(fresh).toContain(entry);
        expect(fresh.endsWith("\n\nAgain")).toBe(true);
        expect(h.packetAttachments.at(-1)?.map((attachment) => attachment.name)).toEqual([
          "plan.png",
          "same.txt",
          "announcement.txt",
        ]);
        expect(
          (yield* httpFailure(tool("thread", "start", "--project=Repo", "--context=plan", "Go")))
            .detail,
        ).toContain("The memory index and skill references are always included");
      }),
    ),
  );

  it.effect("preserves a legacy thread's first words with no forwarding records", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Ops", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const threadId = "legacy";
        yield* store.addThread({
          threadId,
          botId,
          projectId: "p",
          itemId: null,
          follow: "attention",
          createdAt: "1970-01-01T00:00:00.000Z",
          firstUserWords: { messages: [{ id: "old", text: "Keep the original release." }] },
        });
        h.userMessages.set(threadId, [
          {
            id: "direct-old",
            text: "Use the old branch.",
            createdBy: "user",
            createdAt: DateTime.makeUnsafe(1),
            attachments: [],
          },
          {
            id: "direct-same-text",
            text: "Keep the original release.",
            createdBy: "user",
            createdAt: DateTime.makeUnsafe(1),
            attachments: [],
          },
        ]);
        yield* TestClock.adjust(2);
        yield* store.updateThread(
          threadId,
          { handedBackAt: "1970-01-01T00:00:00.002Z" },
          "1970-01-01T00:00:00.002Z",
        );
        yield* h.bot.runTool({
          bot: botId,
          argv: ["thread", "send", "--fresh", threadId, "Continue"],
          stdin: "",
        });
        const fresh = h.packets.at(-1)!;
        expect(fresh).toMatch(/Keep the original release\.[\s\S]*Use the old branch\./);
        expect(fresh.split("Keep the original release.")).toHaveLength(3);
      }),
    ),
  );

  it.effect("includes the latest three earlier threads on the same item", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Ops", modelSelection: MODEL });
        h.projects.push({ id: "p1", title: "Repo", workspaceRoot: "/repo" });
        const tool = (...argv: string[]) => h.bot.runTool({ bot: botId, argv, stdin: "" });
        const store = h.runtime.existingStore()!;
        yield* tool("item", "add", "--note", "Item note.", "Item title");
        const [item] = yield* store.listItems(botId);
        const start = (title: string, itemId: number) =>
          tool(
            "thread",
            "start",
            "--project=Repo",
            "--item",
            String(itemId),
            "--title",
            title,
            "Task",
          );
        for (const n of [1, 2, 3, 4, 5, 6]) {
          yield* start(`Worker ${n}`, item!.id);
          const { threadId, runId } = h.runs.at(-1)!;
          h.shells.set(threadId, { latestRunId: runId, status: "idle", title: `Worker ${n}` });
          h.replies.set(runId, `Assistant reply ${n}`);
        }
        const started = h.packets.at(-1)!;
        expect(started).toContain(`## Item\n\n#${item!.id} [open] Item title - Item note.`);
        expect(started).toContain("Worker 5\nAssistant reply 5");
        expect(started).toContain("Worker 4\nAssistant reply 4");
        expect(started).toContain("Worker 3\nAssistant reply 3");
        expect(started).not.toContain("Worker 2");
        expect(started).not.toContain("## User's words");

        const earlier = h.runs[3]!;
        yield* tool("thread", "send", "--fresh", earlier.threadId, "Fresh task");
        const rebuilt = h.packets.at(-1)!;
        expect(rebuilt).toContain("Worker 3\nAssistant reply 3");
        expect(rebuilt).toContain("Worker 1\nAssistant reply 1");
        expect(rebuilt).not.toContain("Worker 4");
        expect(rebuilt).not.toContain("Worker 5");
      }),
    ),
  );

  it.effect("replays an old start approval without borrowing the active turn's user messages", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Ops", modelSelection: MODEL });
        h.projects.push({ id: "p1", title: "Repo", workspaceRoot: "/repo" });
        const store = h.runtime.existingStore()!;
        yield* h.runtime.files.writeInstructions(h.runtime.botsDir, botId, "Run tests.");
        const questionId = yield* store.addQuestion({
          botId,
          text: "Start a thread?",
          argv: ["thread", "start", "--project=Repo", "--new-item=Old task", "Old task"],
          stdin: "",
          createdAt: "1970-01-01T00:00:00.000Z",
          expiresAt: "2000-01-01T00:00:00.000Z",
        });
        yield* h.sendAndDrain({ botId, text: "Unrelated current message." });
        yield* h.bot.answerQuestion({ botId, questionId, approve: true });
        expect(h.packets.at(-1)).toContain("Run tests.");
        expect(h.packets.at(-1)).toContain("Old task");
        expect(h.packets.at(-1)).not.toContain("Unrelated current message.");
        expect(h.packets.at(-1)).not.toContain("## User's words");
        const [thread] = yield* store.listThreads(botId);
        expect(yield* store.firstUserWords(thread!.threadId)).toBeNull();
      }),
    ),
  );

  it.effect("starts its own turn fresh when the work thread's context is nearly full", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        yield* h.sendAndDrain({ botId, text: "Hi" });
        yield* endRun(h, botId, 0, "Hello.");
        const workThreadId = (yield* h.runtime.existingStore()!.getBot(botId))!.workThreadId!;
        h.usage.set(workThreadId, { usedTokens: 100_000, maxTokens: 200_000 });
        yield* h.sendAndDrain({ botId, text: "Next" });
        yield* endRun(h, botId, 1, "Ok.");
        expect(h.sends.at(-1)).toEqual({ mode: "queue", freshContext: false });
        h.usage.set(workThreadId, { usedTokens: 150_000, maxTokens: 200_000 });
        yield* h.sendAndDrain({ botId, text: "And now?" });
        expect(h.sends.at(-1)).toEqual({ mode: "queue", freshContext: true });
        expect(h.packets.at(-1)).toContain("How to act: only through");
      }),
    ),
  );

  it.effect("renames the bot and moves it and its threads to the models the user picks", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Ops", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        h.projects.push({ id: "p1", title: "Repo", workspaceRoot: "/repo" });
        yield* h.sendAndDrain({ botId, text: "Hi" });
        yield* endRun(h, botId, 0, "Hello.");
        const workThreadId = (yield* store.getBot(botId))!.workThreadId!;
        const limits = { turnsPerDay: 100 };
        const codex = {
          instanceId: "codex",
          model: "gpt-5.5",
          options: [{ id: "effort", value: "high" }],
        };

        yield* h.bot.saveSettings({ botId, name: " DevOps ", settings: limits });
        expect((yield* store.getBot(botId))?.name).toBe("DevOps");
        expect(h.titles).toEqual([{ threadId: workThreadId, title: "DevOps (bot)" }]);
        expect((yield* store.queued(botId)).map((event) => event.text)).toEqual([
          "The user renamed you from Ops to DevOps.",
        ]);
        expect(
          (yield* httpFailure(h.bot.saveSettings({ botId, name: " ", settings: limits }))).detail,
        ).toContain("Name the bot");

        // Its threads run on the model set for them, effort included, unless it names another.
        yield* h.bot.saveSettings({ botId, settings: { ...limits, threadModel: codex } });
        const start = (...flags: string[]) =>
          h.bot.runTool({
            bot: botId,
            argv: ["thread", "start", "--project=Repo", "--new-item=Go", ...flags, "Go"],
            stdin: "",
          });
        yield* start();
        expect(h.models.at(-1)).toEqual(codex);
        yield* start("--provider", MODEL.instanceId, "--model", MODEL.model);
        expect(h.models.at(-1)).toEqual({ instanceId: MODEL.instanceId, model: MODEL.model });
        expect(yield* h.bot.runTool({ bot: botId, argv: ["help"], stdin: "" })).toContain(
          "runs on --provider codex --model gpt-5.5",
        );
        yield* h.bot.saveSettings({ botId, settings: { ...limits, threadModel: null } });
        yield* start();
        expect(h.models.at(-1)).toEqual(MODEL);

        // Its own turns move to another provider on a fresh session, not a handed-over one.
        yield* h.bot.saveSettings({ botId, modelSelection: codex, settings: limits });
        expect((yield* store.getBot(botId))?.modelSelection).toEqual(codex);
        yield* h.sendAndDrain({ botId, text: "Still there?" });
        expect(h.sends.at(-1)).toEqual({ mode: "queue", freshContext: true });
      }),
    ),
  );

  it.effect("accepts a tool call only with the token of a bot that exists", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const token = yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(h.runtime.botsDir, botId, "token"), "utf8"),
        );
        const call = (bot: string, given: string) =>
          h.bot.authenticateTool(`Bearer ${given}`, { bot, argv: ["help"], stdin: "" });
        expect((yield* call(botId, token)).bot).toBe(botId);
        expect((yield* httpFailure(call(botId, "wrong"))).status).toBe(401);
        // A token file outside any stored bot is never read.
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(h.runtime.botsDir, "token"), "planted"),
        );
        expect((yield* httpFailure(call(".", "planted"))).status).toBe(401);
      }),
    ),
  );

  it.effect("shows only memory files inside the bot's folder, not where a link points", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const memory = NodePath.join(h.runtime.botsDir, botId, "workspace", "memory");
        const outside = NodePath.join(h.runtime.botsDir, "secret.txt");
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(NodePath.join(memory, "plan.md"), "Plan");
          await NodeFSP.writeFile(outside, "secret");
          await NodeFSP.symlink(outside, NodePath.join(memory, "link.md"));
        });
        const read = (name: string) =>
          h.bot.readWorkspaceFile(new URLSearchParams({ botId, kind: "memory", name }));
        expect((yield* read("plan.md")).text).toBe("Plan");
        expect((yield* httpFailure(read("link.md"))).status).toBe(404);
        expect((yield* httpFailure(read("../secret.txt"))).status).toBe(400);
      }),
    ),
  );

  it.effect(
    "reports what changed while the server was down and yields only while a user turn is active",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          for (const threadId of ["t-down", "t-taken"]) {
            yield* store.addThread({
              threadId,
              botId,
              projectId: "p",
              itemId: null,
              follow: "attention",
              createdAt: "t0",
            });
            h.runtime.ownedThreads.set(threadId, botId);
          }
          h.shells.set("t-down", { latestRunId: "r1", status: "failed" });
          yield* reconcileThreads();
          yield* reconcileThreads();
          expect(h.runs).toHaveLength(1);
          expect(h.packets[0]).toContain("Thread t-down failed");

          yield* h.bot.finishRun(botId, h.runs[0]!.runId, "completed");
          yield* store.updateThread("t-taken", { takenOver: true }, "t0");
          h.runs.push({ threadId: "t-taken", runId: "r2" });
          h.userMessages.set("t-taken", [
            {
              createdBy: "user",
              runId: "r2",
              text: "Please also check the migration",
              createdAt: DateTime.makeUnsafe(0),
            },
          ]);
          const run = (status: string) =>
            ({ type: "run.updated", threadId: "t-taken", payload: { id: "r2", status } }) as never;
          const send = () =>
            h.bot.runTool({
              bot: botId,
              argv: ["thread", "send", "t-taken", "Carry on"],
              stdin: "",
            });
          for (const status of ["queued", "running"] as const) {
            h.runStatus.set("r2", status);
            yield* followThreads(Stream.make(run(status)));
            expect((yield* httpFailure(send())).detail).toContain(
              "Wait for it to finish, then use `thread read`",
            );
          }
          h.replies.set("r2", "The migration is safe");
          h.runStatus.set("r2", "failed");
          yield* followThreads(Stream.make(run("failed")));
          expect(h.packets.at(-1)).toContain("The user added a message directly in this thread");
          expect(h.packets.at(-1)).toContain("Please also check the migration");
          expect(h.packets.at(-1)).toContain("The migration is safe");
          expect(yield* send()).toContain("Sent");
        }),
      ),
  );

  it.effect(
    "reopens a done or set-aside item on a direct user run and preserves a settled inbox follow-up",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          const oldAt = "2026-01-01T00:00:00.000Z";
          const userRun = (threadId: string, status: "running" | "failed") => {
            const runId = `${threadId}-run`;
            h.runtime.ownedThreads.set(threadId, botId);
            h.userMessages.set(threadId, [
              {
                runId,
                createdBy: "user",
                createdAt: DateTime.makeUnsafe(0),
                text: "User follow-up",
              },
            ]);
            return followThreads(
              Stream.make({
                type: "run.updated",
                threadId,
                payload: { id: runId, status },
              } as never),
            );
          };

          const doneItemId = yield* store.addItem(
            botId,
            { title: "Done item", note: "finished earlier" },
            oldAt,
          );
          yield* store.updateItem(botId, doneItemId, { status: "done" }, oldAt);
          yield* store.addThread({
            threadId: "t-done",
            botId,
            projectId: "p",
            itemId: doneItemId,
            follow: "attention",
            createdAt: oldAt,
          });
          yield* store.updateThread("t-done", { takenOver: true }, oldAt);

          yield* h.bot.handBack({ botId, threadId: "t-done" });
          expect(
            (yield* store.listItems(botId)).find((item) => item.id === doneItemId)?.status,
          ).toBe("done");
          yield* userRun("t-done", "running");
          const reopened = (yield* store.listItems(botId)).find((item) => item.id === doneItemId);
          expect(reopened).toMatchObject({ status: "open", setAside: false });
          expect(reopened?.updatedAt).not.toBe(oldAt);
          expect(h.packets).toHaveLength(0);

          const asideItemId = yield* store.addItem(botId, { title: "Aside item", note: "" }, oldAt);
          yield* store.setAsideStale("2026-02-01T00:00:00.000Z");
          expect(
            (yield* store.listItems(botId)).find((item) => item.id === asideItemId)?.setAside,
          ).toBe(true);
          yield* store.addThread({
            threadId: "t-aside",
            botId,
            projectId: "p",
            itemId: asideItemId,
            follow: "attention",
            createdAt: oldAt,
          });
          yield* store.updateThread("t-aside", { takenOver: true }, oldAt);

          yield* userRun("t-aside", "running");
          const reopenedAside = (yield* store.listItems(botId)).find(
            (item) => item.id === asideItemId,
          );
          expect(reopenedAside).toMatchObject({ status: "open", setAside: false });
          expect(reopenedAside?.updatedAt).not.toBe(oldAt);

          const followUp = {
            channelId: "example",
            delegationId: "del-1",
            conversationId: "conv-1",
            anchorMessageId: "msg-1",
            scope: "chain" as const,
            untilMessageId: null,
            untilAt: null,
            linkedThreadIds: [],
          };
          const { itemId: followUpItemId } = yield* store.assignFollowUp(
            botId,
            followUp,
            "Inbox follow-up",
            "",
            oldAt,
            () => "assigned",
          );
          yield* store.updateItem(botId, followUpItemId, { status: "done" }, oldAt);
          yield* store.addThread({
            threadId: "t-followup",
            botId,
            projectId: "p",
            itemId: followUpItemId,
            follow: "attention",
            createdAt: oldAt,
          });
          yield* store.updateThread("t-followup", { takenOver: true }, oldAt);

          yield* userRun("t-followup", "failed");
          const settledFollowUp = (yield* store.listItems(botId)).find(
            (item) => item.id === followUpItemId,
          );
          expect(settledFollowUp).toMatchObject({ status: "done", setAside: false });
          expect(h.packets.at(-1)).toContain("User follow-up");
        }),
      ),
  );

  it.effect("reopens an item on a new steer without reopening it again on replay", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const at = "2026-11-28T00:00:00Z";
        const itemId = yield* store.addItem(botId, { title: "Item", note: "" }, at);
        yield* store.addThread({
          threadId: "steered",
          botId,
          projectId: "p",
          itemId,
          follow: "routine",
          createdAt: at,
        });
        h.runtime.ownedThreads.set("steered", botId);
        yield* store.updateThread(
          "steered",
          { lastRunKey: "running-worker:running", status: "running" },
          at,
        );
        yield* store.updateItem(botId, itemId, { status: "done" }, at);
        const message = {
          id: "user-steer",
          createdBy: "user",
          role: "user",
          runId: "running-worker",
          createdAt: DateTime.makeUnsafe(at),
          text: "Also cover Windows",
          attachments: [],
        };
        h.userMessages.set("steered", [message]);
        const emit = (payload: typeof message) =>
          followThreads(
            Stream.make({ type: "message.updated", threadId: "steered", payload } as never),
          );
        yield* emit(message);
        expect((yield* store.listItems(botId))[0]?.status).toBe("open");

        yield* store.updateItem(botId, itemId, { status: "done" }, at);
        yield* emit(message);
        yield* followThreads(
          Stream.make({
            type: "run.updated",
            threadId: "steered",
            payload: { id: "running-worker", status: "completed" },
          } as never),
        );
        expect((yield* store.listItems(botId))[0]?.status).toBe("done");
      }),
    ),
  );

  it.effect(
    "keeps user input across a held run and releases it once with the continuation reply",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          const at = "2026-11-28T00:00:00Z";
          yield* store.addThread({
            threadId: "held-worker",
            botId,
            projectId: "p",
            itemId: null,
            follow: "routine",
            createdAt: at,
          });
          h.runtime.ownedThreads.set("held-worker", botId);
          h.userMessages.set("held-worker", [
            {
              id: "user-held",
              runId: "initial",
              createdBy: "user",
              text: "Check the nested task",
              createdAt: DateTime.makeUnsafe(at),
            },
          ]);
          const run = (id: string, status: string) =>
            ({
              type: "run.updated",
              threadId: "held-worker",
              payload: {
                id,
                status,
                ...(id === "continuation" ? { restartContinuationOfRunId: "initial" } : {}),
              },
            }) as never;
          h.shells.set("held-worker", {
            latestRunId: "initial",
            status: "completed",
            pendingBackgroundTasks: [{ taskId: "task", kind: "subagent", awaited: true }],
          });
          yield* followThreads(Stream.make(run("initial", "completed")));
          expect((yield* store.getThread("held-worker"))?.lastRunKey).toBe("initial:held");
          expect(yield* store.queued(botId)).toEqual([]);
          yield* followThreads(Stream.make(run("unrelated-queued", "cancelled")));
          expect((yield* store.queued(botId)).map(({ text }) => text)).toEqual([
            expect.stringContaining("cancelled"),
          ]);
          expect((yield* store.queued(botId))[0]?.text).not.toContain("Check the nested task");
          expect((yield* store.getThread("held-worker"))?.heldSourceRunId).toBe("initial");
          expect(yield* store.workerRunWasReported("held-worker", "initial")).toBe(false);
          h.shells.set("held-worker", { latestRunId: "continuation", status: "running" });
          yield* followThreads(
            Stream.make(run("continuation", "running"), run("initial", "completed")),
          );
          expect(yield* store.queued(botId)).toHaveLength(1);
          h.shells.set("held-worker", { latestRunId: "continuation", status: "completed" });
          h.replies.set("continuation", "The nested task is complete");
          yield* followThreads(
            Stream.make(
              run("continuation", "completed"),
              run("continuation", "completed"),
              run("initial", "completed"),
            ),
          );
          const events = yield* store.queued(botId);
          expect(events).toHaveLength(2);
          expect(events[1]?.text).toContain("Check the nested task");
          expect(events[1]?.text).toContain("The nested task is complete");
          expect((yield* store.getThread("held-worker"))?.heldSourceRunId).toBeNull();
          expect(yield* store.workerRunWasReported("held-worker", "initial")).toBe(true);
        }),
      ),
  );

  it.effect.each(["running", "unread-steer"] as const)(
    "yields to a racing direct user %s and cleans the staged file and its claim",
    (kind) =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          const at = "2026-11-28T00:00:00Z";
          yield* store.addThread({
            threadId: "racing-worker",
            botId,
            projectId: "p",
            itemId: null,
            follow: "routine",
            createdAt: at,
          });
          const source = NodePath.join(h.runtime.botsDir, "example.txt");
          yield* Effect.promise(() => NodeFSP.writeFile(source, "Example attachment"));
          yield* Effect.promise(() => NodeFSP.mkdir(h.attachmentsDir, { recursive: true }));
          const files = () =>
            Effect.promise(async () =>
              (await NodeFSP.readdir(h.attachmentsDir, { recursive: true, withFileTypes: true }))
                .filter((entry) => entry.isFile())
                .map((entry) => entry.name),
            );
          const threads = yield* ThreadManagement.ThreadManagementService;
          const ready = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          h.beforeOwnedSend = Effect.fnUntraced(function* (input) {
            yield* Deferred.succeed(ready, undefined);
            yield* Deferred.await(release);
            expect(input.yieldToDirectUser).toBe(true);
            const pending = yield* hasPendingDirectUserTurn((fields, filter) =>
              threads.getProjectThreadRecords(input, fields, filter).pipe(Effect.orDie),
            );
            expect(pending).toBe(true);
            return yield* new OrchestratorCommandRejectedError({
              commandId: input.commandId,
              commandType: "message.dispatch",
              cause: BOT_USER_TURN_BUSY,
            });
          });
          const send = h.bot.runTool({
            bot: botId,
            argv: [
              "thread",
              "send",
              "--follow=now",
              "--attach",
              source,
              "racing-worker",
              "Bot instruction",
            ],
            stdin: "",
          });
          const sending = yield* httpFailure(send).pipe(Effect.forkChild);
          yield* Deferred.await(ready);
          expect((yield* store.getThread("racing-worker"))?.follow).toBe("now");
          expect(yield* files()).toHaveLength(2);
          h.runStatus.set("direct", kind === "running" ? "running" : "completed");
          if (kind === "unread-steer")
            h.steerItems.set("racing-worker", [
              {
                type: "user_message",
                messageId: "direct",
                runId: "direct",
                inputIntent: "steer",
                status: "pending",
              },
            ]);
          h.runs.push({ threadId: "racing-worker", runId: "direct" });
          h.userMessages.set("racing-worker", [
            {
              id: "direct",
              runId: "direct",
              createdBy: "user",
              createdAt: DateTime.makeUnsafe(at),
            },
          ]);
          yield* Deferred.succeed(release, undefined);
          expect((yield* Fiber.join(sending)).detail).toBe(BOT_USER_TURN_BUSY);
          expect(yield* files()).toEqual([]);
          expect(h.sends).toEqual([]);

          h.beforeOwnedSend = () => Effect.die("The early guard must refuse before intake");
          expect((yield* httpFailure(send)).detail).toBe(BOT_USER_TURN_BUSY);
          expect((yield* store.getThread("racing-worker"))?.follow).toBe("routine");
          expect(yield* files()).toEqual([]);
        }),
      ),
  );

  it.effect("reads direct user input and sends in the worker's new project after a move", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const at = "2026-11-28T00:00:00Z";
        const oldProject = ProjectId.make("old-project");
        const newProject = ProjectId.make("new-project");
        const threadId = "moving-worker";
        yield* store.addThread({
          threadId,
          botId,
          projectId: oldProject,
          itemId: null,
          follow: "routine",
          createdAt: at,
        });
        h.runtime.ownedThreads.set(threadId, botId);
        const published: BotEvent[] = [];
        const unsubscribe = h.runtime.subscribe((event) => published.push(event));
        h.shells.set(threadId, { latestRunId: "run", status: "completed", projectId: newProject });
        yield* followThreads(
          Stream.make({
            type: "thread.metadata-updated",
            threadId,
            payload: { projectId: newProject },
          } as never),
        );
        unsubscribe();
        expect((yield* store.getThread(threadId))?.projectId).toBe(newProject);
        expect(published).toEqual([{ type: "bots", botId }]);

        h.userMessages.set(threadId, [
          {
            id: "user",
            runId: "run",
            createdBy: "user",
            text: "Use the new project",
            createdAt: DateTime.makeUnsafe(at),
          },
        ]);
        h.replies.set("run", "Checked the new checkout");
        yield* followThreads(
          Stream.make({
            type: "run.updated",
            threadId,
            payload: { id: "run", status: "completed" },
          } as never),
        );
        const event = (yield* store.queued(botId)).at(-1)?.text;
        expect(event).toContain("Use the new project");
        expect(event).toContain("Checked the new checkout");
        h.beforeOwnedSend = (input) =>
          Effect.sync(() => {
            expect(input.projectId).toBe(newProject);
          });
        expect(
          yield* h.bot.runTool({
            bot: botId,
            argv: ["thread", "send", threadId, "Continue"],
            stdin: "",
          }),
        ).toContain("Sent");
      }),
    ),
  );

  it.effect("invalidates the Bot list on guest submission, handling, and share closure", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const threadId = "guest-worker";
        yield* store.addThread({
          threadId,
          botId,
          projectId: "p",
          itemId: null,
          follow: "routine",
          createdAt: "2026-11-28T00:00:00Z",
        });
        h.runtime.ownedThreads.set(threadId, botId);
        const published: BotEvent[] = [];
        const unsubscribe = h.runtime.subscribe((event) => published.push(event));
        for (const pendingGuestMessageCount of [1, 0, undefined]) {
          h.shells.set(threadId, {
            latestRunId: "run",
            status: "completed",
            ...(pendingGuestMessageCount === undefined ? {} : { pendingGuestMessageCount }),
          });
          yield* followThreads(
            Stream.make({ type: "thread.guest-share-updated", threadId } as never),
          );
          expect(
            (yield* h.bot.listBots()).bots[0]?.shortcuts?.map(({ threadId }) => threadId),
          ).toEqual(pendingGuestMessageCount === 1 ? [threadId] : []);
        }
        unsubscribe();
        expect(published).toEqual(Array.from({ length: 3 }, () => ({ type: "bots", botId })));
      }),
    ),
  );

  it.effect(
    "forgets rejected and consumed steer attribution but keeps unread steer attribution",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          const routineId = yield* store.addRoutine(botId, {
            title: "Routine",
            prompt: "Check it",
            schedule: { type: "daily", time: "09:00" },
            nextDueAt: null,
          });
          const threadId = "routine-steer-worker";
          yield* store.addThread({
            threadId,
            botId,
            routineId,
            projectId: "p",
            itemId: null,
            follow: "routine",
            createdAt: "2026-11-28T00:00:00Z",
          });
          h.runtime.ownedThreads.set(threadId, botId);
          yield* h.bot.runRoutineNow({ botId, routineId });
          const send = () =>
            h.bot.runTool({
              bot: botId,
              argv: ["thread", "send", threadId, "Check this"],
              stdin: "",
            });
          let recordedId = "";
          const before = (input: ThreadManagement.ThreadManagementSendInput) =>
            Effect.gen(function* () {
              recordedId = input.messageId;
              expect(
                yield* store.routineWorkerFiring(threadId, recordedId).pipe(Effect.orDie),
              ).not.toBeNull();
            });
          h.beforeOwnedSend = Effect.fnUntraced(function* (input) {
            yield* before(input);
            return yield* new OrchestratorCommandRejectedError({
              commandId: input.commandId,
              commandType: "message.dispatch",
              cause: "Thread stopped",
            });
          });
          yield* httpFailure(send());
          expect(yield* store.routineWorkerFiring(threadId, recordedId)).toBeNull();

          const steer = (read: boolean) =>
            Effect.fnUntraced(function* (input: ThreadManagement.ThreadManagementSendInput) {
              yield* before(input);
              return {
                delivery: "steered",
                run: { id: "active-run", userMessageId: "active-root" },
                message: { attachments: [] },
                read,
              } as never;
            });
          h.beforeOwnedSend = steer(true);
          yield* send();
          expect(yield* store.routineWorkerFiring(threadId, recordedId)).toBeNull();

          h.beforeOwnedSend = steer(false);
          yield* send();
          expect(yield* store.routineWorkerFiring(threadId, recordedId)).not.toBeNull();
          const startedAt = DateTime.makeUnsafe("2026-11-28T00:00:00Z");
          const observe = (status: "pending" | "completed", completedAt: DateTime.Utc | null) =>
            followThreads(
              Stream.make({
                type: "turn-item.updated",
                threadId,
                payload: {
                  type: "user_message",
                  inputIntent: "steer",
                  messageId: recordedId,
                  createdBy: "system",
                  status,
                  startedAt,
                  completedAt,
                },
              } as never),
            );
          yield* observe("pending", null);
          expect(yield* store.routineWorkerFiring(threadId, recordedId)).not.toBeNull();
          yield* observe("completed", DateTime.add(startedAt, { seconds: 1 }));
          expect(yield* store.routineWorkerFiring(threadId, recordedId)).toBeNull();
        }),
      ),
  );

  it.effect("reopens a done item from the workspace, but not a settled inbox followUp", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const oldAt = "2026-01-01T00:00:00.000Z";
        const itemId = yield* store.addItem(botId, { title: "Done item", note: "" }, oldAt);
        yield* store.updateItem(botId, itemId, { status: "done" }, oldAt);

        yield* h.bot.reopenItem({ botId, itemId });
        expect((yield* store.listItems(botId)).find((item) => item.id === itemId)).toMatchObject({
          status: "open",
          setAside: false,
        });

        const { itemId: followUpItemId } = yield* store.assignFollowUp(
          botId,
          {
            channelId: "example",
            delegationId: "del-1",
            conversationId: "conv-1",
            anchorMessageId: "msg-1",
            scope: "chain",
            untilMessageId: null,
            untilAt: null,
            linkedThreadIds: [],
          },
          "Inbox follow-up",
          "",
          oldAt,
          () => "assigned",
        );
        yield* store.updateItem(botId, followUpItemId, { status: "done" }, oldAt);
        const rejection = yield* Effect.flip(h.bot.reopenItem({ botId, itemId: followUpItemId }));
        expect(rejection).toMatchObject({ code: "bad_request" });
        expect(
          (yield* store.listItems(botId)).find((item) => item.id === followUpItemId)?.status,
        ).toBe("done");
      }),
    ),
  );

  it.effect("attributes a completed run to direct user input, excluding T3 messages", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        for (const [threadId, message] of [
          // The user typed here while the server was down; only the end of their run is seen.
          ["t-user-down", { createdBy: "user" }],
          // Messages T3 writes with the user role are not the user's.
          ["t-notified", { createdBy: "user", notification: {} }],
          ["t-delegated", { createdBy: "user", delegatedCompletion: {} }],
          ["t-compacted", { createdBy: "user", idleCompaction: {} }],
        ] as const) {
          yield* store.addThread({
            threadId,
            botId,
            projectId: "p",
            itemId: null,
            follow: "routine",
            createdAt: "t0",
          });
          h.runtime.ownedThreads.set(threadId, botId);
          h.userMessages.set(threadId, [
            {
              ...message,
              runId: `${threadId}-run`,
              text: threadId,
              createdAt: DateTime.makeUnsafe(0),
            },
          ]);
          h.shells.set(threadId, { latestRunId: `${threadId}-run`, status: "completed" });
        }
        yield* reconcileThreads();
        const queued = (yield* store.queued(botId)).map((event) => event.text);
        expect(queued).toContainEqual(
          expect.stringContaining(
            "Thread t-user-down completed. The user added a message directly",
          ),
        );
        expect((yield* store.getThread("t-user-down"))?.takenOver).toBe(false);
        for (const threadId of ["t-notified", "t-delegated", "t-compacted"]) {
          expect((yield* store.getThread(threadId))?.takenOver).toBe(false);
          expect(
            queued.find((event) => event.includes(`Thread ${threadId} completed`)),
          ).not.toContain("The user added a message directly");
        }
      }),
    ),
  );

  it.effect("lists the skills a bot wrote and the shared ones, its own winning a name", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const write = (dir: string, body: string) =>
          Effect.promise(async () => {
            await NodeFSP.mkdir(dir, { recursive: true });
            await NodeFSP.writeFile(NodePath.join(dir, "SKILL.md"), body);
          });
        const own = NodePath.join(h.runtime.botsDir, botId, "workspace", "skills");
        const shared = NodePath.join(h.runtime.botsDir, "skills");
        yield* write(
          NodePath.join(own, "ci"),
          '---\nname: ci-check\ndescription: "Use when CI on r/* is red."\n---\nSteps',
        );
        yield* write(
          NodePath.join(shared, "ci-copy"),
          "---\nname: ci-check\ndescription: older shared copy\n---\n",
        );
        yield* write(NodePath.join(shared, "release"), "No frontmatter here.");
        yield* h.sendAndDrain({ botId, text: "Hi" });
        const references = h.packets[0]!.split("## Reference files\n\n")[1]!.split("\n\n")[0]!;
        expect(references.split("\n")).toEqual([
          `- skill ci-check (Use when CI on r/* is red.): ${NodePath.join(own, "ci", "SKILL.md")}`,
          `- skill release (shared) (20 bytes): ${NodePath.join(shared, "release", "SKILL.md")}`,
        ]);
        expect(references).not.toContain("older shared copy");
      }),
    ),
  );
});

describe("thread prompts and attachments", () => {
  const setUp = (h: Harness) =>
    Effect.gen(function* () {
      const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
      h.projects.push({ id: "p1", title: "Repo", workspaceRoot: "/repo" });
      const store = h.runtime.existingStore()!;
      yield* store.addThread({
        threadId: "t1",
        botId,
        projectId: "p1",
        itemId: null,
        follow: "now",
        createdAt: "t0",
      });
      h.shells.set("t1", { latestRunId: "r", status: "idle" });
      const tool = (argv: ReadonlyArray<string>, stdin = "") =>
        h.bot.runTool({ bot: botId, argv, stdin });
      return { botId, store, tool };
    });

  it.effect("shows core help without executing a command", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { tool } = yield* setUp(h);
        const full = yield* tool([]);
        expect(full).not.toMatch(/\{connectors\}|\{threadModel\}/);
        const renderHelp = yield* tool(["help", "render"]);
        expect(renderHelp).toContain(HTML_RENDER_THEME_GUIDE);
        expect(renderHelp).toContain(HTML_RENDER_LAYOUT_GUIDE);
        expect(HELP).toContain(renderHelp);
        expect(full).toContain(renderHelp);
        for (const flag of ["--help", "-h", "help"]) {
          expect(yield* tool([flag])).toBe(full);
        }
        expect(yield* tool(["help", "unknown"])).toBe(full);
        expect(yield* tool(["help", "thread", "unknown"])).toBe(full);
        for (const command of [
          "render",
          "say",
          "workspace",
          "instructions",
          "instructions add",
          "instructions edit",
          "memory",
          "memory flush",
          "item",
          "item add",
          "item edit",
          "item done",
          "item list",
          "routine",
          "routine add",
          "routine edit",
          "routine remove",
          "routine list",
          "thread",
          "thread start",
          "thread send",
          "thread settle",
          "thread read",
          "thread list",
        ]) {
          const words = command.split(" ");
          const usage = yield* tool(["help", ...words]);
          expect(usage.trim()).toMatch(new RegExp(`^${command}\\b`));
          expect(yield* tool([...words, "--help"])).toBe(usage);
          expect(yield* tool([...words, "-h"])).toBe(usage);
        }
        for (const [command, args] of [
          [
            ["thread", "send"],
            ["t1", "--help"],
          ],
          [
            ["thread", "send"],
            ["--fresh", "-h"],
          ],
          [
            ["thread", "send"],
            ["t1", "run", "--help", "first"],
          ],
          [
            ["thread", "start"],
            ["--project", "Repo", "--help"],
          ],
          [
            ["thread", "start"],
            ["--project", "Repo", "-h"],
          ],
          [
            ["thread", "settle"],
            ["t1", "--help"],
          ],
          [["render"], ["--title", "Foo", "--help"]],
          [["render"], ["--title", "Foo", "-h"]],
        ] as const) {
          expect(yield* tool([...command, ...args])).toBe(yield* tool(["help", ...command]));
        }
        expect(h.sends).toEqual([]);
        expect(h.shells.get("t1")?.settledOverride).toBeUndefined();
        expect((yield* httpFailure(tool(["render", "--bogus"]))).detail).toContain(
          "render has no --bogus flag",
        );
        expect(h.packets).toEqual([]);
      }),
    ),
  );

  it.effect("keeps literal help words in flags, free text, and after a bare --", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId, store, tool } = yield* setUp(h);
        yield* tool(["item", "add", "--note", "-h", "fix", "--help", "bug"]);
        expect((yield* store.listItems(botId))[0]).toMatchObject({
          title: "fix --help bug",
          note: "-h",
        });
        for (const argv of [
          ["--", "--help"],
          ["--", "-h"],
          ["Check", "ls", "-h"],
        ]) {
          yield* tool(["thread", "send", "t1", ...argv]);
          expect(h.packets.at(-1)).toBe((argv[0] === "--" ? argv.slice(1) : argv).join(" "));
        }
        yield* tool([
          "thread",
          "start",
          "--project=Repo",
          "--new-item=Literal",
          "--prompt",
          "--help",
        ]);
        expect(h.packets.at(-1)?.endsWith("</bot_context>\n\n--help")).toBe(true);
        for (const argv of [
          ["--", "--help"],
          ["--", "-h"],
          ["run", "--help", "first"],
        ]) {
          expect(yield* tool(["say", ...argv])).toBe("Posted.");
          expect((yield* store.recentChat(botId, 1))[0]?.text).toBe(
            (argv[0] === "--" ? argv.slice(1) : argv).join(" "),
          );
        }
        expect(
          (yield* httpFailure(tool(["render", "--title=--help", "-"], "<p>Chart</p>"))).detail,
        ).toBe("Render requires an active bot turn.");
      }),
    ),
  );

  it.effect("settles owned workers, protecting user organization before checking idempotence", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { store, tool } = yield* setUp(h);
        const settle = ["thread", "settle", "t1"];
        expect((yield* httpFailure(tool([...settle, "extra"]))).detail).toBe(
          "Use thread settle <thread>.",
        );
        expect((yield* httpFailure(tool(["thread", "settle", "unowned"]))).detail).toBe(
          "You can only settle threads you started.",
        );
        const other = yield* h.bot.createBot({ name: "Other", modelSelection: MODEL });
        yield* store.addThread({
          threadId: "other-worker",
          botId: other.botId,
          itemId: null,
          projectId: "p1",
          follow: "attention",
          createdAt: "t0",
        });
        expect((yield* httpFailure(tool(["thread", "settle", "other-worker"]))).detail).toBe(
          "You can only settle threads you started.",
        );
        expect((yield* httpFailure(tool([...settle, "--bogus"]))).detail).toContain(
          "thread settle has no --bogus flag",
        );
        const shell = h.shells.get("t1")!;
        for (const organized of [
          { pinnedAt: DateTime.makeUnsafe(0) },
          { group: { id: "user-group", name: "User group" } },
          { snoozedUntil: DateTime.makeUnsafe(1) },
        ]) {
          h.shells.set("t1", { ...shell, ...organized, settledOverride: "settled" });
          expect((yield* httpFailure(tool(settle))).detail).toContain("The user took over");
        }
        h.shells.set("t1", { ...shell, deletedAt: DateTime.makeUnsafe(0) });
        expect((yield* httpFailure(tool(settle))).detail).toBe("No thread t1.");
        h.shells.delete("t1");
        expect((yield* httpFailure(tool(settle))).detail).toBe("No thread t1.");
        const archivedFailure = {
          status: 400,
          code: "tool_error",
          detail: expect.stringMatching(
            /^Cannot settle it: Orchestration command thread\.settle .* was rejected before commit\.$/,
          ),
        };
        h.shells.set("t1", { ...shell, archived: true });
        expect(yield* httpFailure(tool(settle))).toMatchObject(archivedFailure);
        h.shells.set("t1", { ...shell, archived: true, settledOverride: "settled" });
        expect(yield* httpFailure(tool(settle))).toMatchObject(archivedFailure);
        h.shells.set("t1", { ...shell, snoozedUntil: DateTime.makeUnsafe(-1) });
        expect(yield* tool(settle)).toBe("Thread t1 settled.");
        expect(yield* tool(settle)).toBe("Thread t1 is already settled.");
      }),
    ),
  );

  it.effect("sets follow before dispatch and rolls back only definite rejections", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId, store, tool } = yield* setUp(h);
        const follow = Effect.map(store.getThread("t1"), (thread) => thread?.follow);
        const send = (...flags: string[]) => tool(["thread", "send", ...flags, "t1", "Continue"]);
        expect((yield* httpFailure(send("--follow=invalid"))).detail).toBe(
          "--follow is now, attention or routine.",
        );
        expect((yield* httpFailure(send("--follow"))).detail).toBe(
          "--follow is now, attention or routine.",
        );
        expect((yield* httpFailure(send("--follow=attention", "--follow=routine"))).detail).toBe(
          "Give --follow once.",
        );
        expect(h.sends).toEqual([]);
        expect(yield* follow).toBe("now");
        expect(yield* store.workingSince(botId)).toBe("t0");

        h.beforeOwnedSend = () =>
          Effect.map(Effect.orDie(follow), (value) => {
            expect(value).toBe("routine");
          });
        expect(yield* send("--follow=routine")).toBe("Sent (queued).");
        expect(yield* store.workingSince(botId)).toBeNull();
        expect(yield* send()).toBe("Sent (queued).");

        const reject = (input: ThreadManagement.ThreadManagementSendInput) =>
          Effect.fail(
            new OrchestratorCommandRejectedError({
              commandId: input.commandId,
              commandType: "message.dispatch",
              cause: BOT_USER_TURN_BUSY,
            }),
          );
        h.beforeOwnedSend = reject;
        expect((yield* httpFailure(send("--follow=now"))).detail).toBe(BOT_USER_TURN_BUSY);
        expect(yield* follow).toBe("routine");

        h.beforeOwnedSend = (input) =>
          store
            .updateThread("t1", { follow: "attention" }, "t0")
            .pipe(Effect.orDie, Effect.andThen(reject(input)));
        yield* httpFailure(send("--follow=now"));
        expect(yield* follow).toBe("attention");

        h.beforeOwnedSend = (input) =>
          Effect.fail(
            new ThreadManagement.ThreadManagementProjectionLoadError({
              projectId: input.projectId,
              threadId: input.threadId,
              cause: "Unable to read the accepted message",
            }),
          );
        yield* httpFailure(send("--follow=now"));
        expect(yield* follow).toBe("now");
      }),
    ),
  );

  it.effect("restores the follow mode another send committed during preparation", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { store, tool } = yield* setUp(h);
        yield* store.updateThread("t1", { follow: "attention" }, "t0");
        const ready = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const threads = yield* ThreadManagement.ThreadManagementService;
        const first = tool(["thread", "send", "--follow=now", "t1", "First"]).pipe(
          Effect.provideService(ThreadManagement.ThreadManagementService, {
            ...threads,
            getThreadShell: (id) =>
              threads.getThreadShell(id).pipe(
                Effect.tap(() => Deferred.succeed(ready, undefined)),
                Effect.tap(() => Deferred.await(resume)),
              ),
          }),
        );
        const sending = yield* httpFailure(first).pipe(Effect.forkChild);
        yield* Deferred.await(ready);
        expect(yield* tool(["thread", "send", "--follow=routine", "t1", "Second"])).toBe(
          "Sent (queued).",
        );
        h.beforeOwnedSend = (input) =>
          Effect.fail(
            new OrchestratorCommandRejectedError({
              commandId: input.commandId,
              commandType: "message.dispatch",
              cause: BOT_USER_TURN_BUSY,
            }),
          );
        yield* Deferred.succeed(resume, undefined);
        expect((yield* Fiber.join(sending)).detail).toBe(BOT_USER_TURN_BUSY);
        expect((yield* store.getThread("t1"))?.follow).toBe("routine");
      }),
    ),
  );

  it.effect("takes the prompt from stdin, --prompt or --message, backticks intact", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { tool } = yield* setUp(h);
        const code = "Rename `FooView` to `BarView` and keep $(pwd) as is.";

        yield* tool(["thread", "start", "--project=Repo", "--new-item=Test quoting", "-"], code);
        expect(h.packets.at(-1)?.endsWith(`</bot_context>\n\n${code}`)).toBe(true);
        yield* tool([
          "thread",
          "start",
          "--project=Repo",
          "--new-item=Test quoting",
          "--prompt",
          code,
        ]);
        expect(h.packets.at(-1)?.endsWith(`</bot_context>\n\n${code}`)).toBe(true);
        yield* tool(
          ["thread", "start", "--project=Repo", "--new-item=Test quoting", "--message=-"],
          code,
        );
        expect(h.packets.at(-1)?.endsWith(`</bot_context>\n\n${code}`)).toBe(true);

        yield* tool(["thread", "send", "t1", "-"], code);
        expect(h.packets.at(-1)).toBe(code);
        yield* tool(["thread", "send", "--message", code, "t1"]);
        expect(h.packets.at(-1)).toBe(code);
        yield* tool(["thread", "send", "t1", "--", "--prompt", "is", "text"]);
        expect(h.packets.at(-1)).toBe("--prompt is text");
        expect(yield* tool(["help"])).toContain("t3bot thread send <thread> - <<'EOF'");
      }),
    ),
  );

  it.effect("refuses a flag it does not take, instead of sending it as text", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { tool } = yield* setUp(h);
        const sent = h.packets.length;

        const leaked = yield* httpFailure(
          tool(["thread", "start", "--project=Repo", "--prompt-text", "Fix it"]),
        );
        expect(leaked.detail).toContain("thread start has no --prompt-text flag");
        expect(leaked.detail).toContain("--prompt");
        expect(
          (yield* httpFailure(tool(["thread", "send", "t1", "--msg", "Next"]))).detail,
        ).toContain("thread send has no --msg flag");
        expect(
          (yield* httpFailure(tool(["thread", "start", "--project=Repo", "--worktree=yes", "Go"])))
            .detail,
        ).toContain("--worktree takes no value");
        expect(
          (yield* httpFailure(tool(["thread", "send", "--prompt", "A", "t1", "B"]))).detail,
        ).toContain("Give the text once");
        expect(
          (yield* httpFailure(
            tool([
              "thread",
              "start",
              "--project=Repo",
              "--new-item=Test quoting",
              "--prompt",
              "A",
              "--message",
              "B",
            ]),
          )).detail,
        ).toContain("Give the text once");
        expect(h.packets).toHaveLength(sent);
        // Other commands still keep a --word in their text.
        expect(yield* tool(["item", "add", "Run", "--dry-run"])).toContain("added");
      }),
    ),
  );

  it.effect("forwards attached files into a started thread, claimed by the launch", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { tool } = yield* setUp(h);
        const fs = yield* FileSystem.FileSystem;
        const dir = NodePath.join(h.runtime.botsDir, "files");
        yield* fs.makeDirectory(dir, { recursive: true });
        const png = NodePath.join(dir, "screen shot.png");
        const notes = NodePath.join(dir, "notes.md");
        yield* fs.writeFile(png, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
        yield* fs.writeFileString(notes, "# Notes\n");

        expect(
          yield* tool([
            "thread",
            "start",
            "--project=Repo",
            "--new-item=Review attachments",
            "--attach",
            png,
            `--attach=${notes}`,
            "Look at these",
          ]),
        ).toContain("started in Repo");
        expect(h.packets.at(-1)).toMatch(
          /^<bot_context readonly="true">[\s\S]*<\/bot_context>\n\nLook at these$/,
        );
        const attachments = h.packetAttachments.at(-1)!;
        expect(attachments.map((a) => [a.type, a.name, a.mimeType, a.sizeBytes])).toEqual([
          ["image", "screen shot.png", "image/png", 7],
          ["file", "notes.md", "text/markdown", 8],
        ]);
        for (const attachment of attachments) {
          // Claimed into the new thread, no longer a pending upload.
          expect(AttachmentClaims.attachmentIsPendingUpload(attachment)).toBe(false);
          const stored = resolveAttachmentPath({ attachmentsDir: h.attachmentsDir, attachment });
          expect(yield* fs.readFile(stored!)).toEqual(
            yield* fs.readFile(attachment.type === "image" ? png : notes),
          );
        }
      }),
    ),
  );

  it.effect("keeps explicit attachments first and reports automatic files over the limit", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId, tool } = yield* setUp(h);
        const fs = yield* FileSystem.FileSystem;
        const explicit = Array.from(
          { length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS + 1 },
          (_, index) => NodePath.join(h.runtime.botsDir, `explicit-${index}.txt`),
        );
        for (const file of explicit) yield* fs.writeFileString(file, "x");
        const auto = [pendingAttachment("keep.txt"), pendingAttachment("omit.txt")];
        yield* stageAttachments(h, auto);
        yield* h.sendAndDrain({ botId, text: "Use my attachments.", attachments: auto });
        const flags = explicit.map((path) => `--attach=${path}`);
        const tooMany = yield* httpFailure(tool(["thread", "send", ...flags, "t1", "Go"]));
        expect(tooMany.detail).toContain(`up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files`);
        const sent = yield* tool(["thread", "send", ...flags.slice(2), "t1", "Go"]);
        expect(sent).toContain('"omit.txt"');
        expect(sent).not.toContain('"keep.txt"');
        const attachments = h.packetAttachments.at(-1)!;
        expect(attachments).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
        expect(attachments[0]?.name).toBe("explicit-2.txt");
        expect(attachments.at(-1)?.name).toBe("keep.txt");
      }),
    ),
  );

  it.effect("forwards a file with thread send, text optional, and checks the path first", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { tool } = yield* setUp(h);
        const fs = yield* FileSystem.FileSystem;
        const report = NodePath.join(h.runtime.botsDir, "report.txt");
        yield* fs.writeFileString(report, "all green");

        expect(yield* tool(["thread", "send", "--attach", report, "t1"])).toContain("Sent");
        expect(h.packets.at(-1)).toBe("");
        const [sent] = h.packetAttachments.at(-1)!;
        expect(sent).toMatchObject({ type: "file", name: "report.txt", sizeBytes: 9 });
        expect(AttachmentClaims.attachmentIsPendingUpload(sent!)).toBe(false);
        expect(parseThreadSegmentFromAttachmentId(sent!.id)).toBe(h.runs.at(-1)?.threadId);
        expect(
          yield* fs.readFileString(
            resolveAttachmentPath({ attachmentsDir: h.attachmentsDir, attachment: sent! })!,
          ),
        ).toBe("all green");

        const sends = h.packets.length;
        expect(
          (yield* httpFailure(tool(["thread", "send", "--attach", "report.txt", "t1", "Hi"])))
            .detail,
        ).toContain("absolute path");
        expect(
          (yield* httpFailure(tool(["thread", "send", `--attach=${report}.missing`, "t1", "Hi"])))
            .detail,
        ).toContain("No file to attach");
        expect(h.packets).toHaveLength(sends);

        expect(
          yield* tool([
            "thread",
            "start",
            "--project=Repo",
            "--new-item=Read report",
            "--attach",
            report,
            "Read it",
          ]),
        ).toContain("started in Repo");
        expect(h.packetAttachments.at(-1)?.[0]).toMatchObject({ name: "report.txt" });
      }),
    ),
  );
});

describe("t3bot arguments", () => {
  it.each([
    {
      argv: ["say", "Please", "run", "--dry-run", "first"],
      positional: ["say", "Please", "run", "--dry-run", "first"],
      flags: {},
    },
    {
      argv: ["thread", "start", "--project=t3code", "--follow=now", "--worktree", "Go"],
      positional: ["thread", "start", "Go"],
      flags: { project: "t3code", follow: "now", worktree: "true" },
    },
    {
      argv: ["thread", "start", "--project", "t3code", "--", "--title", "is", "text"],
      positional: ["thread", "start", "--title", "is", "text"],
      flags: { project: "t3code" },
    },
    {
      argv: ["thread", "send", "t1", "use", "--worktree", "--title", "x"],
      positional: ["thread", "send", "t1", "use", "x"],
      flags: {},
      unknown: ["--worktree", "--title"],
    },
    {
      argv: ["thread", "send", "t1", "--", "use", "--worktree"],
      positional: ["thread", "send", "t1", "use", "--worktree"],
      flags: {},
    },
    {
      argv: ["thread", "start", "--project=Repo", "--prompt", "Fix `Foo`", "--attach=/a,b.png"],
      positional: ["thread", "start"],
      flags: { project: "Repo", prompt: "Fix `Foo`", attach: "/a,b.png" },
    },
    {
      argv: ["item", "add", "--note=a=b", "--unknown", "Title"],
      positional: ["item", "add", "--unknown", "Title"],
      flags: { note: "a=b" },
    },
  ])("parses $argv", ({ argv, positional, flags, unknown = [] }) => {
    const parsed = parseArgs(argv);
    expect(parsed.positional).toEqual(positional);
    expect(Object.fromEntries(parsed.flags)).toEqual(flags);
    expect(parsed.unknown).toEqual(unknown);
  });

  it("keeps every --attach whole, commas included", () => {
    const parsed = parseArgs([
      "thread",
      "send",
      "--attach",
      "/x/a,b.png",
      "--attach=/y/c.txt",
      "t1",
    ]);
    expect(parsed.all.get("attach")).toEqual(["/x/a,b.png", "/y/c.txt"]);
    expect(parsed.positional).toEqual(["thread", "send", "t1"]);
  });

  it("parses a connector's flags from its own spec", () => {
    const parsed = parseArgs(
      ["lark", "send", "oc_1", "--reply-to", "om_2", "Done,", "--see-above"],
      {
        values: ["reply-to"],
      },
    );
    expect(parsed.positional).toEqual(["lark", "send", "oc_1", "Done,", "--see-above"]);
    expect(Object.fromEntries(parsed.flags)).toEqual({ "reply-to": "om_2" });
  });

  it.each([
    { reply: "NO_REPLY", posted: null },
    { reply: "Done.\n\nNO_REPLY", posted: "Done." },
    { reply: "Done.\nNO_REPLY if you'd like me to hold here.", posted: "Done." },
    { reply: "Say NO_REPLY when quiet.", posted: "Say NO_REPLY when quiet." },
  ])("posts $reply as $posted", ({ reply, posted }) => {
    expect(Bots.replyText(reply)).toBe(posted);
  });

  it("quotes the tool's path for the shell", () => {
    expect(shellQuote("/home/me/.t3/bots/bin/t3bot")).toBe("/home/me/.t3/bots/bin/t3bot");
    expect(shellQuote("/Users/me/Library/Application Support/t3")).toBe(
      "'/Users/me/Library/Application Support/t3'",
    );
    expect(shellQuote("it's")).toBe("'it'\\''s'");
  });
});

describe("activityLine", () => {
  it("carries a tool step's item for clients to label, without its output", () => {
    const at = DateTime.makeUnsafe("2026-11-27T00:00:00.000Z");
    const line = Bots.activityLine({
      type: "command_execution",
      id: "item-1",
      threadId: "thread-1",
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "running",
      title: null,
      startedAt: at,
      completedAt: null,
      updatedAt: at,
      input: "rg -n token src",
      output: "src/a.ts:1: token",
    } as never);
    expect(line).toMatchObject({ key: "step:item-1", text: "rg -n token src" });
    expect(line?.step).toMatchObject({ type: "command_execution", input: "rg -n token src" });
    expect(line?.step).not.toHaveProperty("output");
    expect(
      Bots.activityLine({ type: "command_execution", id: "item-1" } as never, "step:item-1"),
    ).toBeNull();
  });
});

describe("bot instructions", () => {
  it.effect("adds a rule and replaces the instructions without asking", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        const instructionsOf = () =>
          NodeFSP.readFile(NodePath.join(h.runtime.botsDir, botId, "instructions.md"), "utf8");
        const instructions = (argv: ReadonlyArray<string>, stdin = "") =>
          h.bot.runTool({ bot: botId, argv: ["instructions", ...argv], stdin });

        yield* h.bot.saveInstructions({
          botId,
          instructions: "Watch CI.\n\n## Rules\n- Ask before main.",
        });
        expect(yield* instructions(["add", "Never run bare t3 update."])).toBe(
          "Rule added to your instructions.",
        );
        expect(yield* Effect.promise(instructionsOf)).toBe(
          "Watch CI.\n\n## Rules\n- Ask before main.\n- Never run bare t3 update.",
        );

        const replaced = "Watch CI and releases.\n\n## Rules\n- Never run bare t3 update.";
        expect(yield* instructions(["edit", "-"], replaced)).toBe("Instructions replaced.");
        expect(yield* Effect.promise(instructionsOf)).toBe(replaced);
        expect(yield* instructions(["edit", "-"], replaced)).toBe("Instructions unchanged.");
        expect(yield* instructions([])).toBe(replaced);
        expect(yield* store.openQuestions(botId)).toEqual([]);
        expect(
          (yield* httpFailure(h.bot.runTool({ bot: botId, argv: ["role"], stdin: "" }))).detail,
        ).toContain('Unknown command "role"');
      }),
    ),
  );
});

describe("bot workspace", () => {
  it.effect("prints the memory index and rejects the removed memory commands", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const { files, botsDir } = h.runtime;
        const path = files.memory.memoryPath(botsDir, botId);
        const fs = yield* FileSystem.FileSystem;
        yield* fs.writeFileString(
          NodePath.join(path, "ci.md"),
          "---\nname: CI\ndescription: Release setup\nmetadata:\n  type: project\n---\nFull fact",
        );
        yield* files.memory.writeIndex(botsDir, botId);
        const run = (...argv: string[]) => h.bot.runTool({ bot: botId, argv, stdin: "" });
        const index = yield* fs.readFileString(NodePath.join(path, "MEMORY.md"));
        const profile = yield* h.bot.readProfile(new URLSearchParams({ botId }));
        expect(profile.memory).toEqual({
          path,
          fileCount: 1,
          updatedAt: expect.any(String),
          threadId: null,
          lastRun: null,
        });
        expect(yield* run("workspace")).toContain(index);
        expect(yield* run("help")).not.toMatch(/memory (add|edit|remove)/);
        for (const command of ["add", "edit", "remove"]) {
          expect((yield* httpFailure(run("memory", command))).detail).toContain(
            "memory flush - | memory flush <text>",
          );
        }
        expect(yield* fs.readFileString(NodePath.join(path, "MEMORY.md"))).toBe(index);
      }),
    ),
  );

  it.effect("keeps later index entries when one description is too long to fit", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({ name: "Bot", modelSelection: MODEL });
        const { files, botsDir } = h.runtime;
        const path = files.memory.memoryPath(botsDir, botId);
        const fs = yield* FileSystem.FileSystem;
        const entry = (name: string, description: string) =>
          `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  type: project\n---\nBody`;
        yield* fs.writeFileString(
          NodePath.join(path, "a-long.md"),
          entry("Long", "x".repeat(13_000)),
        );
        yield* fs.writeFileString(NodePath.join(path, "b-short.md"), entry("Short", "Fits"));
        yield* files.memory.writeIndex(botsDir, botId);
        const index = yield* fs.readFileString(NodePath.join(path, "MEMORY.md"));
        expect(index).toContain("[Short](b-short.md)");
        expect(index).not.toContain("[Long]");
        expect(index).toContain("More files are available in the memory directory.");
        expect(Buffer.byteLength(index)).toBeLessThanOrEqual(12 * 1024);
      }),
    ),
  );

  it.effect(
    "deletes the bot's work thread when widget scope cleanup fails, leaving owned threads intact",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          const { botId } = yield* h.bot.createBot({
            name: "Release Watcher",
            modelSelection: MODEL,
          });
          const store = h.runtime.existingStore()!;
          yield* h.bot.sendMessage({ botId, text: "Check releases" });
          yield* h.drainDeliveries;
          const workThreadId = (yield* store.getBot(botId))!.workThreadId!;
          expect(h.runtime.workThreads.get(workThreadId)).toBe(botId);

          h.runtime.ownedThreads.set("owned-thread-1", botId);

          const scopeCleanup = vi
            .spyOn(h.widgets, "deleteByScope")
            .mockReturnValueOnce(Effect.fail(new UiStoreError({ cause: "UI store unavailable" })));
          yield* h.bot.deleteBot({ botId }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                expect(scopeCleanup).toHaveBeenCalledWith("bot", botId);
                scopeCleanup.mockRestore();
              }),
            ),
          );

          expect(yield* store.getBot(botId)).toBeNull();
          expect(h.runtime.workThreads.has(workThreadId)).toBe(false);
          expect(h.runtime.ownedThreads.has("owned-thread-1")).toBe(false);
          expect(h.deletedThreads).toEqual([workThreadId]);
        }),
      ),
  );

  it.effect("skips work thread deletion when deleting a bot without a launched work thread", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        const { botId } = yield* h.bot.createBot({
          name: "Idle Bot",
          modelSelection: MODEL,
        });
        const store = h.runtime.existingStore()!;
        // Simulate a reserved workThreadId with no launched thread yet (workProjectId === null).
        yield* store.setWorkThread(botId, "reserved-thread-1", null);

        yield* h.bot.deleteBot({ botId });

        expect(yield* store.getBot(botId)).toBeNull();
        expect(h.deletedThreads).toEqual([]);
      }),
    ),
  );
});

describe("bot memory runs", () => {
  const at = "2026-12-05T00:00:00.000Z";
  const entry = (name: string) =>
    `---\nname: ${name}\ndescription: A durable detail\nmetadata:\n  type: project\n---\n\n${name}\n`;

  const flush = (h: Harness, botId: string, stdin: string) =>
    h.bot.runTool({ bot: botId, argv: ["memory", "flush", "-"], stdin });

  it.effect(
    "normalizes legacy memory types before building the index and logs the committed text",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped();
        const database = NodePath.join(directory, "bots.sqlite");
        const store = yield* BotStore.make(database);
        yield* withHarness(
          (h) =>
            Effect.gen(function* () {
              h.memoryEnabled = true;
              const { botId } = yield* h.bot.createBot({
                name: "Release bot",
                modelSelection: MODEL,
              });
              const base = h.runtime.files.memory.memoryPath(h.runtime.botsDir, botId);
              const outside = NodePath.join(h.runtime.botsDir, "outside.md");
              yield* fs.writeFileString(outside, entry("Private outside content"));
              const legacy =
                "---\nname: Staging\ndescription: Current owner\ntype: context\nmetadata:\n  owner: QA\n---\nBob owns staging. See [[rollout]].\r\n";
              const canonical =
                "---\nname: Staging\ndescription: Current owner\nmetadata:\n  owner: QA\n  type: project\n---\nBob owns staging. See [[rollout]].\r\n";
              h.waitMemory = () =>
                fs.writeFileString(NodePath.join(base, "staging.md"), legacy).pipe(
                  Effect.andThen(
                    fs.writeFileString(
                      NodePath.join(base, "bad.md"),
                      legacy.replace("type: context", "type: invalid"),
                    ),
                  ),
                  Effect.andThen(
                    Effect.promise(async () => {
                      await NodeFSP.link(outside, NodePath.join(base, "hard-link.md"));
                      await NodeFSP.symlink(outside, NodePath.join(base, "symbolic-link.md"));
                    }),
                  ),
                  Effect.as("completed" as const),
                  Effect.orDie,
                );
              yield* flush(h, botId, "Remember that Bob owns staging.");
              yield* h.drainMemory;
              expect(h.packets[0]).toContain(
                "---\nname: Staging ownership\ndescription: Who owns the staging environment\nmetadata:\n  type: project\n---",
              );
              expect(h.packets[0]).toContain("[[file-stem]]");
              expect(yield* fs.readFileString(NodePath.join(base, "staging.md"))).toBe(canonical);
              expect(yield* fs.exists(NodePath.join(base, "bad.md"))).toBe(false);
              expect(yield* fs.readFileString(NodePath.join(base, "MEMORY.md"))).toContain(
                "## Project\n\n- [Staging](staging.md)",
              );
              using raw = new NodeSqlite.DatabaseSync(database, { readOnly: true });
              expect(
                raw
                  .prepare("SELECT after_text, normalized, restored FROM memory_log WHERE file = ?")
                  .get("staging.md"),
              ).toEqual({ after_text: canonical, normalized: 1, restored: 0 });
              expect(
                raw
                  .prepare("SELECT normalized, restored FROM memory_log WHERE file = ?")
                  .get("bad.md"),
              ).toEqual({ normalized: 0, restored: 1 });
              expect(
                raw
                  .prepare(
                    "SELECT file, after_text, restored FROM memory_log WHERE file IN ('hard-link.md', 'symbolic-link.md') ORDER BY file",
                  )
                  .all(),
              ).toEqual([
                { file: "hard-link.md", after_text: "[Hard link]", restored: 1 },
                { file: "symbolic-link.md", after_text: "[Symbolic link]", restored: 1 },
              ]);
              expect(yield* fs.readFileString(outside)).toBe(entry("Private outside content"));

              h.waitMemory = () =>
                fs
                  .remove(NodePath.join(base, "staging.md"))
                  .pipe(Effect.as("completed" as const), Effect.orDie);
              yield* flush(h, botId, "Forget who owns staging.");
              yield* h.drainMemory;
              expect(yield* fs.readDirectory(base)).toEqual(["MEMORY.md"]);
              expect(yield* fs.readFileString(NodePath.join(base, "MEMORY.md"))).not.toContain(
                "staging.md",
              );
              expect(
                raw
                  .prepare("SELECT file, after_text, restored FROM memory_log WHERE operation = ?")
                  .all("delete"),
              ).toEqual([{ file: "staging.md", after_text: null, restored: 0 }]);
            }),
          store,
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  const setLocalTime = (day: number, hour: number, minute: number) =>
    TestClock.setTime(
      DateTime.toEpochMillis(
        DateTime.makeZonedUnsafe(
          { year: 2026, month: 12, day, hour, minute },
          { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
        ),
      ),
    );

  it.effect("drains byte-bounded prefixes without advancing past excluded input", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        yield* setLocalTime(5, 1, 0);
        h.memoryEnabled = true;
        const { botId } = yield* h.bot.createBot({ name: "Batches", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        yield* store.addMemoryInput(botId, "worker", `Oversized report: ${"界".repeat(30_000)}`);
        yield* store.addMemoryInput(botId, "worker", "Next report");
        for (const id of ["oldest", "newest"]) {
          yield* store.addChat({
            id,
            botId,
            role: "user",
            text: `${id}: ${"界".repeat(11_000)}`,
            createdAt: at,
          });
        }
        const watermarks: Array<readonly [number, number, number]> = [];
        h.waitMemory = () =>
          Effect.gen(function* () {
            const state = (yield* store.getMemoryState(botId).pipe(Effect.orDie))!.state;
            watermarks.push([state.chatSeq ?? 0, state.run!.chatSeq, state.run!.inputId]);
            return "completed" as const;
          });
        for (const title of ["First", "Second", "Third"]) {
          const id = yield* store.addItem(botId, { title, note: "" }, at);
          yield* h.bot.runTool({ bot: botId, argv: ["item", "done", String(id)], stdin: "" });
        }
        yield* h.drainMemory;
        expect(watermarks).toEqual([
          [0, 0, 1],
          [0, 1, 2],
          [1, 2, 0],
        ]);
        expect(h.packets[0]).toContain("[Truncated for memory]");
        expect(h.packets[0]).not.toContain("Next report");
        expect(h.packets[1]).toContain("Next report");
        expect(h.packets[1]).toContain("oldest:");
        expect(h.packets[1]).not.toContain("newest:");
        expect(h.packets[2]).toContain("newest:");
        expect(h.packets.every((packet) => Buffer.byteLength(packet) < 67 * 1024)).toBe(true);
        expect((yield* store.getMemoryState(botId))?.state.chatSeq).toBe(2);
        expect((yield* store.memoryBatch(botId, 2)).inputs).toEqual([]);
      }),
    ),
  );

  it.effect.each(["completed", "failed"] as const)(
    "preserves memory files if the snapshot goes missing before a %s run finishes",
    (status) =>
      withHarness((h) =>
        Effect.gen(function* () {
          yield* setLocalTime(5, 1, 0);
          h.memoryEnabled = true;
          const { botId } = yield* h.bot.createBot({
            name: "Missing snapshot",
            modelSelection: MODEL,
          });
          yield* h.bot.saveInstructions({ botId, instructions: "Keep this instruction." });
          const base = h.runtime.files.memory.memoryPath(h.runtime.botsDir, botId);
          const snapshot = NodePath.join(h.runtime.botsDir, botId, "memory-snapshot");
          const instructions = NodePath.join(h.runtime.botsDir, botId, "instructions.md");
          const file = NodePath.join(base, "keep.md");
          const index = NodePath.join(base, "MEMORY.md");
          h.waitMemory = () =>
            Effect.promise(async () => {
              await NodeFSP.rm(snapshot, { recursive: true });
              await NodeFSP.writeFile(file, "Keep even though validation would reject it.");
              await NodeFSP.writeFile(index, "Keep this index too.");
              await NodeFSP.writeFile(instructions, "Unauthorized edit");
              return status;
            });
          yield* flush(h, botId, "Remember this.");
          yield* h.drainMemory;
          const store = h.runtime.existingStore()!;
          const state = (yield* store.getMemoryState(botId))?.state;
          expect(state?.run).toBeUndefined();
          expect(state?.lastRun).toMatchObject({ failed: true, changed: 0 });
          expect(yield* Effect.promise(() => NodeFSP.readFile(file, "utf8"))).toBe(
            "Keep even though validation would reject it.",
          );
          expect(yield* Effect.promise(() => NodeFSP.readFile(index, "utf8"))).toBe(
            "Keep this index too.",
          );
          expect(yield* Effect.promise(() => NodeFSP.readFile(instructions, "utf8"))).toBe(
            "Keep this instruction.",
          );
          expect((yield* store.memoryBatch(botId, 0)).inputs).toHaveLength(1);
        }),
      ),
  );

  it.effect(
    "starts after three real completions across CLI and Inbox, then rotates on the next run",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          yield* setLocalTime(5, 1, 0);
          h.memoryEnabled = true;
          const { botId } = yield* h.bot.createBot({ name: "Ledger", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          yield* store.addChat({
            id: "one",
            botId,
            role: "user",
            text: "Our QA fixtures live in Atlas.",
            createdAt: at,
            turnRunId: "answered",
          });
          yield* store.addChat({
            id: "two",
            botId,
            role: "bot",
            text: "I wrote it down.",
            createdAt: at,
          });
          yield* store.addMemoryInput(
            botId,
            "worker",
            `## Report\n${"Full report. ".repeat(250)}\nWorth remembering: QA owns Atlas.`,
            "worker:run",
          );
          const item = yield* store.addItem(botId, { title: "CLI", note: "" }, at);
          const inboxItem = yield* store.addItem(botId, { title: "Inbox", note: "" }, at);
          const itemCommand = (...argv: string[]) => h.bot.runTool({ bot: botId, argv, stdin: "" });
          yield* itemCommand("item", "done", String(item));
          yield* itemCommand(
            "item",
            "edit",
            String(item),
            "--status",
            "done",
            "--note",
            "duplicate",
          );
          yield* store.reconcileFollowUp(inboxItem, at, at);
          yield* store.reconcileFollowUp(inboxItem, "2026-12-05T01:00:00Z", at);
          yield* h.drainMemory;
          expect((yield* store.getMemoryState(botId))?.done).toBe(2);
          expect(h.runs).toHaveLength(0);
          yield* itemCommand("item", "edit", String(item), "--status", "open");
          yield* itemCommand("item", "edit", String(item), "--status", "done");
          yield* h.drainMemory;
          expect((yield* store.getMemoryState(botId))?.done).toBe(0);
          const threadId = h.runs[0]!.threadId;
          expect(h.memoryLaunches).toEqual([
            {
              threadId,
              title: "Ledger memory",
              workspaceStrategy: {
                type: "existing_worktree",
                worktreePath: h.runtime.files.memory.memoryPath(h.runtime.botsDir, botId),
              },
            },
          ]);
          expect((yield* h.bot.listBots()).bots[0]).toMatchObject({
            memoryThreadId: threadId,
            workThreadId: null,
          });
          expect(yield* store.listThreads()).toEqual([]);
          expect(h.packets[0]).toContain("Worth remembering: QA owns Atlas.");
          expect(h.packets[0]).toContain("Bot reply (context only): I wrote it down.");
          expect(h.packets[0]).not.toContain(h.runtime.cliPath);
          expect(yield* flush(h, botId, "  记住：Atlas 是 QA 的。  ")).toBe(
            "Memory update queued.",
          );
          yield* h.drainMemory;
          expect(h.runs.map((run) => run.threadId)).toEqual([threadId, threadId]);
          expect(h.sends).toEqual([{ mode: "queue", freshContext: true }]);
          expect(h.packets[1]).toMatch(
            /^User's exact words \(flush\):\n\n  记住：Atlas 是 QA 的。  /,
          );
          expect(h.packets[1]).not.toContain("Worth remembering: QA owns Atlas.");
          expect(h.packets[1]).not.toContain("Our QA fixtures");
          yield* h.bot.saveSettings({ botId, name: "Atlas", settings: { turnsPerDay: 10 } });
          expect(h.titles).toContainEqual({ threadId, title: "Atlas memory" });
          yield* h.bot.deleteBot({ botId });
          expect(h.deletedThreads).toEqual([threadId]);
          expect(h.runtime.memoryThreads.has(threadId)).toBe(false);
          expect(yield* store.getMemoryState(botId)).toBeNull();
        }),
      ),
  );

  it.effect("checks local 04:00, skips empty days and paused bots, and catches up once", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        yield* setLocalTime(5, 3, 59);
        h.memoryEnabled = true;
        const { botId } = yield* h.bot.createBot({ name: "Daily", modelSelection: MODEL });
        const store = h.runtime.existingStore()!;
        yield* h.bot.fireDueRoutines();
        yield* h.drainMemory;
        expect((yield* store.getMemoryState(botId))?.state.daily).toBeUndefined();
        yield* setLocalTime(5, 4, 0);
        yield* h.bot.fireDueRoutines();
        yield* h.drainMemory;
        expect(h.runs).toHaveLength(0);
        expect((yield* store.getMemoryState(botId))?.state).toMatchObject({
          daily: "2026-12-05",
          chatSeq: 0,
        });
        const path = NodePath.join(
          h.runtime.files.memory.memoryPath(h.runtime.botsDir, botId),
          "qa.md",
        );
        yield* Effect.promise(() => NodeFSP.writeFile(path, entry("QA")));
        yield* store.addMemoryInput(botId, "worker", "Atlas tests passed.");
        yield* h.bot.setPaused({ botId, paused: true });
        yield* setLocalTime(6, 10, 0);
        yield* h.bot.fireDueRoutines();
        yield* h.drainMemory;
        expect(h.runs).toHaveLength(0);
        yield* h.bot.setPaused({ botId, paused: false });
        yield* h.drainMemory;
        expect(h.packets[0]).toContain("Daily maintenance");
        yield* h.bot.fireDueRoutines();
        yield* h.drainMemory;
        yield* setLocalTime(7, 10, 0);
        yield* h.bot.fireDueRoutines();
        yield* h.drainMemory;
        expect(h.runs).toHaveLength(1);
        expect((yield* store.getMemoryState(botId))?.state.daily).toBe("2026-12-07");
        yield* Effect.promise(() => NodeFSP.writeFile(path, entry("New QA")));
        yield* setLocalTime(8, 10, 0);
        yield* h.bot.fireDueRoutines();
        yield* h.drainMemory;
        expect(h.runs).toHaveLength(2);
        expect(h.packets[1]).toContain("Daily maintenance");
      }),
    ),
  );

  it.effect(
    "coalesces new triggers, runs globally one at a time, and preserves live Instructions writes",
    () =>
      withHarness((h) =>
        Effect.gen(function* () {
          yield* setLocalTime(5, 1, 0);
          h.memoryEnabled = true;
          const first = (yield* h.bot.createBot({ name: "First", modelSelection: MODEL })).botId;
          const second = (yield* h.bot.createBot({ name: "Second", modelSelection: MODEL })).botId;
          const entered = yield* Deferred.make<void>();
          const release = yield* Deferred.make<"completed">();
          h.waitMemory = (runId) =>
            runId === "run-1"
              ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))
              : Effect.succeed("completed");
          yield* h.bot.saveInstructions({ botId: first, instructions: "Original" });
          expect(yield* flush(h, first, "Remember first request.")).toBe("Memory update queued.");
          yield* Deferred.await(entered);
          yield* flush(h, first, "Remember second request.");
          yield* flush(h, first, "Remember third request.");
          yield* flush(h, second, "Remember the other bot's request.");
          expect(h.runs).toHaveLength(1);
          const store = h.runtime.existingStore()!;
          expect(yield* store.listThreads()).toEqual([]);
          const instructions = NodePath.join(h.runtime.botsDir, first, "instructions.md");
          yield* h.bot.saveInstructions({
            botId: first,
            instructions: "User changed this during the run",
          });
          yield* Effect.promise(() => NodeFSP.writeFile(instructions, "Out-of-scope edit"));
          yield* h.bot.runTool({
            bot: first,
            argv: ["instructions", "add", "Always use Atlas."],
            stdin: "",
          });
          yield* Effect.promise(() => NodeFSP.writeFile(instructions, "Another out-of-scope edit"));
          yield* Deferred.succeed(release, "completed");
          yield* h.drainMemory;
          expect(yield* Effect.promise(() => NodeFSP.readFile(instructions, "utf8"))).toBe(
            "User changed this during the run\n- Always use Atlas.",
          );
          expect(h.runs).toHaveLength(3);
          expect(h.packets[1]).toContain("the other bot's request");
          expect(h.packets[2]).toContain("second request");
          expect(h.packets[2]).toContain("third request");
          expect(h.packets[2]).not.toContain("first request");
          expect(h.packets[2]).toContain("Always use Atlas.");
        }),
      ),
  );

  it.effect("restores failed runs, interrupts timeouts, and retries with escalating backoff", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        yield* setLocalTime(5, 1, 0);
        h.memoryEnabled = true;
        const { botId } = yield* h.bot.createBot({ name: "Retry", modelSelection: MODEL });
        const base = h.runtime.files.memory.memoryPath(h.runtime.botsDir, botId);
        const file = NodePath.join(base, "qa.md");
        yield* Effect.promise(() => NodeFSP.writeFile(file, entry("Original")));
        h.waitMemory = (runId) =>
          Effect.promise(() => NodeFSP.writeFile(file, entry("Overwritten"))).pipe(
            Effect.as(
              runId === "run-1"
                ? ("failed" as const)
                : runId === "run-2"
                  ? ("timedOut" as const)
                  : ("completed" as const),
            ),
          );
        yield* flush(h, botId, "Please remember this exact text.");
        yield* h.drainMemory;
        const store = h.runtime.existingStore()!;
        expect((yield* store.getMemoryState(botId))?.state.lastRun).toMatchObject({
          failed: true,
          changed: 0,
        });
        expect(yield* Effect.promise(() => NodeFSP.readFile(file, "utf8"))).toBe(entry("Original"));
        yield* TestClock.adjust(30 * 60_000 - 1);
        yield* h.bot.fireDueRoutines();
        yield* h.drainMemory;
        expect(h.runs).toHaveLength(1);
        yield* TestClock.adjust(1);
        yield* h.bot.fireDueRoutines();
        yield* h.drainMemory;
        expect(h.stoppedThreads).toEqual([h.runs[0]?.threadId]);
        expect(h.runs).toHaveLength(2);
        expect(yield* Effect.promise(() => NodeFSP.readFile(file, "utf8"))).toBe(entry("Original"));
        yield* TestClock.adjust(60 * 60_000);
        yield* h.bot.fireDueRoutines();
        yield* h.drainMemory;
        expect(h.runs).toHaveLength(3);
        expect(
          h.packets.every((packet) => packet.includes("Please remember this exact text.")),
        ).toBe(true);
        expect((yield* store.getMemoryState(botId))?.state.lastRun).toMatchObject({
          failed: false,
          changed: 1,
        });
        expect(yield* Effect.promise(() => NodeFSP.readFile(file, "utf8"))).toBe(
          entry("Overwritten"),
        );
      }),
    ),
  );

  it.effect("retries a flush whose every edit was rejected, then gives it up", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        yield* setLocalTime(5, 1, 0);
        h.memoryEnabled = true;
        const { botId } = yield* h.bot.createBot({ name: "Rejected", modelSelection: MODEL });
        const file = NodePath.join(
          h.runtime.files.memory.memoryPath(h.runtime.botsDir, botId),
          "bad.md",
        );
        h.waitMemory = () =>
          Effect.promise(() => NodeFSP.writeFile(file, "No frontmatter.")).pipe(
            Effect.as("completed" as const),
          );
        yield* flush(h, botId, "Remember that Atlas owns QA.");
        yield* h.drainMemory;
        const store = h.runtime.existingStore()!;
        expect((yield* store.getMemoryState(botId))?.state.lastRun).toMatchObject({ failed: true });
        expect((yield* store.memoryBatch(botId, 0)).inputs).toHaveLength(1);
        expect(
          yield* Effect.promise(() =>
            NodeFSP.stat(file).then(
              () => true,
              () => false,
            ),
          ),
        ).toBe(false);
        for (const wait of [30, 60, 120]) {
          yield* TestClock.adjust(wait * 60_000);
          yield* h.bot.fireDueRoutines();
          yield* h.drainMemory;
        }
        expect(h.runs).toHaveLength(4);
        expect((yield* store.getMemoryState(botId))?.state.lastRun).toMatchObject({
          failed: false,
          changed: 0,
        });
        expect((yield* store.memoryBatch(botId, 0)).inputs).toEqual([]);
      }),
    ),
  );

  it.effect("ignores memory thread events and tracks the configured model independently", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        yield* setLocalTime(5, 1, 0);
        h.memoryEnabled = true;
        const { botId } = yield* h.bot.createBot({ name: "Choice", modelSelection: MODEL });
        const selection = { instanceId: "codex", model: "gpt-5" };
        const query = new URLSearchParams({ botId });
        yield* h.bot.saveSettings({ botId, settings: { turnsPerDay: 10, memoryModel: selection } });
        yield* h.bot.saveSettings({ botId, settings: { turnsPerDay: 11 } });
        expect((yield* h.bot.readProfile(query)).bot.settings.memoryModel).toEqual(selection);
        yield* flush(h, botId, "Remember the pilot project.");
        yield* h.drainMemory;
        const memory = h.runs[0]!;
        expect(h.models).toEqual([selection]);
        const store = h.runtime.existingStore()!;
        const before = yield* store.queued(botId);
        yield* followThreads(
          Stream.make(
            {
              type: "run.updated",
              threadId: memory.threadId,
              payload: { id: memory.runId, status: "completed" },
            } as never,
            {
              type: "runtime-request.updated",
              threadId: memory.threadId,
              payload: { id: "approval", status: "pending" },
            } as never,
          ),
        );
        expect(yield* store.queued(botId)).toEqual(before);
        expect(yield* store.recentChat(botId, 10)).toEqual([]);
        expect(yield* store.memoryBatch(botId, 0)).toEqual({ chat: [], inputs: [], more: false });
        expect(h.runs).toHaveLength(1);
        yield* h.bot.saveSettings({ botId, settings: { turnsPerDay: 11, memoryModel: null } });
        expect((yield* h.bot.readProfile(query)).bot.settings.memoryModel).toBeNull();
        yield* h.bot.saveSettings({
          botId,
          settings: {
            turnsPerDay: 11,
            memoryModel: { instanceId: "removed", model: "unknown" },
          },
        });
        const bot = (yield* store.getBot(botId))!;
        expect(yield* Bots.memoryModelFor(bot)).toEqual(MODEL);
      }),
    ),
  );

  it.effect.each(["running", "completed"] as const)(
    "recovers a persisted %s memory run after restart",
    (status) =>
      withHarness((h) =>
        Effect.gen(function* () {
          yield* setLocalTime(5, 1, 0);
          h.memoryEnabled = true;
          const { botId } = yield* h.bot.createBot({ name: "Recovered", modelSelection: MODEL });
          const store = h.runtime.existingStore()!;
          const base = h.runtime.files.memory.memoryPath(h.runtime.botsDir, botId);
          const snapshot = NodePath.join(h.runtime.botsDir, botId, "memory-snapshot");
          const item = NodePath.join(base, "record.md");
          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(
              item,
              entry("Before restart").replace("type: project", "type: context"),
            );
            await NodeFSP.writeFile(NodePath.join(base, "_forgotten.md"), "Old exclusion");
            await takeMemorySnapshot(base, snapshot);
            await NodeFSP.writeFile(item, entry("After run"));
          });
          yield* store.addMemoryInput(botId, "flush", "Remember recovery.");
          const batch = yield* store.memoryBatch(botId, 0);
          const threadId = "memory-recovered";
          const runId = "run-recovered";
          h.runs.push({ threadId, runId });
          h.runStatus.set(runId, status);
          h.runMessages.set(runId, "memory-prompt");
          h.threadModes.set(threadId, "approval-required");
          h.runtime.memoryThreads.set(threadId, botId);
          yield* store.writeMemoryState(
            botId,
            {
              projectId: SCRATCH,
              run: {
                threadId,
                messageId: "memory-prompt",
                projectId: SCRATCH,
                id: "memory-attempt",
                source: "flush",
                chatSeq: 0,
                inputId: batch.inputs[0]!.id,
                done: 0,
                daily: null,
                instructions: "",
                startedAt: at,
              },
            },
            threadId,
          );
          yield* h.bot.reconcile();
          yield* h.drainMemory;
          expect(h.runs).toHaveLength(1);
          expect((yield* store.getMemoryState(botId))?.state.run).toBeUndefined();
          expect((yield* store.getMemoryState(botId))?.state.lastRun?.failed).toBe(
            status === "running",
          );
          expect(h.stoppedThreads).toEqual(status === "running" ? [threadId] : []);
          expect(yield* Effect.promise(() => NodeFSP.readdir(base))).toEqual([
            "MEMORY.md",
            "record.md",
          ]);
          expect((yield* store.memoryBatch(botId, 0)).inputs).toHaveLength(
            status === "running" ? 1 : 0,
          );
          expect(yield* Effect.promise(() => NodeFSP.readFile(item, "utf8"))).toBe(
            entry(status === "running" ? "Before restart" : "After run"),
          );
        }),
      ),
  );

  it.effect("keeps a failed bot state read from blocking another bot's memory queue", () =>
    Effect.gen(function* () {
      const database = yield* BotStore.make(":memory:");
      let unreadable: string | undefined;
      const store: BotStore.BotStore["Service"] = {
        ...database,
        getMemoryState: (botId) =>
          botId === unreadable
            ? Effect.fail(
                new BotStore.BotStoreError({
                  operation: "getMemoryState",
                  path: ":memory:",
                  cause: "Unreadable bot state",
                }),
              )
            : database.getMemoryState(botId),
      };
      yield* withHarness(
        (h) =>
          Effect.gen(function* () {
            yield* setLocalTime(5, 1, 0);
            h.memoryEnabled = true;
            unreadable = (yield* h.bot.createBot({ name: "Unavailable", modelSelection: MODEL }))
              .botId;
            const ready = (yield* h.bot.createBot({ name: "Ready", modelSelection: MODEL })).botId;
            yield* flush(h, ready, "Handle this request independently.");
            yield* h.drainMemory;
            expect(h.packets).toEqual([
              expect.stringContaining("Handle this request independently."),
            ]);
            expect((yield* store.getMemoryState(ready))?.state.lastRun?.failed).toBe(false);
          }),
        store,
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("retries failed projection reads while other bots process their queues", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        yield* setLocalTime(5, 1, 0);
        h.memoryEnabled = true;
        const first = (yield* h.bot.createBot({ name: "Unavailable", modelSelection: MODEL }))
          .botId;
        const second = (yield* h.bot.createBot({ name: "Ready", modelSelection: MODEL })).botId;
        const store = h.runtime.existingStore()!;
        const base = h.runtime.files.memory.memoryPath(h.runtime.botsDir, first);
        const snapshot = NodePath.join(h.runtime.botsDir, first, "memory-snapshot");
        const file = NodePath.join(base, "record.md");
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(file, entry("Before"));
          await takeMemorySnapshot(base, snapshot);
          await NodeFSP.writeFile(file, entry("After"));
        });
        const threadId = "memory-unavailable";
        const runId = "run-unavailable";
        h.runs.push({ threadId, runId });
        h.runStatus.set(runId, "completed");
        h.runMessages.set(runId, "memory-message");
        h.threadModes.set(threadId, "approval-required");
        h.runtime.memoryThreads.set(threadId, first);
        h.unavailableThreadRecords.add(threadId);
        const run = {
          threadId,
          projectId: SCRATCH,
          messageId: "memory-message",
          id: "memory-attempt",
          startedAt: at,
          source: "items",
          instructions: "",
          done: 0,
          chatSeq: 0,
          inputId: 0,
        } as const;
        yield* store.writeMemoryState(first, { run }, threadId);

        yield* flush(h, second, "The other bot can remember this.");
        yield* h.drainMemory;
        expect((yield* store.getMemoryState(first))?.state.run).toEqual(run);
        expect(yield* Effect.promise(() => NodeFSP.readFile(file, "utf8"))).toBe(entry("After"));
        expect(
          yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(snapshot, "record.md"), "utf8"),
          ),
        ).toBe(entry("Before"));
        expect(h.stoppedThreads).toEqual([]);
        expect(h.packets[0]).toContain("The other bot can remember this.");
        expect((yield* store.getMemoryState(second))?.state.lastRun?.failed).toBe(false);

        h.unavailableThreadRecords.delete(threadId);
        yield* h.bot.fireDueRoutines();
        yield* h.drainMemory;
        expect((yield* store.getMemoryState(first))?.state.run).toBeUndefined();
        expect((yield* store.getMemoryState(first))?.state.lastRun?.failed).toBe(false);
        expect(yield* Effect.promise(() => NodeFSP.readFile(file, "utf8"))).toBe(entry("After"));
      }),
    ),
  );

  it.effect("applies only valid changes and always regenerates the service index", () =>
    withHarness((h) =>
      Effect.gen(function* () {
        yield* setLocalTime(5, 1, 0);
        h.memoryEnabled = true;
        const { botId } = yield* h.bot.createBot({ name: "Validation", modelSelection: MODEL });
        const base = h.runtime.files.memory.memoryPath(h.runtime.botsDir, botId);
        const file = (name: string) => NodePath.join(base, name);
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(file("01-delete.md"), entry("Delete me"));
          await NodeFSP.writeFile(file("02-shorten.md"), entry("Short") + "x".repeat(500));
        });
        h.waitMemory = () =>
          Effect.promise(async () => {
            await NodeFSP.rm(file("01-delete.md"));
            await NodeFSP.writeFile(file("02-shorten.md"), entry("Short"));
            for (let index = 0; index < 8; index++) {
              await NodeFSP.writeFile(file(`03-entry-${index}.md`), entry(`Valid ${index}`));
            }
            await NodeFSP.writeFile(file("04-over-limit.md"), entry("Too many"));
            await NodeFSP.writeFile(file("05-large.md"), entry("Large") + "x".repeat(16 * 1024));
            await NodeFSP.writeFile(
              file("06-frontmatter.md"),
              `---
name: Bad
description: no
type: unsupported
---
`,
            );
            await NodeFSP.mkdir(file("07-dir"));
            await NodeFSP.symlink(file("02-shorten.md"), file("08-link.md"));
            await NodeFSP.writeFile(
              file("09-credential.md"),
              entry("Secret") + "ghp_abcdefghijklmnopqrstuvwxyz012345",
            );
            await NodeFSP.writeFile(file("10-data.txt"), "Unrelated file");
            await NodeFSP.writeFile(file("MEMORY.md"), "Overwritten index");
            return "completed" as const;
          });
        yield* flush(
          h,
          botId,
          'Forget the "Delete me" entry and remove the extra detail from Short.',
        );
        yield* h.drainMemory;
        expect(yield* Effect.promise(() => NodeFSP.readdir(base))).toEqual([
          "02-shorten.md",
          ...Array.from({ length: 8 }, (_, index) => `03-entry-${index}.md`),
          "MEMORY.md",
        ]);
        expect(yield* Effect.promise(() => NodeFSP.readFile(file("02-shorten.md"), "utf8"))).toBe(
          entry("Short"),
        );
        const index = yield* Effect.promise(() => NodeFSP.readFile(file("MEMORY.md"), "utf8"));
        expect(index).toContain("Generated by T3 Code");
        expect(index).toContain("[Short](02-shorten.md)");
        expect(index).not.toContain("Overwritten index");
        const profile = yield* h.bot.readProfile(new URLSearchParams({ botId }));
        expect(profile.memory.lastRun).toMatchObject({ failed: false, changed: 10 });
      }),
    ),
  );
});
