/**
 * Chat channels as a connector kind: each channel the inbox has switched on is an instance whose
 * id is its command (`t3bot lark send …`). Reads and sends go through the inbox; what goes out is
 * the user's own message.
 */
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";

import {
  channelAccess,
  type ChannelStatus,
  type ChannelView,
  type HubEvent,
} from "../../../channels/hub.ts";
import { delegationLock, InboxOperations } from "../../../inbox/operations.ts";
import { InboxRuntime } from "../../../inbox/InboxRuntime.ts";
import { requestMemory } from "../../memoryRuns.ts";
import { BotRuntime } from "../../BotRuntime.ts";
import { decode } from "../../operations.ts";
import { connectorSettings, followUpKey } from "../../store.ts";
import { textOf, toolError, type Action, type Connector, type Instance } from "../types.ts";
import {
  channelName,
  chatConfig,
  configuredChannels,
  describeReply,
  fireDueMentions,
  listConversations,
  mentionBotFor,
  readMessages,
  READ_LIMIT,
  resolveConversation,
  scanMentions,
  sendAsUser,
} from "./chat.ts";

const SEND_CHARS = 20_000;

/** Why a channel is not fully usable, in the bot's and the user's terms. */
const STATUS_REASONS: Partial<Record<ChannelStatus, string>> = {
  needs_login: "sign-in needed in the chat app: reading works, sending does not",
  unreachable:
    "the chat adapter is unreachable: reading shows what was fetched last, sending fails",
  token_missing: "the chat adapter's token is missing",
  unauthorized: "the chat adapter refused its token",
  incompatible: "the chat adapter speaks another protocol version",
};

const toInstance = (channel: ChannelView): Omit<Instance, "kind"> => {
  const access = channelAccess(channel.status);
  return {
    id: channel.id,
    name: channelName(channel),
    status: !access.read ? "down" : !access.send || access.stale ? "degraded" : "ok",
    reason: STATUS_REASONS[channel.status] ?? null,
    operations: [{ id: "send", label: "Send messages" }],
  };
};

const pad = (words: string) => `  ${words.padEnd(31)}`;

const help = (instance: Instance) => {
  const id = instance.id;
  return [
    `  ${id}: ${instance.name}, the user's chat app; everything you send there is the user's message`,
    `${pad(`${id} unread`)}conversations with unread messages or mentions of the user`,
    `${pad(`${id} list [--query <name>]`)}recent conversations; each line starts with its id`,
    `  ${id} read <conversation> [--limit n] [--before <cursor>] [--root <message>]`,
    `${pad("")}newest messages, oldest first; --root reads one reply thread`,
    `  ${id} draft <item> [--reply-to <message>] <text> | -`,
    `${pad("")}writes an Inbox follow-up draft and asks before sending it`,
    `  ${id} send <conversation> [--reply-to <message>] <text> | -`,
    `${pad("")}sends as the user, in that message's thread with --reply-to;`,
    `${pad("")}@Name of someone in the conversation notifies them`,
    `${pad("")}<conversation> is an id or an exact name`,
  ].join("\n");
};

const brief: Connector["brief"] = (instance, settings) => {
  const id = instance.id;
  const config = chatConfig(settings);
  return [
    `- \`${id}\` is the user's chat app ${instance.name}: read it with \`${id} unread\`, \`${id} list\` and`,
    `  \`${id} read\`. Nobody there knows you exist: what you send with \`${id} send\` goes out as the`,
    `  user, so send only what they would. Sending ${settings.permissions.send === "allow" ? "goes out at once" : "asks the user first"}.`,
    "  A `followup.assigned` event gives you an item and its channel, conversation, anchor and scope. Read that context.",
    `  For follow-ups use \`${id} draft <item>\`, never send directly. A draft always asks for approval.`,
    "  When the user asks you to reply to the chat conversation, submit the reply with draft even if you also acknowledge them here.",
    "  Read linked Agent threads with `thread read`; attach new workers with `thread start --item`.",
    ...(config.mentions
      ? [
          `  You handle the user's @-mentions in ${instance.name}. When one wakes you, read around it,`,
          "  then tell the user what needs them, draft a reply, or start a thread for real work. A",
          "  mention that needs nothing ends with NO_REPLY.",
        ]
      : []),
  ];
};

