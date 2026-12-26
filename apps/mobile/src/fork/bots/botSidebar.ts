import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  botAttention,
  botRowStatus,
  mergeBotListings,
  resolveBotShortcuts,
  type BotAttention,
  type BotShortcut,
} from "@t3tools/fork-client/bots";

import { scopedProjectKey } from "../../lib/scopedEntities";
import type { BotListing } from "./botListings";

export function botSidebarScope(
  listings: ReadonlyArray<BotListing>,
  searching: boolean,
  environmentId: EnvironmentId | null,
  projectRefs:
    | ReadonlyArray<{
        readonly environmentId: EnvironmentId;
        readonly projectId: ProjectId;
      }>
    | undefined,
) {
  return {
    listings: searching
      ? []
      : listings.filter(
          (listing) =>
            listing.bots.length > 0 &&
            (environmentId === null || listing.environmentId === environmentId) &&
            (projectRefs === undefined ||
              projectRefs.some((ref) => ref.environmentId === listing.environmentId)),
        ),
    allowedProjectKeys:
      projectRefs === undefined
        ? undefined
        : new Set(projectRefs.map((ref) => scopedProjectKey(ref.environmentId, ref.projectId))),
  };
}

const ATTENTION_ORDER: ReadonlyArray<BotAttention> = ["attention", "failed", "unread", "working"];

type ShortcutShell =
  Parameters<typeof resolveBotShortcuts>[2] extends ReadonlyMap<string, infer Shell>
    ? Shell
    : never;

export type BotSidebarShortcut<Shell> = {
  readonly shell: Shell;
  readonly status: BotShortcut["status"];
  readonly request: BotShortcut["request"];
  readonly selected: boolean;
};

export function botSidebarState<Shell extends ShortcutShell, Blocked extends string>(input: {
  readonly listings: ReturnType<typeof mergeBotListings<BotListing>>;
  readonly shells: ReadonlyMap<string, Shell>;
  readonly blocked: (shell: Shell) => Blocked | null;
  readonly selectedThreadKey: string | null;
  readonly preferredCollapsed: boolean;
  readonly allowedProjectKeys?: ReadonlySet<string> | undefined;
  readonly nowMs: number;
}) {
  const rows = input.listings.map(({ listing, bot }) => {
    const { environmentId } = listing;
    const workShell =
      bot.workThreadId === null
        ? undefined
        : input.shells.get(`${environmentId}:${bot.workThreadId}`);
    const { shortcuts, hasBlockedOutsideScope, blockedOutsideScopeProjectIds } =
      resolveBotShortcuts(bot, environmentId, input.shells, {
        ...(input.allowedProjectKeys === undefined
          ? {}
          : { allowedProjectKeys: input.allowedProjectKeys }),
        nowMs: input.nowMs,
      });
    const shortcutRows = shortcuts.flatMap((shortcut): BotSidebarShortcut<Shell>[] => {
      const key = `${environmentId}:${shortcut.threadId}`;
      const shell = input.shells.get(key);
      return shell === undefined
        ? []
        : [
            {
              shell,
              status: shortcut.status,
              request: shortcut.request,
              selected: key === input.selectedThreadKey,
            },
          ];
    });
    const workBlocked = workShell === undefined ? null : input.blocked(workShell);
    return {
      listing,
      bot,
      workBlocked,
      status: botRowStatus(bot, workBlocked, shortcuts),
      shortcutRows,
      revealShortcuts: shortcutRows.some((shortcut) => shortcut.selected),
      hasBlockedOutsideScope,
      blockedOutsideScopeProjectIds,
    };
  });
  const revealBots = rows.some((row) => row.revealShortcuts);
  return {
    rows,
    revealBots,
    collapsed: input.preferredCollapsed && !revealBots,
    attention: ATTENTION_ORDER.find((kind) =>
      rows.some(({ status }) => botAttention(status) === kind),
    ),
  };
}
