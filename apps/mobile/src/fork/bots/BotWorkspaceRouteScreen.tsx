import { parseMarkdownFileLink } from "@t3tools/shared/markdownLinks";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BOT_WORKSPACE_ITEM_LABELS,
  botWorkspaceThreadState,
  BOT_MEMORY_INDEX,
  botMemoryEntryName,
  botMemoryIndexBody,
  botWorkspaceFilePath,
  canReopenBotItem,
  botScheduleLabel,
  formatBotWorkspaceRunDuration,
  groupBotWorkspaceDone,
  isBotWorkspaceThreadWorking,
  isBotWorkspaceThreadDimmed,
  resolveRoutineWorkerStatus,
  mergeRoutineWorkers,
  type BotWorkspaceCard,
  type BotWorkspaceThreadLiveState,
  type BotWorkspaceThreadStatus,
  type BotWorkspaceFileKind,
  type BotWorkspace,
  type BotWorkspaceTab,
} from "@t3tools/fork-client/bots";
import { invalidatesBot } from "@t3tools/fork-client/sse";
import * as Atom from "effect/reactivity/Atom";
import { useRef, useState, type ReactNode } from "react";
import { Alert, Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView, ScreenScrollViewSurface } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useMarkdownPreviewStyles } from "../../features/files/FileMarkdownPreview";
import { Inspector } from "../../features/layout/AdaptiveWorkspaceLayout";
import { SettingsSection } from "../../features/settings/components/SettingsSection";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-list";
import { mSource } from "gt-react-native";
import { STATUS_LABEL_BY_STATUS } from "../../features/threads/thread-list-items";
import { useOpenThreadLink } from "../../features/threads/useOpenThreadLink";
import { cn } from "../../lib/cn";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { useNowMinuteMs } from "../../lib/clock";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { forkRequest } from "../forkApi";
import { useForkResource } from "../useForkResource";
import { ShowMoreButton } from "./BotCard";
import { ClampedRoutineReports } from "./ClampedRoutineReports";
import { useListedBotName } from "./botListings";
import {
  botWorkspaceErrorInSection,
  botWorkspaceNextTime,
  botWorkspaceView,
  invalidatesBotWorkspace,
  runBotWorkspaceAction,
  type BotWorkspaceAction,
} from "./botWorkspace";
import type { BotWorkspaceParams } from "./botWorkspaceNavigation";

type WorkspaceIdentity = { readonly environmentId: EnvironmentId; readonly botId: string };
const relativeTime = (iso: string) => formatRelativeTimeLabel(iso, mSource);

type WorkspaceFile = {
  readonly kind: BotWorkspaceFileKind;
  readonly name: string;
  readonly title: string;
};

type BotWorkspaceFileParams = BotWorkspaceParams & WorkspaceFile;
type WorkspaceThread = BotWorkspace["threads"][number];

export function BotWorkspaceRouteScreen({ route }: StaticScreenProps<BotWorkspaceParams>) {
  const navigation = useNavigation();
  const { botId } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const botName = useListedBotName(environmentId, botId);
  return (
    <BotWorkspaceScreen
      key={`${environmentId}:${botId}`}
      environmentId={environmentId}
      botId={botId}
      botName={botName}
      onBack={() => navigation.goBack()}
    />
  );
}

export function BotWorkspaceInspector(props: WorkspaceIdentity & { readonly botName?: string }) {
  return (
    <Inspector
      content={{
        active: "bot-workspace",
        resetKeys: [props.environmentId, props.botId],
        panes: [
          {
            key: "bot-workspace",
            render: () => (
              <BotWorkspaceScreen key={`${props.environmentId}:${props.botId}`} {...props} />
            ),
          },
        ],
      }}
    />
  );
}

