import {
  buildExternalSourceControlDefinition,
  createOverlaySourceControlRegistry,
  type ForgeClientDescriptor,
} from "@t3tools/fork-client/forges";
import { builtInSourceControlDefinitions } from "@t3tools/source-control-definitions/registry";
import {
  HostCredentialSettings,
  readSourceControlHostSettings,
  type SourceControlAppSignIn,
  type SourceControlDefinition,
} from "@t3tools/source-control-core/shared/definition";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import { PullRequestUnavailableError } from "@t3tools/contracts/pullRequest";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type {
  SourceControlAppAccessInput,
  SourceControlProviderDiscoveryItem,
  SourceControlProviderKind,
} from "@t3tools/contracts/sourceControl";
import { parseGitRemoteRepository } from "@t3tools/shared/git";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { mSource, msg, type M } from "gt-i18n";

import { sourceControlInstallHintText } from "./contractLabels.ts";

export {
  isMonochromeSourceControlIcon,
  UNKNOWN_SOURCE_CONTROL_CLIENT,
  type ChangeRequestLink,
  type ChangeRequestTerminology,
  hostAccountsFor,
  type HostAccountChoice,
  type HostCredentialSettings,
  type ParsedChangeRequestUrl,
  type ReferenceAutolink,
  type SourceControlAppSignIn,
  type SourceControlDefinition,
  type SourceControlHostCredentials,
  type SourceControlIcon,
} from "@t3tools/source-control-core/shared/definition";

const overlay = createOverlaySourceControlRegistry(builtInSourceControlDefinitions);
const descriptorSnapshots = new Map<EnvironmentId, string>();
const descriptorRevisions = new Map<EnvironmentId | null, number>();
const descriptorListeners = new Map<EnvironmentId | null, Set<() => void>>();

function bumpDescriptorRevision(environmentId: EnvironmentId) {
  for (const key of [environmentId, null] as const) {
    const next = (descriptorRevisions.get(key) ?? 0) + 1;
    descriptorRevisions.set(key, next);
    const listeners = descriptorListeners.get(key);
    if (listeners !== undefined) {
      for (const notify of listeners) notify();
    }
  }
}

export const externalForgeRevisionForEnvironment = (environmentId: EnvironmentId | null) =>
  descriptorRevisions.get(environmentId) ?? 0;

export const forgeDescriptorsRevisionAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    const notify = () => get.setSelf(externalForgeRevisionForEnvironment(environmentId));
    let listeners = descriptorListeners.get(environmentId);
    if (listeners === undefined) {
      listeners = new Set();
      descriptorListeners.set(environmentId, listeners);
    }
    listeners.add(notify);
    const owned = listeners;
    get.addFinalizer(() => {
      owned.delete(notify);
      if (owned.size === 0 && descriptorListeners.get(environmentId) === owned) {
        descriptorListeners.delete(environmentId);
      }
    });
    return externalForgeRevisionForEnvironment(environmentId);
  }).pipe(Atom.withLabel(`forge-descriptors-revision:${environmentId ?? "all"}`)),
);

export const sourceControlClients = overlay.registry;
export const sourceControlClientsForEnvironment = (environmentId: EnvironmentId) =>
  overlay.forScope(environmentId);

export function sourceControlDefinitionForProject(
  identity: Pick<RepositoryIdentity, "provider" | "webUrl" | "locator">,
  environmentId?: EnvironmentId,
): SourceControlDefinition | undefined {
  const kind = identity.provider;
  if (kind === undefined) return undefined;
  if (kind.startsWith("ext-")) {
    return overlay.findExternalForRemote(
      kind,
      [identity.webUrl, identity.locator.remoteUrl],
      environmentId,
    );
  }
  return sourceControlClients.get(kind);
}

export function updateForgeDescriptors(
  environmentId: EnvironmentId,
  descriptors: ReadonlyArray<ForgeClientDescriptor>,
) {
  if (descriptors.length === 0) return clearForgeDescriptors(environmentId);
  const signature = JSON.stringify(descriptors);
  if (descriptorSnapshots.get(environmentId) === signature) return;
  overlay.update(environmentId, descriptors.map(buildExternalSourceControlDefinition));
  descriptorSnapshots.set(environmentId, signature);
  bumpDescriptorRevision(environmentId);
}

export function clearForgeDescriptors(environmentId: EnvironmentId) {
  if (descriptorSnapshots.delete(environmentId)) {
    overlay.clear(environmentId);
    bumpDescriptorRevision(environmentId);
  }
}

const isPullRequestUnavailable = Schema.is(PullRequestUnavailableError);

