import {
  CommandId,
  MessageId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import type { ContinueInThreadOptions, ContinueInThreadResponse } from "@t3tools/fork-client/bots";
import { plainPreview } from "@t3tools/fork-client/text";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Cause from "effect/Cause";
import * as Result from "effect/Result";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../../orchestration-v2/ThreadMessageIntake.ts";
import { activeProjects, projectDefaults, resolveLaunchChoices } from "../threadLaunchDefaults.ts";
import { BotRuntime } from "./BotRuntime.ts";
import {
  releasePendingAttachments,
  releaseThreadAttachmentClaims,
  stageAttachments,
  verifiedChatAttachments,
} from "./attachments.ts";
import { BotOperationError, BotRejection } from "./errors.ts";
import type { ChatMessage } from "./store.ts";

const AnchorInput = Schema.Struct({
  botId: TrimmedNonEmptyString,
  messageId: TrimmedNonEmptyString,
});
const ContinueInput = Schema.Struct({
  ...AnchorInput.fields,
  projectId: TrimmedNonEmptyString,
  modelSelection: Schema.optional(Schema.Unknown),
  workspaceStrategy: Schema.optional(Schema.Unknown),
  ownership: Schema.optional(Schema.Literals(["bot", "standalone"])),
  scope: Schema.optional(Schema.Literals(["message", "recent"])),
  note: Schema.optional(Schema.String),
});
const decodeAnchor = Schema.decodeEffect(AnchorInput);
const decodeContinue = Schema.decodeUnknownEffect(ContinueInput);
const recentLimit = 5;
const textLimit = 12_000;
const quoteBudget = 24_000;
const truncationMarker = "\n[…truncated]";
const noteLimit = 4_000;
const defaultNote =
  "Briefly acknowledge the quoted Bot context, then outline two or three concrete directions or next steps to explore.";

const badRequest = (message: string, field?: string, cause?: unknown) =>
  new BotRejection({
    code: "bad_request",
    message,
    ...(field === undefined ? {} : { field }),
    ...(cause === undefined ? {} : { cause }),
  });

const readSource = Effect.fn("ForkBot.readContinuationSource")(function* (
  input: typeof AnchorInput.Type,
  limit: number,
) {
  const runtime = yield* BotRuntime;
  const store = runtime.existingStore();
  const bot = store === null ? null : yield* store.getBot(input.botId);
  if (bot === null || store === null) {
    return yield* new BotRejection({ code: "not_found", message: "That bot does not exist." });
  }
  const source = yield* store.conversationThroughMessage(bot.id, input.messageId, limit);
  if (source === null) {
    return yield* new BotRejection({
      code: "not_found",
      message: "That Bot message does not exist.",
    });
  }
  const { target } = source;
  if (!(target.role === "bot" || (target.role === "user" && target.turnRunId !== null))) {
    return yield* badRequest("Choose a Bot report or a sent message.", "messageId");
  }
  return { bot, store, ...source };
});

export const continueOptions = Effect.fn("ForkBot.continueOptions")(function* (
  params: URLSearchParams,
) {
  const input = yield* decodeAnchor({
    botId: params.get("botId") ?? "",
    messageId: params.get("messageId") ?? "",
  }).pipe(Effect.mapError((cause) => badRequest("Name the Bot and message.", undefined, cause)));
  const { bot, store } = yield* readSource(input, 0);
  const projects = yield* activeProjects();
  const choices = yield* Effect.forEach(projects, (project) =>
    projectDefaults(project).pipe(
      Effect.map(({ selection, runtimeMode }) => ({
        id: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
        defaultModel: selection,
        runtimeMode,
      })),
      Effect.mapError(
        (cause) => new BotOperationError({ stage: "resolve-project-defaults", cause }),
      ),
    ),
  );
  const activeProjectIds = new Set<string>(choices.map(({ id }) => id));
  const latestWorker = (yield* store.listThreads(bot.id)).findLast(({ projectId }) =>
    activeProjectIds.has(projectId),
  );
  return {
    projects: choices,
    defaultProjectId:
      latestWorker?.projectId ??
      choices.find(({ id }) => id === bot.workProjectId)?.id ??
      choices[0]?.id ??
      null,
    defaultWorkspaceStrategy: { type: "root" },
  } satisfies ContinueInThreadOptions;
});

const sliceText = (text: string, limit: number) =>
  text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "");

const truncateQuote = (text: string, limit: number) =>
  text.length <= limit ? text : sliceText(text, limit - truncationMarker.length) + truncationMarker;

function quoteMessage({ role, text }: ChatMessage): string {
  const body = text.trim();
  const lines = sliceText(body, textLimit)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `${role === "bot" ? "Bot" : "User"}:\n${lines}${body.length > textLimit ? truncationMarker : ""}`;
}

function quoteMessages(messages: ReadonlyArray<ChatMessage>, target: ChatMessage): string {
  const anchor = messages.find(({ id }) => id === target.id);
  const separator = "\n\n";
  const reserve = truncationMarker.length + separator.length;
  let pendingAnchor =
    anchor === undefined
      ? ""
      : truncateQuote(
          quoteMessage(anchor),
          messages.length === 1 ? quoteBudget : quoteBudget - reserve,
        );
  let quoted = "";
  for (const message of messages) {
    const join = quoted === "" ? "" : separator;
    if (message === anchor) {
      quoted += join + pendingAnchor;
      pendingAnchor = "";
      continue;
    }
    const next = quoted + join + quoteMessage(message);
    const limit =
      pendingAnchor === "" ? quoteBudget : quoteBudget - pendingAnchor.length - separator.length;
    if (next.length > limit) {
      const clipped = truncateQuote(next, limit);
      return pendingAnchor === "" ? clipped : clipped + separator + pendingAnchor;
    }
    quoted = next;
  }
  return quoted;
}

