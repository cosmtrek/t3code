# Bot architecture (draft)

How the bots in [bot.md](./bot.md) are built. Status: steps 1–3 and 5 are built; chat (step 4) is next.

The rule is the inbox's rule: the core does not know bots exist. Bots live in fork-only
directories, call existing service methods, and add no contracts, no main-database tables, and no
upstream MCP tools. A rebase onto upstream should touch the same seams the inbox already has.

## Where it sits

```mermaid
flowchart TB
  subgraph env["Environment: one T3 server"]
    subgraph core[Upstream core, unchanged]
      tms[ThreadManagementService<br/>streamDomainEvents · getThreadShell<br/>sendToThread · interruptThread · settleThread]
      tmi[ThreadMessageIntake.launchThread]
      mf[ManagedProjectFolders<br/>scratch project]
      sch[scheduledTasks/Schedule.ts<br/>nextScheduledRunAt · isMissedFixedTimeRun]
    end
    subgraph fork[apps/server/src/fork]
      inbox[inbox operations · ChannelHub]
      bot[bot/BotRuntime<br/>registry · wake queue · workspace · gate]
      routes["/api/fork/bots/* (UI + tools)"]
      state["&lt;stateDir&gt;/bots/"]
      routes --> bot <--> state
      bot --> inbox
    end
    adapter[Chat adapter, separate process]
  end
  cli[t3bot CLI in the bot's work thread]
  web[Web / Desktop: Bots page]

  bot -->|events, reconcile| tms
  bot -->|start threads| tmi
  bot -->|work thread project| mf
  bot -->|routine times| sch
  inbox <--> adapter
  cli -->|per-bot token| routes
  web --> routes
```

## Upstream footprint

| Upstream file                         | Change                                                | New?          |
| ------------------------------------- | ----------------------------------------------------- | ------------- |
| `apps/server/src/server.ts`           | none: bots merge into `fork/layer.ts`                 | existing seam |
| `apps/web/src/components/Sidebar.tsx` | none: Bots is a group of `<ForkSidebarGroups>`        | existing seam |
| `apps/web/src/routes/_chat.bots.tsx`  | new thin route file; `environmentId` and `botId` args | new file      |
| `apps/web/src/routeTree.gen.ts`       | regenerated                                           | generated     |

Bots have no Settings page and no component in the thread view: permissions, budget, pause, and
Hand back all live on the Bots page, so neither needs another route or a slot in upstream views.
Everything else is new files under `apps/server/src/fork/bot/` and `apps/web/src/fork/bot/`, plus
the sidebar's Bots group, which shows whenever an environment has bots, chat channel or not.

Upstream modules are imported, never edited: `ThreadManagementService`, `ThreadMessageIntake`,
`ManagedProjectFolders`, and the pure `nextScheduledRunAt` and `isMissedFixedTimeRun`.

## Server

`apps/server/src/fork/bot/`, provided by `fork/layer.ts` beside the inbox:

| File            | Does                                                                             |
| --------------- | -------------------------------------------------------------------------------- |
| `store.ts`      | `bots.sqlite`: bots, items, routines, chat, threads, questions, queue            |
| `BotFiles.ts`   | Instructions, tokens, workspaces, and skills on disk                             |
| `BotMemory.ts`  | File-backed memory and its generated index                                       |
| `BotRuntime.ts` | Opens the store once the first bot exists; locks and owned-thread maps           |
| `events.ts`     | Follows `streamDomainEvents` and `ChannelHub`; turns them into queued bot events |
| `operations.ts` | Wake loop, turns, reconcile, routines, chat; the operations the routes call      |
| `tools.ts`      | What each `t3bot` command does: parsing, gate, effects                           |
| `packet.ts`     | Pure: the wake packet, and the read-only block a worker thread gets              |
| `gate.ts`       | Pure: permission decision for one action                                         |
| `routines.ts`   | Pure: next due time in local time                                                |
| `cli.ts`        | Writes the `t3bot` CLI (`toolCli.ts`) to `bots/bin/` at startup                  |
| `../http.ts`    | Routes for the UI and the CLI; decode, one operation, map errors                 |