export function pullRequestAuthenticationSettingsProvider(
  failure: unknown,
): SourceControlProviderKind | undefined {
  if (
    !isPullRequestUnavailable(failure) ||
    failure.reason !== "cli-unauthenticated" ||
    (failure.provider !== "bitbucket" && failure.provider !== "bitbucket-data-center")
  ) {
    return undefined;
  }
  return failure.provider;
}

/** The saved per-hostname accounts and tokens of a host whose definition has `credentials`. */
export function readHostCredentialSettings(
  settings: Pick<ServerSettings, "sourceControlHosts">,
  kind: string,
): HostCredentialSettings {
  return readSourceControlHostSettings(HostCredentialSettings, settings.sourceControlHosts[kind]);
}

/** A host's change request term where it opens a sentence: "Merge request merged". */
export function capitalizeTerm(term: string): string {
  return term.charAt(0).toUpperCase() + term.slice(1);
}

/** The repository a remote names, when its host has an app sign-in that could reach it. */
export function appSignInTargetForRemote(remoteUrl: string): {
  readonly definition: SourceControlDefinition;
  readonly appSignIn: SourceControlAppSignIn;
  readonly input: SourceControlAppAccessInput;
} | null {
  const parsed = parseGitRemoteRepository(remoteUrl);
  const provider = sourceControlClients.recognizeRemote(remoteUrl);
  const definition = provider ? sourceControlClients.find(provider.kind) : undefined;
  const appSignIn = definition?.credentials?.appSignIn;
  if (parsed === null || definition === undefined || appSignIn === undefined) return null;
  if (!appSignIn.hosts.includes(parsed.host)) return null;
  // The parser lowercases; keep the remote's own casing for display when it names the same path.
  const asWritten = remoteUrl
    .trim()
    .replace(/\.git\/?$/i, "")
    .split(/[/:]/)
    .slice(-2)
    .join("/");
  const repository = asWritten.toLowerCase() === parsed.path ? asWritten : parsed.path;
  return {
    definition,
    appSignIn,
    input: { provider: definition.kind, host: parsed.host, repository },
  };
}

export const sourceControlProviderReady = (item: SourceControlProviderDiscoveryItem) =>
  item.status === "available" && item.auth.status === "authenticated";

/** The line under a provider's name: whether it works on this server, and what to do if not. */
export function sourceControlProviderSummary(
  item: SourceControlProviderDiscoveryItem,
  resolve: M = mSource,
): string {
  const installHint = sourceControlInstallHintText(item.installHint, resolve);
  if (item.status !== "available")
    return resolve(msg`Not available on this server: ${{ hint: installHint }}`);
  const { auth } = item;
  const detail = Option.getOrNull(auth.detail);
  if (auth.status === "authenticated") {
    const account = Option.getOrNull(auth.account);
    if (account && detail) return resolve(msg`Authenticated as ${{ account }} · ${{ detail }}`);
    if (account) return resolve(msg`Authenticated as ${{ account }}`);
    if (detail) return resolve(msg`Authenticated · ${{ detail }}`);
    return resolve(msg("Authenticated"));
  }
  if (auth.status === "unauthenticated") {
    if (!item.executable) return resolve(msg`Available. ${{ hint: installHint }}`);
    if (auth.accounts?.some((entry) => entry.authenticated))
      return detail ?? resolve(msg`Every ${{ provider: item.label }} host is turned off.`);
    return resolve(
      msg`Not authenticated on this server. Sign in with the ${{ tool: item.executable }} tool on the server host, or save a token here.`,
    );
  }
  return resolve(
    msg`Could not verify ${{ provider: item.label }}. ${{ detail: detail ?? installHint }}`,
  );
}

export type SourceControlHostSettings = NonNullable<SourceControlDefinition["settings"]>;

/** The fields a host declares, in its own order, with what its schema says about each. */
export function sourceControlHostSettingsFields(settings: SourceControlHostSettings) {
  const order = Schema.resolveAnnotations(settings)?.providerSettingsFormSchema?.order ?? [];
  const position = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length);
  return Object.keys(settings.fields)
    .sort((left, right) => position(left) - position(right))
    .flatMap((key) => {
      const field = settings.fields[key]!;
      const annotations = Schema.resolveAnnotationsKey(field) ?? Schema.resolveAnnotations(field);
      const form = annotations?.providerSettingsForm ?? {};
      if (form.hidden) return [];
      return [
        {
          key,
          label: typeof annotations?.title === "string" ? annotations.title : key,
          description:
            typeof annotations?.description === "string" ? annotations.description : undefined,
          placeholder: form.placeholder,
          secret: form.control === "password",
        },
      ];
    });
}