function BotWorkspaceScreen({
  environmentId,
  botId,
  botName,
  onBack,
}: WorkspaceIdentity & { readonly botName?: string; readonly onBack?: () => void }) {
  const navigation = useNavigation();
  const openThreadLink = useOpenThreadLink(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const lock = useRef({ pending: false });
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<WorkspaceActionError | null>(null);
  const profile = useForkResource<BotWorkspace>(
    environmentId,
    `/bots/profile?botId=${encodeURIComponent(botId)}`,
    (event) => invalidatesBotWorkspace(event, botId),
  );
  const run = (action: BotWorkspaceAction) => {
    void runBotWorkspaceAction({
      lock: lock.current,
      botId,
      action,
      canOperate: () => readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
      post: (path, body) => forkRequest(environmentId, path, { method: "POST", body }),
      onPending: setPending,
      onError: (message) =>
        setActionError(message === null ? null : { type: action.type, message }),
    });
  };
  const openThread = (threadId: string) =>
    openThreadLink(scopeThreadRef(environmentId, ThreadId.make(threadId)));
  const openFile = (file: WorkspaceFile) =>
    navigation.dispatch(StackActions.push("BotWorkspaceFile", { environmentId, botId, ...file }));

  return (
    <WorkspaceScreen title="Workspace" subtitle={botName} onBack={onBack}>
      {profile.error ? (
        <WorkspaceLoadError message={profile.error.message} onRetry={profile.refresh} />
      ) : null}
      {profile.data ? (
        <WorkspaceSections
          environmentId={environmentId}
          profile={profile.data}
          disabled={pending || !canOperate}
          error={actionError}
          onAction={run}
          onOpenThread={openThread}
          onOpenFile={openFile}
          onOpenSettings={() =>
            navigation.dispatch(StackActions.push("BotSettings", { environmentId, botId }))
          }
        />
      ) : !profile.error ? (
        <AppActivityIndicator className="my-8" colorClassName="accent-icon" />
      ) : null}
    </WorkspaceScreen>
  );
}

export function BotWorkspaceFileRouteScreen({ route }: StaticScreenProps<BotWorkspaceFileParams>) {
  const navigation = useNavigation();
  const { botId, kind, name, title } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const resource = useForkResource<{ readonly name: string; readonly text: string }>(
    environmentId,
    botWorkspaceFilePath(botId, kind, name),
    (event) => invalidatesBot(event, botId, "profile"),
  );
  const { nativeTextStyle } = useMarkdownPreviewStyles();
  return (
    <WorkspaceScreen title={title} onBack={() => navigation.goBack()}>
      {resource.data ? (
        kind !== "memory" || /\.md$/i.test(name) ? (
          <SelectableMarkdownText
            markdown={
              kind === "memory" && name === BOT_MEMORY_INDEX
                ? botMemoryIndexBody(resource.data.text)
                : maskMarkdownFrontmatter(resource.data.text)
            }
            textStyle={nativeTextStyle}
            onLinkPress={(href) => {
              if (kind === "memory" && name === BOT_MEMORY_INDEX) {
                const entry = botMemoryEntryName(parseMarkdownFileLink(href)?.path ?? null);
                if (entry !== null) {
                  navigation.dispatch(
                    StackActions.push("BotWorkspaceFile", {
                      ...route.params,
                      name: entry,
                      title: entry,
                    }),
                  );
                  return;
                }
              }
              openWebLink(href);
            }}
          />
        ) : (
          <Text selectable className="font-mono text-sm text-foreground">
            {resource.data.text}
          </Text>
        )
      ) : resource.error ? (
        <WorkspaceLoadError message={resource.error.message} onRetry={resource.refresh} />
      ) : (
        <AppActivityIndicator className="my-8" colorClassName="accent-icon" />
      )}
    </WorkspaceScreen>
  );
}

function WorkspaceScreen(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly onBack?: () => void;
  readonly children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View className="flex-1 bg-sheet">
      <AppBar
        title={props.title}
        subtitle={props.subtitle}
        onBack={props.onBack}
        hideBottomBorder
      />
      <ScreenContent>
        <ScreenScrollViewSurface value="bg-sheet">
          <ScreenScrollView
            className="flex-1"
            contentInsetAdjustmentBehavior="automatic"
            showsVerticalScrollIndicator={false}
            contentContainerClassName="gap-6 px-5 pt-4"
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
          >
            {props.children}
          </ScreenScrollView>
        </ScreenScrollViewSurface>
      </ScreenContent>
    </View>
  );
}

function WorkspaceLoadError(props: { readonly message: string; readonly onRetry: () => void }) {
  return (
    <View className="gap-1 px-2">
      <WorkspaceError message={props.message} />
      <Button label="Retry" tone="text" onPress={props.onRetry} />
    </View>
  );
}

function WorkspaceError({ message }: { readonly message: string }) {
  return (
    <Text accessibilityLiveRegion="polite" selectable className="text-sm text-danger-foreground">
      {message}
    </Text>
  );
}

function WorkspaceRow({ children }: { readonly children: ReactNode }) {
  return <View className="gap-1 px-4 py-3">{children}</View>;
}

function useShownRows<Row>(rows: ReadonlyArray<Row>, limit: number) {
  const [expanded, setExpanded] = useState(false);
  return {
    shown: expanded ? rows : rows.slice(0, limit),
    expanded,
    canExpand: rows.length > limit,
    toggle: () => setExpanded(!expanded),
  };
}

function openWebLink(href: string) {
  void tryOpenWebLink(href, "markdown-link");
}

