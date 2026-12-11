import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { buildExternalSourceControlDefinition } from "@t3tools/fork-client/forges";
import { SourceControlHost } from "@t3tools/source-control-core/server/SourceControlHost";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import changeFixture from "./fixtures/change-request.json" with { type: "json" };
import checkFixture from "./fixtures/checks.json" with { type: "json" };
import initializeFixture from "./fixtures/initialize.json" with { type: "json" };
import notificationFixture from "./fixtures/notification.json" with { type: "json" };
import errorFixture from "./fixtures/rate-limited.json" with { type: "json" };
import { makeExternalForgeDriver } from "./driver.ts";
import { makeExampleForge } from "./exampleForge.ts";
import {
  ForgeError,
  methods,
  NotificationFrame,
  ResponseFrame,
  type ForgeErrorCode,
} from "./protocol.ts";
import { makeForgeConnection, makeInProcessTransport } from "./transport.ts";

const target = {
  cwd: "/local-checkout",
  host: "forge.example.com",
  repository: "a/b/c",
  number: 42,
};
const decodeChange = Schema.decodeUnknownSync(methods.getChange.result);
const decodeChecks = Schema.decodeUnknownSync(methods.listChecks.result);
const isNotification = Schema.is(NotificationFrame);
const isResponse = Schema.is(ResponseFrame);

it("normalizes decoded commit SHAs across transport models", () => {
  const upper = "A".repeat(40);
  const change = decodeChange({
    ...changeFixture,
    source: { ...changeFixture.source, sha: upper },
    target: { ...changeFixture.target, sha: upper },
    mergeCommitSha: upper,
  });
  const checks = decodeChecks({
    ...checkFixture,
    items: [{ ...checkFixture.items[0], headSha: upper }],
  });
  const lower = upper.toLowerCase();
  expect([
    change.source.sha,
    change.target.sha,
    change.mergeCommitSha,
    checks.items[0]?.headSha,
  ]).toEqual([lower, lower, lower, lower]);
});