const isOrchestratorError = Schema.is(Orchestrator.OrchestratorV2Error);
const isThreadManagementError = Schema.is(ThreadManagement.ThreadManagementError);

type LaunchError = Effect.Error<ReturnType<typeof ThreadMessageIntake.launchThread>>;

function launchWasNotAccepted(error: LaunchError): boolean {
  if (error._tag === "ThreadManagementProviderInstanceDisabledError") return true;
  if (error._tag === "AttachmentClaimError") return false;
  if (error.operation === "resolve-project" || error.operation === "read-receipt") return true;
  return (
    (error.operation === "create-thread" || error.operation === "dispatch-message") &&
    (isOrchestratorError(error.cause) || isThreadManagementError(error.cause)) &&
    (error.operation !== "create-thread" || error.cause._tag !== "OrchestratorProjectionError") &&
    ThreadMessageIntake.dispatchWasNotAccepted(error.cause)
  );
}

const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

export const continueInThread = Effect.fn("ForkBot.continueInThread")(function* (body: unknown) {
  const input = yield* decodeContinue(body).pipe(
    Effect.mapError((cause) => badRequest("Choose a Bot message and a project.", undefined, cause)),
  );
  const note = input.note?.trim() ?? "";
  if (note.length > noteLimit)
    return yield* badRequest(`Use at most ${noteLimit} characters.`, "note");
  const { bot, store, target, previous } = yield* readSource(
    input,
    input.scope === "recent" ? recentLimit : 0,
  );
  const project = (yield* activeProjects()).find(({ id }) => id === input.projectId);
  if (project === undefined)
    return yield* badRequest("Choose a project in this environment.", "projectId");
  const defaults = yield* projectDefaults(project).pipe(
    Effect.mapError((cause) => new BotOperationError({ stage: "resolve-project-defaults", cause })),
  );
  const launchChoices = yield* resolveLaunchChoices(
    defaults,
    input.modelSelection,
    input.workspaceStrategy,
    badRequest,
  );
  const firing =
    target.routineMessageId == null
      ? null
      : yield* store.conversationThroughMessage(bot.id, target.routineMessageId, 0);
  const routineTitle = /^Routine "(.*)" (?:triggered|run by hand)$/s.exec(
    firing?.target.text ?? "",
  )?.[1];
  const title = sliceText(
    (note || routineTitle?.trim() || plainPreview(target.text) || "Continue in thread").replace(
      /\s+/g,
      " ",
    ),
    48,
  );
  const reports =
    input.scope !== "recent" && target.routineMessageId != null
      ? yield* store.routineReports(bot.id, target.routineMessageId)
      : [];
  const messages = reports.length > 0 ? reports : [...previous, target];
  const text = [note || defaultNote, "Quoted Bot chat", quoteMessages(messages, target)].join(
    "\n\n",
  );
  const runtime = yield* BotRuntime;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const owned = input.ownership !== "standalone";
  const uuid = yield* randomUuidV4;
  const threadId = ThreadId.make(owned ? `fork-bot_${uuid}` : uuid);
  const commandId = CommandId.make(threadId);
  const launch = Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      if (owned && (yield* store.getBot(bot.id)) === null) {
        return yield* new BotRejection({
          code: "not_found",
          message: "That bot does not exist.",
        });
      }
      const newItem = owned
        ? yield* store.addThread(
            {
              botId: bot.id,
              threadId,
              projectId: project.id,
              itemId: null,
              follow: "attention",
              createdAt: yield* nowIso,
            },
            null,
            title,
          )
        : null;
      if (owned) runtime.ownedThreads.set(threadId, bot.id);

      const rollback = Effect.gen(function* () {
        if (!owned) return;
        yield* store.removeThread(threadId, yield* nowIso, newItem !== null);
        runtime.ownedThreads.delete(threadId);
      }).pipe(Effect.orDie);
      const attachments = yield* restore(
        verifiedChatAttachments([
          target,
          ...messages.toReversed().filter(({ id }) => id !== target.id),
        ]),
      ).pipe(
        Effect.flatMap(stageAttachments),
        Effect.onError(() => rollback),
      );
      const result = yield* ThreadMessageIntake.launchThread({
        commandId,
        threadId,
        projectId: ProjectId.make(project.id),
        ...launchChoices,
        interactionMode: "default",
        title,
        initialMessage: { messageId: MessageId.make(commandId), text, attachments },
        createdBy: "user",
        creationSource: "server",
      }).pipe(
        Effect.onError((cause) =>
          Effect.gen(function* () {
            const error = Result.getOrUndefined(Cause.findError(cause));
            if (
              (error !== undefined && launchWasNotAccepted(error)) ||
              (yield* threads
                .getThreadShell(threadId)
                .pipe(Effect.orElseSucceed(() => undefined))) === null
            ) {
              if (owned) yield* rollback;
              if (attachments.length > 0) yield* releaseThreadAttachmentClaims(threadId);
            } else if (owned) {
              runtime.publish(bot.id);
            }
          }),
        ),
        Effect.mapError((cause) => new BotOperationError({ stage: "continue-in-thread", cause })),
        Effect.ensuring(releasePendingAttachments(attachments)),
      );
      if (owned) runtime.publish(bot.id);
      return {
        threadId: result.threadId,
        projectId: project.id,
      } satisfies ContinueInThreadResponse;
    }),
  );
  return yield* owned ? runtime.turnLock.withPermit(launch) : launch;
});
