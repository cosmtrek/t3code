/**
 * What bots keep that T3 does not: the bots themselves, each one's chat with the user, and the
 * turn it is running. Its own file, like the inbox's, so the main database carries no fork tables.
 */
import * as NodeSqlite from "node:sqlite";

import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type {
  BotChatEvent,
  BotHtmlRenderReference,
  ReorderBotsInput,
  RoutineWorkerRef,
} from "@t3tools/fork-client/bots";
import type { ThreadOrigin } from "@t3tools/fork-client/thread-origin";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { BotRejection } from "./errors.ts";
import type { PacketSections } from "./packet.ts";

const isBotRejection = Schema.is(BotRejection);

export interface Bot {
  readonly id: string;
  readonly name: string;
  readonly modelSelection: ModelSelection;
  readonly createdAt: string;
  /** Its work thread id, possibly reserved before the thread is launched. */
  readonly workThreadId: string | null;
  readonly memoryThreadId: string | null;
  readonly workProjectId: string | null;
  /** The local day of its last turn; a new day starts a fresh provider session. */
  readonly lastTurnDay: string | null;
  readonly staleNoticedDay: string | null;
  /** Turns started on `lastTurnDay`. */
  readonly turnsToday: number;
  readonly paused: boolean;
  readonly settings: BotSettings;
}

export type Permission = "allow" | "ask";

/** One connector instance, as this bot may use it. */
export interface ConnectorSettings {
  /** Off: the instance is no command of this bot's. */
  readonly enabled: boolean;
  /** Per write operation; one missing here asks. */
  readonly permissions: Readonly<Record<string, Permission>>;
  /** The connector kind's own settings, decoded by that kind. */
  readonly config: Readonly<Record<string, unknown>>;
}

const CONNECTOR_OFF: ConnectorSettings = { enabled: false, permissions: {}, config: {} };

export interface BotSettings {
  readonly turnsPerDay: number;
  /** Its work thread and the threads it starts; a provider without it gets the next narrower. */
  readonly runtimeMode: RuntimeMode;
  /** What threads it starts run on unless it names another; null is its own model. */
  readonly threadModel: ModelSelection | null;
  readonly memoryModel: ModelSelection | null;
  /** By connector instance id; one missing here is off. */
  readonly connectors: Readonly<Record<string, ConnectorSettings>>;
}

const DEFAULT_SETTINGS: BotSettings = {
  turnsPerDay: 200,
  runtimeMode: "auto",
  threadModel: null,
  memoryModel: null,
  connectors: {},
};

interface LegacyChannelSettings {
  readonly send?: Permission;
  readonly mentions?: boolean;
  readonly mentionsSince?: string | null;
}

/** Earlier builds stored one switch for chat, then per-channel settings. */
const toSettings = (value: string): BotSettings => {
  const parsed = JSON.parse(value) as Partial<BotSettings> & {
    readonly channelsEnabled?: boolean;
    readonly channels?: Readonly<Record<string, LegacyChannelSettings>>;
  };
  const connectors =
    parsed.connectors ??
    Object.fromEntries(
      Object.entries(parsed.channels ?? {}).map(([channelId, channel]) => {
        const enabled = parsed.channelsEnabled === true;
        const mentions = enabled && channel.mentions === true;
        return [
          channelId,
          {
            enabled,
            permissions: { send: channel.send ?? "ask" },
            config: {
              mentions,
              mentionsSince: mentions ? (channel.mentionsSince ?? null) : null,
            },
          } satisfies ConnectorSettings,
        ];
      }),
    );
  return {
    turnsPerDay: parsed.turnsPerDay ?? DEFAULT_SETTINGS.turnsPerDay,
    runtimeMode: parsed.runtimeMode ?? DEFAULT_SETTINGS.runtimeMode,
    threadModel: parsed.threadModel ?? null,
    memoryModel: parsed.memoryModel ?? null,
    connectors,
  };
};

export const connectorSettings = (settings: BotSettings, instanceId: string): ConnectorSettings =>
  settings.connectors[instanceId] ?? CONNECTOR_OFF;

/** `event`: a line the service writes about the bot, such as a routine it ran; never unread. */
export type ChatRole = "user" | "bot" | "error" | "event";

export interface ChatMessage {
  readonly id: string;
  readonly botId: string;
  readonly role: ChatRole;
  readonly text: string;
  readonly createdAt: string;
  readonly turnRunId: string | null;
  readonly turnAnswersUser?: boolean;
  readonly routineMessageId?: string | null;
  readonly event?: BotChatEvent;
  /** Pages its work thread showed with `html_render`, shown above the text. */
  readonly renders?: ReadonlyArray<BotHtmlRenderReference>;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
}

export type NewChatMessage = Omit<ChatMessage, "turnRunId"> &
  Partial<Pick<ChatMessage, "turnRunId">>;

export type WorkerUserMessage = Pick<ChatMessage, "id" | "text" | "attachments">;

export interface WorkerUserWords {
  readonly messages: ReadonlyArray<WorkerUserMessage>;
  readonly source?: "bot chat" | "in the thread";
}

type TimedWorkerUserMessage = WorkerUserMessage & Pick<ChatMessage, "createdAt">;

const workerUserMessage = ({
  id,
  text,
  createdAt,
  attachments,
}: ChatMessage): TimedWorkerUserMessage => ({
  id,
  text,
  createdAt,
  ...(attachments === undefined ? {} : { attachments }),
});

export interface Turn {
  readonly botId: string;
  readonly runId: string;
  readonly threadId: string;
  readonly startedAt: string;
  /** It took a message from the user, so it owes a reply. */
  readonly answersUser: boolean;
  /** It posted to the chat itself with `t3bot say`. */
  readonly said: boolean;
}

export type ItemStatus = "open" | "waiting" | "done";

export interface InboxFollowUp {
  readonly channelId: string;
  readonly delegationId: string;
  readonly conversationId: string;
  readonly anchorMessageId: string;
  readonly scope: "chain" | "range";
  readonly untilMessageId: string | null;
  readonly untilAt: string | null;
  readonly linkedThreadIds: ReadonlyArray<string>;
}

export const followUpKey = (followUp: Pick<InboxFollowUp, "channelId" | "delegationId">) =>
  `${followUp.channelId}:${followUp.delegationId}`;

export interface Item {
  readonly id: number;
  readonly title: string;
  readonly titlePending?: true;
  readonly status: ItemStatus;
  /** The next step, or what it waits on. */
  readonly note: string;
  readonly initialInstructions?: string;
  readonly updatedAt: string;
  readonly setAside: boolean;
  readonly followUp?: InboxFollowUp;
}

export interface LegacyMemoryRow {
  readonly id: number;
  readonly text: string;
}

export const MAX_ROUTINE_INTERVAL_MINUTES = 525_600;

const RoutineSchedule = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("daily"),
    time: Schema.String.check(Schema.isPattern(/^([01]?\d|2[0-3]):[0-5]\d$/)),
    weekdays: Schema.optionalKey(
      Schema.Array(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(7)),
      ),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("every"),
    minutes: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(MAX_ROUTINE_INTERVAL_MINUTES),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("cron"),
    expression: Schema.String.check(Schema.isPattern(/\S/)),
  }),
]);

export type RoutineSchedule = typeof RoutineSchedule.Type;

const decodeRoutineSchedule = Schema.decodeUnknownOption(Schema.fromJsonString(RoutineSchedule));

export interface Routine {
  readonly id: number;
  readonly botId: string;
  readonly title: string;
  readonly prompt: string;
  readonly schedule: RoutineSchedule;
  readonly nextDueAt: string | null;
}

export type FollowUp = "now" | "attention" | "routine";

export const TERMINAL_RUN_STATUSES = [
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
] as const;
const TERMINAL_STATUS_SET: ReadonlySet<string> = new Set(TERMINAL_RUN_STATUSES);
const ENDED_SQL = TERMINAL_RUN_STATUSES.map((status) => `'${status}'`).join(", ");
const isTerminalRunKey = (lastRunKey: string | null, runId: string) =>
  lastRunKey !== null &&
  lastRunKey.startsWith(`${runId}:`) &&
  TERMINAL_STATUS_SET.has(lastRunKey.slice(runId.length + 1));

export const HELD_RUN_SUFFIX = ":held";

export interface OwnedThread {
  readonly threadId: string;
  readonly botId: string;
  readonly projectId: string;
  readonly itemId: number | null;
  readonly routineId: number | null;
  readonly routineMessageId: string | null;
  readonly follow: FollowUp;
  readonly createdAt: string;
  /** The status of its latest run, as last seen. */
  readonly status: string;
  /** `<runId>:<status>` and the request id already reported, so nothing is reported twice. */
  readonly lastRunKey: string | null;
  readonly lastRequestId: string | null;
  /** Legacy handback state. */
  readonly takenOver: boolean;
  readonly handedBackAt: string | null;
  readonly heldUserInput: string | null;
  readonly heldSourceRunId: string | null;
  readonly heldRoutineFiring: number | null;
  readonly routineFailureRunId: string | null;
  readonly routineFailureFiring: number | null;
}

export function isRoutineFailureSuperseded(
  thread: OwnedThread,
  latestRunId: string | null,
  successfulFirings: ReadonlyMap<number, number>,
): boolean {
  return (
    thread.routineId !== null &&
    thread.routineFailureRunId === latestRunId &&
    thread.routineFailureFiring !== null &&
    (successfulFirings.get(thread.routineId) ?? 0) > thread.routineFailureFiring
  );
}

export type QuestionStatus = "open" | "approved" | "declined" | "expired";

/** An action the bot asked to take; approving runs exactly this tool call. */
export interface Question {
  readonly id: number;
  readonly botId: string;
  readonly text: string;
  readonly argv: ReadonlyArray<string>;
  readonly stdin: string;
  readonly status: QuestionStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly result: string | null;
  readonly canSettle: boolean;
  readonly conversationId?: string;
}

/** Something that happened, waiting for the bot's next turn. */
export interface QueuedEvent {
  readonly id: number;
  readonly botId: string;
  readonly text: string;
  /** Starts a turn on its own; otherwise it waits for one that something else starts. */
  readonly wakes: boolean;
  readonly routineMessageId: string | null;
  readonly routineId: number | null;
  readonly passiveRoutineId?: number | null;
  readonly createdAt: string;
}

interface RoutineFiring {
  readonly chat: NewChatMessage;
  readonly routineId: number;
}

/** Forward-only; each entry moves `user_version` up by one. */
const MIGRATIONS: ReadonlyArray<string> = [
  `CREATE TABLE bots (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     model_selection TEXT NOT NULL,
     created_at TEXT NOT NULL,
     work_thread_id TEXT,
     work_project_id TEXT
   );
   CREATE TABLE chat (
     id TEXT PRIMARY KEY,
     bot_id TEXT NOT NULL,
     seq INTEGER NOT NULL,
     role TEXT NOT NULL CHECK (role IN ('user', 'bot', 'error')),
     text TEXT NOT NULL,
     created_at TEXT NOT NULL,
     turn_run_id TEXT
   );
   CREATE UNIQUE INDEX chat_by_bot ON chat (bot_id, seq);
   CREATE TABLE turns (
     bot_id TEXT PRIMARY KEY,
     run_id TEXT NOT NULL,
     thread_id TEXT NOT NULL,
     started_at TEXT NOT NULL
   );`,
  `ALTER TABLE bots ADD COLUMN last_turn_day TEXT;
   ALTER TABLE turns ADD COLUMN answers_user INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE turns ADD COLUMN said INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE goals (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     bot_id TEXT NOT NULL,
     title TEXT NOT NULL,
     done INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE items (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     bot_id TEXT NOT NULL,
     goal_id INTEGER,
     title TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('open', 'waiting', 'done')),
     note TEXT NOT NULL DEFAULT '',
     updated_at TEXT NOT NULL,
     set_aside INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE memory (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     bot_id TEXT NOT NULL,
     text TEXT NOT NULL
   );
   CREATE TABLE routines (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     bot_id TEXT NOT NULL,
     title TEXT NOT NULL,
     prompt TEXT NOT NULL,
     schedule TEXT NOT NULL,
     next_due_at TEXT
   );
   CREATE TABLE threads (
     thread_id TEXT PRIMARY KEY,
     bot_id TEXT NOT NULL,
     project_id TEXT NOT NULL,
     item_id INTEGER,
     follow TEXT NOT NULL CHECK (follow IN ('now', 'attention', 'routine')),
     created_at TEXT NOT NULL
   );
   CREATE TABLE queue (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     bot_id TEXT NOT NULL,
     text TEXT NOT NULL,
     wakes INTEGER NOT NULL,
     created_at TEXT NOT NULL
   );`,
  `ALTER TABLE bots ADD COLUMN turns_today INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE bots ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE bots ADD COLUMN settings TEXT NOT NULL DEFAULT '{}';
   ALTER TABLE threads ADD COLUMN status TEXT NOT NULL DEFAULT 'running';
   ALTER TABLE threads ADD COLUMN last_run_key TEXT;
   ALTER TABLE threads ADD COLUMN last_request_id TEXT;
   ALTER TABLE threads ADD COLUMN taken_over INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE threads ADD COLUMN handed_back_at TEXT;
   CREATE TABLE questions (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     bot_id TEXT NOT NULL,
     text TEXT NOT NULL,
     action TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('open', 'approved', 'declined', 'expired')),
     created_at TEXT NOT NULL,
     expires_at TEXT NOT NULL,
     result TEXT
   );`,
  `ALTER TABLE bots ADD COLUMN budget_noticed_day TEXT;`,
  `ALTER TABLE bots ADD COLUMN seen_packet TEXT;`,
  `DROP TABLE goals;
   ALTER TABLE items DROP COLUMN goal_id;`,
  `CREATE TABLE mentions (
     channel_id TEXT NOT NULL,
     conversation_id TEXT NOT NULL,
     handled_through TEXT NOT NULL,
     pending_at TEXT,
     due_at TEXT,
     PRIMARY KEY (channel_id, conversation_id)
   );`,
  `ALTER TABLE bots ADD COLUMN seen_seq INTEGER NOT NULL DEFAULT 0;
   UPDATE bots SET seen_seq = (SELECT COALESCE(MAX(seq), 0) FROM chat WHERE chat.bot_id = bots.id);
   CREATE TABLE sent_messages (
     channel_id TEXT NOT NULL,
     message_id TEXT NOT NULL,
     bot_id TEXT NOT NULL,
     sent_at TEXT NOT NULL,
     PRIMARY KEY (channel_id, message_id)
   );`,
  `ALTER TABLE chat ADD COLUMN renders TEXT;`,
  `ALTER TABLE bots ADD COLUMN working_since TEXT;
   UPDATE bots SET working_since = (SELECT started_at FROM turns WHERE turns.bot_id = bots.id);`,
  `ALTER TABLE chat ADD COLUMN attachments TEXT;`,
  `CREATE TABLE chat_next (
     id TEXT PRIMARY KEY,
     bot_id TEXT NOT NULL,
     seq INTEGER NOT NULL,
     role TEXT NOT NULL CHECK (role IN ('user', 'bot', 'error', 'event')),
     text TEXT NOT NULL,
     created_at TEXT NOT NULL,
     turn_run_id TEXT,
     renders TEXT,
     attachments TEXT
   );
   INSERT INTO chat_next (id, bot_id, seq, role, text, created_at, turn_run_id, renders, attachments)
     SELECT id, bot_id, seq, role, text, created_at, turn_run_id, renders, attachments FROM chat;
   DROP TABLE chat;
   ALTER TABLE chat_next RENAME TO chat;
   CREATE UNIQUE INDEX chat_by_bot ON chat (bot_id, seq);`,
  `ALTER TABLE items ADD COLUMN follow_up TEXT;
   ALTER TABLE items ADD COLUMN follow_up_key TEXT;
   ALTER TABLE items ADD COLUMN follow_up_settled_at TEXT;
   CREATE UNIQUE INDEX items_open_follow_up ON items(follow_up_key)
     WHERE follow_up_key IS NOT NULL AND status != 'done';
   ALTER TABLE questions ADD COLUMN follow_up_key TEXT;
   ALTER TABLE questions ADD COLUMN draft_version TEXT;`,
  `ALTER TABLE chat ADD COLUMN event TEXT;
   ALTER TABLE queue ADD COLUMN routine_message_id TEXT;
   ALTER TABLE items ADD COLUMN initial_instructions TEXT;
   CREATE INDEX chat_run_roles ON chat (bot_id, turn_run_id, role);`,
  `ALTER TABLE queue ADD COLUMN taken_by TEXT;
   ALTER TABLE queue ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE threads ADD COLUMN first_user_words TEXT;`,
  `CREATE TABLE thread_user_words (
     thread_id TEXT NOT NULL REFERENCES threads(thread_id) ON DELETE CASCADE,
     message_id TEXT NOT NULL REFERENCES chat(id) ON DELETE CASCADE,
     PRIMARY KEY (thread_id, message_id)
   );
   CREATE INDEX thread_user_words_by_message ON thread_user_words(message_id);`,
  `ALTER TABLE threads ADD COLUMN routine_id INTEGER CHECK (routine_id IS NULL OR item_id IS NULL);
   ALTER TABLE items ADD COLUMN title_pending INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE bots ADD COLUMN sort_index INTEGER;`,
  `ALTER TABLE bots ADD COLUMN memory_thread_id TEXT;
   ALTER TABLE bots ADD COLUMN memory_done INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE bots ADD COLUMN memory_state TEXT NOT NULL DEFAULT '{}';
   CREATE TRIGGER bot_memory_item_done AFTER UPDATE OF status ON items
     WHEN OLD.status != 'done' AND NEW.status = 'done'
     BEGIN UPDATE bots SET memory_done = memory_done + 1 WHERE id = NEW.bot_id; END;
   CREATE TABLE memory_inputs (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
     kind TEXT NOT NULL CHECK (kind IN ('worker', 'flush')),
     source_id TEXT,
     text TEXT,
     UNIQUE (bot_id, source_id)
   );
   CREATE INDEX memory_inputs_by_bot ON memory_inputs (bot_id, id) WHERE text IS NOT NULL;
   CREATE TABLE memory_log (
     bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
     run_id TEXT NOT NULL,
     thread_id TEXT NOT NULL,
     file TEXT NOT NULL,
     operation TEXT NOT NULL,
     before_text TEXT,
     after_text TEXT,
     source TEXT NOT NULL,
     restored INTEGER NOT NULL,
     flagged INTEGER NOT NULL,
     at TEXT NOT NULL,
     PRIMARY KEY (bot_id, run_id, file)
   );`,
  "ALTER TABLE memory_log ADD COLUMN normalized INTEGER NOT NULL DEFAULT 0;",
  `DELETE FROM memory_inputs WHERE kind = 'flush' AND bot_id IN (
     SELECT id FROM bots WHERE json_extract(memory_state, '$.chatSeq') IS NULL
   );
   UPDATE memory_inputs SET text = NULL WHERE kind = 'worker' AND bot_id IN (
     SELECT id FROM bots WHERE json_extract(memory_state, '$.chatSeq') IS NULL
   );
   UPDATE bots SET memory_state = json_set(memory_state, '$.chatSeq',
     COALESCE((SELECT MAX(seq) FROM chat WHERE bot_id = bots.id), 0))
     WHERE json_extract(memory_state, '$.chatSeq') IS NULL;
   UPDATE bots SET memory_state = json_remove(memory_state, '$.lastCheck')
     WHERE json_type(memory_state, '$.lastCheck') IS NOT NULL;`,
  `ALTER TABLE questions ADD COLUMN can_settle INTEGER NOT NULL DEFAULT 0;
   UPDATE questions SET can_settle = 1 WHERE draft_version IS NOT NULL;
   UPDATE questions SET action = json_set(action, '$.conversationId', json_extract(action, '$.argv[2]'))
     WHERE draft_version IS NOT NULL;
   ALTER TABLE questions DROP COLUMN draft_version;
   ALTER TABLE questions DROP COLUMN follow_up_key;`,
  `ALTER TABLE chat ADD COLUMN routine_message_id TEXT;
   CREATE INDEX chat_routine_message ON chat (bot_id, routine_message_id)
     WHERE routine_message_id IS NOT NULL AND routine_message_id != '';
   ALTER TABLE threads ADD COLUMN routine_message_id TEXT;
   CREATE INDEX threads_routine_message ON threads (bot_id, routine_message_id)
     WHERE routine_message_id IS NOT NULL;
   ALTER TABLE queue ADD COLUMN routine_id INTEGER;
   ALTER TABLE queue ADD COLUMN originally_wakes INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE queue ADD COLUMN is_routine_trigger INTEGER NOT NULL DEFAULT 0;
   UPDATE queue
   SET originally_wakes = CASE WHEN wakes = 1 OR (attempts > 0 AND routine_message_id IS NULL) THEN 1 ELSE 0 END,
       is_routine_trigger = CASE WHEN routine_message_id IS NOT NULL THEN 1 ELSE 0 END;
   UPDATE queue
   SET routine_id = (
     SELECT r.id FROM routines r
     WHERE r.bot_id = queue.bot_id
       AND (
         queue.text LIKE 'Routine ' || r.id || ' "%'
         OR queue.text LIKE 'The user ran routine ' || r.id || ' "%'
       )
     LIMIT 1
   )
   WHERE routine_message_id IS NOT NULL AND routine_id IS NULL;
   CREATE INDEX queue_routine_message ON queue (bot_id, routine_message_id)
     WHERE routine_message_id IS NOT NULL;
   CREATE TABLE thread_routine_runs (
     thread_id TEXT NOT NULL REFERENCES threads(thread_id) ON DELETE CASCADE,
     run_id TEXT NOT NULL,
     routine_message_id TEXT,
     PRIMARY KEY (thread_id, run_id)
   );
   CREATE INDEX thread_routine_runs_by_message ON thread_routine_runs (routine_message_id)
     WHERE routine_message_id IS NOT NULL;`,
  `ALTER TABLE threads ADD COLUMN held_user_input TEXT;
   ALTER TABLE threads ADD COLUMN held_source_run_id TEXT;
   ALTER TABLE threads ADD COLUMN held_routine_firing INTEGER;
   ALTER TABLE threads ADD COLUMN routine_failure_run_id TEXT;
   ALTER TABLE threads ADD COLUMN routine_failure_firing INTEGER;
   ALTER TABLE routines ADD COLUMN last_success_firing INTEGER;
   UPDATE threads AS worker
   SET routine_failure_run_id = substr(worker.last_run_key, 1, length(worker.last_run_key) - 7),
       routine_failure_firing = firing.seq
   FROM chat AS firing
   WHERE worker.routine_id IS NOT NULL
     AND worker.routine_message_id = firing.id AND worker.bot_id = firing.bot_id
     AND length(worker.last_run_key) > 7 AND substr(worker.last_run_key, -7) = ':failed';
   CREATE TABLE thread_user_messages (
     thread_id TEXT NOT NULL REFERENCES threads(thread_id) ON DELETE CASCADE,
     message_id TEXT NOT NULL,
     PRIMARY KEY (thread_id, message_id)
   );
   CREATE TABLE thread_reported_runs (
     thread_id TEXT NOT NULL REFERENCES threads(thread_id) ON DELETE CASCADE,
     run_id TEXT NOT NULL,
     PRIMARY KEY (thread_id, run_id)
   );
   CREATE TABLE thread_routine_messages (
     thread_id TEXT NOT NULL REFERENCES threads(thread_id) ON DELETE CASCADE,
     message_id TEXT NOT NULL,
     firing INTEGER NOT NULL,
     PRIMARY KEY (thread_id, message_id)
   );`,
  `CREATE TABLE bot_renders (
    attachment_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    render_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    consumed_at TEXT
  );
  CREATE INDEX bot_renders_run ON bot_renders (bot_id, run_id, consumed_at, seq);
  CREATE INDEX bot_renders_bot ON bot_renders (bot_id);`,
  `ALTER TABLE bots ADD COLUMN stale_noticed_day TEXT;
   UPDATE bots SET stale_noticed_day = last_turn_day;`,
  `ALTER TABLE queue ADD COLUMN for_routine INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE queue ADD COLUMN passive_routine_id INTEGER;`,
];