function InstructionsSection({ instructions }: { readonly instructions: string }) {
  const { nativeTextStyle } = useMarkdownPreviewStyles();
  const [expanded, setExpanded] = useState(false);
  const [height, setHeight] = useState(0);
  const collapsedHeight = Math.ceil(nativeTextStyle.lineHeight * 4);
  const canCollapse = height > collapsedHeight;
  const collapsed = canCollapse && !expanded;
  return (
    <SettingsSection title="Instructions">
      <WorkspaceRow>
        <View style={collapsed ? { maxHeight: collapsedHeight, overflow: "hidden" } : undefined}>
          <View
            onLayout={(event) => {
              // Yoga can report the clipped height while collapsed.
              if (!collapsed) setHeight(event.nativeEvent.layout.height);
            }}
          >
            <SelectableMarkdownText
              markdown={instructions}
              textStyle={nativeTextStyle}
              onLinkPress={openWebLink}
            />
          </View>
        </View>
        {canCollapse ? (
          <ShowMoreButton
            expanded={expanded}
            onPress={() => setExpanded(!expanded)}
            className="self-center"
          />
        ) : null}
      </WorkspaceRow>
    </SettingsSection>
  );
}

const CONNECTOR_STATUS = {
  ok: { label: "OK", color: "text-adaptive-emerald-700-300" },
  degraded: { label: "Degraded", color: "text-warning-foreground" },
  down: { label: "Down", color: "text-danger-foreground" },
} as const;

const WORKSPACE_TABS = [
  { value: "work", label: "Work" },
  { value: "profile", label: "Profile" },
] as const satisfies ReadonlyArray<{ value: BotWorkspaceTab; label: string }>;

type WorkspaceActionError = {
  readonly type: BotWorkspaceAction["type"];
  readonly message: string;
};

const emptyWorkspaceThreadStates = Atom.make(new Map<string, BotWorkspaceThreadLiveState>());
const workspaceThreadStates = Atom.family((key: string) => {
  const [environmentId, threadIds] = JSON.parse(key) as [EnvironmentId, string[]];
  return Atom.make((get) => {
    const states = new Map<string, BotWorkspaceThreadLiveState>();
    for (const id of threadIds) {
      const shell = get(
        environmentThreadShells.quietThreadShellAtom(
          scopeThreadRef(environmentId, ThreadId.make(id)),
        ),
      );
      const status = shell ? resolveThreadListRowStatus(shell) : undefined;
      // A connection state says nothing about the work; the server's item state stands.
      if (
        shell &&
        status !== undefined &&
        status !== "connecting" &&
        status !== "reconnecting" &&
        status !== "offline"
      ) {
        states.set(id, {
          status,
          startedAt: resolveThreadWorkingStartedAt(shell),
          updatedAt: shell.updatedAt,
        });
      }
    }
    return states;
  });
});

export function useBotWorkspaceThreadStates(
  environmentId: EnvironmentId,
  threadIds: ReadonlyArray<string>,
): ReadonlyMap<string, BotWorkspaceThreadLiveState> {
  return useAtomValue(
    threadIds.length > 0
      ? workspaceThreadStates(JSON.stringify([environmentId, threadIds]))
      : emptyWorkspaceThreadStates,
  );
}

export function botWorkspaceThreadLabel(
  state: BotWorkspaceThreadStatus,
  recordedStatus?: string,
): string {
  if (state === "stopped" && recordedStatus === "failed") return "Failed";
  const label = threadPresentation(state).label;
  return `${label.slice(0, 1).toUpperCase()}${label.slice(1)}`;
}

function WorkspaceSections({
  environmentId,
  profile,
  disabled,
  error,
  onAction,
  onOpenThread,
  onOpenFile,
  onOpenSettings,
}: {
  readonly environmentId: EnvironmentId;
  readonly profile: BotWorkspace;
  readonly disabled: boolean;
  readonly error: WorkspaceActionError | null;
  readonly onAction: (action: BotWorkspaceAction) => void;
  readonly onOpenThread: (threadId: string) => void;
  readonly onOpenFile: (file: WorkspaceFile) => void;
  readonly onOpenSettings: () => void;
}) {
  const [tab, setTab] = useState<BotWorkspaceTab>("work");
  const [doneExpanded, setDoneExpanded] = useState(false);
  const threadIds =
    tab === "work"
      ? [
          ...new Set([
            ...profile.threads.map(({ threadId }) => threadId),
            ...profile.routines.flatMap((routine) =>
              (routine.recentWorkers ?? []).map(({ threadId }) => threadId),
            ),
          ]),
        ]
      : [];
  const liveStates = useBotWorkspaceThreadStates(environmentId, threadIds);
  const view = botWorkspaceView(profile, liveStates);
  const errorInSection = error !== null && botWorkspaceErrorInSection(view, tab, error.type);
  const sectionError = (type: BotWorkspaceAction["type"]) =>
    errorInSection && error.type === type ? error.message : null;
  const props = { view, disabled, onAction, onOpenThread, sectionError };
  return (
    <>
      <SegmentedControl options={WORKSPACE_TABS} selected={tab} onSelect={setTab} role="tab" />
      {error && !errorInSection ? <WorkspaceError message={error.message} /> : null}
      {tab === "work" ? (
        <WorkTab
          {...props}
          environmentId={environmentId}
          liveStates={liveStates}
          doneExpanded={doneExpanded}
          onDoneExpandedChange={setDoneExpanded}
        />
      ) : (
        <ProfileTab
          connectors={view.connectors}
          profile={profile}
          onOpenFile={onOpenFile}
          onOpenThread={onOpenThread}
          onOpenSettings={onOpenSettings}
        />
      )}
    </>
  );
}