### On an installed T3

An environment with no bots runs none of this: the runtime opens `bots.sqlite`, starts its event
subscription, timers, and reconcile, and writes the CLI only once the first bot is created, and
stops them when the last one is deleted. Installing a build with bots therefore changes nothing
until the user creates one.

What a bot adds to T3's own state is ordinary: its work thread in the scratch project and the
worker threads it starts, created through the same service methods as any thread, plus the
provider usage of their turns. Everything bot-specific lives in `<stateDir>/bots/`. Downgrading
to a build without bots, or to upstream, leaves that folder unread and its threads as plain
threads; deleting the folder removes the bots.

### State

`<stateDir>/bots/`, beside `<stateDir>/channels/`:

```text
bots/
  bots.sqlite
  <botId>/
    instructions.md  # the user's rules for the bot
    token          # per-bot tool token, mode 0600
    workspace/     # its work thread's folder; deleted with the bot
      memory/      # memory files and the generated MEMORY.md index
      skills/      # skills it writes for itself: <name>/SKILL.md
  skills/          # skills a bot wrote for every bot in the environment
  bin/t3bot        # the tool CLI, written by the server at startup
```

`bots.sqlite` holds what has structure: `bots` (name, model, permissions, budget,
scope, paused, and per [connector](./bot-connectors.md) instance whether it is on, its
write permissions, and the kind's own settings, for a chat channel whether it wakes on mentions), `items`
(status, next step, waiting on, last touched, set aside, and whether an Inbox assignment's title
is still provisional), `routines` (schedule, prompt, next due), `threads` (thread id, bot, its item or routine, follow-up mode,
role `work` or `worker`, handed-back marker), `chat` (the bot's conversation with the user),
`questions` (pending asks, the exact action each one would run, and when it expires), `queue` (events not yet
given to a turn), `turns` (the running turn's run id and its packet), and `mentions`
(per conversation, the latest mention time already handled, and a pending one's due time).

When the user edits the bot's instructions, the service queues a message for the next wake. The edit
alone does not wake the bot.

### Events into a bot

`events.ts` reduces everything to one internal type, `BotEvent`, and writes it to the owning
bot's `queue` and leaves wake decisions to `wake.ts`.

A stopped event quotes the final reply's `## Report` section, up to 2,000 characters. If the
reply has no report, the event keeps the 800-character reply excerpt and tells the bot to read
the thread. The bot checks the report against the task's completion criteria and passes on
unverified work and questions for the user.

| Source                                                                             | Becomes                                                  |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `run.updated` to a terminal status on a bot's worker thread                        | `thread.stopped`, carrying the worker's report           |
| a pending approval or user-input request on a bot's thread                         | `thread.needs` (always wakes)                            |
| `thread.pull-request-synced`, `thread.pull-request-link-updated` on a bot's thread | `thread.pr` (by follow-up mode)                          |
| a message from the user on a bot's thread (see Ownership)                          | ownership moves to the user; no wake                     |
| the user presses Hand back                                                         | `thread.returned` (always wakes)                         |
| a hub event for a channel whose mentions a bot handles                             | a due mention 30 s later, then `chat.mention` (see Chat) |
| a user message in the bot's chat                                                   | `user.message` (always wakes)                            |
| the user edits the bot's instructions                                              | A queued message for the next wake                       |
| a routine timer, or Run now on the Bots page                                       | `routine.due` with its due time (always wakes)           |
| a question with an action passing its expiry                                       | `question.expired` (waits for the next wake)             |

Events for threads that no bot owns are dropped at the first lookup, so a busy environment costs
one map lookup per event. Message streaming events are filtered out before that, as the inbox
already does in `linkedThreads.ts`. The bot's own work thread produces no events for itself.

Mentions need no message reads to detect, and no change to `ChannelHub`; see [Chat](#chat).

### Restart and recovery

`streamDomainEvents` starts at the latest event and does not replay, so events while the server
was down are not delivered. The queue, the running turn, and pending questions are in
`bots.sqlite`, and on startup `reconcile.ts`:

1. Reads the shell of every bot-owned thread with `getThreadShell` and queues a `thread.stopped`
   or `thread.needs` for any whose state differs from what the bot last saw.
2. For a bot whose recorded turn is no longer running, finishes it as below; a turn that did not
   complete gives its events back.
3. Runs each routine whose due time passed while the server was down once, using
   `isMissedFixedTimeRun`, not once per missed slot. Its `routine.due` carries the latest
   missed due time, which the packet shows beside the time now.
4. Expires questions whose time passed while the server was down.

### Ownership

- `threads` maps a thread to one bot. A thread not in it is not a bot's.
- The bot service sends with `createdBy: "system"`. A thread is the user's when its latest user
  message after the handed-back marker has `createdBy: "user"` and none of `notification`,
  `delegatedCompletion`, or `idleCompaction`. Those three are messages T3 writes with the user
  role, and must not count as the user taking over.
- Hand back records the latest message id as the handed-back marker.
- `gate.ts` refuses `send`, `interrupt`, and `settle` on any thread not owned by the calling bot,
  or owned but currently the user's, and checks again right before dispatch. A user message that
  lands between that check and dispatch is a short race the design accepts; the user's message
  still arrives and the thread becomes the user's from then on.
- Settling a thread also stops its pull request watches, so the bot settles a worker thread only
  when its item is done.

### The wake loop

`wake.ts` keeps, per bot, a state: `idle`, `running(runId)`, or `paused`.

1. An event arrives. If it wakes now (see the follow-up modes in [bot.md](./bot.md)) and the bot
   is idle, not paused, and within budget, start a turn. Otherwise leave it queued, except a
   `user.message` while the bot is running: it is sent to the work thread with `mode: "steer"`,
   which joins the running provider turn, and recorded on the turn as answered by it. If T3
   reports no steerable turn (the run has not reached the provider yet, or is ending), it stays
   queued for the next turn.
2. A turn: take the whole queue (rows stay, marked with the run), build the packet, record the
   turn in `turns`, then `sendToThread`
   to the bot's work thread with `createdBy: "system"`, `creationSource: "server"`, and the
   message id chosen by the service so a retried dispatch is the same message.
3. The turn's `run.updated` to a terminal status sets the bot idle and clears `turns`. A completed
   turn deletes the events it took; one that did not gives them back, waiting for the next wake
   rather than starting another turn, and an event held by 3 failed turns is dropped with an
   error in the chat, so a poison event cannot loop. If events queued meanwhile, go to 2.
4. The turn's last assistant message is its reply and is posted to the chat, unless it ended with
   exactly `NO_REPLY` or repeats word for word what the turn already posted with `say`. A `say`
   mid-turn does not swallow a different final reply. A wake with nothing
   new ends with `NO_REPLY` and stays silent. Making the reply the default, rather than asking
   for `say`, came from trying it: models report a finished thread in their last message and
   forget `say`.
5. A failed turn posts an error to the bot's chat, and the next turn sends the full packet.

**One work thread per bot.** It is launched once, in the scratch project so it has no project,
with the bot's own `workspace/` as its folder, and stays. On the first turn of a new day, on a move to another provider, or when its session's
reported context is 70% full (before the provider compacts the instructions away), the turn is sent
with `freshContext: true`, which starts a new provider session in the same thread. Nothing is
lost, because every packet starts from the workspace. The thread never needs settling, and the
sidebar leaves it out (`workThreadId` in the bot listing): the bot's row in the Bots group stands
for it.

Between rotations the provider session carries over, so earlier turns are a cached prefix and a
turn's new input is its packet. A continuing session receives workspace sections only when they
change. A wake after the provider's cache lifetime, and the first turn
after a rotation, miss the cache; per-wake fresh sessions would miss it every time, which is
why rotation is by size or day.

The work thread runs in `auto` mode: it must run the `t3bot` CLI from its shell, and Claude
refuses `full-access` when T3 runs as root. Its model is the bot's model.

The scratch project is unavailable when T3's base directory is inside a Git checkout, which is
the default for a dev worktree. Develop bots with `--home-dir` outside the checkout.

**Limits.** Each bot has a budget: turns per day and retries per step. How many workers run at
once is left to the bot and its instructions. The packet draws on open items, the last 10 chat messages,
and a bounded digest of events. A paused
bot keeps queuing events and runs nothing until resumed.

**Keeping the workspace small.** An item's last-touched time moves whenever the bot or the user
edits it or one of its threads produces an event. On the first turn of a day, the packet lists
open items untouched for 7 days under "Stale". Items untouched for 14 days are set aside by the
service: dropped from the packet and the main list, readable with `t3bot item list --all`,
reopened by the user on the Bots page or by the bot with `item edit`. The service bounds the
memory index to 12 KB. The indexed files live alongside it and are read on demand.

### Memory updates

Each bot has one separate memory thread under the scratch project, scoped to its memory folder.
Its identity keeps its events out of bot chat, worker ownership, and wake handling. It uses a fresh
provider session for each batch. Profile links directly to it; ordinary thread lists leave it out.
Claude and Codex disable their built-in memory when the resolved working directory is the bot's
workspace or its memory directory. The server derives this from the path on every turn.

Completions, the daily sweep, and explicit flush requests share a persistent queue. The SQLite
item transition counts the CLI and Inbox writes together. Due batches with new input go directly to
the memory thread. A daily sweep can also run when the memory files have changed. The service splits
large queues into byte-bounded batches and advances each watermark only through successful input.
Existing bots without a chat watermark begin learning from input added after the upgrade. Worker
replies enter memory while the bot owns the worker thread.

One service-wide runner schedules memory updates. Restart recovery leaves a run pending when it
cannot load the thread records so a later pass can retry while other bots proceed.

The thread shares the same runtime trust boundary as other bot threads. The service validates
changes within the memory directory against its snapshot and regenerates the index. A flush whose
every edit is rejected keeps the user's words queued and retries with backoff a few times before
giving them up. A missing snapshot leaves the memory directory as it is and records a failed run.
If the user or the main bot updates Instructions during a run, that write becomes the version the service
restores if the file is subsequently changed by the memory thread.

Entry frontmatter follows the Claude Code format with top-level `name` and `description` and a
`metadata.type` of `user`, `feedback`, `project`, or `reference`. Entry bodies can link to
related files with `[[file-stem]]`. Forgetting removes an entry or the relevant passage.

### The wake packet

A full packet starts with the bot's identity and time. Stable context comes first: `Instructions`,
`How to act`, `Items` (with threads), `Routines`, `Memory`, and `Reference files`. The packet ends with
any outstanding questions, stale items, recent chat, events, and new user messages, in that order.
A continuing session gets only the sections that changed, explicit empty values when a section
clears, and the current turn's inputs.

The routine list in the packet shows schedules and titles. A due event carries the routine ID and
the prompt as it was when the routine fired, and `routine list` shows the current prompt. Thread
completion events quote the worker's Report. The bot uses `thread read <id>` if the Report is cut
and can turn repeatable procedures from the report into skills.

Bots write their own skills with their shell and read memory files as needed.
The packet lists each skill's name, description, and path, the bot's own before shared ones, and
an own skill hides a shared one of the same name. Named by path, not installed, they work the
same with every provider and need no change to provider skill discovery. Transcripts, chat history, and diffs are not included; the bot
reads them with paged tool calls.

### Tools

The bot's only tool surface is the `t3bot` CLI, run from the work thread's shell. It ships inside
the fork, not as a separate install: at startup the server writes `<stateDir>/bots/bin/t3bot`, a
small Node script that runs with the server's own Node (`process.execPath`, with
`ELECTRON_RUN_AS_NODE=1` in desktop). The wake packet gives its absolute path. Each run reads the
server's current port from `<stateDir>/server-runtime.json`, because desktop binds a dynamic port
that is not known when the fork layer is built. So the CLI always matches the running server and
needs no configuration. It calls `/api/fork/bots/*` with `Authorization: Bearer <bots/<id>/token>`.

```text
t3bot --help                           list commands and enabled connectors
t3bot help <command> [subcommand]      show usage for a command or connector
t3bot say <text>                        reply in the chat with the user
t3bot ask <question> [--action <json>]  ask the user; with an action, approving runs it
t3bot workspace                        print items, threads, routines, and the memory index
t3bot memory flush -                   queue a memory update with the user's exact words on stdin
t3bot item add|edit|done                update work in the workspace
t3bot routine add|edit|remove|list      manage routines, with --cron "<5-field>" on add and edit
t3bot item list [--all]                 --all includes set-aside items
t3bot instructions                      print the bot's instructions
t3bot instructions add <rule>           append one rule from the user
t3bot instructions edit -               replace the instructions from stdin
t3bot thread start --project P (--item N | --new-item T | --routine N)
                   [--follow now|attention|routine]
                   [--worktree] [--provider I] [--model M] [--title T]
                   [--attach <file>]... <text> | - | --prompt-file <file>
t3bot thread send [--fresh] [--follow now|attention|routine] [--attach <file>]... <thread>
                   <text> | - | --prompt-file <file>
t3bot thread settle <thread>           settle a worker the bot started
t3bot thread read <thread> [--limit n]  recent messages in a thread in scope
t3bot thread list
t3bot <instance> <operation> …         a connector, such as a chat channel by its id:
                                        lark unread | list | read | send; see bot-connectors.md
```

The examples use the bot identity supplied in the wake packet. For a direct invocation, pass
`--bot <id>` before the command. Without it, `t3bot --help` or `t3bot -h` prints a short
standalone usage message. With it, `t3bot --bot <id> --help` lists the full command set and
enabled connectors. Append `--help` or `-h` to a command or subcommand to show its usage.
To send either flag as literal text, put it after a bare `--`.

`thread settle` is safe to repeat. It refuses workers the user has pinned, grouped, or
snoozed. An expired snooze leaves the worker eligible for settlement.

`thread send --follow` changes when the worker wakes the bot. Use `now` to wake when the worker
stops, `attention` to wake when it fails or needs someone, or `routine` to check it on a later
routine without a wake. Omit the flag to keep the current mode.

Each worker starts under one item or routine. The bot names the routine explicitly because a wake
can combine routine events and user requests. Existing unlinked workers remain usable. Starting
work on a done or set-aside item reopens it, except for a completed Inbox follow-up, whose state
belongs to the Inbox handoff.

`thread send --fresh` starts the worker on a clean provider session in the same thread
(`freshContext`), so a long-running worker never compacts: its folder, branch, PR links, and
transcript stay, and the bot writes a brief that stands on its own. `thread read` and `thread send`
show how full the worker's context is, from its provider's reported usage, and say when to go fresh.

Context flows one way, bot to worker. The service, not the bot, assembles what the worker gets
from the bot's side, because every piece the bot had to remember to pass was sometimes dropped:
the user's words were paraphrased and widened, and their images were left behind. A thread the
bot starts, or sends with `--fresh`, gets a `<bot_context readonly="true">` block before the
bot's text:

| Part            | Holds                                                                               |
| --------------- | ----------------------------------------------------------------------------------- |
| User's words    | User messages and their attachments, including the worker's history on fresh sends  |
| Item            | The item and its latest three earlier threads, with titles and last replies clipped |
| Instructions    | The user's instructions. The bot's handoff rules do not apply to the worker         |
| Memory          | The full index and the absolute directory for reading individual files as needed    |
| Reference files | Skill references with absolute paths                                                |

A fresh send combines the original user messages forwarded to this thread with the user's direct
messages in the thread, ordered by time and deduplicated by message ID. It shortens older messages
first if the prompt exceeds the input limit. Threads created before forwarding was tracked still
include their stored first handoff and direct user messages. Earlier sends on those threads have
no original message IDs to recover. A plain send carries the user messages from the current bot turn.

The bot's brief describes the goal and what done looks like. Requirements come from the user's
words. Anything the bot adds is a suggestion the worker can overrule. The worker ends its final
reply with a `## Report` in the user's language, covering status, changes and links, verification
and evidence, unverified work, decisions beyond the brief, questions for the user, and an optional
Worth remembering item for durable facts. The worker gets a read-only reference index and keeps
its work outside the bot's workspace. The bot's token and CLI are never passed to the worker.

Prompts go on stdin (`-` with a quoted heredoc) or through `--prompt-file`, which the CLI reads
and sends as stdin. As shell arguments, backticked names and `$(...)` are run by the shell and
reach the worker as blanks. The thread commands refuse a `--flag` they do not take, since an
invented `--prompt` once leaked into workers' first messages as text; `--prompt` and `--message`
are accepted as the text.

`--attach <file>` forwards a file, such as a user's attachment by the path the packet shows. The
CLI resolves the path against the shell's directory; the server copies the file in as a pending
upload, and the thread's own send claims it like a composer attachment.

Each call is one HTTP request and one service operation, and the CLI never waits on a turn.
`--provider` and `--model` default to the bot's own; any provider instance the environment has
is accepted, which is how development runs worker threads on `Replay (dev)`.
`--worktree` starts the thread in its own worktree, so parallel worker threads do not edit the
same checkout. Using MCP instead would need new tools in the upstream MCP toolkit, which this
design avoids.

### Permissions

`gate.ts` returns `allow` or `ask` for an action from the user's setting and the budget; the
`deny` rows below are checks in the tools, not settings. Only actions the service performs are
gated, because those are the only ones it can stop:

| Action                                  | Default |
| --------------------------------------- | ------- |
| reads, `say`, items, routines           | allow   |
| edit its instructions                   | allow   |
| start a thread in its mode              | allow   |
| send, interrupt, settle its own threads | allow   |
| send a chat message                     | ask     |
| anything over budget                    | ask     |
| message a thread it does not own        | deny    |
| change its own permissions              | deny    |

`ask` stores the exact action in `questions` and shows it as a card in the bot's chat. Approving
claims the question once, checks ownership, scope, and budget again, runs that stored action (not
a new one from the model), records the result, and queues `question.answered`. A question with
an action expires 24 hours after it is asked; one timer per bot for the earliest expiry marks it
expired and queues `question.expired`, and approving an expired card is refused. Questions
without an action never expire.

Each bot has one long-lived tool token, created with the bot and replaced only when the user
resets it. The gate bounds the tool API, not the operating system. The work thread and worker threads have
shell access under their runtime mode, run as the same OS user as the server, and could read
another bot's token or the database. That is the trust boundary on a single-user machine, and the
reason per-turn tokens would add nothing. What a
thread does in its own shell (push, merge, release) is limited by its runtime mode and branch
protection, and guided by the instructions.

### Chat

Reading goes through the inbox's operations, so a bot sees the conversation list, unread and
mention state exactly as the inbox derives them, and messages a page at a time from the hub's
cache. Each channel is a connector instance (`connectors/chat/`): a bot with a channel on can
read every conversation of it. Chat commands exist only for the channels a bot has on, so with
no channel configured `help` and the wake packet name none.

Sending reuses the Inbox delivery operation with the user's identity. Each `@name` of someone seen on the
conversation's newest page becomes a real mention; the bot hears whom the chat app could not
notify. The card of an `ask` shows the exact text and quotes the message it replies to. When the
user has written in that conversation since approval was requested, Inbox refuses delivery and
tells the bot, which can review the conversation again before requesting a send. Messages bots sent are recorded, so
they never count as the user writing.

**Mentions.** Per channel, at most one bot wakes on mentions; setting it on another bot clears it
on the first in the same write. Turning the channel off for a bot clears it too. On each hub event for a channel, the runtime reads the conversation
list (the inbox reads it anyway, so it is cached) and compares each conversation's
`lastMentionAt` with the time already handled in `mentions`:

1. A newer mention sets a due time 30 seconds after it, if none is pending.
2. When due, a conversation whose `lastSelfMessageAt` is now after the mention is marked handled
   with no wake: the user answered.
3. Otherwise the runtime reads that conversation's newest page once, picks the messages whose
   `mentions` include the user since the handled time, marks them handled, and queues one
   `chat.mention` per message (conversation, message id, reply-thread root). It always wakes.

A busy conversation that never mentions the user costs nothing past the cached list. New
messages from authors with `isSelf` never become bot events, so a bot's own sends cannot wake it.
A paused or over-budget mention bot keeps its queue like any other event; with no mention bot,
nothing is tracked.

### Attachments (planned)

The server supports attachments. Client work follows the order in [Attachment steps](#attachment-steps).

The user's messages to a bot carry images and files the way a thread message does. Nothing new
moves bytes: the bot chat reuses upstream's attachment pipeline end to end.

- **Upload.** Clients upload exactly as their thread composers do: `attachmentsCreateUploadUrl`,
  then the bytes, which yields a pending `ChatAttachment`. The upload is not tied to a thread.
- **Send.** `/bots/send` takes `{ botId, text, attachments? }`. A message needs text or at least
  one pending upload. Limits are upstream's `getProviderAttachmentLimitError`.
- **Claim at send, not at wake.** Pending uploads expire, and a message may wait in the wake queue
  for a long time (budget, pause, a running turn). So `sendMessage` claims the attachments right
  away through `AttachmentClaims.claimPendingAttachments`, against the bot's work thread id. A bot
  with no work thread yet gets that id minted and stored first, so `dispatch` launches the thread
  under it. The claimed, persisted attachments go in a new `chat.attachments` column (JSON,
  `NULL` when none).
- **Dispatch.** `dispatch` passes the attachments of the messages the packet answers as the work
  message's `attachments`, in message order. Persisted attachments keep their original IDs and
  paths. The packet's line for each message also lists its attachments
  by name and server path, so the bot knows which message carried what, and a later turn, or a
  fresh day's session, can read an old file with its shell.
- **Over the limit.** When the merged messages exceed one message's attachment limit, the first
  ones that fit go natively and the rest go by path only, which the packet says.
- **Steering.** A message with attachments waits for the next turn if the work thread's
  provider explicitly sets `activeSteeringAcceptsAttachments` to false.
- **Display.** `GET /api/fork/bots/bot` returns each chat message's attachments. Clients resolve
  them with `resolveAssetUrl` and show them as thread messages do.
- **Delete.** Deleting a bot preserves the work thread and its files, with existing thread-deletion cleanup taking care of attachments referenced by its messages.

The bot does not send files to the user in this step; `say` stays text plus renders.

Server tests cover attachment-only and mixed messages, rejecting a missing upload without
posting, merging attachments across messages, packet paths and the over-limit fallback, and
deferring attachments when the active provider refuses them.

### Attachment steps

Each step is one `feat(bot)` commit and is usable on its own.

1. **Server.** The column, claim at send, dispatch, packet lines, steering fallback, and the
   tests above.
2. **Web and desktop.** `BotComposer` gets the thread composer's attachment button, paste
   (today `onPaste` does nothing), and drag and drop, with upstream's attachment strip and
   `attachmentUploadQueue` for progress, removal, and retry. Per-bot drafts keep their
   attachments. User messages in the chat show the thread message's image grid and file chips and
   open its previews. Verify in a real web client: paste, drop, a failed upload's retry, preview.
3. **Mobile.** See [Bots on mobile: Attachments](./mobile-bots.md#attachments-planned).
4. **Share to a bot (optional).** See the same section.

## Web

`apps/web/src/fork/bot/`, reached through the existing fork seams plus `_chat.bots.tsx`:

- **Bots page**: bot list, chat, and workspace panel. The chat reuses the inbox's message list and
  `ReplyBox`; the workspace shows items with their threads and the bot profile.
  Each bot's permissions, budget, and pause switch are a panel of the same page.
- **Hand back**: shown on the item whose thread the user has taken over. The thread view stays
  unaware of bots, as it stays unaware of the inbox.
- **Inbox bridge**: assigning a follow-up to a bot creates an open item under a provisional
  title. The assignment event asks the bot to name the user's goal in the user's language during
  that turn. Repeated assignment reuses the open item for the same handoff.
- **Settings**: the bot (name, its model and effort, and the model its threads start on, its own
  until set), permission mode and the turns-a-day budget, one group per
  connector instance, such as each chat channel (use it, off for a new bot; send messages ask or
  allow; wake on my @-mentions), and Delete. Role edits
  always run and have no row. Ids, not names, key its folder, token, and rows, so a rename moves
  nothing; its work and memory threads are retitled and the bot is told. A move of its own model to another
  provider starts a fresh session, since every packet carries what a turn needs.
- **Live updates**: the fork's one SSE stream (`/api/fork/inbox/events`) also carries
  `{ type: "bots", botId }`, which only says a bot changed; the client refetches, as the inbox does.

Mobile Profile exposes the same Instructions, memory index, and memory thread. Bot configuration lives in the
web Profile.

## Tests

Pure parts carry the logic and get unit tests beside them: `packet.ts` (including the size cap),
`gate.ts`, the ownership rule (each of the three T3-written message kinds must not take over),
the follow-up rules in `wake.ts` (including steering a `user.message` and falling back to the
queue when nothing is steerable), stale and set-aside items, the memory index cap, question expiry,
and event reduction in `events.ts` (fed a stream of domain events). The store gets the inbox's style of temp-dir tests. Integration tests drive a fake event
stream through a wake and assert the dispatched packet and the ownership switch, and restart a
runtime mid-turn to assert that reconcile requeues what was missed, using the effect-worker drain
rather than sleeps.

### Trying it locally

A dev bot must never reach the T3 the developer is using, its data, or a real chat app:

- **Own state, outside the checkout.** Run `vp run dev --home-dir <dir>` with a directory outside
  any Git checkout (the scratch project refuses one inside), seeded with
  `vp run migrate-dev-db --base-dir <dir>`. Unset inherited `T3CODE_HOME`, `T3CODE_PORT`, and
  `T3CODE_HOST` first. The CLI the dev server writes reads that directory's
  `server-runtime.json` and holds that directory's tokens, so a dev bot can only call the dev
  server.
- **Throwaway projects.** Seeded projects point at real checkouts, and a worker thread there can
  edit or push. Point dev bots only at a scratch Git repository made for the test.
- **Free worker threads.** The bot's own turns need a real model to run the CLI; use the cheapest
  one. Worker threads use `--provider devReplay --model showcase`, which produces completion,
  tool-call, and approval events without cost or file changes.
- **The example channel.** Chat reads and mentions come from the built-in example channel, never
  the real chat adapter, which would send as the user.
- **No waiting.** Routines are tried with Run now; restart recovery by stopping the dev server by
  its own PID and starting it again.

## Build order

1. Store, workspace, routes for the UI, and the Bots page with chat. A bot can be created and
   talked to; each message runs one turn in its work thread. No worker threads yet.
2. Tools and the wake loop: `say`, workspace commands with stale items and the memory index cap,
   routines with late-start times, steering, rotation with `freshContext`, pause, budget,
   restart recovery.
3. Worker threads: `thread start/send/read`, ownership, follow-up modes, PR events, Hand back.
4. Chat: `chat list/unread/read` behind the channels switch, then mention wakes per channel, then
   `chat send` through the gate with stale-approval checks, and the inbox bridge.
5. Questions with expiry, and the permissions panel.

Each step is usable on its own and ships as `feat(bot)` commits, with the seams in one
`fork(bot): wire seams` commit, as the inbox does.

## Open points

- Whether a bot may answer a worker thread's plain question itself (`t3bot thread answer`),
  escalating only approvals to the user. Until decided, every `thread.needs` goes to the user.
  The cost to the work thread is the question and the answer, plus whatever of the worker's
  transcript the bot pages in to answer well; the worker gets one answer message, as it would
  from the user. The real risk is a wrong answer the user never sees, so each answer would also
  be one line in the bot's chat.
