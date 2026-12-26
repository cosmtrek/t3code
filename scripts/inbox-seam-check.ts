// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A plain maintenance script, run by hand after each upstream sync.
/**
 * Checks that the inbox fork still plugs into upstream after a sync. See "Inbox seams" in FORK.md.
 *
 *   node scripts/inbox-seam-check.ts [--since <old tag> --to <new tag>]
 *   node scripts/inbox-seam-check.ts regen-route-tree
 *
 * Exits non-zero on any failed check, and on a missing or unknown ref.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");

interface Check {
  readonly name: string;
  readonly file: string;
  readonly ok: (text: string) => boolean;
  readonly fix: string;
}

/** The text between `start` and the first `end` after it, or "" when `start` is missing. */
const between = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);
  if (from === -1) return "";
  const to = text.indexOf(end, from + start.length);
  return text.slice(from, to === -1 ? undefined : to);
};

const SEAM_FILES = [
  "apps/server/src/server.ts",
  "apps/web/src/components/settings/settingsSearch.ts",
  "apps/web/src/components/settings/SettingsSidebarNav.tsx",
  "apps/web/src/components/Sidebar.tsx",
  "apps/web/src/routeTree.gen.ts",
  "apps/server/src/sourceControl/builtInDrivers.ts",
  "apps/server/src/sourceControl/sourceControlDefinitions.ts",
  "apps/server/src/sourceControl/SourceControlProviderRegistry.ts",
  "packages/client-runtime/src/sourceControlClients.ts",
  "packages/client-runtime/src/changeRequestLinks.ts",
  "packages/client-runtime/src/pullRequestLinkInput.ts",
  "packages/client-runtime/src/issueLinks.ts",
  "apps/server/src/orchestration-v2/PullRequestSyncReactor.ts",
  "packages/client-runtime/src/operations/projects.ts",
  "packages/source-control-core/src/shared/threadPullRequests.ts",
  "apps/server/src/project/RepositoryIdentityResolver.ts",
  "apps/server/src/project/ProjectEnrichmentService.ts",
  "apps/web/src/state/pullRequests.ts",
  "apps/web/src/components/pullRequest/LinkPullRequestDialog.tsx",
  "apps/web/src/components/pullRequest/pullRequestDetail.logic.ts",
  "apps/web/src/components/pullRequest/PullRequestDetailPanel.tsx",
  "apps/mobile-nitro/src/features/thread/ThreadPullRequestsScreen.tsx",
  "apps/mobile/src/features/threads/useLinkedPullRequestActions.ts",
  "apps/mobile/src/state/use-thread-pr.ts",
  "package.json",
];

/** Quoted either way, as formatters and generators differ. */
const quoted = (value: string) =>
  new RegExp(`["'\`]${value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}["'\`]`);

/** Each `fullPath: '<path>'` block in the generated tree, with the route import it loads. */
function generatedRoutes(text: string, fullPath: string): string[] {
  const block = new RegExp(
    `fullPath:\\s*["']${fullPath.replace(/[/$]/g, "\\$&")}["']\\s*preLoaderRoute:\\s*typeof\\s+(\\w+)`,
    "g",
  );
  return [...text.matchAll(block)].map((match) => match[1]!);
}

const OUR_ROUTES = [
  { fullPath: "/inbox", file: "_chat.inbox", importName: "ChatInboxRouteImport" },
  {
    fullPath: "/settings/channels",
    file: "_chat.settings.channels",
    importName: "ChatSettingsChannelsRouteImport",
  },
  {
    fullPath: "/settings/forges",
    file: "_chat.settings.forges",
    importName: "ChatSettingsForgesRouteImport",
  },
] as const;

const routeImported = (text: string, route: (typeof OUR_ROUTES)[number]) =>
  new RegExp(
    `import \\{ Route as ${route.importName} \\} from ["']\\./routes/${route.file.replace(/\./g, "\\.")}["']`,
  ).test(text);

