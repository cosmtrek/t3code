// @effect-diagnostics nodeBuiltinImport:off - Context folders are plain files an agent writes; timestamps are wall-clock ISO strings for humans.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  CommandId,
  MessageId,
  ModelSelection,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  ProjectId,
  ThreadId,
  isProviderAvailable,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import {
  agentDraftReply,
  mentionablePeople,
  mentionsIn as replyMentions,
} from "@t3tools/fork-client/inbox-draft";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { resolveRuntimeMode } from "../../mcp/delegatedTaskModes.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../../orchestration-v2/ThreadMessageIntake.ts";
import * as Project from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { BotRuntime } from "../bot/BotRuntime.ts";
import type { BotStoreError, ItemStatus } from "../bot/store.ts";
import type { ChannelConfigEntry } from "../channels/config.ts";
import { EXAMPLE_SIMULATIONS } from "../channels/example/exampleChannel.ts";
import {
  isAdapterRequestError,
  channelAccess,
  type ChannelHub,
  type ChannelView,
} from "../channels/hub.ts";
import {
  Conversation,
  Message,
  RawPage,
  Mention,
  SendResult,
  Upload,
  Timestamp,
  type Conversation as ConversationType,
  type Message as MessageType,
} from "../channels/protocol.ts";
import * as Artifacts from "./artifacts.ts";
import {
  CONTEXT_FILE,
  DRAFT_FILE,
  MEDIA_DIR,
  REQUEST_FILE,
  buildContextMarkdown,
  firstMessage,
  mediaFileName,
  nameOrUnknown,
  parseFallbackDraft,
  threadTitle,
  type ContextImage,
} from "./context.ts";
import {
  agentUnseen,
  compareConversations,
  conversationCountsTowardBadge,
  delegationIdFor,
  deriveConversation,
  messagesInRange,
  rangeUntil,
  scopeIsChain,
  sortMessages,
  type ConversationState,
} from "./derive.ts";
import { InboxRuntime } from "./InboxRuntime.ts";
import { mentionsIn, userWroteAfter } from "./draftDelivery.ts";
import { inboxCliFiles, INBOX_TOKEN_FILE, INBOX_TOOL, quoteInboxPath } from "./cli.ts";
import { inboxDraftPreview, inboxToolHelp } from "./toolText.ts";
import type { BotHandler, Delegation, DelegationScope, Link, InboxStoreError } from "./store.ts";

export class InboxRejection extends Schema.TaggedError<
  InboxRejection,
  { readonly brand: unique symbol }
>()("InboxRejection", {
  code: Schema.Literals([
    "bad_request",
    "unauthorized",
    "missing",
    "scope_too_long",
    "empty_scope",
    "delivery_unknown",
    "upload_failed",
  ]),
  message: Schema.String,
  field: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {}

export class InboxOperationError extends Schema.TaggedError<
  InboxOperationError,
  { readonly brand: unique symbol }
>()("InboxOperationError", {
  stage: Schema.Literals([
    "save-channel",
    "remove-channel",
    "test-channel",
    "probe-channel",
    "simulate-channel",
    "list-conversations",
    "read-chain",
    "read-history",
    "read-conversation",
    "read-media",
    "save-image",
    "resolve-project-defaults",
    "launch-delegation",
    "send-message",
    "settle-delegation",
    "upload-file",
  ]),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Inbox operation failed during ${this.stage}.`;
  }
}

export class InboxContextError extends Schema.TaggedError<
  InboxContextError,
  { readonly brand: unique symbol }
>()("InboxContextError", {
  stage: Schema.Literals([
    "create-context-directory",
    "create-media-directory",
    "write-context",
    "remove-context-directory",
    "handler-draft",
  ]),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Inbox context preparation failed during ${this.stage}.`;
  }
}

const prettyJson = (value: object) => `${JSON.stringify(value, null, 2)}\n`;

const badRequest = (message: string, field?: string, cause?: unknown) =>
  new InboxRejection({
    code: "bad_request",
    message,
    ...(field ? { field } : {}),
    ...(cause === undefined ? {} : { cause }),
  });

const CONVERSATION_LIMIT = 100;
const MESSAGE_LIMIT = 200;
/** One page of a conversation's chat; older pages load as the reader scrolls up. */
const CONVERSATION_MESSAGE_LIMIT = 100;
/** Page caps: far above a real inbox, low enough that a looping adapter cannot hang a request. */
const CONVERSATION_PAGES = 20;
const MESSAGE_PAGES = 50;
/** How far back a range delegation reads to find its first message. */
const RANGE_PAGES = 20;
const PREVIEW_CHARS = 140;
const SENDER_HISTORY_MS = 7 * 24 * 3_600_000;
/** A channel read for the first time shows only its last week as unread. */
const FIRST_READ_LOOKBACK_MS = 7 * 24 * 3_600_000;

const decodeSendResultOption = Schema.decodeUnknownOption(SendResult);
const decodeUpload = Schema.decodeUnknownOption(Upload);

/**
 * A list of ids in the adapter's send answer. Read apart from `messageId`, so a malformed one
 * never hides that the message went out.
 */
const idsIn = (answer: unknown, key: string): ReadonlySet<string> => {
  const value: unknown =
    typeof answer === "object" && answer !== null ? Reflect.get(answer, key) : undefined;
  return new Set(Array.isArray(value) ? value.filter((id) => typeof id === "string") : []);
};
const decodeModelSelection = Schema.decodeUnknownEffect(ModelSelection);
const decodeWorkspaceStrategy = Schema.decodeUnknownEffect(
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
);
type WorkspaceStrategy = OrchestrationV2ThreadLaunchWorkspaceStrategy;

const enc = encodeURIComponent;
const conversationsPath = `/conversations?relevant=1&limit=${CONVERSATION_LIMIT}`;
const chainPath = (conversationId: string, rootId: string) =>
  `/conversations/${enc(conversationId)}/messages?root=${enc(rootId)}&limit=${MESSAGE_LIMIT}`;
const conversationMessagesPath = (conversationId: string, cursor: string | undefined) =>
  `/conversations/${enc(conversationId)}/messages?order=desc&limit=${CONVERSATION_MESSAGE_LIMIT}${
    cursor === undefined ? "" : `&cursor=${enc(cursor)}`
  }`;

export interface ProjectPathMatch {
  readonly path: string;
  readonly projectId: string | null;
  readonly projectTitle: string | null;
}

function expandHome(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "~") return NodeOS.homedir();
  if (trimmed.startsWith("~/")) return NodePath.join(NodeOS.homedir(), trimmed.slice(2));
  return trimmed;
}

function matchProjectPaths(
  paths: ReadonlyArray<string>,
  projects: ReadonlyArray<Pick<OrchestrationProjectShell, "id" | "title" | "workspaceRoot">>,
): ReadonlyArray<ProjectPathMatch> {
  return paths.map((raw) => {
    const wanted = NodePath.resolve(expandHome(raw));
    const project = projects.find(
      (candidate) => NodePath.resolve(candidate.workspaceRoot) === wanted,
    );
    return { path: raw, projectId: project?.id ?? null, projectTitle: project?.title ?? null };
  });
}

const activeProjects = Effect.gen(function* () {
  const projects = yield* Project.ProjectService;
  const shells = yield* projects.listShells().pipe(Effect.orElseSucceed(() => []));
  return shells.filter((shell) => !shell.archivedAt);
});

export interface ChannelListEntry extends ChannelView {
  readonly projectMatches: ReadonlyArray<ProjectPathMatch>;
}

/** The one shape the settings page gets a channel in, from the list and from a test alike. */
const channelEntry = Effect.fn("ForkChannels.entry")(function* (view: ChannelView) {
  const projects = yield* activeProjects;
  return {
    ...view,
    projectMatches: matchProjectPaths(view.config?.defaultProjectPaths ?? [], projects),
  } satisfies ChannelListEntry;
});

const listChannels = Effect.fn("ForkChannels.list")(function* () {
  const { hub } = yield* InboxRuntime;
  return { channels: yield* Effect.forEach(hub.list(), channelEntry) };
});

const ChannelInput = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["http-adapter", "example"]),
  name: Schema.String,
  baseUrl: Schema.String,
  tokenFile: Schema.String,
  enabled: Schema.Boolean,
});
const decodeChannelInput = Schema.decodeUnknownEffect(ChannelInput);

const saveChannel = Effect.fn("ForkChannels.save")(function* (
  body: unknown,
  options: { readonly create: boolean },
) {
  const input = yield* decodeChannelInput(body).pipe(
    Effect.mapError((cause) => badRequest("The channel is missing fields.", undefined, cause)),
  );
  const { hub } = yield* InboxRuntime;
  return yield* hub
    .save(input satisfies ChannelConfigEntry, options)
    .pipe(Effect.mapError((cause) => new InboxOperationError({ stage: "save-channel", cause })));
});

const removeChannel = Effect.fn("ForkChannels.remove")(function* (channelId: string) {
  const { hub } = yield* InboxRuntime;
  const removed = yield* hub
    .remove(channelId)
    .pipe(Effect.mapError((cause) => new InboxOperationError({ stage: "remove-channel", cause })));
  return { removed };
});

const testChannel = Effect.fn("ForkChannels.test")(function* (channelId: string) {
  const { hub } = yield* InboxRuntime;
  return yield* channelEntry(
    yield* hub
      .test(channelId)
      .pipe(Effect.mapError((cause) => new InboxOperationError({ stage: "test-channel", cause }))),
  );
});

const ProbeInput = Schema.Struct({ baseUrl: Schema.String, tokenFile: Schema.String });
const decodeProbeInput = Schema.decodeUnknownEffect(ProbeInput);

const probeChannel = Effect.fn("ForkChannels.probe")(function* (body: unknown) {
  const input = yield* decodeProbeInput(body).pipe(
    Effect.mapError((cause) =>
      badRequest("Give the adapter's address and token file.", undefined, cause),
    ),
  );
  const { hub } = yield* InboxRuntime;
  return yield* hub
    .probe(input)
    .pipe(Effect.mapError((cause) => new InboxOperationError({ stage: "probe-channel", cause })));
});

const SimulateInput = Schema.Struct({
  channelId: Schema.String,
  simulation: Schema.Literals(EXAMPLE_SIMULATIONS),
});
const decodeSimulateInput = Schema.decodeUnknownEffect(SimulateInput);

const simulateChannel = Effect.fn("ForkChannels.simulate")(function* (body: unknown) {
  const input = yield* decodeSimulateInput(body).pipe(
    Effect.mapError((cause) =>
      badRequest("Name the channel and a state to simulate.", undefined, cause),
    ),
  );
  const { hub } = yield* InboxRuntime;
  return yield* channelEntry(
    yield* hub
      .simulate(input.channelId, input.simulation)
      .pipe(
        Effect.mapError((cause) => new InboxOperationError({ stage: "simulate-channel", cause })),
      ),
  );
});

export type LinkedThreadStatus = "running" | "idle" | "archived" | "deleted" | "unknown";

export interface LinkedThreadView {
  readonly threadId: string;
  readonly projectId: string;
  readonly title: string | null;
  readonly status: LinkedThreadStatus;
  /** When its last run worth a look finished; null while running or after a quiet run. */
  readonly runCompletedAt: string | null;
  readonly createdAt: string;
  readonly detachedAt: string | null;
}

const RUNNING = new Set<string>(ThreadManagement.ACTIVE_RUN_STATUSES);

function threadStatus(shell: OrchestrationV2ThreadShell): LinkedThreadStatus {
  if (shell.archivedAt !== null) return "archived";
  return shell.activeRunId !== null || RUNNING.has(shell.status) ? "running" : "idle";
}

/** A stopped run, a rollback, or a background-work wake (a Monitor line) has nothing new to show. */
const NOTABLE_RUN_STATUSES = new Set<string>(["completed", "failed", "interrupted"]);

function runCompletedAt(shell: OrchestrationV2ThreadShell): string | null {
  if (
    threadStatus(shell) === "running" ||
    !NOTABLE_RUN_STATUSES.has(shell.status) ||
    shell.latestRunStopRequested === true ||
    shell.latestRunBackgroundWake === true ||
    !shell.latestRunCompletedAt
  ) {
    return null;
  }
  return DateTime.formatIso(shell.latestRunCompletedAt);
}

/**
 * A thread that could not write into its context folder answers with tags instead. Read each
 * finished run once and write what it holds, so the rest of the inbox reads only files.
 */