type TabProps = {
  readonly view: ReturnType<typeof botWorkspaceView>;
  readonly disabled: boolean;
  readonly onAction: (action: BotWorkspaceAction) => void;
  readonly onOpenThread: (threadId: string) => void;
  readonly sectionError: (type: BotWorkspaceAction["type"]) => string | null;
};

function WorkTab({
  environmentId,
  liveStates,
  view,
  disabled,
  onAction,
  onOpenThread,
  sectionError,
  doneExpanded,
  onDoneExpandedChange,
}: TabProps & {
  readonly environmentId: EnvironmentId;
  readonly liveStates: ReadonlyMap<string, BotWorkspaceThreadLiveState>;
  readonly doneExpanded: boolean;
  readonly onDoneExpandedChange: (expanded: boolean) => void;
}) {
  const reopenError = sectionError("reopen");
  const settleError = sectionError("settle-item") ?? sectionError("settle-thread");
  const cardProps = {
    environmentId,
    liveStates,
    disabled,
    onOpenThread,
    onReopen: (itemId: number) => onAction({ type: "reopen", itemId }),
    onSettleItem: (itemId: number) => onAction({ type: "settle-item", itemId }),
    onSettleThread: (threadId: string) => onAction({ type: "settle-thread", threadId }),
  };
  const hasActive = view.needsYou.length > 0 || view.ready.length > 0 || view.working.length > 0;
  return (
    <>
      {!hasActive ? (
        <View className="gap-2">
          <SectionTitle title="Active" />
          <SettingsSection>
            <WorkspaceRow>
              <Text className="text-sm text-foreground-muted">Nothing active.</Text>
            </WorkspaceRow>
          </SettingsSection>
        </View>
      ) : (
        <>
          {view.needsYou.length > 0 ? (
            <View className="gap-2">
              <SectionTitle title="Needs you" />
              <View className="gap-2.5">
                {view.needsYou.map((card) => (
                  <WorkCard
                    key={cardKey(card)}
                    card={card}
                    sectionKind="needs-you"
                    {...cardProps}
                  />
                ))}
              </View>
            </View>
          ) : null}
          {view.ready.length > 0 ? (
            <View className="gap-2">
              <SectionTitle title="Ready" />
              {settleError ? (
                <View className={SECTION_INSET}>
                  <WorkspaceError message={settleError} />
                </View>
              ) : null}
              <View className="gap-2.5">
                {view.ready.map((card) => (
                  <WorkCard key={cardKey(card)} card={card} sectionKind="ready" {...cardProps} />
                ))}
              </View>
            </View>
          ) : null}
          {view.working.length > 0 ? (
            <View className="gap-2">
              <SectionTitle title="Working" />
              <View className="gap-2.5">
                {view.working.map((card) => (
                  <WorkCard key={cardKey(card)} card={card} sectionKind="working" {...cardProps} />
                ))}
              </View>
            </View>
          ) : null}
        </>
      )}
      <RoutinesSection
        routines={view.routines}
        environmentId={environmentId}
        liveStates={liveStates}
        disabled={disabled}
        runError={sectionError("run") ?? sectionError("remove")}
        onAction={onAction}
        onOpenThread={onOpenThread}
      />
      {view.done.length > 0 ? (
        <View className="gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: doneExpanded }}
            onPress={() => onDoneExpandedChange(!doneExpanded)}
            className="active:opacity-70"
          >
            <SectionTitle title="Done" count={view.done.length} />
          </Pressable>
          {reopenError ? (
            <View className={SECTION_INSET}>
              <WorkspaceError message={reopenError} />
            </View>
          ) : null}
          {doneExpanded ? <DoneGroups cards={view.done} actions={cardProps} /> : null}
        </View>
      ) : null}
    </>
  );
}

const SECTION_INSET = Platform.OS === "android" ? "px-4" : "px-2";

/** Like a settings section title; a count sits on the right of one that folds. */
function SectionTitle({ title, count }: { readonly title: string; readonly count?: number }) {
  return (
    <View className={cn("min-h-8 flex-row items-center gap-2", SECTION_INSET)}>
      <Text textRole="footnote" className="flex-1 font-t3-medium text-foreground-muted">
        {title}
      </Text>
      {count === undefined ? null : (
        <Text textRole="footnote" className="text-foreground-muted tabular-nums opacity-70">
          {count}
        </Text>
      )}
    </View>
  );
}

