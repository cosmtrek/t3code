import { PullRequestAction } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { canonicalRepositoryPath, parseGitRemoteRepository } from "@t3tools/shared/git";
import {
  defineSourceControl,
  makeSourceControlDefinitionRegistry,
  parseGitRemoteHost,
  type ChangeRequestHostIdentity,
  type SourceControlDefinition,
  type SourceControlDefinitionRegistry,
} from "@t3tools/source-control-core/shared/definition";
import * as Schema from "effect/Schema";

const Text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512));
export const ForgeInstanceId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,59}$/u));
const segment = /^[a-z0-9._~%+!$&'()*,:;=@-]+$/iu;
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu;
const positive = /^[1-9][0-9]*$/u;

function webUrl(value: string | undefined): URL | null {
  try {
    const url = new URL(value ?? "");
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}

const WebAuthority = Text.check(
  Schema.makeFilter((value) => {
    const url = webUrl(`https://${value}`);
    return url?.host === value.toLowerCase() && url.pathname === "/" && !url.search && !url.hash
      ? undefined
      : "Expected a hostname or hostname and port.";
  }),
);

const SshAuthority = Text.check(
  Schema.makeFilter((value) => {
    try {
      const url = new URL(`ssh://${value}`);
      if (
        !url.username &&
        !url.password &&
        url.host.toLowerCase() === value.toLowerCase() &&
        url.pathname === "" &&
        !url.search &&
        !url.hash
      )
        return undefined;
    } catch {}
    return "Expected an SSH hostname or hostname and port.";
  }),
);

const pathSegments = (input: string) => input.replace(/^\/|\/$/gu, "").split("/");
const isSegment = (value: string) => {
  if (!segment.test(value)) return false;
  const normalized = value.replace(/%2e/giu, ".");
  return normalized !== "." && normalized !== ".." && !/%(?:00|2f|5c)/iu.test(normalized);
};
const isRouteLiteral = (value: string) => /^[a-z0-9._~%+-]+$/iu.test(value) && isSegment(value);
const validPath = (value: string) =>
  value.startsWith("/") && pathSegments(value).every(isRouteLiteral);

function routeSchema(field: "{number}" | "{sha}") {
  return Text.check(
    Schema.makeFilter((value) => {
      const parts = pathSegments(value);
      return value.startsWith("/") &&
        parts.filter((part) => part === "{repo}").length === 1 &&
        parts.filter((part) => part === field).length === 1 &&
        parts.every((part) => part === "{repo}" || part === field || isRouteLiteral(part))
        ? undefined
        : `Expected a rooted path with one {repo} and one ${field} segment.`;
    }),
  );
}

export function parseExternalForgeRemote(remoteUrl: string, basePath?: string) {
  const web = webUrl(remoteUrl.trim());
  if (web !== null && basePath !== undefined) {
    const pathname = mountPath(web, basePath)?.replace(/^\/|\/+$/gu, "");
    return pathname
      ? { host: web.hostname.toLowerCase(), path: canonicalRepositoryPath(pathname) }
      : null;
  }
  const remote = parseGitRemoteHost(remoteUrl);
  if (remote === null) return null;
  const parsed = parseGitRemoteRepository(remoteUrl, { keepGitSuffix: true });
  if (parsed !== null) return parsed;
  const single = /^(?:[^:]+:\/\/[^/]+\/|[^:/]+:\/?)([^/\s?#]+)\/?(?:[?#].*)?$/u.exec(
    remote.remoteUrl,
  )?.[1];
  return single === undefined || !isSegment(single)
    ? null
    : { host: remote.hostname, path: canonicalRepositoryPath(single) };
}

const CommandPattern = Text.check(Schema.isPattern(/^[a-z0-9_./:-]+(?: [a-z0-9_./:-]+)*$/iu));

export const ForgeClientDescriptor = Schema.Struct({
  instanceId: ForgeInstanceId,
  label: Text,
  webAuthorities: Schema.NonEmptyArray(WebAuthority),
  sshAuthorities: Schema.Array(SshAuthority),
  basePath: Schema.optional(
    Text.check(
      Schema.makeFilter((value) =>
        validPath(value) && !value.endsWith("/")
          ? undefined
          : "Expected a mount path without a trailing slash.",
      ),
    ),
  ),
  defaultCloneTransport: Schema.Literals(["ssh", "https"]),
  repositoryPathHint: Text,
  terminology: Schema.Struct({
    shortLabel: Text,
    shortLabelWithArticle: Text,
    singular: Text,
    plural: Text,
  }),
  routes: Schema.Struct({
    changeRequestPaths: Schema.NonEmptyArray(routeSchema("{number}")),
    commitPaths: Schema.optional(Schema.Array(routeSchema("{sha}"))),
    issuePaths: Schema.optional(Schema.Array(routeSchema("{number}"))),
    headRefTemplate: Schema.optional(
      Text.check(Schema.isPattern(/^refs\/(?:[\w-]+\/)*[\w/-]*\{number\}[\w/-]*$/u)),
    ),
  }),
  cli: Schema.optional(
    Schema.Struct({
      checkoutCommandTemplate: Schema.optional(
        Text.check(
          Schema.isPattern(
            /^[a-z0-9_./:-]+(?: (?:[a-z0-9_./:-]+|\{number\}|\{repo\}|\{headBranch\}|\{repositoryUrl\}))*$/iu,
          ),
        ),
      ),
      createCommandPattern: Schema.optional(CommandPattern),
      closeCommandPattern: Schema.optional(CommandPattern),
    }),
  ),
  actions: Schema.Array(PullRequestAction),
});
export type ForgeClientDescriptor = typeof ForgeClientDescriptor.Type;

export const externalForgeKind = (id: string) => SourceControlProviderKind.make(`ext-${id}`);

function compileRoute(template: string, field: "{number}" | "{sha}") {
  const parts = pathSegments(template);
  const repoIndex = parts.indexOf("{repo}");
  const valueIndex = parts.indexOf(field);
  return (path: string) => {
    const values = pathSegments(path);
    const extra = values.length - parts.length;
    if (extra < 0) return null;
    const value = values[valueIndex + (valueIndex > repoIndex ? extra : 0)];
    if (
      value === undefined ||
      (field === "{sha}"
        ? !sha.test(value)
        : !positive.test(value) || !Number.isSafeInteger(Number(value)))
    ) {
      return null;
    }
    if (
      !parts.every(
        (part, i) =>
          i === repoIndex || i === valueIndex || part === values[i + (i > repoIndex ? extra : 0)],
      )
    ) {
      return null;
    }
    const repository = values.slice(repoIndex, repoIndex + extra + 1);
    return repository.every(isSegment) ? { repo: repository.join("/"), value } : null;
  };
}

function commandPattern(pattern: string | undefined, boundary = "") {
  return pattern === undefined
    ? undefined
    : new RegExp(
        `${boundary}${pattern
          .split(" ")
          .map((word) => word.replaceAll(".", "\\."))
          .join("[\\t ]+")}(?![\\w./:-])`,
        "u",
      );
}

const mountPath = (url: URL, basePath: string) =>
  url.pathname.startsWith(`${basePath}/`) ? url.pathname.slice(basePath.length) : null;

const shellWord = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const decodeDescriptor = Schema.decodeSync(ForgeClientDescriptor);
const descriptorSignatures = new WeakMap<SourceControlDefinition, string>();
const externalRemoteKeys = new WeakMap<
  SourceControlDefinition,
  (remote: string) => string | null
>();

export function buildExternalSourceControlDefinition(
  input: ForgeClientDescriptor,
): SourceControlDefinition {
  const descriptor = decodeDescriptor(input);
  const kind = externalForgeKind(descriptor.instanceId);
  const basePath = descriptor.basePath ?? "";
  const primary = new URL(`https://${descriptor.webAuthorities[0]}`);
  const authorities = new Set(descriptor.webAuthorities.map((value) => value.toLowerCase()));
  const ssh = new Set(descriptor.sshAuthorities.map((value) => value.toLowerCase()));
  const webHostnames = new Set(
    [...authorities].map((value) => new URL(`https://${value}`).hostname),
  );
  const hostnames = new Set(
    [...authorities, ...ssh].map((value) => new URL(`ssh://${value}`).hostname.toLowerCase()),
  );
  const matches = (url: URL) =>
    (url.protocol === "https:" || url.protocol === "http:") &&
    !url.username &&
    !url.password &&
    authorities.has(url.host.toLowerCase()) &&
    mountPath(url, basePath) !== null;
  const routes = {
    change: descriptor.routes.changeRequestPaths.map((path) => compileRoute(path, "{number}")),
    commit: (descriptor.routes.commitPaths ?? []).map((path) => compileRoute(path, "{sha}")),
    issue: (descriptor.routes.issuePaths ?? []).map((path) => compileRoute(path, "{number}")),
  };
  const match = (url: URL, candidates: typeof routes.change) => {
    if (!matches(url)) return null;
    const pathname = mountPath(url, basePath);
    if (pathname === null) return null;
    for (const route of candidates) {
      const parsed = route(pathname);
      if (parsed)
        return {
          ...parsed,
          host: url.hostname.toLowerCase(),
          ...(url.port === "" ? {} : { authority: url.host.toLowerCase() }),
        };
    }
    return null;
  };
  const repoPath = (path: string) => canonicalRepositoryPath(path);
  const stripMount = (path: string) => {
    const mount = basePath.slice(1);
    return mount !== "" && path.startsWith(`${mount}/`) ? path.slice(mount.length + 1) : path;
  };
  const repositoryKey = (key: string, stripSuffix: boolean) => {
    const slash = key.indexOf("/");
    if (slash < 1 || !hostnames.has(key.slice(0, slash).toLowerCase())) return null;
    const host = key.slice(0, slash).toLowerCase();
    const written = key.slice(slash + 1);
    const mountIsWritten = webHostnames.has(host) && (stripSuffix || host !== primary.hostname);
    const path = mountIsWritten ? stripMount(written) : written;
    return path === ""
      ? null
      : `${primary.hostname}/${repoPath(stripSuffix ? path.replace(/\.git$/iu, "") : path)}`;
  };
  const identityUrl = (identity: ChangeRequestHostIdentity) =>
    webUrl(identity?.webUrl) ?? webUrl(identity?.locator?.remoteUrl);
  const changeRequestHost = (identity: ChangeRequestHostIdentity) =>
    identityUrl(identity)?.host.toLowerCase() ?? primary.host;
  const linkOnHost = (identity: ChangeRequestHostIdentity, authority: string) => {
    const url = identityUrl(identity);
    return (
      authorities.has(authority.toLowerCase()) &&
      (url === null || (url.host.toLowerCase() === authority.toLowerCase() && matches(url)))
    );
  };
  const repositoryFromIdentity = (identity: ChangeRequestHostIdentity) => {
    const url = identityUrl(identity);
    if (url) return stripMount(url.pathname.replace(/^\/|\/$/gu, "").replace(/\.git$/iu, ""));
    const key = identity?.canonicalKey;
    return key === undefined
      ? null
      : (repositoryKey(key, false) ?? key).split("/").slice(1).join("/");
  };
  const render = (
    template: string,
    host: string,
    repository: string,
    token: string,
    value: string,
    remote?: string,
    web?: string,
  ) => {
    const origin = webUrl(web) ?? webUrl(remote);
    const chosen =
      origin && matches(origin)
        ? origin.origin
        : authorities.has(host)
          ? `https://${host}`
          : primary.origin;
    const repo =
      web && origin && matches(origin)
        ? (mountPath(origin, basePath)?.slice(1) ?? repository)
        : repository;
    if (!pathSegments(repo).every(isSegment)) return null;
    return chosen + basePath + template.replace("{repo}", () => repo).replace(token, value);
  };
  const close = commandPattern(descriptor.cli?.closeCommandPattern, "(?:^|[^\\w./:-])");
  const create = commandPattern(descriptor.cli?.createCommandPattern);
  const headRef = descriptor.routes.headRefTemplate;
  const checkout = descriptor.cli?.checkoutCommandTemplate;
  const definition = defineSourceControl({
    kind,
    label: descriptor.label,
    pickerLabel: descriptor.label,
    icon: null,
    changeRequest: descriptor.terminology,
    repositoryPathHint: descriptor.repositoryPathHint,
    publicHost: primary.hostname,
    publishDescription: descriptor.label,
    publishHost: (host) => host ?? primary.host,
    newRepositoryOwner: () => null,
    defaultCloneTransport: descriptor.defaultCloneTransport,
    changeRequestUrl: ({ host, repository, number, remoteUrl, webUrl }) =>
      render(
        descriptor.routes.changeRequestPaths[0],
        host,
        repository,
        "{number}",
        String(number),
        remoteUrl,
        webUrl,
      ),
    ...(descriptor.routes.commitPaths?.[0] === undefined
      ? {}
      : {
          commitUrl: ({ host, repository, sha: value, remoteUrl, webUrl }) => {
            const template = descriptor.routes.commitPaths?.[0];
            return template && sha.test(value)
              ? render(template, host, repository, "{sha}", value, remoteUrl, webUrl)
              : null;
          },
        }),
    parseChangeRequestUrl: (url) => {
      const link = match(url, routes.change);
      if (!link) return null;
      const { host, authority, repo, value } = link;
      return {
        host,
        ...(authority ? { authority } : {}),
        number: Number(value),
        repository: repoPath(repo),
        repositoryUrl: `${url.origin}${basePath}/${repo}`,
      };
    },
    parseCommitUrl: (url) => {
      const link = match(url, routes.commit);
      if (!link) return null;
      const { host, authority, repo, value } = link;
      return {
        host,
        ...(authority ? { authority } : {}),
        sha: value.toLowerCase(),
        repository: repoPath(repo),
      };
    },
    parseIssueUrl: (url) => {
      const link = match(url, routes.issue);
      return link === null
        ? null
        : { host: link.authority ?? link.host, scope: repoPath(link.repo), key: link.value };
    },
    repositoryUrlFromPage: (url) => {
      const link = match(url, [...routes.change, ...routes.commit, ...routes.issue]);
      return link === null ? null : `${url.origin}${basePath}/${link.repo}`;
    },
    changeRequestUrlFromReferenceAutolink: () => null,
    changeRequestActions: new Set(descriptor.actions),
    checkoutCommand: ({ number, headBranch, headRepositoryNameWithOwner, repositoryUrl }) =>
      checkout
        ?.replaceAll("{number}", String(number))
        .replaceAll("{headBranch}", () => shellWord(headBranch))
        .replaceAll("{repo}", () => shellWord(headRepositoryNameWithOwner ?? ""))
        .replaceAll("{repositoryUrl}", () => shellWord(repositoryUrl ?? "")) ?? null,
    ...(close === undefined ? {} : { changeRequestCloseCommand: close }),
    ...(create === undefined ? {} : { changeRequestCreateCommand: create }),
    ...(headRef === undefined
      ? {}
      : { changeRequestHeadRef: (number) => headRef.replace("{number}", String(number)) }),
    authorProfileUrl: () => null,
    reviewSummaryRequired: () => false,
    checkoutCommandArgument: () => null,
    isChangeRequestReference: (value) => {
      const url = webUrl(value);
      return url !== null && match(url, routes.change) !== null;
    },
    isChangeRequestInRepository: (identity, link) => {
      const repository = repositoryFromIdentity(identity);
      return (
        linkOnHost(identity, link.authority ?? link.host) &&
        repository !== null &&
        repoPath(repository) === repoPath(link.repository)
      );
    },
    canReadChangeRequestOnHost: (identity, link) =>
      linkOnHost(identity, link.authority ?? link.host),
    checkoutChangeRequestHost: changeRequestHost,
    changeRequestHost,
    recognizeRemote: ({ remoteUrl, hostname }) => {
      const url = webUrl(remoteUrl);
      if (url !== null)
        return matches(url)
          ? { kind, name: descriptor.label, baseUrl: url.origin + basePath }
          : null;
      const isSsh = /^ssh:\/\//iu.test(remoteUrl);
      if (!isSsh && /^[a-z][a-z0-9+.-]*:\/\//iu.test(remoteUrl)) return null;
      const authority = isSsh ? new URL(remoteUrl).host.toLowerCase() : hostname;
      return ssh.has(authority)
        ? { kind, name: descriptor.label, baseUrl: primary.origin + basePath }
        : null;
    },
    repositoryKeyFromRemote: (key) => repositoryKey(key, true),
    canonicalRepositoryKey: (key) => repositoryKey(key, false),
  });
  descriptorSignatures.set(definition, JSON.stringify(descriptor));
  externalRemoteKeys.set(definition, (remote) => {
    const parsed = parseExternalForgeRemote(remote, basePath);
    return parsed === null ? null : `${primary.hostname}/${parsed.path.replace(/\.git$/iu, "")}`;
  });
  return definition;
}

interface OverlaySourceControlRegistry {
  readonly registry: SourceControlDefinitionRegistry;
  readonly update: (scope: string, definitions: ReadonlyArray<SourceControlDefinition>) => void;
  readonly clear: (scope: string) => void;
  readonly forScope: (scope: string) => SourceControlDefinitionRegistry;
  readonly findExternalForRemote: (
    kind: string,
    remotes: ReadonlyArray<string | undefined>,
    scope?: string,
  ) => SourceControlDefinition | undefined;
}

export function createOverlaySourceControlRegistry(
  builtIn: SourceControlDefinitionRegistry,
): OverlaySourceControlRegistry {
  const scopes = new Map<string, ReadonlyArray<SourceControlDefinition>>();
  const scoped = new Map<string, OverlaySourceControlRegistry>();
  let external = makeSourceControlDefinitionRegistry([]);
  let combined = builtIn;
  let acrossScopes: ReadonlyArray<SourceControlDefinitionRegistry> = [];
  let known: ReadonlyArray<SourceControlDefinition> = [];
  const firstExternal = <T>(
    lookup: (registry: SourceControlDefinitionRegistry) => T | null | undefined,
  ): T | null => {
    for (const registry of acrossScopes) {
      const result = lookup(registry);
      if (result != null) return result;
    }
    return null;
  };
  const update = (scope: string, definitions: ReadonlyArray<SourceControlDefinition>) => {
    if (definitions.length === 0) scopes.delete(scope);
    else scopes.set(scope, definitions);
    scoped.get(scope)?.update(scope, definitions);
    const active = [
      ...new Map([...scopes.values()].flat().map((item) => [item.kind, item])).values(),
    ];
    external = makeSourceControlDefinitionRegistry(active);
    acrossScopes = [...scopes.values()].map((items) => makeSourceControlDefinitionRegistry(items));
    known = [
      ...new Map(
        [...scopes.values()]
          .flat()
          .map((definition) => [descriptorSignatures.get(definition) ?? definition, definition]),
      ).values(),
    ];
    combined =
      active.length === 0
        ? builtIn
        : makeSourceControlDefinitionRegistry([...active, ...builtIn.definitions]);
  };
  const owners = (key: string, method: "canonicalRepositoryKey" | "repositoryKeyFromRemote") =>
    known.flatMap((definition) => {
      const canonical = definition[method]?.(key);
      return canonical == null ? [] : [{ definition, canonical }];
    });
  const registry: SourceControlDefinitionRegistry = {
    get definitions() {
      return combined.definitions;
    },
    get: (kind) => (kind == null ? undefined : external.find(kind)) ?? builtIn.get(kind),
    find: (kind) => external.find(kind) ?? builtIn.find(kind),
    findByPublicHost: (host) => external.findByPublicHost(host) ?? builtIn.findByPublicHost(host),
    findByPublicDomain: (host) =>
      external.findByPublicDomain(host) ?? builtIn.findByPublicDomain(host),
    parseChangeRequestUrl: (url) =>
      firstExternal((candidate) => candidate.parseChangeRequestUrl(url)) ??
      builtIn.parseChangeRequestUrl(url),
    parseIssueUrl: (url, kind) =>
      firstExternal((candidate) => candidate.parseIssueUrl(url, kind)) ??
      builtIn.parseIssueUrl(url, kind),
    parseCommitUrl: (url, kind) =>
      firstExternal((candidate) => candidate.parseCommitUrl(url, kind)) ??
      builtIn.parseCommitUrl(url, kind),
    findByChangeRequestUrl: (url) => registry.parseChangeRequestUrl(url)?.definition,
    hostLabelForChangeRequestUrl: (url) =>
      registry.findByChangeRequestUrl(url)?.label ?? builtIn.hostLabelForChangeRequestUrl(url),
    isSameChangeRequest: (left, right) => {
      const a = firstExternal((candidate) => candidate.parseChangeRequestUrl(left));
      const b = firstExternal((candidate) => candidate.parseChangeRequestUrl(right));
      return a === null && b === null
        ? builtIn.isSameChangeRequest(left, right)
        : a !== null &&
            b !== null &&
            (descriptorSignatures.get(a.definition) ?? a.definition) ===
              (descriptorSignatures.get(b.definition) ?? b.definition) &&
            a.link.repository === b.link.repository &&
            a.link.number === b.link.number;
    },
    changeRequestUrlFromReferenceAutolink: (url) =>
      external.changeRequestUrlFromReferenceAutolink(url) ??
      builtIn.changeRequestUrlFromReferenceAutolink(url),
    repositoryUrlFromPage: (url) =>
      firstExternal((candidate) => candidate.repositoryUrlFromPage(url)) ??
      builtIn.repositoryUrlFromPage(url),
    recognizeRemote: (value) => {
      if (external.definitions.length === 0) return builtIn.recognizeRemote(value);
      const remote = parseGitRemoteHost(value);
      if (remote !== null) {
        for (const definition of known) {
          const provider = definition.recognizeRemote(remote);
          if (provider !== null) return provider;
        }
      }
      return builtIn.recognizeRemote(value);
    },
    repositoryKeyFromRemote: (remote) => {
      const host = parseGitRemoteHost(remote);
      if (host === null) return builtIn.repositoryKeyFromRemote(remote);
      const matched = known.filter((definition) => definition.recognizeRemote(host) !== null);
      if (matched.length === 1) {
        const definition = matched[0]!;
        const parsed = parseExternalForgeRemote(remote);
        const key = externalRemoteKeys.get(definition);
        const written = parsed === null ? null : `${parsed.host}/${parsed.path}`;
        if (key !== undefined) return key(remote) ?? builtIn.repositoryKeyFromRemote(remote);
        if (written !== null)
          return (
            definition.repositoryKeyFromRemote?.(written) ?? builtIn.repositoryKeyFromRemote(remote)
          );
      }
      return builtIn.repositoryKeyFromRemote(remote);
    },
    canonicalRepositoryKey: (key) => {
      const candidates = owners(key, "canonicalRepositoryKey");
      return candidates.length === 1
        ? candidates[0]!.canonical
        : candidates.length > 1
          ? key
          : builtIn.canonicalRepositoryKey(key);
    },
    findByRepositoryKey: (key) => {
      const candidates = owners(key, "canonicalRepositoryKey");
      return candidates.length === 1
        ? candidates[0]!.definition
        : candidates.length > 1
          ? undefined
          : builtIn.findByRepositoryKey(key);
    },
    repositorySelector: (identity) => combined.repositorySelector(identity),
    issueScope: (identity) => combined.issueScope(identity),
    issueBindings: (identity) => combined.issueBindings(identity),
    changeRequestHost: (identity, kind) => combined.changeRequestHost(identity, kind),
    mediaUrl: (value) => external.mediaUrl(value) ?? builtIn.mediaUrl(value),
  };
  return {
    registry,
    update,
    clear: (scope) => update(scope, []),
    findExternalForRemote: (kind, values, scope) => {
      const remotes = values.flatMap((value) => {
        const remote = value === undefined ? null : parseGitRemoteHost(value);
        return remote === null ? [] : [remote];
      });
      const matching = (definitions: ReadonlyArray<SourceControlDefinition>) => {
        for (const remote of remotes) {
          const found = definitions.find(
            (definition) => definition.kind === kind && definition.recognizeRemote(remote) !== null,
          );
          if (found !== undefined) return found;
        }
        return undefined;
      };
      return (
        (scope === undefined ? undefined : matching(scopes.get(scope) ?? [])) ?? matching(known)
      );
    },
    forScope: (scope) => {
      const existing = scoped.get(scope);
      if (existing) return existing.registry;
      const overlay = createOverlaySourceControlRegistry(builtIn);
      overlay.update(scope, scopes.get(scope) ?? []);
      scoped.set(scope, overlay);
      return overlay.registry;
    },
  };
}
