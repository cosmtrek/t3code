import { serverEnvironment } from "../../state/server";
import { useForgeDescriptorSync } from "../forges/useForgeDescriptorSync";
import {
  DndContext,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  useSensor,
  useSensors,
  type AutoScrollOptions,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useAtomValue } from "@effect/atom-react";
import {
  scopeThreadRef,
  scopedProjectKey,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  AuthOrchestrationOperateScope,
  ThreadId,
  type EnvironmentId,
  type ScopedProjectRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  botAttention,
  botRowStatus,
  filterBotSidebarThreads,
  mergeBotListings,
  resolveBotShortcuts,
  type BotRowStatus,
  type BotShortcut,
  type BotSummary,
  type ReorderBotsInput,
} from "@t3tools/fork-client/bots";
import { botMessagePreview } from "@t3tools/fork-client/text";
import { replaceThreadLinks, threadLinkCandidates } from "@t3tools/shared/threadLinks";
import { Link, useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import {
  ArrowUpRightIcon,
  BotMessageSquareIcon,
  ChevronDownIcon,
  MessagesSquareIcon,
  PauseIcon,
  PlusIcon,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { EnvironmentMachineIcon } from "../../components/EnvironmentMachineIcon";
import { ThreadContextChip } from "../../components/ThreadContextChip";
import { ThreadHoverCard } from "../../components/ThreadHoverCard";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { BotAvatar } from "../bot/BotAvatar";
import { getTriggerDisplayModelName } from "../../components/chat/providerIconUtils";
import {
  PreviewCard,
  PreviewCardPopup,
  PreviewCardTrigger,
} from "../../components/ui/preview-card";
import {
  brandProviderInstanceEntries,
  deriveProviderInstanceEntries,
  shouldShowInstanceBadge,
} from "../../providerInstances";
import { useEnvironmentMachines, useEnvironmentProviders } from "../../state/environments";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { useSidebar } from "../../components/ui/sidebar";
import { toastManager } from "../../components/ui/toast";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { buildThreadRouteParams, isThreadRoutePathname } from "../../threadRoutes";
import { resolveForkThreadStatus, type ForkThreadStatus } from "../threadStatus";
import { cn } from "../../lib/utils";
import { useQuietThreadShells } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { useEnvironmentsWithScope } from "../../state/session";
import { CreateBotDialog, rememberBot } from "../bot/BotsPage";
import { forkRequest } from "../forkApiAccess";
import { SIDEBAR_STATUS, StatusLabel } from "../inbox/followUpStatus";
import { NEEDS_YOU_STATUSES, agoLabel, lastMessageLine, minuteToMs } from "../inbox/inboxView";
import { useInboxOverviews } from "../inbox/useInboxOverviews";
import { CHANNEL_STATUS_LABELS, UnreadCount } from "../presentation";
import { refreshBotListing, useBotListings } from "../bot/botListings";
import {
  attentionItems,
  erroredInboxChannels,
  SIDEBAR_INBOX_ROWS,
  type AttentionItem,
  type ErroredInboxChannel,
} from "./sidebarAttention";

export interface EnvironmentBots {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly bots: ReadonlyArray<BotSummary>;
}

/**
 * Each connected environment's bots (one without bots, another build, is left out), and the
 * sidebar's threads without the bots' own threads: each bot's row stands for its thread.
 */
export function useBotSidebar(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  isSearching: boolean,
): {
  readonly botListings: ReadonlyArray<EnvironmentBots>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
} {
  useForgeDescriptorSync();
  const botListings = useBotListings();
  const nowMs = minuteToMs(useNowMinute());
  return {
    botListings,
    threads: filterBotSidebarThreads(threads, botListings, { isSearching, nowMs }),
  };
}

type GroupDot = "attention" | "failed" | "unread" | "working";

/** Chat unread uses `primary`; `success` is reserved for completed/ready work. */
const GROUP_DOT_CLASS_NAME: Record<GroupDot, string> = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-primary",
  working: "bg-info",
};

const GROUP_DOT_LABEL: Record<GroupDot, string> = {
  attention: ", needs you",
  failed: ", failed",
  unread: ", unread",
  working: ", working",
};

const DOT_ORDER: ReadonlyArray<GroupDot> = ["attention", "failed", "unread", "working"];

const BOTS_COLLAPSED_KEY = "t3code:fork-sidebar-bots-collapsed";
const BOT_SHORTCUTS_EXPANDED_PREFIX = "t3code:fork-sidebar-bot-shortcuts-expanded";
const INBOX_COLLAPSED_KEY = "t3code:fork-sidebar-inbox-collapsed";
const GROUP_PANEL_CLASS = "flex flex-col rounded-lg bg-sidebar-control-surface p-0.5";
const BOT_DRAG_DISTANCE = 6;
const BOT_AUTO_SCROLL: AutoScrollOptions = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };
const BOT_DRAG_MODIFIERS = [restrictToVerticalAxis, restrictToFirstScrollableAncestor];

