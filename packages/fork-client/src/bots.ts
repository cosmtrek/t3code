import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import type { ThreadLink } from "@t3tools/shared/threadLinks";
import * as DateTime from "effect/DateTime";

export function botInitial(name: string): string {
  const [initial] = name.trim();
  return initial?.toUpperCase() ?? "?";
}

/** Responses of `/api/fork/bots/*`, mirrored from apps/server/src/fork/bot. */
export interface BotSummary {
  readonly id: string;
  readonly name: string;
  readonly sortIndex: number | null;
  readonly modelSelection: ModelSelection;
  readonly working: boolean;
  readonly paused: boolean;
  readonly lastMessage:
    | (Pick<BotChatMessage, "role" | "text" | "createdAt"> & {
        readonly threadLinks?: ReadonlyArray<ThreadLink & { readonly label?: string }>;
      })
    | null;
  /** Its posts the user has not seen. */
  readonly unread: number;
  /** Its questions waiting for the user. */
  readonly questions: number;
  /** Its own thread, which the sidebar leaves out: the bot's row stands for it. */
  readonly workThreadId: string | null;
  readonly memoryThreadId: string | null;
  readonly managedThreadIds?: ReadonlyArray<string>;
  readonly shortcuts?: ReadonlyArray<BotShortcutSummary>;
}

export interface BotShortcutSummary {
  readonly threadId: string;
  readonly projectId: string;
  readonly itemId: number | null;
  readonly routineId: number | null;
  readonly follow: "now" | "attention" | "routine";
  readonly status: string;
  readonly itemActive: boolean;
  readonly held: boolean;
}

export interface ReorderBotsInput {
  readonly positions: ReadonlyArray<{ readonly botId: string; readonly index: number }>;
}

export function mergeBotListings<Listing extends { readonly bots: ReadonlyArray<BotSummary> }>(
  listings: ReadonlyArray<Listing>,
) {
  return listings
    .flatMap((listing) => listing.bots.map((bot) => ({ listing, bot })))
    .sort(({ bot: left }, { bot: right }) => {
      const leftIndex = left.sortIndex ?? Infinity;
      const rightIndex = right.sortIndex ?? Infinity;
      return leftIndex === rightIndex ? 0 : leftIndex - rightIndex;
    });
}

export type BotPermission = "allow" | "ask";

/** One connector instance, as this bot may use it. */
export interface BotConnectorSettings {
  readonly enabled: boolean;
  /** Per write operation; one missing here asks. */
  readonly permissions: Readonly<Record<string, BotPermission>>;
  /** The kind's own settings; for chat: `mentions`. */
  readonly config: Readonly<Record<string, unknown>>;
}

export interface BotSettings {
  readonly turnsPerDay: number;
  readonly runtimeMode: RuntimeMode;
  /** What threads it starts run on unless it names another; null is its own model. */
  readonly threadModel: ModelSelection | null;
  readonly memoryModel: ModelSelection | null;
  /** By instance id; one missing here is off. */
  readonly connectors: Readonly<Record<string, BotConnectorSettings>>;
}

/** A connector instance of the environment, such as a chat channel, for a bot's settings. */
export interface BotConnectorInstance {
  /** Also its `t3bot` command. */
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly status: "ok" | "degraded" | "down";
  readonly reason: string | null;
  /** Its writes, each allow or ask per bot. */
  readonly operations: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  /** What its kind adds; for chat, the bot that wakes on the user's mentions there now. */
  readonly info: Readonly<Record<string, unknown>>;
}

export type BotQuestionAnswer =
  | { readonly ok: boolean; readonly output: string }
  | { readonly ok?: undefined };

/** An action the bot asked to take; approving runs exactly it. */
export interface BotQuestion {
  readonly id: number;
  /** What it would do, then a blank line and the details (prompt, message, instructions). */
  readonly text: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly canSettle?: boolean;
}

interface BotChatSource {
  readonly channelId: string;
  readonly conversationId: string;
  readonly messageId: string;
}

export interface RoutineWorkerRef {
  readonly threadId: string;
  readonly runId: string | null;
  readonly status: string;
  readonly title: string | null;
  readonly updatedAt: string;
}

export type ContinueInThreadScope = "message" | "recent";
export type ContinueInThreadOwnership = "bot" | "standalone";

export interface ContinueInThreadOptions {
  readonly projects: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly workspaceRoot: string;
    readonly defaultModel: ModelSelection | null;
    readonly runtimeMode: RuntimeMode;
  }>;
  readonly defaultProjectId: string | null;
  readonly defaultWorkspaceStrategy: { readonly type: "root" };
}

export interface ContinueInThreadRequest {
  readonly botId: string;
  readonly messageId: string;
  readonly projectId: string;
  readonly modelSelection?: ModelSelection | null;
  readonly workspaceStrategy?: OrchestrationV2ThreadLaunchWorkspaceStrategy | null;
  readonly scope?: ContinueInThreadScope;
  readonly ownership?: ContinueInThreadOwnership;
  readonly note?: string;
}

export interface ContinueInThreadResponse {
  readonly threadId: string;
  readonly projectId: string;
}

export type BotChatEvent =
  | {
      readonly kind: "turn-ended";
      readonly status: "cancelled" | "interrupted" | "failed" | "rolled_back";
      readonly reason?: "server-restart" | "server-shutdown" | "no-reply";
      readonly detail?: string;
      readonly replied?: boolean;
    }
  | {
      readonly kind: "routine";
      readonly routineId?: number;
      readonly workers?: ReadonlyArray<RoutineWorkerRef>;
    }
  | { readonly kind: "routine-quiet" }
  | (BotChatSource & {
      readonly kind: "handoff";
      readonly channelName: string;
      readonly conversationName: string;
      readonly instructions?: string;
      readonly openUrl?: string;
    })
  | (BotChatSource & {
      readonly kind: "sent";
      /** Absent on receipts recorded before the channel name was kept. */
      readonly channelName?: string;
    });