const seams: ReadonlyArray<Check> = [
  {
    name: "ForkExtensions.layer is merged into layerMakeRoutes",
    file: "apps/server/src/server.ts",
    ok: (text) =>
      text.includes('import * as ForkExtensions from "./fork/layer.ts"') &&
      between(text, "const layerMakeRoutes = Layer.mergeAll(", "\n);").includes(
        "ForkExtensions.layer",
      ),
    fix: "Add `ForkExtensions.layer` next to `GuestHttp.layer` in the routes Layer.mergeAll.",
  },
  {
    name: "The sidebar pins the fork's groups and leaves out bot work threads",
    file: "apps/web/src/components/Sidebar.tsx",
    ok: (text) =>
      text.includes("~/fork/sidebar/ForkSidebarGroups") &&
      text.includes("useQuietThreadShells(") &&
      /useBotSidebar\([^)]+\)/.test(text) &&
      /<ForkSidebarGroups\s+bots=\{botListings\}/.test(text),
    fix: "Take `threads` and `botListings` from `useBotSidebar(useQuietThreadShells(...))` and render `<ForkSidebarGroups>` first in the thread list group.",
  },
  {
    name: "settingsSearch spreads the fork's settings tables",
    file: "apps/web/src/components/settings/settingsSearch.ts",
    ok: (text) =>
      ["| ForkSettingsPath", "...FORK_SETTINGS_LABELS", "...FORK_SETTINGS_NAV_PATHS"].every(
        (part) => text.includes(part),
      ) &&
      text.includes("...FORK_SETTINGS_SEARCH_ITEMS") &&
      text.includes("...FORK_SETTINGS_CATEGORY_SCOPES"),
    fix: "Re-add the union member and the four spreads from apps/web/src/fork/registry.ts.",
  },
  {
    name: "SettingsSidebarNav spreads the fork's icons",
    file: "apps/web/src/components/settings/SettingsSidebarNav.tsx",
    ok: (text) => text.includes("...FORK_SETTINGS_ICONS"),
    fix: "Spread `FORK_SETTINGS_ICONS` into SETTINGS_SECTION_ICONS.",
  },
  {
    name: "The /inbox route file renders the inbox",
    file: "apps/web/src/routes/_chat.inbox.tsx",
    ok: (text) => text.includes("../fork/inbox/InboxPage") && quoted("/_chat/inbox").test(text),
    fix: 'Restore the thin route: createFileRoute("/_chat/inbox") with InboxPage.',
  },
  {
    name: "The /settings/channels route file renders the panel",
    file: "apps/web/src/routes/_chat.settings.channels.tsx",
    ok: (text) =>
      text.includes("../fork/channels/ChannelsSettingsPanel") &&
      quoted("/_chat/settings/channels").test(text),
    fix: 'Restore the thin route: createFileRoute("/_chat/settings/channels") with the panel.',
  },
  {
    name: "The /settings/forges route renders the panel and is registered",
    file: "apps/web/src/routes/_chat.settings.forges.tsx",
    ok: (text) =>
      text.includes("../fork/forges/ForgesSettingsPanel") &&
      quoted("/_chat/settings/forges").test(text),
    fix: 'Restore the thin route: createFileRoute("/_chat/settings/forges") with ForgesSettingsPanel.',
  },
  {
    name: "The Forges settings route is in the fork registry",
    file: "apps/web/src/fork/registry.ts",
    ok: (text) =>
      quoted("/settings/forges").test(
        between(text, "FORK_SETTINGS_NAV_PATHS", "FORK_SETTINGS_ICONS"),
      ),
    fix: "Register Forges in FORK_SETTINGS_NAV_PATHS.",
  },
  {
    name: "Server source control definitions expose the external overlay",
    file: "apps/server/src/sourceControl/sourceControlDefinitions.ts",
    ok: (text) =>
      /createOverlaySourceControlRegistry\(\s*builtInSourceControlDefinitions/.test(text) &&
      text.includes("externalSourceControlDefinitions.registry"),
    fix: "Expose the fork overlay over the built-in definitions.",
  },
  {
    name: "Driver lookup and kinds remain live after ForgeHub registration",
    file: "apps/server/src/sourceControl/builtInDrivers.ts",
    ok: (text) =>
      [
        "registerExternalDrivers",
        "get kinds()",
        "externalInstances().get",
        "externalInstances().values()",
        "externalSourceControlDefinitions.update",
      ].every((part) => text.includes(part)),
    fix: "Restore the module-level ForgeHub registry and dynamic lookups.",
  },
  {
    name: "Server provider caches follow external driver revisions",
    file: "apps/server/src/sourceControl/SourceControlProviderRegistry.ts",
    ok: (text) => {
      const refresh = between(text, "const refreshExternalRouting =", "const resolveHandle:");
      return (
        [
          "externalDriverRevision",
          "Cache.invalidateAll(providerContextCache)",
          "Cache.invalidateAll(unknownRemoteCache)",
        ].every((part) => refresh.includes(part)) && text.includes("refreshExternalRouting.pipe(")
      );
    },
    fix: "Invalidate both provider context caches before resolving a handle after a registry revision.",
  },
  {
    name: "Client definitions can be updated and cleared per environment",
    file: "packages/client-runtime/src/sourceControlClients.ts",
    ok: (text) =>
      [
        "createOverlaySourceControlRegistry(builtInSourceControlDefinitions)",
        "overlay.registry",
        "overlay.update(environmentId",
        "overlay.clear(environmentId)",
      ].every((part) => text.includes(part)),
    fix: "Restore the scoped client Forge overlay and its update and clear entry points.",
  },
  {
    name: "Change request link routing uses the target environment's definitions",
    file: "packages/client-runtime/src/changeRequestLinks.ts",
    ok: (text) =>
      text.includes("sourceControlClientsForEnvironment(project.environmentId)") &&
      text.includes("sourceControlClientsForEnvironment(environmentId)"),
    fix: "Keep URL and project matching scoped when the environment is known.",
  },
  {
    name: "Thread pull request caches refresh together when definitions change",
    file: "packages/source-control-core/src/shared/threadPullRequests.ts",
    ok: (text) => {
      const refresh = between(
        text,
        "function refreshDefinitionCaches()",
        "function normalizedKeyOf",
      );
      return (
        refresh.includes("registry.definitions") &&
        ["normalizedKeys", "chainsByLinks", "currentByLinks", "badgeByLinks"].every((name) =>
          refresh.includes(`${name} = new WeakMap()`),
        )
      );
    },
    fix: "Rotate every thread pull request cache on a definition change.",
  },
  {
    name: "Project clone source choices read current source control definitions",
    file: "packages/client-runtime/src/operations/projects.ts",
    ok: (text) =>
      !text.includes("const ADD_PROJECT_REMOTE_PROVIDER_SOURCES") &&
      text.includes("sourceControlClients.definitions"),
    fix: "Read definitions in the source choices function, where the active registry is available.",
  },
  {
    name: "Web and desktop sync Forge descriptors from the unconditional sidebar hook",
    file: "apps/web/src/fork/sidebar/ForkSidebarGroups.tsx",
    ok: (text) =>
      between(text, "export function useBotSidebar(", "type GroupDot").includes(
        "useForgeDescriptorSync();",
      ),
    fix: "Keep Forge descriptor subscriptions in useBotSidebar during thread searches.",
  },
  {
    name: "Mobile follows external Forge descriptors even with an empty thread list",
    file: "apps/mobile/src/fork/bots/botListings.ts",
    ok: (text) =>
      between(
        text,
        "export function useBotListings()",
        "export function useWithoutBotWorkThreads",
      ).includes("useForgeDescriptorSync();") &&
      between(text, "export function useWithoutBotWorkThreads", "interface ThreadLike").includes(
        "useBotListings()",
      ),
    fix: "Keep the Forge sync in useBotListings, which the home and navigation hooks call.",
  },
  {
    name: "pullRequestLinkProject scopes external Forge definitions per environment",
    file: "packages/client-runtime/src/pullRequestLinkInput.ts",
    ok: (text) => text.includes("sourceControlDefinitionForProject(identity, environmentId)"),
    fix: "Resolve the thread project's definition via sourceControlDefinitionForProject(identity, environmentId).",
  },
  {
    name: "External create commands are read when the reactor inspects shell output",
    file: "apps/server/src/orchestration-v2/PullRequestSyncReactor.ts",
    ok: (text) =>
      /const createCommands = \(\) =>\s*sourceControlDefinitions\.definitions/u.test(text) &&
      between(
        text,
        "export function changeRequestsCreatedBy(",
        "const isPullRequestProviderError",
      ).includes("createCommands()"),
    fix: "Read the active definitions when evaluating a create command.",
  },
  {
    name: "Pasted and generated change-request links use the target environment",
    file: "packages/client-runtime/src/pullRequestLinkInput.ts",
    ok: (text) => text.includes("sourceControlClientsForEnvironment(input.environmentId)"),
    fix: "Pass the target environment through link validation.",
  },
  {
    name: "Issue link bindings use the project environment and descriptor revision",
    file: "packages/client-runtime/src/issueLinks.ts",
    ok: (text) =>
      text.includes("sourceControlClientsForEnvironment(project.environmentId)") &&
      text.includes("externalForgeRevisionForEnvironment(environmentId)"),
    fix: "Resolve project issue bindings against the environment's current definitions.",
  },
  {
    name: "The web PR detail panel passes its environment to both checkout commands",
    file: "apps/web/src/components/pullRequest/PullRequestDetailPanel.tsx",
    ok: (text) =>
      /loadingPullRequestCheckoutCommand\(\s*reference,\s*repositoryIdentity,\s*environmentId/u.test(
        text,
      ) && /pullRequestCheckoutCommand\([\s\S]*?\benvironmentId,\s*\)/u.test(text),
    fix: "Pass the panel's environment to loaded and loading checkout commands.",
  },
  {
    name: "RepositoryIdentityResolver invalidates on external Forge changes",
    file: "apps/server/src/project/RepositoryIdentityResolver.ts",
    ok: (text) => text.includes("externalDriverRevision()"),
    fix: "Invalidate cached repository identities whenever externalDriverRevision() advances.",
  },
  {
    name: "ProjectEnrichmentService invalidates on external Forge changes",
    file: "apps/server/src/project/ProjectEnrichmentService.ts",
    ok: (text) => text.includes("externalDriverRevision()"),
    fix: "Invalidate cached project enrichment repository identities whenever externalDriverRevision() advances.",
  },
  {
    name: "Mounted web thread PR badges subscribe to forgeDescriptorsRevisionAtom",
    file: "apps/web/src/state/pullRequests.ts",
    ok: (text) => text.includes("forgeDescriptorsRevisionAtom(environmentId)"),
    fix: "Read forgeDescriptorsRevisionAtom(environmentId) in threadPullRequestBadges and linkedThreadPullRequestSummaries.",
  },
  ...OUR_ROUTES.map((route): Check => ({
    name: `routeTree.gen.ts has the ${route.fullPath} route`,
    file: "apps/web/src/routeTree.gen.ts",
    ok: (text) =>
      routeImported(text, route) &&
      generatedRoutes(text, route.fullPath).includes(route.importName),
    fix: "Run `node scripts/inbox-seam-check.ts regen-route-tree` and commit the result.",
  })),
  {
    name: "package.json keeps the fork:inbox-seam-check script",
    file: "package.json",
    ok: (text) =>
      (JSON.parse(text) as { scripts?: Record<string, string> }).scripts?.[
        "fork:inbox-seam-check"
      ] === "node scripts/inbox-seam-check.ts",
    fix: 'Add "fork:inbox-seam-check": "node scripts/inbox-seam-check.ts" to the root scripts.',
  },
];

const symbols: ReadonlyArray<Check> = [
  {
    name: "ThreadMessageIntake.launchThread",
    file: "apps/server/src/orchestration-v2/ThreadMessageIntake.ts",
    ok: (text) => /export const launchThread\b/.test(text),
    fix: "Delegation launches threads through it (apps/server/src/fork/inbox/operations.ts).",
  },
  {
    name: "authenticateMediaRequest",
    file: "apps/server/src/auth/http.ts",
    ok: (text) => /export const authenticateMediaRequest\b/.test(text),
    fix: "Every /api/fork route authenticates with it (apps/server/src/fork/http.ts).",
  },
  {
    name: 'OrchestrationV2CreationSource still has "server"',
    file: "packages/contracts/src/orchestrationV2.ts",
    ok: (text) =>
      between(text, "export const OrchestrationV2CreationSource", "]);").includes('"server"'),
    fix: 'Delegated threads use creationSource "server"; pick the closest remaining value.',
  },
  {
    name: "resolveDeviceHubAccess",
    file: "packages/client-runtime/src/state/deviceHubAccess.ts",
    ok: (text) => /export const resolveDeviceHubAccess\b/.test(text),
    fix: "apps/web/src/fork/forkApiAccess.ts mints tickets with it; follow its rename there.",
  },
  {
    name: "environmentSession.preparedConnectionValueAtom",
    file: "packages/client-runtime/src/state/session.ts",
    ok: (text) => text.includes("preparedConnectionValueAtom"),
    fix: "apps/web/src/fork/forkApiAccess.ts reads each environment's connection from it.",
  },
  {
    name: "useSettingsScope",
    file: "apps/web/src/components/settings/SettingsScopeContext.tsx",
    ok: (text) => /export function useSettingsScope\b/.test(text),
    fix: "apps/web/src/fork/channels/ChannelsSettingsPanel.tsx picks environments with it.",
  },
  {
    name: "settingsNavGroups",
    file: "apps/web/src/components/settings/settingsSearch.ts",
    ok: (text) =>
      /export function settingsNavGroups\b/.test(text) &&
      /heading: (msg\("Connections"\)|"Connections")/.test(text),
    fix: "Channels is listed in the Connections group; move the spread with it.",
  },
  {
    name: "ThreadManagementService.streamDomainEvents starts at the latest event",
    file: "apps/server/src/orchestration-v2/Orchestrator.ts",
    ok: (text) =>
      text.includes("streamDomainEvents: domainEventsFromLatest()") &&
      between(text, "const domainEventsFromLatest =", "return OrchestratorV2.of(").includes(
        "latestSequence()",
      ),
    fix: "apps/server/src/fork/inbox/linkedThreads.ts must not replay history; start it at the latest sequence there.",
  },
  {
    name: "ThreadManagementService exposes streamDomainEvents",
    file: "apps/server/src/orchestration-v2/ThreadManagementService.ts",
    ok: (text) => text.includes("streamDomainEvents: orchestrator.streamDomainEvents"),
    fix: "apps/server/src/fork/layer.ts follows linked threads through it.",
  },
  {
    name: "resolveThreadStatusPill",
    file: "apps/web/src/components/Sidebar.logic.ts",
    ok: (text) => /export function resolveThreadStatusPill\b/.test(text),
    fix: "The inbox's thread card shows the sidebar's status label (apps/web/src/fork/inbox/TopicDetail.tsx).",
  },
  {
    name: "useThreadShell",
    file: "apps/web/src/state/entities.ts",
    ok: (text) => /export function useThreadShell\b/.test(text),
    fix: "The thread card reads the linked thread's live state with it (TopicDetail.tsx).",
  },
  {
    name: "useNowMinute",
    file: "apps/web/src/hooks/useNowMinute.ts",
    ok: (text) => /export function useNowMinute\b/.test(text),
    fix: "Wait labels and the overdue highlight tick with it (InboxList.tsx, InboxPage.tsx).",
  },
  {
    name: "@legendapp/list in the web app",
    file: "apps/web/package.json",
    ok: (text) => text.includes('"@legendapp/list"'),
    fix: "The inbox list is a LegendList (InboxList.tsx); follow the web app's list component.",
  },
  {
    name: "formatRelativeElapsed",
    file: "packages/client-runtime/src/relativeTime.ts",
    ok: (text) => /export function formatRelativeElapsed\b/.test(text),
    fix: "apps/web/src/fork/presentation.tsx formats spans like the sidebar with it.",
  },
  {
    name: "SETTINGS_DEVICE_ONLY_PATHS",
    file: "apps/web/src/components/settings/SettingsScopeSentence.tsx",
    ok: (text) => /export const SETTINGS_DEVICE_ONLY_PATHS\b/.test(text),
    fix: "Channels relies on the scope sentence; check how settings pick environments now.",
  },
];

const claims: ReadonlyArray<Check> = [
  {
    name: "Channels and Forges settings are not device-only upstream",
    file: "apps/web/src/components/settings/SettingsScopeSentence.tsx",
    ok: (text) =>
      !["/settings/channels", "/settings/forges"].some((path) =>
        quoted(path).test(between(text, "SETTINGS_DEVICE_ONLY_PATHS", "]);")),
      ),
    fix: "Upstream made it device-only, which hides the environment picker Channels needs.",
  },
  ...OUR_ROUTES.map((route): Check => ({
    name: `Only the fork's route serves ${route.fullPath}`,
    file: "apps/web/src/routeTree.gen.ts",
    ok: (text) => generatedRoutes(text, route.fullPath).every((name) => name === route.importName),
    fix: `Upstream added its own ${route.fullPath}; move the fork's route to a free path.`,
  })),
];

function routeCollisions(root: string): string[] {
  const found: string[] = [];
  const routes = NodeFS.readdirSync(NodePath.join(root, "apps/web/src/routes"));
  const ours = new Set(OUR_ROUTES.map(({ file }) => `${file}.tsx`));
  for (const file of routes) {
    if (ours.has(file)) continue;
    if (/(^|\.)inbox(\.|$)|settings\.(channels|forges)/.test(file)) {
      found.push(
        `apps/web/src/routes/${file} also claims /inbox, /settings/channels, or /settings/forges`,
      );
    }
  }
  const output = NodeChildProcess.spawnSync(
    "git",
    ["grep", "-l", "/api/fork", "--", "apps/server/src", ":!apps/server/src/fork"],
    { cwd: root, encoding: "utf8" },
  );
  for (const file of output.stdout.split("\n").filter(Boolean)) {
    found.push(`${file} mentions /api/fork outside apps/server/src/fork`);
  }
  return found;
}

function runChecks(
  root: string,
  title: string,
  checks: ReadonlyArray<Check>,
  log: (line: string) => void,
): number {
  let failures = 0;
  log(`\n${title}`);
  for (const check of checks) {
    let text: string | null = null;
    try {
      text = NodeFS.readFileSync(NodePath.join(root, check.file), "utf8");
    } catch {
      text = null;
    }
    let ok = false;
    try {
      ok = text !== null && check.ok(text);
    } catch {
      ok = false;
    }
    log(`  ${ok ? "ok  " : "FAIL"} ${check.name}`);
    if (!ok) {
      failures += 1;
      log(`       ${text === null ? "missing file" : "in"} ${check.file}\n       ${check.fix}`);
    }
  }
  return failures;
}

function gitRefExists(root: string, ref: string): boolean {
  return (
    NodeChildProcess.spawnSync("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
      cwd: root,
      encoding: "utf8",
    }).status === 0
  );
}

