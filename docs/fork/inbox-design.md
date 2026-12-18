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
state (thread status and results) reuses T3 Code's own components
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
messages to a [Bot](#bot-follow-ups). The **Delegate** action (`ForwardIcon`) on the message opens
one **Delegate** dialog for both: pick the handler (a bot, or an Agent thread), the messages, and
optional instructions, then send. Every handoff goes through this dialog, so a stray click never
hands anything off, and leaving the instructions blank keeps it to one keystroke. The dialog starts
on the handler chosen last, or the channel's first running bot. Each creates a marker under the
first message. Clicking the marker or the message toolbar's handler shortcut (the Bot's compact
avatar, or `MessagesSquareIcon` for an Agent thread) jumps straight to that Bot chat or Agent
thread; hovering the marker shows a read-only preview of the latest note or result.

- **Settle** and **Reopen** live in the conversation header's Follow-ups popover (and mirror the
  linked Agent thread or Bot work item). If a reply goes out and settlement fails, use **Settle**
  there to finish closing the follow-up.
- An Agent follow-up mirrors its current thread: settling either one settles the other, including
  automatic thread settlement, and un-settling the thread reopens the follow-up. Reopening the
  follow-up in Inbox leaves the thread alone, since writing to it wakes it anyway. **Send and
  settle** from the running Agent thread schedules its thread settlement for the end of the turn.
- A settled follow-up stays in its conversation history with a **Done** marker and under the
  popover's **Done** section.

### Bot follow-ups

Choose the bot in the Delegate dialog; the instructions become its note. Once the message has a
follow-up, the marker and the message toolbar's Bot avatar jump straight to the Bot chat and its
worker threads.

The bot requests approval in Bot chat when sending to a conversation with an open follow-up.
**Decline** skips the send. **Approve** sends the text shown on the card. **Approve and settle**
also closes this bot's open follow-ups in that conversation after delivery. Approval checks
whether you wrote there after the request.

Settle and Un-settle also close and reopen the Bot work item. When the bot marks that item done,
its Inbox follow-up settles.

### One list, one order

The inbox is one list with no view tabs. It has two groups, each in the chat app's order:

- **Needs you** includes unmuted unread DMs, unread mentions of you, and conversations with an open
  follow-up waiting on user approval or input (`approval`/`input`).
- **Others** includes the rest of the conversations.

A heading names each group when both have rows. A conversation opened from Needs you keeps its
place while open. The sidebar counts qualifying conversations once each, surfaces channel errors or
offline states with `error` instead of hiding them behind "All caught up", and keeps ordinary unread
DMs/mentions on `primary` while reserving `warning` for open follow-ups waiting on approval/input.
The filter menu narrows the list by kind (DMs, groups, topic groups).

The message preview takes the whole second line. Opening a conversation reads it. A conversation
row with an open follow-up shows a quiet single dot (`warning` for `approval`, `indigo` for
`input`, `error` for `failed`, `info` for `working`, `success` for `ready`/`replied`, muted for
`delegated`) alongside any unread pill so chat unread stays distinct from follow-up state. A
follow-up's message marker names its handler (Bot or Agent thread title) alongside **Delegated**,
**Working**, **Ready** (run/handler finished without a sent reply), **Replied** (reply sent while
still open), **Done** (settled only), or the linked thread status when work is blocked or has
failed. A `ListTodoIcon` button next to the conversation menu opens the conversation's Follow-ups
popover whenever the conversation has any open or settled follow-ups, showing the open count when
open follow-ups are present.

### Where things open

- A conversation opens at its usual reading position, with a marker under each follow-up's
  first message. Clicking a marker or the message toolbar's handler shortcut navigates directly to
  the Bot chat or Agent thread; a deleted Agent thread renders as a disabled **Deleted** marker.
- Hovering a marker opens a read-only preview card with the handler, status, latest note or result,
  and relative time.
- The conversation header's Follow-ups button opens a lightweight popover listing **Open** and
  collapsible **Done** follow-ups (expanded automatically when none are open). Selecting a row jumps
  straight to the Bot or thread; hovering a row swaps its relative time for **Settle** or **Reopen**.
- Handing off or delegating keeps the user in the conversation. Approvals and requests for input are
  handled directly in the linked thread or Bot chat.

For direct replies, the conversation's reply box sends on Enter unless the user's **Send
shortcut** setting uses Cmd/Ctrl+Enter. In an Agent thread, a requested draft or revision appears
in the dialogue. When asked to send, the Agent previews the exact reply and asks for confirmation
before sending it.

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

| Token                                           | Means                                                                                                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `primary`                                       | Selected, focused, or about you: chat unread pills & collapsed unread dots, mentions of you, the new-messages line, Send                                      |
| `muted-foreground` (`ghost-muted` buttons)      | Secondary actions and metadata: expand and collapse, load earlier, times, counts, settled/done history                                                        |
| `info`, `success`, `warning`, `indigo`, `error` | Status: working (`info`), completed / ready / replied (`success`), approval / limited / woke (`warning`), needs input (`indigo`), failed / offline (`error`). |
| `destructive`                                   | Destructive actions only (Delete, Remove, Clear) — never failure/error status text or dots.                                                                   |
| `border`                                        | Structure: thread lines and separators                                                                                                                        |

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