const applyFallbackFor = Effect.fn("ForkInbox.applyFallback")(function* (
  contextDir: string,
  shell: OrchestrationV2ThreadShell,
) {
  const contextFiles = yield* Artifacts.Artifacts;
  const runId = shell.latestRunId;
  // Only a finished run: a launch reads as idle for a moment before its run starts.
  if (
    runId === null ||
    threadStatus(shell) === "running" ||
    shell.latestRunCompletedAt === null ||
    shell.latestRunCompletedAt === undefined
  ) {
    return;
  }
  if (yield* contextFiles.fallbackApplied(contextDir, runId)) return;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const records = yield* threads
    .getThreadRecords(shell.id, ["messages"], {
      messageRunIds: [runId],
      messageRoles: ["assistant"],
    })
    .pipe(Effect.orElseSucceed(() => null));
  if (records === null) return;
  const finished = records.messages.filter((message) => !message.streaming);
  const last = finished.toSorted(
    (left, right) =>
      DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt),
  )[finished.length - 1];
  const draft = last ? parseFallbackDraft(last.text) : null;
  yield* contextFiles.applyFallback(contextDir, runId, draft).pipe(Effect.ignore);
});

/**
 * The link's thread as it is now. A thread that no longer exists detaches the link. Only the
 * delegation's current link fills its folder from tags; older ones are history and stay as they are.
 */
const inspectLink = Effect.fn("ForkInbox.inspectLink")(function* (
  link: Link,
  options: { readonly current: boolean },
) {
  const runtime = yield* InboxRuntime;
  const contextFiles = yield* Artifacts.Artifacts;
  const base = {
    threadId: link.threadId,
    projectId: link.projectId,
    createdAt: link.createdAt,
    detachedAt: link.detachedAt,
  };
  if (link.detachedAt !== null && link.detachedReason === "deleted") {
    return {
      ...base,
      title: null,
      status: "deleted",
      runCompletedAt: null,
    } satisfies LinkedThreadView;
  }
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(ThreadId.make(link.threadId))
    .pipe(Effect.orElseSucceed(() => undefined));
  if (shell === undefined)
    return {
      ...base,
      title: null,
      status: "unknown",
      runCompletedAt: null,
    } satisfies LinkedThreadView;
  if (shell === null || shell.deletedAt !== null) {
    const at = link.detachedAt ?? DateTime.formatIso(yield* DateTime.now);
    if (link.detachedAt === null) {
      yield* runtime.store.detachLink(link.delegationId, link.threadId, "deleted", at);
    }
    return {
      ...base,
      detachedAt: at,
      title: null,
      status: "deleted",
      runCompletedAt: null,
    } satisfies LinkedThreadView;
  }
  if (options.current && link.detachedAt === null) {
    yield* applyFallbackFor(
      contextFiles.threadContextDir(runtime.itemsDir, link.delegationId, link.threadId),
      shell,
    );
  }
  return {
    ...base,
    title: shell.title,
    status: threadStatus(shell),
    runCompletedAt: runCompletedAt(shell),
  } satisfies LinkedThreadView;
});

/** The newest link still attached; older ones were replaced or lost their thread. */
const activeLinkOf = (links: ReadonlyArray<Link>) => links.find((link) => link.detachedAt === null);

const isCurrent = (thread: LinkedThreadView | null): thread is LinkedThreadView =>
  thread !== null && thread.detachedAt === null && thread.status !== "deleted";

export interface InboxConversation extends ConversationState {
  readonly id: string;
  readonly channelId: string;
  readonly kind: ConversationType["kind"];
  readonly name: string;
  readonly lastActivityAt: string;
  readonly lastMessage: ConversationType["lastMessage"];
  /** Notifications are off for it in the chat app. */
  readonly muted: boolean;
}

export interface InboxDelegation {
  readonly id: string;
  readonly channelId: string;
  readonly conversationId: string;
  /** Empty when the channel no longer lists the conversation. */
  readonly conversationName: string;
  readonly anchorMessageId: string;
  readonly scope: DelegationScope | null;
  readonly preview: string | null;
  readonly createdAt: string;
  readonly thread: LinkedThreadView | null;
  readonly handler: BotHandler | null;
  readonly handlerStatus: ItemStatus | null;
  /** The thread finished a run after the user last looked. */
  readonly agentUnseen: boolean;
  readonly hasDraft: boolean;
  /** When the user last replied from this delegation; null before the first reply. */
  readonly lastSentAt: string | null;
  /** When the user marked it done; null while it is open. */
  readonly settledAt: string | null;
}

/** The count only: the records themselves may hold message text. */
const warnSkipped = (channelId: string, list: string, skipped: number) =>
  skipped === 0
    ? Effect.void
    : Effect.logWarning(
        `Skipped ${skipped} ${list} from the adapter that do not match the protocol.`,
        {
          channelId,
        },
      );

interface ChannelListing {
  readonly conversations: ReadonlyArray<InboxConversation>;
  readonly delegations: ReadonlyArray<InboxDelegation>;
  readonly stale: boolean;
  /** The page cap the conversation list hit before it ended; null when it was read to its end. */
  readonly truncatedAtPages: number | null;
  /** Conversations left out because they did not decode. */
  readonly skipped: number;
  /** The conversations as the adapter sent them. */
  readonly raw: ReadonlyArray<ConversationType>;
}

interface ListingMemo {
  readonly revision: number;
  readonly at: number;
  readonly fiber: Fiber.Fiber<ChannelListing, InboxOperationError | InboxStoreError>;
}

/** Bounds a change no signal announced, as the client's poll does. */
const LISTING_MEMO_MS = 10_000;
const listingMemos = new WeakMap<ChannelHub["Service"], Map<string, ListingMemo>>();

/**
 * One event sends the overview, the list, and the open delegation here at once. They share one
 * read of the channel, reused until the hub's revision for it moves (an adapter event, a read, a
 * link, a thread's run) or it gets old.
 */
const readChannel = Effect.fn("ForkInbox.readChannel")(function* (channelId: string) {
  const { hub } = yield* InboxRuntime;
  let memos = listingMemos.get(hub);
  if (memos === undefined) {
    memos = new Map();
    listingMemos.set(hub, memos);
  }
  const revision = hub.revision(channelId);
  const now = yield* Clock.currentTimeMillis;
  let memo = memos.get(channelId);
  if (memo === undefined || memo.revision !== revision || now - memo.at >= LISTING_MEMO_MS) {
    // Detached: a client that gives up must not cancel the read the others are waiting on.
    memo = { revision, at: now, fiber: yield* Effect.forkDetach(computeChannel(channelId)) };
    memos.set(channelId, memo);
  }
  const joined = memo;
  return yield* Fiber.join(joined.fiber).pipe(
    Effect.tapError(() =>
      Effect.sync(() => {
        if (memos.get(channelId) === joined) memos.delete(channelId);
      }),
    ),
  );
});

const inspectDelegation = Effect.fn("ForkInbox.inspectDelegation")(function* (
  delegation: Delegation,
  links: ReadonlyArray<Link>,
) {
  const runtime = yield* InboxRuntime;
  const contextFiles = yield* Artifacts.Artifacts;
  const shown = activeLinkOf(links) ?? links[0];
  const thread = shown ? yield* inspectLink(shown, { current: shown.detachedAt === null }) : null;
  const [artifacts, sent] = yield* Effect.all(
    [
      thread
        ? contextFiles.readArtifacts(
            contextFiles.threadContextDir(runtime.itemsDir, delegation.id, thread.threadId),
          )
        : Effect.succeed({ draft: null }),
      contextFiles.readSent(NodePath.join(runtime.itemsDir, delegation.id)),
    ],
    { concurrency: "unbounded" },
  );
  return { thread, artifacts, lastSentAt: sent[0]?.sentAt ?? null };
});

const handlerStatuses = Effect.fn("ForkInbox.handlerStatuses")(function* (
  delegations: ReadonlyArray<Delegation>,
) {
  const statuses = new Map<string, Map<string, ItemStatus>>();
  const bots = (yield* BotRuntime).existingStore();
  if (bots === null) return statuses;
  const ids = new Set(delegations.flatMap(({ handler }) => (handler ? [handler.id] : [])));
  for (const id of ids) {
    const items = yield* bots.listItems(id).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read the bot's follow-up statuses.", {
          botId: id,
          cause,
        }).pipe(Effect.as([])),
      ),
    );
    const byDelegation = new Map<string, ItemStatus>();
    // Items are ordered by ascending ID. The newest item for a delegation wins.
    for (const item of items) {
      if (item.followUp) byDelegation.set(item.followUp.delegationId, item.status);
    }
    statuses.set(id, byDelegation);
  }
  return statuses;
});

const computeChannel = Effect.fn("ForkInbox.computeChannel")(function* (channelId: string) {
  const runtime = yield* InboxRuntime;
  const { hub, store } = runtime;
  const listed = yield* hub
    .getAllPages(channelId, conversationsPath, Conversation, { maxPages: CONVERSATION_PAGES })
    .pipe(
      Effect.mapError((cause) => new InboxOperationError({ stage: "list-conversations", cause })),
    );
  const reads = new Map(
    (yield* store.listConversationReads(channelId)).map(
      (read) => [read.conversationId, read] as const,
    ),
  );
  const readAllBefore = yield* store.readAllBefore(
    channelId,
    DateTime.formatIso(
      DateTime.makeUnsafe((yield* Clock.currentTimeMillis) - FIRST_READ_LOOKBACK_MS),
    ),
  );
  const conversations = listed.items
    .map(
      (conversation) =>
        ({
          ...deriveConversation({
            conversation,
            read: reads.get(conversation.id) ?? null,
            readAllBefore,
          }),
          id: conversation.id,
          channelId,
          kind: conversation.kind,
          name: conversation.name,
          lastActivityAt: conversation.lastActivityAt,
          lastMessage: conversation.lastMessage,
          muted: conversation.muted,
        }) satisfies InboxConversation,
    )
    .toSorted(compareConversations);
  const linksByDelegation = new Map<string, Link[]>();
  // Newest first, so each delegation's list starts with its latest link.
  for (const link of yield* store.listLinks(channelId)) {
    const list = linksByDelegation.get(link.delegationId) ?? [];
    list.push(link);
    linksByDelegation.set(link.delegationId, list);
  }
  const names = new Map(listed.items.map((conversation) => [conversation.id, conversation.name]));
  const storedDelegations = yield* store.listDelegations(channelId);
  const statuses = yield* handlerStatuses(storedDelegations);
  const delegations = yield* Effect.forEach(
    storedDelegations,
    (delegation) =>
      Effect.gen(function* () {
        const handlerStatus = delegation.handler
          ? (statuses.get(delegation.handler.id)?.get(delegation.id) ?? null)
          : null;
        // A settled delegation is history: it raises no signal, so its thread is not read here.
        if (delegation.settledAt !== null) {
          return {
            id: delegation.id,
            channelId,
            conversationId: delegation.conversationId,
            conversationName: names.get(delegation.conversationId) ?? "",
            anchorMessageId: delegation.anchorMessageId,
            scope: delegation.scope,
            preview: delegation.preview,
            createdAt: delegation.createdAt,
            thread: null,
            handler: delegation.handler,
            handlerStatus,
            agentUnseen: false,
            hasDraft: false,
            lastSentAt: null,
            settledAt: delegation.settledAt,
          } satisfies InboxDelegation;
        }
        const { thread, artifacts, lastSentAt } = yield* inspectDelegation(
          delegation,
          linksByDelegation.get(delegation.id) ?? [],
        );
        // A deleted or replaced thread is history: its draft and runs no longer count.
        const current = delegation.handler === null && isCurrent(thread) ? thread : null;
        const handlerDraft = delegation.handler ? yield* readDraftFile(delegation.id) : null;
        return {
          id: delegation.id,
          channelId,
          conversationId: delegation.conversationId,
          conversationName: names.get(delegation.conversationId) ?? "",
          anchorMessageId: delegation.anchorMessageId,
          scope: delegation.scope,
          preview: delegation.preview,
          createdAt: delegation.createdAt,
          thread,
          handler: delegation.handler,
          handlerStatus,
          agentUnseen: agentUnseen({
            delegation,
            runCompletedAt: current?.runCompletedAt ?? null,
            readAllBefore,
          }),
          hasDraft: delegation.handler
            ? handlerDraft !== null
            : current !== null && artifacts.draft !== null,
          lastSentAt,
          settledAt: null,
        } satisfies InboxDelegation;
      }),
    { concurrency: 4 },
  );
  yield* warnSkipped(channelId, "conversations", listed.skipped);
  return {
    conversations,
    delegations,
    stale: listed.stale,
    truncatedAtPages: listed.complete ? null : CONVERSATION_PAGES,
    skipped: listed.skipped,
    raw: listed.items,
  } satisfies ChannelListing;
});

export interface InboxChannelSummary {
  readonly id: string;
  readonly name: string;
  readonly kind: ChannelView["kind"];
  readonly status: ChannelView["status"];
  readonly statusSince: string;
  readonly lastSyncAt: string | null;
  readonly selfName: string | null;
  readonly access: ReturnType<typeof channelAccess>;
  /** The optional parts of the protocol the adapter implements. */
  readonly capabilities: ReadonlyArray<string>;
  readonly unreadCount: number | null;
  /** What may wait on the user, for the sidebar; null until the listing is read. */
  readonly attention: ChannelAttention | null;
  readonly error: string | null;
}

/**
 * Unread DMs, mentions, and conversations with an open follow-up, with those follow-ups. The
 * client picks the ones that need the user, since a follow-up's blocked thread is client state.
 */