export interface BotChatMessage {
  readonly id: string;
  readonly seq?: number;
  /** `event`: a line the service wrote, such as a routine the bot ran. */
  readonly role: "user" | "bot" | "error" | "event";
  readonly text: string;
  readonly createdAt: string;
  /** The turn that took this input or produced this output. */
  readonly turnRunId: string | null;
  readonly turnAnswersUser?: boolean;
  /**
   * The routine trigger event this reply or quiet marker belongs to, across follow-up turns.
   * `null` explicitly keeps the message in main chat (mixed turn); `undefined` is a legacy row.
   */
  readonly routineMessageId?: string | null;
  readonly event?: BotChatEvent;
  /** Pages its work thread showed with `html_render`, drawn above the text. */
  readonly renders?: ReadonlyArray<BotHtmlRenderReference>;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
}

export interface BotChatPage {
  /** Oldest first. */
  readonly chat: ReadonlyArray<BotChatMessage>;
  readonly hasOlder: boolean;
  readonly beforeSeq: number | null;
  readonly targetMessage?: BotChatMessage | null;
}

type BotChatTail = Pick<BotChatPage, "chat"> & Partial<Omit<BotChatPage, "chat">>;

export interface BotActivity {
  readonly text: string;
  readonly threadId: string;
  /** A tool call's item as JSON; absent when the line is a message's. */
  readonly step?: unknown;
}

export interface BotChatView extends BotChatTail {
  readonly workspacePath: string;
  readonly bot: {
    readonly id: string;
    readonly name: string;
    readonly modelSelection: ModelSelection;
    readonly workThreadId: string | null;
    readonly paused: boolean;
  };
  /** When it started on what it works on: its turn, then the threads it follows `now`. */
  readonly workingSince: string | null;
  /** The latest message or tool call of the thread working on it; null while idle. */
  readonly activity: BotActivity | null;
  /** Up to 5 recent distinct steps for the current working span, oldest first. */
  readonly recentActivity?: ReadonlyArray<BotActivity>;
  readonly questions: ReadonlyArray<BotQuestion>;
}

export interface BotWorkspaceRoutine {
  readonly id: number;
  readonly title: string;
  readonly prompt: string;
  readonly schedule:
    | { readonly type: "daily"; readonly time: string; readonly weekdays?: ReadonlyArray<number> }
    | { readonly type: "every"; readonly minutes: number }
    | { readonly type: "cron"; readonly expression: string };
  readonly nextDueAt: string | null;
  readonly recentWorkers?: ReadonlyArray<RoutineWorkerRef>;
}

export interface BotWorkspace {
  readonly bot: {
    readonly settings: BotSettings;
    readonly lastTurnDay: string | null;
    readonly turnsToday: number;
  };
  readonly instructions: string;
  readonly items: ReadonlyArray<{
    readonly id: number;
    readonly title: string;
    readonly titlePending?: true;
    readonly status: "open" | "waiting" | "done";
    readonly note: string;
    readonly initialInstructions?: string;
    readonly updatedAt: string;
    readonly setAside: boolean;
    /** Set for an inbox follow-up; once done it is settled and cannot reopen. */
    readonly followUp?: { readonly delegationId: string };
  }>;
  /** Unarchived bot-owned threads, including settled history. */
  readonly threads: ReadonlyArray<{
    readonly threadId: string;
    readonly itemId: number | null;
    readonly routineId?: number | null;
    readonly follow: "now" | "attention" | "routine";
    readonly title: string | null;
    readonly createdAt: string;
    /** Its latest run's status, as the bot last saw it. */
    readonly status: string;
    readonly settled?: boolean;
    /** Compatibility field for clients connected to servers with handback. */
    readonly takenOver: boolean;
  }>;
  readonly routines: ReadonlyArray<BotWorkspaceRoutine>;
  readonly memory: {
    readonly path: string;
    readonly fileCount: number;
    readonly updatedAt: string | null;
    readonly threadId: string | null;
    readonly lastRun: {
      readonly at: string;
      readonly changed: number;
      readonly failed: boolean;
    } | null;
  };
  /** Skills the bot wrote: its own first, then those every bot shares. */
  readonly skills: ReadonlyArray<{
    readonly name: string;
    readonly description: string;
    readonly shared: boolean;
    readonly folder: string;
    readonly path: string;
  }>;
  /** The environment's connector instances, such as its chat channels. */
  readonly connectors: ReadonlyArray<BotConnectorInstance>;
}

export type BotWorkspaceTab = "work" | "profile";

export type BotDetail = BotChatView & BotWorkspace;

export function embeddedBotWorkspace(chat: BotChatView | null): BotWorkspace | null {
  return chat !== null && "items" in chat ? (chat as BotDetail) : null;
}

export interface LoadedBotChat {
  readonly key: string;
  readonly chat: ReadonlyArray<BotChatMessage>;
  readonly beforeSeq: number | null;
  readonly generation: number;
}

function sameChatMessage(previous: BotChatMessage, next: BotChatMessage): boolean {
  return (
    previous.seq === next.seq &&
    previous.role === next.role &&
    previous.createdAt === next.createdAt &&
    previous.text === next.text &&
    previous.turnRunId === next.turnRunId &&
    previous.turnAnswersUser === next.turnAnswersUser &&
    previous.routineMessageId === next.routineMessageId &&
    JSON.stringify(previous.event) === JSON.stringify(next.event) &&
    JSON.stringify(previous.attachments) === JSON.stringify(next.attachments) &&
    JSON.stringify(previous.renders) === JSON.stringify(next.renders)
  );
}

export function mergeBotChat(
  previous: LoadedBotChat | null,
  key: string,
  page: BotChatTail,
  older = false,
): LoadedBotChat {
  const pageable =
    page.beforeSeq !== undefined &&
    page.hasOlder !== undefined &&
    page.chat.every((message) => message.seq !== undefined);
  const beforeSeq = pageable && page.hasOlder ? (page.beforeSeq ?? null) : null;
  const first = page.chat[0]?.seq;
  const previousLast = previous?.chat.at(-1)?.seq;
  if (
    previous === null ||
    previous.key !== key ||
    !pageable ||
    (!older && (first === undefined || previousLast === undefined || first > previousLast + 1))
  ) {
    return { key, chat: page.chat, beforeSeq, generation: (previous?.generation ?? 0) + 1 };
  }

  const messages = new Map(previous.chat.map((message) => [message.id, message]));
  for (const message of page.chat) {
    const existing = messages.get(message.id);
    if (existing === undefined || (!older && !sameChatMessage(existing, message))) {
      messages.set(message.id, message);
    }
  }
  const chat = Array.from(messages.values()).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  return {
    key,
    chat: chat.every((message, index) => message === previous.chat[index]) ? previous.chat : chat,
    beforeSeq: older ? beforeSeq : previous.beforeSeq,
    generation: previous.generation,
  };
}

