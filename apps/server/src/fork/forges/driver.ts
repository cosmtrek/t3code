import type { GitCommandError } from "@t3tools/contracts/git";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import {
  SourceControlProviderError,
  ChangeRequest as SchemaSourceChange,
  type SourceControlFailureReason,
} from "@t3tools/contracts/sourceControl";
import { parseExternalForgeRemote, type ForgeClientDescriptor } from "@t3tools/fork-client/forges";
import type { SourceControlDriverInstance } from "@t3tools/source-control-core/server/driver";
import { providerAuth } from "@t3tools/source-control-core/server/discovery";
import {
  IssueTrackerError,
  type IssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import {
  PullRequestProviderError,
  type ProviderChangeRequest,
  type ProviderChangeRequestSummary,
  type ProviderCheck,
  type ProviderRepositoryRef,
  type PullRequestProviderApi,
} from "@t3tools/source-control-core/server/PullRequestProvider";
import { rollupCheckStatuses } from "@t3tools/source-control-core/server/pullRequestChecks";
import type { SourceControlHost } from "@t3tools/source-control-core/server/SourceControlHost";
import type {
  SourceControlProvider,
  SourceControlProviderContext,
} from "@t3tools/source-control-core/server/SourceControlProvider";
import { sourceControlRefFromInput } from "@t3tools/source-control-core/server/SourceControlProvider";
import {
  parseGitRemoteHost,
  type SourceControlDefinition,
} from "@t3tools/source-control-core/shared/definition";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  ForgeError,
  methods,
  type ChangeRequest,
  type ForgeMethod,
  type InitializeResult,
} from "./protocol.ts";
import type { ForgeConnection } from "./transport.ts";

const supported = (value: string) => value === "supported";
const unavailable = () => new ForgeError({ code: "UNSUPPORTED" });
const unknownState = () => new ForgeError({ code: "UPSTREAM_ERROR" });
const toRepo = ({ host, repository }: Pick<ProviderRepositoryRef, "host" | "repository">) => ({
  host,
  repository,
});
const toChange = (input: ProviderRepositoryRef & { readonly number: number }) => ({
  ...toRepo(input),
  number: input.number,
});

const pullReason = {
  RATE_LIMITED: "rate-limited",
  UNAUTHENTICATED: "unauthenticated",
  FORBIDDEN: "forbidden",
  NOT_FOUND: "not-found",
} as const;
const sourceReason = {
  ...pullReason,
  INVALID_ARGUMENT: "invalid",
  UNSUPPORTED: "invalid",
  UNAVAILABLE: "unreachable",
  DEADLINE_EXCEEDED: "unreachable",
} satisfies Partial<Record<ForgeError["code"], SourceControlFailureReason>>;

const failureDetail = (error: ForgeError) => `The forge adapter reported ${error.code}.`;

const decodeSourceChange = Schema.decodeUnknownEffect(SchemaSourceChange);

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

const asSummary = Effect.fn("ExternalForgeDriver.summary")(function* (change: ChangeRequest) {
  if (change.state === "unknown") return yield* unknownState();
  return {
    number: change.number,
    title: change.title,
    url: change.url,
    headBranch: change.source.ref,
    baseBranch: change.target.ref,
    state: change.state,
    isDraft: change.draft,
    updatedAt: change.updatedAt,
    author: change.author,
    additions: change.additions ?? 0,
    deletions: change.deletions ?? 0,
    changedFiles: change.changedFiles ?? 0,
    mergeability: change.mergeability ?? "unknown",
    reviewDecision: change.reviewDecision ?? null,
    closedAt: change.closedAt ?? null,
    mergedAt: change.mergedAt ?? null,
    headSha: change.source.sha ?? undefined,
    headRepositoryNameWithOwner: change.source.repository ?? null,
    createdAt: change.createdAt,
    reviewRequestLogins: change.reviewers?.map((reviewer) => reviewer.login) ?? [],
    labels: change.labels ?? [],
  } satisfies ProviderChangeRequestSummary & ProviderChangeRequest;
});