/** Turns that may fail holding one event before it is dropped, so a poison event cannot loop. */
export const EVENT_ATTEMPTS = 3;

type Row = Record<string, NodeSqlite.SQLOutputValue>;

export type MemorySource = "daily" | "items" | "flush";

export interface MemoryRun {
  readonly id: string;
  readonly threadId: string;
  readonly projectId: string;
  readonly messageId: string;
  readonly startedAt: string;
  readonly providerRunId?: string;
  readonly chatSeq: number;
  readonly inputId: number;
  readonly done: number;
  readonly more?: boolean;
  readonly source: MemorySource;
  readonly daily?: string | null;
  readonly instructions: string;
  readonly validation?: { readonly failed: boolean; readonly changes: ReadonlyArray<MemoryChange> };
}

export interface MemoryState {
  readonly chatSeq?: number;
  readonly daily?: string;
  readonly dailyDigest?: string;
  readonly failures?: number;
  readonly retryAt?: number;
  readonly projectId?: string;
  readonly run?: MemoryRun | null;
  readonly pending?: boolean | null;
  readonly lastRun?: { readonly at: string; readonly changed: number; readonly failed: boolean };
}

interface MemoryAudit {
  readonly run: MemoryRun;
  readonly changes: ReadonlyArray<MemoryChange>;
  readonly at: string;
}

export interface MemoryChange {
  readonly file: string;
  readonly operation: "add" | "edit" | "delete";
  readonly before: string | null;
  readonly after: string | null;
  readonly restored: boolean;
  readonly flagged: boolean;
  readonly normalized?: boolean;
}

const text = (row: Row, key: string) => String(row[key]);
const nullableText = (row: Row, key: string) => (row[key] === null ? null : String(row[key]));

function toBot(row: Row): Bot {
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    modelSelection: JSON.parse(text(row, "model_selection")) as ModelSelection,
    createdAt: text(row, "created_at"),
    workThreadId: nullableText(row, "work_thread_id"),
    memoryThreadId: nullableText(row, "memory_thread_id"),
    workProjectId: nullableText(row, "work_project_id"),
    lastTurnDay: nullableText(row, "last_turn_day"),
    staleNoticedDay: nullableText(row, "stale_noticed_day"),
    turnsToday: Number(row.turns_today),
    paused: Number(row.paused) === 1,
    settings: toSettings(text(row, "settings")),
  };
}

function toChat(row: Row): ChatMessage {
  return {
    id: text(row, "id"),
    botId: text(row, "bot_id"),
    role: text(row, "role") as ChatRole,
    text: text(row, "text"),
    createdAt: text(row, "created_at"),
    turnRunId: nullableText(row, "turn_run_id"),
    ...(row.turn_answers_user === 1 ? { turnAnswersUser: true } : {}),
    ...(row.routine_message_id == null
      ? {}
      : { routineMessageId: text(row, "routine_message_id") || null }),
    ...(row.event == null ? {} : { event: JSON.parse(text(row, "event")) as BotChatEvent }),
    ...(row.renders === null || row.renders === undefined
      ? {}
      : { renders: JSON.parse(text(row, "renders")) as ReadonlyArray<BotHtmlRenderReference> }),
    ...(row.attachments === null || row.attachments === undefined
      ? {}
      : { attachments: JSON.parse(text(row, "attachments")) as ReadonlyArray<ChatAttachment> }),
  };
}

function toTurn(row: Row): Turn {
  return {
    botId: text(row, "bot_id"),
    runId: text(row, "run_id"),
    threadId: text(row, "thread_id"),
    startedAt: text(row, "started_at"),
    answersUser: Number(row.answers_user) === 1,
    said: Number(row.said) === 1,
  };
}

const toItem = (row: Row): Item => ({
  id: Number(row.id),
  title: text(row, "title"),
  ...(row.title_pending === 1 ? { titlePending: true } : {}),
  status: text(row, "status") as ItemStatus,
  note: text(row, "note"),
  ...(row.initial_instructions == null
    ? {}
    : { initialInstructions: text(row, "initial_instructions") }),
  updatedAt: text(row, "updated_at"),
  setAside: Number(row.set_aside) === 1,
  ...(row.follow_up == null
    ? {}
    : { followUp: JSON.parse(text(row, "follow_up")) as InboxFollowUp }),
});

const toRoutine = (row: Row): Routine => {
  const schedule = decodeRoutineSchedule(text(row, "schedule"));
  return {
    id: Number(row.id),
    botId: text(row, "bot_id"),
    title: text(row, "title"),
    prompt: text(row, "prompt"),
    schedule: Option.getOrElse(schedule, (): RoutineSchedule => ({ type: "cron", expression: "" })),
    nextDueAt: Option.isSome(schedule) ? nullableText(row, "next_due_at") : null,
  };
};

const THREAD_COLUMNS =
  "thread_id, bot_id, project_id, item_id, routine_id, routine_message_id, follow, created_at, status, last_run_key, last_request_id, taken_over, handed_back_at, held_user_input, held_source_run_id, held_routine_firing, routine_failure_run_id, routine_failure_firing";

const toThread = (row: Row): OwnedThread => ({
  threadId: text(row, "thread_id"),
  botId: text(row, "bot_id"),
  projectId: text(row, "project_id"),
  itemId: row.item_id === null ? null : Number(row.item_id),
  routineId: row.routine_id === null ? null : Number(row.routine_id),
  routineMessageId: nullableText(row, "routine_message_id"),
  follow: text(row, "follow") as FollowUp,
  createdAt: text(row, "created_at"),
  status: text(row, "status"),
  lastRunKey: nullableText(row, "last_run_key"),
  lastRequestId: nullableText(row, "last_request_id"),
  takenOver: Number(row.taken_over) === 1,
  handedBackAt: nullableText(row, "handed_back_at"),
  heldUserInput: nullableText(row, "held_user_input"),
  heldSourceRunId: nullableText(row, "held_source_run_id"),
  heldRoutineFiring: row.held_routine_firing === null ? null : Number(row.held_routine_firing),
  routineFailureRunId: nullableText(row, "routine_failure_run_id"),
  routineFailureFiring:
    row.routine_failure_firing === null ? null : Number(row.routine_failure_firing),
});

const toQuestion = (row: Row): Question => {
  const action = JSON.parse(text(row, "action")) as {
    argv: string[];
    stdin: string;
    conversationId?: string;
  };
  return {
    id: Number(row.id),
    botId: text(row, "bot_id"),
    text: text(row, "text"),
    argv: action.argv,
    stdin: action.stdin,
    status: text(row, "status") as QuestionStatus,
    createdAt: text(row, "created_at"),
    expiresAt: text(row, "expires_at"),
    result: nullableText(row, "result"),
    canSettle: Number(row.can_settle) === 1,
    ...(action.conversationId === undefined ? {} : { conversationId: action.conversationId }),
  };
};

const toQueued = (row: Row): QueuedEvent => ({
  id: Number(row.id),
  botId: text(row, "bot_id"),
  text: text(row, "text"),
  wakes: Number(row.wakes) === 1,
  routineMessageId: nullableText(row, "routine_message_id"),
  routineId: row.routine_id === null ? null : Number(row.routine_id),
  ...(row.for_routine === 1
    ? { passiveRoutineId: row.passive_routine_id === null ? null : Number(row.passive_routine_id) }
    : {}),
  createdAt: text(row, "created_at"),
});

const currentWorkerRef = (
  thread: OwnedThread,
  acceptedRunId: string | null = null,
): RoutineWorkerRef => {
  const key = thread.lastRunKey;
  const latestRunId = key === null ? null : key.slice(0, key.lastIndexOf(":"));
  return {
    threadId: thread.threadId,
    runId: acceptedRunId ?? latestRunId,
    status: acceptedRunId !== null && acceptedRunId !== latestRunId ? "queued" : thread.status,
    title: null,
    updatedAt: thread.createdAt,
  };
};

/** Per conversation: mentions of the user already given to a bot, and one waiting its delay. */
export interface MentionMark {
  readonly channelId: string;
  readonly conversationId: string;
  /** Mentions at or before this are handled. */
  readonly handledThrough: string;
  /** The newest mention seen and not yet handled; null when none waits. */
  readonly pendingAt: string | null;
  readonly dueAt: string | null;
}

const toMention = (row: Row): MentionMark => ({
  channelId: String(row.channel_id),
  conversationId: String(row.conversation_id),
  handledThrough: String(row.handled_through),
  pendingAt: nullableText(row, "pending_at"),
  dueAt: nullableText(row, "due_at"),
});