type WorkspaceThread = BotWorkspace["threads"][number];

const ACTIVE_RUN = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const STOPPED_RUN = new Set(["failed", "interrupted", "cancelled", "rolled_back"]);

export function botWorkspaceThreadState(status: string) {
  return ACTIVE_RUN.has(status) ? "active" : STOPPED_RUN.has(status) ? "stopped" : "finished";
}

/** Routine worker status normalization shared across Web and Mobile rows and menus. */
export function routineWorkerState(status: string): "active" | "stopped" | "ready" {
  return ACTIVE_RUN.has(status) ? "active" : STOPPED_RUN.has(status) ? "stopped" : "ready";
}

export function resolveRoutineWorkerStatus(
  workerStatus: string,
  liveState?: BotWorkspaceThreadLiveState | null,
): BotWorkspaceThreadStatus {
  const recorded = routineWorkerState(workerStatus);
  if (liveState !== undefined && liveState !== null) {
    // Thread list status folds read failures into "ready"; keep a stopped run stopped unless live state overrides it.
    if (recorded === "stopped" && liveState.status === "ready") return "stopped";
    return liveState.status;
  }
  return recorded;
}

/** Only completed/settled rows dim their title; active, failed, and attention rows stay readable. */
export function isBotWorkspaceThreadDimmed(status: BotWorkspaceThreadStatus): boolean {
  return status === "finished" || status === "ready";
}

export interface BotWorkspaceThreadLiveState {
  readonly status:
    | "approval"
    | "input"
    | "action"
    | "request"
    | "preparing"
    | "working"
    | "waiting"
    | "failed"
    | "limited"
    | "ready";
  readonly startedAt: string | null;
  readonly updatedAt: string;
}

export type BotWorkspaceThreadStatus =
  | BotWorkspaceThreadLiveState["status"]
  | ReturnType<typeof botWorkspaceThreadState>;

export function isBotWorkspaceThreadWorking(status: BotWorkspaceThreadStatus) {
  return status === "active" || status === "preparing" || status === "working";
}