interface ChannelAttention {
  readonly conversations: ReadonlyArray<InboxConversation>;
  readonly delegations: ReadonlyArray<InboxDelegation>;
}

const badgeCount = (listing: ChannelListing) => {
  // The client adds blocked Agent threads from its live sidebar state.
  const drafted = new Set(
    listing.delegations
      .filter(({ hasDraft, settledAt }) => hasDraft && settledAt === null)
      .map(({ conversationId }) => conversationId),
  );
  return listing.conversations.filter(
    (conversation) =>
      drafted.has(conversation.id) ||
      conversationCountsTowardBadge(conversation.kind, conversation),
  ).length;
};

const attentionOf = (listing: ChannelListing): ChannelAttention => {
  const delegations = listing.delegations.filter((delegation) => delegation.settledAt === null);
  const followed = new Set(delegations.map((delegation) => delegation.conversationId));
  return {
    conversations: listing.conversations.filter(
      (conversation) =>
        followed.has(conversation.id) ||
        conversationCountsTowardBadge(conversation.kind, conversation),
    ),
    delegations,
  };
};

/** How long the overview waits on a channel's listing before answering without its count. */
const OVERVIEW_WAIT = "500 millis";

/** Enabled channels with their state and attention candidates. */
const overview = Effect.fn("ForkInbox.overview")(function* () {
  const { hub } = yield* InboxRuntime;
  const channels = hub.list().filter((channel) => channel.enabled);
  const summaries = yield* Effect.forEach(
    channels,
    (channel) =>
      Effect.gen(function* () {
        const access = channelAccess(channel.status);
        const read = access.read
          ? yield* readChannel(channel.id).pipe(
              Effect.map((result) => ({ ok: true as const, result })),
              Effect.catchTags({
                InboxOperationError: (error) =>
                  Effect.succeed({ ok: false as const, error: describeInboxError(error) }),
              }),
              Effect.timeoutOption(OVERVIEW_WAIT),
            )
          : Option.none();
        if (access.read && Option.isNone(read)) {
          // The read goes on; clients refetch the count once it lands.
          yield* Effect.forkDetach(
            readChannel(channel.id).pipe(
              Effect.andThen(hub.publish({ type: "counts", channelId: channel.id })),
              Effect.ignore,
            ),
          );
        }
        const listing = Option.getOrNull(read);
        return {
          id: channel.id,
          name: channel.config?.displayName ?? channel.name,
          kind: channel.kind,
          status: channel.status,
          statusSince: channel.statusSince,
          lastSyncAt: channel.health?.lastSyncAt ?? null,
          selfName: channel.health?.self.name ?? null,
          access,
          capabilities: channel.config?.capabilities ?? [],
          unreadCount: listing?.ok === true ? badgeCount(listing.result) : null,
          attention: listing?.ok === true ? attentionOf(listing.result) : null,
          error:
            listing?.ok === false
              ? listing.error
              : (channel.steps.find((step) => !step.ok)?.detail ?? null),
        } satisfies InboxChannelSummary;
      }),
    { concurrency: 2 },
  );
  return { channels: summaries };
});

const channelOrMissing = Effect.fn("ForkInbox.channel")(function* (channelId: string) {
  const { hub } = yield* InboxRuntime;
  const channel = hub.get(channelId);
  if (channel === null) {
    return yield* new InboxRejection({
      code: "missing",
      message: "No such channel.",
    });
  }
  return channel;
});

const listInbox = Effect.fn("ForkInbox.list")(function* (channelId: string) {
  const channel = yield* channelOrMissing(channelId);
  const result = yield* readChannel(channelId);
  return {
    conversations: result.conversations,
    delegations: result.delegations,
    stale: result.stale,
    truncatedAtPages: result.truncatedAtPages,
    skipped: result.skipped,
    access: channelAccess(channel.status),
    status: channel.status,
  };
});

const decodeMessageExit = Schema.decodeUnknownExit(Message);

function decodeMessages(items: ReadonlyArray<unknown>) {
  const messages: Array<MessageType> = [];
  let skipped = 0;
  for (const raw of items) {
    const decoded = decodeMessageExit(raw);
    if (decoded._tag === "Success") messages.push(decoded.value);
    else skipped += 1;
  }
  return { messages, skipped };
}

interface ScopeMessages {
  /** Oldest first. */
  readonly messages: ReadonlyArray<MessageType>;
  /** Every message the scope covers was read. */
  readonly complete: boolean;
  /** The adapter no longer has the chain's first message; only its replies were read. */
  readonly rootMissing: boolean;
  readonly skipped: number;
  readonly stale: boolean;
}

const readChain = Effect.fn("ForkInbox.readChain")(function* (
  channelId: string,
  conversationId: string,
  rootId: string,
  options: { readonly cacheMs?: number },
) {
  const { hub } = yield* InboxRuntime;
  const result = yield* hub
    .getAllPages(channelId, chainPath(conversationId, rootId), Message, {
      ...options,
      maxPages: MESSAGE_PAGES,
    })
    .pipe(Effect.mapError((cause) => new InboxOperationError({ stage: "read-chain", cause })));
  yield* warnSkipped(channelId, "messages", result.skipped);
  const messages = sortMessages(result.items);
  return {
    messages,
    complete: result.complete,
    rootMissing: !messages.some((message) => message.id === rootId),
    skipped: result.skipped,
    stale: result.stale,
  } satisfies ScopeMessages;
});

/** Reads the conversation back, newest page first, until `anchorMessageId` turns up. */
const readBackTo = Effect.fn("ForkInbox.readBackTo")(function* (
  channelId: string,
  conversationId: string,
  anchorMessageId: string,
  options: { readonly cacheMs?: number },
) {
  const { hub } = yield* InboxRuntime;
  const messages: Array<MessageType> = [];
  const cursors = new Set<string>();
  let skipped = 0;
  let stale = false;
  let cursor: string | undefined;
  let found = false;
  for (let page = 0; page < RANGE_PAGES && !found; page++) {
    const answer = yield* hub
      .getJson(channelId, conversationMessagesPath(conversationId, cursor), RawPage, options)
      .pipe(Effect.mapError((cause) => new InboxOperationError({ stage: "read-history", cause })));
    if (answer.stale) stale = true;
    const decoded = decodeMessages(answer.value.items);
    messages.push(...decoded.messages);
    skipped += decoded.skipped;
    found = decoded.messages.some((message) => message.id === anchorMessageId);
    const next = answer.value.nextCursor;
    if (next === null || cursors.has(next)) break;
    cursors.add(next);
    cursor = next;
  }
  yield* warnSkipped(channelId, "messages", skipped);
  return { messages: sortMessages(messages), found, skipped, stale };
});

/** The messages a delegation covers, as it reads now. */
const readScope = Effect.fn("ForkInbox.readScope")(function* (
  delegation: Pick<
    Delegation,
    "channelId" | "conversationId" | "anchorMessageId" | "scope" | "untilAt"
  >,
  kind: ConversationType["kind"],
  options: { readonly cacheMs?: number },
) {
  const { channelId, conversationId, anchorMessageId } = delegation;
  if (scopeIsChain(delegation, kind)) {
    return yield* readChain(channelId, conversationId, anchorMessageId, options);
  }
  const back = yield* readBackTo(channelId, conversationId, anchorMessageId, options);
  const anchor = back.messages.find((message) => message.id === anchorMessageId);
  return {
    messages: messagesInRange(
      back.messages,
      anchorMessageId,
      rangeUntil(delegation, anchor?.createdAt ?? null),
    ),
    complete: back.found,
    rootMissing: false,
    skipped: back.skipped,
    stale: back.stale,
  } satisfies ScopeMessages;
});

const DelegationQuery = Schema.Struct({ channelId: Schema.String, delegationId: Schema.String });
const decodeDelegationQuery = Schema.decodeUnknownEffect(DelegationQuery);

const missingDelegation = () =>
  new InboxRejection({
    code: "missing",
    message: "No such delegation.",
  });

const findDelegation = Effect.fn("ForkInbox.findDelegation")(function* (
  channelId: string,
  delegationId: string,
) {
  const runtime = yield* InboxRuntime;
  const channel = yield* channelOrMissing(channelId);
  const delegation = yield* runtime.store.getDelegation(delegationId);
  if (delegation === null || delegation.channelId !== channelId) return yield* missingDelegation();
  const listing = yield* readChannel(channelId);
  const listed = listing.delegations.find((candidate) => candidate.id === delegationId);
  if (listed === undefined) return yield* missingDelegation();
  // The listing skips a settled delegation's thread; opening it shows its history.
  const item =
    listed.settledAt === null
      ? listed
      : yield* inspectDelegation(
          delegation,
          yield* runtime.store.linksForDelegation(delegation.id),
        ).pipe(Effect.map(({ thread, lastSentAt }) => ({ ...listed, thread, lastSentAt })));
  const conversation = listing.raw.find((candidate) => candidate.id === delegation.conversationId);
  return {
    delegation,
    item,
    conversation: {
      id: delegation.conversationId,
      name: conversation?.name ?? delegation.conversationName ?? delegation.conversationId,
      kind: conversation?.kind ?? delegation.conversationKind ?? "group",
    },
    channel,
  };
});

const readDelegation = Effect.fn("ForkInbox.readDelegation")(function* (query: URLSearchParams) {
  const input = yield* decodeDelegationQuery(Object.fromEntries(query)).pipe(
    Effect.mapError((cause) => badRequest("Name the channel and delegation.", undefined, cause)),
  );
  const runtime = yield* InboxRuntime;
  const contextFiles = yield* Artifacts.Artifacts;
  const { delegation, item, conversation, channel } = yield* findDelegation(
    input.channelId,
    input.delegationId,
  );
  const scoped = yield* readScope(delegation, conversation.kind, { cacheMs: 5_000 });
  const thread = item.thread;
  // Only the current thread's draft can go into the reply box.
  const handlerDraft = delegation.handler ? yield* readDraftFile(delegation.id) : null;
  const threadDraft =
    !delegation.handler && thread && isCurrent(thread)
      ? yield* readThreadDraft(
          contextFiles.threadContextDir(runtime.itemsDir, item.id, thread.threadId),
          thread.threadId,
        )
      : null;
  const history = yield* Effect.forEach(
    (yield* runtime.store.linksForDelegation(item.id)).filter(
      (link) => link.threadId !== thread?.threadId,
    ),
    (link) => inspectLink(link, { current: false }),
  );
  const access = channelAccess(channel.status);
  return {
    delegation: item,
    conversation,
    messages: scoped.messages,
    complete: scoped.complete,
    rootMissing: scoped.rootMissing,
    stale: scoped.stale,
    skipped: scoped.skipped,
    canSend: access.send,
    draft: handlerDraft?.text ?? threadDraft?.text ?? null,
    draftReplyToId: handlerDraft?.replyToId ?? null,
    draftVersion: handlerDraft?.version ?? threadDraft?.version ?? null,
    previousThreads: history,
  };
});

const ConversationInput = Schema.Struct({
  channelId: Schema.String,
  conversationId: Schema.String,
  cursor: Schema.optional(Schema.String),
});
const decodeConversationInput = Schema.decodeUnknownEffect(ConversationInput);

/** One page of the conversation, newest first from the adapter, oldest first to the client. */
const readConversation = Effect.fn("ForkInbox.readConversation")(function* (
  query: URLSearchParams,
  cacheMs = 5_000,
) {
  const input = yield* decodeConversationInput(Object.fromEntries(query)).pipe(
    Effect.mapError((cause) => badRequest("Name the channel and conversation.", undefined, cause)),
  );
  const { hub } = yield* InboxRuntime;
  const page = yield* hub
    .getJson(
      input.channelId,
      conversationMessagesPath(input.conversationId, input.cursor),
      RawPage,
      { cacheMs },
    )
    .pipe(
      Effect.mapError((cause) => new InboxOperationError({ stage: "read-conversation", cause })),
    );
  const { messages, skipped } = decodeMessages(page.value.items);
  yield* warnSkipped(input.channelId, "messages", skipped);
  return {
    messages: sortMessages(messages),
    nextCursor: page.value.nextCursor,
    stale: page.stale,
    skipped,
  };
});

const media = Effect.fn("ForkInbox.media")(function* (query: URLSearchParams) {
  const channelId = query.get("channelId");
  const messageId = query.get("messageId");
  const key = query.get("key");
  if (!channelId || !messageId || !key) return yield* badRequest("Name the message and its file.");
  const { hub } = yield* InboxRuntime;
  return yield* hub
    .getMedia(channelId, `/media/${enc(messageId)}/${enc(key)}`)
    .pipe(Effect.mapError((cause) => new InboxOperationError({ stage: "read-media", cause })));
});

const ReadInput = Schema.Struct({
  channelId: Schema.String,
  conversationId: Schema.String,
  read: Schema.Boolean,
  /** The newest message the client showed: what is marked read is what the user saw. */
  lastMessageAt: Schema.optional(Timestamp),
});
const decodeReadInput = Schema.decodeUnknownEffect(ReadInput);