/**
 * Bots and the inbox's waiting conversations, pinned above the projects. Both belong to an
 * environment, so a project scope narrows them to its projects' environments.
 */
export function ForkSidebarGroups({
  bots,
  projectScope,
}: {
  readonly bots: ReadonlyArray<EnvironmentBots>;
  readonly projectScope: ReadonlyArray<{
    readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
  }>;
}) {
  const refs = projectScope.flatMap((project) => project.memberProjectRefs);
  const environments = new Set(refs.map((ref) => ref.environmentId));
  const inScope = (environmentId: EnvironmentId) =>
    projectScope.length === 0 || environments.has(environmentId);
  const allowedProjectKeys =
    projectScope.length === 0 ? undefined : new Set(refs.map(scopedProjectKey));
  const shownBots = bots.filter((listing) => inScope(listing.environmentId));
  return (
    <ul role="presentation" className="mb-2 flex flex-col">
      {shownBots.length > 0 ? (
        <BotsGroup
          listings={shownBots}
          allowedProjectKeys={allowedProjectKeys}
          // Positions are one order across every environment; reordering a subset would
          // renumber it over the hidden bots' slots.
          scoped={bots.some(
            (listing) => listing.bots.length > 0 && !inScope(listing.environmentId),
          )}
        />
      ) : null}
      <InboxGroup inScope={inScope} />
    </ul>
  );
}

/** The group's rows on a raised panel, so the threads below do not read as part of it. */
function GroupPanel({ children }: { readonly children: ReactNode }) {
  return (
    <li className="mt-0.5 list-none">
      <ul role="presentation" className={GROUP_PANEL_CLASS}>
        {children}
      </ul>
    </li>
  );
}

function useCloseMobileSidebar() {
  const { isMobile, setOpenMobile } = useSidebar();
  return () => {
    if (isMobile) setOpenMobile(false);
  };
}

function GroupHeader({
  icon,
  label,
  collapsed,
  dot,
  count,
  onToggle,
  action,
  forceExpanded,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly collapsed: boolean;
  /** While collapsed, the most pressing hidden status and how many rows are hidden. */
  readonly dot: GroupDot | null;
  readonly count: number;
  readonly onToggle: () => void;
  readonly action?: ReactNode;
  readonly forceExpanded?: boolean;
}) {
  return (
    <li className="group/fork-group relative mt-2 flex list-none items-center first:mt-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        aria-disabled={forceExpanded || undefined}
        className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex size-4 shrink-0 items-center justify-center text-sidebar-foreground/90 [&_svg]:size-4">
          {icon}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90">
          {label}
        </span>
        {collapsed && dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", GROUP_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{GROUP_DOT_LABEL[dot]}</span>
          </span>
        ) : null}
        {collapsed && count > 0 ? (
          <span
            className={cn(
              "shrink-0 text-xs tabular-nums text-sidebar-muted-foreground",
              action &&
                "group-hover/fork-group:invisible group-focus-within/fork-group:invisible pointer-coarse:invisible",
            )}
          >
            {count}
          </span>
        ) : null}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
      <span className="absolute inset-y-0 right-6 flex items-center opacity-0 group-focus-within/fork-group:opacity-100 group-hover/fork-group:opacity-100 pointer-coarse:opacity-100">
        {action}
      </span>
    </li>
  );
}

