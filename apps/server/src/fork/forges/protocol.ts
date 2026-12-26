import * as SchemaTransformation from "effect/SchemaTransformation";
import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  IssueComment,
  IssueCommentsPage,
  IssueInvolvement,
  IssueListSort,
  IssueListState,
  IssueState,
} from "@t3tools/contracts/issue";
import {
  PullRequestAction,
  PullRequestCheckStatus,
  PullRequestComment,
  PullRequestCommit,
  PullRequestInvolvement,
  PullRequestLabel,
  PullRequestListFilters,
  PullRequestListState,
  PullRequestMergeability,
  PullRequestMergeMethod,
  PullRequestReviewCommentDraft,
  PullRequestReviewDecision,
  PullRequestReviewerCandidateList,
  PullRequestReviewerKind,
  PullRequestReviewThread,
  PullRequestReviewVerdict,
  PullRequestThreadCommentsResult,
  PullRequestUpdateMethod,
} from "@t3tools/contracts/pullRequest";
import { ForgeClientDescriptor } from "@t3tools/fork-client/forges";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const FORGE_PROTOCOL_VERSION = 1;
const Id = TrimmedNonEmptyString;
const Text = Schema.String;
const Bool = Schema.Boolean;
const opt = Schema.optional;
const nullable = Schema.NullOr;
const NumberId = Schema.Int.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
const Sha = Text.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu)).pipe(
  Schema.decodeTo(
    Text,
    SchemaTransformation.transform({
      decode: (value) => value.toLowerCase(),
      encode: (value) => value.toLowerCase(),
    }),
  ),
);
const Uri = Id.check(
  Schema.makeFilter((value) => {
    try {
      const url = new URL(value);
      if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password)
        return undefined;
    } catch {}
    return "Expected an HTTP URL without credentials.";
  }),
);

export const ForgeErrorCode = Schema.Literals([
  "INVALID_ARGUMENT",
  "AMBIGUOUS_TARGET",
  "NOT_FOUND",
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "UNSUPPORTED",
  "RATE_LIMITED",
  "CONFLICT",
  "PRECONDITION_FAILED",
  "UNAVAILABLE",
  "DEADLINE_EXCEEDED",
  "UPSTREAM_ERROR",
]);
export type ForgeErrorCode = typeof ForgeErrorCode.Type;
const ErrorData = Schema.Struct({
  code: ForgeErrorCode,
  retryAt: opt(Schema.Finite),
  accessHint: opt(Text.check(Schema.isMaxLength(256))),
});
export class ForgeError extends Schema.TaggedError<ForgeError, { readonly brand: unique symbol }>()(
  "ForgeError",
  {
    ...ErrorData.fields,
    cause: opt(Schema.Defect()),
  },
) {}

const Version = Schema.Literal("2.0");
const RpcId = Schema.Union([Text, Schema.Int]);
export const RequestFrame = Schema.Struct({
  jsonrpc: Version,
  id: RpcId,
  method: Id,
  params: Schema.Unknown,
});
export const ResponseFrame = Schema.Union([
  Schema.Struct({ jsonrpc: Version, id: RpcId, result: Schema.Unknown }),
  Schema.Struct({
    jsonrpc: Version,
    id: nullable(RpcId),
    error: Schema.Struct({
      code: Schema.Int,
      message: Text,
      data: opt(ErrorData),
    }),
  }),
]);
export const NotificationFrame = Schema.Struct({
  jsonrpc: Version,
  method: Schema.Literal("forge/event"),
  params: Schema.Struct({ subscriptionId: Id }),
});
export type NotificationFrame = typeof NotificationFrame.Type;