const setRead = Effect.fn("ForkInbox.setRead")(function* (body: unknown) {
  const input = yield* decodeReadInput(body).pipe(
    Effect.mapError((cause) =>
      badRequest("Name the conversation and whether it is read.", undefined, cause),
    ),
  );
  const runtime = yield* InboxRuntime;
  const key = { channelId: input.channelId, conversationId: input.conversationId };
  if (input.read) yield* runtime.store.markConversationRead(key, input.lastMessageAt);
  else yield* runtime.store.pinConversationUnread(key);
  yield* runtime.hub.publish({ type: "inbox", channelId: input.channelId });
  return { ok: true };
});

const SeenInput = Schema.Struct({
  channelId: Schema.String,
  delegationId: Schema.String,
  /** The run end the client showed. */
  runCompletedAt: Timestamp,
});
const decodeSeenInput = Schema.decodeUnknownEffect(SeenInput);

/** The user looked at the delegation's result. */
const markSeen = Effect.fn("ForkInbox.markSeen")(function* (body: unknown) {
  const input = yield* decodeSeenInput(body).pipe(
    Effect.mapError((cause) =>
      badRequest("Name the delegation and the run end it showed.", undefined, cause),
    ),
  );
  const runtime = yield* InboxRuntime;
  yield* runtime.store.markAgentSeen(input.delegationId, input.runCompletedAt);
  yield* runtime.hub.publish({ type: "inbox", channelId: input.channelId });
  return { ok: true };
});

const SettleInput = Schema.Struct({
  channelId: Schema.String,
  delegationId: Schema.String,
  settled: Schema.Boolean,
});
const decodeSettleInput = Schema.decodeUnknownEffect(SettleInput);

/**
 * Marks a delegation done, or open again. Settling also settles its thread, as finished work does
 * in the sidebar; reopening leaves the thread alone, since writing to it wakes it anyway.
 */
const settle = Effect.fn("ForkInbox.settle")(function* (body: unknown) {
  const input = yield* decodeSettleInput(body).pipe(
    Effect.mapError((cause) =>
      badRequest("Name the delegation and whether it is settled.", undefined, cause),
    ),
  );
  const runtime = yield* InboxRuntime;
  return yield* delegationLock(input.delegationId).withPermit(
    Effect.gen(function* () {
      const delegation = yield* runtime.store.getDelegation(input.delegationId);
      if (delegation === null || delegation.channelId !== input.channelId) {
        return yield* badRequest("There is no such delegation.");
      }
      yield* settleFromInbox(delegation, input.settled);
      return { ok: true };
    }),
  );
});

const publishSettlement = Effect.fn("ForkInbox.publishSettlement")(function* (
  delegation: Delegation,
  settledAt: string | null,
) {
  const { hub } = yield* InboxRuntime;
  yield* hub.publish({
    type: "inbox",
    channelId: delegation.channelId,
    conversationId: delegation.conversationId,
    ...(delegation.handler ? { settlement: { delegationId: delegation.id, settledAt } } : {}),
  });
});

const settleFromInbox = Effect.fn("ForkInbox.settleFromInbox")(function* (
  delegation: Delegation,
  settled: boolean,
  byOwnAgent = false,
) {
  const { store } = yield* InboxRuntime;
  const settledAt = settled ? DateTime.formatIso(yield* DateTime.now) : null;
  let settlement: "settled" | "after-turn" = "settled";
  if (settled && delegation.handler === null) {
    const active = activeLinkOf(yield* store.linksForDelegation(delegation.id));
    if (active !== undefined) {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const result = yield* threads
        .settleThread({
          threadId: ThreadId.make(active.threadId),
          commandId: CommandId.make(
            `fork-inbox:${byOwnAgent ? "agent-settle" : "settle"}:${NodeCrypto.randomUUID()}`,
          ),
          byOwnAgent,
        })
        .pipe(
          Effect.mapError(
            (cause) => new InboxOperationError({ stage: "settle-delegation", cause }),
          ),
        );
      if ("settlesWhenTurnEnds" in result) settlement = "after-turn";
    }
  }
  yield* store.setSettled(delegation.id, settledAt);
  yield* publishSettlement(delegation, settledAt);
  return settlement;
});

export const settleFromDelegate = Effect.fn("ForkInbox.settleFromDelegate")(function* (
  link: { readonly delegationId: string; readonly channelId: string },
  source:
    | { readonly threadId: string }
    | { readonly botId: string; readonly itemIsCurrent: Effect.Effect<boolean, BotStoreError> },
  settledAt: string,
) {
  const { store } = yield* InboxRuntime;
  yield* delegationLock(link.delegationId).withPermit(
    Effect.gen(function* () {
      const delegation = yield* store.getDelegation(link.delegationId);
      if (!delegation || delegation.settledAt !== null || delegation.channelId !== link.channelId)
        return;
      if ("botId" in source) {
        if (delegation.handler?.id !== source.botId || !(yield* source.itemIsCurrent)) return;
      } else {
        if (delegation.handler !== null) return;
        const active = activeLinkOf(yield* store.linksForDelegation(delegation.id));
        if (active?.threadId !== source.threadId) return;
      }
      yield* store.setSettled(delegation.id, settledAt);
      yield* publishSettlement(delegation, settledAt);
    }),
  );
});

/** The thread was opened again, so its delegation is open again too. */
export const reopenFromThread = Effect.fn("ForkInbox.reopenFromThread")(function* (
  link: { readonly delegationId: string; readonly channelId: string },
  threadId: string,
) {
  const { store } = yield* InboxRuntime;
  yield* delegationLock(link.delegationId).withPermit(
    Effect.gen(function* () {
      const delegation = yield* store.getDelegation(link.delegationId);
      if (
        !delegation ||
        delegation.settledAt === null ||
        delegation.handler !== null ||
        delegation.channelId !== link.channelId
      )
        return;
      const active = activeLinkOf(yield* store.linksForDelegation(delegation.id));
      if (active?.threadId !== threadId) return;
      yield* store.setSettled(delegation.id, null);
      yield* publishSettlement(delegation, null);
    }),
  );
});

const ReadAllInput = Schema.Struct({
  channelId: Schema.String,
  /** The newest message or run end the client showed, so nothing it did not show is cleared. */
  before: Timestamp,
});
const decodeReadAllInput = Schema.decodeUnknownEffect(ReadAllInput);

const markAllRead = Effect.fn("ForkInbox.markAllRead")(function* (body: unknown) {
  const input = yield* decodeReadAllInput(body).pipe(
    Effect.mapError((cause) => badRequest("Name the channel and a time.", undefined, cause)),
  );
  const runtime = yield* InboxRuntime;
  yield* runtime.store.markAllRead(input.channelId, input.before);
  yield* runtime.hub.publish({ type: "inbox", channelId: input.channelId });
  return { ok: true };
});

type Providers = Effect.Success<ProviderRegistry.ProviderRegistry["Service"]["getProviders"]>;

/** With no default set, a new thread takes the first ready provider's default model. */
export function firstProviderDefault(providers: Providers): ModelSelection | null {
  const provider = providers.find(
    (candidate) =>
      candidate.enabled &&
      candidate.installed &&
      isProviderAvailable(candidate) &&
      candidate.models.length > 0,
  );
  if (!provider) return null;
  const model =
    provider.models.find((candidate) => candidate.isDefault && !candidate.isCustom) ??
    provider.models.find((candidate) => !candidate.isCustom) ??
    provider.models[0]!;
  return { instanceId: provider.instanceId, model: model.slug };
}

const projectDefaults = Effect.fn("ForkInbox.projectDefaults")(function* (
  project: OrchestrationProjectShell,
) {
  const settings = yield* ServerSettings.ServerSettingsService.pipe(
    Effect.flatMap((service) => service.getSettings),
  );
  const providers = yield* ProviderRegistry.ProviderRegistry.pipe(
    Effect.flatMap((registry) => registry.getProviders),
  );
  const resolved = resolveProjectSettings(settings, project.id, project).settings;
  const selection =
    resolveNewThreadModelSelection({
      defaultSelection: resolved.defaultModelSelection,
      fallbackSelection: resolved.fallbackModelSelection,
      providers,
      settings: resolved,
      projectId: project.id,
      now: DateTime.toEpochMillis(yield* DateTime.now),
    }).selection ?? firstProviderDefault(providers);
  return { selection, runtimeMode: resolved.defaultRuntimeMode, providers };
});

const AnchorInput = Schema.Struct({
  channelId: Schema.String,
  conversationId: Schema.String,
  anchorMessageId: Schema.String,
});
const decodeAnchorInput = Schema.decodeUnknownEffect(AnchorInput);

const delegateOptions = Effect.fn("ForkInbox.delegateOptions")(function* (query: URLSearchParams) {
  const key = yield* decodeAnchorInput(Object.fromEntries(query)).pipe(
    Effect.mapError((cause) =>
      badRequest("Name the channel, conversation, and message.", undefined, cause),
    ),
  );
  const runtime = yield* InboxRuntime;
  const channel = yield* channelOrMissing(key.channelId);
  const delegationId = delegationIdFor(key);
  const projects = yield* activeProjects;
  const matches = matchProjectPaths(channel.config?.defaultProjectPaths ?? [], projects);
  const defaults = yield* Effect.forEach(projects, (project) =>
    projectDefaults(project).pipe(
      Effect.map((value) => [project.id, value.selection] as const),
      Effect.orElseSucceed(() => [project.id, null] as const),
    ),
  );
  const links = yield* runtime.store.linksForDelegation(delegationId);
  const lastProjectId = links[0]?.projectId ?? null;
  const active = activeLinkOf(links);
  const existing = active ? yield* inspectLink(active, { current: true }) : null;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const lastShell = links[0]
    ? yield* threads
        .getThreadShell(ThreadId.make(links[0].threadId))
        .pipe(Effect.orElseSucceed(() => null))
    : null;
  return {
    delegationId,
    scope: (yield* runtime.store.getDelegation(delegationId))?.scope ?? null,
    projects: projects.map((project) => ({
      id: project.id,
      title: project.title,
      workspaceRoot: project.workspaceRoot,
      defaultModel: defaults.find(([id]) => id === project.id)?.[1] ?? null,
    })),
    // Another thread for this delegation most likely belongs where the last one ran.
    defaultProjectId:
      projects.find((project) => project.id === lastProjectId)?.id ??
      matches.find((match) => match.projectId !== null)?.projectId ??
      null,
    // The last thread's checkout: a new worktree once made is the place to continue.
    defaultWorkspaceStrategy: (lastShell?.worktreePath && lastShell.deletedAt === null
      ? { type: "existing_worktree", worktreePath: lastShell.worktreePath }
      : { type: "root" }) satisfies WorkspaceStrategy,
    existing: isCurrent(existing) ? existing : null,
  };
});

export const FollowUpInput = Schema.Struct({
  channelId: Schema.String,
  conversationId: Schema.String,
  /** For a chain, the root of the reply thread; the client picks it from the message. */
  anchorMessageId: Schema.String,
  /** The message the user delegated from, inside a chain's thread. */
  pickedMessageId: Schema.optional(Schema.NullOr(Schema.String)),
  scope: Schema.Literals(["chain", "range"]),
  /** A range's last message; the newest one when left out. */
  untilMessageId: Schema.optional(Schema.NullOr(Schema.String)),
  note: Schema.optional(Schema.String),
});

