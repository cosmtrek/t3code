import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { describe, expect, it } from "vite-plus/test";

import {
  findProjectOnChangeRequestHost,
  projectChangeRequestUrl,
  projectCommitUrl,
  pullRequestReferenceHostTarget,
  resolveChangeRequestLinkTarget,
  resolvePullRequestPreviewTarget,
} from "./changeRequestLinks.ts";

import {
  clearForgeDescriptors,
  sourceControlClients,
  updateForgeDescriptors,
} from "./sourceControlClients.ts";

describe("findProjectOnChangeRequestHost", () => {
  const project = (id: string, identity: Record<string, unknown>) =>
    ({ id, repositoryIdentity: identity }) as never;
  const frontend = project("frontend", {
    canonicalKey: "github.com/acme/frontend",
    provider: "github",
    owner: "acme",
    name: "frontend",
  });
  const backend = project("backend", {
    canonicalKey: "github.com/acme/backend",
    provider: "github",
    owner: "acme",
    name: "backend",
  });

  it("prefers the project checked out from the link's own repository", () => {
    expect(
      findProjectOnChangeRequestHost([frontend, backend], {
        host: "github.com",
        repository: "acme/backend",
        number: 7,
      }),
    ).toBe(backend);
  });
});

describe("resolveChangeRequestLinkTarget", () => {
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const project = (id: string, environmentId: EnvironmentId, canonicalKey: string) => ({
    id: ProjectId.make(id),
    environmentId,
    repositoryIdentity: {
      canonicalKey,
      provider: SourceControlProviderKind.make(
        canonicalKey.startsWith("git.cafe") ? "gitcafe" : "github",
      ),
      displayName: canonicalKey.split("/").slice(1).join("/"),
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: `https://${canonicalKey}` },
    } satisfies RepositoryIdentity,
  });
  const mirrored = project("mirrored", local, "git.cafe/acme/app");
  const sibling = project("sibling", local, "github.com/acme/tools");
  const elsewhere = project("elsewhere", remote, "github.com/acme/app");
  const projects = [mirrored, sibling, elsewhere];
  const loaded = () => true;
  const url = "https://github.com/acme/app/pull/7";

  it("opens a mirror's link in its own environment under a project on the link's host", () => {
    expect(
      resolveChangeRequestLinkTarget({
        url,
        projects,
        configLoaded: loaded,
        environmentId: local,
        projectId: mirrored.id,
        lendHostProject: true,
      }),
    ).toEqual({ project: sibling, host: "github.com", repository: "acme/app", number: 7 });
  });

  it("finds the checked-out repository in any environment that reads change requests", () => {
    expect(
      resolveChangeRequestLinkTarget({
        url,
        projects,
        configLoaded: loaded,
        primaryEnvironmentId: local,
        lendHostProject: false,
      })?.project,
    ).toBe(elsewhere);
    expect(
      resolveChangeRequestLinkTarget({
        url,
        projects,
        configLoaded: (environmentId) => environmentId !== remote,
        lendHostProject: false,
      }),
    ).toBeNull();
  });
});

describe("resolvePullRequestPreviewTarget", () => {
  const environmentId = EnvironmentId.make("env-1");
  const project = {
    id: ProjectId.make("project-1"),
    environmentId,
    repositoryIdentity: {
      canonicalKey: "github.com/acme/web",
      provider: SourceControlProviderKind.make("github"),
      displayName: "acme/web",
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: "git@github.com:acme/web" },
    } satisfies RepositoryIdentity,
  };

  it("previews a pull request only under the project that holds its repository", () => {
    const target = (url: string) =>
      resolvePullRequestPreviewTarget({
        environmentId,
        projects: [project],
        pullRequestsEnabled: true,
        url,
      });
    expect(target("https://github.com/acme/web/pull/7")).toEqual({
      environmentId,
      input: { projectId: project.id, host: "github.com", repository: "acme/web", number: 7 },
    });
    expect(target("https://github.com/acme/other/pull/7")).toBeNull();
  });

  it("previews a pull request under the link's own multi-repo folder project, which has no remote", () => {
    const folder = { id: ProjectId.make("folder"), environmentId, repositoryIdentity: null };
    const target = (projectId: ProjectId | undefined) =>
      resolvePullRequestPreviewTarget({
        environmentId,
        projects: [folder],
        pullRequestsEnabled: true,
        url: "https://github.com/acme/other/pull/7",
        projectId,
      });
    expect(target(folder.id)).toEqual({
      environmentId,
      input: { projectId: folder.id, host: "github.com", repository: "acme/other", number: 7 },
    });
    expect(target(undefined)).toBeNull();
  });
});

describe("projectChangeRequestUrl", () => {
  const identity = (provider: string): RepositoryIdentity => ({
    canonicalKey: "github.com/acme/default",
    provider: SourceControlProviderKind.make(provider),
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:acme/default",
    },
  });

  it("builds the requested repository's URL on the project's host", () => {
    expect(projectChangeRequestUrl(identity("github"), "acme/other", 42)).toBe(
      "https://github.com/acme/other/pull/42",
    );
  });

  it("builds the project's own Azure repository from its full path, not its short selector", () => {
    const azure: RepositoryIdentity = {
      canonicalKey: "dev.azure.com/org/project/_git/web",
      provider: SourceControlProviderKind.make("azure-devops"),
      owner: "org",
      name: "web",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://dev.azure.com/org/project/_git/web",
      },
    };
    expect(projectChangeRequestUrl(azure, "web", 42)).toBe(
      "https://dev.azure.com/org/project/_git/web/pullrequest/42",
    );
  });
});