it.effect(
  "keeps incomplete and stale checks pending and maps Watch terminal states and upstream failures",
  () =>
    Effect.gen(function* () {
      const git = (yield* SourceControlHost).git;
      const fs = FileSystem.makeNoop({});
      let change = decodeChange(changeFixture);
      let checks = decodeChecks(checkFixture);
      let failure: ForgeErrorCode | undefined;
      const transport = makeInProcessTransport((request) => {
        expect(request.params).not.toHaveProperty("cwd");
        if (request.method === methods.initialize.name) return Effect.succeed(initializeFixture);
        if (failure !== undefined)
          return Effect.fail(
            new ForgeError({
              code: failure,
              retryAt: 1796994000000,
              accessHint: "Ask a repository maintainer for access.",
            }),
          );
        if (request.method === methods.getChange.name) return Effect.succeed(change);
        return Effect.succeed(checks);
      });
      const connection = yield* makeForgeConnection("fixture", transport);
      const handshake = yield* connection.initialize();
      const driver = makeExternalForgeDriver(
        connection,
        handshake,
        buildExternalSourceControlDefinition(handshake.descriptor),
        fs,
        git,
        Effect.succeed("fixture-operation"),
      );
      const pull = driver.pullRequests;
      if (!pull?.getChangeRequestSummary || !pull.getChangeRequestChecks)
        return yield* Effect.die("Missing change request reader.");

      expect((yield* pull.getChangeRequestSummary(target)).checksState).toBe("pending");
      expect((yield* pull.getChangeRequestChecks(target)).checks).toContainEqual(
        expect.objectContaining({
          placeholder: true,
          status: "pending",
        }),
      );
      checks = { ...checks, complete: true };
      expect((yield* pull.getChangeRequestSummary(target)).checksState).toBe("passing");
      const passing = checks;
      checks = {
        ...passing,
        items: [
          ...passing.items,
          {
            ...passing.items[0]!,
            id: "failed-job",
            name: "Failed job",
            headSha: passing.items[0]!.headSha!.toUpperCase(),
            status: "failure",
          },
        ],
      };
      expect((yield* pull.getChangeRequestSummary(target)).checksState).toBe("failing");
      expect((yield* pull.getChangeRequestChecks(target)).checks).toContainEqual(
        expect.objectContaining({ nativeId: "failed-job", status: "failure" }),
      );
      checks = passing;
      checks = {
        ...checks,
        items: [
          ...checks.items,
          {
            ...checks.items[0]!,
            headSha: "c".repeat(40),
            status: "pending",
          },
        ],
      };
      expect((yield* pull.getChangeRequestSummary(target)).checksState).toBe("pending");
      change = { ...change, source: { ref: change.source.ref, sha: null } };
      const withoutHead = yield* pull.getChangeRequest(target);
      expect(withoutHead.headSha).toBeNull();
      expect(withoutHead.checksState).toBe("pending");
      change = { ...change, state: "unknown" };
      expect(yield* pull.getChangeRequestSummary(target).pipe(Effect.flip)).toMatchObject({
        reason: "failed",
      });
      change = { ...change, state: "merged", mergedAt: "2026-12-11T01:00:00Z" };
      expect(yield* pull.getChangeRequestSummary(target)).toMatchObject({
        state: "merged",
        mergedAt: "2026-12-11T01:00:00Z",
        headSha: undefined,
      });

      const errors = [
        ["RATE_LIMITED", { reason: "rate-limited", retryAt: 1796994000000 }],
        ["UNAUTHENTICATED", { reason: "unauthenticated" }],
        [
          "FORBIDDEN",
          { reason: "forbidden", accessHint: "Ask a repository maintainer for access." },
        ],
        ["NOT_FOUND", { reason: "not-found" }],
        ["UNAVAILABLE", { reason: "failed" }],
        ["DEADLINE_EXCEEDED", { reason: "failed" }],
        ["UPSTREAM_ERROR", { reason: "failed" }],
      ] as const;
      for (const [code, expected] of errors) {
        failure = code;
        expect(yield* pull.getChangeRequestSummary(target).pipe(Effect.flip)).toMatchObject(
          expected,
        );
      }
    }).pipe(Effect.provide(TestSourceControlHost.layer())),
);

it.effect("exposes issues and a same-origin link fallback through the example adapter", () =>
  Effect.gen(function* () {
    const git = (yield* SourceControlHost).git;
    const example = makeExampleForge();
    const connection = yield* makeForgeConnection("example", example.transport);
    const handshake = yield* connection.initialize();
    const driver = makeExternalForgeDriver(
      connection,
      handshake,
      buildExternalSourceControlDefinition(handshake.descriptor),
      FileSystem.makeNoop({}),
      git,
      Effect.succeed("fixture-operation"),
    );
    expect(driver.issues?.kind).toBe("ext-example");
    const issues = driver.issues;
    const resolve = driver.sourceControl.resolveLink;
    if (!issues || !resolve) return yield* Effect.die("Missing issue or link reader.");
    expect(yield* issues.getIssue({ ...target, scope: "sample/tools", key: "1" })).toMatchObject({
      title: "Document the local setup",
      comments: [],
      commentsCursor: null,
    });
    expect(
      resolve({ ...target, url: new URL("https://code.example.test/git/sample/tools/page") }),
    ).toBeUndefined();
    expect(
      resolve({ ...target, url: new URL("https://forge.example.com/git/sample/tools/issues/1") }),
    ).toBeUndefined();
    const page = resolve({
      ...target,
      url: new URL("https://forge.example.com/git/sample/tools/page"),
    });
    if (!page) return yield* Effect.die("Missing link fallback.");
    expect(yield* page).toMatchObject({ title: "Example Forge page" });
    expect(isNotification(notificationFixture)).toBe(true);
    expect(isResponse(errorFixture)).toBe(true);
  }).pipe(Effect.provide(TestSourceControlHost.layer())),
);