const DelegateInput = Schema.Struct({
  ...FollowUpInput.fields,
  projectId: Schema.String,
  modelSelection: Schema.optional(Schema.NullOr(Schema.Unknown)),
  /** Where the thread works; the project checkout when left out. */
  workspaceStrategy: Schema.optional(Schema.NullOr(Schema.Unknown)),
  /** Start another thread in place of this linked one; ignored once another took its place. */
  replaceThreadId: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeDelegateInput = Schema.decodeUnknownEffect(DelegateInput);

const downloadImages = Effect.fn("ForkInbox.downloadImages")(function* (
  channelId: string,
  contextDir: string,
  messages: ReadonlyArray<MessageType>,
) {
  const { hub } = yield* InboxRuntime;
  const mediaDir = NodePath.join(contextDir, MEDIA_DIR);
  const wanted = messages.flatMap((message) =>
    message.attachments
      .filter((attachment) => attachment.kind === "image")
      .map((attachment) => ({ message, attachment })),
  );
  if (wanted.length > 0) {
    yield* Effect.tryPromise({
      try: () => NodeFSP.mkdir(mediaDir, { recursive: true }),
      catch: (cause) => new InboxContextError({ stage: "create-media-directory", cause }),
    });
  }
  return yield* Effect.forEach(
    wanted,
    ({ message, attachment }) =>
      Effect.gen(function* (): Effect.fn.Return<ContextImage, InboxOperationError> {
        const response = yield* hub
          .getMedia(channelId, `/media/${enc(message.id)}/${enc(attachment.key)}`)
          .pipe(
            Effect.mapError((cause) => new InboxOperationError({ stage: "read-media", cause })),
          );
        const filePath = NodePath.join(
          mediaDir,
          mediaFileName(message.id, attachment.key, response.contentType),
        );
        yield* Effect.tryPromise({
          try: () => NodeFSP.writeFile(filePath, response.body),
          catch: (cause) => new InboxOperationError({ stage: "save-image", cause }),
        });
        return { messageId: message.id, key: attachment.key, path: filePath };
      }).pipe(
        Effect.orElseSucceed((): ContextImage => ({
          messageId: message.id,
          key: attachment.key,
          path: null,
        })),
      ),
    { concurrency: 3 },
  );
});

interface DelegatedThread {
  readonly threadId: string;
  readonly projectId: string;
}

const delegateLocks = new Map<string, Semaphore.Semaphore>();

export function delegationLock(key: string) {
  let lock = delegateLocks.get(key);
  if (lock === undefined) {
    lock = Semaphore.makeUnsafe(1);
    delegateLocks.set(key, lock);
  }
  return lock;
}

/**
 * One launch per delegation at a time: the linked-thread check and the launch run under its
 * lock, so two clicks never start two paid threads that share a folder. A replacement goes
 * ahead only while `replaceThreadId` is still the linked thread.
 */
export function delegateExclusively<E1, R1, E2, R2>(input: {
  readonly key: string;
  readonly replaceThreadId: string | null;
  readonly current: Effect.Effect<DelegatedThread | null, E1, R1>;
  readonly start: (replacing: DelegatedThread | null) => Effect.Effect<DelegatedThread, E2, R2>;
}): Effect.Effect<DelegatedThread & { readonly existing: boolean }, E1 | E2, R1 | R2> {
  return delegationLock(input.key)
    .withPermit(
      Effect.gen(function* () {
        const current = yield* input.current;
        if (current !== null && current.threadId !== input.replaceThreadId) {
          return { ...current, existing: true };
        }
        const started = yield* input.start(current);
        return { ...started, existing: false };
      }),
    )
    .pipe(Effect.withSpan("ForkInbox.delegateExclusively"));
}

const clipPreview = (message: MessageType | undefined) =>
  Array.from(
    (message?.richSummary || message?.text.trim() || message?.attachments[0]?.name || "")
      .replace(/\s+/g, " ")
      .trim(),
  )
    .slice(0, PREVIEW_CHARS)
    .join("");

/** The messages a new delegation covers, read now, with the range's end fixed. */
const readNewScope = Effect.fn("ForkInbox.readNewScope")(function* (
  input: typeof FollowUpInput.Type,
) {
  if (input.scope === "chain") {
    const chain = yield* readChain(input.channelId, input.conversationId, input.anchorMessageId, {
      cacheMs: 0,
    });
    // A thread that sees only part of the thread would answer from half a conversation.
    if (!chain.complete) {
      return yield* new InboxRejection({
        code: "scope_too_long",
        message: `This reply thread is longer than the ${MESSAGE_PAGES} pages T3 Code reads, so it cannot be delegated.`,
      });
    }
    return { ...chain, untilAt: null };
  }
  const back = yield* readBackTo(input.channelId, input.conversationId, input.anchorMessageId, {
    cacheMs: 0,
  });
  if (!back.found) {
    return yield* new InboxRejection({
      code: "scope_too_long",
      message: `That message is older than the ${RANGE_PAGES} pages T3 Code reads back, so it cannot be delegated.`,
    });
  }
  const all = messagesInRange(back.messages, input.anchorMessageId, null);
  const until =
    input.untilMessageId === undefined || input.untilMessageId === null
      ? all.length - 1
      : all.findIndex((message) => message.id === input.untilMessageId);
  if (until === -1) {
    return yield* badRequest("The last message must come after the first.", "untilMessageId");
  }
  const messages = all.slice(0, until + 1);
  return {
    messages,
    complete: true,
    rootMissing: false,
    skipped: back.skipped,
    stale: back.stale,
    untilAt: messages.at(-1)?.createdAt ?? null,
  };
});

const openFollowUp = Effect.fn("ForkInbox.openFollowUp")(function* (
  input: typeof FollowUpInput.Type,
  handler: BotHandler,
) {
  const runtime = yield* InboxRuntime;
  const delegationId = delegationIdFor(input);
  const existing = yield* runtime.store.getDelegation(delegationId);
  if (existing?.handler && existing.handler.id !== handler.id) {
    return yield* badRequest(
      `This follow-up is already handled by ${existing.handler.name}.`,
      "botId",
    );
  }
  const links = yield* runtime.store.linksForDelegation(delegationId);
  if (existing?.handler && existing.settledAt === null) {
    return {
      delegationId,
      created: false,
      delegation: existing,
      links,
      untilMessageId: null,
      source: null,
    };
  }
  const scope = existing ? existing.scope : input.scope;
  const listing = yield* readChannel(input.channelId).pipe(
    Effect.catchIf(
      () => existing !== null,
      () => Effect.succeed(null),
    ),
  );
  const conversation = listing?.raw.find((entry) => entry.id === input.conversationId);
  let origin: MessageType | undefined;
  const sourceMessage = (messages: ReadonlyArray<MessageType>) =>
    messages.find((message) => message.id === input.pickedMessageId) ??
    messages.find((message) => message.id === input.anchorMessageId);
  let untilAt = existing?.untilAt ?? null;
  let untilMessageId = input.untilMessageId ?? null;
  let preview = existing?.preview ?? null;
  if (existing === null) {
    if (conversation === undefined) {
      return yield* missingDelegation();
    }
    const scoped = yield* readNewScope(input);
    if (scoped.messages.length === 0) {
      return yield* new InboxRejection({
        code: "empty_scope",
        message: "The channel has none of these messages any more.",
      });
    }
    untilAt = scoped.untilAt;
    untilMessageId = input.scope === "range" ? scoped.messages.at(-1)!.id : null;
    origin = sourceMessage(scoped.messages);
    preview = clipPreview(
      scoped.messages.find((message) => message.id === input.anchorMessageId) ?? scoped.messages[0],
    );
  } else if (conversation) {
    const scoped = yield* readScope(existing, conversation.kind, { cacheMs: 5_000 }).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (scoped !== null) origin = sourceMessage(scoped.messages);
  }
  yield* runtime.store.saveDelegation({
    id: delegationId,
    channelId: input.channelId,
    conversationId: input.conversationId,
    anchorMessageId: input.anchorMessageId,
    scope,
    untilAt,
    preview,
    createdAt: DateTime.formatIso(yield* DateTime.now),
    ...(conversation
      ? { conversationName: conversation.name, conversationKind: conversation.kind }
      : {}),
    handler,
  });
  const delegation = yield* runtime.store.getDelegation(delegationId);
  if (delegation === null) return yield* missingDelegation();
  return {
    delegationId,
    created: existing === null,
    delegation,
    links,
    untilMessageId,
    source: {
      name: conversation?.name,
      openUrl: origin?.openUrl,
      messageId: origin?.id ?? delegation.anchorMessageId,
      preview: origin === undefined ? delegation.preview : clipPreview(origin),
    },
  };
});

interface HandlerDraft {
  readonly text: string;
  readonly replyToId: string;
  readonly version: string;
  readonly createdAt?: string | undefined;
}

const DraftHeader = Schema.Struct({
  replyToId: Schema.String,
  version: Schema.String,
  createdAt: Schema.optional(Timestamp),
});
const decodeDraftHeader = Schema.decodeUnknownOption(Schema.fromJsonString(DraftHeader));
const handlerDraftPath = (itemsDir: string, id: string) =>
  NodePath.join(itemsDir, id, "handler", "draft.md");

const draftIO = <A>(tryIO: () => Promise<A>) =>
  Effect.tryPromise({
    try: tryIO,
    catch: (cause) => new InboxContextError({ stage: "handler-draft", cause }),
  });

async function writeInboxToolFiles(dir: string, stateDir: string, delegationId: string) {
  for (const file of inboxCliFiles(dir, stateDir, delegationId)) {
    const target = NodePath.join(dir, file.name);
    const temporary = `${target}.${NodeCrypto.randomUUID()}.tmp`;
    try {
      await NodeFSP.writeFile(temporary, file.content, { mode: file.mode });
      await NodeFSP.rename(temporary, target);
    } finally {
      await NodeFSP.rm(temporary, { force: true });
    }
  }
}

export const refreshThreadTools = Effect.fn("ForkInbox.refreshThreadTools")(function* () {
  const { store, itemsDir, channelsDir } = yield* InboxRuntime;
  const artifacts = yield* Artifacts.Artifacts;
  const links = yield* store.listOpenAgentLinks();
  yield* Effect.forEach(
    links,
    (link) =>
      draftIO(async () => {
        const dir = artifacts.threadContextDir(itemsDir, link.delegationId, link.threadId);
        try {
          await NodeFSP.access(NodePath.join(dir, INBOX_TOKEN_FILE));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
          throw error;
        }
        await writeInboxToolFiles(dir, NodePath.dirname(channelsDir), link.delegationId);
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not refresh the Inbox thread tool.", {
            delegationId: link.delegationId,
            cause,
          }),
        ),
      ),
    { concurrency: 4, discard: true },
  );
});

const readDraftFile = Effect.fn("ForkInbox.readDraftFile")(function* (id: string) {
  const { itemsDir } = yield* InboxRuntime;
  const raw = yield* draftIO(() => NodeFSP.readFile(handlerDraftPath(itemsDir, id), "utf8")).pipe(
    Effect.orElseSucceed(() => ""),
  );
  const match = /^---\n([^\n]+)\n---\n([\s\S]+)$/.exec(raw);
  if (!match) return null;
  const header = Option.getOrNull(decodeDraftHeader(match[1]));
  return header === null ? null : ({ ...header, text: match[2]! } satisfies HandlerDraft);
});

interface HandlerRef {
  readonly channelId: string;
  readonly delegationId: string;
  readonly botId: string;
}

const readHandlerDraft = Effect.fn("ForkInbox.readHandlerDraft")(function* (ref: HandlerRef) {
  const { store } = yield* InboxRuntime;
  const delegation = yield* store.getDelegation(ref.delegationId);
  return delegation?.channelId === ref.channelId &&
    delegation.handler?.id === ref.botId &&
    delegation.settledAt === null
    ? yield* readDraftFile(delegation.id)
    : null;
});

const writeHandlerDraft = Effect.fn("ForkInbox.writeHandlerDraft")(function* (
  ref: HandlerRef & { readonly text: string; readonly replyToId: string },
) {
  const runtime = yield* InboxRuntime;
  return yield* delegationLock(ref.delegationId).withPermit(
    Effect.gen(function* () {
      const delegation = yield* runtime.store.getDelegation(ref.delegationId);
      if (
        delegation?.channelId !== ref.channelId ||
        delegation.handler?.id !== ref.botId ||
        delegation.settledAt !== null
      ) {
        return yield* badRequest("This bot does not handle an open follow-up here.");
      }
      const header = {
        replyToId: ref.replyToId,
        version: NodeCrypto.randomUUID(),
        createdAt: DateTime.formatIso(yield* DateTime.now),
      };
      const path = handlerDraftPath(runtime.itemsDir, delegation.id);
      const temporary = `${path}.${header.version}.tmp`;
      yield* draftIO(async () => {
        await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
        await NodeFSP.writeFile(temporary, `---\n${JSON.stringify(header)}\n---\n${ref.text}`);
        await NodeFSP.rename(temporary, path);
      });
      yield* runtime.hub.publish({
        type: "inbox",
        channelId: ref.channelId,
        conversationId: delegation.conversationId,
      });
      return { ...header, text: ref.text };
    }),
  );
});

const removeHandlerDraft = Effect.fn("ForkInbox.removeHandlerDraft")(function* (
  ref: HandlerRef & { readonly version: string },
) {
  const runtime = yield* InboxRuntime;
  const delegation = yield* runtime.store.getDelegation(ref.delegationId);
  if (delegation?.channelId !== ref.channelId || delegation.handler?.id !== ref.botId) return false;
  const draft = yield* readDraftFile(delegation.id);
  if (draft?.version !== ref.version) return false;
  yield* draftIO(() =>
    NodeFSP.rm(handlerDraftPath(runtime.itemsDir, ref.delegationId), { force: true }),
  );
  yield* runtime.hub.publish({ type: "inbox", channelId: ref.channelId });
  return true;
});

const clearHandlerDraft = (ref: Parameters<typeof removeHandlerDraft>[0]) =>
  delegationLock(ref.delegationId).withPermit(removeHandlerDraft(ref));