const resolve: Connector["resolve"] = Effect.fn("ForkBot.chat.resolve")(function* (call) {
  const id = call.instance.id;
  const channel = (yield* configuredChannels()).find((candidate) => candidate.id === id);
  if (channel === undefined) return yield* toolError(`No channel "${id}" here.`);
  switch (call.operation) {
    case "unread":
      return {
        effect: "read",
        run: listConversations(channel, { unreadOnly: true }),
      } satisfies Action;
    case "list":
      return {
        effect: "read",
        run: listConversations(channel, {
          query: call.flags.get("query") ?? call.args.join(" "),
          unreadOnly: false,
        }),
      } satisfies Action;
    case "read": {
      const target = yield* resolveConversation(channel, call.args[0]);
      const limit = Math.min(
        Math.max(Number(call.flags.get("limit") ?? READ_LIMIT) || READ_LIMIT, 1),
        100,
      );
      const before = call.flags.get("before");
      const root = call.flags.get("root");
      return {
        effect: "read",
        run: readMessages(target, {
          limit,
          ...(before === undefined ? {} : { before }),
          ...(root === undefined ? {} : { root }),
        }),
      } satisfies Action;
    }
    case "draft":
    case "send": {
      const runtime = yield* BotRuntime;
      const store = yield* runtime.store;
      const inbox = yield* InboxOperations;
      const isDraft = call.operation === "draft";
      const items = yield* store.listItems(call.bot.id);
      const item = isDraft
        ? items.find(
            ({ id, status }) => id === Number(call.args[0]?.replace(/^#/, "")) && status !== "done",
          )
        : undefined;
      const followUp = item?.followUp;
      if (isDraft && followUp?.channelId !== id) {
        return yield* toolError("Name one of your open follow-up items for this channel.");
      }
      const target = yield* resolveConversation(channel, followUp?.conversationId ?? call.args[0]);
      const text = textOf(call.args.slice(1), call.stdin);
      if (text === "" || text.length > SEND_CHARS) {
        return yield* toolError(`Write 1 to ${SEND_CHARS} characters.`);
      }
      const replyToId = call.flags.get("reply-to") ?? followUp?.anchorMessageId;
      if (replyToId === "") return yield* toolError("Name the message to reply to.");
      const what = `send as you to "${target.name}"${
        replyToId === undefined ? "" : `, replying to ${yield* describeReply(target, replyToId)}`
      }`;
      if (isDraft && followUp && replyToId !== undefined) {
        const ref = { ...followUp, botId: call.bot.id };
        return {
          effect: "draft",
          what,
          detail: text,
          argv: [id, "send", target.conversationId, "--reply-to", replyToId, "-"],
          stdin: text,
          delegationId: ref.delegationId,
          isCurrent: ({ version }) =>
            inbox.readHandlerDraft(ref).pipe(Effect.map((current) => current?.version === version)),
          prepare: inbox
            .writeHandlerDraft({ ...ref, text, replyToId })
            .pipe(Effect.map(({ version }) => ({ key: followUpKey(followUp), version }))),
        } satisfies Action;
      }
      const matching = items.flatMap((candidate) => {
        const ref = candidate.followUp;
        return ref?.channelId === id && ref.conversationId === target.conversationId
          ? [{ ref: { ...ref, botId: call.bot.id }, open: candidate.status !== "done" }]
          : [];
      });
      return {
        effect: "write",
        operation: "send",
        forceApproval: matching.some(({ open }) => open),
        what,
        detail: text,
        run: Effect.fn("ForkBot.chat.send")(function* ({ askedAt, draft, settle, onSentReceipt }) {
          const receipt = onSentReceipt === undefined ? {} : { onSentReceipt };
          const sent = yield* Effect.gen(function* () {
            if (draft !== undefined) {
              const match = matching.find(({ ref }) => followUpKey(ref) === draft.key);
              if (match === undefined)
                return yield* toolError("Not sent: the Inbox draft was replaced or cleared.");
              return yield* inbox.sendBotDraft({
                ...match.ref,
                version: draft.version,
                ...(askedAt === undefined ? {} : { askedAt }),
                ...(settle ? { settle: true } : {}),
                ...(onSentReceipt === undefined ? {} : { onReceipt: onSentReceipt }),
              });
            }
            if (
              askedAt !== undefined &&
              (yield* inbox.userWroteSince(
                id,
                target.conversationId,
                target.raw?.lastSelfMessageAt,
                askedAt,
              ))
            ) {
              return yield* toolError(
                `Not sent: the user wrote in "${target.name}" after you drafted this. Read it again and draft anew if it still needs saying. Your draft: ${text}`,
              );
            }
            const versions = new Map<
              string,
              { ref: (typeof matching)[number]["ref"]; version: string }
            >();
            for (const { ref } of matching) {
              const key = followUpKey(ref);
              if (versions.has(key)) continue;
              const current = yield* inbox.readHandlerDraft(ref);
              if (current) versions.set(key, { ref, version: current.version });
            }
            const result = yield* sendAsUser({
              botId: call.bot.id,
              target,
              text,
              ...receipt,
              ...(replyToId === undefined ? {} : { replyToId }),
            });
            for (const { ref, version } of versions.values()) {
              yield* inbox
                .clearHandlerDraft({ ...ref, version })
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("The sent follow-up draft could not be cleared.", { cause }),
                  ),
                );
            }
            return result;
          });
          return [
            `Sent as the user to "${target.name}" (message ${sent.messageId}).`,
            ...(sent.settlement === "failed"
              ? ["The follow-up could not be settled. Use Settle in Inbox to retry settlement."]
              : []),
            ...(sent.unresolvedMentions.length > 0
              ? [
                  `Not notified (mention went out as plain text): ${sent.unresolvedMentions.join(", ")}.`,
                ]
              : []),
          ].join(" ");
        }),
      } satisfies Action;
    }
    default:
      return yield* toolError(`${id} unread | list | read | draft | send`);
  }
});

