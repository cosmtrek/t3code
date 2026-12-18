import { useAtomValue } from "@effect/atom-react";
import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName,
  shouldShowInstanceBadge,
} from "@t3tools/client-runtime/state/provider-instance-display";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import {
  botInitial,
  botRowStatus,
  isBotRowExpanded,
  mergeBotListings,
  type BotAttention,
  type BotRowStatus,
  type BotSummary,
} from "@t3tools/fork-client/bots";
import { botMessagePreview } from "@t3tools/fork-client/text";
import { useNavigationState } from "@react-navigation/native";
import { useMessages } from "gt-react-native";
import { Atom } from "effect/reactivity";
import { useMemo, useSyncExternalStore } from "react";
import { Platform, Pressable, StyleSheet, View, type ViewStyle } from "react-native";

import { ProviderInstanceIcon } from "../../components/ProviderIcon";
import { RelativeTime } from "../../components/RelativeTime";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { usePaneRole } from "../../components/ui/Pane";
import { RowPressable } from "../../components/ui/RowPressable";
import { useSelectWorkspaceDetail } from "../../features/layout/workspace/useSelectWorkspaceDetail";
import { STATUS_LABEL_BY_STATUS } from "../../features/threads/thread-list-v2-items";
import {
  THREAD_LIST_V2_ROW_DIVIDERS,
  getThreadListV2RowAppearance,
  selectedThreadRowColors,
} from "../../features/threads/thread-list-v2-row-appearance";
import {
  resolveThreadListV2RowStatus,
  type ThreadListV2Status,
} from "../../features/threads/threadListV2";
import { useThreadListNow } from "../../features/threads/use-thread-list-now";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { MOBILE_SHAPE } from "../../lib/designTokens";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import {
  readForkPreference,
  subscribeForkPreference,
  writeForkPreference,
} from "../forkPreferences";
import type { BotListing } from "./botListings";
import { botSidebarState, type BotSidebarShortcut } from "./botSidebar";

/** The work thread's statuses that wait on the user; any other shows the bot's own status. */
const BLOCKED: ReadonlySet<ThreadListV2Status> = new Set([
  "approval",
  "input",
  "request",
  "failed",
  "limited",
]);

const COLLAPSED_KEY = "botsGroupCollapsed";
const subscribeCollapsed = (listener: () => void) =>
  subscribeForkPreference(COLLAPSED_KEY, listener);
const readCollapsed = () => readForkPreference(COLLAPSED_KEY) === true;

const CARD_RADIUS = Platform.OS === "android" ? MOBILE_SHAPE.group.android : MOBILE_SHAPE.group.ios;
/** Android rows are rounded blocks inside the card; iOS rows run edge to edge with dividers. */
const ROW_RADIUS = Platform.OS === "android" ? 20 : 0;

const DOT_CLASS_NAME = {
  attention: "bg-warning-foreground",
  failed: "bg-danger-foreground",
  unread: "bg-primary",
  working: "bg-adaptive-sky-600-400",
} as const satisfies Record<BotAttention, string>;
const AVATAR_SIZE = 28;
// Uniwind sets rem = 14 (1 spacing unit = 3.5pt): px-3 = 10.5pt, px-4 = 14pt, gap-3 = 10.5pt, py-2 = 7pt, py-2.5 = 8.75pt.
const ROW_PADDING_X = Platform.OS === "android" ? 10.5 : 14;
const ROW_GAP = 10.5;
const SHORTCUT_RAIL_LEFT = ROW_PADDING_X + AVATAR_SIZE / 2;
const SHORTCUT_TEXT_LEFT = ROW_PADDING_X + AVATAR_SIZE + ROW_GAP;
const SHORTCUT_ELBOW_WIDTH = SHORTCUT_TEXT_LEFT - SHORTCUT_RAIL_LEFT - 8.5;
const COMPACT_SHORTCUT_STEM_TOP = 7 + AVATAR_SIZE;
const EXPANDED_SHORTCUT_STEM_TOP = 8.75 + AVATAR_SIZE;