/** Runs every check against `root`; returns the number of problems. */
export function runSeamCheck(
  root: string,
  args: ReadonlyArray<string>,
  log: (line: string) => void = console.log,
): number {
  let failures = runChecks(root, "Seams", seams, log);
  failures += runChecks(root, "Upstream symbols the fork uses", symbols, log);
  failures += runChecks(root, "Paths the fork claims", claims, log);
  const collisions = routeCollisions(root);
  for (const collision of collisions) log(`  FAIL ${collision}`);
  failures += collisions.length;

  const flag = (name: string) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : (args[index + 1] ?? "");
  };
  const since = flag("--since");
  const to = flag("--to");
  if (since !== undefined || to !== undefined) {
    if (!since || !to) {
      log("\nFAIL Pass both --since <old upstream tag> and --to <new upstream tag>.");
      failures += 1;
    } else {
      const missing = [since, to].filter((ref) => !gitRefExists(root, ref));
      if (missing.length > 0) {
        log(`\nFAIL Unknown git ref: ${missing.join(", ")}.`);
        failures += 1;
      } else {
        const result = NodeChildProcess.spawnSync(
          "git",
          ["log", "--oneline", `${since}..${to}`, "--", ...SEAM_FILES],
          { cwd: root, encoding: "utf8" },
        );
        if (result.status !== 0) {
          log(`\nFAIL git log ${since}..${to} failed: ${result.stderr.trim()}`);
          failures += 1;
        } else {
          log(`\nUpstream changes to seam files in ${since}..${to}:`);
          log(result.stdout.trim() || "  none");
        }
      }
    }
  }
  log(failures === 0 ? "\nAll inbox seams are in place." : `\n${failures} problem(s).`);
  return failures;
}

async function regenerateRouteTree(root: string) {
  const webRequire = NodeModule.createRequire(NodePath.join(root, "apps/web/package.json"));
  const pluginRequire = NodeModule.createRequire(
    webRequire.resolve("@tanstack/router-plugin/package.json"),
  );
  const generator = (await import(
    NodeURL.pathToFileURL(pluginRequire.resolve("@tanstack/router-generator")).href
  )) as {
    getConfig: (input: object, root: string) => { readonly generatedRouteTree: string };
    Generator: new (input: { config: object; root: string }) => { run: () => Promise<void> };
  };
  const webRoot = NodePath.join(root, "apps/web");
  // Same options as the tanstackRouter plugin in apps/web/vite.config.ts.
  const config = generator.getConfig({ autoCodeSplitting: true }, webRoot);
  await new generator.Generator({ config, root: webRoot }).run();
  console.log(`Regenerated ${NodePath.relative(root, config.generatedRouteTree)}.`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "regen-route-tree") return regenerateRouteTree(repoRoot);
  process.exitCode = runSeamCheck(repoRoot, args) === 0 ? 0 : 1;
}

if (import.meta.main) await main();
