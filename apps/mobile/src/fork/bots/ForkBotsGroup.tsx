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
import { Platform, Pressable, View, type ViewStyle } from "react-native";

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
import { useEnvironmentServerConfig } from "../../state/entities";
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
  unread: "bg-adaptive-emerald-600-400",
  working: "bg-adaptive-sky-600-400",
  idle: "bg-foreground-muted",
} as const satisfies Record<BotAttention | "idle", string>;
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
          {rows.map(({ listing, bot, status, shortcutRows, revealShortcuts }, index) => (
            <BotRow
              key={`${listing.environmentId}:${bot.id}`}
              listing={listing}
              environmentLabel={listings.length > 1 ? listing.label : null}
              bot={bot}
              status={status}
              pane={pane}
              selected={selectedBotKey === `${listing.environmentId}:${bot.id}`}
              shortcutRows={shortcutRows}
              revealShortcuts={revealShortcuts}
              onSelectThread={onSelectThread}
              showTrailingDivider={index < rows.length - 1}
            />
          ))}
        </View>
      )}
    </View>
  );
}

function BotRow(props: {
  readonly listing: BotListing;
  readonly environmentLabel: string | null;
  readonly bot: BotSummary;
  readonly status: BotRowStatus<ThreadListV2Status>;
  readonly pane: "screen" | "sidebar";
  readonly selected: boolean;
  readonly showTrailingDivider: boolean;
  readonly revealShortcuts: boolean;
  readonly shortcutRows: ReadonlyArray<BotSidebarShortcut<EnvironmentThreadShell>>;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  const m = useMessages();
  const theme = useUniwindTheme();
  const selectDetail = useSelectWorkspaceDetail();
  const sidebarPane = props.pane === "sidebar";
  const appearance = getThreadListV2RowAppearance(theme, sidebarPane, props.selected);
  const { bot, status, selected, shortcutRows, revealShortcuts } = props;
  const preferenceKey = `botShortcutsExpanded:${props.listing.environmentId}:${bot.id}`;
  const preferredExpanded = useSyncExternalStore(
    (listener) => subscribeForkPreference(preferenceKey, listener),
    () => readForkPreference(preferenceKey) === true,
  );
  const expanded = preferredExpanded || revealShortcuts;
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

  const content = (
    <View className="flex-row items-start gap-3">
      <View className="size-9 items-center justify-center rounded-full bg-primary/15">
        <Text
          className={cn(
            "text-sm font-t3-bold",
            selected ? selectedThreadRowColors.foregroundClassName : "text-primary-text",
          )}
        >
          {botInitial(bot.name)}
        </Text>
      </View>
      <View className="min-w-0 flex-1">
        <View className="flex-row items-center gap-2">
          <Text
            className={cn(
              "flex-1 text-base",
              !recede && "font-t3-medium",
              foreground,
              recede && "opacity-55",
            )}
            numberOfLines={1}
          >
            {bot.name}
          </Text>
          <BotStatus
            status={status}
            selected={selected}
            tertiary={appearance.tertiaryForegroundClassName}
          />
        </View>
        <View
          className={cn(
            "mt-0.5 flex-row items-center gap-2",
            shortcutRows.length > 0 && "min-h-8 pr-12",
          )}
        >
          <Text
            className={cn(
              "flex-1 text-sm",
              bot.lastMessage === null
                ? muted
                : bot.lastMessage.role === "error"
                  ? "text-danger-foreground"
                  : status.kind === "question" || status.kind === "unread"
                    ? foreground
                    : muted,
              bot.lastMessage === null && "italic",
            )}
            numberOfLines={1}
          >
            {preview}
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
      </View>
    </View>
  );

  return (
    <View
      className={cn("overflow-hidden", status.kind === "paused" && "opacity-60")}
      style={{ borderRadius: ROW_RADIUS }}
    >
      <View>
        <RowPressable
          accessibilityRole="button"
          accessibilityLabel={[bot.name, props.environmentLabel, statusText(status, m), preview]
            .filter(Boolean)
            .join(", ")}
          accessibilityState={{ selected }}
          interactionClassName={appearance.interactionClassName}
          interactionOpacity={appearance.interactionOpacity}
          style={rowStyle}
          onPress={() =>
            selectDetail({
              name: "Bot",
              params: { environmentId: String(props.listing.environmentId), botId: bot.id },
            })
          }
        >
          <View className={Platform.OS === "android" ? "px-3 py-2.5" : "px-4 py-2.5"}>
            {content}
          </View>
        </RowPressable>
        {shortcutRows.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Shortcuts for ${bot.name}, ${shortcutRows.length}`}
            disabled={revealShortcuts}
            accessibilityState={{ expanded, disabled: revealShortcuts }}
            className={cn(
              "absolute bottom-2.5 min-h-8 min-w-9 items-end justify-center active:opacity-70",
              Platform.OS === "android" ? "right-3" : "right-4",
            )}
            onPress={() => writeForkPreference(preferenceKey, !preferredExpanded)}
          >
            <View className="flex-row items-center gap-1 rounded-full bg-foreground/10 px-2 py-0.5">
              <Text className={cn("text-xs tabular-nums", muted)}>{shortcutRows.length}</Text>
              <SymbolView
                name={expanded ? "chevron.down" : "chevron.right"}
                size={9}
                tintColorClassName={
                  selected ? selectedThreadRowColors.iconTintClassName : "accent-icon-subtle"
                }
              />
            </View>
          </Pressable>
        ) : null}
      </View>
      {expanded
        ? shortcutRows.map((shortcut) => (
            <BotShortcutRow
              key={shortcut.shell.id}
              shortcut={shortcut}
              environmentLabel={props.environmentLabel}
              pane={props.pane}
              onSelectThread={props.onSelectThread}
            />
          ))
        : null}
      {THREAD_LIST_V2_ROW_DIVIDERS && props.showTrailingDivider ? (
        <View className="ml-16 h-px bg-border-subtle" />
      ) : null}
    </View>
  );
}

function BotShortcutRow({
  shortcut: { shell, status, selected },
  environmentLabel,
  pane,
  onSelectThread,
}: {
  readonly shortcut: BotSidebarShortcut<EnvironmentThreadShell>;
  readonly environmentLabel: string | null;
  readonly pane: "screen" | "sidebar";
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  const theme = useUniwindTheme();
  const appearance = getThreadListV2RowAppearance(theme, pane === "sidebar", selected);
  const title = shell.title || "Untitled thread";
  const hint = status === "attention" ? "Needs you" : environmentLabel;
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={[title, status === "attention" ? hint : status, environmentLabel]
        .filter(Boolean)
        .join(", ")}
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
        className={cn(
          "min-h-10 flex-row items-center gap-2",
          Platform.OS === "android" ? "pl-[60px] pr-3" : "pl-16 pr-4",
        )}
      >
        <View className={cn("size-1.5 rounded-full", DOT_CLASS_NAME[status])} />
        <Text
          className={cn(
            "min-w-0 flex-1 text-sm",
            selected ? selectedThreadRowColors.foregroundClassName : appearance.foregroundClassName,
          )}
          numberOfLines={1}
        >
          {title}
        </Text>
        {hint ? (
          <Text
            className={cn(
              "max-w-[30%] text-xs",
              selected
                ? selectedThreadRowColors.mutedForegroundClassName
                : status === "attention"
                  ? "text-warning-foreground"
                  : appearance.mutedForegroundClassName,
            )}
            numberOfLines={1}
          >
            {hint}
          </Text>
        ) : (
          <SymbolView
            name="chevron.right"
            size={12}
            tintColorClassName={
              selected ? selectedThreadRowColors.iconTintClassName : "accent-icon-subtle"
            }
          />
        )}
      </View>
    </RowPressable>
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
  if (status.kind === "unread" || status.kind === "paused") {
    return (
      <Text
        className={cn(
          "text-xs font-t3-bold",
          selected
            ? selectedThreadRowColors.foregroundClassName
            : status.kind === "unread"
              ? "text-primary-text"
              : "text-foreground-muted",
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