it.effect("strips a case-sensitive web mount before sending repository selectors", () =>
  Effect.gen(function* () {
    const git = (yield* SourceControlHost).git;
    const init = {
      ...initializeFixture,
      descriptor: { ...initializeFixture.descriptor, basePath: "/Git" },
    };
    const selectors: unknown[] = [];
    const connection = yield* makeForgeConnection(
      "fixture",
      makeInProcessTransport((request) => {
        if (request.method === methods.initialize.name) return Effect.succeed(init);
        selectors.push(request.params);
        if (request.method === methods.resolveRepo.name)
          return Effect.succeed({
            host: target.host,
            repository: "a/b/c",
            webUrl: "https://forge.example.com/Git/A/B/C",
            httpsUrl: null,
            sshUrl: null,
            defaultBranch: "main",
          });
        return Effect.succeed({ items: [], nextCursor: null, truncated: false });
      }),
    );
    const handshake = yield* connection.initialize();
    const definition = buildExternalSourceControlDefinition(handshake.descriptor);
    const { sourceControl } = makeExternalForgeDriver(
      connection,
      handshake,
      definition,
      FileSystem.makeNoop({}),
      git,
      Effect.succeed("fixture-operation"),
    );
    const remoteUrl = "https://forge.example.com/Git/A/B/C.git";
    const provider = definition.recognizeRemote({
      remoteUrl,
      hostname: target.host,
      host: target.host,
    });
    if (provider === null) return yield* Effect.die("Fixture remote was not recognized.");
    const input = { cwd: target.cwd, context: { remoteUrl, remoteName: "origin", provider } };
    expect(yield* sourceControl.getDefaultBranch(input)).toBe("main");
    yield* sourceControl.listChangeRequests({ ...input, headSelector: "docs", state: "open" });
    expect(selectors).toEqual([
      { host: target.host, repository: "a/b/c" },
      expect.objectContaining({ host: target.host, repository: "a/b/c" }),
    ]);
  }).pipe(Effect.provide(TestSourceControlHost.layer())),
);