const ConfigInput = Schema.Struct({
  mentions: Schema.optional(Schema.Boolean),
});

const config: Connector["config"] = Effect.fn("ForkBot.chat.config")(function* (
  input,
  { before, enabled, now },
) {
  const decoded = yield* decode(ConfigInput, input);
  const previous = chatConfig(before);
  const mentions = enabled && (decoded.mentions ?? previous.mentions);
  return {
    mentions,
    // Turning mentions on starts from now: earlier ones were the user's to handle.
    mentionsSince: mentions ? (previous.mentions ? previous.mentionsSince : now) : null,
  };
});

const info: NonNullable<Connector["info"]> = Effect.fn("ForkBot.chat.info")(function* (instanceId) {
  const store = (yield* BotRuntime).existingStore();
  const holder = store === null ? null : yield* mentionBotFor(store, instanceId);
  return { mentionBot: holder === null ? null : { id: holder.id, name: holder.name } };
});

/** One bot per channel wakes on mentions: taking a channel takes it from the bot that had it. */
const afterSave: NonNullable<Connector["afterSave"]> = Effect.fn("ForkBot.chat.afterSave")(
  function* (botId, instanceId) {
    const runtime = yield* BotRuntime;
    const store = yield* runtime.store;
    const saved = yield* store.getBot(botId);
    if (saved === null || !chatConfig(connectorSettings(saved.settings, instanceId)).mentions) {
      return;
    }
    for (const other of yield* store.listBots()) {
      const held = connectorSettings(other.settings, instanceId);
      if (other.id === botId || !chatConfig(held).mentions) continue;
      yield* store.setSettings(other.id, {
        ...other.settings,
        connectors: {
          ...other.settings.connectors,
          [instanceId]: {
            ...held,
            config: { ...held.config, mentions: false, mentionsSince: null },
          },
        },
      });
      runtime.publish(other.id, "profile");
    }
  },
);

type InboxEvent = Extract<HubEvent, { type: "inbox" }>;

