# Inbox design

The inbox is a chat client inside T3 Code. Users already know how to read a chat from the chat
apps they use every day (Feishu/Lark, Slack), and they already know how T3 Code looks. The inbox
should feel familiar on both counts:

- **Behavior comes from the chat apps.** How messages group, how reply threads open, how unread and
  mentions surface: copy the convention people already know, Feishu first. Don't invent a new way
  to read a chat.
- **The look comes from T3 Code.** Build every control from T3 Code's primitives, and take every
  color from its theme tokens. The inbox should read as another T3 Code page, not as an embedded
  Feishu.

This follows the [two layers](./inbox-architecture.md#two-layers): conversations and messages are
the chat app's, so their interaction follows the chat app. Delegations are T3 Code's, so agent
state (thread status, drafts, the agent conversation) reuses T3 Code's own components
and wording.

## Design the whole, not the patch

A design change starts from the product, not from the element that looks wrong. Before touching a
control, list what the user is trying to do on that screen, every signal and entry point that
serves it, and where each one already lives. Then change the arrangement so each one has one
place. Hiding, recoloring, or adding a state to the one element that drew the complaint usually
moves the problem instead of solving it.

## The conversation is the unit of attention

The user attends to conversations: "what in this group needs me". Agents and bots help with a
conversation; they are not a second place to go. So the inbox has one list, ordered by one rule,
and every way into a conversation lands in the same place.

An earlier design gave delegations their own Agent view. The same group then had two entries, each
opening at a different position, and the user bounced between them. A later one split the list
into Unread, Following, and All tabs and then grouped each tab again by state, so the same
question was answered twice and the user switched views to see their work. Do not bring back a
list of follow-ups beside the conversation list, or tabs over the one list.

### Follow-ups

A follow-up (code: delegation) is a set of messages someone handles for the user. **Delegate**
starts an Agent thread with the messages and the project as context. **Hand to Bot** gives the
messages to a [Bot](#bot-follow-ups). The Bot icon on the message opens one **Delegate** dialog
for both: pick the handler (a bot, or an Agent thread), the messages, and optional instructions,
then send. Every handoff goes through this dialog, so a stray click never hands anything off, and
leaving the instructions blank keeps it to one keystroke. The dialog starts on the handler chosen
last, or the channel's first running bot. Each creates a marker under the first message. The marker and the message's Bot icon open its
follow-up in the same drawer.

- **Settle** closes the follow-up and its drawer. The Draft card offers **Send and settle**, with
  **Send** in its more menu to keep the follow-up open. Edit lets you send your own wording.
  Refresh if the draft changed or was already sent. If delivery succeeds but settling fails, use
  **Settle** to retry closing the follow-up.
- Settling an Agent follow-up also settles its thread. Manually settling its current thread closes
  the follow-up. **Send and settle** from the running Agent thread schedules its thread settlement
  for the end of the turn. Automatic thread settlement and reopening the thread leave its follow-up status as it is.
  Reopen a follow-up from Inbox or by following up the same message again.
- A settled follow-up leaves every signal and the listing's thread reads, and stays as history in
  its conversation.

### Bot follow-ups

Choose the bot in the Delegate dialog; the instructions become its note. Once the message has a
follow-up, the same icon opens its drawer. **Open in Bot** leads to the Bot chat and its worker threads.

The bot's draft appears both in the Inbox reply box and as a send approval in the Bot chat. A new
draft replaces the previous approval. You can edit and send from Inbox or approve the stored
draft from Bot chat with **Approve** or **Approve and settle**. Sending clears the draft and
invalidates the pending approval. A bot approval is refused if you wrote in the conversation
after it was drafted.

Settle and Un-settle also close and reopen the Bot work item. When the bot marks that item done,
its Inbox follow-up settles.

### One list, one order

The inbox is one list with no view tabs. It has two groups, each in the chat app's order:

- **Needs you** is an unmuted unread DM, an unread mention, or a conversation with an unsettled
  follow-up that needs the user. Bot follow-ups qualify with a Draft. Agent follow-ups qualify
  with a Draft or the linked thread's Approval, Input, Request, Limited, or Failed state.
- **Others** includes Working and Done follow-ups without a draft.

A heading names each group when both have rows. A conversation opened from Needs you keeps its
place while open. The sidebar counts qualifying conversations once each. The filter menu narrows
the list by kind (DMs, groups, topic groups).

A list row shows one word for a follow-up that needs the user. The message preview takes the whole
second line. Opening a conversation reads it. The message marker shows a short state and includes
the handler in its accessible label. A Bot icon next to the conversation menu toggles the drawer
when there are unsettled follow-ups. Its corner dot signals that at least one follow-up needs the
user.

### Where things open

- A conversation opens at its usual reading position, with a marker under each follow-up's
  first message. The drawer opens automatically when the user selects a conversation with a
  follow-up that needs them and there is room to show both.
- The drawer header aligns with the conversation header. It shows the handler's avatar or icon and
  name, with icon actions for **Open in Bot** or **Open thread**, **Settle** (or **Reopen** for
  history), and **Close**.
- Drafts and other actionable cards come first. Drafts can be sent, edited, or discarded there.
  Agent approvals and input open the linked thread for a response. The source card shows the
  sender, time, and a two-line preview. Below it, the follow-up card shows the time and status,
  with the result when it is done: the Bot's note, or the Agent thread's last reply.
- Selecting the source card scrolls to the original message and highlights it. On narrower
  layouts it returns to the conversation first. Handing off or delegating keeps the user in the
  conversation. A successful **Settle** clears the remembered follow-up selection.

Every reply the user edits, typed or drafted by the agent, goes through one reply box
(`ReplyBox`), shaped like T3 Code's composer. Enter sends, as in the chat app, unless the user's
**Send shortcut** setting asks for Cmd/Ctrl+Enter. In a follow-up draft editor, the shortcut
runs **Send and settle**.

## Before building a control

1. Find how T3 Code already does this kind of control: a `components/ui` primitive and its variant,
   or an existing pattern elsewhere in `apps/web`. Follow [Web UI](../internals/10_web-ui.md), and
   for the inbox's own canvas, the [fork design system](./design-system.md).
2. Find how Feishu does it: what it shows, where it is, and what clicking it does.
3. Build (2)'s behavior with (1)'s parts. When they disagree on how something looks, T3 Code wins.
   When they disagree on how something behaves, the chat app wins unless it breaks a T3 Code rule
   (performance, no continuous animation, every surface).

## Color roles

Use theme tokens only, never fixed colors or arbitrary values. Each token has one job, so a color
always means the same thing across the app:

| Token                                       | Means                                                                                                                  |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `primary`                                   | Selected, focused, or about you: the open message, mentions of you, the new-messages line, Send                        |
| `muted-foreground` (`ghost-muted` buttons)  | Secondary actions and metadata: expand and collapse, load earlier, times, counts                                       |
| `info`, `success`, `warning`, `destructive` | Status: a draft waiting to send (`success`), needs attention (`warning`), failed (`destructive`). Use `Badge` variants |
| `border`                                    | Structure: thread lines and separators                                                                                 |

Chat apps color many things in their brand blue. Translate by role, not by hue: Feishu's blue
"5 replies" link is a secondary action, so in the inbox it is muted, and it gains emphasis only
when the thread mentions you. Emphasis that is everywhere is emphasis nowhere.

## Icons

Icons follow T3 Code too, so a glyph means the same thing on every page:

- Use `lucide-react`, as the rest of the app does. Product and machine marks come from T3 Code's
  own components (`components/Icons.tsx`, `ProviderInstanceIcon`, `EnvironmentMachineIcon`), not
  from new SVGs.
- One concept, one icon. Before picking one, search `apps/web/src/components` for how T3 Code
  already draws that concept (copy, open externally, expand, more, status, agent) and use the same
  icon. Don't pick a lookalike, and don't copy a chat app's own glyph for something T3 Code
  already draws.
- Agent-side things use the icons T3 Code uses for threads and providers, so a delegation looks
  like the thread it is.
- Let the primitive size the icon. `Button` and `Badge` size and color their icons per `size` and
  `variant`, so an icon inside them takes no `size-*` class, and a color class only when the color
  is a state (a new result). In plain text rows, size it yourself: `size-3.5` next to `text-xs`.

## Example: reply threads

Feishu shows a reply count under a message and opens the replies inline. The inbox keeps that
behavior and builds it from T3 Code parts:

- The toggle is a compact row with a reply count and a chevron that shows whether the thread is
  open. Both states stay muted, in group chats and topic groups alike.
- A thread that mentions you adds `<Badge size="sm">@you</Badge>`, so the one thing worth noticing
  stands out. Every "about you" mark (`[@you]` in the list, `@you` on a message, a mention of you
  in the text) is `primary`.
- Open replies hang off a `border` line, not a `primary` one, which would read as a selection.
- In a topic group each topic is one soft-surface card, as Feishu draws it, so a reader can tell
  which replies belong to which post. A topic whose post was not loaded shows the post as its
  replies quote it, with the author's avatar and name, in the post's place; when the replies do
  not quote it either, that place says the post was not loaded.
