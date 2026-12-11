import type { ForgeClientDescriptor } from "@t3tools/fork-client/forges";
import * as Effect from "effect/Effect";

import type { ForgeSimulation } from "./config.ts";
import {
  FORGE_PROTOCOL_VERSION,
  ForgeError,
  methods,
  type ChangeRequest,
  type ForgeCapabilities,
} from "./protocol.ts";
import { makeInProcessTransport } from "./transport.ts";

const descriptor: ForgeClientDescriptor = {
  instanceId: "example",
  label: "Example Forge",
  webAuthorities: ["forge.example.com"],
  sshAuthorities: ["git.example.com"],
  basePath: "/git",
  defaultCloneTransport: "ssh",
  repositoryPathHint: "group/project",
  terminology: {
    shortLabel: "CR",
    shortLabelWithArticle: "a CR",
    singular: "change request",
    plural: "change requests",
  },
  routes: {
    changeRequestPaths: ["/{repo}/changes/{number}"],
    commitPaths: ["/{repo}/commit/{sha}"],
    issuePaths: ["/{repo}/issues/{number}"],
    headRefTemplate: "refs/changes/{number}/head",
  },
  actions: [],
};
const capabilities: ForgeCapabilities = {
  url: { resolve: "supported" },
  changeRequests: {
    read: "supported",
    create: "unsupported",
    draft: "unsupported",
    update: "unsupported",
    act: "unsupported",
    search: "unsupported",
    mergeMethods: [],
  },
  reviewThreads: {
    read: "supported",
    comment: "unsupported",
    reply: "unsupported",
    resolve: "unsupported",
  },
  reviews: { submit: "unsupported", verdicts: [] },
  reviewers: { list: "unsupported", set: "unsupported" },
  checks: { read: "supported", logs: "unsupported", rerun: "unsupported" },
  diff: { read: "supported" },
  issues: { read: "supported", search: "unsupported" },
  watch: { fingerprint: "supported", subscribe: "unsupported" },
};

const actor = { login: "dev", name: "Example Developer", avatarUrl: null, isBot: false };
const repository = "sample/tools";
const host = descriptor.webAuthorities[0];
const url = `https://${host}${descriptor.basePath}/${repository}`;
const date = "2026-12-11T00:00:00Z";
const head = "a".repeat(40);
const base = "b".repeat(40);

export function makeExampleForge() {
  let mode: ForgeSimulation = "open";
  let revision = 0;
  const change = (): ChangeRequest => ({
    number: 1,
    title: "Improve project documentation",
    url: `${url}/changes/1`,
    state: mode === "closed" || mode === "merged" || mode === "unknown" ? mode : "open",
    source: { ref: "docs", sha: head },
    target: { ref: "main", sha: base },
    author: actor,
    draft: false,
    body: "Add a quick start guide.",
    createdAt: date,
    updatedAt: date,
    ...(mode === "merged" ? { mergedAt: date, mergeCommitSha: head } : {}),
    ...(mode === "closed" ? { closedAt: date } : {}),
  });
  const issue = {
    key: "1",
    displayKey: "#1",
    title: "Document the local setup",
    url: `${url}/issues/1`,
    author: actor,
    state: { name: "open", category: "open" },
    createdAt: date,
    updatedAt: date,
    closedAt: null,
    assignees: [],
    labels: [],
    commentCount: 0,
    body: "Write down the local prerequisites.",
    comments: [],
    commentsCursor: null,
  };
  const transport = makeInProcessTransport((request) =>
    Effect.suspend<unknown, ForgeError, never>(() => {
      if (request.method === methods.initialize.name)
        return Effect.succeed({
          protocol: FORGE_PROTOCOL_VERSION,
          adapterVersion: "1.0.0",
          descriptor,
          capabilities,
          viewer: actor,
        });
      if (mode === "rate-limited") return Effect.fail(new ForgeError({ code: "RATE_LIMITED" }));
      if (mode === "unavailable") return Effect.fail(new ForgeError({ code: "UNAVAILABLE" }));
      const params: unknown = request.params;
      if (typeof params === "object" && params !== null) {
        if ("repository" in params && params.repository !== repository)
          return Effect.fail(new ForgeError({ code: "NOT_FOUND" }));
        if ("key" in params && params.key !== "1")
          return Effect.fail(new ForgeError({ code: "NOT_FOUND" }));
        if ("number" in params && params.number !== 1)
          return Effect.fail(new ForgeError({ code: "NOT_FOUND" }));
      }
      switch (request.method) {
        case methods.resolveUrl.name:
          return Effect.succeed({
            title: "Example Forge page",
            body: "This page is served by the example adapter.",
          });
        case methods.resolveRepo.name:
          return Effect.succeed({
            host,
            repository,
            webUrl: url,
            httpsUrl: `${url}.git`,
            sshUrl: `git@git.example.com:${repository}.git`,
            defaultBranch: "main",
          });
        case methods.getChange.name:
          return Effect.succeed(change());
        case methods.listChanges.name: {
          const item = change();
          const state =
            typeof params === "object" && params !== null && "state" in params
              ? params.state
              : undefined;
          const selected =
            typeof params === "object" && params !== null && "head" in params
              ? params.head
              : undefined;
          return Effect.succeed({
            items:
              (state === "all" || state === item.state || item.state === "unknown") &&
              (selected === undefined || selected === item.source.ref)
                ? [item]
                : [],
            nextCursor: null,
            truncated: false,
          });
        }
        case methods.listThreads.name:
          return Effect.succeed({
            threads: [],
            comments: [],
            commits: [],
            commentCount: 0,
            complete: true,
          });
        case methods.threadComments.name:
          return Effect.succeed({ comments: [], nextCursor: null });
        case methods.listChecks.name:
          return Effect.succeed({
            items: [
              {
                name: "CI",
                headSha: head,
                status: mode === "passing" || mode === "incomplete" ? "success" : "pending",
                url: null,
                description: null,
              },
            ],
            complete: mode !== "incomplete",
          });
        case methods.readDiff.name:
          return Effect.succeed({
            patch:
              "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -0,0 +1 @@\n+# Quick start\n",
            nextCursor: null,
            truncated: false,
          });
        case methods.getIssue.name:
          return Effect.succeed(issue);
        case methods.listIssues.name:
          return Effect.succeed({
            items:
              typeof params === "object" &&
              params !== null &&
              "state" in params &&
              params.state === "closed"
                ? []
                : [issue],
            nextCursor: null,
          });
        case methods.issueComments.name:
          return Effect.succeed({ comments: [], nextCursor: null });
        case methods.capabilities.name:
          return Effect.succeed(capabilities);
        case methods.fingerprint.name:
          return Effect.succeed({ status: String(revision), remarks: "0", coversDetail: true });
        default:
          return Effect.fail(new ForgeError({ code: "UNSUPPORTED" }));
      }
    }),
  );
  return {
    transport,
    simulation: () => mode,
    simulate: (next: ForgeSimulation) => {
      mode = next;
      revision += 1;
    },
  };
}
