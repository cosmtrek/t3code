# External Forge Protocol v1

A forge adapter exposes repositories, change requests, and issues to T3 Code over JSON-RPC 2.0. The [Effect schemas](../../apps/server/src/fork/forges/protocol.ts) define the wire format. [Contract fixtures](../../apps/server/src/fork/forges/fixtures/) include a working stdio process and sample replies.

## Installation and transport

A server administrator configures a trusted executable using an absolute `command` and a string array `args`. The server spawns it directly, with the executable's directory as its working directory and the server's environment inherited. Configure credentials on the host or in the inherited environment. Store credentials outside command arguments. The launch schema has no per-adapter environment field. Use adapters installed in a location controlled by the administrator.

Each UTF-8 line on stdin or stdout is one JSON-RPC frame. Reserve stdout for protocol traffic and stderr for diagnostics. The host keeps the last 20 stderr records and retains recognizable severity labels while redacting message text. Requests and replies are limited to 8 MiB per frame. The host correlates replies by ID and allows out-of-order responses. A request has a ten-second deadline. A child exit fails its pending calls. A later call starts a new process, initializes it, and sends the new request. The host does not replay requests, including writes with an uncertain outcome. On shutdown it closes the adapter’s stdin and terminates a child that stays alive.

The host sends repository selectors, refs, and UTF-8 body text. It reads local body files itself and sends their contents. Diff results carry UTF-8 patch text. Adapter methods receive no checkout directory or local body-file path.