export function ForkBotsGroup(props: {
  readonly listings: ReadonlyArray<BotListing>;
  readonly allowedProjectKeys?: ReadonlySet<string> | undefined;
  readonly selectedThreadKey: string | null;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  const { listings, allowedProjectKeys, selectedThreadKey, onSelectThread } = props;
  const pane = usePaneRole() === "sidebar" ? "sidebar" : "screen";
  const preferredCollapsed = useSyncExternalStore(subscribeCollapsed, readCollapsed);
  const selectedBotKey = useNavigationState((state) => {
    const route = state?.routes[state.index];
    if (route?.name !== "Bot") return null;
    const params = route.params as { environmentId?: string; botId?: string } | undefined;
    return `${params?.environmentId}:${params?.botId}`;
  });
  const mergedListings = useMemo(() => mergeBotListings(listings), [listings]);
  const shellsAtom = useMemo(
    () =>
      Atom.make((get) => {
        const hidden = get(environmentThreadShells.hiddenThreadKeysAtom);
        const shells = new Map<string, EnvironmentThreadShell>();
        for (const {
          listing: { environmentId },
          bot,
        } of mergedListings) {
          const ids = [
            ...(bot.workThreadId === null ? [] : [bot.workThreadId]),
            ...(bot.shortcuts ?? []).map((shortcut) => shortcut.threadId),
          ];
          for (const id of ids) {
            const threadId = ThreadId.make(id);
            const ref = { environmentId, threadId };
            if (hidden.has(threadKey(ref))) continue;
            const shell = get(environmentThreadShells.quietThreadShellAtom(ref));
            if (shell !== null) shells.set(scopedThreadKey(environmentId, threadId), shell);
          }
        }
        return shells;
      }),
    [mergedListings],
  );
  const shells = useAtomValue(shellsAtom);
  const projects = useProjects();
  const projectTitleByKey = useMemo(
    () =>
      new Map(projects.map((project) => [`${project.environmentId}:${project.id}`, project.title])),
    [projects],
  );
  const nowMs = Date.parse(useThreadListNow([...shells.values()]));
  const { rows, revealBots, collapsed, attention } = botSidebarState({
    listings: mergedListings,
    shells,
    blocked: (shell) => {
      const status = resolveThreadListV2RowStatus(shell);
      return BLOCKED.has(status) ? status : null;
    },
    selectedThreadKey: selectedBotKey === null ? selectedThreadKey : null,
    preferredCollapsed,
    allowedProjectKeys,
    nowMs,
  });
  const toggle = () => writeForkPreference(COLLAPSED_KEY, !readCollapsed());
  const sidebarPane = pane === "sidebar";
  const textToneClassName = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={rows.length === 1 ? "Bots, 1 bot" : `Bots, ${rows.length} bots`}
        accessibilityHint={collapsed ? "Expands the bots." : "Collapses the bots."}
        disabled={revealBots}
        accessibilityState={{ expanded: !collapsed, disabled: revealBots }}
        className={cn("min-h-8 flex-row items-center gap-2", sidebarPane ? "px-3" : "px-5")}
        onPress={toggle}
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <Text
          className={cn("min-w-0 flex-1 text-xs font-t3-medium", textToneClassName)}
          numberOfLines={1}
        >
          Bots
        </Text>
        {collapsed && attention !== undefined ? (
          <View className={cn("size-1.5 rounded-full", DOT_CLASS_NAME[attention])} />
        ) : null}
        {collapsed ? (
          <Text className={cn("shrink-0 text-xs tabular-nums", textToneClassName)}>
            {rows.length}
          </Text>
        ) : null}
        <SymbolView
          name="chevron.down"
          size={12}
          tintColorClassName={
            sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
          }
          type="monochrome"
          style={{ transform: [{ rotate: collapsed ? "-90deg" : "0deg" }] }}
        />
      </Pressable>
      {collapsed ? null : (
        <View
          className={cn(
            "mb-3 overflow-hidden border-continuous bg-grouped-card",
            sidebarPane ? "mx-2" : "mx-3",
            Platform.OS === "android" && "p-1",
          )}
          style={{ borderRadius: CARD_RADIUS }}
        >
          {rows.map(
            (
              {
                listing,
                bot,
                status,
                workBlocked,
                shortcutRows,
                revealShortcuts,
                hasBlockedOutsideScope,
                blockedOutsideScopeProjectIds,
              },
              index,
            ) => (
              <BotRow
                key={`${listing.environmentId}:${bot.id}`}
                listing={listing}
                environmentLabel={listings.length > 1 ? listing.label : null}
                bot={bot}
                statusWithShortcuts={status}
                workBlocked={workBlocked}
                pane={pane}
                selected={selectedBotKey === `${listing.environmentId}:${bot.id}`}
                shortcutRows={shortcutRows}
                revealShortcuts={revealShortcuts}
                hasBlockedOutsideScope={hasBlockedOutsideScope}
                outsideScopeProjectNames={blockedOutsideScopeProjectIds.flatMap((projectId) => {
                  const title = projectTitleByKey
                    .get(`${listing.environmentId}:${projectId}`)
                    ?.trim();
                  return title ? [title] : [];
                })}
                onSelectThread={onSelectThread}
                showTrailingDivider={index < rows.length - 1}
              />
            ),
          )}
        </View>
      )}
    </View>
  );
}