const delegate = Effect.fn("ForkInbox.delegate")(function* (body: unknown) {
  const input = yield* decodeDelegateInput(body).pipe(
    Effect.mapError((cause) => badRequest("The delegation is missing fields.", undefined, cause)),
  );
  const runtime = yield* InboxRuntime;
  const contextFiles = yield* Artifacts.Artifacts;
  const channel = yield* channelOrMissing(input.channelId);
  const listing = yield* readChannel(input.channelId);
  const conversation = listing.raw.find((candidate) => candidate.id === input.conversationId);
  if (conversation === undefined) {
    return yield* new InboxRejection({
      code: "missing",
      message:
        listing.truncatedAtPages === null
          ? "This conversation is no longer listed by the channel."
          : `This conversation is not in the first ${listing.truncatedAtPages} pages the channel lists.`,
    });
  }
  const delegationId = delegationIdFor(input);

  const current = Effect.gen(function* () {
    const existing = yield* runtime.store.getDelegation(delegationId);
    if (existing?.handler) {
      return yield* badRequest(`This follow-up is already handled by ${existing.handler.name}.`);
    }
    const active = activeLinkOf(yield* runtime.store.linksForDelegation(delegationId));
    if (!active) return null;
    const view = yield* inspectLink(active, { current: true });
    return isCurrent(view) ? { threadId: view.threadId, projectId: view.projectId } : null;
  });

  const start = Effect.fn("ForkInbox.startDelegation")(function* (
    replacing: DelegatedThread | null,
  ) {
    const scoped = yield* readNewScope(input);
    if (scoped.messages.length === 0) {
      return yield* new InboxRejection({
        code: "empty_scope",
        message: "The channel has none of these messages any more.",
      });
    }
    const projects = yield* activeProjects;
    const project = projects.find((candidate) => candidate.id === input.projectId);
    if (!project) return yield* badRequest("Choose a project in this environment.", "projectId");
    const defaults = yield* projectDefaults(project).pipe(
      Effect.mapError(
        (cause) => new InboxOperationError({ stage: "resolve-project-defaults", cause }),
      ),
    );
    const modelSelection =
      input.modelSelection === undefined || input.modelSelection === null
        ? defaults.selection
        : yield* decodeModelSelection(input.modelSelection).pipe(
            Effect.mapError((cause) =>
              badRequest("The model is not valid.", "modelSelection", cause),
            ),
          );
    if (modelSelection === null) {
      return yield* badRequest("This project has no default model; choose one.", "modelSelection");
    }
    const workspaceStrategy: WorkspaceStrategy =
      input.workspaceStrategy === undefined || input.workspaceStrategy === null
        ? { type: "root" }
        : yield* decodeWorkspaceStrategy(input.workspaceStrategy).pipe(
            Effect.mapError((cause) =>
              badRequest("The workspace is not valid.", "workspaceStrategy", cause),
            ),
          );
    if (workspaceStrategy.type === "existing_worktree") {
      const stat = yield* Effect.tryPromise({
        try: () => NodeFSP.stat(workspaceStrategy.worktreePath),
        catch: (cause) => badRequest("That checkout does not exist.", "workspaceStrategy", cause),
      });
      if (!stat.isDirectory()) {
        return yield* badRequest("That checkout does not exist.", "workspaceStrategy");
      }
    }
    const runtimeMode = yield* resolveRuntimeMode(defaults.runtimeMode, undefined, {
      modelSelection,
      supportedRuntimeModes: defaults.providers.find(
        (provider) => provider.instanceId === modelSelection.instanceId,
      )?.supportedRuntimeModes,
    }).pipe(Effect.orElseSucceed(() => defaults.runtimeMode));

    const commandId = CommandId.make(`fork-inbox:${NodeCrypto.randomUUID()}`);
    const threadId = ThreadId.make(commandId);
    const contextDir = contextFiles.threadContextDir(runtime.itemsDir, delegationId, threadId);
    yield* Effect.tryPromise({
      try: () => NodeFSP.mkdir(contextDir, { recursive: true }),
      catch: (cause) => new InboxContextError({ stage: "create-context-directory", cause }),
    });
    const images = yield* downloadImages(input.channelId, contextDir, scoped.messages);
    const anchor = scoped.messages.find((message) => message.id === input.anchorMessageId);
    const preview = clipPreview(anchor ?? scoped.messages[0]);
    const picked = scoped.messages.find(
      (message) => message.id === (input.pickedMessageId ?? input.anchorMessageId),
    );
    const request =
      picked !== undefined && !picked.author.isSelf
        ? picked
        : scoped.messages.find((message) => !message.author.isSelf);
    const sender = request?.author ?? scoped.messages[0]!.author;
    const since = (yield* Clock.currentTimeMillis) - SENDER_HISTORY_MS;
    const senderHistory = listing.conversations
      .filter(
        (candidate) =>
          candidate.id !== conversation.id &&
          candidate.lastMessage !== null &&
          candidate.lastMessage.author.id === sender.id &&
          Date.parse(candidate.lastMessage.createdAt) >= since,
      )
      .slice(0, 20)
      .map((candidate) => ({
        at: candidate.lastMessage!.createdAt,
        conversationName: candidate.name,
        preview: candidate.lastMessage!.preview.slice(0, 160),
        state: candidate.unread ? "unread" : "read",
      }));
    const openUrl =
      anchor?.openUrl ?? scoped.messages.find((message) => message.openUrl)?.openUrl ?? null;
    const channelName = channel.config?.displayName ?? channel.name;
    const context = buildContextMarkdown({
      channelName,
      conversation,
      messages: scoped.messages,
      images,
      senderName: sender.name,
      senderHistory,
      openUrl,
      skippedMessages: scoped.skipped,
      rootMissing: scoped.rootMissing,
    });
    const text = firstMessage({
      contextDir,
      request: input.note ?? "",
      openUrl,
      skippedMessages: scoped.skipped,
      markdown: supports(channel, "markdown"),
      tool: quoteInboxPath(NodePath.join(contextDir, INBOX_TOOL)),
    });
    const requestedAt = DateTime.formatIso(yield* DateTime.now);
    const givenThrough = scoped.messages.at(-1)!.createdAt;
    yield* Effect.tryPromise({
      try: () =>
        Promise.all([
          NodeFSP.writeFile(NodePath.join(contextDir, CONTEXT_FILE), context),
          NodeFSP.writeFile(
            NodePath.join(contextDir, INBOX_TOKEN_FILE),
            NodeCrypto.randomBytes(32).toString("hex"),
            { mode: 0o600 },
          ),
          writeInboxToolFiles(contextDir, NodePath.dirname(runtime.channelsDir), delegationId),
          NodeFSP.writeFile(
            NodePath.join(contextDir, REQUEST_FILE),
            prettyJson({
              requestedAt,
              channelId: input.channelId,
              conversationId: input.conversationId,
              anchorMessageId: input.anchorMessageId,
              scope: input.scope,
              untilAt: scoped.untilAt,
              givenThrough,
              givenThroughMessageIds: scoped.messages
                .filter((message) => Date.parse(message.createdAt) === Date.parse(givenThrough))
                .map(({ id }) => id),
              projectId: project.id,
              note: input.note ?? "",
              modelSelection,
              runtimeMode,
              workspaceStrategy,
              threadId,
              replacesThreadId: replacing?.threadId ?? null,
            }),
          ),
        ]),
      catch: (cause) => new InboxContextError({ stage: "write-context", cause }),
    });
    const result = yield* ThreadMessageIntake.launchThread({
      commandId,
      threadId,
      projectId: ProjectId.make(project.id),
      // Adapters may not know the sender's name; the conversation's is the next best label.
      title: threadTitle(sender.name.trim() || nameOrUnknown(conversation.name), preview),
      modelSelection,
      runtimeMode,
      interactionMode: "default",
      workspaceStrategy,
      initialMessage: { messageId: MessageId.make(commandId), text, attachments: [] },
      createdBy: "user",
      creationSource: "server",
    }).pipe(
      Effect.mapError((cause) => new InboxOperationError({ stage: "launch-delegation", cause })),
      Effect.tapError(() =>
        Effect.tryPromise({
          try: () => NodeFSP.rm(contextDir, { recursive: true, force: true }),
          catch: (cause) => new InboxContextError({ stage: "remove-context-directory", cause }),
        }),
      ),
    );
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* runtime.store.saveDelegation({
      id: delegationId,
      channelId: input.channelId,
      conversationId: input.conversationId,
      conversationName: conversation.name,
      conversationKind: conversation.kind,
      anchorMessageId: input.anchorMessageId,
      scope: input.scope,
      untilAt: scoped.untilAt,
      preview,
      createdAt: at,
    });
    yield* runtime.store.addLink({
      delegationId,
      channelId: input.channelId,
      conversationId: input.conversationId,
      threadId: result.threadId,
      projectId: project.id,
      createdAt: at,
    });
    if (replacing !== null) {
      yield* runtime.store.detachLink(delegationId, replacing.threadId, "replaced", at);
    }
    return { threadId: result.threadId, projectId: project.id };
  });

  const result = yield* delegateExclusively({
    key: delegationId,
    replaceThreadId: input.replaceThreadId ?? null,
    current,
    start,
  });
  if (!result.existing) yield* runtime.hub.publish({ type: "inbox", channelId: input.channelId });
  return { ...result, delegationId };
});

const SendInput = Schema.Struct({
  channelId: Schema.String,
  conversationId: Schema.String,
  /** The adapter sends it into this message's reply thread. */
  replyToId: Schema.optional(Schema.String),
  /** With `replyToId`: false quotes it on the timeline instead, for an adapter that takes quotes. */
  inThread: Schema.optional(Schema.Boolean),
  /** The delegation whose draft this is; a copy of what was sent goes into its folder. */
  delegationId: Schema.optional(Schema.String),
  draftVersion: Schema.optional(Schema.String),
  settle: Schema.optional(Schema.Boolean),
  text: Schema.String,
  mentions: Schema.optional(Schema.Array(Mention)),
  format: Schema.optional(Schema.Literals(["text", "markdown"])),
  /** Files uploaded before; `name` is only for telling the user which one failed. */
  attachments: Schema.optional(
    Schema.Array(Schema.Struct({ uploadId: Schema.String, name: Schema.String })),
  ),
});
const decodeSendInput = Schema.decodeUnknownEffect(SendInput);

const SEND_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  not_logged_in: "The adapter is not signed in.",
  rate_limited: "The chat app is limiting sends; try again shortly.",
  rejected: "The chat app refused the message.",
};

const MAX_MENTIONS = 20;
const MAX_ATTACHMENTS = 9;
/** The adapter's own limit; a larger file is refused before it is read. */
export const UPLOAD_MAX_BYTES = 100 * 1024 * 1024;

type Capability = "mentions" | "markdown" | "attachments" | "quotes";
const supports = (channel: ChannelView, capability: Capability) =>
  channel.config?.capabilities?.includes(capability) ?? false;

/** The adapter replaces each `@name` literally, so a name stands for one person and is in the text. */
function mentionsToSend(text: string, mentions: ReadonlyArray<Mention>): ReadonlyArray<Mention> {
  const ids = new Set<string>();
  const names = new Set<string>();
  return mentions
    .filter(({ userId, name }) => {
      if (userId.length === 0 || name.length === 0 || !text.includes(`@${name}`)) return false;
      if (ids.has(userId) || names.has(name)) return false;
      ids.add(userId);
      names.add(name);
      return true;
    })
    .slice(0, MAX_MENTIONS);
}

interface ApprovedBotSend {
  readonly botId: string;
  readonly onReceipt?: () => void;
}

const sentBotChatMessageId = (channelId: string, messageId: string) =>
  `msg_sent_${JSON.stringify([channelId, messageId])}`;

const send = Effect.fn("ForkInbox.send")(function* (body: unknown, approval?: ApprovedBotSend) {
  const input = yield* decodeSendInput(body).pipe(
    Effect.mapError((cause) => badRequest("The message is missing fields.", undefined, cause)),
    Effect.map((input) => ({ ...input, text: input.text.trim() })),
  );
  if (input.delegationId === undefined) {
    if (input.settle || input.draftVersion !== undefined)
      return yield* badRequest("Name the delegation.");
    return yield* deliver(input, null, approval);
  }
  const { store } = yield* InboxRuntime;
  const artifacts = yield* Artifacts.Artifacts;
  return yield* delegationLock(input.delegationId).withPermit(
    Effect.gen(function* () {
      const delegation = yield* store.getDelegation(input.delegationId!);
      if (
        delegation?.channelId !== input.channelId ||
        delegation.conversationId !== input.conversationId
      ) {
        return yield* badRequest("There is no such delegation in this conversation.");
      }
      const handlerDraft = delegation.handler ? yield* readDraftFile(delegation.id) : null;
      const link = delegation.handler
        ? undefined
        : activeLinkOf(yield* store.linksForDelegation(delegation.id));
      const threadDraft =
        link === undefined
          ? null
          : yield* readThreadDraft(
              artifacts.threadContextDir(
                (yield* InboxRuntime).itemsDir,
                delegation.id,
                link.threadId,
              ),
              link.threadId,
            );
      const current = handlerDraft?.version ?? threadDraft?.version;
      if (current !== input.draftVersion) {
        return yield* badRequest(
          "This draft was replaced or sent. Refresh to see the current draft.",
        );
      }
      return yield* deliver(input, delegation, approval, handlerDraft, threadDraft ?? undefined);
    }),
  );
});