const Support = Schema.Literals(["supported", "unsupported", "unknown"]);
const Permission = Schema.Literals(["allowed", "forbidden", "unknown"]);
export const ForgeCapabilities = Schema.Struct({
  url: Schema.Struct({ resolve: Support }),
  changeRequests: Schema.Struct({
    read: Support,
    create: Support,
    draft: Support,
    update: Support,
    act: Support,
    search: Support,
    mergeMethods: Schema.Array(PullRequestMergeMethod),
  }),
  reviewThreads: Schema.Struct({
    read: Support,
    comment: Support,
    reply: Support,
    resolve: Support,
  }),
  reviews: Schema.Struct({ submit: Support, verdicts: Schema.Array(PullRequestReviewVerdict) }),
  reviewers: Schema.Struct({ list: Support, set: Support }),
  checks: Schema.Struct({ read: Support, logs: Support, rerun: Support }),
  diff: Schema.Struct({ read: Support }),
  issues: Schema.Struct({ read: Support, search: Support }),
  watch: Schema.Struct({ fingerprint: Support, subscribe: Support }),
});
export type ForgeCapabilities = typeof ForgeCapabilities.Type;
export const ChangeRequestPermissions = Schema.Struct({
  actions: Schema.Record(Schema.String, Permission),
  comment: Permission,
  resolve: Permission,
  review: Permission,
  reviewers: Permission,
  update: Permission,
});
export const Actor = Schema.Struct({
  login: Id,
  name: nullable(Text),
  avatarUrl: nullable(Uri),
  isBot: Bool,
});
const Repository = Schema.Struct({ host: Id, repository: Id });
const ChangeRef = Schema.Struct({ ...Repository.fields, number: NumberId });
const IssueRef = Schema.Struct({ ...Repository.fields, key: Id });
const Branch = Schema.Struct({ ref: Id, sha: opt(nullable(Sha)), repository: opt(Id) });
export const Repo = Schema.Struct({
  ...Repository.fields,
  webUrl: Uri,
  httpsUrl: nullable(Uri),
  sshUrl: nullable(Id),
  defaultBranch: nullable(Id),
});
export const ChangeRequest = Schema.Struct({
  number: NumberId,
  title: Id,
  url: Uri,
  state: Schema.Literals(["open", "closed", "merged", "unknown"]),
  source: Branch,
  target: Branch,
  author: nullable(Actor),
  draft: Bool,
  body: opt(Text),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  closedAt: opt(nullable(IsoDateTime)),
  mergedAt: opt(nullable(IsoDateTime)),
  mergeCommitSha: opt(nullable(Sha)),
  additions: opt(NonNegativeInt),
  deletions: opt(NonNegativeInt),
  changedFiles: opt(NonNegativeInt),
  mergeability: opt(PullRequestMergeability),
  reviewDecision: opt(nullable(PullRequestReviewDecision)),
  reviewers: opt(Schema.Array(Actor)),
  labels: opt(Schema.Array(PullRequestLabel)),
  permissions: opt(ChangeRequestPermissions),
});
export type ChangeRequest = typeof ChangeRequest.Type;
export const ReviewThread = PullRequestReviewThread;
export const CheckRun = Schema.Struct({
  id: opt(Id),
  name: Id,
  status: PullRequestCheckStatus,
  url: nullable(Uri),
  description: nullable(Text),
  headSha: nullable(Sha),
  required: opt(Bool),
});
export const Issue = Schema.Struct({
  key: Id,
  displayKey: Id,
  title: Id,
  url: Uri,
  author: nullable(Actor),
  state: IssueState,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  closedAt: nullable(IsoDateTime),
  assignees: Schema.Array(Actor),
  labels: Schema.Array(PullRequestLabel),
  commentCount: NonNegativeInt,
  body: opt(Text),
  comments: opt(Schema.Array(IssueComment)),
  commentsCursor: opt(nullable(Id)),
});
export const InitializeResult = Schema.Struct({
  protocol: Schema.Literal(FORGE_PROTOCOL_VERSION),
  adapterVersion: Id,
  descriptor: ForgeClientDescriptor,
  capabilities: ForgeCapabilities,
  viewer: nullable(Actor),
});
export type InitializeResult = typeof InitializeResult.Type;

export interface ForgeMethod<P, R> {
  readonly name: string;
  readonly decodeParams: (value: P) => Effect.Effect<P, Schema.SchemaError>;
  readonly decodeResult: (value: unknown) => Effect.Effect<R, Schema.SchemaError>;
}

function method<
  Name extends string,
  P extends Schema.ConstraintDecoder<unknown>,
  R extends Schema.ConstraintDecoder<unknown>,
>(name: Name, params: P, result: R) {
  const decodeParams = Schema.decodeUnknownEffect(params, { onExcessProperty: "error" });
  const decodeResult = Schema.decodeUnknownEffect(result);
  return { name, params, result, decodeParams, decodeResult };
}