function blockedOutsideScopeLabel(projectNames: ReadonlyArray<string>): string {
  if (projectNames.length === 0) return "Waiting in another project";
  if (projectNames.length === 1) return `Waiting in ${projectNames[0]}`;
  return `Waiting in ${projectNames.join(", ")}`;
}

function mobileDetailAppearance(
  status: BotRowStatus<ThreadListV2Status>,
  bot: BotSummary,
  workBlocked: ThreadListV2Status | null,
  shortcutRows: ReadonlyArray<BotSidebarShortcut<EnvironmentThreadShell>>,
  preview: string,
  selected: boolean,
  fallbackClassName: string,
): { readonly text: string; readonly className: string } {
  const selectedClass = selectedThreadRowColors.mutedForegroundClassName;
  if (bot.lastMessage?.role === "error") {
    return {
      text: preview,
      className: selected ? selectedClass : "text-danger-foreground",
    };
  }
  switch (status.kind) {
    case "question":
      return {
        text: bot.lastMessage === null ? "Waiting for your reply" : preview,
        className: selected
          ? selectedClass
          : (STATUS_LABEL_BY_STATUS.input?.className ?? fallbackClassName),
      };
    case "blocked": {
      const blockingShortcut =
        workBlocked === null
          ? shortcutRows.find(
              (shortcut) =>
                (shortcut.status === "attention" ? shortcut.request : shortcut.status) ===
                status.status,
            )
          : undefined;
      return {
        text:
          blockingShortcut?.shell.title ||
          (bot.lastMessage === null ? "Needs your attention" : preview),
        className: selected
          ? selectedClass
          : (STATUS_LABEL_BY_STATUS[status.status]?.className ?? fallbackClassName),
      };
    }
    case "working": {
      const workingShortcut = !bot.working
        ? shortcutRows.find((shortcut) => shortcut.status === "working")
        : undefined;
      return {
        text: workingShortcut?.shell.title || (bot.lastMessage === null ? "Working…" : preview),
        className: selected
          ? selectedClass
          : (STATUS_LABEL_BY_STATUS.working?.className ?? fallbackClassName),
      };
    }
    default:
      return { text: preview, className: fallbackClassName };
  }
}