The first request on each process is `initialize`.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": { "protocol": 1, "instanceId": "example" }
}
```

Reply with `protocol: 1`, an `adapterVersion`, the client `descriptor`, `capabilities`, and the signed-in `viewer` or `null`. Echo the supplied `instanceId` inside the descriptor. The host rejects a mismatch. First handshakes run in the background once the server has read its configuration. Enabled adapters remain in the connecting state until they answer. Stable actor logins and opaque cursors should survive repeated reads. Timestamps use ISO 8601 with an explicit offset.

## Client descriptor

A descriptor contains the instance ID and label, the primary web authority followed by aliases, accepted SSH authorities, an optional mount such as `/git`, the default clone transport, repository path hint, change request terminology, routes, and available actions. The host exposes the descriptor to clients as provider kind `ext-<instanceId>`.

Commit SHAs may use either hex case; the host normalizes them to lowercase.

Authorities are exact `hostname[:port]` values. The mount is a path prefix on a segment boundary. Route templates begin with a slash and match the pathname below the mount. Place `{repo}` in one whole segment. It matches one or more repository segments. Place `{number}` or `{sha}` in one whole segment. A number is a positive safe integer written in decimal. A SHA is 40 or 64 hexadecimal digits. Other route segments are literal. Order alternative templates from most specific to least specific. The first change request and commit templates are used to build links.

An optional `headRefTemplate` describes the target repository's published head ref, such as `refs/changes/{number}/head`. The host can fetch that ref and check it out locally. Optional CLI create and close patterns describe literal command words separated by spaces. Checkout command examples may interpolate `{number}`, `{repo}`, `{headBranch}`, and `{repositoryUrl}`. These fields do not supply the adapter launch command.

Repository keys use the primary Web hostname and canonical repository path. An unambiguous SSH alias maps to the same key as its Web URL. The case-sensitive Web mount is stripped from HTTP(S) paths before normalization. SSH repository paths keep every namespace segment. If multiple configured instances share a hostname at different ports, a portless key remains unchanged. Change request and commit links retain a non-default port as their authority. Runtime routing uses explicit Web identity and the mount to distinguish installations.

## Methods

Repository methods take `host` and `repository`. A change request adds `number`. An issue adds a tracker-native string `key`. Check logs and reruns use repository-scoped check references. List requests use an optional opaque `cursor`, and a response with `nextCursor: null` ends the list. Change request listings honor the inclusive `updatedThrough` and `seenAt` boundary when supplied, and order changes by newest update first. Support states are `supported`, `unsupported`, or `unknown`. T3 calls optional operations only for capabilities marked `supported`. Viewer permissions are `allowed`, `forbidden`, or `unknown`. The adapter must enforce authorization again on every mutation.

| Method                   | Result                                                                        |
| ------------------------ | ----------------------------------------------------------------------------- |
| `initialize`             | Protocol, adapter version, descriptor, capabilities, and viewer               |
| `capabilities.get`       | Current capability declarations                                               |
| `url.resolve`            | Title and optional body for a same-installation URL outside the static routes |
| `repo.resolve`           | Repository identity, Web and clone URLs, and default branch                   |
| `changeRequest.get`      | A change request with the requested `summary` or `detail` view                |
| `changeRequest.list`     | Change requests matching the supplied filters, cursor, and limit              |
| `reviewThreads.list`     | Review threads, conversation comments, commits, counts, and completeness      |
| `reviewThreads.comments` | Next page of comments for the named review thread                             |
| `checks.list`            | Check runs with their actual head SHAs and a `complete` flag                  |
| `diff.read`              | A patch slice with a truncation flag and next cursor                          |
| `issue.get`              | Issue, body, and first page of comments when available                        |
| `issue.list`             | Issues matching the supplied filters, sort, cursor, and limit                 |
| `issue.comments`         | Next page of issue comments                                                   |
| `changeRequest.create`   | The newly opened change request                                               |
| `changeRequest.update`   | `null` when the supplied fields were updated                                  |
| `changeRequest.act`      | Updated change request, or `null` when the action has no representation       |
| `reviewThreads.comment`  | `null` after adding a conversation comment                                    |
| `reviewThreads.reply`    | `null` after replying to the named review thread                              |
| `reviewThreads.resolve`  | `null` after setting the thread's resolution                                  |
| `reviews.submit`         | `null` after submitting the review and its inline comments                    |
| `reviewers.list`         | Reviewer candidates for a change request                                      |
| `reviewers.set`          | `null` after updating requests for the named reviewers                        |
| `checks.logs`            | Tail text and truncation status per named check                               |
| `checks.rerun`           | Rerun result per named check                                                  |
| `watch.fingerprint`      | Opaque status and remarks fingerprints, or `null` when unavailable            |
| `watch.subscribe`        | Opaque `subscriptionId`                                                       |
| `watch.unsubscribe`      | `null` after releasing the subscription                                       |

For a head-sensitive action, enforce `expectedHeadSha` before applying the change. An optional `operationId` identifies one logical action and should make repeated submissions of that action safe. Repository creation and issue mutations are outside v1.

A change request in an indeterminate state uses `unknown`. The host treats it as a transient failure. Report the source SHA only when the adapter knows it, and preserve the merge timestamp in `mergedAt`. Keep `checks.list.complete` false whenever sampling, pagination, or an upstream failure leaves the set incomplete. A check for a different commit cannot satisfy the current head. An incomplete set may keep Watch pending.

A fingerprint can set `coversDetail: true` only when status changes on every check and mergeability change as well as change request state transitions. Send a notification once a new state is readable. Notifications carry no user data and tell T3 to fetch again.

```json
{ "jsonrpc": "2.0", "method": "forge/event", "params": { "subscriptionId": "fixture-watch" } }
```

Process exit ends all of its subscriptions. Polling remains available when an adapter offers no subscription.

## Failures

Use a JSON-RPC error response with a numeric `error.code`, a safe `error.message`, and a structured `error.data`. The domain code is `error.data.code`.

| Domain code           | Use                                                              |
| --------------------- | ---------------------------------------------------------------- |
| `INVALID_ARGUMENT`    | The request is invalid                                           |
| `AMBIGUOUS_TARGET`    | More than one target matched                                     |
| `NOT_FOUND`           | The requested object does not exist or is inaccessible           |
| `UNAUTHENTICATED`     | The adapter has no usable session                                |
| `FORBIDDEN`           | The viewer is signed in and lacks permission                     |
| `UNSUPPORTED`         | The adapter does not implement this operation                    |
| `RATE_LIMITED`        | Quota or throttling prevents the request                         |
| `CONFLICT`            | The requested change conflicts with current state                |
| `PRECONDITION_FAILED` | A supplied precondition, such as the expected source SHA, failed |
| `UNAVAILABLE`         | The adapter or upstream is temporarily unavailable               |
| `DEADLINE_EXCEEDED`   | The call exceeded its deadline                                   |
| `UPSTREAM_ERROR`      | The forge failed or returned an unusable response                |

Include `retryAt` as Unix milliseconds for rate limiting when known. For a forbidden response, an optional short `accessHint` tells the reader how to request access. Keep credentials, raw upstream responses, host paths, and command lines out of errors.

## Server management API

The server stores versioned instance configuration in `<stateDir>/forges/forges.json`. The built-in example starts disabled. `GET /api/fork/forges/descriptors` requires `orchestration:read` and lists only enabled instances that completed a handshake. It includes the client descriptor and no launch configuration. The following routes require `providers:manage`.

| Route under `/api/fork/forges` | Request                                                                |
| ------------------------------ | ---------------------------------------------------------------------- |
| `GET /`                        | List saved instances and diagnostic state                              |
| `POST /save`                   | `{ "forge": { ... }, "create": true }` to add. Omit `create` to update |
| `POST /remove`                 | `{ "instanceId": "demo" }`                                             |
| `POST /probe`                  | An instance object to start temporarily and check                      |
| `POST /test`                   | `{ "instanceId": "demo" }` to check a saved configuration              |
| `POST /simulate`               | `{ "state": "passing" }` to change the in-memory example               |

An instance object has `id`, `kind`, and `enabled`. A `stdio` instance also has `command` and `args`. The reserved `example` instance can be enabled or disabled. Its simulation states are `open`, `closed`, `merged`, `unknown`, `pending`, `passing`, `incomplete`, `rate-limited`, and `unavailable`. A managed lock on provider instances locks Forge configuration changes.

When the list, enabled state, or effective descriptor changes, `/api/fork/inbox/events` sends `{ "type": "forges" }`. Read the descriptors again on this signal and after reconnecting to refresh the client overlay. Use the overlay for the current environment when resolving a kind that can be configured on more than one server.

The management Probe and Test replies include the decoded client descriptor, supported capability
names, and the results of initialization, sign-in inspection, and the capability read. Sign-in is
unchecked when the adapter does not identify a viewer. A managed provider configuration lock prevents both Probe and Test. The management list keeps the most recent
Test result for each instance in memory. Open **Settings → Forges** on Web or desktop to probe a
new executable before saving it, test a saved instance, or simulate the built-in example.