type CheckPage = typeof methods.listChecks.result.Type;
function checksFor(change: ChangeRequest, page: CheckPage) {
  const head = change.source.sha?.toLowerCase();
  const checks: ProviderCheck[] = [];
  let incomplete = !page.complete || head === undefined;
  for (const check of page.items) {
    if (head === undefined || check.headSha?.toLowerCase() !== head) {
      if (check.status === "pending" || check.status === "action-required") incomplete = true;
      continue;
    }
    const { headSha: _head, id, ...item } = check;
    checks.push({ ...item, ...(id === undefined ? {} : { nativeId: id }) });
  }
  if (incomplete) {
    checks.push({
      name: "Current head checks are incomplete",
      status: "pending",
      description: null,
      url: null,
      placeholder: true,
    });
  }
  return checks;
}

export function makeExternalForgeDriver(
  connection: ForgeConnection,
  handshake: InitializeResult,
  definition: SourceControlDefinition,
  fs: Pick<FileSystem.FileSystem, "readFileString">,
  git: SourceControlHost["Service"]["git"],
  operationId: Effect.Effect<string>,
): SourceControlDriverInstance {
  const { descriptor, capabilities: cap } = handshake;
  const { kind } = definition;
  const primary = descriptor.webAuthorities[0].toLowerCase();
  const authorities = new Set(
    descriptor.webAuthorities.map((authority) => authority.toLowerCase()),
  );
  const servesHost = (host: string) => authorities.has(host.toLowerCase());
  const acceptsUrl = (url: URL) =>
    ["http:", "https:"].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    servesHost(url.host) &&
    url.pathname.startsWith(`${descriptor.basePath ?? ""}/`);
  const actionList = supported(cap.changeRequests.act) ? descriptor.actions : [];
  const canComment = supported(cap.reviewThreads.comment);
  const canReview = supported(cap.reviews.submit);
  const canResolve = supported(cap.reviewThreads.resolve);
  const canReply = supported(cap.reviewThreads.reply);
  const canEdit = supported(cap.changeRequests.update);
  const canSetReviewers = supported(cap.reviewers.set);
  const canDiff = supported(cap.diff.read);
  const canChecks = supported(cap.checks.read);
  const canReadThreads = supported(cap.reviewThreads.read);
  const verdicts = canReview ? cap.reviews.verdicts : [];
  const mergeMethods = supported(cap.changeRequests.act) ? cap.changeRequests.mergeMethods : [];

  const toPullError = (operation: string) => (error: ForgeError) =>
    new PullRequestProviderError({
      provider: kind,
      operation,
      reason: pullReason[error.code as keyof typeof pullReason] ?? "failed",
      detail: failureDetail(error),
      ...(error.code === "RATE_LIMITED" && error.retryAt !== undefined
        ? { retryAt: error.retryAt }
        : {}),
      ...(error.code === "FORBIDDEN" && error.accessHint !== undefined
        ? { accessHint: error.accessHint }
        : {}),
      cause: error,
    });
  const toSourceError = (operation: string, cwd: string) => (error: ForgeError) =>
    new SourceControlProviderError({
      provider: kind,
      operation,
      cwd,
      detail: failureDetail(error),
      reason: sourceReason[error.code as keyof typeof sourceReason] ?? "unreachable",
      cause: error,
    });

  const checkedHost = (host: string) =>
    servesHost(host) ? Effect.void : Effect.fail(new ForgeError({ code: "INVALID_ARGUMENT" }));
  const call = <P, R>(method: ForgeMethod<P, R>, params: NoInfer<P>, enabled = true) =>
    enabled ? connection.call(method, params) : Effect.fail(unavailable());

  const readChange = (
    input: Parameters<PullRequestProviderApi["getChangeRequest"]>[0],
    view: "summary" | "detail",
  ) =>
    checkedHost(input.host).pipe(
      Effect.andThen(
        call(methods.getChange, { ...toChange(input), view }, supported(cap.changeRequests.read)),
      ),
      Effect.flatMap((change) =>
        asSummary(change).pipe(Effect.map((summary) => ({ change, summary }))),
      ),
    );

  const readChecks = (
    input: Parameters<PullRequestProviderApi["getChangeRequest"]>[0],
    change: ChangeRequest,
  ) =>
    call(methods.listChecks, toChange(input), canChecks).pipe(
      Effect.map((page) => checksFor(change, page)),
    );

  const permissions = (change: ChangeRequest) => {
    const values = change.permissions;
    return {
      actions: actionList.filter((action) => values?.actions[action] !== "forbidden"),
      comment: canComment && values?.comment !== "forbidden",
      resolve: canResolve && values?.resolve !== "forbidden",
      verdicts: values?.review === "forbidden" ? [] : verdicts,
      requestReviewers: canSetReviewers && values?.reviewers !== "forbidden",
      editChangeRequest: canEdit && values?.update !== "forbidden",
    };
  };

  const getViewer = () =>
    connection
      .initialize()
      .pipe(
        Effect.flatMap(({ viewer }) =>
          viewer === null
            ? Effect.fail(new ForgeError({ code: "UNAUTHENTICATED" }))
            : Effect.succeed(viewer.login),
        ),
      );

  const pullRequests: PullRequestProviderApi = {
    kind,
    capabilities: {
      diff: canDiff,
      comment: canComment,
      actions: actionList,
      mergeMethods,
      search: supported(cap.changeRequests.search),
      review: { inlineComment: canReview, reply: canReply, resolve: canResolve, verdicts },
      reviewers: { request: canSetReviewers, listCandidates: supported(cap.reviewers.list) },
      edit: { changeRequest: canEdit, comment: false },
    },
    servesHost,
    getViewer: () => getViewer().pipe(Effect.mapError(toPullError("initialize"))),
    listChangeRequests: (input) =>
      checkedHost(input.host).pipe(
        Effect.andThen(
          call(
            methods.listChanges,
            {
              ...toRepo(input),
              state: input.state,
              limit: input.limit,
              involvement: input.involvement,
              viewer: input.viewer,
              query: input.query,
              filters: input.filters,
              cursor: input.cursor?.resumeAfter,
              updatedThrough: input.cursor?.updatedBefore,
              seenAt: input.cursor?.seenAt,
            },
            supported(cap.changeRequests.read),
          ),
        ),
        Effect.flatMap((page) =>
          Effect.forEach(page.items, asSummary).pipe(
            Effect.map((items) => ({
              items,
              truncated: page.truncated,
              continues: page.nextCursor !== null,
              ...(page.nextCursor === null ? {} : { resumeAfter: page.nextCursor }),
            })),
          ),
        ),
        Effect.mapError(toPullError(methods.listChanges.name)),
      ),
    getChangeRequestSummary: (input) =>
      readChange(input, "summary").pipe(
        Effect.flatMap(({ change, summary }) =>
          canChecks && change.state === "open"
            ? readChecks(input, change).pipe(
                Effect.map((checks) => ({
                  ...summary,
                  checksState: rollupCheckStatuses(checks.map((check) => check.status)),
                })),
              )
            : Effect.succeed(summary),
        ),
        Effect.mapError(toPullError(methods.getChange.name)),
      ),
    getChangeRequest: (input) =>
      readChange(input, "detail").pipe(
        Effect.flatMap(({ change, summary }) =>
          (canChecks && change.state === "open"
            ? readChecks(input, change)
            : Effect.succeed([])
          ).pipe(
            Effect.map((checks) => ({
              ...summary,
              headSha: change.source.sha ?? null,
              closedAt: change.closedAt ?? null,
              mergedAt: change.mergedAt ?? null,
              mergeCommitSha: change.mergeCommitSha ?? null,
              body: change.body ?? "",
              reviewers: change.reviewers ?? [],
              checks,
              checksState: rollupCheckStatuses(checks.map((check) => check.status)),
              viewerPermissions: permissions(change),
              mergeCapabilities: {
                merge: mergeMethods.includes("merge"),
                squash: mergeMethods.includes("squash"),
                rebase: mergeMethods.includes("rebase"),
                "fast-forward": mergeMethods.includes("fast-forward"),
              },
            })),
          ),
        ),
        Effect.mapError(toPullError(methods.getChange.name)),
      ),
    ...(canChecks
      ? {
          getChangeRequestChecks: (input) =>
            readChange(input, "summary").pipe(
              Effect.flatMap(({ change, summary }) =>
                (change.state === "open" ? readChecks(input, change) : Effect.succeed([])).pipe(
                  Effect.map((checks) => ({ state: summary.state, checks })),
                ),
              ),
              Effect.mapError(toPullError(methods.listChecks.name)),
            ),
        }
      : {}),
    getChangeRequestActivity: (input) =>
      checkedHost(input.host).pipe(
        Effect.andThen(
          canReadThreads
            ? call(methods.listThreads, toChange(input)).pipe(
                Effect.map((page) => ({
                  comments: page.comments,
                  commentCount: page.commentCount,
                  commentsTruncated: !page.complete,
                  reviewThreads: page.threads,
                  reviewThreadsTruncated: !page.complete,
                  commits: page.commits,
                })),
              )
            : Effect.succeed({
                comments: [],
                commentCount: 0,
                commentsTruncated: true,
                reviewThreads: [],
                reviewThreadsTruncated: true,
                commits: [],
              }),
        ),
        Effect.mapError(toPullError(methods.listThreads.name)),
      ),
    ...(canReadThreads
      ? {
          getReviewThreadComments: (input) =>
            checkedHost(input.host).pipe(
              Effect.andThen(
                call(methods.threadComments, {
                  ...toChange(input),
                  threadId: input.threadId,
                  cursor: input.cursor,
                }),
              ),
              Effect.mapError(toPullError(methods.threadComments.name)),
            ),
        }
      : {}),
    getViewerPermissions: (input) =>
      readChange(input, "detail").pipe(
        Effect.map(({ change }) => permissions(change)),
        Effect.mapError(toPullError(methods.getChange.name)),
      ),
    getDiff: (input) =>
      checkedHost(input.host).pipe(
        Effect.andThen(
          call(
            methods.readDiff,
            { ...toChange(input), cursor: input.cursor, commit: input.commit, path: input.path },
            canDiff,
          ),
        ),
        Effect.mapError(toPullError(methods.readDiff.name)),
      ),
    runAction: (input) =>
      checkedHost(input.host).pipe(
        Effect.andThen(operationId),
        Effect.flatMap((id) =>
          call(
            methods.act,
            {
              ...toChange(input),
              action: input.action,
              expectedHeadSha: input.expectedHeadSha,
              operationId: id,
              mergeMethod: input.mergeMethod,
              updateMethod: input.updateMethod,
            },
            actionList.includes(input.action) && input.stackNumber === undefined,
          ),
        ),
        Effect.flatMap((change) => (change === null ? Effect.void : asSummary(change))),
        Effect.mapError(toPullError(methods.act.name)),
      ),
    ...(canEdit
      ? {
          updateChangeRequest: (input) =>
            checkedHost(input.host).pipe(
              Effect.andThen(
                call(methods.updateChange, {
                  ...toChange(input),
                  title: input.title,
                  body: input.body,
                  maintainerCanModify: input.maintainerCanModify,
                }),
              ),
              Effect.asVoid,
              Effect.mapError(toPullError(methods.updateChange.name)),
            ),
        }
      : {}),
    comment: (input) =>
      checkedHost(input.host).pipe(
        Effect.andThen(call(methods.comment, { ...toChange(input), body: input.body }, canComment)),
        Effect.asVoid,
        Effect.mapError(toPullError(methods.comment.name)),
      ),
    replyToThread: (input) =>
      checkedHost(input.host).pipe(
        Effect.andThen(
          call(
            methods.reply,
            { ...toChange(input), threadId: input.threadId, body: input.body },
            canReply,
          ),
        ),
        Effect.asVoid,
        Effect.mapError(toPullError(methods.reply.name)),
      ),
    setThreadResolution: (input) =>
      checkedHost(input.host).pipe(
        Effect.andThen(
          call(
            methods.resolveThread,
            { ...toChange(input), threadId: input.threadId, resolved: input.resolved },
            canResolve,
          ),
        ),
        Effect.asVoid,
        Effect.mapError(toPullError(methods.resolveThread.name)),
      ),
    submitReview: (input) =>
      checkedHost(input.host).pipe(
        Effect.andThen(
          call(
            methods.submitReview,
            {
              ...toChange(input),
              body: input.body,
              comments: input.comments,
              expectedHeadSha: input.expectedHeadSha,
              verdict: input.verdict,
            },
            verdicts.includes(input.verdict),
          ),
        ),
        Effect.asVoid,
        Effect.mapError(toPullError(methods.submitReview.name)),
      ),
    listReviewerCandidates: (input) =>
      checkedHost(input.host).pipe(
        Effect.andThen(
          call(
            methods.listReviewers,
            { ...toChange(input), query: input.query },
            supported(cap.reviewers.list),
          ),
        ),
        Effect.mapError(toPullError(methods.listReviewers.name)),
      ),
    setReviewerRequest: (input) =>
      checkedHost(input.host).pipe(
        Effect.andThen(
          call(
            methods.setReviewers,
            { ...toChange(input), reviewers: input.reviewers, requested: input.requested },
            canSetReviewers,
          ),
        ),
        Effect.asVoid,
        Effect.mapError(toPullError(methods.setReviewers.name)),
      ),
    setReaction: () => Effect.fail(toPullError("setReaction")(unavailable())),
    ...(supported(cap.checks.logs)
      ? {
          getCheckLogs: (input) =>
            checkedHost(input.host).pipe(
              Effect.andThen(
                call(methods.checkLogs, {
                  ...toRepo(input),
                  checks: input.checks,
                  tailLines: input.tailLines,
                }),
              ),
              Effect.mapError(toPullError(methods.checkLogs.name)),
            ),
        }
      : {}),
    ...(supported(cap.checks.rerun)
      ? {
          rerunChecks: (input) =>
            checkedHost(input.host).pipe(
              Effect.andThen(call(methods.rerunChecks, { ...toRepo(input), checks: input.checks })),
              Effect.mapError(toPullError(methods.rerunChecks.name)),
            ),
        }
      : {}),
    ...(supported(cap.watch.fingerprint)
      ? {
          getChangeRequestWatchFingerprint: (input) =>
            checkedHost(input.host).pipe(
              Effect.andThen(call(methods.fingerprint, toChange(input))),
              Effect.mapError(toPullError(methods.fingerprint.name)),
            ),
        }
      : {}),
    ...(supported(cap.watch.subscribe)
      ? {
          changeRequestEvents: (input) =>
            Stream.callback<void>((queue) =>
              Effect.gen(function* () {
                let subscriptionId: string | undefined;
                let disconnected = false;
                yield* Effect.acquireRelease(
                  Effect.sync(() =>
                    connection.subscribe((event) => {
                      if (event === undefined) {
                        disconnected = true;
                        Queue.endUnsafe(queue);
                      } else if (event.params.subscriptionId === subscriptionId)
                        Queue.offerUnsafe(queue, undefined);
                    }),
                  ),
                  (stop) => Effect.sync(stop),
                );
                yield* Effect.acquireRelease(
                  checkedHost(input.host).pipe(
                    Effect.andThen(call(methods.subscribe, toChange(input))),
                  ),
                  (subscription) =>
                    disconnected
                      ? Effect.void
                      : call(methods.unsubscribe, subscription).pipe(Effect.ignore),
                ).pipe(
                  Effect.tap((subscription) =>
                    Effect.sync(() => {
                      subscriptionId = subscription.subscriptionId;
                      Queue.offerUnsafe(queue, undefined);
                    }),
                  ),
                  Effect.catch(() => Queue.end(queue)),
                );
              }),
            ),
        }
      : {}),
  };

  const repoFromRemote = (remoteUrl: string) => {
    const remoteHost = parseGitRemoteHost(remoteUrl);
    if (remoteHost === null || definition.recognizeRemote(remoteHost) === null) return null;
    const remote = parseExternalForgeRemote(remoteUrl, descriptor.basePath ?? "");
    if (remote === null) return null;
    const repository = remote.path.replace(/\.git$/iu, "");
    return {
      host: definition.changeRequestHost?.({ locator: { remoteUrl } }) ?? primary,
      repository,
    };
  };
  const repoFor = Effect.fn("ExternalForgeDriver.repository")(function* (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
  }) {
    const remote = input.context?.remoteUrl;
    if (remote !== undefined) {
      const repo = repoFromRemote(remote);
      if (repo !== null && servesHost(repo.host)) return repo;
    } else {
      const remotes = yield* git.remotes(input.cwd).pipe(
        Effect.flatten,
        Effect.mapError((cause) => new ForgeError({ code: "UPSTREAM_ERROR", cause })),
      );
      for (const item of remotes.remotes) {
        const repo = repoFromRemote(item.url);
        if (repo !== null && servesHost(repo.host)) return repo;
      }
    }
    return yield* new ForgeError({ code: "INVALID_ARGUMENT" });
  });
  const sourceChange = (change: ChangeRequest, repository: string) =>
    asSummary(change).pipe(
      Effect.flatMap((summary) =>
        decodeSourceChange({
          provider: kind,
          number: summary.number,
          title: summary.title,
          url: summary.url,
          baseRefName: summary.baseBranch,
          headRefName: summary.headBranch,
          headSha: summary.headSha,
          state: summary.state,
          isDraft: summary.isDraft,
          closedAt: summary.closedAt,
          mergedAt: summary.mergedAt,
          updatedAt: DateTime.make(change.updatedAt),
          headRepositoryNameWithOwner: change.source.repository ?? null,
          isCrossRepository:
            change.source.repository !== undefined && change.source.repository !== repository,
        }).pipe(Effect.mapError((cause) => new ForgeError({ code: "UPSTREAM_ERROR", cause }))),
      ),
    );
  const getSourceChange = Effect.fn("ExternalForgeDriver.getChange")(function* (input: {
    readonly cwd: string;
    readonly context?: SourceControlProviderContext;
    readonly reference: string;
  }) {
    const url = parseUrl(input.reference);
    const link = url === null ? null : definition.parseChangeRequestUrl(url);
    const number =
      link?.number ??
      (/^#?[1-9]\d*$/u.test(input.reference) ? Number(input.reference.replace(/^#/u, "")) : NaN);
    if (!Number.isSafeInteger(number)) return yield* new ForgeError({ code: "INVALID_ARGUMENT" });
    const repository =
      link === null
        ? yield* repoFor(input)
        : { host: link.authority ?? link.host, repository: link.repository };
    const change = yield* call(
      methods.getChange,
      { ...repository, number, view: "summary" },
      supported(cap.changeRequests.read),
    );
    return { change, repository };
  });

  const sourceControl: SourceControlProvider["Service"] = {
    kind,
    repositoryNameFromRemoteUrl: (url) => repoFromRemote(url)?.repository ?? null,
    resolveRemoteWebHost: ({ context }) =>
      Effect.succeed(repoFromRemote(context.remoteUrl)?.host ?? null),
    ...(supported(cap.url.resolve)
      ? {
          resolveLink: ({ cwd, url }) =>
            acceptsUrl(url) &&
            definition.parseChangeRequestUrl(url) === null &&
            definition.parseIssueUrl?.(url, true) == null &&
            definition.parseCommitUrl?.(url, true) == null
              ? call(methods.resolveUrl, { url: url.href }).pipe(
                  Effect.mapError(toSourceError(methods.resolveUrl.name, cwd)),
                )
              : undefined,
        }
      : {}),
    createsDraftChangeRequests: supported(cap.changeRequests.draft),
    listChangeRequests: (input) =>
      repoFor(input).pipe(
        Effect.flatMap((repo) => {
          const source = sourceControlRefFromInput(input);
          return call(
            methods.listChanges,
            {
              ...repo,
              repository: input.repository ?? repo.repository,
              head: source?.refName ?? input.headSelector,
              state: input.state,
              limit: input.limit ?? 30,
            },
            supported(cap.changeRequests.read),
          ).pipe(
            Effect.flatMap((page) =>
              Effect.forEach(
                page.items.filter(
                  (change) =>
                    (source?.owner === undefined ||
                      change.source.repository?.split("/")[0]?.toLowerCase() ===
                        source.owner.toLowerCase()) &&
                    (source?.repository === undefined ||
                      change.source.repository?.toLowerCase() === source.repository.toLowerCase()),
                ),
                (change) => sourceChange(change, input.repository ?? repo.repository),
              ),
            ),
          );
        }),
        Effect.mapError(toSourceError(methods.listChanges.name, input.cwd)),
      ),
    getChangeRequest: (input) =>
      getSourceChange(input).pipe(
        Effect.flatMap(({ change, repository }) => sourceChange(change, repository.repository)),
        Effect.mapError(toSourceError(methods.getChange.name, input.cwd)),
      ),
    createChangeRequest: Effect.fn("ExternalForgeDriver.createChangeRequest")(
      function* (input) {
        if (
          !supported(cap.changeRequests.create) ||
          input.private === true ||
          (input.draft === true && !supported(cap.changeRequests.draft))
        )
          return yield* unavailable();
        const repo = yield* repoFor(input);
        const body = yield* fs
          .readFileString(input.bodyFile)
          .pipe(Effect.mapError((cause) => new ForgeError({ code: "INVALID_ARGUMENT", cause })));
        const source = sourceControlRefFromInput(input);
        yield* call(methods.createChange, {
          ...repo,
          source: { ref: source?.refName ?? input.headSelector, repository: source?.repository },
          target: {
            ref: input.target?.refName ?? input.baseRefName,
            repository: input.target?.repository,
          },
          title: input.title,
          body,
          draft: input.draft,
        }).pipe(Effect.flatMap(asSummary));
      },
      (effect, input) =>
        effect.pipe(Effect.mapError(toSourceError(methods.createChange.name, input.cwd))),
    ),
    getRepositoryCloneUrls: (input) => {
      const host =
        input.host ??
        (input.context === undefined
          ? primary
          : (repoFromRemote(input.context.remoteUrl)?.host ?? primary));
      return checkedHost(host).pipe(
        Effect.andThen(call(methods.resolveRepo, { host, repository: input.repository })),
        Effect.flatMap((repo) => {
          const web =
            repo.httpsUrl !== null && isCloneRemote(repo.httpsUrl, descriptor)
              ? repo.httpsUrl
              : null;
          const ssh =
            repo.sshUrl !== null && isCloneRemote(repo.sshUrl, descriptor) ? repo.sshUrl : null;
          const url = web ?? ssh;
          const sshUrl = ssh ?? web;
          return url && sshUrl
            ? Effect.succeed({ nameWithOwner: repo.repository, url, sshUrl })
            : Effect.fail(new ForgeError({ code: "UPSTREAM_ERROR" }));
        }),
        Effect.mapError(toSourceError(methods.resolveRepo.name, input.cwd)),
      );
    },
    createRepository: (input) =>
      Effect.fail(
        new SourceControlProviderError({
          provider: kind,
          operation: "createRepository",
          cwd: input.cwd,
          reason: "invalid",
          detail: "Creating repositories is not supported by external forge adapters.",
        }),
      ),
    getDefaultBranch: (input) =>
      repoFor(input).pipe(
        Effect.flatMap((repo) => call(methods.resolveRepo, repo)),
        Effect.map((repo) => repo.defaultBranch),
        Effect.mapError(toSourceError(methods.resolveRepo.name, input.cwd)),
      ),
    checkoutChangeRequest: Effect.fn("ExternalForgeDriver.checkoutChangeRequest")(
      function* (input) {
        const { change, repository } = yield* getSourceChange(input);
        const ref = definition.changeRequestHeadRef?.(change.number);
        if (ref === undefined) return yield* unavailable();
        const repo = yield* call(methods.resolveRepo, repository);
        const remote =
          descriptor.defaultCloneTransport === "ssh"
            ? (repo.sshUrl ?? repo.httpsUrl)
            : (repo.httpsUrl ?? repo.sshUrl);
        if (remote === null || !isCloneRemote(remote, descriptor)) return yield* unknownState();
        const branch = `changes/${change.number}`;
        const markerKey = `branch.${branch}.t3ExternalForgeChange`;
        const markerValue = `${definition.kind}:${repository.host.toLowerCase()}/${repository.repository.toLowerCase()}#${change.number}`;
        const runGit = <A>(operation: Effect.Effect<A, GitCommandError>) =>
          operation.pipe(
            Effect.mapError((cause) => new ForgeError({ code: "UPSTREAM_ERROR", cause })),
          );
        yield* runGit(
          git.execute({
            cwd: input.cwd,
            operation: "ExternalForgeDriver.checkoutChangeRequest",
            args: ["fetch", "--", remote, ref],
          }),
        );
        const existingBranches = yield* runGit(git.listLocalBranchNames(input.cwd));
        const ownsBranch =
          existingBranches.includes(branch) && !input.force
            ? (yield* runGit(git.readConfigValue(input.cwd, markerKey))) === markerValue
            : false;
        const checkoutArgs = input.force
          ? ["checkout", "--force", "-B", branch, "FETCH_HEAD", "--"]
          : ownsBranch
            ? ["checkout", branch, "--"]
            : ["checkout", "-b", branch, "FETCH_HEAD", "--"];
        yield* runGit(
          git.execute({
            cwd: input.cwd,
            operation: "ExternalForgeDriver.checkoutChangeRequest",
            args: checkoutArgs,
          }),
        );
        if (ownsBranch) {
          yield* git
            .execute({
              cwd: input.cwd,
              operation: "ExternalForgeDriver.checkoutChangeRequest",
              args: ["merge", "--ff-only", "FETCH_HEAD"],
            })
            .pipe(Effect.ignore);
        } else {
          yield* runGit(
            git.writeConfigValue({
              cwd: input.cwd,
              key: markerKey,
              value: markerValue,
            }),
          );
        }
      },
      (effect, input) =>
        effect.pipe(Effect.mapError(toSourceError("checkoutChangeRequest", input.cwd))),
    ),
  };

  const tracker = IssueTrackerKind.make(kind);
  const toIssueError = (operation: string) => (error: ForgeError) => {
    const mapped = pullReason[error.code as keyof typeof pullReason];
    return new IssueTrackerError({
      tracker,
      operation,
      detail: failureDetail(error),
      reason: mapped === "forbidden" ? "failed" : (mapped ?? "failed"),
      ...(error.code === "RATE_LIMITED" && error.retryAt !== undefined
        ? { retryAt: error.retryAt }
        : {}),
      cause: error,
    });
  };
  const issues: IssueTrackerApi = {
    kind: tracker,
    capabilities: {
      create: false,
      edit: false,
      comment: false,
      labels: false,
      assignees: false,
      reactions: false,
      templates: false,
      linkedPullRequests: false,
      events: false,
      search: supported(cap.issues.search),
    },
    getViewer: () => getViewer().pipe(Effect.mapError(toIssueError("initialize"))),
    listIssues: (input) =>
      checkedHost(input.host).pipe(
        Effect.andThen(
          call(methods.listIssues, {
            host: input.host,
            repository: input.scope,
            state: input.state,
            sort: input.sort,
            limit: input.limit,
            cursor: input.cursor,
            query: input.query,
            involvement: input.involvement,
            viewer: "viewer" in input ? input.viewer : undefined,
            labels: input.labels,
            assignee: input.assignee,
          }),
        ),
        Effect.mapError(toIssueError(methods.listIssues.name)),
      ),
    getIssue: (input) =>
      checkedHost(input.host).pipe(
        Effect.andThen(
          Effect.all([
            call(methods.getIssue, { host: input.host, repository: input.scope, key: input.key }),
            connection.initialize(),
          ]),
        ),
        Effect.map(([issue, currentHandshake]) => ({
          ...issue,
          body: issue.body ?? "",
          viewer: currentHandshake.viewer?.login ?? null,
          viewerPermissions: {
            setState: false,
            comment: false,
            edit: false,
            labels: false,
            assignees: false,
          },
          states: [],
          comments: issue.comments ?? [],
          commentsCursor: issue.commentsCursor ?? null,
          ...(issue.comments === undefined ? { commentsUnavailable: true } : {}),
          events: [],
          linkedPullRequests: [],
        })),
        Effect.mapError(toIssueError(methods.getIssue.name)),
      ),
    getComments: (input) =>
      checkedHost(input.host).pipe(
        Effect.andThen(
          call(methods.issueComments, {
            host: input.host,
            repository: input.scope,
            key: input.key,
            cursor: input.cursor,
          }),
        ),
        Effect.mapError(toIssueError(methods.issueComments.name)),
      ),
  };
  return {
    sourceControl,
    pullRequests: supported(cap.changeRequests.read) ? pullRequests : null,
    ...(supported(cap.issues.read) ? { issues } : {}),
    discovery: {
      type: "api",
      kind,
      label: descriptor.label,
      installHint: "Configure the forge adapter on the server.",
      probeAuth: connection.initialize().pipe(
        Effect.map(({ viewer }) =>
          providerAuth({
            status: viewer === null ? "unknown" : "authenticated",
            host: primary,
            account: viewer?.login,
          }),
        ),
        Effect.orElseSucceed(() => providerAuth({ status: "unknown", host: primary })),
      ),
    },
  };
}

function isCloneRemote(value: string, descriptor: ForgeClientDescriptor) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") {
      return (
        !url.username &&
        !url.password &&
        descriptor.webAuthorities.some((host) => host.toLowerCase() === url.host.toLowerCase()) &&
        url.pathname.startsWith(`${descriptor.basePath ?? ""}/`)
      );
    }
    if (url.protocol === "ssh:")
      return (
        !url.password &&
        descriptor.sshAuthorities.some((host) => host.toLowerCase() === url.host.toLowerCase())
      );
  } catch {}
  if (value.includes("://")) return false;
  const remote = parseExternalForgeRemote(value);
  return (
    remote !== null && descriptor.sshAuthorities.some((host) => host.toLowerCase() === remote.host)
  );
}