export function formatBotWorkspaceRunDuration(startedAt: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export const BOT_WORKSPACE_ITEM_LABELS = {
  "needs-you": "Needs you",
  "in-progress": "In progress",
  waiting: "Waiting on others",
} as const;

type BotWorkspaceItemStatus = keyof typeof BOT_WORKSPACE_ITEM_LABELS;

export type BotWorkspaceAttentionKind = "approval" | "input";

const ATTENTION_PRIORITY: Record<BotWorkspaceAttentionKind, number> = {
  approval: 0,
  input: 1,
};

const STATUS_PRIORITY = { "needs-you": 0, "in-progress": 1, waiting: 2, none: 3 } as const;

function threadAttentionKind(status: BotWorkspaceThreadStatus): BotWorkspaceAttentionKind | null {
  return status === "approval"
    ? "approval"
    : status === "input" || status === "action"
      ? "input"
      : null;
}

function threadItemStatus(status: BotWorkspaceThreadStatus): BotWorkspaceItemStatus | null {
  if (threadAttentionKind(status) !== null) return "needs-you";
  return isBotWorkspaceThreadWorking(status) ? "in-progress" : null;
}

/** One card in Active or Done: an item with every thread it ran, or a thread of no item. */
export type BotWorkspaceCard =
  | {
      readonly kind: "item";
      readonly item: BotWorkspace["items"][number];
      readonly status?: BotWorkspaceItemStatus;
      readonly attentionKind?: BotWorkspaceAttentionKind;
      /** Newest first. */
      readonly threads: ReadonlyArray<WorkspaceThread>;
    }
  | {
      readonly kind: "thread";
      readonly thread: WorkspaceThread;
      readonly attentionKind?: BotWorkspaceAttentionKind;
      readonly routineTitle?: string;
    };

const cardTime = (
  card: BotWorkspaceCard,
  liveStates?: ReadonlyMap<string, BotWorkspaceThreadLiveState>,
) =>
  card.kind === "item"
    ? card.item.updatedAt
    : (liveStates?.get(card.thread.threadId)?.updatedAt ?? card.thread.createdAt);

/**
 * Files live threads under their routine when it still exists. Active holds open items and live
 * loose threads. Done holds settled items and finished threads without an item.
 * Active puts the most pressing work first, then orders by recency within each priority.
 * Threads of an item the bot no longer lists are left out.
 */
export function partitionBotWorkspace(
  workspace: Pick<BotWorkspace, "items" | "threads" | "routines">,
  liveStates?: ReadonlyMap<string, BotWorkspaceThreadLiveState>,
) {
  const statusOf = (thread: WorkspaceThread) =>
    liveStates?.get(thread.threadId)?.status ?? botWorkspaceThreadState(thread.status);
  const threadsByItem = new Map(workspace.items.map((item) => [item.id, [] as WorkspaceThread[]]));
  const loose: WorkspaceThread[] = [];
  for (const thread of workspace.threads.toReversed()) {
    if (thread.itemId === null) loose.push(thread);
    else threadsByItem.get(thread.itemId)?.push(thread);
  }
  const active: BotWorkspaceCard[] = [];
  const done: BotWorkspaceCard[] = [];
  for (const item of workspace.items) {
    const threads = threadsByItem.get(item.id) ?? [];
    if (item.status === "done" || item.setAside) {
      done.push({ kind: "item", item, threads });
      continue;
    }
    const unsettled = threads.filter((thread) => thread.settled !== true);
    for (const thread of threads) {
      if (thread.settled === true) done.push({ kind: "thread", thread });
    }
    const card = { kind: "item" as const, item, threads: unsettled };
    let status: BotWorkspaceItemStatus | null = item.status === "waiting" ? "waiting" : null;
    let attentionKind: BotWorkspaceAttentionKind | undefined;
    for (const thread of unsettled) {
      const live = statusOf(thread);
      const candidate = threadItemStatus(live);
      if (candidate !== null && STATUS_PRIORITY[candidate] < STATUS_PRIORITY[status ?? "none"]) {
        status = candidate;
      }
      const attention = threadAttentionKind(live);
      if (
        attention !== null &&
        (attentionKind === undefined ||
          ATTENTION_PRIORITY[attention] < ATTENTION_PRIORITY[attentionKind])
      ) {
        attentionKind = attention;
      }
    }
    active.push({
      ...card,
      ...(status === null ? {} : { status }),
      ...(attentionKind === undefined ? {} : { attentionKind }),
    });
  }
  const routines = workspace.routines.map((routine) => ({
    routine,
    threads: [] as WorkspaceThread[],
  }));
  const routinesById = new Map(routines.map((entry) => [entry.routine.id, entry]));
  for (const thread of loose) {
    const liveStatus = statusOf(thread);
    const live =
      thread.settled !== true && (thread.takenOver || threadItemStatus(liveStatus) !== null);
    const routine = thread.routineId == null ? undefined : routinesById.get(thread.routineId);
    if (live && routine) {
      routine.threads.push(thread);
      continue;
    }
    const attention = live ? threadAttentionKind(liveStatus) : null;
    (live ? active : done).push({
      kind: "thread",
      thread,
      ...(attention === null ? {} : { attentionKind: attention }),
      ...(routine === undefined ? {} : { routineTitle: routine.routine.title }),
    });
  }
  const cardStatus = (card: BotWorkspaceCard) =>
    card.kind === "item" ? card.status : threadItemStatus(statusOf(card.thread));
  const priority = (card: BotWorkspaceCard) => STATUS_PRIORITY[cardStatus(card) ?? "none"];
  const newestFirst = (a: BotWorkspaceCard, b: BotWorkspaceCard) =>
    cardTime(b).localeCompare(cardTime(a));
  const sortedActive = active.sort(
    (a, b) =>
      priority(a) - priority(b) ||
      Date.parse(cardTime(b, liveStates)) - Date.parse(cardTime(a, liveStates)),
  );
  const needsYou: BotWorkspaceCard[] = [];
  const ready: BotWorkspaceCard[] = [];
  const working: BotWorkspaceCard[] = [];
  for (const card of sortedActive) {
    const status = cardStatus(card);
    if (status === "needs-you") needsYou.push(card);
    else if (status === "in-progress") working.push(card);
    else ready.push(card);
  }
  return {
    active: sortedActive,
    needsYou,
    ready,
    working,
    routines,
    done: done.sort(newestFirst),
  };
}

export function groupBotWorkspaceDone(cards: ReadonlyArray<BotWorkspaceCard>, now: number) {
  const localNow = DateTime.makeZonedUnsafe(now, { timeZone: DateTime.zoneMakeLocal() });
  const localToday = DateTime.startOf(localNow, "day");
  const today = DateTime.toEpochMillis(localToday);
  const tomorrow = DateTime.toEpochMillis(
    DateTime.startOf(DateTime.add(localToday, { days: 1 }), "day"),
  );
  const weekAgo = DateTime.toEpochMillis(DateTime.subtract(localNow, { days: 7 }));
  const groups = [
    { title: "Today", cards: [] as BotWorkspaceCard[] },
    { title: "This week", cards: [] as BotWorkspaceCard[] },
    { title: "Older", cards: [] as BotWorkspaceCard[] },
  ] as const;
  for (const card of cards) {
    const time = Date.parse(cardTime(card));
    if (time >= today && time < tomorrow) groups[0].cards.push(card);
    else if (time >= weekAgo && time < today) groups[1].cards.push(card);
    else groups[2].cards.push(card);
  }
  return groups.filter((group) => group.cards.length > 0);
}

/** A settled inbox follow-up cannot reopen; anything else in Done can. */
export function canReopenBotItem(item: BotWorkspace["items"][number]) {
  return !(item.status === "done" && item.followUp);
}

export function enabledBotConnectors(profile: BotWorkspace) {
  return profile.connectors.filter(
    (instance) => profile.bot.settings.connectors[instance.id]?.enabled === true,
  );
}

const DAY_NAMES = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function botScheduleLabel(schedule: BotWorkspace["routines"][number]["schedule"]) {
  switch (schedule.type) {
    case "every":
      return `Every ${schedule.minutes} min`;
    case "cron":
      return `Cron ${schedule.expression}`;
    case "daily": {
      const days = schedule.weekdays;
      return !days || days.length === 0 || days.length === 7
        ? `Daily ${schedule.time}`
        : `${days.map((day) => DAY_NAMES[day]).join(", ")} ${schedule.time}`;
    }
  }
}

export const BOT_MEMORY_INDEX = "MEMORY.md";

/** The index as a viewer shows it: its viewer already titles it, so the leading heading goes. */
export function botMemoryIndexBody(text: string): string {
  return text.replace(/^\s*# [^\n]*\n+/, "");
}

export function botMemoryEntryName(path: string | null) {
  return path !== null && /^[^./\\][^/\\]*\.md$/i.test(path) && path !== BOT_MEMORY_INDEX
    ? path
    : null;
}

export type BotWorkspaceFileKind = "memory" | "skill" | "shared-skill";

export function botWorkspaceFilePath(botId: string, kind: BotWorkspaceFileKind, name: string) {
  return `/bots/file?botId=${encodeURIComponent(botId)}&kind=${kind}&name=${encodeURIComponent(name)}`;
}

/**
 * A bot row's one status, the most pressing: a question, its work thread waiting on the user,
 * unread posts, work under way, paused, or its age. `blocked` is the work thread's status only
 * when it waits on the user; each client names those statuses its own way.
 */
export type BotRowStatus<Blocked extends string> =
  | { readonly kind: "question" }
  | { readonly kind: "blocked"; readonly status: Blocked }
  | { readonly kind: "unread"; readonly count: number }
  | { readonly kind: "working" }
  | { readonly kind: "paused" }
  | { readonly kind: "age"; readonly at: string }
  | { readonly kind: "none" };

export function botRowStatus<Blocked extends string>(
  bot: BotSummary,
  blocked: Blocked | null,
): BotRowStatus<Blocked>;
export function botRowStatus<Blocked extends string>(
  bot: BotSummary,
  blocked: Blocked | null,
  shortcuts: ReadonlyArray<BotShortcut>,
): BotRowStatus<Blocked | "approval" | "input" | "request" | "failed">;
export function botRowStatus<Blocked extends string>(
  bot: BotSummary,
  blocked: Blocked | null,
  shortcuts: ReadonlyArray<BotShortcut> = [],
): BotRowStatus<Blocked | "approval" | "input" | "request" | "failed"> {
  if (bot.questions > 0) return { kind: "question" };
  if (blocked !== null && blocked !== "failed") return { kind: "blocked", status: blocked };
  const request = shortcuts.find((shortcut) => shortcut.request !== undefined)?.request;
  if (request !== undefined) return { kind: "blocked", status: request };
  if (blocked === "failed" || shortcuts.some((shortcut) => shortcut.status === "failed")) {
    return { kind: "blocked", status: "failed" };
  }
  if (bot.unread > 0) return { kind: "unread", count: bot.unread };
  if (bot.working || shortcuts.some((shortcut) => shortcut.status === "working")) {
    return { kind: "working" };
  }
  if (bot.paused) return { kind: "paused" };
  return bot.lastMessage ? { kind: "age", at: bot.lastMessage.createdAt } : { kind: "none" };
}

/** What a collapsed Bots group shows for its hidden rows, most pressing first. */
export type BotAttention = "attention" | "failed" | "unread" | "working";

export function botAttention(status: BotRowStatus<string>): BotAttention | null {
  switch (status.kind) {
    case "question":
      return "attention";
    case "blocked":
      return status.status === "failed" ? "failed" : "attention";
    case "unread":
      return "unread";
    case "working":
      return "working";
    default:
      return null;
  }
}

/**
 * Adaptive sidebar density: bots that are working, failed, or waiting on the user expand to two
 * lines so they stand out from quiet, unread, and paused single-line rows.
 */
export function isBotRowExpanded(
  status: BotRowStatus<string>,
  lastMessageRole?: BotChatMessage["role"] | null,
): boolean {
  if (status.kind === "paused") return false;
  return (
    status.kind === "question" ||
    status.kind === "blocked" ||
    status.kind === "working" ||
    lastMessageRole === "error"
  );
}

/** Bot work and memory threads, scoped by environment, for thread-list filtering. */
export function botWorkThreadKeys(
  listings: ReadonlyArray<{
    readonly environmentId: string;
    readonly bots: ReadonlyArray<BotSummary>;
  }>,
): ReadonlyArray<string> {
  return listings.flatMap((listing) =>
    listing.bots.flatMap((bot) =>
      [bot.workThreadId, bot.memoryThreadId].flatMap((id) =>
        id == null ? [] : [`${listing.environmentId}:${id}`],
      ),
    ),
  );
}

const BOT_INTERNAL_WORKTREE =
  /(?:^|[\\/])bots[\\/]bot_[^\\/]+[\\/]workspace(?:[\\/]memory)?[\\/]*$/;

/**
 * Fallback check for a bot's own work or memory thread before `/api/fork/bots` has loaded.
 * Visible threads a bot starts also carry `fork-bot_`, so only the bot's own workspace/memory
 * worktree or the exclusive `fork-bot-memory_` prefix matches.
 */
function isBotInternalThread(thread: {
  readonly id: string;
  readonly worktreePath?: string | null | undefined;
}): boolean {
  if (thread.id.startsWith("fork-bot-memory_")) return true;
  return (
    thread.id.startsWith("fork-bot_") &&
    typeof thread.worktreePath === "string" &&
    BOT_INTERNAL_WORKTREE.test(thread.worktreePath)
  );
}

/**
 * Removes bot work and memory threads from a thread list, combining loaded `/bots` ids with
 * the shell-level fallback. Returns `threads` unchanged when nothing is filtered out.
 */
export function filterBotInternalThreads<
  Thread extends {
    readonly environmentId: string;
    readonly id: string;
    readonly worktreePath?: string | null | undefined;
  },
>(threads: ReadonlyArray<Thread>, hiddenKeys: string): ReadonlyArray<Thread> {
  const keys = hiddenKeys === "" ? null : new Set(hiddenKeys.split("\n"));
  let filtered: Thread[] | null = null;
  for (let index = 0; index < threads.length; index++) {
    const thread = threads[index]!;
    const hidden =
      isBotInternalThread(thread) ||
      (keys !== null && keys.has(`${thread.environmentId}:${thread.id}`));
    if (hidden) {
      filtered ??= threads.slice(0, index);
    } else if (filtered !== null) {
      filtered.push(thread);
    }
  }
  return filtered ?? threads;
}

interface BotThreadGraduationShell {
  readonly pinnedAt?: unknown;
  readonly group?: unknown;
  readonly snoozedUntil?: DateTime.Utc | string | null | undefined;
}

export function isBotThreadGraduated(
  shell: BotThreadGraduationShell,
  nowMs = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): boolean {
  if (shell.pinnedAt != null || shell.group != null) return true;
  const until = shell.snoozedUntil;
  return (
    until != null &&
    (typeof until === "string" ? Date.parse(until) : DateTime.toEpochMillis(until)) > nowMs
  );
}

type BotListings = Parameters<typeof botWorkThreadKeys>[0];

export function filterBotSidebarThreads<
  Thread extends BotThreadGraduationShell & {
    readonly environmentId: string;
    readonly id: string;
    readonly worktreePath?: string | null | undefined;
  },
>(
  threads: ReadonlyArray<Thread>,
  listings: BotListings,
  options?: { readonly isSearching?: boolean; readonly nowMs?: number },
): ReadonlyArray<Thread> {
  const visible = filterBotInternalThreads(threads, botWorkThreadKeys(listings).join("\n"));
  if (options?.isSearching === true) return visible;
  const managed = new Set(
    listings.flatMap(({ environmentId, bots }) =>
      bots.flatMap((bot) => bot.managedThreadIds?.map((id) => `${environmentId}:${id}`) ?? []),
    ),
  );
  if (managed.size === 0) return visible;
  const nowMs = options?.nowMs ?? DateTime.toEpochMillis(DateTime.nowUnsafe());
  const filtered = visible.filter(
    (thread) =>
      !managed.has(`${thread.environmentId}:${thread.id}`) || isBotThreadGraduated(thread, nowMs),
  );
  return filtered.length === visible.length ? visible : filtered;
}

interface BotShortcutShell extends BotThreadGraduationShell {
  readonly projectId?: string | undefined;
  readonly archivedAt?: unknown;
  readonly deletedAt?: unknown;
  readonly settledAt?: unknown;
  readonly settledOverride?: "settled" | "active" | null | undefined;
  readonly status?: string | undefined;
  readonly runtime?: { readonly status: string } | null | undefined;
  readonly latestRun?: { readonly status: string } | null | undefined;
  readonly remoteWorking?: boolean | undefined;
  readonly hasPendingApprovals?: boolean | undefined;
  readonly hasPendingUserInput?: boolean | undefined;
  readonly pendingSubagentRequest?: string | null | undefined;
  readonly pendingGuestMessageCount?: number | undefined;
  readonly activityRunStatus?: string | null | undefined;
  readonly blockedOnThreadWait?: boolean | undefined;
  readonly pendingRuntimeRequest?: { readonly kind: string } | null | undefined;
}

export function isBotThreadSettled(shell: Pick<BotShortcutShell, "settledAt" | "settledOverride">) {
  return (
    shell.settledOverride === "settled" ||
    (shell.settledOverride !== "active" && shell.settledAt != null)
  );
}

export interface BotShortcut extends Omit<BotShortcutSummary, "status"> {
  readonly status: "attention" | "failed" | "working" | "idle";
  readonly request?: "approval" | "input" | "request";
}

const SHORTCUT_PRIORITY = { attention: 0, failed: 1, working: 2, idle: 3 } as const;

function botShortcutRequest(shell: BotShortcutShell): BotShortcut["request"] {
  const pending = shell.pendingRuntimeRequest;
  if (
    shell.hasPendingApprovals === true ||
    shell.pendingSubagentRequest === "approval" ||
    (pending != null && pending.kind !== "auth_refresh" && pending.kind !== "user_input")
  )
    return "approval";
  if (
    shell.hasPendingUserInput === true ||
    shell.pendingSubagentRequest === "user_input" ||
    pending?.kind === "user_input"
  )
    return "input";
  return (shell.pendingGuestMessageCount ?? 0) > 0 ? "request" : undefined;
}

export function botShortcutStatus(shell: BotShortcutShell, held: boolean): BotShortcut["status"] {
  if (botShortcutRequest(shell) !== undefined) return "attention";
  const runStatus = shell.status ?? shell.runtime?.status ?? shell.latestRun?.status ?? "idle";
  if (
    shell.blockedOnThreadWait === true ||
    shell.remoteWorking === true ||
    ACTIVE_RUN.has(shell.activityRunStatus ?? runStatus)
  )
    return "working";
  if (runStatus === "failed") return "failed";
  return held ? "working" : "idle";
}

export function resolveBotShortcuts(
  bot: Pick<BotSummary, "shortcuts">,
  environmentId: string,
  shellsByKey: ReadonlyMap<string, BotShortcutShell>,
  options?: { readonly allowedProjectKeys?: ReadonlySet<string>; readonly nowMs?: number },
) {
  const shortcuts: BotShortcut[] = [];
  let hasBlockedOutsideScope = false;
  const blockedOutsideScopeProjectIds = new Set<string>();
  const nowMs = options?.nowMs ?? DateTime.toEpochMillis(DateTime.nowUnsafe());
  for (const candidate of bot.shortcuts ?? []) {
    const shell = shellsByKey.get(`${environmentId}:${candidate.threadId}`);
    if (
      shell === undefined ||
      shell.archivedAt != null ||
      shell.deletedAt != null ||
      isBotThreadSettled(shell) ||
      isBotThreadGraduated(shell, nowMs)
    )
      continue;
    const projectId = shell.projectId ?? candidate.projectId;
    const request = botShortcutRequest(shell);
    const status = botShortcutStatus(shell, candidate.held);
    if (status === "idle" && (candidate.routineId !== null || !candidate.itemActive)) continue;
    if (
      options?.allowedProjectKeys !== undefined &&
      !options.allowedProjectKeys.has(`${environmentId}:${projectId}`)
    ) {
      if (status === "attention") {
        hasBlockedOutsideScope = true;
        blockedOutsideScopeProjectIds.add(projectId);
      }
      continue;
    }
    shortcuts.push({
      ...candidate,
      projectId,
      status,
      ...(request === undefined ? {} : { request }),
    });
  }
  shortcuts.sort((left, right) => SHORTCUT_PRIORITY[left.status] - SHORTCUT_PRIORITY[right.status]);
  return {
    shortcuts,
    hasBlockedOutsideScope,
    blockedOutsideScopeProjectIds: Array.from(blockedOutsideScopeProjectIds),
  };
}

/** Posts made together, such as a reply and the pages it showed, read as one. */
const SAME_POST_MS = 5_000;
const LONG_GAP_MS = 10 * 60_000;
const localDay = new Intl.DateTimeFormat("en-CA");

/**
 * Whether the chat marks the time above `message`: when the bot posts again without the user
 * writing in between (a follow-up, a report, a routine), after a long gap, or on a new day.
 */
export function startsChatBreak(
  previous: Pick<BotChatMessage, "role" | "createdAt"> | undefined,
  message: Pick<BotChatMessage, "role" | "createdAt">,
  dayOf: (epochMs: number) => string = localDay.format,
): boolean {
  if (previous === undefined) return false;
  const before = Date.parse(previous.createdAt);
  const at = Date.parse(message.createdAt);
  const gap = at - before;
  if (Number.isNaN(gap)) return false;
  if (gap >= LONG_GAP_MS || dayOf(at) !== dayOf(before)) return true;
  // An event line, such as the routine a post answers, already marks the time.
  if (previous.role === "event") return false;
  return previous.role !== "user" && message.role !== "user" && gap >= SAME_POST_MS;
}

/** A message the user sent that no read has carried yet: the chat shows it at once. */
export interface PendingBotMessage {
  readonly key: string;
  readonly text: string;
  readonly createdAt: string;
  readonly messageId?: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly failed: boolean;
}

export type ShownBotMessage = BotChatMessage & { readonly pending?: PendingBotMessage };

export type BotChatRow =
  | { readonly kind: "message"; readonly message: ShownBotMessage; readonly timeBreak: boolean }
  | {
      readonly kind: "handoff";
      readonly id: string;
      readonly message: BotChatMessage & {
        readonly event: Extract<BotChatEvent, { readonly kind: "handoff" }>;
      };
    }
  | {
      readonly kind: "sent";
      readonly id: string;
      readonly message: BotChatMessage & {
        readonly event: Extract<BotChatEvent, { readonly kind: "sent" }>;
      };
    }
  | {
      readonly kind: "event";
      readonly id: string;
      readonly text: string;
      readonly createdAt: string;
    }
  | {
      /** One routine run, or back-to-back runs of one routine that each had nothing to report. */
      readonly kind: "routine";
      readonly id: string;
      readonly title: string;
      readonly manual: boolean;
      readonly quiet: boolean;
      readonly start: string;
      readonly end: string;
      readonly count: number;
      readonly reports: ReadonlyArray<BotChatMessage>;
      readonly routineId?: number;
      readonly workers?: ReadonlyArray<RoutineWorkerRef>;
    }
  | {
      readonly kind: "failure";
      readonly id: string;
      readonly label: string;
      readonly tone: "error" | "muted";
      readonly icon: "error" | "restart" | "stop" | "undo";
      readonly detail?: string;
      readonly start: string;
      readonly end: string;
      readonly count: number;
    };

// The server writes these lines as plain text (see `fireRoutine` and `finishRun`), so older
// history groups the same way without a migration.
const ROUTINE_LINE = /^Routine "(.*)" (triggered|run by hand)$/s;
const QUIET_ROUTINE_LINE = "Nothing new to report";

export function botFailureLabel(label: string, count: number): string {
  return count === 1 ? label : `${label} ×${count}`;
}

export function hasExpandableText(title: string, detail: string | undefined): boolean {
  return detail !== undefined || title.length > 48;
}

function botTurnEnding(
  message: BotChatMessage,
): Pick<Extract<BotChatRow, { kind: "failure" }>, "label" | "tone" | "icon" | "detail"> | null {
  const event = message.event?.kind === "turn-ended" ? message.event : undefined;
  if (event === undefined && message.role !== "error") return null;
  const legacyStatus =
    message.event === undefined
      ? ({
          "The turn ended: cancelled.": "cancelled",
          "The turn ended: interrupted.": "interrupted",
          "The turn ended: rolled back.": "rolled_back",
          "The turn ended: failed.": "failed",
        } as const)
      : {};
  const status =
    event?.status ??
    (Object.hasOwn(legacyStatus, message.text)
      ? legacyStatus[message.text as keyof typeof legacyStatus]
      : undefined);
  if (event?.reason === "server-restart")
    return { tone: "muted", icon: "restart", label: "Interrupted by server restart" };
  if (event?.reason === "server-shutdown")
    return { tone: "muted", icon: "stop", label: "Interrupted by server shutdown" };
  if (status === "cancelled") return { tone: "muted", icon: "stop", label: "Turn cancelled" };
  if (status === "interrupted") return { tone: "muted", icon: "stop", label: "Turn interrupted" };
  if (status === "rolled_back") return { tone: "muted", icon: "undo", label: "Turn rolled back" };
  return {
    tone: "error",
    icon: "error",
    label:
      event?.reason === "no-reply"
        ? "The turn ended without a reply."
        : status === "failed"
          ? "Turn failed"
          : message.text,
    ...(event?.detail === undefined ? {} : { detail: event.detail }),
  };
}

export function mergeRoutineWorkers(workers: ReadonlyArray<RoutineWorkerRef>) {
  const latest = new Map<string, RoutineWorkerRef>();
  for (const worker of workers) {
    const existing = latest.get(worker.threadId);
    if (existing === undefined || worker.updatedAt >= existing.updatedAt) {
      latest.set(worker.threadId, worker);
    }
  }
  return [...latest.values()].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function groupBotChat(
  messages: ReadonlyArray<ShownBotMessage>,
  // The newest line of a group keeps its row key when a history page extends the group upwards.
  groupKey: "first" | "last" = "first",
): ReadonlyArray<BotChatRow> {
  const rows: BotChatRow[] = [];
  const userRuns = new Set<string>();
  const routineIds = new Set<string>();
  const quietRuns = new Set<string>();
  const quietRoutines = new Set<string>();
  const lastRoutine = new Map<string, string>();
  const reportsByRoutine = new Map<string, BotChatMessage[]>();
  for (const message of messages) {
    const runId = message.turnRunId;
    if (runId !== null && (message.role === "user" || message.turnAnswersUser)) {
      userRuns.add(runId);
    }
    if (message.role === "event" && ROUTINE_LINE.test(message.text)) {
      routineIds.add(message.id);
      if (runId !== null) lastRoutine.set(runId, message.id);
    }
  }
  const isUserRun = (runId: string | null) => runId !== null && userRuns.has(runId);
  const targetRoutineId = (message: BotChatMessage): string | null => {
    if (isUserRun(message.turnRunId)) return null;
    if (message.routineMessageId !== undefined) {
      return message.routineMessageId !== null && routineIds.has(message.routineMessageId)
        ? message.routineMessageId
        : null;
    }
    return message.turnRunId === null ? null : (lastRoutine.get(message.turnRunId) ?? null);
  };
  for (const message of messages) {
    const runId = message.turnRunId;
    if (message.event?.kind === "routine-quiet") {
      if (!isUserRun(runId)) {
        if (message.routineMessageId !== undefined) {
          if (message.routineMessageId !== null) quietRoutines.add(message.routineMessageId);
        } else if (runId !== null) {
          quietRuns.add(runId);
        }
      }
      continue;
    }
    if (message.role === "bot") {
      const routineId = targetRoutineId(message);
      if (routineId !== null) {
        const reports = reportsByRoutine.get(routineId) ?? [];
        reports.push(message);
        reportsByRoutine.set(routineId, reports);
      }
    }
  }

  let lastEndingIndex = -2;
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!;
    const runId = message.turnRunId;
    const event = message.event;
    if (event?.kind === "handoff") {
      rows.push({ kind: "handoff", id: message.id, message: { ...message, event } });
      continue;
    }
    if (event?.kind === "sent") {
      rows.push({ kind: "sent", id: message.id, message: { ...message, event } });
      continue;
    }
    if (event?.kind === "routine-quiet") continue;
    if (message.role === "bot" && targetRoutineId(message) !== null) continue;
    const ending = botTurnEnding(message);
    if (ending !== null) {
      const previous = rows.at(-1);
      if (
        previous?.kind === "failure" &&
        previous.label === ending.label &&
        previous.tone === ending.tone &&
        previous.icon === ending.icon &&
        previous.detail === ending.detail &&
        lastEndingIndex === index - 1
      ) {
        rows[rows.length - 1] = {
          ...previous,
          id: groupKey === "last" ? message.id : previous.id,
          end: message.createdAt,
          count: previous.count + 1,
        };
      } else {
        rows.push({
          kind: "failure",
          id: message.id,
          ...ending,
          start: message.createdAt,
          end: message.createdAt,
          count: 1,
        });
      }
      lastEndingIndex = index;
      continue;
    }
    if (message.role === "event") {
      const routine = ROUTINE_LINE.exec(message.text);
      if (routine === null) {
        rows.push({
          kind: "event",
          id: message.id,
          text: message.text,
          createdAt: message.createdAt,
        });
        continue;
      }
      const next = messages[index + 1];
      const attributed = event?.kind === "routine" || runId !== null;
      const reports: BotChatMessage[] = [];
      let quiet = false;
      if (attributed) {
        reports.push(...(reportsByRoutine.get(message.id) ?? []));
        quiet =
          reports.length === 0 &&
          (quietRoutines.has(message.id) ||
            (runId !== null && quietRuns.has(runId) && !userRuns.has(runId)));
      } else if (
        next?.role === "event" &&
        next.event === undefined &&
        next.text === QUIET_ROUTINE_LINE
      ) {
        quiet = true;
        index++;
      } else {
        let report = next;
        while (
          report?.role === "bot" &&
          report.turnRunId === null &&
          report.routineMessageId === undefined
        ) {
          reports.push(report);
          index++;
          report = messages[index + 1];
        }
      }
      const title = routine[1]!;
      const routineId = event?.kind === "routine" ? event.routineId : undefined;
      const workers = event?.kind === "routine" ? event.workers : undefined;
      const manual = routine[2] === "run by hand";
      const previous = rows.at(-1);
      if (
        quiet &&
        previous?.kind === "routine" &&
        previous.quiet &&
        previous.title === title &&
        previous.routineId === routineId &&
        previous.manual === manual
      ) {
        rows[rows.length - 1] = {
          ...previous,
          id: groupKey === "last" ? message.id : previous.id,
          end: message.createdAt,
          count: previous.count + 1,
          ...(workers === undefined
            ? {}
            : { workers: mergeRoutineWorkers([...(previous.workers ?? []), ...workers]) }),
        };
      } else {
        rows.push({
          kind: "routine",
          id: message.id,
          title,
          manual,
          quiet,
          start: message.createdAt,
          end: message.createdAt,
          count: 1,
          reports,
          ...(routineId === undefined ? {} : { routineId }),
          ...(workers === undefined ? {} : { workers }),
        });
      }
      continue;
    }
    rows.push({
      kind: "message",
      message,
      timeBreak: startsChatBreak(messages[index - 1], message),
    });
  }
  return rows;
}

/** What a routine row says besides its title and time, such as "Nothing new ×3". */
export function botRoutineNote(row: BotChatRow): string | null {
  if (row.kind !== "routine") return null;
  if (!row.quiet) return row.manual ? "By hand" : null;
  const times = row.count === 1 ? "" : ` ×${row.count}`;
  return row.manual ? `By hand, nothing new${times}` : `Nothing new${times}`;
}

export function botFailureTime(
  start: string,
  end: string,
  formatDateTime: (iso: string) => string,
  formatTime: (iso: string) => string,
  dayOf: (epochMs: number) => string = localDay.format,
): string {
  const first = formatDateTime(start);
  const from = Date.parse(start);
  const until = Date.parse(end);
  if (from === until || !Number.isFinite(from) || !Number.isFinite(until)) return first;
  const sameDay = dayOf(from) === dayOf(until);
  if (sameDay && formatTime(start) === formatTime(end)) return first;
  return `${first}–${sameDay ? formatTime(end) : formatDateTime(end)}`;
}

let pendingCount = 0;

export function pendingBotMessage(
  text: string,
  attachments?: ReadonlyArray<ChatAttachment>,
): PendingBotMessage {
  pendingCount += 1;
  return {
    key: `pending:${pendingCount}`,
    text: text.trim(),
    createdAt: DateTime.formatIso(DateTime.nowUnsafe()),
    ...(attachments?.length ? { attachments } : {}),
    failed: false,
  };
}

/** The chat with the user's sent messages that a read has not carried yet. */
export function withPendingMessages(
  chat: ReadonlyArray<BotChatMessage>,
  pending: ReadonlyArray<PendingBotMessage>,
): ReadonlyArray<ShownBotMessage> {
  if (pending.length === 0) return chat;
  const carried = new Set(chat.map((message) => message.id));
  const waiting = pending.filter(
    (entry) => entry.failed || entry.messageId === undefined || !carried.has(entry.messageId),
  );
  if (waiting.length === 0) return chat;
  return [
    ...chat,
    ...waiting.map((entry) => ({
      id: entry.key,
      role: "user" as const,
      text: entry.text,
      ...(entry.attachments ? { attachments: entry.attachments } : {}),
      createdAt: entry.createdAt,
      turnRunId: null,
      pending: entry,
    })),
  ];
}

export interface BotHtmlRenderReference extends HtmlRenderReference {
  readonly widgetId?: string;
  readonly sandboxVersion?: number;
}