const changedDraft = () =>
  badRequest("Not sent: the Inbox draft was replaced or cleared. Preview the current draft again.");

const userWroteSince = Effect.fn("ForkInbox.userWroteSince")(function* (
  channelId: string,
  conversationId: string,
  lastSelfMessageAt: string | null | undefined,
  at: string,
) {
  if (lastSelfMessageAt == null || Date.parse(lastSelfMessageAt) <= Date.parse(at)) return false;
  const { messages } = yield* readConversation(new URLSearchParams({ channelId, conversationId }));
  const bots = (yield* BotRuntime).existingStore();
  const sent =
    bots === null
      ? new Set<string>()
      : yield* bots.sentByBots(
          channelId,
          messages.map((message) => message.id),
        );
  return userWroteAfter(messages, at, sent);
});

const refuseStaleDraft = Effect.fn("ForkInbox.refuseStaleDraft")(function* (
  delegation: Delegation,
  conversation: Pick<ConversationType, "name" | "lastSelfMessageAt"> | undefined,
  at: string,
  text: string,
) {
  if (
    yield* userWroteSince(
      delegation.channelId,
      delegation.conversationId,
      conversation?.lastSelfMessageAt,
      at,
    )
  ) {
    return yield* badRequest(
      `Not sent: the user wrote in "${conversation?.name ?? delegation.conversationId}" after you drafted this. Read it again and draft anew if it still needs saying. Your draft: ${text}`,
    );
  }
});

/** One message: by a thread read rooted at it, else paging back as far as mentions look. */
const findReplyMessage = Effect.fn("ForkInbox.findReplyMessage")(function* (
  channelId: string,
  conversationId: string,
  messageId: string,
) {
  const thread = yield* readChain(channelId, conversationId, messageId, {
    cacheMs: 5_000,
  }).pipe(Effect.orElseSucceed(() => null));
  const inThread = thread?.messages.find((message) => message.id === messageId);
  if (inThread !== undefined) return inThread;
  let cursor: string | null = null;
  for (let pages = 0; pages < 5; pages++) {
    const page: { readonly messages: ReadonlyArray<Message>; readonly nextCursor: string | null } =
      yield* readConversation(
        new URLSearchParams({
          channelId: channelId,
          conversationId: conversationId,
          ...(cursor === null ? {} : { cursor }),
        }),
      );
    const found = page.messages.find((message) => message.id === messageId);
    if (found !== undefined) return found;
    cursor = page.nextCursor;
    if (cursor === null) break;
  }
  return undefined;
});

const draftMentions = Effect.fn("ForkInbox.draftMentions")(function* (
  delegation: Delegation,
  text: string,
  reply: MessageType | undefined,
) {
  if (!text.includes("@")) return [];
  const { channelId, conversationId } = delegation;
  const page = yield* readConversation(new URLSearchParams({ channelId, conversationId })).pipe(
    Effect.orElseSucceed(() => null),
  );
  const messages = page?.messages ?? [];
  if (delegation.handler !== null) {
    return mentionsIn(text, reply === undefined ? messages : [...messages, reply]);
  }
  const people = mentionablePeople(messages);
  return replyMentions(
    text,
    reply === undefined || reply.author.isSelf
      ? people
      : [...people, { userId: reply.author.id, name: reply.author.name }],
  );
});

const sendBotDraft = Effect.fn("ForkInbox.sendBotDraft")(function* (
  ref: HandlerRef & {
    readonly version: string;
    readonly askedAt?: string;
    readonly settle?: boolean;
    readonly onReceipt?: () => void;
  },
) {
  const { store } = yield* InboxRuntime;
  return yield* delegationLock(ref.delegationId).withPermit(
    Effect.gen(function* () {
      const delegation = yield* store.getDelegation(ref.delegationId);
      const draft = yield* readHandlerDraft(ref);
      if (delegation === null || draft?.version !== ref.version) return yield* changedDraft();
      const listing = yield* readChannel(delegation.channelId).pipe(
        Effect.orElseSucceed(() => null),
      );
      const conversation = listing?.raw.find(({ id }) => id === delegation.conversationId);
      const at = draft.createdAt ?? ref.askedAt;
      if (at !== undefined) yield* refuseStaleDraft(delegation, conversation, at, draft.text);
      const reply = draft.text.includes("@")
        ? yield* findReplyMessage(
            delegation.channelId,
            delegation.conversationId,
            draft.replyToId,
          ).pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
      const mentions = yield* draftMentions(delegation, draft.text, reply);
      const sent = yield* deliver(
        {
          channelId: delegation.channelId,
          conversationId: delegation.conversationId,
          replyToId: draft.replyToId,
          text: draft.text,
          format: "markdown",
          mentions,
          ...(ref.settle ? { settle: true } : {}),
        },
        delegation,
        { botId: ref.botId, ...(ref.onReceipt === undefined ? {} : { onReceipt: ref.onReceipt }) },
        draft,
      );
      const bots = yield* (yield* BotRuntime).store;
      yield* bots.recordSent(
        ref.botId,
        ref.channelId,
        sent.messageId,
        DateTime.formatIso(yield* DateTime.now),
      );
      return sent;
    }),
  );
});

const ThreadToolInput = Schema.Struct({
  delegationId: Schema.String,
  argv: Schema.Array(Schema.String),
});
const decodeThreadToolInput = Schema.decodeUnknownEffect(ThreadToolInput);
const decodeContextRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      givenThrough: Timestamp,
      givenThroughMessageIds: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
);

const readThreadDraft = Effect.fn("ForkInbox.readThreadDraft")(function* (
  dir: string,
  threadId: string,
) {
  const snapshot = yield* draftIO(async () => {
    const file = await NodeFSP.open(NodePath.join(dir, DRAFT_FILE), "r");
    try {
      const { mtime } = await file.stat();
      return { raw: await file.readFile("utf8"), createdAt: mtime.toISOString() };
    } finally {
      await file.close();
    }
  }).pipe(Effect.orElseSucceed(() => null));
  const text = snapshot?.raw.trim() ?? "";
  if (snapshot === null || text === "") return null;
  const version = NodeCrypto.createHash("sha256")
    .update(prettyJson([threadId, snapshot.raw, snapshot.createdAt]))
    .digest("hex");
  return { dir, text, version, createdAt: snapshot.createdAt };
});

const latestThreadMessages = Effect.fn("ForkInbox.latestThreadMessages")(function* (
  delegation: Delegation,
  dir: string,
) {
  const request = yield* draftIO(() => NodeFSP.readFile(NodePath.join(dir, REQUEST_FILE), "utf8"));
  const snapshot = decodeContextRequest(request);
  if (Option.isNone(snapshot))
    return yield* badRequest("The messages given to this thread could not be identified.");
  const cutoff = Date.parse(snapshot.value.givenThrough);
  const given =
    snapshot.value.givenThroughMessageIds === undefined
      ? null
      : new Set(snapshot.value.givenThroughMessageIds);
  const { channelId, conversationId } = delegation;
  const messages = new Map<string, MessageType>();
  const visited = new Set<string>();
  let cursor: string | null = null;
  let incomplete = false;
  do {
    const query = new URLSearchParams({ channelId, conversationId });
    if (cursor !== null) query.set("cursor", cursor);
    const page = yield* readConversation(query, 0);
    incomplete ||= page.stale || page.skipped > 0;
    for (const message of page.messages) {
      const time = Date.parse(message.createdAt);
      if (time > cutoff || (time === cutoff && given !== null && !given.has(message.id))) {
        messages.set(message.id, message);
      }
    }
    if (page.messages.some((message) => Date.parse(message.createdAt) < cutoff)) break;
    cursor = page.nextCursor;
    if (cursor === null) break;
    if (visited.has(cursor)) {
      incomplete = true;
      break;
    }
    visited.add(cursor);
  } while (cursor !== null);
  const formatted = sortMessages([...messages.values()]).map(
    (message) =>
      `${nameOrUnknown(message.author.name)} · ${message.createdAt}\n${message.text || message.richSummary || "(No text.)"}`,
  );
  if (incomplete)
    formatted.push("The channel returned incomplete history. Other new messages may exist.");
  return formatted.length > 0 ? formatted.join("\n\n") : "No new messages.";
});

const runThreadTool = Effect.fn("ForkInbox.runThreadTool")(function* (
  authorization: string | undefined,
  body: unknown,
) {
  const input = yield* decodeThreadToolInput(body).pipe(
    Effect.mapError((cause) => badRequest("Name the delegation and command.", undefined, cause)),
  );
  const { store, itemsDir } = yield* InboxRuntime;
  const artifacts = yield* Artifacts.Artifacts;
  const denied = new InboxRejection({
    code: "unauthorized",
    message: "This Inbox delegation token was not accepted.",
  });
  const given = authorization?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1];
  if (given === undefined || (yield* store.getDelegation(input.delegationId)) === null)
    return yield* denied;
  return yield* delegationLock(input.delegationId).withPermit(
    Effect.gen(function* () {
      const delegation = yield* store.getDelegation(input.delegationId);
      if (!delegation || delegation.handler !== null) return yield* denied;
      const link = activeLinkOf(yield* store.linksForDelegation(delegation.id));
      if (link === undefined) return yield* denied;
      const dir = artifacts.threadContextDir(itemsDir, delegation.id, link.threadId);
      const expected = yield* draftIO(() =>
        NodeFSP.readFile(NodePath.join(dir, INBOX_TOKEN_FILE), "utf8"),
      ).pipe(Effect.orElseSucceed(() => ""));
      if (
        !/^[a-f0-9]{64}$/.test(expected) ||
        !NodeCrypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given))
      ) {
        return yield* denied;
      }
      const [command, flag, version, settle, ...extra] = input.argv;
      const tool = quoteInboxPath(NodePath.join(dir, INBOX_TOOL));
      if (command === "help" && input.argv.length === 1) return inboxToolHelp(tool);
      if (command === "new" && input.argv.length === 1)
        return yield* latestThreadMessages(delegation, dir);
      const preview = flag === "--preview" && input.argv.length === 2;
      if (
        command !== "send" ||
        (!preview &&
          (flag !== "--draft" ||
            !version ||
            (settle !== undefined && settle !== "--settle") ||
            extra.length > 0))
      ) {
        return yield* badRequest(
          "Use help, new, send --preview, or send --draft <version> [--settle].",
        );
      }
      const draft = yield* readThreadDraft(dir, link.threadId);
      if (!draft) return yield* changedDraft();
      const { channelId, conversationId } = delegation;
      const channel = yield* channelOrMissing(channelId);
      const listing = yield* readChannel(channelId).pipe(Effect.orElseSucceed(() => null));
      const conversation = listing?.raw.find(({ id }) => id === conversationId) ?? {
        name: delegation.conversationName ?? conversationId,
        kind: delegation.conversationKind ?? ("group" as const),
        lastSelfMessageAt: null,
      };
      const scoped =
        delegation.scope === "range" || conversation.kind === "dm"
          ? []
          : (yield* readScope(delegation, conversation.kind, { cacheMs: 5_000 })).messages;
      const reply = agentDraftReply(
        draft.text,
        conversation.kind,
        scoped.find(({ id }) => id === delegation.anchorMessageId),
        scoped,
        channel.config?.capabilities ?? [],
      );
      if (reply.text.length > 20_000)
        return yield* badRequest("Write a message of up to 20,000 characters.", "text");
      const target = reply.target;
      const current = NodeCrypto.createHash("sha256")
        .update(prettyJson([draft.version, target?.anchor.id, target?.inThread, reply.text]))
        .digest("hex");
      if (preview) {
        return inboxDraftPreview({
          conversation: `${conversation.name} (${conversationId})`,
          replyTo:
            target === null
              ? null
              : `${target.inThread ? "In thread to " : ""}${nameOrUnknown(target.anchor.author.name)}: ${clipPreview(target.anchor)} (${target.anchor.id})`,
          text: reply.text,
          version: current,
        });
      }
      if (version !== current) return yield* changedDraft();
      yield* refuseStaleDraft(delegation, conversation, draft.createdAt, reply.text);
      const mentions = yield* draftMentions(delegation, reply.text, target?.anchor);
      const latest = yield* readThreadDraft(dir, link.threadId);
      if (latest?.version !== draft.version) return yield* changedDraft();
      const sent = yield* deliver(
        {
          channelId,
          conversationId,
          text: reply.text,
          format: "markdown",
          ...(target !== null ? { replyToId: target.anchor.id } : {}),
          ...(target?.inThread != null ? { inThread: target.inThread } : {}),
          mentions,
          ...(settle === "--settle" ? { settle: true } : {}),
        },
        delegation,
        undefined,
        null,
        draft,
        true,
      );
      return [
        `Sent to "${conversation.name}" (message ${sent.messageId}).`,
        ...(sent.settlement === "settled" ? ["The follow-up and its thread were settled."] : []),
        ...(sent.settlement === "after-turn"
          ? ["The follow-up was settled. Its thread will settle after this turn ends."]
          : []),
        ...(sent.settlement === "failed"
          ? [
              "The message was sent, but settlement failed. Use Settle in Inbox to retry settlement.",
            ]
          : []),
        ...(sent.unresolvedMentions.length > 0
          ? [`Sent as plain text: ${sent.unresolvedMentions.join(", ")}.`]
          : []),
        ...(sent.archived === false
          ? ["The sent message could not be archived or the draft could not be cleared."]
          : []),
      ].join("\n");
    }),
  );
});