export const reconcileFollowUps = Effect.fn("ForkBot.reconcileFollowUps")(function* (
  channelId: string,
  settlement?: InboxEvent["settlement"],
) {
  const runtime = yield* BotRuntime;
  const store = runtime.existingStore();
  if (!store) return;
  const { store: inboxStore } = yield* InboxRuntime;
  const inbox = yield* InboxOperations;
  const at = DateTime.formatIso(yield* DateTime.now);
  for (const { item, botId } of yield* store.listFollowUps(channelId)) {
    const ref = item.followUp;
    if (!ref || (settlement && settlement.delegationId !== ref.delegationId)) continue;
    yield* delegationLock(ref.delegationId).withPermit(
      Effect.gen(function* () {
        const delegation = yield* inboxStore.getDelegation(ref.delegationId);
        if (!delegation || delegation.handler?.id !== botId) return;
        const settledAt = settlement ? settlement.settledAt : delegation.settledAt;
        if (yield* store.reconcileFollowUp(item.id, settledAt, at)) {
          runtime.publish(botId, "profile");
          if (settledAt !== null) yield* requestMemory();
        }
        const questions = yield* store.openDraftQuestions(followUpKey(ref));
        if (questions.length === 0) return;
        const draft = settledAt === null ? yield* inbox.readHandlerDraft({ ...ref, botId }) : null;
        for (const question of questions) {
          if (
            question.draftVersion !== draft?.version &&
            (yield* store.supersedeQuestion(question.id))
          ) {
            runtime.publish(botId, "chat");
          }
        }
      }),
    );
  }
});

/**
 * Mentions of the user: each channel change reads its (cached) conversation list for new ones,
 * changes arriving together read it once, and a sweep catches what an event missed.
 */
const watchMentions = Effect.gen(function* () {
  const inbox = yield* Effect.serviceOption(InboxRuntime);
  if (Option.isNone(inbox)) return;
  const changed = yield* Queue.unbounded<InboxEvent>();
  const _unsubscribe = yield* Effect.acquireRelease(
    inbox.value.subscribe((event) => {
      if (event.type === "inbox") Queue.offerUnsafe(changed, event);
    }),
    (unsubscribe) => unsubscribe,
  );
  const scan = (channelId: string) =>
    Effect.all([reconcileFollowUps(channelId), scanMentions(channelId)], { discard: true }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not check inbox changes for bots.", { cause }),
      ),
    );
  yield* Effect.all(
    [
      Queue.takeAll(changed).pipe(
        Effect.flatMap((events) =>
          Effect.gen(function* () {
            for (const { channelId, settlement } of events) {
              if (settlement)
                yield* reconcileFollowUps(channelId, settlement).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("Could not reconcile an inbox settlement.", { cause }),
                  ),
                );
            }
            yield* Effect.forEach(new Set(events.map(({ channelId }) => channelId)), scan, {
              discard: true,
            });
          }),
        ),
        Effect.forever,
      ),
      configuredChannels().pipe(
        Effect.flatMap((channels) =>
          Effect.forEach(channels, (channel) => scan(channel.id), { discard: true }),
        ),
        Effect.andThen(Effect.sleep("1 minute")),
        Effect.forever,
      ),
      // Due mentions are a store read; checked often so the delay stays close to its length.
      Effect.suspend(() => fireDueMentions()).pipe(
        Effect.catchCause((cause) => Effect.logWarning("Mention wakes failed.", { cause })),
        Effect.andThen(Effect.sleep("5 seconds")),
        Effect.forever,
      ),
    ],
    { concurrency: "unbounded", discard: true },
  ).pipe(Effect.provideService(InboxRuntime, inbox.value));
});

export const chatConnector: Connector = {
  kind: "chat",
  instances: Effect.suspend(() => configuredChannels()).pipe(
    Effect.map((channels) => channels.map(toInstance)),
  ),
  flags: {
    list: { values: ["query"] },
    read: { values: ["limit", "before", "root"] },
    send: { values: ["reply-to"] },
    draft: { values: ["reply-to"] },
  },
  help,
  brief,
  resolve,
  config,
  info,
  afterSave,
  start: Effect.suspend(() => watchMentions),
};