function BotRow(props: {
  readonly listing: BotListing;
  readonly environmentLabel: string | null;
  readonly bot: BotSummary;
  readonly statusWithShortcuts: BotRowStatus<ThreadListV2Status>;
  readonly workBlocked: ThreadListV2Status | null;
  readonly pane: "screen" | "sidebar";
  readonly selected: boolean;
  readonly showTrailingDivider: boolean;
  readonly revealShortcuts: boolean;
  readonly hasBlockedOutsideScope: boolean;
  readonly outsideScopeProjectNames: ReadonlyArray<string>;
  readonly shortcutRows: ReadonlyArray<BotSidebarShortcut<EnvironmentThreadShell>>;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  const m = useMessages();
  const theme = useUniwindTheme();
  const selectDetail = useSelectWorkspaceDetail();
  const sidebarPane = props.pane === "sidebar";
  const appearance = getThreadListV2RowAppearance(theme, sidebarPane, props.selected);
  const { bot, selected, shortcutRows, revealShortcuts } = props;
  const preferenceKey = `botShortcutsExpanded:${props.listing.environmentId}:${bot.id}`;
  const preferredExpanded = useSyncExternalStore(
    (listener) => subscribeForkPreference(preferenceKey, listener),
    () => readForkPreference(preferenceKey) === true,
  );
  const expanded = preferredExpanded || revealShortcuts;
  const showShortcuts = expanded && shortcutRows.length > 0;
  const status = expanded ? botRowStatus(bot, props.workBlocked) : props.statusWithShortcuts;
  const twoLine = isBotRowExpanded(status, bot.lastMessage?.role);
  const provider = useBotProvider(props.listing.environmentId, bot);
  const surfaceColor = selected ? theme["--color-thread-selected"] : theme["--color-grouped-card"];
  const rowStyle: ViewStyle = { backgroundColor: surfaceColor, borderRadius: ROW_RADIUS };
  const recede = !selected && status.kind === "working";
  const preview = botMessagePreview(bot.lastMessage);
  const foreground = selected
    ? selectedThreadRowColors.foregroundClassName
    : appearance.foregroundClassName;
  const muted = selected
    ? selectedThreadRowColors.mutedForegroundClassName
    : appearance.mutedForegroundClassName;
  const detail = mobileDetailAppearance(
    status,
    bot,
    props.workBlocked,
    shortcutRows,
    preview,
    selected,
    muted,
  );
  const outsideScopeLabel = blockedOutsideScopeLabel(props.outsideScopeProjectNames);

  const shortcutToggle =
    shortcutRows.length > 0 ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Shortcuts for ${bot.name}, ${shortcutRows.length}`}
        disabled={revealShortcuts}
        accessibilityState={{ expanded, disabled: revealShortcuts }}
        className="shrink-0 flex-row items-center gap-0.5 px-1 active:opacity-70"
        hitSlop={{ top: 13, bottom: 13, left: 10, right: 16 }}
        onPress={() => writeForkPreference(preferenceKey, !preferredExpanded)}
      >
        <Text className={cn("text-xs tabular-nums", muted)}>{shortcutRows.length}</Text>
        <SymbolView
          name={expanded ? "chevron.down" : "chevron.right"}
          size={9}
          tintColorClassName={
            selected ? selectedThreadRowColors.iconTintClassName : "accent-icon-subtle"
          }
        />
      </Pressable>
    ) : null;
  const outsideScopeBadge = props.hasBlockedOutsideScope ? (
    <View
      pointerEvents="none"
      accessibilityLabel={outsideScopeLabel}
      className={cn(
        "size-2 shrink-0 rounded-full border-2",
        selected ? "border-thread-selected-foreground" : "border-warning-foreground",
      )}
    />
  ) : null;
  const content = (
    <View
      pointerEvents="box-none"
      className={cn("flex-row gap-3", twoLine ? "items-start" : "items-center")}
    >
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="items-center justify-center rounded-[8px] bg-foreground/[0.08]"
        style={{ width: AVATAR_SIZE, height: AVATAR_SIZE }}
      >
        <Text
          className={cn(
            "text-xs font-t3-semibold",
            selected ? selectedThreadRowColors.foregroundClassName : "text-foreground/80",
          )}
        >
          {botInitial(bot.name)}
        </Text>
      </View>
      <View pointerEvents="box-none" className="min-w-0 flex-1">
        <View pointerEvents="box-none" className="flex-row items-center gap-2">
          <View pointerEvents="box-none" className="min-w-0 flex-1 flex-row items-center gap-1.5">
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              className="min-w-0 shrink"
            >
              <Text
                className={cn(
                  "text-base",
                  !recede && "font-t3-medium",
                  foreground,
                  recede && "opacity-55",
                )}
                numberOfLines={1}
              >
                {bot.name}
              </Text>
            </View>
            {shortcutToggle}
            {outsideScopeBadge}
          </View>
          {status.kind === "none" ? null : (
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              className="shrink-0"
            >
              <BotStatus
                status={status}
                selected={selected}
                tertiary={appearance.tertiaryForegroundClassName}
              />
            </View>
          )}
        </View>
        {twoLine ? (
          <View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            className="mt-0.5 flex-row items-center gap-2"
          >
            <Text className={cn("flex-1 text-sm", detail.className)} numberOfLines={1}>
              {detail.text}
            </Text>
            {provider ? (
              <ProviderInstanceIcon
                iconUrl={provider.iconUrl}
                provider={provider.driverKind}
                size={14}
                displayName={provider.displayName}
                accentColor={provider.accentColor}
                showBadge={provider.showBadge}
                surfaceColor={surfaceColor}
              />
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );

  return (
    <View className="overflow-hidden" style={{ borderRadius: ROW_RADIUS }}>
      <View>
        <RowPressable
          accessibilityRole="button"
          accessibilityLabel={[
            bot.name,
            props.environmentLabel,
            statusText(status, m),
            props.hasBlockedOutsideScope ? outsideScopeLabel : null,
            twoLine ? detail.text : null,
          ]
            .filter(Boolean)
            .join(", ")}
          accessibilityState={{ selected }}
          interactionClassName={appearance.interactionClassName}
          interactionOpacity={appearance.interactionOpacity}
          style={[rowStyle, StyleSheet.absoluteFill]}
          onPress={() =>
            selectDetail({
              name: "Bot",
              params: { environmentId: String(props.listing.environmentId), botId: bot.id },
            })
          }
        >
          {null}
        </RowPressable>
        <View
          pointerEvents="box-none"
          className={cn(
            Platform.OS === "android"
              ? twoLine
                ? "px-3 py-2.5"
                : "px-3 py-2"
              : twoLine
                ? "px-4 py-2.5"
                : "px-4 py-2",
            status.kind === "paused" && "opacity-60",
          )}
        >
          {content}
        </View>
        {showShortcuts ? (
          <View
            pointerEvents="none"
            className="absolute bottom-0 w-px bg-foreground"
            style={{
              top: twoLine ? EXPANDED_SHORTCUT_STEM_TOP : COMPACT_SHORTCUT_STEM_TOP,
              left: SHORTCUT_RAIL_LEFT,
              opacity: revealShortcuts ? 0.35 : 0.2,
            }}
          />
        ) : null}
      </View>
      {showShortcuts
        ? shortcutRows.map((shortcut, index) => (
            <BotShortcutRow
              key={shortcut.shell.id}
              shortcut={shortcut}
              last={index === shortcutRows.length - 1}
              activeGroup={revealShortcuts}
              pane={props.pane}
              onSelectThread={props.onSelectThread}
            />
          ))
        : null}
      {THREAD_LIST_V2_ROW_DIVIDERS && props.showTrailingDivider ? (
        <View className="h-px bg-border-subtle" style={{ marginLeft: SHORTCUT_TEXT_LEFT }} />
      ) : null}
    </View>
  );
}

function BotShortcutRow({
  shortcut: { shell, status, request, selected },
  last,
  activeGroup,
  pane,
  onSelectThread,
}: {
  readonly shortcut: BotSidebarShortcut<EnvironmentThreadShell>;
  readonly last: boolean;
  readonly activeGroup: boolean;
  readonly pane: "screen" | "sidebar";
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  const theme = useUniwindTheme();
  const m = useMessages();
  const appearance = getThreadListV2RowAppearance(theme, pane === "sidebar", selected);
  const title = shell.title || "Untitled thread";
  const displayStatus = status === "attention" ? request : status === "idle" ? undefined : status;
  const entry = displayStatus ? STATUS_LABEL_BY_STATUS[displayStatus] : undefined;
  const label = entry?.label ? m(entry.label) : null;
  const railColor = theme["--color-foreground"];
  return (
    <View>
      <RowPressable
        accessibilityRole="button"
        accessibilityLabel={label ? `${title}, ${label}` : title}
        accessibilityState={{ selected }}
        interactionClassName={appearance.interactionClassName}
        interactionOpacity={appearance.interactionOpacity}
        style={{
          backgroundColor: selected
            ? theme["--color-thread-selected"]
            : theme["--color-grouped-card"],
          borderRadius: ROW_RADIUS,
        }}
        onPress={() => onSelectThread(shell)}
      >
        <View
          className="min-h-10 flex-row items-center gap-2"
          style={{ paddingLeft: SHORTCUT_TEXT_LEFT, paddingRight: ROW_PADDING_X }}
        >
          <Text
            className={cn(
              "min-w-0 flex-1 text-sm",
              selected
                ? selectedThreadRowColors.foregroundClassName
                : appearance.foregroundClassName,
              status === "working" &&
                (selected
                  ? selectedThreadRowColors.mutedForegroundClassName
                  : appearance.mutedForegroundClassName),
            )}
            numberOfLines={1}
          >
            {title}
          </Text>
          {label ? (
            <Text
              className={cn(
                "shrink-0 text-xs",
                selected ? selectedThreadRowColors.mutedForegroundClassName : entry?.className,
              )}
              numberOfLines={1}
            >
              {label}
            </Text>
          ) : null}
        </View>
      </RowPressable>
      <View
        pointerEvents="none"
        needsOffscreenAlphaCompositing
        className="absolute inset-y-0"
        style={{
          left: SHORTCUT_RAIL_LEFT,
          width: SHORTCUT_ELBOW_WIDTH,
          opacity: activeGroup ? 0.35 : 0.2,
        }}
      >
        {last ? null : (
          <View className="absolute inset-y-0 left-0 w-px" style={{ backgroundColor: railColor }} />
        )}
        <View
          className="absolute top-0 left-0 h-1/2 w-full"
          style={{
            borderColor: railColor,
            borderLeftWidth: 1,
            borderBottomWidth: 1,
            borderBottomLeftRadius: 6,
          }}
        />
      </View>
    </View>
  );
}

/** The bot's provider instance, shown beside its preview as on desktop. */
function useBotProvider(environmentId: EnvironmentId, bot: BotSummary) {
  const providers = useEnvironmentServerConfig(environmentId)?.providers ?? [];
  const snapshot = providers.find(
    (candidate) => candidate.instanceId === bot.modelSelection.instanceId,
  );
  if (!snapshot) return null;
  const entry = {
    driverKind: snapshot.driver,
    displayName: resolveProviderInstanceDisplayName(snapshot),
    accentColor: normalizeProviderAccentColor(snapshot.accentColor),
    iconUrl: snapshot.iconUrl,
  };
  return {
    ...entry,
    showBadge: shouldShowInstanceBadge(
      { ...entry, enabled: snapshot.enabled },
      providers.map((candidate) => ({ driverKind: candidate.driver, enabled: candidate.enabled })),
    ),
  };
}

/** The status's words; Working, the blocked statuses and Input are the thread list's own. */
function statusText(
  status: BotRowStatus<ThreadListV2Status>,
  m: ReturnType<typeof useMessages>,
): string | null {
  switch (status.kind) {
    case "question":
    case "blocked": {
      if (
        status.kind === "blocked" &&
        (status.status === "approval" || status.status === "input")
      ) {
        return "Needs you";
      }
      const label =
        STATUS_LABEL_BY_STATUS[status.kind === "question" ? "input" : status.status]?.label;
      return label ? m(label) : null;
    }
    case "unread":
      return `${status.count} new`;
    case "working":
      return "Working";
    case "paused":
      return "Paused";
    default:
      return null;
  }
}

function BotStatus(props: {
  readonly status: BotRowStatus<ThreadListV2Status>;
  readonly selected: boolean;
  readonly tertiary: string;
}) {
  const m = useMessages();
  const { status, selected } = props;
  if (status.kind === "age") {
    return (
      <Text
        className={cn(
          "text-xs tabular-nums",
          selected ? selectedThreadRowColors.foregroundClassName : props.tertiary,
        )}
      >
        <RelativeTime timestamp={status.at} />
      </Text>
    );
  }
  if (status.kind === "none") return null;
  if (status.kind === "unread") {
    return (
      <View
        className={cn(
          "h-5 min-w-5 items-center justify-center rounded-full px-1.5",
          selected ? "bg-thread-selected-foreground/20" : "bg-primary",
        )}
      >
        <Text
          className={cn(
            "text-xs font-t3-semibold tabular-nums",
            selected ? selectedThreadRowColors.foregroundClassName : "text-primary-foreground",
          )}
        >
          {status.count > 99 ? "99+" : status.count}
        </Text>
      </View>
    );
  }
  if (status.kind === "paused") {
    return (
      <Text
        className={cn(
          "text-xs font-t3-bold",
          selected ? selectedThreadRowColors.foregroundClassName : "text-foreground-muted",
        )}
      >
        {statusText(status, m)}
      </Text>
    );
  }
  const entry =
    STATUS_LABEL_BY_STATUS[
      status.kind === "question" ? "input" : status.kind === "blocked" ? status.status : "working"
    ];
  if (!entry) return null;
  return (
    <View className="flex-row items-center gap-1">
      <SymbolView
        name={entry.icon}
        size={13}
        tintColorClassName={
          selected ? selectedThreadRowColors.iconTintClassName : entry.iconTintClassName
        }
        type="monochrome"
        weight="semibold"
      />
      <Text
        className={cn(
          "text-xs font-t3-bold",
          selected ? selectedThreadRowColors.foregroundClassName : entry.className,
        )}
      >
        {statusText(status, m)}
      </Text>
    </View>
  );
}