const empty = Schema.Struct({});
const cursor = opt(Id);
const ack = Schema.Null;
const checkReference = Schema.Struct({ name: Id, url: nullable(Uri), nativeId: opt(Id) });
export const methods = {
  initialize: method(
    "initialize",
    Schema.Struct({
      protocol: InitializeResult.fields.protocol,
      instanceId: ForgeClientDescriptor.fields.instanceId,
    }),
    InitializeResult,
  ),
  resolveUrl: method(
    "url.resolve",
    Schema.Struct({ url: Uri }),
    Schema.Struct({ title: Id, body: nullable(Text) }),
  ),
  resolveRepo: method("repo.resolve", Repository, Repo),
  getChange: method(
    "changeRequest.get",
    Schema.Struct({
      ...ChangeRef.fields,
      view: Schema.Literals(["summary", "detail"]),
    }),
    ChangeRequest,
  ),
  listChanges: method(
    "changeRequest.list",
    Schema.Struct({
      ...Repository.fields,
      state: PullRequestListState,
      limit: NumberId,
      cursor,
      head: opt(Id),
      involvement: opt(PullRequestInvolvement),
      viewer: opt(Text),
      query: opt(Text),
      filters: opt(PullRequestListFilters),
      updatedThrough: opt(Text),
      seenAt: opt(Schema.Array(NumberId)),
    }),
    Schema.Struct({
      items: Schema.Array(ChangeRequest),
      nextCursor: nullable(Id),
      truncated: Bool,
    }),
  ),
  listThreads: method(
    "reviewThreads.list",
    ChangeRef,
    Schema.Struct({
      threads: Schema.Array(ReviewThread),
      comments: Schema.Array(PullRequestComment),
      commits: Schema.Array(PullRequestCommit),
      commentCount: NonNegativeInt,
      complete: Bool,
    }),
  ),
  threadComments: method(
    "reviewThreads.comments",
    Schema.Struct({
      ...ChangeRef.fields,
      threadId: Id,
      cursor: Id,
    }),
    PullRequestThreadCommentsResult,
  ),
  listChecks: method(
    "checks.list",
    ChangeRef,
    Schema.Struct({ items: Schema.Array(CheckRun), complete: Bool }),
  ),
  readDiff: method(
    "diff.read",
    Schema.Struct({
      ...ChangeRef.fields,
      cursor,
      commit: opt(Sha),
      path: opt(Id),
    }),
    Schema.Struct({ patch: Text, truncated: Bool, nextCursor: nullable(Id) }),
  ),
  getIssue: method("issue.get", IssueRef, Issue),
  listIssues: method(
    "issue.list",
    Schema.Struct({
      ...Repository.fields,
      state: IssueListState,
      sort: IssueListSort,
      limit: NumberId,
      cursor,
      query: opt(Text),
      viewer: opt(Id),
      involvement: IssueInvolvement,
      labels: opt(Schema.Array(Id)),
      assignee: opt(Id),
    }),
    Schema.Struct({ items: Schema.Array(Issue), nextCursor: nullable(Id) }),
  ),
  issueComments: method(
    "issue.comments",
    Schema.Struct({ ...IssueRef.fields, cursor: Id }),
    IssueCommentsPage,
  ),
  capabilities: method("capabilities.get", empty, ForgeCapabilities),
  createChange: method(
    "changeRequest.create",
    Schema.Struct({
      ...Repository.fields,
      source: Branch,
      target: Branch,
      title: Id,
      body: Text,
      draft: opt(Bool),
    }),
    ChangeRequest,
  ),
  updateChange: method(
    "changeRequest.update",
    Schema.Struct({
      ...ChangeRef.fields,
      title: opt(Id),
      body: opt(Text),
      maintainerCanModify: opt(Bool),
    }),
    ack,
  ),
  act: method(
    "changeRequest.act",
    Schema.Struct({
      ...ChangeRef.fields,
      action: PullRequestAction,
      expectedHeadSha: opt(Sha),
      operationId: opt(Id),
      mergeMethod: opt(PullRequestMergeMethod),
      updateMethod: opt(PullRequestUpdateMethod),
    }),
    nullable(ChangeRequest),
  ),
  comment: method("reviewThreads.comment", Schema.Struct({ ...ChangeRef.fields, body: Text }), ack),
  reply: method(
    "reviewThreads.reply",
    Schema.Struct({ ...ChangeRef.fields, threadId: Id, body: Text }),
    ack,
  ),
  resolveThread: method(
    "reviewThreads.resolve",
    Schema.Struct({ ...ChangeRef.fields, threadId: Id, resolved: Bool }),
    ack,
  ),
  submitReview: method(
    "reviews.submit",
    Schema.Struct({
      ...ChangeRef.fields,
      verdict: PullRequestReviewVerdict,
      body: Text,
      comments: Schema.Array(PullRequestReviewCommentDraft),
      expectedHeadSha: opt(Sha),
    }),
    ack,
  ),
  listReviewers: method(
    "reviewers.list",
    Schema.Struct({ ...ChangeRef.fields, query: opt(Text) }),
    PullRequestReviewerCandidateList,
  ),
  setReviewers: method(
    "reviewers.set",
    Schema.Struct({
      ...ChangeRef.fields,
      reviewers: Schema.Array(Schema.Struct({ id: Id, kind: PullRequestReviewerKind })),
      requested: Bool,
    }),
    ack,
  ),
  checkLogs: method(
    "checks.logs",
    Schema.Struct({
      ...Repository.fields,
      checks: Schema.Array(checkReference),
      tailLines: NumberId,
    }),
    Schema.Array(
      Schema.Struct({
        name: Id,
        url: nullable(Uri),
        log: nullable(Text),
        truncated: Bool,
        detail: nullable(Text),
      }),
    ),
  ),
  rerunChecks: method(
    "checks.rerun",
    Schema.Struct({
      ...Repository.fields,
      checks: Schema.Array(checkReference),
    }),
    Schema.Array(Schema.Struct({ name: Id, rerun: Bool, detail: nullable(Text) })),
  ),
  fingerprint: method(
    "watch.fingerprint",
    ChangeRef,
    nullable(
      Schema.Struct({
        status: Id,
        remarks: Id,
        coversDetail: Schema.optionalKey(Bool),
      }),
    ),
  ),
  subscribe: method("watch.subscribe", ChangeRef, NotificationFrame.fields.params),
  unsubscribe: method("watch.unsubscribe", NotificationFrame.fields.params, ack),
};