export class BotStoreError extends Schema.TaggedError<BotStoreError>()("BotStoreError", {
  operation: Schema.String,
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message() {
    return "The bot database operation failed.";
  }
}

export class BotStore extends Context.Service<
  BotStore,
  {
    readonly failMemoryBatch: (
      ...args: Parameters<BotDatabase["failMemoryBatch"]>
    ) => Effect.Effect<ReturnType<BotDatabase["failMemoryBatch"]>, BotStoreError>;
    readonly getMemoryState: (
      ...args: Parameters<BotDatabase["getMemoryState"]>
    ) => Effect.Effect<ReturnType<BotDatabase["getMemoryState"]>, BotStoreError>;
    readonly writeMemoryState: (
      ...args: Parameters<BotDatabase["writeMemoryState"]>
    ) => Effect.Effect<ReturnType<BotDatabase["writeMemoryState"]>, BotStoreError>;
    readonly addMemoryInput: (
      ...args: Parameters<BotDatabase["addMemoryInput"]>
    ) => Effect.Effect<ReturnType<BotDatabase["addMemoryInput"]>, BotStoreError>;
    readonly memoryBatch: (
      ...args: Parameters<BotDatabase["memoryBatch"]>
    ) => Effect.Effect<ReturnType<BotDatabase["memoryBatch"]>, BotStoreError>;
    readonly completeMemoryBatch: (
      ...args: Parameters<BotDatabase["completeMemoryBatch"]>
    ) => Effect.Effect<ReturnType<BotDatabase["completeMemoryBatch"]>, BotStoreError>;
    readonly listBots: (
      ...args: Parameters<BotDatabase["listBots"]>
    ) => Effect.Effect<ReturnType<BotDatabase["listBots"]>, BotStoreError>;
    readonly listBotSummaries: () => Effect.Effect<
      ReturnType<BotDatabase["listBotSummaries"]>,
      BotStoreError
    >;
    readonly reorderBots: (
      positions: ReorderBotsInput["positions"],
    ) => Effect.Effect<string | null, BotStoreError>;
    readonly getBotChatHeader: (
      id: string,
    ) => Effect.Effect<ReturnType<BotDatabase["getBotChatHeader"]>, BotStoreError>;
    readonly getBot: (
      ...args: Parameters<BotDatabase["getBot"]>
    ) => Effect.Effect<ReturnType<BotDatabase["getBot"]>, BotStoreError>;
    readonly createBot: (
      ...args: Parameters<BotDatabase["createBot"]>
    ) => Effect.Effect<ReturnType<BotDatabase["createBot"]>, BotStoreError>;
    readonly deleteBot: (
      ...args: Parameters<BotDatabase["deleteBot"]>
    ) => Effect.Effect<ReturnType<BotDatabase["deleteBot"]>, BotStoreError>;
    readonly countTurn: (
      ...args: Parameters<BotDatabase["countTurn"]>
    ) => Effect.Effect<ReturnType<BotDatabase["countTurn"]>, BotStoreError>;
    readonly noteBudgetSpent: (
      ...args: Parameters<BotDatabase["noteBudgetSpent"]>
    ) => Effect.Effect<ReturnType<BotDatabase["noteBudgetSpent"]>, BotStoreError>;
    readonly setProfile: (
      ...args: Parameters<BotDatabase["setProfile"]>
    ) => Effect.Effect<ReturnType<BotDatabase["setProfile"]>, BotStoreError>;
    readonly seenModel: (
      ...args: Parameters<BotDatabase["seenModel"]>
    ) => Effect.Effect<ReturnType<BotDatabase["seenModel"]>, BotStoreError>;
    readonly setPaused: (
      ...args: Parameters<BotDatabase["setPaused"]>
    ) => Effect.Effect<ReturnType<BotDatabase["setPaused"]>, BotStoreError>;
    readonly setSettings: (
      ...args: Parameters<BotDatabase["setSettings"]>
    ) => Effect.Effect<ReturnType<BotDatabase["setSettings"]>, BotStoreError>;
    readonly seenPacket: (
      ...args: Parameters<BotDatabase["seenPacket"]>
    ) => Effect.Effect<ReturnType<BotDatabase["seenPacket"]>, BotStoreError>;
    readonly setSeenPacket: (
      ...args: Parameters<BotDatabase["setSeenPacket"]>
    ) => Effect.Effect<ReturnType<BotDatabase["setSeenPacket"]>, BotStoreError>;
    readonly setWorkThread: (
      ...args: Parameters<BotDatabase["setWorkThread"]>
    ) => Effect.Effect<ReturnType<BotDatabase["setWorkThread"]>, BotStoreError>;
    readonly addChat: (
      ...args: Parameters<BotDatabase["addChat"]>
    ) => Effect.Effect<ReturnType<BotDatabase["addChat"]>, BotStoreError>;
    readonly hasChat: (
      ...args: Parameters<BotDatabase["hasChat"]>
    ) => Effect.Effect<ReturnType<BotDatabase["hasChat"]>, BotStoreError>;
    readonly turnPosted: (
      ...args: Parameters<BotDatabase["turnPosted"]>
    ) => Effect.Effect<ReturnType<BotDatabase["turnPosted"]>, BotStoreError>;
    readonly registerRenders: (
      ...args: Parameters<BotDatabase["registerRenders"]>
    ) => Effect.Effect<ReturnType<BotDatabase["registerRenders"]>, BotStoreError>;
    readonly pendingRenders: (
      ...args: Parameters<BotDatabase["pendingRenders"]>
    ) => Effect.Effect<ReturnType<BotDatabase["pendingRenders"]>, BotStoreError>;
    readonly say: (
      ...args: Parameters<BotDatabase["say"]>
    ) => Effect.Effect<ReturnType<BotDatabase["say"]>, BotStoreError>;
    readonly postedRenderIds: (
      ...args: Parameters<BotDatabase["postedRenderIds"]>
    ) => Effect.Effect<ReturnType<BotDatabase["postedRenderIds"]>, BotStoreError>;
    readonly recentChat: (
      ...args: Parameters<BotDatabase["recentChat"]>
    ) => Effect.Effect<ReturnType<BotDatabase["recentChat"]>, BotStoreError>;
    readonly chatPage: (
      ...args: Parameters<BotDatabase["chatPage"]>
    ) => Effect.Effect<ReturnType<BotDatabase["chatPage"]>, BotStoreError>;
    readonly chatPageAroundMessage: (
      ...args: Parameters<BotDatabase["chatPageAroundMessage"]>
    ) => Effect.Effect<ReturnType<BotDatabase["chatPageAroundMessage"]>, BotStoreError>;
    readonly cancelWaitingMessage: (
      botId: string,
      messageId: string,
    ) => Effect.Effect<boolean, BotStoreError>;
    readonly conversationThroughMessage: (
      ...args: Parameters<BotDatabase["conversationThroughMessage"]>
    ) => Effect.Effect<ReturnType<BotDatabase["conversationThroughMessage"]>, BotStoreError>;
    readonly routineReports: (
      ...args: Parameters<BotDatabase["routineReports"]>
    ) => Effect.Effect<ReturnType<BotDatabase["routineReports"]>, BotStoreError>;
    readonly recentConversation: (
      ...args: Parameters<BotDatabase["recentConversation"]>
    ) => Effect.Effect<ReturnType<BotDatabase["recentConversation"]>, BotStoreError>;
    readonly unseenCount: (
      ...args: Parameters<BotDatabase["unseenCount"]>
    ) => Effect.Effect<ReturnType<BotDatabase["unseenCount"]>, BotStoreError>;
    readonly markSeen: (
      ...args: Parameters<BotDatabase["markSeen"]>
    ) => Effect.Effect<ReturnType<BotDatabase["markSeen"]>, BotStoreError>;
    readonly waitingMessages: (
      ...args: Parameters<BotDatabase["waitingMessages"]>
    ) => Effect.Effect<ReturnType<BotDatabase["waitingMessages"]>, BotStoreError>;
    readonly waitingMessage: (
      botId: string,
      messageId: string,
    ) => Effect.Effect<ChatMessage | null, BotStoreError>;
    readonly turnUserWords: (
      ...args: Parameters<BotDatabase["turnUserWords"]>
    ) => Effect.Effect<ReturnType<BotDatabase["turnUserWords"]>, BotStoreError>;
    readonly getTurn: (
      ...args: Parameters<BotDatabase["getTurn"]>
    ) => Effect.Effect<ReturnType<BotDatabase["getTurn"]>, BotStoreError>;
    readonly listTurns: (
      ...args: Parameters<BotDatabase["listTurns"]>
    ) => Effect.Effect<ReturnType<BotDatabase["listTurns"]>, BotStoreError>;
    readonly rebindTurnRun: (
      botId: string,
      from: string,
      to: string,
    ) => Effect.Effect<boolean, BotStoreError>;
    readonly startTurn: (
      ...args: Parameters<BotDatabase["startTurn"]>
    ) => Effect.Effect<ReturnType<BotDatabase["startTurn"]>, BotStoreError>;
    readonly markAnswered: (
      ...args: Parameters<BotDatabase["markAnswered"]>
    ) => Effect.Effect<ReturnType<BotDatabase["markAnswered"]>, BotStoreError>;
    readonly markSaid: (
      ...args: Parameters<BotDatabase["markSaid"]>
    ) => Effect.Effect<ReturnType<BotDatabase["markSaid"]>, BotStoreError>;
    readonly turnRoutineMessageIdForRoutine: (
      ...args: Parameters<BotDatabase["turnRoutineMessageIdForRoutine"]>
    ) => Effect.Effect<ReturnType<BotDatabase["turnRoutineMessageIdForRoutine"]>, BotStoreError>;
    readonly turnReplyRoutineMessageId: (
      ...args: Parameters<BotDatabase["turnReplyRoutineMessageId"]>
    ) => Effect.Effect<ReturnType<BotDatabase["turnReplyRoutineMessageId"]>, BotStoreError>;
    readonly quietRoutineMessageIds: (
      ...args: Parameters<BotDatabase["quietRoutineMessageIds"]>
    ) => Effect.Effect<ReturnType<BotDatabase["quietRoutineMessageIds"]>, BotStoreError>;
    readonly endTurn: (
      ...args: Parameters<BotDatabase["endTurn"]>
    ) => Effect.Effect<ReturnType<BotDatabase["endTurn"]>, BotStoreError>;
    readonly workingSince: (
      ...args: Parameters<BotDatabase["workingSince"]>
    ) => Effect.Effect<ReturnType<BotDatabase["workingSince"]>, BotStoreError>;
    readonly assignFollowUp: (
      ...args: Parameters<BotDatabase["assignFollowUp"]>
    ) => Effect.Effect<ReturnType<BotDatabase["assignFollowUp"]>, BotStoreError>;
    readonly listFollowUps: (
      ...args: Parameters<BotDatabase["listFollowUps"]>
    ) => Effect.Effect<ReturnType<BotDatabase["listFollowUps"]>, BotStoreError>;
    readonly reconcileFollowUp: (
      ...args: Parameters<BotDatabase["reconcileFollowUp"]>
    ) => Effect.Effect<ReturnType<BotDatabase["reconcileFollowUp"]>, BotStoreError>;
    readonly listActiveItemIds: (
      ...args: Parameters<BotDatabase["listActiveItemIds"]>
    ) => Effect.Effect<ReturnType<BotDatabase["listActiveItemIds"]>, BotStoreError>;
    readonly listSuccessfulRoutineFirings: (
      ...args: Parameters<BotDatabase["listSuccessfulRoutineFirings"]>
    ) => Effect.Effect<ReturnType<BotDatabase["listSuccessfulRoutineFirings"]>, BotStoreError>;
    readonly observeUserMessage: (
      ...args: Parameters<BotDatabase["observeUserMessage"]>
    ) => Effect.Effect<ReturnType<BotDatabase["observeUserMessage"]>, BotStoreError>;
    readonly recordRoutineWorkerMessage: (
      ...args: Parameters<BotDatabase["recordRoutineWorkerMessage"]>
    ) => Effect.Effect<ReturnType<BotDatabase["recordRoutineWorkerMessage"]>, BotStoreError>;
    readonly routineWorkerFiring: (
      ...args: Parameters<BotDatabase["routineWorkerFiring"]>
    ) => Effect.Effect<ReturnType<BotDatabase["routineWorkerFiring"]>, BotStoreError>;
    readonly recordRoutineWorkerResult: (
      ...args: Parameters<BotDatabase["recordRoutineWorkerResult"]>
    ) => Effect.Effect<ReturnType<BotDatabase["recordRoutineWorkerResult"]>, BotStoreError>;
    readonly holdWorkerRun: (
      ...args: Parameters<BotDatabase["holdWorkerRun"]>
    ) => Effect.Effect<ReturnType<BotDatabase["holdWorkerRun"]>, BotStoreError>;
    readonly markWorkerRunReported: (
      ...args: Parameters<BotDatabase["markWorkerRunReported"]>
    ) => Effect.Effect<ReturnType<BotDatabase["markWorkerRunReported"]>, BotStoreError>;
    readonly workerRunWasReported: (
      ...args: Parameters<BotDatabase["workerRunWasReported"]>
    ) => Effect.Effect<ReturnType<BotDatabase["workerRunWasReported"]>, BotStoreError>;
    readonly listItems: (
      ...args: Parameters<BotDatabase["listItems"]>
    ) => Effect.Effect<ReturnType<BotDatabase["listItems"]>, BotStoreError>;
    readonly addItem: (
      ...args: Parameters<BotDatabase["addItem"]>
    ) => Effect.Effect<ReturnType<BotDatabase["addItem"]>, BotStoreError>;
    readonly updateItem: (
      ...args: Parameters<BotDatabase["updateItem"]>
    ) => Effect.Effect<ReturnType<BotDatabase["updateItem"]>, BotStoreError>;
    readonly setAsideStale: (
      ...args: Parameters<BotDatabase["setAsideStale"]>
    ) => Effect.Effect<ReturnType<BotDatabase["setAsideStale"]>, BotStoreError>;
    readonly listLegacyMemory: (
      ...args: Parameters<BotDatabase["listLegacyMemory"]>
    ) => Effect.Effect<ReturnType<BotDatabase["listLegacyMemory"]>, BotStoreError>;
    readonly clearLegacyMemory: (
      ...args: Parameters<BotDatabase["clearLegacyMemory"]>
    ) => Effect.Effect<ReturnType<BotDatabase["clearLegacyMemory"]>, BotStoreError>;
    readonly listRoutineWorkerCandidates: (
      ...args: Parameters<BotDatabase["listRoutineWorkerCandidates"]>
    ) => Effect.Effect<ReturnType<BotDatabase["listRoutineWorkerCandidates"]>, BotStoreError>;
    readonly listRoutines: (
      ...args: Parameters<BotDatabase["listRoutines"]>
    ) => Effect.Effect<ReturnType<BotDatabase["listRoutines"]>, BotStoreError>;
    readonly addRoutine: (
      ...args: Parameters<BotDatabase["addRoutine"]>
    ) => Effect.Effect<ReturnType<BotDatabase["addRoutine"]>, BotStoreError>;
    readonly updateRoutine: (
      ...args: Parameters<BotDatabase["updateRoutine"]>
    ) => Effect.Effect<ReturnType<BotDatabase["updateRoutine"]>, BotStoreError>;
    readonly removeRoutine: (
      ...args: Parameters<BotDatabase["removeRoutine"]>
    ) => Effect.Effect<ReturnType<BotDatabase["removeRoutine"]>, BotStoreError>;
    readonly listThreads: (
      ...args: Parameters<BotDatabase["listThreads"]>
    ) => Effect.Effect<ReturnType<BotDatabase["listThreads"]>, BotStoreError>;
    readonly findOriginByThreadId: (
      ...args: Parameters<BotDatabase["findOriginByThreadId"]>
    ) => Effect.Effect<ReturnType<BotDatabase["findOriginByThreadId"]>, BotStoreError>;
    readonly getThread: (
      ...args: Parameters<BotDatabase["getThread"]>
    ) => Effect.Effect<ReturnType<BotDatabase["getThread"]>, BotStoreError>;
    readonly updateThread: (
      ...args: Parameters<BotDatabase["updateThread"]>
    ) => Effect.Effect<ReturnType<BotDatabase["updateThread"]>, BotStoreError>;
    readonly recordRoutineSend: (
      ...args: Parameters<BotDatabase["recordRoutineSend"]>
    ) => Effect.Effect<ReturnType<BotDatabase["recordRoutineSend"]>, BotStoreError>;
    readonly resolveThreadRunRoutine: (
      ...args: Parameters<BotDatabase["resolveThreadRunRoutine"]>
    ) => Effect.Effect<ReturnType<BotDatabase["resolveThreadRunRoutine"]>, BotStoreError>;
    readonly firstUserWords: (
      ...args: Parameters<BotDatabase["firstUserWords"]>
    ) => Effect.Effect<ReturnType<BotDatabase["firstUserWords"]>, BotStoreError>;
    readonly forwardedUserWords: (
      ...args: Parameters<BotDatabase["forwardedUserWords"]>
    ) => Effect.Effect<ReturnType<BotDatabase["forwardedUserWords"]>, BotStoreError>;
    readonly recordForwardedUserWords: (
      ...args: Parameters<BotDatabase["recordForwardedUserWords"]>
    ) => Effect.Effect<ReturnType<BotDatabase["recordForwardedUserWords"]>, BotStoreError>;
    readonly addThread: (
      ...args: Parameters<BotDatabase["addThread"]>
    ) => Effect.Effect<ReturnType<BotDatabase["addThread"]>, BotStoreError | BotRejection>;
    readonly removeThread: (
      ...args: Parameters<BotDatabase["removeThread"]>
    ) => Effect.Effect<ReturnType<BotDatabase["removeThread"]>, BotStoreError>;
    readonly enqueueDueRoutine: (
      ...args: Parameters<BotDatabase["enqueueDueRoutine"]>
    ) => Effect.Effect<ReturnType<BotDatabase["enqueueDueRoutine"]>, BotStoreError>;
    readonly enqueue: (
      ...args: Parameters<BotDatabase["enqueue"]>
    ) => Effect.Effect<ReturnType<BotDatabase["enqueue"]>, BotStoreError>;
    readonly queued: (
      ...args: Parameters<BotDatabase["queued"]>
    ) => Effect.Effect<ReturnType<BotDatabase["queued"]>, BotStoreError>;
    readonly addQuestion: (
      ...args: Parameters<BotDatabase["addQuestion"]>
    ) => Effect.Effect<ReturnType<BotDatabase["addQuestion"]>, BotStoreError>;
    readonly openQuestions: (
      ...args: Parameters<BotDatabase["openQuestions"]>
    ) => Effect.Effect<ReturnType<BotDatabase["openQuestions"]>, BotStoreError>;
    readonly answerQuestion: (
      ...args: Parameters<BotDatabase["answerQuestion"]>
    ) => Effect.Effect<ReturnType<BotDatabase["answerQuestion"]>, BotStoreError>;
    readonly setQuestionResult: (
      ...args: Parameters<BotDatabase["setQuestionResult"]>
    ) => Effect.Effect<ReturnType<BotDatabase["setQuestionResult"]>, BotStoreError>;
    readonly expireQuestions: (
      ...args: Parameters<BotDatabase["expireQuestions"]>
    ) => Effect.Effect<ReturnType<BotDatabase["expireQuestions"]>, BotStoreError>;
    readonly recordSent: (
      ...args: Parameters<BotDatabase["recordSent"]>
    ) => Effect.Effect<ReturnType<BotDatabase["recordSent"]>, BotStoreError>;
    readonly sentByBots: (
      ...args: Parameters<BotDatabase["sentByBots"]>
    ) => Effect.Effect<ReturnType<BotDatabase["sentByBots"]>, BotStoreError>;
    readonly listMentions: (
      ...args: Parameters<BotDatabase["listMentions"]>
    ) => Effect.Effect<ReturnType<BotDatabase["listMentions"]>, BotStoreError>;
    readonly dueMentions: (
      ...args: Parameters<BotDatabase["dueMentions"]>
    ) => Effect.Effect<ReturnType<BotDatabase["dueMentions"]>, BotStoreError>;
    readonly markMentionPending: (
      ...args: Parameters<BotDatabase["markMentionPending"]>
    ) => Effect.Effect<ReturnType<BotDatabase["markMentionPending"]>, BotStoreError>;
    readonly delayMention: (
      ...args: Parameters<BotDatabase["delayMention"]>
    ) => Effect.Effect<ReturnType<BotDatabase["delayMention"]>, BotStoreError>;
    readonly markMentionHandled: (
      ...args: Parameters<BotDatabase["markMentionHandled"]>
    ) => Effect.Effect<ReturnType<BotDatabase["markMentionHandled"]>, BotStoreError>;
    readonly close: () => Effect.Effect<void, BotStoreError>;
  }
>()("t3/fork/bot/store/BotStore") {}

const legacyNeutralEnd = `c.role = 'error' AND c.event IS NULL AND c.text IN (
  'The turn ended: cancelled.', 'The turn ended: interrupted.', 'The turn ended: rolled back.'
)`;

class BotDatabase {
  private readonly db: NodeSqlite.DatabaseSync;
  constructor(db: NodeSqlite.DatabaseSync) {
    this.db = db;
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.db.function("is_later_mention_time", { deterministic: true }, (candidate, current) => {
      const candidateMs = Date.parse(String(candidate));
      const currentMs = Date.parse(String(current));
      return Number(
        !Number.isNaN(candidateMs) && (Number.isNaN(currentMs) || candidateMs > currentMs),
      );
    });
    this.migrate();
  }

  private migrate() {
    const version = Number(
      (this.db.prepare("PRAGMA user_version").get() as Row | undefined)?.user_version ?? 0,
    );
    if (version > MIGRATIONS.length) {
      throw new Error(
        `bots.sqlite is at version ${version}, newer than this build knows (${MIGRATIONS.length}).`,
      );
    }
    for (let index = version; index < MIGRATIONS.length; index++) {
      this.transaction(() => {
        this.db.exec(MIGRATIONS[index]!);
        this.db.exec(`PRAGMA user_version = ${index + 1}`);
      });
    }
  }

  private transaction<A>(run: () => A): A {
    this.db.exec("BEGIN");
    try {
      const result = run();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getMemoryState(botId: string) {
    const row = this.db
      .prepare(
        `SELECT memory_done, memory_state, memory_thread_id, EXISTS(
         SELECT 1 FROM memory_inputs WHERE bot_id = bots.id AND kind = 'flush' AND text IS NOT NULL
       ) AS flush FROM bots WHERE id = ?`,
      )
      .get(botId);
    if (!row) return null;
    return {
      done: Number(row.memory_done),
      flush: Boolean(row.flush),
      threadId: nullableText(row, "memory_thread_id"),
      state: JSON.parse(String(row.memory_state)) as MemoryState,
    };
  }

  writeMemoryState(botId: string, patch: MemoryState, threadId?: string) {
    this.db
      .prepare(
        `UPDATE bots SET memory_state = json_patch(memory_state, ?),
         memory_thread_id = COALESCE(?, memory_thread_id) WHERE id = ?`,
      )
      .run(JSON.stringify(patch), threadId ?? null, botId);
  }

  addMemoryInput(
    botId: string,
    kind: "worker" | "flush",
    body: string,
    sourceId: string | null = null,
  ) {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO memory_inputs (bot_id, kind, source_id, text)
       SELECT id, ?, ?, ? FROM bots WHERE id = ?`,
      )
      .run(kind, sourceId, body, botId);
  }

  memoryBatch(botId: string, after: number) {
    // This fits a flush at the CLI's 20,000-character limit, including UTF-8 text and labels.
    const budget = 64 * 1024;
    const labelBytes = 32;
    let remaining = budget;
    let more = false;
    const take = <A extends { text: string }>(rows: Iterable<Row>, decode: (row: Row) => A) => {
      const selected: A[] = [];
      for (const row of rows) {
        const entry = decode(row);
        const bytes = Buffer.byteLength(entry.text) + labelBytes;
        if (bytes <= remaining) {
          selected.push(entry);
          remaining -= bytes;
          continue;
        }
        if (remaining === budget) {
          const suffix = "\n[Truncated for memory]";
          const prefix = new Uint8Array(remaining - labelBytes - Buffer.byteLength(suffix));
          const { read } = new TextEncoder().encodeInto(entry.text, prefix);
          selected.push({ ...entry, text: entry.text.slice(0, read) + suffix });
          remaining = 0;
          continue;
        }
        more = true;
        break;
      }
      return selected;
    };
    const inputs = take(
      this.db
        .prepare(
          "SELECT id, kind, text FROM memory_inputs WHERE bot_id = ? AND text IS NOT NULL ORDER BY id",
        )
        .iterate(botId),
      (row) => ({ id: Number(row.id), kind: text(row, "kind"), text: text(row, "text") }),
    );
    const chat = take(
      this.db
        .prepare(
          "SELECT seq, role, text FROM chat WHERE bot_id = ? AND seq > ? AND role IN ('user', 'bot') ORDER BY seq",
        )
        .iterate(botId, after),
      (row) => ({ seq: Number(row.seq), role: text(row, "role"), text: text(row, "text") }),
    );
    return { chat, inputs, more };
  }

  completeMemoryBatch(
    botId: string,
    batch: Pick<MemoryRun, "chatSeq" | "inputId" | "done" | "daily" | "more">,
    patch: MemoryState,
    audit?: MemoryAudit,
  ) {
    this.transaction(() => {
      this.db
        .prepare("UPDATE bots SET memory_done = MAX(0, memory_done - ?) WHERE id = ?")
        .run(batch.done, botId);
      this.db
        .prepare("DELETE FROM memory_inputs WHERE bot_id = ? AND id <= ? AND kind = 'flush'")
        .run(botId, batch.inputId);
      this.db
        .prepare(
          "UPDATE memory_inputs SET text = NULL WHERE bot_id = ? AND id <= ? AND kind = 'worker' AND text IS NOT NULL",
        )
        .run(botId, batch.inputId);
      this.writeMemoryState(botId, {
        chatSeq: Math.max(batch.chatSeq, this.getMemoryState(botId)?.state.chatSeq ?? 0),
        pending: batch.more ? true : null,
        ...(batch.daily == null ? {} : { daily: batch.daily }),
        ...patch,
      });
      if (audit) this.logMemoryChanges(botId, audit);
    });
  }

  failMemoryBatch(botId: string, patch: MemoryState, audit: MemoryAudit) {
    this.transaction(() => {
      this.writeMemoryState(botId, patch);
      this.logMemoryChanges(botId, audit);
    });
  }

  private logMemoryChanges(botId: string, audit: MemoryAudit) {
    const insert = this.db.prepare(
      `INSERT INTO memory_log
           (bot_id, run_id, thread_id, file, operation, before_text, after_text, source, restored, flagged, at, normalized)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const change of audit.changes) {
      insert.run(
        botId,
        audit.run.providerRunId ?? audit.run.id,
        audit.run.threadId,
        change.file,
        change.operation,
        change.before,
        change.after,
        audit.run.source,
        Number(change.restored),
        Number(change.flagged),
        audit.at,
        Number(change.normalized === true && !change.restored),
      );
    }
  }

  listBots(): ReadonlyArray<Bot> {
    return (
      this.db
        .prepare("SELECT * FROM bots ORDER BY sort_index NULLS LAST, created_at")
        .all() as Row[]
    ).map(toBot);
  }

  listBotSummaries() {
    const rows = this.db
      .prepare(
        `SELECT last.*, b.id AS summary_id, b.name, b.model_selection, b.paused,
                b.working_since, b.work_thread_id, b.work_project_id, b.sort_index,
                b.memory_thread_id,
                COALESCE(q.total, 0) AS questions,
                (SELECT COUNT(*) FROM chat c
                  WHERE c.bot_id = b.id AND c.seq > b.seen_seq AND c.role IN ('bot', 'error') AND NOT (${legacyNeutralEnd})) AS unread
           FROM bots b
           LEFT JOIN chat last ON last.id = (SELECT c.id FROM chat c
             WHERE c.bot_id = b.id AND c.role != 'event' AND NOT (${legacyNeutralEnd}) ORDER BY c.seq DESC LIMIT 1)
           LEFT JOIN (SELECT bot_id, COUNT(*) AS total FROM questions
             WHERE status = 'open' GROUP BY bot_id) q ON q.bot_id = b.id
          ORDER BY b.sort_index NULLS LAST, b.created_at`,
      )
      .all() as Row[];
    return rows.map((row) => ({
      id: text(row, "summary_id"),
      name: text(row, "name"),
      sortIndex: row.sort_index === null ? null : Number(row.sort_index),
      modelSelection: JSON.parse(text(row, "model_selection")) as ModelSelection,
      paused: Number(row.paused) === 1,
      working: nullableText(row, "working_since") !== null,
      workThreadId: row.work_project_id === null ? null : nullableText(row, "work_thread_id"),
      memoryThreadId: nullableText(row, "memory_thread_id"),
      questions: Number(row.questions),
      unread: Number(row.unread),
      last: row.id === null ? null : toChat(row),
    }));
  }

  reorderBots(positions: ReorderBotsInput["positions"]) {
    const update = this.db.prepare(
      "UPDATE bots SET sort_index = ? WHERE id = ? AND sort_index IS NOT ?",
    );
    return this.transaction(() => {
      let changedBotId: string | null = null;
      for (const { botId, index } of positions) {
        if (update.run(index, botId, index).changes > 0) changedBotId ??= botId;
      }
      return changedBotId;
    });
  }

  getBot(id: string): Bot | null {
    const row = this.db.prepare("SELECT * FROM bots WHERE id = ?").get(id) as Row | undefined;
    return row ? toBot(row) : null;
  }

  getBotChatHeader(id: string) {
    const row = this.db
      .prepare(
        `SELECT name, model_selection, paused, work_thread_id, work_project_id, working_since
           FROM bots WHERE id = ?`,
      )
      .get(id) as Row | undefined;
    if (row === undefined) return null;
    return {
      bot: {
        id,
        name: text(row, "name"),
        modelSelection: JSON.parse(text(row, "model_selection")) as ModelSelection,
        paused: Number(row.paused) === 1,
        workThreadId: row.work_project_id === null ? null : nullableText(row, "work_thread_id"),
      },
      workingSince: nullableText(row, "working_since"),
    };
  }

  createBot(
    bot: Pick<Bot, "id" | "name" | "modelSelection" | "createdAt">,
    runtimeMode: RuntimeMode,
    firstMessage?: Pick<ChatMessage, "id" | "text">,
  ) {
    this.transaction(() => {
      this.db
        .prepare(
          "INSERT INTO bots (id, name, model_selection, created_at, settings) VALUES (?, ?, ?, ?, ?)",
        )
        .run(
          bot.id,
          bot.name,
          JSON.stringify(bot.modelSelection),
          bot.createdAt,
          JSON.stringify({ runtimeMode }),
        );
      if (firstMessage !== undefined) {
        this.addChat({ ...firstMessage, botId: bot.id, role: "user", createdAt: bot.createdAt });
      }
    });
  }

  deleteBot(id: string) {
    return this.transaction(() => {
      const renders = this.deleteRenders(id);
      this.db
        .prepare(
          "DELETE FROM thread_routine_runs WHERE thread_id IN (SELECT thread_id FROM threads WHERE bot_id = ?)",
        )
        .run(id);
      for (const table of [
        "chat",
        "turns",
        "items",
        "memory",
        "memory_inputs",
        "memory_log",
        "routines",
        "threads",
        "queue",
        "questions",
      ]) {
        this.db.prepare(`DELETE FROM ${table} WHERE bot_id = ?`).run(id);
      }
      this.db.prepare("DELETE FROM bots WHERE id = ?").run(id);
      return renders;
    });
  }

  /** Counts a turn on `day`, starting the count over on a new day. */
  countTurn(id: string, day: string, noticeStale: boolean) {
    this.db
      .prepare(
        `UPDATE bots SET
           turns_today = CASE WHEN last_turn_day = ?1 THEN turns_today + 1 ELSE 1 END,
           last_turn_day = ?1,
           stale_noticed_day = CASE WHEN ?2 THEN ?1 ELSE stale_noticed_day END
         WHERE id = ?3`,
      )
      .run(day, noticeStale ? 1 : 0, id);
  }

  /** Claims the day's one over-budget notice; false when it already went out that day. */
  noteBudgetSpent(id: string, day: string): boolean {
    return (
      Number(
        this.db
          .prepare(
            "UPDATE bots SET budget_noticed_day = ? WHERE id = ? AND budget_noticed_day IS NOT ?",
          )
          .run(day, id, day).changes,
      ) > 0
    );
  }

  setProfile(id: string, name: string, modelSelection: ModelSelection) {
    this.db
      .prepare("UPDATE bots SET name = ?, model_selection = ? WHERE id = ?")
      .run(name, JSON.stringify(modelSelection), id);
  }

  /** The model the work thread's provider session last ran on; null before its first turn. */
  seenModel(id: string): ModelSelection | null {
    const row = this.db.prepare("SELECT seen_packet FROM bots WHERE id = ?").get(id);
    const stored = row === undefined ? null : nullableText(row, "seen_packet");
    if (stored === null) return null;
    return JSON.parse((JSON.parse(stored) as { model: string }).model) as ModelSelection;
  }

  setPaused(id: string, paused: boolean) {
    this.db.prepare("UPDATE bots SET paused = ? WHERE id = ?").run(paused ? 1 : 0, id);
  }

  /** A new budget may run out again the same day, so its notice can go out again. */
  setSettings(id: string, settings: BotSettings) {
    this.db
      .prepare("UPDATE bots SET settings = ?, budget_noticed_day = NULL WHERE id = ?")
      .run(JSON.stringify(settings), id);
  }

  /**
   * The packet sections the work thread's provider session has seen; null when none were stored
   * or they went to another model, which may mean another session.
   */
  seenPacket(id: string, model: ModelSelection): Partial<PacketSections> | null {
    const row = this.db.prepare("SELECT seen_packet FROM bots WHERE id = ?").get(id);
    const stored = row === undefined ? null : nullableText(row, "seen_packet");
    if (stored === null) return null;
    const seen = JSON.parse(stored) as { model: string; sections: Partial<PacketSections> };
    return seen.model === JSON.stringify(model) ? seen.sections : null;
  }

  /** Null when the session may not hold them, so the next turn sends everything again. */
  setSeenPacket(id: string, seen: { model: ModelSelection; sections: PacketSections } | null) {
    this.db
      .prepare("UPDATE bots SET seen_packet = ? WHERE id = ?")
      .run(
        seen === null
          ? null
          : JSON.stringify({ model: JSON.stringify(seen.model), sections: seen.sections }),
        id,
      );
  }

  setWorkThread(id: string, threadId: string, projectId: string | null) {
    this.db
      .prepare("UPDATE bots SET work_thread_id = ?, work_project_id = ? WHERE id = ?")
      .run(threadId, projectId, id);
  }

  addChat(message: NewChatMessage, ifAbsent = false) {
    const result = this.db
      .prepare(
        `INSERT INTO chat (id, bot_id, seq, role, text, created_at, renders, attachments, turn_run_id, routine_message_id, event)
         VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM chat WHERE bot_id = ?), ?, ?, ?, ?, ?, ?, ?, ?)
         ${ifAbsent ? "ON CONFLICT(id) DO NOTHING" : ""}`,
      )
      .run(
        message.id,
        message.botId,
        message.botId,
        message.role,
        message.text,
        message.createdAt,
        message.renders === undefined || message.renders.length === 0
          ? null
          : JSON.stringify(message.renders),
        message.attachments === undefined || message.attachments.length === 0
          ? null
          : JSON.stringify(message.attachments),
        message.turnRunId ?? null,
        message.routineMessageId === undefined ? null : (message.routineMessageId ?? ""),
        message.event === undefined ? null : JSON.stringify(message.event),
      );
    return Number(result.changes) > 0;
  }

  registerRenders(
    botId: string,
    runId: string,
    renders: ReadonlyArray<BotHtmlRenderReference>,
    at: string,
  ) {
    this.transaction(() => {
      const insert = this.db.prepare(
        `INSERT INTO bot_renders (attachment_id, bot_id, run_id, seq, render_json, created_at)
         VALUES (?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM bot_renders WHERE bot_id = ? AND run_id = ?), ?, ?)`,
      );
      for (const render of renders)
        insert.run(render.attachmentId, botId, runId, botId, runId, JSON.stringify(render), at);
    });
  }

  pendingRenders(botId: string, runId: string): ReadonlyArray<BotHtmlRenderReference> {
    const rows = this.db
      .prepare(
        "SELECT render_json FROM bot_renders WHERE bot_id = ? AND run_id = ? AND consumed_at IS NULL ORDER BY seq",
      )
      .all(botId, runId) as Row[];
    return rows.map((row) => JSON.parse(text(row, "render_json")) as BotHtmlRenderReference);
  }

  private deleteRenders(botId: string, runId?: string) {
    const rows = (
      runId === undefined
        ? this.db
            .prepare("DELETE FROM bot_renders WHERE bot_id = ? RETURNING attachment_id")
            .all(botId)
        : this.db
            .prepare(
              "DELETE FROM bot_renders WHERE bot_id = ? AND run_id = ? AND consumed_at IS NULL RETURNING attachment_id",
            )
            .all(botId, runId)
    ) as Row[];
    return rows.map((row) => text(row, "attachment_id"));
  }

  private postTurnMessages(
    botId: string,
    runId: string,
    posts: ReadonlyArray<NewChatMessage>,
    at: string,
  ) {
    const consume = this.db.prepare(
      "UPDATE bot_renders SET consumed_at = ? WHERE bot_id = ? AND run_id = ? AND attachment_id = ? AND consumed_at IS NULL",
    );
    for (const post of posts) {
      this.addChat({ ...post, turnRunId: runId });
      for (const page of post.renders ?? []) consume.run(at, botId, runId, page.attachmentId);
    }
  }

  say(botId: string, runId: string | undefined, posts: ReadonlyArray<NewChatMessage>, at: string) {
    this.transaction(() => {
      if (runId === undefined) {
        for (const post of posts) this.addChat(post);
      } else {
        this.postTurnMessages(botId, runId, posts, at);
      }
      this.markSaid(botId);
    });
  }

  hasChat(id: string): boolean {
    return this.db.prepare("SELECT 1 FROM chat WHERE id = ?").get(id) !== undefined;
  }

  /** The turn already posted exactly this text, as when it said its reply before ending. */
  turnPosted(botId: string, runId: string, value: string): boolean {
    return (
      this.db
        .prepare(
          "SELECT 1 FROM chat WHERE bot_id = ? AND turn_run_id = ? AND role = 'bot' AND trim(text) = ?",
        )
        .get(botId, runId, value.trim()) !== undefined
    );
  }

  /** The pages already posted since `since`, by attachment id. */
  postedRenderIds(botId: string, since: string): ReadonlySet<string> {
    const rows = this.db
      .prepare(
        "SELECT renders FROM chat WHERE bot_id = ? AND created_at >= ? AND renders IS NOT NULL",
      )
      .all(botId, since) as Row[];
    return new Set(
      rows.flatMap((row) =>
        (JSON.parse(text(row, "renders")) as ReadonlyArray<BotHtmlRenderReference>).map(
          (render) => render.attachmentId,
        ),
      ),
    );
  }

  /** The latest `limit` messages, oldest first. */
  recentChat(botId: string, limit: number): ReadonlyArray<ChatMessage> {
    return (
      this.db
        .prepare("SELECT * FROM chat WHERE bot_id = ? ORDER BY seq DESC LIMIT ?")
        .all(botId, limit) as Row[]
    )
      .map(toChat)
      .toReversed();
  }

  private projectChatRow(row: Row) {
    const message = { ...toChat(row), seq: Number(row.seq) };
    if (message.event?.kind !== "routine") return message;

    const accepted = this.db
      .prepare(
        `SELECT w.*, r.run_id AS accepted_run_id
         FROM thread_routine_runs r JOIN threads w ON w.thread_id = r.thread_id
         WHERE r.routine_message_id = ? AND w.bot_id = ? AND w.routine_id IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM thread_reported_runs reported
             WHERE reported.thread_id = r.thread_id AND reported.run_id = r.run_id
           )
         ORDER BY r.rowid`,
      )
      .all(message.id, message.botId);
    const current = this.db
      .prepare(
        `SELECT w.* FROM threads w WHERE w.bot_id = ? AND w.routine_message_id = ?
           AND w.routine_id IS NOT NULL AND w.status NOT IN (${ENDED_SQL})
           AND EXISTS (
             SELECT 1 FROM thread_routine_messages m WHERE m.thread_id = w.thread_id AND m.firing = ?
           )`,
      )
      .all(message.botId, message.id, message.seq);
    const held = this.db
      .prepare(
        `SELECT * FROM threads WHERE bot_id = ? AND held_routine_firing = ?
           AND held_source_run_id IS NOT NULL`,
      )
      .all(message.botId, message.seq);
    const workers = new Map(message.event.workers?.map((worker) => [worker.threadId, worker]));
    for (const row of current) {
      const worker = currentWorkerRef(toThread(row));
      if (!workers.has(worker.threadId)) workers.set(worker.threadId, worker);
    }
    for (const row of held) {
      const worker = {
        ...currentWorkerRef(toThread(row), text(row, "held_source_run_id")),
        status: "running",
      };
      if (workers.get(worker.threadId)?.runId !== worker.runId) {
        workers.set(worker.threadId, worker);
      }
    }
    for (const row of accepted) {
      const worker = currentWorkerRef(toThread(row), text(row, "accepted_run_id"));
      if (workers.get(worker.threadId)?.runId !== worker.runId) {
        workers.set(worker.threadId, worker);
      }
    }
    return workers.size === 0
      ? message
      : { ...message, event: { ...message.event, workers: [...workers.values()] } };
  }

  chatPage(botId: string, limit: number, beforeSeq?: number) {
    const at = beforeSeq === undefined ? "" : "AND c.seq < ?";
    const rows = this.db
      .prepare(
        `SELECT c.*, EXISTS(SELECT 1 FROM chat u
           WHERE u.bot_id = c.bot_id AND u.turn_run_id = c.turn_run_id AND u.role = 'user')
         AS turn_answers_user
         FROM chat c WHERE c.bot_id = ? ${at} ORDER BY c.seq DESC LIMIT ?`,
      )
      .all(botId, ...(beforeSeq === undefined ? [] : [beforeSeq]), limit + 1) as Row[];
    const hasOlder = rows.length > limit;
    const chat = rows
      .slice(0, limit)
      .map((row) => this.projectChatRow(row))
      .reverse();
    return { chat, hasOlder, beforeSeq: hasOlder ? (chat[0]?.seq ?? null) : null };
  }

  chatPageAroundMessage(botId: string, messageId: string, limit: number, beforeSeq?: number) {
    const target = this.db
      .prepare(
        `SELECT c.*, EXISTS(SELECT 1 FROM chat u
           WHERE u.bot_id = c.bot_id AND u.turn_run_id = c.turn_run_id AND u.role = 'user')
         AS turn_answers_user
         FROM chat c WHERE c.bot_id = ? AND c.id = ?`,
      )
      .get(botId, messageId) as Row | undefined;
    if (target === undefined) {
      return { chat: [], hasOlder: false, beforeSeq: null, targetMessage: null };
    }
    const targetSeq = Number(target.seq);
    const targetMessage = this.projectChatRow(target);
    const startSeq = Math.max(1, targetSeq - 5);
    const upperBound = beforeSeq ?? Number.MAX_SAFE_INTEGER;
    const rows = this.db
      .prepare(
        `SELECT c.*, EXISTS(SELECT 1 FROM chat u
           WHERE u.bot_id = c.bot_id AND u.turn_run_id = c.turn_run_id AND u.role = 'user')
         AS turn_answers_user
         FROM chat c WHERE c.bot_id = ? AND c.seq >= ? AND c.seq < ? ORDER BY c.seq ASC LIMIT ?`,
      )
      .all(botId, startSeq, upperBound, limit) as Row[];
    const chat = rows.map((row) => this.projectChatRow(row));
    const firstSeq = chat[0]?.seq ?? targetSeq;
    const olderRow = this.db
      .prepare("SELECT 1 FROM chat WHERE bot_id = ? AND seq < ? LIMIT 1")
      .get(botId, firstSeq) as Row | undefined;
    const hasOlder = olderRow !== undefined;
    return {
      chat,
      hasOlder,
      beforeSeq: hasOlder ? firstSeq : null,
      targetMessage,
    };
  }

  conversationThroughMessage(botId: string, messageId: string, limit: number) {
    const anchor = this.db
      .prepare("SELECT * FROM chat WHERE bot_id = ? AND id = ?")
      .get(botId, messageId);
    if (anchor === undefined) return null;
    const previous =
      limit === 0
        ? []
        : this.db
            .prepare(
              `SELECT * FROM chat WHERE bot_id = ? AND seq < ?
               AND (role = 'bot' OR (role = 'user' AND turn_run_id IS NOT NULL))
               ORDER BY seq DESC LIMIT ?`,
            )
            .all(botId, Number(anchor.seq), limit)
            .map(toChat)
            .reverse();
    return { target: toChat(anchor), previous };
  }

  routineReports(botId: string, routineMessageId: string): ReadonlyArray<ChatMessage> {
    return this.db
      .prepare(
        `SELECT * FROM chat WHERE bot_id = ? AND routine_message_id = ? AND routine_message_id != '' AND role = 'bot'
         ORDER BY seq`,
      )
      .all(botId, routineMessageId)
      .map(toChat);
  }

  cancelWaitingMessage(botId: string, messageId: string): boolean {
    return (
      Number(
        this.db
          .prepare(
            "DELETE FROM chat WHERE id = ? AND bot_id = ? AND role = 'user' AND turn_run_id IS NULL",
          )
          .run(messageId, botId).changes,
      ) > 0
    );
  }

  /** The latest `limit` messages without the service's event lines, oldest first. */
  recentConversation(botId: string, limit: number): ReadonlyArray<ChatMessage> {
    return (
      this.db
        .prepare(
          "SELECT * FROM chat WHERE bot_id = ? AND role != 'event' ORDER BY seq DESC LIMIT ?",
        )
        .all(botId, limit) as Row[]
    )
      .map(toChat)
      .toReversed();
  }

  /** What the bot posted since the user last looked at its chat. */
  unseenCount(botId: string): number {
    return Number(
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM chat c WHERE bot_id = ? AND role IN ('bot', 'error') AND NOT (${legacyNeutralEnd}) AND seq > (SELECT seen_seq FROM bots WHERE id = ?)`,
          )
          .get(botId, botId) as Row
      ).n,
    );
  }

  /** False when nothing new was there to see. */
  markSeen(botId: string): boolean {
    return (
      Number(
        this.db
          .prepare(
            `UPDATE bots SET seen_seq = (SELECT COALESCE(MAX(seq), 0) FROM chat WHERE bot_id = ?)
             WHERE id = ? AND seen_seq < (SELECT COALESCE(MAX(seq), 0) FROM chat WHERE bot_id = ?)`,
          )
          .run(botId, botId, botId).changes,
      ) > 0
    );
  }

  /** User messages no turn has taken yet, oldest first. */
  waitingMessages(botId: string): ReadonlyArray<ChatMessage> {
    return (
      this.db
        .prepare(
          "SELECT * FROM chat WHERE bot_id = ? AND role = 'user' AND turn_run_id IS NULL ORDER BY seq",
        )
        .all(botId) as Row[]
    ).map(toChat);
  }

  waitingMessage(botId: string, messageId: string): ChatMessage | null {
    const row = this.db
      .prepare(
        "SELECT * FROM chat WHERE id = ? AND bot_id = ? AND role = 'user' AND turn_run_id IS NULL",
      )
      .get(messageId, botId) as Row | undefined;
    return row === undefined ? null : toChat(row);
  }

  turnUserWords(
    botId: string,
    runId: string,
  ): { messages: ReadonlyArray<TimedWorkerUserMessage> } | null {
    const rows = this.db
      .prepare(
        "SELECT * FROM chat WHERE bot_id = ? AND turn_run_id = ? AND role = 'user' ORDER BY seq",
      )
      .all(botId, runId) as Row[];
    if (rows.length === 0) return null;
    return { messages: rows.map((row) => workerUserMessage(toChat(row))) };
  }

  getTurn(botId: string): Turn | null {
    const row = this.db.prepare("SELECT * FROM turns WHERE bot_id = ?").get(botId) as
      | Row
      | undefined;
    return row ? toTurn(row) : null;
  }

  listTurns(): ReadonlyArray<Turn> {
    return (this.db.prepare("SELECT * FROM turns").all() as Row[]).map(toTurn);
  }

  rebindTurnRun(botId: string, from: string, to: string) {
    return this.transaction(() => {
      const result = this.db
        .prepare("UPDATE turns SET run_id = ? WHERE bot_id = ? AND run_id = ?")
        .run(to, botId, from);
      if (Number(result.changes) === 0) return false;
      this.db
        .prepare("UPDATE chat SET turn_run_id = ? WHERE bot_id = ? AND turn_run_id = ?")
        .run(to, botId, from);
      this.db
        .prepare("UPDATE queue SET taken_by = ? WHERE bot_id = ? AND taken_by = ?")
        .run(to, botId, from);
      this.db
        .prepare("UPDATE bot_renders SET run_id = ? WHERE bot_id = ? AND run_id = ?")
        .run(to, botId, from);
      return true;
    });
  }

  /**
   * Records the running turn, hands it the messages it answers, and takes the queue. The
   * events stay stored until it ends, so a turn that fails gives them back.
   */
  startTurn(
    turn: Omit<Turn, "said" | "answersUser">,
    messageIds: ReadonlyArray<string>,
    eventIds: ReadonlyArray<number>,
  ) {
    this.transaction(() => {
      this.db
        .prepare(
          "INSERT INTO turns (bot_id, run_id, thread_id, started_at, answers_user) VALUES (?, ?, ?, ?, ?)",
        )
        .run(turn.botId, turn.runId, turn.threadId, turn.startedAt, messageIds.length > 0 ? 1 : 0);
      this.markAnswered(turn.botId, turn.runId, messageIds);
      const markRoutine = this.db.prepare(
        `UPDATE chat SET turn_run_id = ? WHERE bot_id = ? AND turn_run_id IS NULL AND id =
         (SELECT routine_message_id FROM queue WHERE id = ? AND bot_id = chat.bot_id)`,
      );
      const take = this.db.prepare("UPDATE queue SET taken_by = ? WHERE id = ? AND bot_id = ?");
      for (const id of eventIds) {
        markRoutine.run(turn.runId, turn.botId, id);
        take.run(turn.runId, id, turn.botId);
      }
      this.syncWorking(turn.botId, turn.startedAt);
    });
  }

  /** Gives messages to a running turn, as when one is steered into it. */
  markAnswered(botId: string, runId: string, messageIds: ReadonlyArray<string>) {
    const mark = this.db.prepare("UPDATE chat SET turn_run_id = ? WHERE id = ? AND bot_id = ?");
    for (const id of messageIds) mark.run(runId, id, botId);
    if (messageIds.length > 0) {
      this.db
        .prepare("UPDATE turns SET answers_user = 1 WHERE bot_id = ? AND run_id = ?")
        .run(botId, runId);
    }
  }

  markSaid(botId: string) {
    this.db.prepare("UPDATE turns SET said = 1 WHERE bot_id = ?").run(botId);
  }

  /**
   * The routine firing (`msg_routine_*`) this turn handles for `routineId`: returns the unique
   * firing, or the latest firing when all rows for `routineId` are fresh triggers; null if ambiguous.
   */
  turnRoutineMessageIdForRoutine(botId: string, runId: string, routineId: number): string | null {
    const rows = this.db
      .prepare(
        `SELECT routine_message_id, is_routine_trigger FROM queue
         WHERE bot_id = ? AND taken_by = ? AND routine_id = ? AND routine_message_id IS NOT NULL
         ORDER BY id`,
      )
      .all(botId, runId, routineId) as Row[];
    if (rows.length === 0) return null;
    const distinctIds: string[] = [];
    let allTriggers = true;
    for (const row of rows) {
      const id = text(row, "routine_message_id");
      if (!distinctIds.includes(id)) distinctIds.push(id);
      if (Number(row.is_routine_trigger) !== 1) allTriggers = false;
    }
    if (distinctIds.length === 1) return distinctIds[0]!;
    return allTriggers ? distinctIds.at(-1)! : null;
  }

  /**
   * Reply attribution for `runId`: `undefined` for non-routine turns, `null` for mixed turns
   * (unrelated originally-waking event or multi-firing wakeup) kept in main chat, else the routine id.
   */
  turnReplyRoutineMessageId(botId: string, runId: string): string | null | undefined {
    const rows = this.db
      .prepare(
        `SELECT q.routine_message_id, q.is_routine_trigger, c.turn_run_id AS trigger_run_id
         FROM queue q
         LEFT JOIN chat c ON c.bot_id = q.bot_id AND c.id = q.routine_message_id
         WHERE q.bot_id = ? AND q.taken_by = ? AND q.routine_message_id IS NOT NULL
         ORDER BY q.id`,
      )
      .all(botId, runId) as Row[];
    if (rows.length === 0) return undefined;
    const hasUnrelatedWake =
      this.db
        .prepare(
          `SELECT 1 FROM queue
           WHERE bot_id = ? AND taken_by = ? AND originally_wakes = 1 AND routine_message_id IS NULL`,
        )
        .get(botId, runId) !== undefined;
    if (hasUnrelatedWake) return null;
    const distinctIds: string[] = [];
    let allFreshTriggers = true;
    for (const row of rows) {
      const id = text(row, "routine_message_id");
      if (!distinctIds.includes(id)) distinctIds.push(id);
      if (Number(row.is_routine_trigger) !== 1 || nullableText(row, "trigger_run_id") !== runId) {
        allFreshTriggers = false;
      }
    }
    if (distinctIds.length === 1) return distinctIds[0]!;
    return allFreshTriggers ? distinctIds.at(-1)! : null;
  }

  /**
   * Routine firings handled by `runId` that now have nothing left to wait on and nothing reported.
   * Firings with an active `follow = 'now'` thread or a queued follow-up stay open until that work ends.
   */
  quietRoutineMessageIds(botId: string, runId: string): ReadonlyArray<string> {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT q.routine_message_id
         FROM queue q
         WHERE q.bot_id = ?1
           AND q.taken_by = ?2
           AND q.routine_message_id IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM threads t
             WHERE t.bot_id = ?1
               AND t.routine_message_id = q.routine_message_id
               AND t.follow = 'now'
               AND t.status NOT IN (${ENDED_SQL})
           )
           AND NOT EXISTS (
             SELECT 1 FROM thread_routine_runs tr
             JOIN threads t ON t.thread_id = tr.thread_id
             WHERE t.bot_id = ?1
               AND t.follow = 'now'
               AND tr.routine_message_id = q.routine_message_id
           )
           AND NOT EXISTS (
             SELECT 1 FROM queue pending
             WHERE pending.bot_id = ?1
               AND pending.routine_message_id = q.routine_message_id
               AND pending.taken_by IS NULL
           )
           AND NOT EXISTS (
             SELECT 1 FROM chat c
             WHERE c.bot_id = ?1
               AND c.role = 'bot'
               AND (
                 c.turn_run_id IS NULL
                 OR NOT EXISTS (
                   SELECT 1 FROM chat u
                   WHERE u.bot_id = ?1 AND u.turn_run_id = c.turn_run_id AND u.role = 'user'
                 )
               )
               AND (
                 c.routine_message_id = q.routine_message_id
                 OR (
                   c.routine_message_id IS NULL
                   AND c.turn_run_id IS NOT NULL
                   AND c.turn_run_id = (
                     SELECT r.turn_run_id FROM chat r
                     WHERE r.bot_id = ?1 AND r.id = q.routine_message_id
                   )
                 )
               )
           )
           AND NOT EXISTS (
             SELECT 1 FROM chat quiet
             WHERE quiet.bot_id = ?1
               AND quiet.role = 'event'
               AND json_extract(quiet.event, '$.kind') = 'routine-quiet'
               AND quiet.routine_message_id = q.routine_message_id
           )
         ORDER BY q.id`,
      )
      .all(botId, runId) as Row[];
    return rows.map((row) => text(row, "routine_message_id"));
  }

  /**
   * Ends the turn and posts what it said, together, so a restart never posts it twice. A turn
   * that failed gives its events back to wait for the next wake, up to `EVENT_ATTEMPTS` failures
   * each; returns the texts of those dropped past that.
   */
  endTurn(
    botId: string,
    runId: string,
    replies: ReadonlyArray<NewChatMessage>,
    at: string,
    failed = false,
  ) {
    return this.transaction(() => {
      const ended = this.db
        .prepare("DELETE FROM turns WHERE bot_id = ? AND run_id = ?")
        .run(botId, runId);
      let dropped: ReadonlyArray<string> = [];
      let renders: ReadonlyArray<string> = [];
      if (Number(ended.changes) > 0) {
        this.postTurnMessages(botId, runId, replies, at);
        renders = this.deleteRenders(botId, runId);
        if (failed) {
          this.db
            .prepare(
              `UPDATE chat SET turn_run_id = NULL
               WHERE bot_id = ? AND turn_run_id = ? AND role = 'event'
                 AND id IN (SELECT routine_message_id FROM queue WHERE bot_id = ? AND taken_by = ? AND routine_message_id IS NOT NULL)`,
            )
            .run(botId, runId, botId, runId);
          this.db
            .prepare(
              "DELETE FROM queue WHERE bot_id = ? AND taken_by = ? AND is_routine_trigger = 1",
            )
            .run(botId, runId);
          dropped = (
            this.db
              .prepare(
                "DELETE FROM queue WHERE bot_id = ? AND taken_by = ? AND attempts >= ? RETURNING text",
              )
              .all(botId, runId, EVENT_ATTEMPTS - 1) as Row[]
          ).map((row) => text(row, "text"));
          this.db
            .prepare(
              "UPDATE queue SET taken_by = NULL, wakes = 0, attempts = attempts + 1 WHERE bot_id = ? AND taken_by = ?",
            )
            .run(botId, runId);
        } else {
          this.db.prepare("DELETE FROM queue WHERE bot_id = ? AND taken_by = ?").run(botId, runId);
        }
      }
      this.syncWorking(botId, at);
      return { dropped, renders };
    });
  }

  /**
   * When the bot started working, or null when it is not: its own turn runs, or a thread it
   * follows `now` does. One span from the user's ask to the answer, across hand-offs.
   */
  workingSince(botId: string): string | null {
    const row = this.db.prepare("SELECT working_since FROM bots WHERE id = ?").get(botId) as
      | Row
      | undefined;
    return row === undefined ? null : nullableText(row, "working_since");
  }

  private syncWorking(botId: string, at: string) {
    this.db
      .prepare(
        `UPDATE bots SET working_since = CASE
           WHEN EXISTS (SELECT 1 FROM turns WHERE bot_id = ?1)
             OR EXISTS (SELECT 1 FROM threads WHERE bot_id = ?1 AND follow = 'now'
                          AND status NOT IN (${ENDED_SQL}))
           THEN COALESCE(working_since, ?2) END
         WHERE id = ?1`,
      )
      .run(botId, at);
  }

  // Workspace

  assignFollowUp(
    botId: string,
    followUp: InboxFollowUp,
    title: string,
    note: string,
    at: string,
    event: (id: number) => string,
    handoff?: Pick<NewChatMessage, "text" | "event">,
  ) {
    const key = followUpKey(followUp);
    return this.transaction(() => {
      const open = this.db
        .prepare("SELECT id, bot_id FROM items WHERE follow_up_key = ? AND status != 'done'")
        .get(key);
      if (open) return { itemId: Number(open.id), created: false, botId: String(open.bot_id) };
      const itemId = Number(
        this.db
          .prepare(
            `INSERT INTO items (bot_id, title, status, note, updated_at, follow_up, follow_up_key, initial_instructions, title_pending)
         VALUES (?, ?, 'open', ?, ?, ?, ?, ?, 1)`,
          )
          .run(botId, title, note, at, JSON.stringify(followUp), key, note).lastInsertRowid,
      );
      this.enqueue(botId, event(itemId), true, at);
      if (handoff) {
        this.addChat({
          ...handoff,
          id: `msg_handoff_${itemId}`,
          botId,
          role: "event",
          createdAt: at,
        });
      }
      return { itemId, created: true, botId };
    });
  }

  listFollowUps(channelId: string) {
    const rows = this.db
      .prepare(
        `SELECT * FROM items WHERE id IN (
         SELECT MAX(id) FROM items WHERE json_extract(follow_up, '$.channelId') = ?
         GROUP BY follow_up_key
       )`,
      )
      .all(channelId) as Row[];
    return rows.map((row) => ({
      item: toItem(row),
      botId: text(row, "bot_id"),
      settledAt: nullableText(row, "follow_up_settled_at"),
    }));
  }

  reconcileFollowUp(id: number, settledAt: string | null, at: string) {
    return (
      Number(
        this.db
          .prepare(
            `UPDATE items SET follow_up_settled_at = ?, status = ?, set_aside = 0, updated_at = ?
       WHERE id = ? AND follow_up_settled_at IS NOT ?`,
          )
          .run(settledAt, settledAt === null ? "open" : "done", at, id, settledAt).changes,
      ) !== 0
    );
  }

  listItems(botId: string): ReadonlyArray<Item> {
    return (
      this.db.prepare("SELECT * FROM items WHERE bot_id = ? ORDER BY id").all(botId) as Row[]
    ).map(toItem);
  }

  addItem(
    botId: string,
    item: { readonly title: string; readonly note: string },
    at: string,
  ): number {
    return Number(
      this.db
        .prepare(
          "INSERT INTO items (bot_id, title, status, note, updated_at) VALUES (?, ?, 'open', ?, ?)",
        )
        .run(botId, item.title, item.note, at).lastInsertRowid,
    );
  }

  /** Any change, or an event on one of its threads, touches it and brings it back from aside. */
  updateItem(
    botId: string,
    id: number,
    patch: Partial<Pick<Item, "title" | "status" | "note">>,
    at: string,
  ): boolean {
    const item = this.listItems(botId).find((candidate) => candidate.id === id);
    if (!item) return false;
    if (item.followUp && item.status === "done" && patch.status && patch.status !== "done") {
      return false;
    }
    this.db
      .prepare(
        `UPDATE items SET title = COALESCE(?, title), status = COALESCE(?, status),
          note = COALESCE(?, note), updated_at = ?, set_aside = 0,
          title_pending = CASE WHEN ? THEN 0 ELSE title_pending END WHERE id = ? AND bot_id = ?`,
      )
      .run(
        patch.title ?? null,
        patch.status ?? null,
        patch.note ?? null,
        at,
        patch.title?.trim() && patch.title.trim() !== item.title.trim() ? 1 : 0,
        id,
        botId,
      );
    return true;
  }

  /** Sets aside open items untouched since `before`; returns the bots whose items moved. */
  setAsideStale(before: string): ReadonlyArray<string> {
    const rows = this.db
      .prepare(
        "UPDATE items SET set_aside = 1 WHERE status != 'done' AND set_aside = 0 AND updated_at < ? RETURNING bot_id",
      )
      .all(before) as Row[];
    return [...new Set(rows.map((row) => text(row, "bot_id")))];
  }

  listLegacyMemory(botId: string): ReadonlyArray<LegacyMemoryRow> {
    return (
      this.db.prepare("SELECT * FROM memory WHERE bot_id = ? ORDER BY id").all(botId) as Row[]
    ).map((row) => ({ id: Number(row.id), text: text(row, "text") }));
  }

  clearLegacyMemory(botId: string): void {
    this.db.prepare("DELETE FROM memory WHERE bot_id = ?").run(botId);
  }

  // Routines

  listRoutines(botId?: string): ReadonlyArray<Routine> {
    return (
      (botId === undefined
        ? this.db.prepare("SELECT * FROM routines ORDER BY id").all()
        : this.db
            .prepare("SELECT * FROM routines WHERE bot_id = ? ORDER BY id")
            .all(botId)) as Row[]
    ).map(toRoutine);
  }

  addRoutine(
    botId: string,
    routine: Pick<Routine, "title" | "prompt" | "schedule" | "nextDueAt">,
  ): number {
    return Number(
      this.db
        .prepare(
          "INSERT INTO routines (bot_id, title, prompt, schedule, next_due_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(
          botId,
          routine.title,
          routine.prompt,
          JSON.stringify(routine.schedule),
          routine.nextDueAt,
        ).lastInsertRowid,
    );
  }

  updateRoutine(
    botId: string,
    id: number,
    patch: Partial<Pick<Routine, "title" | "prompt" | "schedule" | "nextDueAt">>,
  ): boolean {
    const routine = this.listRoutines(botId).find((candidate) => candidate.id === id);
    if (!routine) return false;
    this.db
      .prepare(
        "UPDATE routines SET title = ?, prompt = ?, schedule = ?, next_due_at = ? WHERE id = ? AND bot_id = ?",
      )
      .run(
        patch.title ?? routine.title,
        patch.prompt ?? routine.prompt,
        JSON.stringify(patch.schedule ?? routine.schedule),
        patch.nextDueAt === undefined ? routine.nextDueAt : patch.nextDueAt,
        id,
        botId,
      );
    return true;
  }

  removeRoutine(botId: string, id: number): boolean {
    return (
      Number(
        this.db.prepare("DELETE FROM routines WHERE id = ? AND bot_id = ?").run(id, botId).changes,
      ) > 0
    );
  }

  listRoutineWorkerCandidates(botId: string) {
    const recorded = this.db
      .prepare(
        `WITH deduped AS (
           SELECT json_extract(c.event, '$.routineId') AS routine_id, w.value AS worker,
             json_extract(w.value, '$.updatedAt') AS updated_at, c.seq,
             row_number() OVER (
               PARTITION BY json_extract(c.event, '$.routineId'), json_extract(w.value, '$.threadId')
               ORDER BY json_extract(w.value, '$.updatedAt') DESC, c.seq DESC
             ) AS recency
           FROM chat c JOIN json_each(c.event, '$.workers') w
           WHERE c.bot_id = ? AND json_extract(c.event, '$.kind') = 'routine'
             AND json_extract(c.event, '$.routineId') IS NOT NULL
         ),
         bounded AS (
           SELECT routine_id, worker,
             row_number() OVER (
               PARTITION BY routine_id
               ORDER BY updated_at DESC, seq DESC
             ) AS routine_rank
           FROM deduped WHERE recency = 1
         )
         SELECT routine_id, worker FROM bounded WHERE routine_rank <= 20`,
      )
      .all(botId);
    const candidates = new Map<
      string,
      { routineId: number; worker: RoutineWorkerRef; current: RoutineWorkerRef | null }
    >();
    for (const row of recorded) {
      const routineId = Number(row.routine_id);
      const worker = JSON.parse(text(row, "worker")) as RoutineWorkerRef;
      candidates.set(`${routineId}:${worker.threadId}`, { routineId, worker, current: null });
    }
    for (const thread of this.listThreads(botId)) {
      if (thread.routineId === null) continue;
      const key = `${thread.routineId}:${thread.threadId}`;
      const current = currentWorkerRef(thread);
      candidates.set(key, {
        routineId: thread.routineId,
        worker: candidates.get(key)?.worker ?? current,
        current,
      });
    }
    return [...candidates.values()].sort((left, right) =>
      right.worker.updatedAt.localeCompare(left.worker.updatedAt),
    );
  }

  // Threads a bot owns

  findOriginByThreadId(threadId: string): Extract<ThreadOrigin, { kind: "bot" }> | null {
    const row = this.db
      .prepare(
        `SELECT b.id AS bot_id, b.name AS bot_name, w.routine_id, r.title AS routine_title,
           w.item_id, i.title AS item_title
         FROM threads w
         JOIN bots b ON b.id = w.bot_id
         LEFT JOIN routines r ON r.id = w.routine_id AND r.bot_id = b.id
         LEFT JOIN items i ON i.id = w.item_id AND i.bot_id = b.id
         WHERE w.thread_id = ? AND w.thread_id IS NOT b.work_thread_id AND w.thread_id IS NOT b.memory_thread_id`,
      )
      .get(threadId);
    if (row === undefined) return null;
    return {
      kind: "bot",
      botId: text(row, "bot_id"),
      botName: text(row, "bot_name"),
      routineId: row.routine_id === null ? null : Number(row.routine_id),
      routineTitle: nullableText(row, "routine_title"),
      itemId: row.item_id === null ? null : Number(row.item_id),
      itemTitle: nullableText(row, "item_title"),
    };
  }

  listThreads(botId?: string): ReadonlyArray<OwnedThread> {
    return (
      (botId === undefined
        ? this.db.prepare(`SELECT ${THREAD_COLUMNS} FROM threads ORDER BY created_at, rowid`).all()
        : this.db
            .prepare(
              `SELECT ${THREAD_COLUMNS} FROM threads WHERE bot_id = ? ORDER BY created_at, rowid`,
            )
            .all(botId)) as Row[]
    ).map(toThread);
  }

  getThread(threadId: string): OwnedThread | null {
    const row = this.db
      .prepare(`SELECT ${THREAD_COLUMNS} FROM threads WHERE thread_id = ?`)
      .get(threadId) as Row | undefined;
    return row ? toThread(row) : null;
  }

  updateThread(
    threadId: string,
    patch: Partial<
      Pick<
        OwnedThread,
        | "status"
        | "lastRunKey"
        | "lastRequestId"
        | "takenOver"
        | "handedBackAt"
        | "routineMessageId"
        | "projectId"
        | "follow"
        | "heldUserInput"
        | "heldSourceRunId"
        | "heldRoutineFiring"
      >
    >,
    at: string,
    expectedFollow?: FollowUp,
  ) {
    const thread = this.getThread(threadId);
    if (thread === null) return null;
    const next = { ...thread, ...patch };
    const result = this.db
      .prepare(
        `UPDATE threads SET status = ?, last_run_key = ?, last_request_id = ?, taken_over = ?, handed_back_at = ?, routine_message_id = ?, held_user_input = ?, held_source_run_id = ?, held_routine_firing = ?, project_id = ?${patch.follow === undefined ? "" : ", follow = ?"} WHERE thread_id = ?${expectedFollow === undefined ? "" : " AND follow = ?"}`,
      )
      .run(
        next.status,
        next.lastRunKey,
        next.lastRequestId,
        next.takenOver ? 1 : 0,
        next.handedBackAt,
        next.routineMessageId,
        next.heldUserInput,
        next.heldSourceRunId,
        next.heldRoutineFiring,
        next.projectId,
        ...(patch.follow === undefined ? [] : [patch.follow]),
        threadId,
        ...(expectedFollow === undefined ? [] : [expectedFollow]),
      );
    if (Number(result.changes) === 0) return null;
    this.syncWorking(thread.botId, at);
    return thread.follow;
  }

  listActiveItemIds(): ReadonlyArray<number> {
    return (
      this.db
        .prepare("SELECT id FROM items WHERE status != 'done' AND set_aside = 0")
        .all() as Row[]
    ).map((row) => Number(row.id));
  }

  listSuccessfulRoutineFirings(): ReadonlyArray<readonly [number, number]> {
    return (
      this.db
        .prepare(
          "SELECT id, last_success_firing FROM routines WHERE last_success_firing IS NOT NULL",
        )
        .all() as Row[]
    ).map((row) => [Number(row.id), Number(row.last_success_firing)]);
  }

  observeUserMessage(thread: OwnedThread, messageId: string, at: string): boolean {
    if (thread.itemId === null) return false;
    return this.transaction(() => {
      const inserted = this.db
        .prepare("INSERT OR IGNORE INTO thread_user_messages (thread_id, message_id) VALUES (?, ?)")
        .run(thread.threadId, messageId);
      if (Number(inserted.changes) === 0) return false;
      return (
        Number(
          this.db
            .prepare(
              `UPDATE items SET status = 'open', set_aside = 0, updated_at = ?
         WHERE id = ? AND bot_id = ? AND (status = 'done' OR set_aside != 0)
           AND (status != 'done' OR follow_up IS NULL)`,
            )
            .run(at, thread.itemId, thread.botId).changes,
        ) !== 0
      );
    });
  }

  recordRoutineWorkerMessage(threadId: string, messageId: string, firingId: string | null) {
    if (firingId === null) {
      this.db
        .prepare("DELETE FROM thread_routine_messages WHERE thread_id = ? AND message_id = ?")
        .run(threadId, messageId);
      return;
    }
    this.db
      .prepare(
        `INSERT OR IGNORE INTO thread_routine_messages (thread_id, message_id, firing)
       SELECT ?, ?, seq FROM chat WHERE id = ?`,
      )
      .run(threadId, messageId, firingId);
  }

  routineWorkerFiring(threadId: string, messageId: string): number | null {
    const row = this.db
      .prepare("SELECT firing FROM thread_routine_messages WHERE thread_id = ? AND message_id = ?")
      .get(threadId, messageId);
    return row === undefined ? null : Number(row.firing);
  }

  holdWorkerRun(
    threadId: string,
    runId: string,
    messageId: string | undefined,
    userInput: string | null,
    firing: number | null,
    at: string,
  ): boolean {
    return this.transaction(() => {
      const current = this.getThread(threadId);
      const key = `${runId}${HELD_RUN_SUFFIX}`;
      if (
        current === null ||
        current.lastRunKey === key ||
        this.workerRunWasReported(threadId, runId)
      )
        return false;
      if (current.heldSourceRunId !== null && current.heldSourceRunId !== runId) {
        this.db
          .prepare("INSERT OR IGNORE INTO thread_reported_runs (thread_id, run_id) VALUES (?, ?)")
          .run(threadId, current.heldSourceRunId);
      }
      if (messageId !== undefined) {
        this.db
          .prepare("DELETE FROM thread_routine_messages WHERE thread_id = ? AND message_id = ?")
          .run(threadId, messageId);
      }
      this.updateThread(
        threadId,
        {
          status: "running",
          lastRunKey: key,
          heldSourceRunId: runId,
          heldUserInput: userInput,
          heldRoutineFiring: firing,
        },
        at,
      );
      return true;
    });
  }

  markWorkerRunReported(
    threadId: string,
    runId: string,
    releasedHeldRunId: string | null,
    attribution?: {
      readonly botId: string;
      readonly firing: number;
      readonly worker: RoutineWorkerRef;
    },
  ): boolean {
    return this.transaction(() => {
      const insert = this.db.prepare(
        "INSERT OR IGNORE INTO thread_reported_runs (thread_id, run_id) VALUES (?, ?)",
      );
      if (Number(insert.run(threadId, runId).changes) === 0) return false;
      if (attribution !== undefined) {
        this.recordFiringWorker(attribution.botId, attribution.firing, attribution.worker);
      }
      if (releasedHeldRunId !== null) {
        insert.run(threadId, releasedHeldRunId);
        this.db
          .prepare(
            `UPDATE threads SET held_source_run_id = NULL, held_user_input = NULL, held_routine_firing = NULL
           WHERE thread_id = ? AND held_source_run_id = ?`,
          )
          .run(threadId, releasedHeldRunId);
      }
      return true;
    });
  }

  private recordFiringWorker(botId: string, seq: number, worker: RoutineWorkerRef) {
    const row = this.db
      .prepare(
        `SELECT event FROM chat WHERE bot_id = ? AND seq = ? AND json_extract(event, '$.kind') = 'routine'`,
      )
      .get(botId, seq);
    if (row === undefined) return;
    const event = JSON.parse(text(row, "event")) as Extract<BotChatEvent, { kind: "routine" }>;
    const workers = new Map(event.workers?.map((entry) => [entry.threadId, entry]));
    const existing = workers.get(worker.threadId);
    if (existing !== undefined && existing.updatedAt > worker.updatedAt) return;
    workers.set(worker.threadId, worker);
    this.db
      .prepare(
        `UPDATE chat SET event = ? WHERE bot_id = ? AND seq = ? AND json_extract(event, '$.kind') = 'routine'`,
      )
      .run(JSON.stringify({ ...event, workers: [...workers.values()] }), botId, seq);
  }

  workerRunWasReported(threadId: string, runId: string): boolean {
    return (
      this.db
        .prepare("SELECT 1 FROM thread_reported_runs WHERE thread_id = ? AND run_id = ?")
        .get(threadId, runId) !== undefined
    );
  }

  recordRoutineWorkerResult(
    thread: OwnedThread,
    runId: string,
    messageId: string | undefined,
    firing: number | null,
    status: string,
  ) {
    this.transaction(() => {
      if (messageId !== undefined) {
        this.db
          .prepare("DELETE FROM thread_routine_messages WHERE thread_id = ? AND message_id = ?")
          .run(thread.threadId, messageId);
      }
      if (firing === null || thread.routineId === null) return;
      if (status === "failed") {
        this.db
          .prepare(
            "UPDATE threads SET routine_failure_run_id = ?, routine_failure_firing = ? WHERE thread_id = ?",
          )
          .run(runId, firing, thread.threadId);
      }
      if (status === "completed") {
        this.db
          .prepare(
            "UPDATE routines SET last_success_firing = MAX(COALESCE(last_success_firing, 0), ?) WHERE id = ? AND bot_id = ?",
          )
          .run(firing, thread.routineId, thread.botId);
      }
    });
  }

  /**
   * Records routine attribution for a `thread send` run without clobbering an in-flight run
   * when queued, or overwriting a terminal status if the run already finished before send returned.
   */
  recordRoutineSend(
    threadId: string,
    runId: string,
    routineMessageId: string | null,
    delivery: "started" | "queued" | "steered" | "restarted",
    at: string,
  ) {
    this.transaction(() => {
      const thread = this.getThread(threadId);
      if (thread === null) return;
      if (isTerminalRunKey(thread.lastRunKey, runId)) return;
      this.db
        .prepare(
          `INSERT OR REPLACE INTO thread_routine_runs (thread_id, run_id, routine_message_id)
           VALUES (?, ?, ?)`,
        )
        .run(threadId, runId, routineMessageId);
      const isIdle = TERMINAL_STATUS_SET.has(thread.status);
      if (isIdle || delivery !== "queued") {
        const markRunning = isIdle && !thread.lastRunKey?.startsWith(`${runId}:`);
        this.db
          .prepare("UPDATE threads SET routine_message_id = ?, status = ? WHERE thread_id = ?")
          .run(routineMessageId, markRunning ? "running" : thread.status, threadId);
        this.syncWorking(thread.botId, at);
      }
    });
  }

  /**
   * Resolves the routine firing owning `(threadId, runId)`. Syncs `threads.routine_message_id`
   * when a run starts (or enters held), and deletes the run entry once terminal/held.
   */
  resolveThreadRunRoutine(
    threadId: string,
    runId: string,
    terminal: boolean,
    syncOnTerminal = false,
  ): string | null {
    return this.transaction(() => {
      const row = this.db
        .prepare(
          "SELECT routine_message_id FROM thread_routine_runs WHERE thread_id = ? AND run_id = ?",
        )
        .get(threadId, runId) as Row | undefined;
      if (row !== undefined) {
        const resolved = nullableText(row, "routine_message_id");
        if (!terminal || syncOnTerminal) {
          this.db
            .prepare("UPDATE threads SET routine_message_id = ? WHERE thread_id = ?")
            .run(resolved, threadId);
        }
        if (terminal) {
          this.db
            .prepare("DELETE FROM thread_routine_runs WHERE thread_id = ? AND run_id = ?")
            .run(threadId, runId);
        }
        return resolved;
      }
      return this.getThread(threadId)?.routineMessageId ?? null;
    });
  }

  firstUserWords(threadId: string): WorkerUserWords | null {
    const row = this.db
      .prepare("SELECT first_user_words FROM threads WHERE thread_id = ?")
      .get(threadId);
    const stored = row === undefined ? null : nullableText(row, "first_user_words");
    if (stored === null) return null;
    const { messages } = JSON.parse(stored) as WorkerUserWords;
    return { messages };
  }

  forwardedUserWords(threadId: string): ReadonlyArray<TimedWorkerUserMessage> {
    const rows = this.db
      .prepare(
        `SELECT chat.* FROM thread_user_words
         JOIN chat ON chat.id = thread_user_words.message_id
         WHERE thread_user_words.thread_id = ? ORDER BY chat.seq`,
      )
      .all(threadId) as Row[];
    return rows.map((row) => workerUserMessage(toChat(row)));
  }

  private insertForwardedUserWords(threadId: string, words: WorkerUserWords) {
    const insert = this.db.prepare(
      `INSERT INTO thread_user_words (thread_id, message_id) VALUES (?, ?)
       ON CONFLICT (thread_id, message_id) DO NOTHING`,
    );
    for (const { id } of words.messages) insert.run(threadId, id);
  }

  recordForwardedUserWords(threadId: string, words: WorkerUserWords) {
    this.transaction(() => this.insertForwardedUserWords(threadId, words));
  }

  addThread(
    thread: Pick<
      OwnedThread,
      "threadId" | "botId" | "projectId" | "itemId" | "follow" | "createdAt"
    > &
      Partial<Pick<OwnedThread, "routineId" | "routineMessageId">> & {
        readonly firstUserWords?: WorkerUserWords | null;
      },
    forwarded?: WorkerUserWords | null,
    newItemTitle?: string,
  ) {
    return this.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM bots WHERE id = ?").get(thread.botId) === undefined) {
        throw new BotRejection({ code: "not_found", message: "That bot does not exist." });
      }
      const newItem =
        newItemTitle === undefined
          ? null
          : {
              id: this.addItem(thread.botId, { title: newItemTitle, note: "" }, thread.createdAt),
              title: newItemTitle,
              note: "",
              status: "open" as const,
              setAside: false,
              updatedAt: thread.createdAt,
            };
      this.db
        .prepare(
          `INSERT INTO threads (thread_id, bot_id, project_id, item_id, routine_id, routine_message_id, follow, created_at, first_user_words)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          thread.threadId,
          thread.botId,
          thread.projectId,
          newItem?.id ?? thread.itemId,
          thread.routineId ?? null,
          thread.routineMessageId ?? null,
          thread.follow,
          thread.createdAt,
          thread.firstUserWords == null ? null : JSON.stringify(thread.firstUserWords),
        );
      if (forwarded != null) this.insertForwardedUserWords(thread.threadId, forwarded);
      this.syncWorking(thread.botId, thread.createdAt);
      return newItem;
    });
  }

  removeThread(threadId: string, at: string, discardNewItem: boolean) {
    this.transaction(() => {
      const thread = this.getThread(threadId);
      if (thread === null) return;
      this.db.prepare("DELETE FROM thread_routine_runs WHERE thread_id = ?").run(threadId);
      this.db.prepare("DELETE FROM threads WHERE thread_id = ?").run(threadId);
      if (discardNewItem && thread.itemId !== null) {
        this.db
          .prepare(
            `DELETE FROM items WHERE id = ? AND bot_id = ? AND updated_at = ?
           AND NOT EXISTS (SELECT 1 FROM threads WHERE item_id = items.id)`,
          )
          .run(thread.itemId, thread.botId, thread.createdAt);
      }
      this.syncWorking(thread.botId, at);
    });
  }

  // Queue

  private insertQueuedEvent(
    botId: string,
    value: string,
    wakes: boolean,
    at: string,
    routine?: RoutineFiring | { readonly messageId: string; readonly routineId: number },
    passiveRoutineId?: number | null,
  ) {
    const firing = routine !== undefined && "chat" in routine;
    if (firing) {
      const event = routine.chat.event;
      this.addChat({
        ...routine.chat,
        botId,
        ...(event?.kind === "routine" ? { event: { ...event, routineId: routine.routineId } } : {}),
      });
    }
    this.db
      .prepare(
        `INSERT INTO queue (
           bot_id, text, wakes, originally_wakes, is_routine_trigger, created_at,
           routine_message_id, routine_id, for_routine, passive_routine_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        botId,
        value,
        wakes ? 1 : 0,
        wakes ? 1 : 0,
        firing ? 1 : 0,
        at,
        routine === undefined ? null : firing ? routine.chat.id : routine.messageId,
        routine?.routineId ?? null,
        passiveRoutineId === undefined ? 0 : 1,
        passiveRoutineId ?? null,
      );
  }

  enqueue(
    botId: string,
    value: string,
    wakes: boolean,
    at: string,
    routine?: RoutineFiring | { readonly messageId: string; readonly routineId: number },
    passiveRoutineId?: number | null,
  ) {
    const insert = () => this.insertQueuedEvent(botId, value, wakes, at, routine, passiveRoutineId);
    if (routine !== undefined && "chat" in routine) this.transaction(insert);
    else insert();
  }

  enqueueDueRoutine(
    botId: string,
    value: string,
    at: string,
    firing: RoutineFiring,
    expectedNextDueAt: string,
    nextDueAt: string | null,
  ): boolean {
    return this.transaction(() => {
      const updated = this.db
        .prepare(
          "UPDATE routines SET next_due_at = ? WHERE bot_id = ? AND id = ? AND next_due_at = ?",
        )
        .run(nextDueAt, botId, firing.routineId, expectedNextDueAt);
      if (Number(updated.changes) !== 1) return false;
      this.insertQueuedEvent(botId, value, true, at, firing);
      return true;
    });
  }

  queued(botId: string): ReadonlyArray<QueuedEvent> {
    return (
      this.db
        .prepare("SELECT * FROM queue WHERE bot_id = ? AND taken_by IS NULL ORDER BY id")
        .all(botId) as Row[]
    ).map(toQueued);
  }

  // Questions

  addQuestion(
    question: Pick<
      Question,
      "botId" | "text" | "argv" | "stdin" | "createdAt" | "expiresAt" | "conversationId"
    > &
      Partial<Pick<Question, "canSettle">>,
  ): number {
    return Number(
      this.db
        .prepare(
          `INSERT INTO questions (bot_id, text, action, status, created_at, expires_at, can_settle)
           VALUES (?, ?, ?, 'open', ?, ?, ?)`,
        )
        .run(
          question.botId,
          question.text,
          JSON.stringify({
            argv: question.argv,
            stdin: question.stdin,
            conversationId: question.conversationId,
          }),
          question.createdAt,
          question.expiresAt,
          question.canSettle ? 1 : 0,
        ).lastInsertRowid,
    );
  }

  openQuestions(botId: string): ReadonlyArray<Question> {
    return (
      this.db
        .prepare("SELECT * FROM questions WHERE bot_id = ? AND status = 'open' ORDER BY id")
        .all(botId) as Row[]
    ).map(toQuestion);
  }

  /** Claims an open, unexpired question once; null when it was answered or has expired. */
  answerQuestion(botId: string, id: number, status: "approved" | "declined", at: string) {
    const claimed = this.db
      .prepare(
        "UPDATE questions SET status = ? WHERE id = ? AND bot_id = ? AND status = 'open' AND expires_at > ?",
      )
      .run(status, id, botId, at);
    if (Number(claimed.changes) === 0) return null;
    const row = this.db.prepare("SELECT * FROM questions WHERE id = ?").get(id) as Row;
    return toQuestion(row);
  }

  setQuestionResult(id: number, result: string) {
    this.db.prepare("UPDATE questions SET result = ? WHERE id = ?").run(result, id);
  }

  /** Expires open questions past their time and returns them. */
  expireQuestions(at: string): ReadonlyArray<Question> {
    const due = (
      this.db
        .prepare("SELECT * FROM questions WHERE status = 'open' AND expires_at <= ?")
        .all(at) as Row[]
    ).map(toQuestion);
    const expire = this.db.prepare("UPDATE questions SET status = 'expired' WHERE id = ?");
    for (const question of due) expire.run(question.id);
    return due;
  }
  recordSent(botId: string, channelId: string, messageId: string, at: string) {
    return this.db
      .prepare(
        "INSERT OR IGNORE INTO sent_messages (channel_id, message_id, bot_id, sent_at) VALUES (?, ?, ?, ?)",
      )
      .run(channelId, messageId, botId, at);
  }

  sentByBots(channelId: string, messageIds: ReadonlyArray<string>): ReadonlySet<string> {
    const check = this.db.prepare(
      "SELECT 1 FROM sent_messages WHERE channel_id = ? AND message_id = ?",
    );
    return new Set(messageIds.filter((id) => check.get(channelId, id) !== undefined));
  }

  listMentions(channelId: string): ReadonlyArray<MentionMark> {
    return (
      this.db.prepare("SELECT * FROM mentions WHERE channel_id = ?").all(channelId) as Row[]
    ).map(toMention);
  }

  dueMentions(at: string): ReadonlyArray<MentionMark> {
    return (
      this.db
        .prepare("SELECT * FROM mentions WHERE due_at IS NOT NULL AND due_at <= ? ORDER BY due_at")
        .all(at) as Row[]
    ).map(toMention);
  }

  markMentionPending(
    channelId: string,
    conversationId: string,
    pendingAt: string,
    dueAt: string,
    handledThrough: string,
  ) {
    return this.db
      .prepare(
        `INSERT INTO mentions (channel_id, conversation_id, handled_through, pending_at, due_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (channel_id, conversation_id) DO UPDATE SET
         pending_at = excluded.pending_at,
         due_at = COALESCE(mentions.due_at, excluded.due_at)`,
      )
      .run(channelId, conversationId, handledThrough, pendingAt, dueAt);
  }

  delayMention(channelId: string, conversationId: string, dueAt: string) {
    return this.db
      .prepare("UPDATE mentions SET due_at = ? WHERE channel_id = ? AND conversation_id = ?")
      .run(dueAt, channelId, conversationId);
  }

  markMentionHandled(channelId: string, conversationId: string, through: string) {
    return this.db
      .prepare(
        `INSERT INTO mentions (channel_id, conversation_id, handled_through) VALUES (?, ?, ?)
       ON CONFLICT (channel_id, conversation_id) DO UPDATE SET
         handled_through = CASE
           WHEN is_later_mention_time(excluded.handled_through, mentions.handled_through)
             THEN excluded.handled_through
           ELSE mentions.handled_through
         END,
         pending_at = NULL, due_at = NULL`,
      )
      .run(channelId, conversationId, through);
  }
}

export const make = Effect.fn("BotStore.make")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (filePath !== ":memory:") {
    yield* fs
      .makeDirectory(path.dirname(filePath), { recursive: true })
      .pipe(
        Effect.mapError(
          (cause) => new BotStoreError({ operation: "mkdir", path: filePath, cause }),
        ),
      );
  }
  const { database, close } = yield* Effect.acquireRelease(
    Effect.try({
      try: () => {
        const db = new NodeSqlite.DatabaseSync(filePath);
        let database: BotDatabase;
        try {
          database = new BotDatabase(db);
        } catch (cause) {
          db.close();
          throw cause;
        }
        let closed = false;
        const close = Effect.fn("BotStore.close")(() =>
          Effect.try({
            try: () => {
              if (!closed) {
                db.close();
                closed = true;
              }
            },
            catch: (cause) => new BotStoreError({ operation: "close", path: filePath, cause }),
          }),
        );
        return { database, close };
      },
      catch: (cause) => new BotStoreError({ operation: "open", path: filePath, cause }),
    }),
    ({ close }) => close().pipe(Effect.orDie),
  );
  return BotStore.of({
    close,
    failMemoryBatch: Effect.fn("BotStore.failMemoryBatch")(
      (...args: Parameters<BotDatabase["failMemoryBatch"]>) =>
        Effect.try({
          try: () => database.failMemoryBatch(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "failMemoryBatch", path: filePath, cause }),
        }),
    ),
    getMemoryState: Effect.fn("BotStore.getMemoryState")(
      (...args: Parameters<BotDatabase["getMemoryState"]>) =>
        Effect.try({
          try: () => database.getMemoryState(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "getMemoryState", path: filePath, cause }),
        }),
    ),
    writeMemoryState: Effect.fn("BotStore.writeMemoryState")(
      (...args: Parameters<BotDatabase["writeMemoryState"]>) =>
        Effect.try({
          try: () => database.writeMemoryState(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "writeMemoryState", path: filePath, cause }),
        }),
    ),
    addMemoryInput: Effect.fn("BotStore.addMemoryInput")(
      (...args: Parameters<BotDatabase["addMemoryInput"]>) =>
        Effect.try({
          try: () => database.addMemoryInput(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "addMemoryInput", path: filePath, cause }),
        }),
    ),
    memoryBatch: Effect.fn("BotStore.memoryBatch")(
      (...args: Parameters<BotDatabase["memoryBatch"]>) =>
        Effect.try({
          try: () => database.memoryBatch(...args),
          catch: (cause) => new BotStoreError({ operation: "memoryBatch", path: filePath, cause }),
        }),
    ),
    completeMemoryBatch: Effect.fn("BotStore.completeMemoryBatch")(
      (...args: Parameters<BotDatabase["completeMemoryBatch"]>) =>
        Effect.try({
          try: () => database.completeMemoryBatch(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "completeMemoryBatch", path: filePath, cause }),
        }),
    ),
    listBots: Effect.fn("BotStore.listBots")((...args: Parameters<BotDatabase["listBots"]>) =>
      Effect.try({
        try: () => database.listBots(...args),
        catch: (cause) => new BotStoreError({ operation: "listBots", path: filePath, cause }),
      }),
    ),
    listBotSummaries: Effect.fn("BotStore.listBotSummaries")(() =>
      Effect.try({
        try: () => database.listBotSummaries(),
        catch: (cause) =>
          new BotStoreError({ operation: "listBotSummaries", path: filePath, cause }),
      }),
    ),
    reorderBots: Effect.fn("BotStore.reorderBots")((positions: ReorderBotsInput["positions"]) =>
      Effect.try({
        try: () => database.reorderBots(positions),
        catch: (cause) => new BotStoreError({ operation: "reorderBots", path: filePath, cause }),
      }),
    ),
    getBotChatHeader: Effect.fn("BotStore.getBotChatHeader")((id: string) =>
      Effect.try({
        try: () => database.getBotChatHeader(id),
        catch: (cause) =>
          new BotStoreError({ operation: "getBotChatHeader", path: filePath, cause }),
      }),
    ),
    getBot: Effect.fn("BotStore.getBot")((...args: Parameters<BotDatabase["getBot"]>) =>
      Effect.try({
        try: () => database.getBot(...args),
        catch: (cause) => new BotStoreError({ operation: "getBot", path: filePath, cause }),
      }),
    ),
    createBot: Effect.fn("BotStore.createBot")((...args: Parameters<BotDatabase["createBot"]>) =>
      Effect.try({
        try: () => database.createBot(...args),
        catch: (cause) => new BotStoreError({ operation: "createBot", path: filePath, cause }),
      }),
    ),
    deleteBot: Effect.fn("BotStore.deleteBot")((...args: Parameters<BotDatabase["deleteBot"]>) =>
      Effect.try({
        try: () => database.deleteBot(...args),
        catch: (cause) => new BotStoreError({ operation: "deleteBot", path: filePath, cause }),
      }),
    ),
    countTurn: Effect.fn("BotStore.countTurn")((...args: Parameters<BotDatabase["countTurn"]>) =>
      Effect.try({
        try: () => database.countTurn(...args),
        catch: (cause) => new BotStoreError({ operation: "countTurn", path: filePath, cause }),
      }),
    ),
    noteBudgetSpent: Effect.fn("BotStore.noteBudgetSpent")(
      (...args: Parameters<BotDatabase["noteBudgetSpent"]>) =>
        Effect.try({
          try: () => database.noteBudgetSpent(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "noteBudgetSpent", path: filePath, cause }),
        }),
    ),
    setProfile: Effect.fn("BotStore.setProfile")((...args: Parameters<BotDatabase["setProfile"]>) =>
      Effect.try({
        try: () => database.setProfile(...args),
        catch: (cause) => new BotStoreError({ operation: "setProfile", path: filePath, cause }),
      }),
    ),
    seenModel: Effect.fn("BotStore.seenModel")((...args: Parameters<BotDatabase["seenModel"]>) =>
      Effect.try({
        try: () => database.seenModel(...args),
        catch: (cause) => new BotStoreError({ operation: "seenModel", path: filePath, cause }),
      }),
    ),
    setPaused: Effect.fn("BotStore.setPaused")((...args: Parameters<BotDatabase["setPaused"]>) =>
      Effect.try({
        try: () => database.setPaused(...args),
        catch: (cause) => new BotStoreError({ operation: "setPaused", path: filePath, cause }),
      }),
    ),
    setSettings: Effect.fn("BotStore.setSettings")(
      (...args: Parameters<BotDatabase["setSettings"]>) =>
        Effect.try({
          try: () => database.setSettings(...args),
          catch: (cause) => new BotStoreError({ operation: "setSettings", path: filePath, cause }),
        }),
    ),
    seenPacket: Effect.fn("BotStore.seenPacket")((...args: Parameters<BotDatabase["seenPacket"]>) =>
      Effect.try({
        try: () => database.seenPacket(...args),
        catch: (cause) => new BotStoreError({ operation: "seenPacket", path: filePath, cause }),
      }),
    ),
    setSeenPacket: Effect.fn("BotStore.setSeenPacket")(
      (...args: Parameters<BotDatabase["setSeenPacket"]>) =>
        Effect.try({
          try: () => database.setSeenPacket(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "setSeenPacket", path: filePath, cause }),
        }),
    ),
    setWorkThread: Effect.fn("BotStore.setWorkThread")(
      (...args: Parameters<BotDatabase["setWorkThread"]>) =>
        Effect.try({
          try: () => database.setWorkThread(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "setWorkThread", path: filePath, cause }),
        }),
    ),
    addChat: Effect.fn("BotStore.addChat")((...args: Parameters<BotDatabase["addChat"]>) =>
      Effect.try({
        try: () => database.addChat(...args),
        catch: (cause) => new BotStoreError({ operation: "addChat", path: filePath, cause }),
      }),
    ),
    hasChat: Effect.fn("BotStore.hasChat")((...args: Parameters<BotDatabase["hasChat"]>) =>
      Effect.try({
        try: () => database.hasChat(...args),
        catch: (cause) => new BotStoreError({ operation: "hasChat", path: filePath, cause }),
      }),
    ),
    turnPosted: Effect.fn("BotStore.turnPosted")((...args: Parameters<BotDatabase["turnPosted"]>) =>
      Effect.try({
        try: () => database.turnPosted(...args),
        catch: (cause) => new BotStoreError({ operation: "turnPosted", path: filePath, cause }),
      }),
    ),
    registerRenders: Effect.fn("BotStore.registerRenders")(
      (...args: Parameters<BotDatabase["registerRenders"]>) =>
        Effect.try({
          try: () => database.registerRenders(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "registerRenders", path: filePath, cause }),
        }),
    ),
    pendingRenders: Effect.fn("BotStore.pendingRenders")(
      (...args: Parameters<BotDatabase["pendingRenders"]>) =>
        Effect.try({
          try: () => database.pendingRenders(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "pendingRenders", path: filePath, cause }),
        }),
    ),
    say: Effect.fn("BotStore.say")((...args: Parameters<BotDatabase["say"]>) =>
      Effect.try({
        try: () => database.say(...args),
        catch: (cause) => new BotStoreError({ operation: "say", path: filePath, cause }),
      }),
    ),
    postedRenderIds: Effect.fn("BotStore.postedRenderIds")(
      (...args: Parameters<BotDatabase["postedRenderIds"]>) =>
        Effect.try({
          try: () => database.postedRenderIds(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "postedRenderIds", path: filePath, cause }),
        }),
    ),
    recentChat: Effect.fn("BotStore.recentChat")((...args: Parameters<BotDatabase["recentChat"]>) =>
      Effect.try({
        try: () => database.recentChat(...args),
        catch: (cause) => new BotStoreError({ operation: "recentChat", path: filePath, cause }),
      }),
    ),
    chatPage: Effect.fn("BotStore.chatPage")((...args: Parameters<BotDatabase["chatPage"]>) =>
      Effect.try({
        try: () => database.chatPage(...args),
        catch: (cause) => new BotStoreError({ operation: "chatPage", path: filePath, cause }),
      }),
    ),
    chatPageAroundMessage: Effect.fn("BotStore.chatPageAroundMessage")(
      (...args: Parameters<BotDatabase["chatPageAroundMessage"]>) =>
        Effect.try({
          try: () => database.chatPageAroundMessage(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "chatPageAroundMessage", path: filePath, cause }),
        }),
    ),
    cancelWaitingMessage: Effect.fn("BotStore.cancelWaitingMessage")(
      (botId: string, messageId: string) =>
        Effect.try({
          try: () => database.cancelWaitingMessage(botId, messageId),
          catch: (cause) =>
            new BotStoreError({ operation: "cancelWaitingMessage", path: filePath, cause }),
        }),
    ),
    conversationThroughMessage: Effect.fn("BotStore.conversationThroughMessage")(
      (...args: Parameters<BotDatabase["conversationThroughMessage"]>) =>
        Effect.try({
          try: () => database.conversationThroughMessage(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "conversationThroughMessage", path: filePath, cause }),
        }),
    ),
    routineReports: Effect.fn("BotStore.routineReports")(
      (...args: Parameters<BotDatabase["routineReports"]>) =>
        Effect.try({
          try: () => database.routineReports(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "routineReports", path: filePath, cause }),
        }),
    ),
    recentConversation: Effect.fn("BotStore.recentConversation")(
      (...args: Parameters<BotDatabase["recentConversation"]>) =>
        Effect.try({
          try: () => database.recentConversation(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "recentConversation", path: filePath, cause }),
        }),
    ),
    unseenCount: Effect.fn("BotStore.unseenCount")(
      (...args: Parameters<BotDatabase["unseenCount"]>) =>
        Effect.try({
          try: () => database.unseenCount(...args),
          catch: (cause) => new BotStoreError({ operation: "unseenCount", path: filePath, cause }),
        }),
    ),
    markSeen: Effect.fn("BotStore.markSeen")((...args: Parameters<BotDatabase["markSeen"]>) =>
      Effect.try({
        try: () => database.markSeen(...args),
        catch: (cause) => new BotStoreError({ operation: "markSeen", path: filePath, cause }),
      }),
    ),
    waitingMessages: Effect.fn("BotStore.waitingMessages")(
      (...args: Parameters<BotDatabase["waitingMessages"]>) =>
        Effect.try({
          try: () => database.waitingMessages(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "waitingMessages", path: filePath, cause }),
        }),
    ),
    waitingMessage: Effect.fn("BotStore.waitingMessage")((botId: string, messageId: string) =>
      Effect.try({
        try: () => database.waitingMessage(botId, messageId),
        catch: (cause) => new BotStoreError({ operation: "waitingMessage", path: filePath, cause }),
      }),
    ),
    turnUserWords: Effect.fn("BotStore.turnUserWords")(
      (...args: Parameters<BotDatabase["turnUserWords"]>) =>
        Effect.try({
          try: () => database.turnUserWords(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "turnUserWords", path: filePath, cause }),
        }),
    ),
    getTurn: Effect.fn("BotStore.getTurn")((...args: Parameters<BotDatabase["getTurn"]>) =>
      Effect.try({
        try: () => database.getTurn(...args),
        catch: (cause) => new BotStoreError({ operation: "getTurn", path: filePath, cause }),
      }),
    ),
    listTurns: Effect.fn("BotStore.listTurns")((...args: Parameters<BotDatabase["listTurns"]>) =>
      Effect.try({
        try: () => database.listTurns(...args),
        catch: (cause) => new BotStoreError({ operation: "listTurns", path: filePath, cause }),
      }),
    ),
    rebindTurnRun: Effect.fn("BotStore.rebindTurnRun")(
      (...args: Parameters<BotDatabase["rebindTurnRun"]>) =>
        Effect.try({
          try: () => database.rebindTurnRun(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "rebindTurnRun", path: filePath, cause }),
        }),
    ),
    startTurn: Effect.fn("BotStore.startTurn")((...args: Parameters<BotDatabase["startTurn"]>) =>
      Effect.try({
        try: () => database.startTurn(...args),
        catch: (cause) => new BotStoreError({ operation: "startTurn", path: filePath, cause }),
      }),
    ),
    markAnswered: Effect.fn("BotStore.markAnswered")(
      (...args: Parameters<BotDatabase["markAnswered"]>) =>
        Effect.try({
          try: () => database.markAnswered(...args),
          catch: (cause) => new BotStoreError({ operation: "markAnswered", path: filePath, cause }),
        }),
    ),
    markSaid: Effect.fn("BotStore.markSaid")((...args: Parameters<BotDatabase["markSaid"]>) =>
      Effect.try({
        try: () => database.markSaid(...args),
        catch: (cause) => new BotStoreError({ operation: "markSaid", path: filePath, cause }),
      }),
    ),
    turnRoutineMessageIdForRoutine: Effect.fn("BotStore.turnRoutineMessageIdForRoutine")(
      (...args: Parameters<BotDatabase["turnRoutineMessageIdForRoutine"]>) =>
        Effect.try({
          try: () => database.turnRoutineMessageIdForRoutine(...args),
          catch: (cause) =>
            new BotStoreError({
              operation: "turnRoutineMessageIdForRoutine",
              path: filePath,
              cause,
            }),
        }),
    ),
    turnReplyRoutineMessageId: Effect.fn("BotStore.turnReplyRoutineMessageId")(
      (...args: Parameters<BotDatabase["turnReplyRoutineMessageId"]>) =>
        Effect.try({
          try: () => database.turnReplyRoutineMessageId(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "turnReplyRoutineMessageId", path: filePath, cause }),
        }),
    ),
    quietRoutineMessageIds: Effect.fn("BotStore.quietRoutineMessageIds")(
      (...args: Parameters<BotDatabase["quietRoutineMessageIds"]>) =>
        Effect.try({
          try: () => database.quietRoutineMessageIds(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "quietRoutineMessageIds", path: filePath, cause }),
        }),
    ),
    endTurn: Effect.fn("BotStore.endTurn")((...args: Parameters<BotDatabase["endTurn"]>) =>
      Effect.try({
        try: () => database.endTurn(...args),
        catch: (cause) => new BotStoreError({ operation: "endTurn", path: filePath, cause }),
      }),
    ),
    workingSince: Effect.fn("BotStore.workingSince")(
      (...args: Parameters<BotDatabase["workingSince"]>) =>
        Effect.try({
          try: () => database.workingSince(...args),
          catch: (cause) => new BotStoreError({ operation: "workingSince", path: filePath, cause }),
        }),
    ),
    assignFollowUp: Effect.fn("BotStore.assignFollowUp")(
      (...args: Parameters<BotDatabase["assignFollowUp"]>) =>
        Effect.try({
          try: () => database.assignFollowUp(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "assignFollowUp", path: filePath, cause }),
        }),
    ),
    listFollowUps: Effect.fn("BotStore.listFollowUps")(
      (...args: Parameters<BotDatabase["listFollowUps"]>) =>
        Effect.try({
          try: () => database.listFollowUps(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "listFollowUps", path: filePath, cause }),
        }),
    ),
    reconcileFollowUp: Effect.fn("BotStore.reconcileFollowUp")(
      (...args: Parameters<BotDatabase["reconcileFollowUp"]>) =>
        Effect.try({
          try: () => database.reconcileFollowUp(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "reconcileFollowUp", path: filePath, cause }),
        }),
    ),
    listActiveItemIds: Effect.fn("BotStore.listActiveItemIds")(
      (...args: Parameters<BotDatabase["listActiveItemIds"]>) =>
        Effect.try({
          try: () => database.listActiveItemIds(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "listActiveItemIds", path: filePath, cause }),
        }),
    ),
    listSuccessfulRoutineFirings: Effect.fn("BotStore.listSuccessfulRoutineFirings")(
      (...args: Parameters<BotDatabase["listSuccessfulRoutineFirings"]>) =>
        Effect.try({
          try: () => database.listSuccessfulRoutineFirings(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "listSuccessfulRoutineFirings", path: filePath, cause }),
        }),
    ),
    observeUserMessage: Effect.fn("BotStore.observeUserMessage")(
      (...args: Parameters<BotDatabase["observeUserMessage"]>) =>
        Effect.try({
          try: () => database.observeUserMessage(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "observeUserMessage", path: filePath, cause }),
        }),
    ),
    recordRoutineWorkerMessage: Effect.fn("BotStore.recordRoutineWorkerMessage")(
      (...args: Parameters<BotDatabase["recordRoutineWorkerMessage"]>) =>
        Effect.try({
          try: () => database.recordRoutineWorkerMessage(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "recordRoutineWorkerMessage", path: filePath, cause }),
        }),
    ),
    routineWorkerFiring: Effect.fn("BotStore.routineWorkerFiring")(
      (...args: Parameters<BotDatabase["routineWorkerFiring"]>) =>
        Effect.try({
          try: () => database.routineWorkerFiring(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "routineWorkerFiring", path: filePath, cause }),
        }),
    ),
    recordRoutineWorkerResult: Effect.fn("BotStore.recordRoutineWorkerResult")(
      (...args: Parameters<BotDatabase["recordRoutineWorkerResult"]>) =>
        Effect.try({
          try: () => database.recordRoutineWorkerResult(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "recordRoutineWorkerResult", path: filePath, cause }),
        }),
    ),
    holdWorkerRun: Effect.fn("BotStore.holdWorkerRun")(
      (...args: Parameters<BotDatabase["holdWorkerRun"]>) =>
        Effect.try({
          try: () => database.holdWorkerRun(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "holdWorkerRun", path: filePath, cause }),
        }),
    ),
    markWorkerRunReported: Effect.fn("BotStore.markWorkerRunReported")(
      (...args: Parameters<BotDatabase["markWorkerRunReported"]>) =>
        Effect.try({
          try: () => database.markWorkerRunReported(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "markWorkerRunReported", path: filePath, cause }),
        }),
    ),
    workerRunWasReported: Effect.fn("BotStore.workerRunWasReported")(
      (...args: Parameters<BotDatabase["workerRunWasReported"]>) =>
        Effect.try({
          try: () => database.workerRunWasReported(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "workerRunWasReported", path: filePath, cause }),
        }),
    ),
    listItems: Effect.fn("BotStore.listItems")((...args: Parameters<BotDatabase["listItems"]>) =>
      Effect.try({
        try: () => database.listItems(...args),
        catch: (cause) => new BotStoreError({ operation: "listItems", path: filePath, cause }),
      }),
    ),
    addItem: Effect.fn("BotStore.addItem")((...args: Parameters<BotDatabase["addItem"]>) =>
      Effect.try({
        try: () => database.addItem(...args),
        catch: (cause) => new BotStoreError({ operation: "addItem", path: filePath, cause }),
      }),
    ),
    updateItem: Effect.fn("BotStore.updateItem")((...args: Parameters<BotDatabase["updateItem"]>) =>
      Effect.try({
        try: () => database.updateItem(...args),
        catch: (cause) => new BotStoreError({ operation: "updateItem", path: filePath, cause }),
      }),
    ),
    setAsideStale: Effect.fn("BotStore.setAsideStale")(
      (...args: Parameters<BotDatabase["setAsideStale"]>) =>
        Effect.try({
          try: () => database.setAsideStale(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "setAsideStale", path: filePath, cause }),
        }),
    ),
    listLegacyMemory: Effect.fn("BotStore.listLegacyMemory")(
      (...args: Parameters<BotDatabase["listLegacyMemory"]>) =>
        Effect.try({
          try: () => database.listLegacyMemory(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "listLegacyMemory", path: filePath, cause }),
        }),
    ),
    clearLegacyMemory: Effect.fn("BotStore.clearLegacyMemory")(
      (...args: Parameters<BotDatabase["clearLegacyMemory"]>) =>
        Effect.try({
          try: () => database.clearLegacyMemory(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "clearLegacyMemory", path: filePath, cause }),
        }),
    ),
    listRoutineWorkerCandidates: Effect.fn("BotStore.listRoutineWorkerCandidates")(
      (...args: Parameters<BotDatabase["listRoutineWorkerCandidates"]>) =>
        Effect.try({
          try: () => database.listRoutineWorkerCandidates(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "listRoutineWorkerCandidates", path: filePath, cause }),
        }),
    ),
    listRoutines: Effect.fn("BotStore.listRoutines")(
      (...args: Parameters<BotDatabase["listRoutines"]>) =>
        Effect.try({
          try: () => database.listRoutines(...args),
          catch: (cause) => new BotStoreError({ operation: "listRoutines", path: filePath, cause }),
        }),
    ),
    addRoutine: Effect.fn("BotStore.addRoutine")((...args: Parameters<BotDatabase["addRoutine"]>) =>
      Effect.try({
        try: () => database.addRoutine(...args),
        catch: (cause) => new BotStoreError({ operation: "addRoutine", path: filePath, cause }),
      }),
    ),
    updateRoutine: Effect.fn("BotStore.updateRoutine")(
      (...args: Parameters<BotDatabase["updateRoutine"]>) =>
        Effect.try({
          try: () => database.updateRoutine(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "updateRoutine", path: filePath, cause }),
        }),
    ),
    removeRoutine: Effect.fn("BotStore.removeRoutine")(
      (...args: Parameters<BotDatabase["removeRoutine"]>) =>
        Effect.try({
          try: () => database.removeRoutine(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "removeRoutine", path: filePath, cause }),
        }),
    ),
    listThreads: Effect.fn("BotStore.listThreads")(
      (...args: Parameters<BotDatabase["listThreads"]>) =>
        Effect.try({
          try: () => database.listThreads(...args),
          catch: (cause) => new BotStoreError({ operation: "listThreads", path: filePath, cause }),
        }),
    ),
    findOriginByThreadId: Effect.fn("BotStore.findOriginByThreadId")(
      (...args: Parameters<BotDatabase["findOriginByThreadId"]>) =>
        Effect.try({
          try: () => database.findOriginByThreadId(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "findOriginByThreadId", path: filePath, cause }),
        }),
    ),
    getThread: Effect.fn("BotStore.getThread")((...args: Parameters<BotDatabase["getThread"]>) =>
      Effect.try({
        try: () => database.getThread(...args),
        catch: (cause) => new BotStoreError({ operation: "getThread", path: filePath, cause }),
      }),
    ),
    updateThread: Effect.fn("BotStore.updateThread")(
      (...args: Parameters<BotDatabase["updateThread"]>) =>
        Effect.try({
          try: () => database.updateThread(...args),
          catch: (cause) => new BotStoreError({ operation: "updateThread", path: filePath, cause }),
        }),
    ),
    recordRoutineSend: Effect.fn("BotStore.recordRoutineSend")(
      (...args: Parameters<BotDatabase["recordRoutineSend"]>) =>
        Effect.try({
          try: () => database.recordRoutineSend(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "recordRoutineSend", path: filePath, cause }),
        }),
    ),
    resolveThreadRunRoutine: Effect.fn("BotStore.resolveThreadRunRoutine")(
      (...args: Parameters<BotDatabase["resolveThreadRunRoutine"]>) =>
        Effect.try({
          try: () => database.resolveThreadRunRoutine(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "resolveThreadRunRoutine", path: filePath, cause }),
        }),
    ),
    firstUserWords: Effect.fn("BotStore.firstUserWords")(
      (...args: Parameters<BotDatabase["firstUserWords"]>) =>
        Effect.try({
          try: () => database.firstUserWords(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "firstUserWords", path: filePath, cause }),
        }),
    ),
    forwardedUserWords: Effect.fn("BotStore.forwardedUserWords")(
      (...args: Parameters<BotDatabase["forwardedUserWords"]>) =>
        Effect.try({
          try: () => database.forwardedUserWords(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "forwardedUserWords", path: filePath, cause }),
        }),
    ),
    recordForwardedUserWords: Effect.fn("BotStore.recordForwardedUserWords")(
      (...args: Parameters<BotDatabase["recordForwardedUserWords"]>) =>
        Effect.try({
          try: () => database.recordForwardedUserWords(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "recordForwardedUserWords", path: filePath, cause }),
        }),
    ),
    addThread: Effect.fn("BotStore.addThread")((...args: Parameters<BotDatabase["addThread"]>) =>
      Effect.try({
        try: () => database.addThread(...args),
        catch: (cause) =>
          isBotRejection(cause)
            ? cause
            : new BotStoreError({ operation: "addThread", path: filePath, cause }),
      }),
    ),
    removeThread: Effect.fn("BotStore.removeThread")(
      (...args: Parameters<BotDatabase["removeThread"]>) =>
        Effect.try({
          try: () => database.removeThread(...args),
          catch: (cause) => new BotStoreError({ operation: "removeThread", path: filePath, cause }),
        }),
    ),
    enqueueDueRoutine: Effect.fn("BotStore.enqueueDueRoutine")(
      (...args: Parameters<BotDatabase["enqueueDueRoutine"]>) =>
        Effect.try({
          try: () => database.enqueueDueRoutine(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "enqueueDueRoutine", path: filePath, cause }),
        }),
    ),
    enqueue: Effect.fn("BotStore.enqueue")((...args: Parameters<BotDatabase["enqueue"]>) =>
      Effect.try({
        try: () => database.enqueue(...args),
        catch: (cause) => new BotStoreError({ operation: "enqueue", path: filePath, cause }),
      }),
    ),
    queued: Effect.fn("BotStore.queued")((...args: Parameters<BotDatabase["queued"]>) =>
      Effect.try({
        try: () => database.queued(...args),
        catch: (cause) => new BotStoreError({ operation: "queued", path: filePath, cause }),
      }),
    ),
    addQuestion: Effect.fn("BotStore.addQuestion")(
      (...args: Parameters<BotDatabase["addQuestion"]>) =>
        Effect.try({
          try: () => database.addQuestion(...args),
          catch: (cause) => new BotStoreError({ operation: "addQuestion", path: filePath, cause }),
        }),
    ),
    openQuestions: Effect.fn("BotStore.openQuestions")(
      (...args: Parameters<BotDatabase["openQuestions"]>) =>
        Effect.try({
          try: () => database.openQuestions(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "openQuestions", path: filePath, cause }),
        }),
    ),
    answerQuestion: Effect.fn("BotStore.answerQuestion")(
      (...args: Parameters<BotDatabase["answerQuestion"]>) =>
        Effect.try({
          try: () => database.answerQuestion(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "answerQuestion", path: filePath, cause }),
        }),
    ),
    setQuestionResult: Effect.fn("BotStore.setQuestionResult")(
      (...args: Parameters<BotDatabase["setQuestionResult"]>) =>
        Effect.try({
          try: () => database.setQuestionResult(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "setQuestionResult", path: filePath, cause }),
        }),
    ),
    expireQuestions: Effect.fn("BotStore.expireQuestions")(
      (...args: Parameters<BotDatabase["expireQuestions"]>) =>
        Effect.try({
          try: () => database.expireQuestions(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "expireQuestions", path: filePath, cause }),
        }),
    ),
    recordSent: Effect.fn("BotStore.recordSent")((...args: Parameters<BotDatabase["recordSent"]>) =>
      Effect.try({
        try: () => database.recordSent(...args),
        catch: (cause) => new BotStoreError({ operation: "recordSent", path: filePath, cause }),
      }),
    ),
    sentByBots: Effect.fn("BotStore.sentByBots")((...args: Parameters<BotDatabase["sentByBots"]>) =>
      Effect.try({
        try: () => database.sentByBots(...args),
        catch: (cause) => new BotStoreError({ operation: "sentByBots", path: filePath, cause }),
      }),
    ),
    listMentions: Effect.fn("BotStore.listMentions")(
      (...args: Parameters<BotDatabase["listMentions"]>) =>
        Effect.try({
          try: () => database.listMentions(...args),
          catch: (cause) => new BotStoreError({ operation: "listMentions", path: filePath, cause }),
        }),
    ),
    dueMentions: Effect.fn("BotStore.dueMentions")(
      (...args: Parameters<BotDatabase["dueMentions"]>) =>
        Effect.try({
          try: () => database.dueMentions(...args),
          catch: (cause) => new BotStoreError({ operation: "dueMentions", path: filePath, cause }),
        }),
    ),
    markMentionPending: Effect.fn("BotStore.markMentionPending")(
      (...args: Parameters<BotDatabase["markMentionPending"]>) =>
        Effect.try({
          try: () => database.markMentionPending(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "markMentionPending", path: filePath, cause }),
        }),
    ),
    delayMention: Effect.fn("BotStore.delayMention")(
      (...args: Parameters<BotDatabase["delayMention"]>) =>
        Effect.try({
          try: () => database.delayMention(...args),
          catch: (cause) => new BotStoreError({ operation: "delayMention", path: filePath, cause }),
        }),
    ),
    markMentionHandled: Effect.fn("BotStore.markMentionHandled")(
      (...args: Parameters<BotDatabase["markMentionHandled"]>) =>
        Effect.try({
          try: () => database.markMentionHandled(...args),
          catch: (cause) =>
            new BotStoreError({ operation: "markMentionHandled", path: filePath, cause }),
        }),
    ),
  });
});
