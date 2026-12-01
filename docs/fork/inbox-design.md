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
messages to a [Bot](#bot-follow-ups). Each action creates a marker on the first message and opens
the same follow-up panel.

```text
following up ──► needs you (result, draft, question) ──► settled
      ▲                                                     │
      └──────────────────── un-settle ◄─────────────────────┘
```

- Done is T3 Code's **Settle**, the same word and icons as a thread's. Only the user settles a
  follow-up; sending a reply does not, since "looking into it" ends nothing. The draft offers
  **Send and settle** beside Send.
- Settling an Agent follow-up also settles its thread. Un-settling, or following up the same message
  again, reopens the follow-up and leaves the thread alone.
- A settled follow-up leaves every signal and the listing's thread reads, and stays as history in
  its conversation.

### Bot follow-ups

Use **Hand to Bot** on a message to create a follow-up. The channel's mention bot is the default,
or its only enabled bot when nobody handles mentions. The menu lets you pick another enabled bot
or add a note. You can hand an existing Agent follow-up to a bot from its panel. The Agent threads
stay linked and the bot can read them. A bot follow-up can have its own worker threads.

The bot's draft appears both in the Inbox reply box and as a send approval in the Bot chat. A new
draft replaces the previous approval. You can edit and send from Inbox or approve the draft as
written from Bot chat. Sending clears the draft and invalidates the pending approval.

Settle and Un-settle also close and reopen the Bot work item. Marking the item done in the Bot
notebook leaves the Inbox follow-up open for you to settle.

### One list, one order

The inbox is one list with no view tabs. It has two groups, each in the chat app's order:

- **Needs you**: an unread DM, a mention of you, or an open follow-up with a result, a draft, or
  a thread blocked on you (Input, an approval, a guest's request, as the sidebar shows it).
- **Others**: everything else, including follow-ups still working.

A heading names each group when both have rows. A conversation opened from Needs you stays there
while it is open, so reading it does not move it under the pointer. The filter menu narrows by
kind (DMs, groups, topic groups).

A follow-up's states fall in three kinds: waiting on you (Input, Approval, Request, Failed,
Limited, a Draft, or Done for a result not yet seen), in progress (Working, Waiting), and finished
(Replied, Settled). The words and colors are the sidebar's. Each place shows the kind it answers
for, from one definition that also decides Needs you:

- A list row and the conversation header show only what waits on you; otherwise the row shows
  nothing and the header shows "Delegated", with a count when there are several.
- The header's menu shows every state. The marker on the message folds them into one word:
  Needs you, Working, or Done ("Delegated" before anything happened).
- T3 Code's own thread status (sidebar, the thread's header and chat) is left as it is.

Opening a conversation reads it. There is no mark read or unread, per row or for the whole list:
the user never used them, and the Needs you group already says what is left.

### Where things open

- Opening a conversation from anywhere lands at the reading position: the first unread message,
  else the bottom. It never jumps to an old follow-up's first message.
- A follow-up shows twice in the chat, each with its own job: a marker that leads the row under
  its first message, ahead of the reactions and the same height as them (a soft-surface pill: the
  bot or agent, its state, a chevron), and a side panel that holds its draft, questions, and agent
  chat. A Bot follow-up's panel reads top to bottom as the message it came from, the draft that
  needs you, then the bot's status with a way to continue in the Bot. The panel is not
  permanent: it opens with the conversation when a follow-up needs you and there is room for
  both, from the marker, or from the header, and the user can close it. Without room for both,
  the chat opens first and the panel takes its place when asked for.
- The Agent panel's **Jump to message** and the Bot panel's **From message** card scroll the chat
  back to the follow-up's messages. Each conversation keeps one reading position.

Replies to the chat app leave from one place: the reply box. An agent's draft lands in its
follow-up's reply box, and the user sends it there.

The same goes for menus: each one offers what fits the moment, not the same set everywhere. The
open conversation's header menu acts on what is open (copy the chat ID, discard drafts). A
follow-up's panel shows **Settle** or **Reopen** beside its menu and close button. The menu has
**Copy messages** and the link to open the thread or Bot. The Agent panel also offers
**Jump to message** and **Hand to Bot** when an eligible Bot is available.

Every reply the user edits, typed or drafted by the agent, goes through one reply box
(`ReplyBox`), shaped like T3 Code's composer. Enter sends, as in the chat app, unless the user's
**Send shortcut** setting asks for Cmd/Ctrl+Enter: one setting decides the send key everywhere.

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
| `border`                                    | Structure: cards, thread lines, separators                                                                             |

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

- The toggle is a `Button` with `variant="ghost-muted"` and `size="xs"`: `MessageSquareIcon`,
  "5 replies" or "Hide replies", and a chevron that flips. Both states stay muted, in group chats
  and topic groups alike.
- A thread that mentions you adds `<Badge size="sm">@you</Badge>`, so the one thing worth noticing
  stands out. Every "about you" mark (`[@you]` in the list, `@you` on a message, a mention of you
  in the text) is `primary`.
- Open replies hang off a `border` line, not a `primary` one, which would read as a selection.