it.effect(
  "omits repositoryKey for sibling host borrows, reuses owned PR branches on repeat checkout while protecting unrelated branches, and refreshes issue viewer after account switch",
  () =>
    Effect.gen(function* () {
      const baseGit = (yield* SourceControlHost).git;
      const branches = new Set<string>();
      const configValues = new Map<string, string>();
      const executed: Array<ReadonlyArray<string>> = [];
      const git: typeof baseGit = {
        ...baseGit,
        listLocalBranchNames: () => Effect.succeed([...branches]),
        readConfigValue: (_cwd, key) => Effect.succeed(configValues.get(key) ?? null),
        writeConfigValue: ({ key, value }) =>
          Effect.sync(() => {
            configValues.set(key, value);
          }),
        execute: (input) =>
          Effect.gen(function* () {
            executed.push(input.args);
            if (input.args[0] === "checkout") {
              const hasLowerB = input.args.includes("-b");
              const branchIndex = input.args.findIndex((arg) => arg === "-b" || arg === "-B");
              const branchName = branchIndex >= 0 ? input.args[branchIndex + 1] : undefined;
              if (hasLowerB && branchName && branches.has(branchName)) {
                return yield* baseGit.execute({
                  ...input,
                  args: ["rev-parse", "--verify", "refs/heads/__conflict__"],
                });
              }
              if (branchName) branches.add(branchName);
            }
            return {
              exitCode: 0 as never,
              stdout: "",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            };
          }),
      };

      let currentViewer = "alice";
      const baseTransport = makeInProcessTransport((request) => {
        if (request.method === methods.initialize.name) {
          return Effect.succeed({
            ...initializeFixture,
            descriptor: {
              ...initializeFixture.descriptor,
              routes: {
                ...initializeFixture.descriptor.routes,
                headRefTemplate: "refs/changes/{number}/head",
              },
            },
            viewer: { ...initializeFixture.viewer, login: currentViewer, name: currentViewer },
          });
        }
        if (request.method === methods.getChange.name) {
          return Effect.succeed(decodeChange(changeFixture));
        }
        if (request.method === methods.resolveRepo.name) {
          return Effect.succeed({
            host: target.host,
            repository: target.repository,
            webUrl: "https://forge.example.com/git/a/b/c",
            httpsUrl: "https://forge.example.com/git/a/b/c.git",
            sshUrl: "git@git.example.com:a/b/c.git",
            defaultBranch: "main",
          });
        }
        if (request.method === methods.getIssue.name) {
          return Effect.succeed({
            key: "7",
            displayKey: "#7",
            url: "https://forge.example.com/git/a/b/c/issues/7",
            title: "Track viewer login",
            body: "Details",
            state: { category: "open", name: "Open" },
            author: null,
            assignees: [],
            labels: [],
            createdAt: "2026-12-11T00:00:00.000Z",
            updatedAt: "2026-12-11T00:00:00.000Z",
            closedAt: null,
            comments: [],
            commentCount: 0,
            commentsCursor: null,
          });
        }
        return Effect.fail(new ForgeError({ code: "UNSUPPORTED" }));
      });
      let sessionIdentity = {};
      const restartableTransport: typeof baseTransport = {
        ...baseTransport,
        session: () =>
          baseTransport.session().pipe(Effect.map((s) => ({ ...s, identity: sessionIdentity }))),
      };
      const connection = yield* makeForgeConnection("fixture", restartableTransport);

      const handshake = yield* connection.initialize();
      const definition = buildExternalSourceControlDefinition(handshake.descriptor);
      const driver = makeExternalForgeDriver(
        connection,
        handshake,
        definition,
        FileSystem.makeNoop({}),
        git,
        Effect.succeed("fixture-operation"),
      );

      expect(driver.pullRequests?.repositoryKey).toBeUndefined();

      const remoteUrl = "https://forge.example.com/git/a/b/c.git";
      const provider = definition.recognizeRemote({
        remoteUrl,
        hostname: target.host,
        host: target.host,
      })!;
      const checkoutInput = {
        cwd: target.cwd,
        reference: "42",
        context: { remoteUrl, remoteName: "origin", provider },
      };

      const sourcePr = yield* driver.sourceControl.getChangeRequest(checkoutInput);
      expect(sourcePr.number).toBe(42);
      expect(sourcePr.updatedAt._tag).toBe("Some");

      yield* driver.sourceControl.checkoutChangeRequest(checkoutInput);
      yield* driver.sourceControl.checkoutChangeRequest(checkoutInput);
      expect(executed.filter((args) => args[0] === "checkout")).toEqual([
        ["checkout", "-b", "changes/42", "FETCH_HEAD", "--"],
        ["checkout", "changes/42", "--"],
      ]);

      expect(executed).toContainEqual(["merge", "--ff-only", "FETCH_HEAD"]);

      configValues.delete("branch.changes/42.t3ExternalForgeChange");
      const unrelatedBranchExit = yield* Effect.exit(
        driver.sourceControl.checkoutChangeRequest(checkoutInput),
      );
      expect(unrelatedBranchExit._tag).toBe("Failure");

      sessionIdentity = {};
      currentViewer = "bob";
      expect(yield* driver.pullRequests!.getViewer({ cwd: target.cwd, host: target.host })).toBe(
        "bob",
      );
      const issue = yield* driver.issues!.getIssue({
        cwd: target.cwd,
        host: target.host,
        scope: target.repository,
        key: "7",
      });
      expect(issue.viewer).toBe("bob");
    }).pipe(Effect.provide(TestSourceControlHost.layer())),
);

