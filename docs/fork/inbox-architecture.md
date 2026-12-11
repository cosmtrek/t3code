# Inbox architecture

How the inbox and its channels sit in T3 Code, and how a request moves through them. The adapter
API is in [channel-protocol.md](./channel-protocol.md); seams, sync steps, and delegation rules are
in [FORK.md](../../FORK.md#inbox-and-channels). How the UI should look and behave is in
[inbox-design.md](./inbox-design.md).

## Where it sits

```mermaid
flowchart TB
  subgraph clients[Clients]
    web[Web / Desktop]
    mobile[Mobile]
  end

  subgraph env["Environment: one T3 server on one machine"]
    subgraph core[Upstream core]
      ws[ws.ts: WebSocket RPC]
      orch[orchestration-v2: Orchestrator, EventSink, EffectWorker]
      svc[ThreadLaunchService / ThreadManagementService]
      prov[Provider adapters]
      cli[Agent CLI subprocess]
      ws --> orch --> svc
      orch --> prov --> cli
    end
    subgraph fork[Fork: apps/server/src/fork]
      routes["/api/fork/* HTTP + SSE"]
      inbox[InboxRuntime: operations, ChannelHub]
      state["&lt;stateDir&gt;/channels/"]
      routes --> inbox <--> state
    end
    adapter[Chat adapter process, loopback]
  end

  im[Chat service]

  web & mobile -->|threads, settings, terminals| ws
  web -->|media ticket| routes
  inbox -->|"1: launchThread"| svc
  svc -->|"2: thread events, shells"| inbox
  cli -->|"3: t3inbox"| routes
  inbox <-->|HTTP + SSE| adapter <--> im
```

- **Channels belong to an environment.** An adapter only listens on loopback, so it runs on the
  same machine as the T3 server. A remote client (another browser, app.t3.codes, a tunnel) sees
  the inbox of the environment it is connected to.
- **The core does not know the inbox exists.** There are three touchpoints:
  1. The inbox starts an ordinary thread with `ThreadMessageIntake.launchThread`.
  2. It follows `streamDomainEvents` for run, archive, and delete events, and reads
     `getThreadShell` when it fetches.
  3. The agent reads new chat messages and sends through the delegation-scoped Inbox CLI.
- **No WebSocket RPC, no contracts.** Plain HTTP routes keep upstream syncs cheap. Because of
  this, the inbox has no shared client types and no MCP tools, and only web and desktop have a
  UI. Mobile could use the same routes and the same media ticket.

## Layers

| Layer   | Web (`apps/web/src/fork`)                                                      | Server (`apps/server/src/fork`)                                       |
| ------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Seam    | sidebar, settings nav and search, two route files                              | `server.ts` → `layer.ts` (routes, linked threads, `InboxRuntime`)     |
| Entry   | `InboxPage`, `ConversationPane`, `FollowUpMarker`, `FollowUpsPopover`, dialogs | `http.ts`: auth scope, one operation, error mapping                   |
| Logic   | `useForkResource`, `inboxView.ts`                                              | `inbox/operations.ts`; pure `derive.ts`, `context.ts`, `artifacts.ts` |
| State   | one SSE stream per environment                                                 | `InboxRuntime.ts` (hub, `store.ts`, `fs.watch`), `linkedThreads.ts`   |
| Channel | —                                                                              | `channels/hub.ts`: per-channel status, cache, paging, last good data  |
| Wire    | `forkApiAccess.ts`: per-environment address and media ticket                   | `channels/transport.ts`, `protocol.ts`; example channel in process    |

## One request: listing the inbox

```mermaid
sequenceDiagram
  participant UI as InboxPage / useForkResource
  participant R as http.ts
  participant O as operations.readChannel
  participant H as ChannelHub
  participant A as Adapter

  UI->>R: GET /api/fork/inbox/conversations?channelId (media ticket)
  R->>O: authenticate read scope, provide InboxRuntime
  O->>H: getAllPages(conversations)
  H->>H: status allows reading? 20 s cache hit? same read in flight?
  H->>A: GET with Bearer token, 10 s timeout
  A-->>H: page {items, nextCursor}
  Note over H: Decode items one by one and skip bad ones.<br/>When the adapter is unreachable, serve the last good answer (stale).
  H-->>O: conversations
  O->>O: merge reads, delegations, links, and thread folders
  O-->>UI: conversations newest first, and the delegations
```

One read of the conversation list is all the list costs; each conversation carries its own read
and mention summary. The other routes go through the same layers. `conversation` reads one page
of a conversation's messages for the chat view. `delegation` reads what a delegation covers: a
reply thread through `?root=`, or a range by paging the conversation back to its first message.
`delegate` ends in `launchThread`, in the checkout the dialog chose; `send` ends in the adapter's
`POST /messages`. Follow-up markers and the conversation's Follow-ups popover link directly to the
thread's own chat for Agent work, or to the Bot chat for a Bot's worker threads.

## Change signals

The SSE stream at `/api/fork/inbox/events` sends invalidation signals. An `inbox` signal carries
the channel ID and may carry a conversation ID from the adapter. The client waits 250 ms, then
refreshes the channel's conversation list. Open conversation and delegation details refresh if
the signal names their conversation or omits the conversation ID.

| Source                                                                   | Raised by                        |
| ------------------------------------------------------------------------ | -------------------------------- |
| Adapter `/events` (any event, or a reconnect)                            | `ChannelHub.onEvent`             |
| Channel status or health changed                                         | `ChannelHub.check`               |
| Only `lastSyncAt` moved (sent as `{ type: "sync" }`)                     | `ChannelHub.check`               |
| A listing the overview stopped waiting for landed (`{ type: "counts" }`) | `Inbox.overview`                 |
| A thread wrote to its context folder (300 ms debounce)                   | `fs.watch` in `InboxRuntime`     |
| A linked thread's run status changed, or it was archived or deleted      | `linkedThreads.ts`               |
| A Bot workspace changes                                                  | Inbox follows Bot profile events |
| Save, remove, delegate, send, read, seen, or read all                    | the operation itself             |

State is derived on fetch. Requests for one channel share a derivation until the hub's
`revision` for it moves (any signal above except `sync` and `counts`) or it is 10 s old, so a missed signal is
fixed by the next one, or by the client's 60 s poll while the page is visible. Wait times are not
sent: the client works them out from `lastMessageAt`, so an unchanged list keeps its ETag and the
browser's revalidation gets a 304. `inbox.sqlite` stores only what cannot be derived: how far
each conversation was read, the delegations, and links between delegations and threads.

The overview waits 500 ms for each channel's listing. A slower one, such as a cold read from the
adapter, answers with `unreadCount: null` and `attention: null` so the sidebar does not wait on
it; `counts` follows once the read lands, and the refetch reuses it.

## Two layers

The inbox is a mirror of the chat app with T3 Code's own layer on top, and each fact belongs to
one of them:

- **Conversations and messages** are the chat app's. The list has one row per conversation, the
  chat view shows its messages with their reply links, and reading follows the chat app. The
  adapter reports these; T3 adds nothing the chat app does not have.
- **Delegations** are T3 Code's. A delegation is a set of messages handed to a thread: a message
  and its replies (`chain`), or a message through a later one (`range`, fixed when delegated).
  Its id hashes the channel, conversation, and first message, so delegating the same messages
  again is the same delegation with a new thread. Threads, send previews, and whether the
  user saw the latest run belong to the delegation.

Each new Agent thread gets a `t3inbox` command in its context folder. Its token scopes the command
to that delegation and becomes invalid when the current thread is replaced. The command can read
new conversation messages and preview a reply received on stdin. Inbox stores the latest preview
for the delegation. The agent copies the preview into its provider's question tool and sends the
approved version. If the user wrote in the conversation after the preview, the send is refused.
Inbox claims the preview before contacting the adapter. A claimed version stays unavailable
for another send even when the adapter response or subsequent archive is incomplete.
Open delegations get refreshed wrappers when the server starts. A delegation keeps its original
conversation identity and reply rules even after the channel stops listing the conversation.

A delegation made before protocol v2 was a v1 topic. Its topic id was its first message's id, so
it kept its id and folder; it has no stored scope and reads as a reply thread, or in a DM as the
six hours from its first message that the topic was.

## Read state

A conversation is unread when someone else wrote after every read mark, or when the user pinned
it unread. It shows a mention when a message mentions me after every read mark and after my own
last message. A delegation has an unseen result when its thread finished a run after the user
last looked. Each mark moves forward only and compares with one kind of time:

- Message marks are message times: `read_at` (the newest message the client showed when the
  conversation was opened), the adapter's `selfReadThroughAt`, and the channel's
  `read_all_before`. T3 never writes a read back to the chat app: the chat app's own unread
  state is the user's reminder to check there.
- `agent_seen_at` is the run end the client showed. A run still going has no end, so opening a
  delegation mid-run leaves the run's result unseen once it finishes. Stopped, cancelled, and
  rolled-back runs and background-work wakes have nothing new and do not count.
- `read_all_before` starts a week before the channel is first read, so connecting a channel does
  not flood the list. The server's read-all endpoint moves it, though no client calls it now. It
  also covers run ends.

The client reports reads; fetching never does, since polls and background tabs fetch too. A
message that arrives while a conversation is open stays unread until the user acts on it again.
The overview count includes unmuted unread DMs and unread mentions, once per conversation.
It also sends those conversations in `attention`. The sidebar shows the first three, unread
DMs first and then mentions, each newest first.

The Unread view follows the chat app instead: a muted conversation shows there only when it
mentions me, and the tab counts unread messages, using the adapter's `unreadCount` and 1 when it
has none. A muted conversation counts only its mention. All lists muted conversations as usual.