const methodSupport: Readonly<
  Record<string, (capabilities: ForgeCapabilities) => typeof Support.Type>
> = {
  [methods.resolveUrl.name]: (capabilities) => capabilities.url.resolve,
  [methods.getChange.name]: (capabilities) => capabilities.changeRequests.read,
  [methods.listChanges.name]: (capabilities) => capabilities.changeRequests.read,
  [methods.createChange.name]: (capabilities) => capabilities.changeRequests.create,
  [methods.updateChange.name]: (capabilities) => capabilities.changeRequests.update,
  [methods.act.name]: (capabilities) => capabilities.changeRequests.act,
  [methods.listThreads.name]: (capabilities) => capabilities.reviewThreads.read,
  [methods.threadComments.name]: (capabilities) => capabilities.reviewThreads.read,
  [methods.comment.name]: (capabilities) => capabilities.reviewThreads.comment,
  [methods.reply.name]: (capabilities) => capabilities.reviewThreads.reply,
  [methods.resolveThread.name]: (capabilities) => capabilities.reviewThreads.resolve,
  [methods.submitReview.name]: (capabilities) => capabilities.reviews.submit,
  [methods.listReviewers.name]: (capabilities) => capabilities.reviewers.list,
  [methods.setReviewers.name]: (capabilities) => capabilities.reviewers.set,
  [methods.listChecks.name]: (capabilities) => capabilities.checks.read,
  [methods.checkLogs.name]: (capabilities) => capabilities.checks.logs,
  [methods.rerunChecks.name]: (capabilities) => capabilities.checks.rerun,
  [methods.readDiff.name]: (capabilities) => capabilities.diff.read,
  [methods.getIssue.name]: (capabilities) => capabilities.issues.read,
  [methods.listIssues.name]: (capabilities) => capabilities.issues.read,
  [methods.issueComments.name]: (capabilities) => capabilities.issues.read,
  [methods.fingerprint.name]: (capabilities) => capabilities.watch.fingerprint,
  [methods.subscribe.name]: (capabilities) => capabilities.watch.subscribe,
  [methods.unsubscribe.name]: (capabilities) => capabilities.watch.subscribe,
};

export function supportsRequest(name: string, handshake: InitializeResult) {
  const support = methodSupport[name];
  return support === undefined || support(handshake.capabilities) === "supported";
}