function RoutinesSection({
  routines,
  environmentId,
  liveStates,
  disabled,
  runError,
  onAction,
  onOpenThread,
}: Pick<TabProps, "disabled" | "onAction" | "onOpenThread"> & {
  readonly routines: ReturnType<typeof botWorkspaceView>["routines"];
  readonly environmentId: EnvironmentId;
  readonly liveStates: ReadonlyMap<string, BotWorkspaceThreadLiveState>;
  readonly runError: string | null;
}) {
  const confirmRemove = (routineId: number, title: string) =>
    Alert.alert(`Delete "${title}"?`, "The routine will stop running.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => onAction({ type: "remove", routineId }),
      },
    ]);
  return (
    <SettingsSection title="Routines">
      {routines.length === 0 ? (
        <WorkspaceRow>
          <Text className="text-sm text-foreground-muted">Ask in chat to set a routine.</Text>
        </WorkspaceRow>
      ) : null}
      {runError ? (
        <WorkspaceRow>
          <WorkspaceError message={runError} />
        </WorkspaceRow>
      ) : null}
      {routines.map((entry) => (
        <RoutineRow
          key={entry.routine.id}
          entry={entry}
          environmentId={environmentId}
          liveStates={liveStates}
          disabled={disabled}
          onAction={onAction}
          onRemove={confirmRemove}
          onOpenThread={onOpenThread}
        />
      ))}
    </SettingsSection>
  );
}