it.live("preserves local commits, fast-forwards, and resets only on forced repeat checkouts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({
      prefix: "forge-checkout-",
    });
    const remote = `${directory}/remote`;
    const cwd = `${directory}/checkout`;
    const webRemote = "https://forge.example.com/git/a/b/c.git";
    const ref = "refs/changes/42/head";
    const branch = "refs/heads/changes/42";
    const baseGit = (yield* SourceControlHost).git;
    const run = (cwd: string, ...args: string[]) =>
      baseGit
        .execute({ cwd, args, operation: "forge.checkout.test" })
        .pipe(Effect.map(({ stdout }) => stdout.trim()));
    const commit = (cwd: string, message: string) =>
      run(
        cwd,
        "-c",
        "user.name=Forge Test",
        "-c",
        "user.email=test@forge.example.com",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--allow-empty",
        "-m",
        message,
      );
    const advance = (message: string) =>
      Effect.gen(function* () {
        yield* commit(remote, message);
        const sha = yield* run(remote, "rev-parse", "HEAD");
        yield* run(remote, "update-ref", ref, sha);
        return sha;
      });
    const git: typeof baseGit = {
      ...baseGit,
      listLocalBranchNames: (cwd) =>
        run(cwd, "for-each-ref", "--format=%(refname:short)", "refs/heads").pipe(
          Effect.map((stdout) => stdout.split("\n").filter(Boolean)),
        ),
      readConfigValue: (cwd, key) =>
        run(cwd, "config", "--get", key).pipe(
          Effect.catchIf(
            (error) => error.exitCode === 1,
            () => Effect.succeed(null),
          ),
        ),
      writeConfigValue: ({ cwd, key, value }) => run(cwd, "config", key, value).pipe(Effect.asVoid),
    };
    yield* run(directory, "init", "-b", "main", remote);
    const initial = yield* advance("initial");
    yield* run(directory, "clone", "--", remote, cwd);
    yield* run(cwd, "config", `url.${NodeURL.pathToFileURL(remote).href}.insteadOf`, webRemote);

    const transport = makeInProcessTransport((request) => {
      if (request.method === methods.initialize.name) {
        return Effect.succeed({
          ...initializeFixture,
          descriptor: {
            ...initializeFixture.descriptor,
            routes: {
              ...initializeFixture.descriptor.routes,
              headRefTemplate: "refs/changes/{number}/head",
            },
          },
        });
      }
      if (request.method === methods.getChange.name)
        return Effect.succeed(decodeChange(changeFixture));
      if (request.method === methods.resolveRepo.name) {
        return Effect.succeed({
          host: target.host,
          repository: target.repository,
          webUrl: "https://forge.example.com/git/a/b/c",
          httpsUrl: webRemote,
          sshUrl: null,
          defaultBranch: "main",
        });
      }
      return Effect.fail(new ForgeError({ code: "UNSUPPORTED" }));
    });
    const connection = yield* makeForgeConnection("fixture", transport);
    const handshake = yield* connection.initialize();
    const definition = buildExternalSourceControlDefinition(handshake.descriptor);
    const driver = makeExternalForgeDriver(
      connection,
      handshake,
      definition,
      fs,
      git,
      Effect.succeed("checkout-test"),
    );
    const provider = definition.recognizeRemote({
      remoteUrl: webRemote,
      hostname: target.host,
      host: target.host,
    })!;
    const checkout = (force = false) =>
      driver.sourceControl.checkoutChangeRequest({
        cwd,
        reference: "42",
        force,
        context: { remoteUrl: webRemote, remoteName: "origin", provider },
      });

    yield* checkout();
    expect(yield* run(cwd, "rev-parse", branch)).toBe(initial);
    yield* commit(cwd, "local only");
    const local = yield* run(cwd, "rev-parse", "HEAD");
    const divergent = yield* advance("divergent remote");
    yield* run(cwd, "checkout", "main");
    yield* checkout();
    expect(yield* run(cwd, "symbolic-ref", "HEAD")).toBe(branch);
    expect(yield* run(cwd, "rev-parse", branch)).toBe(local);
    yield* checkout(true);
    expect(yield* run(cwd, "rev-parse", branch)).toBe(divergent);
    const ahead = yield* advance("fast-forward remote");
    yield* checkout();
    expect(yield* run(cwd, "rev-parse", branch)).toBe(ahead);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(TestSourceControlHost.layerWithRealGit(), NodeServices.layer)),
  ),
);