const deliver = Effect.fn("ForkInbox.deliver")(function* (
  input: typeof SendInput.Type,
  delegation: Delegation | null,
  approval?: ApprovedBotSend,
  handlerDraft: HandlerDraft | null = null,
  threadDraft?: { readonly dir: string; readonly text: string },
  byOwnAgent = false,
) {
  const text = input.text;
  const runtime = yield* InboxRuntime;
  const contextFiles = yield* Artifacts.Artifacts;
  const channel = yield* channelOrMissing(input.channelId);
  const attachments = input.attachments ?? [];
  if (attachments.length > 0 && !supports(channel, "attachments")) {
    return yield* badRequest("This channel cannot send files.", "attachments");
  }
  if (
    attachments.length > MAX_ATTACHMENTS ||
    new Set(attachments.map((attachment) => attachment.uploadId)).size !== attachments.length
  ) {
    return yield* badRequest(`Attach up to ${MAX_ATTACHMENTS} different files.`, "attachments");
  }
  if ((text.trim().length === 0 && attachments.length === 0) || text.length > 20_000) {
    return yield* badRequest("Write a message of up to 20,000 characters.", "text");
  }
  const mentions = supports(channel, "mentions") ? mentionsToSend(text, input.mentions ?? []) : [];
  const markdown = input.format === "markdown" && supports(channel, "markdown");
  const delegationId = delegation?.id ?? null;
  const handler = delegation?.handler ?? null;
  const active =
    delegationId === null || handler !== null
      ? undefined
      : activeLinkOf(yield* runtime.store.linksForDelegation(delegationId));
  const draftDir =
    threadDraft?.dir ??
    (delegationId !== null && active
      ? contextFiles.threadContextDir(runtime.itemsDir, delegationId, active.threadId)
      : null);
  const draftAtSend =
    handlerDraft?.text ??
    threadDraft?.text ??
    (draftDir === null ? null : (yield* contextFiles.readArtifacts(draftDir)).draft);
  const answer = yield* runtime.hub
    .postJson(input.channelId, "/messages", {
      conversationId: input.conversationId,
      ...(input.replyToId === undefined ? {} : { replyToId: input.replyToId }),
      ...(input.replyToId !== undefined &&
      input.inThread !== undefined &&
      supports(channel, "quotes")
        ? { inThread: input.inThread }
        : {}),
      text,
      ...(mentions.length === 0 ? {} : { mentions }),
      ...(markdown ? { format: "markdown" } : {}),
      ...(attachments.length === 0
        ? {}
        : { attachments: attachments.map(({ uploadId }) => ({ uploadId })) }),
    })
    .pipe(Effect.mapError((cause) => new InboxOperationError({ stage: "send-message", cause })));
  yield* runtime.hub.invalidate(input.channelId);
  yield* runtime.hub.publish({ type: "inbox", channelId: input.channelId });
  const result = decodeSendResultOption(answer);
  if (result._tag === "None" || result.value.messageId.trim().length === 0) {
    // It may have gone out; sending again could post it twice, so nothing is cleared.
    return yield* new InboxRejection({
      code: "delivery_unknown",
      message:
        "The adapter took the message but did not confirm it was sent. Check the chat before sending again; the draft is kept.",
    });
  }
  const messageId = result.value.messageId;
  const unresolved = idsIn(answer, "unresolvedMentions");
  const failed = idsIn(answer, "failedAttachments");
  const outcome = {
    messageId,
    /** Names whose mention went out as plain text: nobody was notified for these. */
    unresolvedMentions: mentions
      .filter((mention) => unresolved.has(mention.userId))
      .map((mention) => mention.name),
    /** Names of the files that did not go out; the text and the other files did. */
    failedAttachments: attachments
      .filter((attachment) => failed.has(attachment.uploadId))
      .map((attachment) => attachment.name),
  };
  const sentAt = DateTime.formatIso(yield* DateTime.now);
  const botId = handler?.id ?? approval?.botId;
  if (botId !== undefined) {
    const bots = yield* BotRuntime;
    const store = bots.existingStore();
    if (store !== null) {
      const recorded = yield* store
        .addChat(
          {
            id: sentBotChatMessageId(input.channelId, messageId),
            botId,
            role: "event",
            text,
            createdAt: sentAt,
            event: {
              kind: "sent",
              channelId: input.channelId,
              channelName: channel.config?.displayName ?? channel.name,
              conversationId: input.conversationId,
              messageId,
            },
          },
          true,
        )
        .pipe(
          Effect.as(true),
          Effect.catch((cause) =>
            Effect.logWarning("Could not record a Bot send receipt.", { cause }).pipe(
              Effect.as(false),
            ),
          ),
        );
      if (recorded) {
        bots.publish(botId, "chat");
        approval?.onReceipt?.();
      }
    }
  }
  if (delegation === null) return { ...outcome, archived: null, settlement: null };
  // The message went out either way; a failed copy is reported, never retried by resending.
  const archived = yield* contextFiles
    .recordSent({
      itemDir: NodePath.join(runtime.itemsDir, delegation.id),
      draftDir,
      draftAtSend,
      text,
      files: attachments.map((attachment) => attachment.name),
      messageId,
      sentAt,
    })
    .pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  const cleared =
    handler && handlerDraft
      ? yield* removeHandlerDraft({
          channelId: input.channelId,
          delegationId: delegation.id,
          botId: handler.id,
          version: handlerDraft.version,
        }).pipe(Effect.orElseSucceed(() => false))
      : true;
  const settlement = input.settle
    ? yield* settleFromInbox(delegation, true, byOwnAgent).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Inbox message sent, but settlement failed.", {
            messageId,
            cause,
          }).pipe(Effect.as("failed" as const)),
        ),
      )
    : null;
  yield* runtime.hub.publish({
    type: "inbox",
    channelId: input.channelId,
    conversationId: input.conversationId,
  });
  return { ...outcome, archived: archived && cleared, settlement };
});

/** Hands the adapter a file to attach to a later send. */
const upload = Effect.fn("ForkInbox.upload")(function* (query: URLSearchParams, bytes: Uint8Array) {
  const channelId = query.get("channelId");
  const name = query.get("name")?.trim() ?? "";
  if (channelId === null || name.length === 0) {
    return yield* badRequest("Name the channel and the file.");
  }
  const channel = yield* channelOrMissing(channelId);
  if (!supports(channel, "attachments")) {
    return yield* badRequest("This channel cannot send files.");
  }
  if (bytes.byteLength === 0) return yield* badRequest("The file is empty.");
  const { hub } = yield* InboxRuntime;
  const answer = yield* hub
    .upload(channelId, `/uploads?name=${enc(name)}`, bytes)
    .pipe(Effect.mapError((cause) => new InboxOperationError({ stage: "upload-file", cause })));
  const uploaded = decodeUpload(answer);
  if (uploaded._tag === "None") {
    return yield* new InboxRejection({
      code: "upload_failed",
      message: "The adapter did not confirm the upload.",
    });
  }
  return uploaded.value;
});

const DiscardDraftInput = Schema.Struct({
  channelId: Schema.String,
  delegationId: Schema.String,
  /** The draft the client showed. */
  draft: Schema.String,
});
const decodeDiscardDraftInput = Schema.decodeUnknownEffect(DiscardDraftInput);

/** Drops the current thread's draft; "Draft reply" asks for a new one. */
const discardDraft = Effect.fn("ForkInbox.discardDraft")(function* (body: unknown) {
  const input = yield* decodeDiscardDraftInput(body).pipe(
    Effect.mapError((cause) => badRequest("Name the delegation and its draft.", undefined, cause)),
  );
  const runtime = yield* InboxRuntime;
  const contextFiles = yield* Artifacts.Artifacts;
  const delegation = yield* runtime.store.getDelegation(input.delegationId);
  if (delegation?.channelId === input.channelId && delegation.handler) {
    const ref = { ...input, botId: delegation.handler.id };
    const draft = yield* readHandlerDraft(ref);
    const discarded =
      draft?.text === input.draft.trim()
        ? yield* clearHandlerDraft({ ...ref, version: draft.version })
        : false;
    return { discarded };
  }
  const active =
    delegation !== null && delegation.channelId === input.channelId
      ? activeLinkOf(yield* runtime.store.linksForDelegation(delegation.id))
      : undefined;
  if (active === undefined) return yield* badRequest("This delegation has no thread.");
  const discardedAt = DateTime.formatIso(yield* DateTime.now);
  const discarded = yield* contextFiles.discardDraft(
    contextFiles.threadContextDir(runtime.itemsDir, input.delegationId, active.threadId),
    input.draft,
    discardedAt,
  );
  yield* runtime.hub.publish({ type: "inbox", channelId: input.channelId });
  return { discarded };
});

export const describeInboxError = (error: InboxOperationError | InboxRejection): string => {
  if (error._tag === "InboxRejection") return error.message;
  const { cause } = error;
  const message = cause instanceof Error ? cause.message : String(cause);
  const advice =
    error.stage === "send-message" && isAdapterRequestError(cause)
      ? SEND_ERROR_MESSAGES[cause.code]
      : undefined;
  return advice ? `${advice} ${message}` : message;
};

export const followBotFollowUps = Effect.fn("ForkInbox.followBotFollowUps")(function* () {
  const runtime = yield* InboxRuntime;
  const bots = yield* BotRuntime;
  const changedBots = yield* Queue.unbounded<string>();
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      bots.subscribe((event) => {
        if (event.type === "bots" && (event.scope === undefined || event.scope === "profile")) {
          Queue.offerUnsafe(changedBots, event.botId);
        }
      }),
    ),
    (unsubscribe) => Effect.sync(unsubscribe),
  );
  yield* Stream.fromQueue(changedBots).pipe(
    Stream.runForEach((botId) =>
      runtime.store.channelsForHandler(botId).pipe(
        Effect.flatMap((channels) =>
          Effect.forEach(
            channels,
            (channelId) => runtime.hub.publish({ type: "inbox", channelId }),
            { discard: true },
          ),
        ),
        Effect.catch((cause) =>
          Effect.logWarning("Could not refresh the bot's Inbox follow-ups.", { botId, cause }),
        ),
      ),
    ),
    Effect.forkScoped,
  );
});

const make = Effect.gen(function* () {
  const runtime = yield* InboxRuntime;
  const bots = yield* BotRuntime;
  const bind =
    <Args extends ReadonlyArray<unknown>, A, E, R>(
      operation: (...args: Args) => Effect.Effect<A, E, R>,
    ) =>
    (...args: Args) =>
      operation(...args).pipe(
        Effect.provideService(InboxRuntime, runtime),
        Effect.provideService(BotRuntime, bots),
      );

  return {
    listChannels: bind(listChannels),
    saveChannel: bind(saveChannel),
    removeChannel: bind(removeChannel),
    testChannel: bind(testChannel),
    probeChannel: bind(probeChannel),
    simulateChannel: bind(simulateChannel),
    readChannel: bind(readChannel),
    overview: bind(overview),
    listInbox: bind(listInbox),
    readChain: bind(readChain),
    readDelegation: bind(readDelegation),
    readConversation: bind(readConversation),
    findReplyMessage: bind(findReplyMessage),
    media: bind(media),
    setRead: bind(setRead),
    markSeen: bind(markSeen),
    settle: bind(settle),
    markAllRead: bind(markAllRead),
    delegateOptions: bind(delegateOptions),
    delegate: bind(delegate),
    openFollowUp: bind(openFollowUp),
    refreshFollowUp: (channelId: string, conversationId: string) =>
      runtime.hub.publish({ type: "inbox", channelId, conversationId }),
    readHandlerDraft: bind(readHandlerDraft),
    writeHandlerDraft: bind(writeHandlerDraft),
    clearHandlerDraft: bind(clearHandlerDraft),
    send: (body: unknown) => bind(send)(body),
    sendAsApprovedBot: (body: unknown, approval: ApprovedBotSend) => bind(send)(body, approval),
    sendBotDraft: bind(sendBotDraft),
    userWroteSince: bind(userWroteSince),
    runThreadTool: bind(runThreadTool),
    upload: bind(upload),
    discardDraft: bind(discardDraft),
  };
});

export class InboxOperations extends Context.Service<
  InboxOperations,
  Effect.Success<typeof make>
>()("t3/fork/inbox/operations/InboxOperations") {}

export const layer = Layer.effect(InboxOperations, make);