function RoutineRow({
  entry: { routine, threads },
  environmentId,
  liveStates,
  disabled,
  onAction,
  onRemove,
  onOpenThread,
}: Pick<TabProps, "disabled" | "onAction" | "onOpenThread"> & {
  readonly entry: ReturnType<typeof botWorkspaceView>["routines"][number];
  readonly environmentId: EnvironmentId;
  readonly liveStates: ReadonlyMap<string, BotWorkspaceThreadLiveState>;
  readonly onRemove: (routineId: number, title: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const next = routine.nextDueAt ? botWorkspaceNextTime(routine.nextDueAt) : "";
  const runs = new Map(threads.map((thread) => [thread.threadId, thread] as const));
  const recent = expanded
    ? mergeRoutineWorkers(routine.recentWorkers ?? []).filter(({ threadId }) => !runs.has(threadId))
    : [];
  const workerRows = useShownRows(recent, Math.max(5, threads.length) - runs.size);
  const threadRows = (
    <>
      {[...runs.values()].map((thread) => (
        <ThreadRow
          key={thread.threadId}
          thread={thread}
          environmentId={environmentId}
          liveState={liveStates.get(thread.threadId)}
          state={resolveRoutineWorkerStatus(thread.status, liveStates.get(thread.threadId))}
          onOpen={onOpenThread}
        />
      ))}
      {workerRows.shown.map((worker) => (
        <ThreadRow
          key={worker.threadId}
          thread={{ ...worker, title: worker.title || "Worker", createdAt: worker.updatedAt }}
          environmentId={environmentId}
          liveState={liveStates.get(worker.threadId)}
          state={resolveRoutineWorkerStatus(worker.status, liveStates.get(worker.threadId))}
          onOpen={onOpenThread}
        />
      ))}
      {workerRows.canExpand ? (
        <ShowMoreButton expanded={workerRows.expanded} onPress={workerRows.toggle} />
      ) : null}
    </>
  );
  return (
    <WorkspaceRow>
      <View className="flex-row items-center gap-1">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          className="min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2 rounded-lg active:bg-row-hover"
        >
          <SymbolView
            name={expanded ? "chevron.down" : "chevron.right"}
            size={11}
            tintColorClassName="accent-icon-muted"
          />
          <View className="min-w-0 flex-1 gap-1">
            <Text numberOfLines={1} className="font-t3-medium text-sm text-foreground">
              {routine.title}
            </Text>
            <Text numberOfLines={2} className="text-sm text-foreground-muted">
              {botScheduleLabel(routine.schedule)}
              {next ? ` · next ${next}` : ""}
            </Text>
          </View>
        </Pressable>
        <Menu
          actions={[
            { id: "run", title: "Run now", attributes: { disabled } },
            { id: "remove", title: "Delete", attributes: { disabled, destructive: true } },
          ]}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "run") onAction({ type: "run", routineId: routine.id });
            if (nativeEvent.event === "remove") onRemove(routine.id, routine.title);
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Actions for ${routine.title}`}
            className="h-[44px] w-[44px] items-center justify-center"
          >
            <SymbolView name="ellipsis" size={18} tintColorClassName="accent-icon" />
          </Pressable>
        </Menu>
      </View>
      {expanded ? <RoutinePrompt key={routine.prompt} prompt={routine.prompt} /> : null}
      {runs.size > 0 || recent.length > 0 ? (
        <View className={expanded ? "gap-2 pt-2" : undefined}>
          {expanded ? (
            <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
              Recent runs
            </Text>
          ) : null}
          <View>{threadRows}</View>
        </View>
      ) : null}
    </WorkspaceRow>
  );
}

function RoutinePrompt({ prompt }: { readonly prompt: string }) {
  return (
    <View className="gap-2">
      <View className="flex-row items-center justify-between">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
          Prompt
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Copy routine prompt"
          onPress={() => copyTextWithHaptic(prompt)}
          className="h-[44px] w-[44px] items-center justify-center active:opacity-70"
        >
          <SymbolView name="doc.on.doc" size={15} tintColorClassName="accent-icon-muted" />
        </Pressable>
      </View>
      <ClampedRoutineReports>
        <Text selectable className="text-xs text-foreground-muted">
          {prompt}
        </Text>
      </ClampedRoutineReports>
    </View>
  );
}

function DoneGroups({
  cards,
  actions,
}: {
  readonly cards: ReadonlyArray<BotWorkspaceCard>;
  readonly actions: WorkCardActions;
}) {
  const now = useNowMinuteMs();
  return (
    <View className="gap-4">
      {groupBotWorkspaceDone(cards, now).map((group) => (
        <DoneGroup key={group.title} group={group} actions={actions} />
      ))}
    </View>
  );
}

function DoneGroup({
  group,
  actions,
}: {
  readonly group: ReturnType<typeof groupBotWorkspaceDone>[number];
  readonly actions: WorkCardActions;
}) {
  const { shown, expanded, canExpand, toggle } = useShownRows(group.cards, 10);
  return (
    <View className="gap-2">
      <SectionTitle title={group.title} />
      <View className="gap-2.5">
        {shown.map((card) => (
          <WorkCard key={cardKey(card)} card={card} sectionKind="done" {...actions} />
        ))}
      </View>
      {canExpand ? <ShowMoreButton expanded={expanded} onPress={toggle} /> : null}
    </View>
  );
}

const cardKey = (card: BotWorkspaceCard) =>
  card.kind === "item" ? `item:${card.item.id}` : `thread:${card.thread.threadId}`;

type WorkCardActions = {
  readonly environmentId: EnvironmentId;
  readonly liveStates: ReadonlyMap<string, BotWorkspaceThreadLiveState>;
  readonly disabled: boolean;
  readonly onOpenThread: (threadId: string) => void;
  readonly onReopen: (itemId: number) => void;
  readonly onSettleItem: (itemId: number) => void;
  readonly onSettleThread: (threadId: string) => void;
};

type WorkSectionKind = "needs-you" | "ready" | "working" | "done";

/** As on desktop: an item with the threads it ran, or a thread of no item, on one card. */
function WorkCard({
  card,
  sectionKind,
  environmentId,
  liveStates,
  disabled,
  onOpenThread,
  onReopen,
  onSettleItem,
  onSettleThread,
}: WorkCardActions & {
  readonly card: BotWorkspaceCard;
  readonly sectionKind: WorkSectionKind;
}) {
  const renderThread = (thread: WorkspaceThread) => (
    <ThreadRow
      key={thread.threadId}
      thread={thread}
      environmentId={environmentId}
      liveState={liveStates.get(thread.threadId)}
      onOpen={onOpenThread}
    />
  );
  if (card.kind === "thread") {
    const settleable = sectionKind === "ready" && card.thread.settled !== true;
    return (
      <SettingsSection>
        <View className="px-4 py-1.5">
          {card.routineTitle === undefined ? null : (
            <Text numberOfLines={1} className="text-xs text-foreground-muted">
              {card.routineTitle}
            </Text>
          )}
          <View className="flex-row items-center gap-2">
            {renderThread(card.thread)}
            {settleable ? (
              <RowAction
                label="Settle"
                accessibilityLabel={`Settle ${card.thread.title ?? "thread"}`}
                disabled={disabled}
                onPress={() => onSettleThread(card.thread.threadId)}
              />
            ) : null}
          </View>
        </View>
      </SettingsSection>
    );
  }
  const { item, status, attentionKind, threads } = card;
  const settled = item.status === "done" || item.setAside;
  const settleable = sectionKind === "ready" && !settled;
  return (
    <SettingsSection>
      <View className="gap-1 px-4 py-2.5">
        <View className="min-h-8 flex-row items-center gap-2">
          <Text
            numberOfLines={1}
            className={cn(
              "min-w-0 flex-1 text-base",
              settled ? "text-foreground-muted" : "text-foreground",
            )}
          >
            {item.title}
          </Text>
          {status === "needs-you" ? (
            <Text
              className={cn(
                "rounded-md px-1.5 py-0.5 font-t3-medium text-xs",
                attentionKind === "input"
                  ? "bg-indigo-500/12 text-adaptive-indigo-600-300"
                  : "bg-warning text-warning-foreground",
              )}
            >
              {attentionKind === "input"
                ? "Input"
                : attentionKind === "approval"
                  ? "Approval"
                  : BOT_WORKSPACE_ITEM_LABELS[status]}
            </Text>
          ) : status === "waiting" ? (
            <Text className="text-xs text-foreground-muted">
              {BOT_WORKSPACE_ITEM_LABELS.waiting}
            </Text>
          ) : null}
          {item.setAside && item.status !== "done" ? (
            <Text className="text-xs text-foreground-muted">Set aside</Text>
          ) : (
            <Age at={item.updatedAt} />
          )}
          {settled && canReopenBotItem(item) ? (
            <RowAction
              label="Reopen"
              accessibilityLabel={`Reopen ${item.title}`}
              disabled={disabled}
              onPress={() => onReopen(item.id)}
            />
          ) : settleable ? (
            <RowAction
              label="Settle"
              accessibilityLabel={`Settle ${item.title}`}
              disabled={disabled}
              onPress={() => onSettleItem(item.id)}
            />
          ) : null}
        </View>
        {settled ? (
          item.note.trim() ? (
            <Text numberOfLines={1} className="text-xs text-foreground-muted opacity-70">
              {item.note.trim().replace(/\s+/g, " ")}
            </Text>
          ) : null
        ) : item.note ? (
          <ClampedNote key={item.note} text={`Next: ${item.note}`} />
        ) : null}
        {threads.length > 0 ? <View>{threads.map(renderThread)}</View> : null}
      </View>
    </SettingsSection>
  );
}

function ProfileTab({
  connectors,
  profile,
  onOpenFile,
  onOpenThread,
  onOpenSettings,
}: {
  readonly connectors: ReturnType<typeof botWorkspaceView>["connectors"];
  readonly profile: BotWorkspace;
  readonly onOpenThread: (threadId: string) => void;
  readonly onOpenFile: (file: WorkspaceFile) => void;
  readonly onOpenSettings: () => void;
}) {
  const { memory, skills } = profile;
  const { threadId, lastRun } = memory;
  return (
    <>
      {profile.instructions.trim() ? (
        <InstructionsSection key={profile.instructions} instructions={profile.instructions} />
      ) : (
        <SettingsSection title="Instructions">
          <WorkspaceRow>
            <Text className="text-sm text-foreground-muted">
              Give this bot instructions in chat.
            </Text>
          </WorkspaceRow>
        </SettingsSection>
      )}
      {memory.fileCount > 0 || threadId != null ? (
        <SettingsSection title="Memory">
          {memory.fileCount > 0 ? (
            <WorkspaceRow>
              <FileRow
                title="Memory"
                detail={`${memory.fileCount} ${memory.fileCount === 1 ? "file" : "files"}${memory.updatedAt === null ? "" : ` · updated ${relativeTime(memory.updatedAt)}`}`}
                onPress={() =>
                  onOpenFile({ kind: "memory", name: BOT_MEMORY_INDEX, title: "Memory" })
                }
              />
            </WorkspaceRow>
          ) : null}
          {threadId != null ? (
            <WorkspaceRow>
              <FileRow
                title="Memory thread"
                icon="bubble.left"
                detail={
                  lastRun == null
                    ? "First run in progress"
                    : lastRun.failed
                      ? "Last run failed"
                      : `Last run ${relativeTime(lastRun.at)} · changed ${lastRun.changed} ${lastRun.changed === 1 ? "file" : "files"}`
                }
                onPress={() => onOpenThread(threadId)}
              />
            </WorkspaceRow>
          ) : null}
        </SettingsSection>
      ) : null}
      {skills.length > 0 ? (
        <SettingsSection title="Skills">
          {skills.map((skill) => (
            <WorkspaceRow key={skill.path}>
              <FileRow
                title={skill.name}
                detail={skill.description}
                trailing={
                  skill.shared ? (
                    <Text className="text-xs text-foreground-muted opacity-70">shared</Text>
                  ) : null
                }
                onPress={() =>
                  onOpenFile({
                    kind: skill.shared ? "shared-skill" : "skill",
                    name: skill.folder,
                    title: skill.name,
                  })
                }
              />
            </WorkspaceRow>
          ))}
        </SettingsSection>
      ) : null}
      <SettingsSection title="Connectors">
        {connectors.length === 0 ? (
          <WorkspaceRow>
            <Text className="text-sm text-foreground-muted">Ask in chat to connect a service.</Text>
          </WorkspaceRow>
        ) : (
          connectors.map((connector) => {
            const status = CONNECTOR_STATUS[connector.status];
            return (
              <WorkspaceRow key={connector.id}>
                <View className="flex-row items-center gap-2">
                  <Text numberOfLines={1} className="min-w-0 flex-1 text-base text-foreground">
                    {connector.name}
                  </Text>
                  <Text className={cn("font-t3-medium text-xs", status.color)}>{status.label}</Text>
                </View>
              </WorkspaceRow>
            );
          })
        )}
      </SettingsSection>
      <SettingsSection>
        <WorkspaceRow>
          <FileRow
            title="Settings"
            icon="gearshape"
            detail="Name, models, permission mode, and daily turns"
            onPress={onOpenSettings}
          />
        </WorkspaceRow>
      </SettingsSection>
    </>
  );
}

function Age({ at }: { readonly at: string }) {
  return (
    <Text className="text-xs text-foreground-muted tabular-nums opacity-70">
      {relativeTime(at)}
    </Text>
  );
}

const THREAD_STATUS = {
  active: { symbol: "circle.inset.filled", tint: "accent-adaptive-blue-600-400", label: "working" },
  stopped: { symbol: "exclamationmark.circle", tint: "accent-danger-foreground", label: "stopped" },
  finished: { symbol: "checkmark.circle", tint: "accent-icon-subtle", label: "finished" },
  ready: { symbol: "checkmark.circle", tint: "accent-adaptive-emerald-700-300", label: "Done" },
} as const;

const LIVE_THREAD_STATUS_LABELS = {
  approval: "Approval",
  input: "Input",
  action: "Needs you",
  request: "Request",
  working: "Working",
  waiting: "Waiting",
  failed: "Failed",
  limited: "Limited",
} as const;

function threadPresentation(state: BotWorkspaceThreadStatus) {
  if (state === "active" || state === "stopped" || state === "finished" || state === "ready") {
    return THREAD_STATUS[state];
  }
  const nativeState = state === "preparing" ? "working" : state;
  const appearance = STATUS_LABEL_BY_STATUS[nativeState];
  return appearance === undefined
    ? THREAD_STATUS.ready
    : {
        symbol: appearance.icon,
        tint: appearance.iconTintClassName,
        label: LIVE_THREAD_STATUS_LABELS[nativeState],
      };
}

function ThreadRunDuration({
  startedAt,
  environmentId,
}: {
  readonly startedAt: string;
  readonly environmentId: EnvironmentId;
}) {
  const now = toServerClock(environmentId, useNowMinuteMs());
  return (
    <Text className="text-xs text-foreground-muted tabular-nums opacity-70">
      {formatBotWorkspaceRunDuration(startedAt, now)}
    </Text>
  );
}

type ThreadRowThread = Pick<WorkspaceThread, "threadId" | "title" | "status" | "createdAt">;

function ThreadRow({
  thread,
  environmentId,
  liveState,
  onOpen,
  state = liveState?.status ?? botWorkspaceThreadState(thread.status),
}: {
  readonly thread: ThreadRowThread;
  readonly environmentId: EnvironmentId;
  readonly liveState: BotWorkspaceThreadLiveState | undefined;
  readonly state?: BotWorkspaceThreadStatus;
  readonly onOpen: (threadId: string) => void;
}) {
  const working = isBotWorkspaceThreadWorking(state);
  const status = threadPresentation(state);
  const startedAt = working ? liveState?.startedAt : null;
  const title = thread.title ?? "Untitled thread";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${status.label}`}
      onPress={() => onOpen(thread.threadId)}
      className="min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2 rounded-lg active:bg-row-hover"
    >
      <SymbolView name={status.symbol} size={14} tintColorClassName={status.tint} />
      <Text
        numberOfLines={1}
        className={cn(
          "min-w-0 flex-1 text-sm",
          isBotWorkspaceThreadDimmed(state) ? "text-foreground-muted" : "text-foreground",
        )}
      >
        {title}
      </Text>
      {startedAt ? (
        <ThreadRunDuration startedAt={startedAt} environmentId={environmentId} />
      ) : (
        <Age at={thread.createdAt} />
      )}
    </Pressable>
  );
}

