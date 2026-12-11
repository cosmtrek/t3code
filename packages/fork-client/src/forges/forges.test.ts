import { makeSourceControlDefinitionRegistry } from "@t3tools/source-control-core/shared/definition";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  buildExternalSourceControlDefinition,
  createOverlaySourceControlRegistry,
  ForgeClientDescriptor,
} from "./index.ts";

const descriptor: ForgeClientDescriptor = {
  instanceId: "external",
  label: "Example Forge",
  webAuthorities: ["forge.example.com:8443", "code.example.test"],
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
    changeRequestPaths: ["/{repo}/changes/{number}", "/review/{number}/{repo}"],
    commitPaths: ["/{repo}/commit/{sha}"],
    issuePaths: ["/{repo}/issues/{number}"],
  },
  actions: ["merge"],
};
const definition = buildExternalSourceControlDefinition(descriptor);
const origin = "https://forge.example.com:8443";
const address = `${origin}/git/a/b/c/changes/42`;
const isDescriptor = Schema.is(ForgeClientDescriptor);

describe("external forge definitions", () => {
  it("recognizes only configured authorities and mounts and parses nested repositories", () => {
    expect(definition.parseChangeRequestUrl(new URL(address + "?view=files"))).toEqual({
      host: "forge.example.com",
      authority: "forge.example.com:8443",
      number: 42,
      repository: "a/b/c",
      repositoryUrl: `${origin}/git/a/b/c`,
    });
    expect(
      definition.parseChangeRequestUrl(new URL(`${origin}/git/review/42/repo`))?.repository,
    ).toBe("repo");
    for (const invalid of [
      address.replace(":8443", ""),
      address.replace(":8443", ":9443"),
      address.replace("/git/", "/git-copy/"),
      address.replace("/42", "/0"),
      address.replace("/42", "/9007199254740992"),
      address + "/additional",
      address.replace("a/b/c", "a/%2e%2e/c").replace("/git/", "/"),
    ]) {
      expect(definition.parseChangeRequestUrl(new URL(invalid))).toBeNull();
    }
    expect(
      definition.changeRequestUrl({
        host: "forge.example.com:8443",
        repository: "git/repo",
        number: 42,
      }),
    ).toBe(`${origin}/git/git/repo/changes/42`);
    const sha = "a".repeat(64);
    expect(
      definition.parseCommitUrl?.(new URL(`${origin}/git/a/b/c/commit/${sha}`), false),
    ).toMatchObject({
      host: "forge.example.com",
      authority: "forge.example.com:8443",
      sha,
    });
    expect(definition.parseCommitUrl?.(new URL(`${origin}/git/a/b/c/commit/ab`), false)).toBeNull();
    expect(definition.parseIssueUrl?.(new URL(`${origin}/git/a/b/c/issues/12`), false)).toEqual({
      host: "forge.example.com:8443",
      scope: "a/b/c",
      key: "12",
    });
  });

  it("gives external definitions precedence and restores built-in answers on clear", () => {
    const fallback = buildExternalSourceControlDefinition({
      ...descriptor,
      instanceId: "fallback",
    });
    const builtIn = makeSourceControlDefinitionRegistry([fallback]);
    const { registry, update, clear, forScope } = createOverlaySourceControlRegistry(builtIn);
    update("first", [definition]);
    expect(registry.parseChangeRequestUrl(address)?.definition).toBe(definition);
    expect(registry.recognizeRemote("git@git.example.com:a/b/c.git")?.kind).toBe("ext-external");
    expect(registry.repositoryUrlFromPage(address)).toBe(`${origin}/git/a/b/c`);
    expect(registry.repositoryKeyFromRemote("git@git.example.com:a/b/c.git")).toBe(
      registry.repositoryKeyFromRemote(`${origin}/git/a/b/c.git`),
    );
    expect(registry.canonicalRepositoryKey("code.example.test/git/a/b/c")).toBe(
      "forge.example.com/a/b/c",
    );
    expect(registry.findByRepositoryKey("git.example.com/a/b/c")).toBe(definition);
    expect(registry.repositoryKeyFromRemote("git@git.example.com:repo.git")).toBe(
      registry.repositoryKeyFromRemote(`${origin}/git/repo.git`),
    );
    expect(registry.repositoryKeyFromRemote("git@git.example.com:git/repo.git")).toBe(
      registry.repositoryKeyFromRemote(`${origin}/git/git/repo.git`),
    );
    expect(registry.canonicalRepositoryKey("forge.example.com/git/repo")).toBe(
      "forge.example.com/git/repo",
    );
    const first = forScope("first");
    const other = forScope("other");
    update("other", [
      buildExternalSourceControlDefinition({
        ...descriptor,
        webAuthorities: ["code.example.test"],
        sshAuthorities: [],
      }),
    ]);
    expect(first.parseChangeRequestUrl(address)?.definition).toBe(definition);
    expect(other.parseChangeRequestUrl(address)?.definition).toBe(fallback);
    expect(
      other.parseChangeRequestUrl("https://code.example.test/git/a/b/c/changes/42")?.definition
        .kind,
    ).toBe("ext-external");
    clear("other");

    update("second", [
      buildExternalSourceControlDefinition({
        ...descriptor,
        instanceId: "second",
        webAuthorities: ["forge.example.com:9443"],
        sshAuthorities: [],
      }),
    ]);
    for (const [port, kind] of [
      [8443, "ext-external"],
      [9443, "ext-second"],
    ] as const) {
      const remote = `https://forge.example.com:${port}/git/a/b/c.git`;
      expect(registry.recognizeRemote(remote)?.kind).toBe(kind);
      expect(registry.repositoryKeyFromRemote(remote)).toBe("forge.example.com/a/b/c");
    }
    expect(registry.findByRepositoryKey("forge.example.com/a/b/c")).toBeUndefined();
    expect(registry.canonicalRepositoryKey("forge.example.com/git/a/b/c")).toBe(
      "forge.example.com/git/a/b/c",
    );
    clear("first");
    expect(registry.parseChangeRequestUrl(address)?.definition).toBe(fallback);
    clear("second");
    expect(registry.definitions).toEqual(builtIn.definitions);
  });

  it("distinguishes an SSH repository path from a web mount on the same hostname", () => {
    const builtin = makeSourceControlDefinitionRegistry([]);
    const overlay = createOverlaySourceControlRegistry(builtin);
    overlay.update("server", [
      buildExternalSourceControlDefinition({
        ...descriptor,
        webAuthorities: ["forge.example.com"],
        sshAuthorities: ["forge.example.com"],
      }),
    ]);
    expect(overlay.registry.repositoryKeyFromRemote("git@forge.example.com:git/repo.git")).toBe(
      "forge.example.com/git/repo",
    );
    expect(
      overlay.registry.repositoryKeyFromRemote("https://forge.example.com/git/git/repo.git"),
    ).toBe("forge.example.com/git/repo");
  });

  it("strips a mixed-case mount before normalizing the repository name", () => {
    const overlay = createOverlaySourceControlRegistry(makeSourceControlDefinitionRegistry([]));
    overlay.update("server", [
      buildExternalSourceControlDefinition({
        ...descriptor,
        webAuthorities: ["forge.example.com"],
        sshAuthorities: ["git.example.com"],
        basePath: "/Git",
      }),
    ]);
    expect(
      overlay.registry.repositoryKeyFromRemote("https://forge.example.com/Git/TEAM/Repo.git"),
    ).toBe("forge.example.com/team/repo");
    expect(overlay.registry.repositoryKeyFromRemote("git@git.example.com:TEAM/Repo.git")).toBe(
      "forge.example.com/team/repo",
    );
    expect(
      overlay.registry.recognizeRemote("https://forge.example.com/git/team/repo.git")?.kind,
    ).toBe("unknown");
  });

  it("rejects regex grammar and unrecognized placeholders", () => {
    for (const route of [
      "/(.*)/{repo}/{number}",
      "/{repo}/{number}/{repo}",
      "/{repo}/{branch}",
      "/{repo}/{number}x",
    ]) {
      expect(isDescriptor({ ...descriptor, routes: { changeRequestPaths: [route] } })).toBe(false);
    }
    expect(isDescriptor({ ...descriptor, cli: { closeCommandPattern: "(a+)+$" } })).toBe(false);
    expect(isDescriptor({ ...descriptor, instanceId: "x".repeat(61) })).toBe(false);
  });
});