describe("pullRequestReferenceHostTarget", () => {
  // regression: a Source PR in a GitHub checkout offered "Open on GitHub" at a GitHub URL
  it("opens a reference on its own host, not the project's", () => {
    const github = {
      canonicalKey: "github.com/pingdotgg/t3code",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/pingdotgg/t3code.git",
      },
      provider: SourceControlProviderKind.make("github"),
    } as const;
    const pr = { repository: "pingdotgg/t3code", number: 49038 };
    expect(pullRequestReferenceHostTarget({ ...pr, host: "source.tanstack.com" }, github)).toEqual({
      provider: "tanstack-source",
      url: "https://source.tanstack.com/@pingdotgg/t3code/pull/49038",
    });
    expect(pullRequestReferenceHostTarget(pr, github)).toEqual({
      provider: "github",
      url: "https://github.com/pingdotgg/t3code/pull/49038",
    });
    expect(pullRequestReferenceHostTarget({ ...pr, host: "github.com" }, github).provider).toBe(
      "github",
    );
    // A self-hosted host has no public definition and stays the project's.
    const gitlab = {
      canonicalKey: "gitlab.acme.dev/team/web",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://gitlab.acme.dev/team/web.git",
      },
      provider: SourceControlProviderKind.make("gitlab"),
    } as const;
    expect(
      pullRequestReferenceHostTarget(
        { ...pr, repository: "team/web", host: "gitlab.acme.dev" },
        gitlab,
      ).provider,
    ).toBe("gitlab");
  });
});

it("builds outbound links for either environment when instance ids coincide", () => {
  const a = EnvironmentId.make("forge-a");
  const b = EnvironmentId.make("forge-b");
  const sha = "a".repeat(40);
  const configure = (id: EnvironmentId, web: string, ssh: string) => {
    updateForgeDescriptors(id, [
      {
        instanceId: "shared",
        label: "Example Forge",
        webAuthorities: [web],
        sshAuthorities: [ssh],
        basePath: "/git",
        defaultCloneTransport: "ssh",
        repositoryPathHint: "team/repo",
        terminology: {
          shortLabel: "CR",
          shortLabelWithArticle: "a CR",
          singular: "change request",
          plural: "change requests",
        },
        routes: {
          changeRequestPaths: ["/{repo}/changes/{number}"],
          commitPaths: ["/{repo}/commit/{sha}"],
        },
        actions: [],
      },
    ]);
    return {
      canonicalKey: `${web}/team/repo`,
      displayName: "team/repo",
      provider: SourceControlProviderKind.make("ext-shared"),
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: `git@${ssh}:team/repo.git`,
      },
    } satisfies RepositoryIdentity;
  };
  try {
    const first = configure(a, "forge.example.com", "git.example.com");
    const second = configure(b, "code.example.test", "code.example.test");
    for (const [identity, environment, host] of [
      [first, a, "forge.example.com"],
      [second, b, "code.example.test"],
    ] as const) {
      for (const scope of [environment, undefined, EnvironmentId.make("unregistered")]) {
        expect(projectChangeRequestUrl(identity, "team/repo", 42, scope)).toBe(
          `https://${host}/git/team/repo/changes/42`,
        );
        expect(projectCommitUrl(identity, sha, scope)).toBe(
          `https://${host}/git/team/repo/commit/${sha}`,
        );
      }
    }
  } finally {
    clearForgeDescriptors(a);
    clearForgeDescriptors(b);
  }
});

it("never lends a project from another forge mount on the same authority", () => {
  const environmentId = EnvironmentId.make("forge-mounts");
  const project = (mount: string, repository = "team/repo") => ({
    id: ProjectId.make(mount),
    environmentId,
    repositoryIdentity: {
      canonicalKey: `forge.example.com/${repository}`,
      provider: SourceControlProviderKind.make(`ext-${mount}`),
      displayName: repository,
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: `https://forge.example.com/${mount}/${repository}.git`,
      },
    } satisfies RepositoryIdentity,
  });
  const one = project("one");
  const two = project("two");
  const twoSibling = project("two", "team/other");
  updateForgeDescriptors(
    environmentId,
    ["one", "two"].map((mount) => ({
      instanceId: mount,
      label: "Example Forge",
      webAuthorities: ["forge.example.com"],
      sshAuthorities: [],
      basePath: `/${mount}`,
      defaultCloneTransport: "https",
      repositoryPathHint: "team/repo",
      terminology: sourceControlClients.get("github").changeRequest,
      routes: { changeRequestPaths: ["/{repo}/changes/{number}"] },
      actions: [],
    })),
  );
  const url = "https://forge.example.com/two/team/repo/changes/7";
  const resolve = (projects: ReadonlyArray<typeof one>, lendHostProject: boolean) =>
    resolveChangeRequestLinkTarget({
      url,
      projects,
      configLoaded: () => true,
      environmentId,
      projectId: one.id,
      lendHostProject,
    });
  try {
    expect(resolve([one, two], false)?.project).toBe(two);
    expect(resolve([one, twoSibling], true)?.project).toBe(twoSibling);
    expect(resolve([one], true)).toBeNull();
    expect(
      resolvePullRequestPreviewTarget({
        url,
        environmentId,
        projects: [one],
        pullRequestsEnabled: true,
      }),
    ).toBeNull();
  } finally {
    clearForgeDescriptors(environmentId);
  }
});