/** A row's one secondary action: a small pill, as on web, so it never crowds the title. */
function RowAction({
  label,
  accessibilityLabel,
  disabled,
  onPress,
}: {
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
      onPress={onPress}
      className="rounded-full bg-foreground/8 px-2.5 py-1 active:bg-foreground/12"
    >
      <Text
        className={cn(
          "font-t3-medium text-xs",
          disabled ? "text-foreground-muted" : "text-foreground",
        )}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** Two lines, as on desktop; a tap shows the rest. */
function ClampedNote({ text }: { readonly text: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <Pressable accessibilityRole="button" onPress={() => setExpanded(!expanded)}>
      <Text numberOfLines={expanded ? undefined : 2} className="text-sm text-foreground-muted">
        {text}
      </Text>
    </Pressable>
  );
}

function FileRow(props: {
  readonly title: string;
  readonly icon?: "doc.text" | "bubble.left" | "gearshape";
  readonly detail?: string;
  readonly trailing?: ReactNode;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      className="gap-1 active:opacity-70"
    >
      <View className="flex-row items-center gap-2">
        <SymbolView
          name={props.icon ?? "doc.text"}
          size={15}
          tintColorClassName="accent-icon-muted"
        />
        <Text numberOfLines={1} className="min-w-0 flex-1 text-base text-foreground">
          {props.title}
        </Text>
        {props.trailing}
        <Chevron />
      </View>
      {props.detail ? (
        <Text numberOfLines={2} className="text-sm text-foreground-muted">
          {props.detail}
        </Text>
      ) : null}
    </Pressable>
  );
}

function Chevron() {
  return <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />;
}