/** A two-line row lined up with folder rows: name and one status, then a preview. */
function GroupRow({
  title,
  status,
  preview,
  active = false,
  onClick,
  botStatus,
  empty = false,
  error = false,
  provider,
  avatar,
  hoverCard,
  sortable,
  secondaryAction,
  shortcutActive,
  children,
}: {
  readonly botStatus?: BotRowStatus<string>;
  readonly empty?: boolean;
  readonly error?: boolean;
  readonly provider?: ReactNode;
  readonly avatar?: ReactNode;
  readonly hoverCard?: ReactNode;
  readonly title: string;
  readonly status: ReactNode;
  readonly preview: ReactNode;
  readonly active?: boolean;
  readonly onClick: () => void;
  readonly sortable?: ReturnType<typeof useSortable> | undefined;
  readonly secondaryAction?: ReactNode;
  readonly shortcutActive?: boolean;
  readonly children?: ReactNode;
}) {
  const id = useId();
  const showPreview = botStatus || (preview !== "" && preview !== null);
  const rowLayout = "relative flex w-full flex-col justify-center px-2.5 py-1.5 ps-9";
  const content = (
    <>
      {avatar ? <span className="absolute start-1 top-1.5 flex">{avatar}</span> : null}
      <span className="flex h-6 min-w-0 items-center gap-2.5">
        <span className="flex min-w-0 flex-1 items-center gap-1">
          <span
            id={id + "-title"}
            className={cn(
              "min-w-0 truncate text-sm font-medium",
              botStatus?.kind === "working" ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {title}
          </span>
          {secondaryAction}
        </span>
        <span
          id={id + "-status"}
          className="flex shrink-0 items-center tabular-nums text-xs text-secondary-label"
        >
          {status}
        </span>
      </span>
      {showPreview ? (
        <span className="mt-0.5 flex w-full min-w-0 items-center gap-2 text-xs">
          <span
            id={id + "-preview"}
            className={cn(
              "min-w-0 flex-1 truncate",
              empty
                ? "text-secondary-label italic"
                : error
                  ? "text-error-foreground"
                  : botStatus?.kind === "question" || botStatus?.kind === "unread"
                    ? "text-foreground/85"
                    : "text-secondary-label",
            )}
          >
            {preview}
          </span>
          {provider}
        </span>
      ) : null}
    </>
  );
  const row = (
    <button
      ref={sortable?.setActivatorNodeRef}
      {...sortable?.attributes}
      {...sortable?.listeners}
      type="button"
      aria-current={active ? "page" : undefined}
      aria-labelledby={
        secondaryAction
          ? `${id}-title ${id}-status ${showPreview ? id + "-preview" : ""}`
          : undefined
      }
      onClick={onClick}
      className={cn(
        "group/sidebar-row cursor-pointer rounded-md text-left outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        secondaryAction ? "absolute inset-0" : rowLayout,
        botStatus?.kind === "paused" && "opacity-60",
        active
          ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
          : "text-sidebar-foreground hover:bg-sidebar-row-hover",
      )}
    >
      {secondaryAction ? null : content}
    </button>
  );
  return (
    <li
      ref={sortable?.setNodeRef}
      className={cn(
        "list-none",
        sortable?.isDragging && "relative z-10 bg-sidebar-control-surface",
      )}
      style={
        sortable
          ? {
              transform: CSS.Translate.toString(sortable.transform),
              transition: sortable.transition,
            }
          : undefined
      }
    >
      <div className="relative">
        {hoverCard ? (
          <PreviewCard>
            <PreviewCardTrigger render={row} />
            <PreviewCardPopup side="right" align="start" sideOffset={4}>
              <div className="px-2 py-1">{hoverCard}</div>
            </PreviewCardPopup>
          </PreviewCard>
        ) : (
          row
        )}
        {secondaryAction ? (
          <div
            className={cn(
              rowLayout,
              "pointer-events-none select-none",
              botStatus?.kind === "paused" && "opacity-60",
            )}
          >
            {content}
          </div>
        ) : null}
        {children ? (
          <span
            aria-hidden
            className={cn(
              "pointer-events-none absolute start-4 top-7.5 bottom-0 w-px bg-sidebar-foreground",
              shortcutActive ? "opacity-40" : "opacity-20",
            )}
          />
        ) : null}
      </div>
      {children}
    </li>
  );
}

const BOT_PREVIEW_THREAD_LIMIT = 5;

function botPreviewThreadPriority(status: ForkThreadStatus | null) {
  if (status !== null && NEEDS_YOU_STATUSES.has(status)) return 0;
  return status === "working" || status === "preparing" ? 1 : 2;
}

type PreviewThreadLinks = NonNullable<BotSummary["lastMessage"]>["threadLinks"];

const botPreviewThreadsAtom = Atom.family((key: string) => {
  const split = key.indexOf("\n");
  const environmentId = key.slice(0, split) as EnvironmentId;
  const { text, threadLinks } = JSON.parse(key.slice(split + 1)) as {
    text: string;
    threadLinks?: PreviewThreadLinks;
  };
  const links: Array<{ candidates: ReadonlyArray<ScopedThreadRef>; label: string | undefined }> =
    [];
  if (threadLinks) {
    for (const link of threadLinks) {
      links.push({ candidates: threadLinkCandidates(link, environmentId), label: link.label });
    }
  } else {
    replaceThreadLinks(text, (link, label) => {
      links.push({ candidates: threadLinkCandidates(link, environmentId), label: label?.trim() });
      return undefined;
    });
  }

  return Atom.make((get) => {
    const rows = new Map<
      string,
      {
        ref: ScopedThreadRef;
        title: string | undefined;
        projectId: EnvironmentThreadShell["projectId"] | null;
        status: ForkThreadStatus | null;
      }
    >();
    for (const { candidates, label } of links) {
      let ref = candidates[0]!;
      let shell: EnvironmentThreadShell | null = null;
      for (const candidate of candidates) {
        shell = get(environmentThreadShells.quietThreadShellAtom(candidate));
        if (shell === null) continue;
        ref = candidate;
        break;
      }
      const key = threadKey(ref);
      const previous = rows.get(key);
      if (!previous?.title) {
        rows.set(key, {
          ref,
          title: shell?.title.trim() || label,
          projectId: shell?.projectId ?? null,
          status: shell === null ? null : resolveForkThreadStatus(shell),
        });
      }
    }
    return [...rows.values()].sort(
      (a, b) => botPreviewThreadPriority(a.status) - botPreviewThreadPriority(b.status),
    );
  });
});

function BotPreviewThreads({
  message,
  environmentId,
  allowedProjectKeys,
}: {
  message: NonNullable<BotSummary["lastMessage"]>;
  environmentId: EnvironmentId;
  allowedProjectKeys: ReadonlySet<string> | undefined;
}) {
  const { text, threadLinks } = message;
  const key = `${environmentId}\n${JSON.stringify(threadLinks ? { text: "", threadLinks } : { text })}`;
  const links = useAtomValue(botPreviewThreadsAtom(key));
  const rows =
    allowedProjectKeys === undefined
      ? links
      : links.filter(
          ({ ref, projectId }) =>
            projectId !== null &&
            allowedProjectKeys.has(
              scopedProjectKey({ environmentId: ref.environmentId, projectId }),
            ),
        );
  if (rows.length === 0) return null;

  return (
    <ul className="mb-2 grid gap-1">
      {rows.slice(0, BOT_PREVIEW_THREAD_LIMIT).map(({ ref, title, projectId, status }) => (
        <li key={threadKey(ref)} className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1">
            <ThreadContextChip
              record={{ ...ref, title: title || "Thread" }}
              projectId={projectId}
            />
          </div>
          {status !== null && status !== "ready" ? (
            <StatusLabel {...SIDEBAR_STATUS[status]} />
          ) : null}
        </li>
      ))}
      {rows.length > BOT_PREVIEW_THREAD_LIMIT ? (
        <li>+{rows.length - BOT_PREVIEW_THREAD_LIMIT}</li>
      ) : null}
    </ul>
  );
}

interface BotShortcutRow {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly status: "working" | "failed" | BotShortcut["request"];
  readonly active: boolean;
}

function BotShortcutList({
  rows,
  onOpen,
  preview = false,
}: {
  readonly rows: ReadonlyArray<BotShortcutRow>;
  readonly onOpen: () => void;
  readonly preview?: boolean;
}) {
  const activeGroup = rows.some((row) => row.active);
  return (
    <ul className={cn("min-w-0", preview ? "-mx-2 mt-1" : "mb-1")}>
      {rows.map(({ ref, title, status, active }, index) => (
        <li key={threadKey(ref)} className={preview ? undefined : "relative ps-7"}>
          {preview ? null : (
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-y-0 start-4 w-3 text-sidebar-foreground",
                activeGroup ? "opacity-40" : "opacity-20",
              )}
            >
              {index < rows.length - 1 ? (
                <span className="absolute inset-y-0 start-0 w-px bg-current" />
              ) : null}
              <span className="absolute start-0 top-0 h-1/2 w-full rounded-es border-s border-b border-current" />
            </span>
          )}
          <Link
            to="/$environmentId/$threadId"
            params={buildThreadRouteParams(ref)}
            activeOptions={{ exact: true }}
            onClick={onOpen}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-xs text-sidebar-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              active
                ? "bg-sidebar-row-active light:ring-1 light:ring-inset light:ring-sidebar-border/70"
                : "hover:bg-sidebar-row-hover",
            )}
          >
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                status === "working" && "text-muted-foreground",
              )}
            >
              {title}
            </span>
            {status ? <StatusLabel {...SIDEBAR_STATUS[status]} /> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function BotRow({
  id,
  canReorder,
  listing,
  bot,
  statusWithShortcuts,
  workBlocked,
  now,
  active,
  onClick,
  shortcuts,
  hasBlockedOutsideScope,
  allowedProjectKeys,
  onOpenThread,
}: {
  readonly id: string;
  readonly canReorder: boolean;
  readonly listing: EnvironmentBots;
  readonly bot: BotSummary;
  readonly statusWithShortcuts: BotRowStatus<Exclude<ForkThreadStatus, "ready">>;
  readonly workBlocked: ReturnType<typeof blockedStatus>;
  readonly now: number;
  readonly active: boolean;
  readonly onClick: () => void;
  readonly shortcuts: ReadonlyArray<BotShortcutRow>;
  readonly hasBlockedOutsideScope: boolean;
  readonly allowedProjectKeys: ReadonlySet<string> | undefined;
  readonly onOpenThread: () => void;
}) {
  const sortable = useSortable({ id, disabled: !canReorder });
  const [preferredExpanded, setPreferredExpanded] = useLocalStorage(
    `${BOT_SHORTCUTS_EXPANDED_PREFIX}:${id}`,
    false,
    Schema.Boolean,
  );
  const revealShortcuts = shortcuts.some((shortcut) => shortcut.active);
  const expanded = revealShortcuts || preferredExpanded;
  const status = expanded ? botRowStatus(bot, workBlocked) : statusWithShortcuts;
  const providers = useEnvironmentProviders();
  const machines = useEnvironmentMachines();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(listing.environmentId));
  const derived = deriveProviderInstanceEntries(providers.get(listing.environmentId) ?? []);
  const entries = settings ? brandProviderInstanceEntries(derived, settings) : derived;
  const entry = entries.find((candidate) => candidate.instanceId === bot.modelSelection.instanceId);
  const badge = entry !== undefined && shouldShowInstanceBadge(entry, entries);
  const model = entry?.models.find((candidate) => candidate.slug === bot.modelSelection.model);
  const modelLabel = model
    ? getTriggerDisplayModelName(model, entry?.driverKind)
    : bot.modelSelection.model;
  const message = bot.lastMessage;
  const preview = botMessagePreview(message);
  return (
    <GroupRow
      title={bot.name}
      avatar={<BotAvatar name={bot.name} />}
      status={<BotStatus status={status} now={now} />}
      botStatus={status}
      empty={message === null}
      error={message?.role === "error"}
      preview={preview}
      active={active}
      onClick={onClick}
      sortable={canReorder ? sortable : undefined}
      secondaryAction={
        shortcuts.length > 0 ? (
          <button
            type="button"
            aria-label={`${bot.name} shortcuts (${shortcuts.length})`}
            aria-expanded={expanded}
            aria-disabled={revealShortcuts || undefined}
            onClick={() => {
              if (!revealShortcuts) setPreferredExpanded((value) => !value);
            }}
            className="pointer-events-auto relative z-10 flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 text-2xs text-secondary-label tabular-nums outline-none hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span aria-hidden>{shortcuts.length}</span>
            <ChevronDownIcon aria-hidden className={cn("size-3", !expanded && "-rotate-90")} />
          </button>
        ) : null
      }
      provider={
        entry ? (
          <ProviderInstanceIcon
            {...entry}
            showBadge={badge}
            size="compact"
            iconClassName="opacity-60"
          />
        ) : null
      }
      hoverCard={
        <ThreadHoverCard
          title={bot.name}
          footer={
            message || shortcuts.length > 0 || hasBlockedOutsideScope ? (
              <div className="border-t border-border/60 pt-2 text-xs text-muted-foreground">
                {shortcuts.length === 0 && message ? (
                  <BotPreviewThreads
                    message={message}
                    environmentId={listing.environmentId}
                    allowedProjectKeys={allowedProjectKeys}
                  />
                ) : null}
                {message ? (
                  <>
                    <p className="line-clamp-3 whitespace-pre-wrap wrap-break-word">{preview}</p>
                    <div className="mt-1">{agoLabel(message.createdAt, now)}</div>
                  </>
                ) : null}
                {shortcuts.length > 0 ? (
                  <BotShortcutList
                    rows={shortcuts.slice(0, BOT_PREVIEW_THREAD_LIMIT)}
                    onOpen={onOpenThread}
                    preview
                  />
                ) : null}
                {hasBlockedOutsideScope ? (
                  <p className="mt-1 truncate text-warning-foreground">
                    Waiting in another project
                  </p>
                ) : null}
              </div>
            ) : null
          }
        >
          <div className="flex min-w-0 items-start gap-2">
            <EnvironmentMachineIcon
              kind={machines.get(listing.environmentId) ?? "server"}
              className="size-3 h-lh shrink-0 stroke-muted-foreground"
            />
            <span className="min-w-0 wrap-break-word">{listing.label}</span>
          </div>
          <div className="flex min-w-0 items-center gap-2">
            {entry ? (
              <ProviderInstanceIcon
                {...entry}
                showBadge={badge && entry.accentColor !== undefined}
                badgeContent="none"
                badgeClassName="h-2 min-w-2 px-0"
                iconClassName="size-3 shrink-0 opacity-60"
              />
            ) : null}
            <span className="min-w-0 wrap-break-word">
              {badge && entry ? `${modelLabel} · ${entry.displayName}` : modelLabel}
            </span>
          </div>
          {status.kind !== "none" && status.kind !== "age" ? (
            <div className="flex items-center">
              {status.kind === "unread" ? (
                <UnreadCount count={status.count} showLabel />
              ) : (
                <BotStatus status={status} now={now} />
              )}
            </div>
          ) : null}
        </ThreadHoverCard>
      }
      shortcutActive={revealShortcuts}
    >
      {expanded && shortcuts.length > 0 ? (
        <BotShortcutList rows={shortcuts} onOpen={onOpenThread} />
      ) : null}
    </GroupRow>
  );
}

function BotsGroup({
  listings,
  scoped,
  allowedProjectKeys,
}: {
  readonly listings: ReadonlyArray<EnvironmentBots>;
  readonly scoped: boolean;
  readonly allowedProjectKeys: ReadonlySet<string> | undefined;
}) {
  const navigate = useNavigate();
  const closeMobile = useCloseMobileSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  const search = useSearch({ strict: false }) as { environmentId?: string; botId?: string };
  const now = minuteToMs(useNowMinute());
  const [preferredCollapsed, setPreferredCollapsed] = useLocalStorage(
    BOTS_COLLAPSED_KEY,
    false,
    Schema.Boolean,
  );
  const [creatingIn, setCreatingIn] = useState<EnvironmentId | null>(null);
  const [pendingOrder, setPendingOrder] = useState<ReadonlyMap<string, number> | null>(null);
  const allowedEnvironments = useEnvironmentsWithScope(listings, AuthOrchestrationOperateScope);
  const shells = useQuietThreadShells();
  const shellsByKey = new Map(shells.map((shell) => [`${shell.environmentId}:${shell.id}`, shell]));
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: BOT_DRAG_DISTANCE } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: BOT_DRAG_DISTANCE } }),
  );
  const rows = mergeBotListings(listings).map(({ listing, bot }) => {
    const { environmentId } = listing;
    const { shortcuts, hasBlockedOutsideScope } = resolveBotShortcuts(
      bot,
      environmentId,
      shellsByKey,
      { nowMs: now, ...(allowedProjectKeys === undefined ? {} : { allowedProjectKeys }) },
    );
    const workThread =
      bot.workThreadId === null
        ? undefined
        : shellsByKey.get(`${environmentId}:${bot.workThreadId}`);
    const workBlocked = blockedStatus(workThread ? resolveForkThreadStatus(workThread) : null);
    return {
      id: `${environmentId}:${bot.id}`,
      listing,
      bot,
      workBlocked,
      status: botRowStatus(bot, workBlocked, shortcuts),
      shortcuts: shortcuts.map(({ threadId, status, request }) => {
        const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
        return {
          ref,
          title: shellsByKey.get(scopedThreadKey(ref))?.title || "Untitled thread",
          status: status === "attention" ? request : status === "idle" ? undefined : status,
          active: isThreadRoutePathname(pathname, ref),
        };
      }),
      hasBlockedOutsideScope,
    };
  });
  const revealBots = rows.some(({ shortcuts }) => shortcuts.some((shortcut) => shortcut.active));
  const collapsed = preferredCollapsed && !revealBots;
  if (pendingOrder) {
    rows.sort(
      (left, right) =>
        (pendingOrder.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
        (pendingOrder.get(right.id) ?? Number.MAX_SAFE_INTEGER),
    );
  }
  const canReorder =
    rows.length > 1 &&
    pendingOrder === null &&
    !scoped &&
    listings.every(
      ({ environmentId, bots }) => bots.length === 0 || allowedEnvironments.has(environmentId),
    );

  const reorder = async ({ active, over }: DragEndEvent) => {
    if (!canReorder || over === null || active.id === over.id) return;
    const from = rows.findIndex(({ id }) => id === active.id);
    const to = rows.findIndex(({ id }) => id === over.id);
    if (from === -1 || to === -1) return;

    const order = arrayMove(rows, from, to);
    const positions = new Map<EnvironmentId, ReorderBotsInput["positions"][number][]>();
    order.forEach(({ listing, bot }, index) => {
      const environmentPositions = positions.get(listing.environmentId) ?? [];
      environmentPositions.push({ botId: bot.id, index });
      positions.set(listing.environmentId, environmentPositions);
    });
    setPendingOrder(new Map(order.map(({ id }, index) => [id, index])));
    const results = await Promise.allSettled(
      Array.from(positions, ([environmentId, positions]) =>
        forkRequest(environmentId, "/bots/reorder", {
          method: "POST",
          body: { positions } satisfies ReorderBotsInput,
        }),
      ),
    );
    if (results.some((result) => result.status === "rejected")) {
      toastManager.add({ type: "error", title: "Could not reorder bots" });
    }
    await Promise.all(Array.from(positions.keys(), refreshBotListing));
    setPendingOrder(null);
  };
  const open = (environmentId: EnvironmentId | undefined, botId: string | undefined) => {
    closeMobile();
    if (environmentId && botId) rememberBot(environmentId, botId);
    void navigate({
      to: "/bots",
      search: environmentId && botId ? { environmentId, botId } : {},
    });
  };
  const newBot =
    listings.length === 1 ? (
      <Button
        size="icon-xs"
        variant="ghost-muted"
        aria-label="New bot"
        onClick={() => setCreatingIn(listings[0]!.environmentId)}
      >
        <PlusIcon aria-hidden />
      </Button>
    ) : (
      <Menu>
        <MenuTrigger render={<Button size="icon-xs" variant="ghost-muted" aria-label="New bot" />}>
          <PlusIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end">
          {listings.map((listing) => (
            <MenuItem
              key={listing.environmentId}
              onClick={() => setCreatingIn(listing.environmentId)}
            >
              New bot on {listing.label}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    );

  return (
    <>
      <GroupHeader
        icon={<BotMessageSquareIcon />}
        label="Bots"
        collapsed={collapsed}
        dot={mostPressing(rows.map(({ status }) => botAttention(status)))}
        count={rows.length}
        forceExpanded={revealBots}
        onToggle={() => {
          if (!revealBots) setPreferredCollapsed((value) => !value);
        }}
        action={newBot}
      />
      {collapsed ? null : (
        <li className="mt-0.5 list-none">
          <DndContext
            sensors={sensors}
            modifiers={BOT_DRAG_MODIFIERS}
            autoScroll={BOT_AUTO_SCROLL}
            collisionDetection={pointerWithin}
            onDragEnd={(event) => void reorder(event)}
            accessibility={{ screenReaderInstructions: { draggable: "Drag to reorder this bot." } }}
          >
            <SortableContext
              items={rows.map(({ id }) => id)}
              strategy={verticalListSortingStrategy}
            >
              <ul role="presentation" className={GROUP_PANEL_CLASS}>
                {rows.map(
                  ({
                    id,
                    listing,
                    bot,
                    status,
                    workBlocked,
                    shortcuts,
                    hasBlockedOutsideScope,
                  }) => (
                    <BotRow
                      key={id}
                      id={id}
                      canReorder={canReorder}
                      listing={listing}
                      bot={bot}
                      statusWithShortcuts={status}
                      workBlocked={workBlocked}
                      shortcuts={shortcuts}
                      hasBlockedOutsideScope={hasBlockedOutsideScope}
                      allowedProjectKeys={allowedProjectKeys}
                      onOpenThread={closeMobile}
                      now={now}
                      active={
                        pathname === "/bots" &&
                        search.environmentId === listing.environmentId &&
                        search.botId === bot.id
                      }
                      onClick={() => open(listing.environmentId, bot.id)}
                    />
                  ),
                )}
              </ul>
            </SortableContext>
          </DndContext>
        </li>
      )}
      {creatingIn === null ? null : (
        <CreateBotDialog
          environmentId={creatingIn}
          onClose={() => setCreatingIn(null)}
          onCreated={(botId) => {
            const environmentId = creatingIn;
            setCreatingIn(null);
            open(environmentId, botId);
          }}
        />
      )}
    </>
  );
}

const mostPressing = (dots: ReadonlyArray<GroupDot | null>): GroupDot | null =>
  DOT_ORDER.find((dot) => dots.includes(dot)) ?? null;

/** The work thread's status counts only when it waits on the user: the row stands for it. */
const blockedStatus = (thread: ForkThreadStatus | null) =>
  thread !== null && thread !== "ready" && NEEDS_YOU_STATUSES.has(thread) ? thread : null;

function BotStatus({
  status,
  now,
}: {
  readonly status: BotRowStatus<Exclude<ForkThreadStatus, "ready">>;
  readonly now: number;
}) {
  switch (status.kind) {
    case "question":
      return <StatusLabel {...SIDEBAR_STATUS.input} />;
    case "blocked":
      return (
        <StatusLabel
          {...SIDEBAR_STATUS[status.status]}
          label={
            status.status === "approval" || status.status === "input"
              ? "Needs you"
              : SIDEBAR_STATUS[status.status].label
          }
        />
      );
    case "unread":
      return <UnreadCount count={status.count} />;
    case "working":
      return <StatusLabel {...SIDEBAR_STATUS.working} />;
    case "paused":
      return <StatusLabel icon={PauseIcon} label="Paused" className="text-muted-foreground" />;
    case "age":
      return <span>{agoLabel(status.at, now)}</span>;
    case "none":
      return null;
  }
}

function channelErrorLabel(channel: ErroredInboxChannel, includeName: boolean): string {
  const status =
    channel.status === "online" ? "Channel error" : CHANNEL_STATUS_LABELS[channel.status];
  return includeName ? `${channel.name} · ${status}` : status;
}

function InboxGroup({ inScope }: { readonly inScope: (environmentId: EnvironmentId) => boolean }) {
  const navigate = useNavigate();
  const closeMobile = useCloseMobileSidebar();
  const inboxes = useInboxOverviews().filter((inbox) => inScope(inbox.environmentId));
  const shells = useQuietThreadShells();
  const now = minuteToMs(useNowMinute());
  const [collapsed, setCollapsed] = useLocalStorage(INBOX_COLLAPSED_KEY, false, Schema.Boolean);
  if (inboxes.length === 0) return null;
  const threadStatuses = new Map(
    shells.map((shell) => [`${shell.environmentId}:${shell.id}`, resolveForkThreadStatus(shell)]),
  );
  const items = attentionItems(inboxes, threadStatuses);
  const errored = erroredInboxChannels(inboxes);
  const totalChannels = inboxes.reduce((sum, inbox) => sum + inbox.channels.length, 0);
  const hasBlockedFollowUp = items.some((item) => item.followUpState !== null);
  const inboxDot = mostPressing([
    hasBlockedFollowUp ? "attention" : null,
    errored.length > 0 ? "failed" : null,
    items.length > 0 ? "unread" : null,
  ]);
  const shown = items.slice(0, SIDEBAR_INBOX_ROWS);
  const more = items.length - shown.length;
  const open = (item: AttentionItem | null) => {
    closeMobile();
    void navigate({
      to: "/inbox",
      search: item
        ? {
            environmentId: item.environmentId,
            channelId: item.channelId,
            conversationId: item.conversation.id,
          }
        : {},
    });
  };
  const openChannel = (channel: ErroredInboxChannel) => {
    closeMobile();
    void navigate({
      to: "/inbox",
      search: { environmentId: channel.environmentId, channelId: channel.channelId },
    });
  };

  return (
    <>
      <GroupHeader
        icon={<MessagesSquareIcon />}
        label="Inbox"
        collapsed={collapsed}
        dot={inboxDot}
        count={items.length}
        action={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Open Inbox"
            onClick={() => open(null)}
          >
            <ArrowUpRightIcon aria-hidden />
          </Button>
        }
        onToggle={() => setCollapsed((value) => !value)}
      />
      {collapsed ? null : (
        <GroupPanel>
          {shown.map((item) => (
            <GroupRow
              key={`${item.environmentId}:${item.channelId}:${item.conversation.id}`}
              title={item.conversation.name}
              status={
                item.followUpState !== null ? (
                  <StatusLabel {...SIDEBAR_STATUS[item.followUpState]} />
                ) : item.conversation.unread ? (
                  <UnreadCount
                    count={Math.max(item.conversation.unreadCount ?? 1, 1)}
                    muted={item.conversation.muted}
                  />
                ) : (
                  agoLabel(item.conversation.lastActivityAt, now)
                )
              }
              preview={
                item.conversation.mentioned ? (
                  <>
                    <span className="font-medium text-primary">[@you] </span>
                    {lastMessageLine(item.conversation)}
                  </>
                ) : (
                  lastMessageLine(item.conversation)
                )
              }
              onClick={() => open(item)}
            />
          ))}
          {errored.length > 0 ? (
            <li className="list-none">
              <button
                type="button"
                onClick={() => (errored.length === 1 ? openChannel(errored[0]!) : open(null))}
                className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2.5 ps-9 text-left text-xs text-error-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-error" />
                <span className="min-w-0 flex-1 truncate">
                  {errored.length === 1
                    ? channelErrorLabel(errored[0]!, totalChannels > 1)
                    : `${errored.length} channels offline`}
                </span>
              </button>
            </li>
          ) : null}
          {more > 0 || (items.length === 0 && errored.length === 0) ? (
            <li className="list-none">
              <button
                type="button"
                onClick={() => open(null)}
                className="flex h-7 w-full cursor-pointer items-center rounded-md px-2.5 ps-9 text-left text-xs text-secondary-label outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                {more > 0 ? `${more} more` : "All caught up"}
              </button>
            </li>
          ) : null}
        </GroupPanel>
      )}
    </>
  );
}
