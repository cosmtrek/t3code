import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  botNotebookThreadState,
  botNotePath,
  canReopenBotItem,
  botScheduleLabel,
  type BotNotebook,
  type BotNoteKind,
  type BotProfile,
} from "@t3tools/fork-client/bots";
import { invalidatesBot } from "@t3tools/fork-client/sse";
import { useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";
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
import { useOpenThreadLink } from "../../features/threads/useOpenThreadLink";
import { cn } from "../../lib/cn";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { relativeTime } from "../../lib/time";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { forkRequest } from "../forkApi";
import { useForkResource } from "../useForkResource";
import { useListedBotName } from "./botListings";
import {
  botNotebookErrorInSection,
  botNotebookNextTime,
  botNotebookView,
  invalidatesBotNotebook,
  runBotNotebookAction,
  type BotNotebookAction,
  type BotNotebookTab,
} from "./botNotebook";
import type { BotNotebookParams } from "./botNotebookNavigation";

type NotebookIdentity = { readonly environmentId: EnvironmentId; readonly botId: string };

type NotebookFile = {
  readonly kind: BotNoteKind;
  readonly name: string;
  readonly title: string;
};

type BotNotebookNoteParams = BotNotebookParams & NotebookFile;
type NotebookThread = BotNotebook["threads"][number];

export function BotNotebookRouteScreen({ route }: StaticScreenProps<BotNotebookParams>) {
  const navigation = useNavigation();
  const { botId } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const botName = useListedBotName(environmentId, botId);
  return (
    <BotNotebookScreen
      key={`${environmentId}:${botId}`}
      environmentId={environmentId}
      botId={botId}
      botName={botName}
      onBack={() => navigation.goBack()}
    />
  );
}

export function BotNotebookInspector(props: NotebookIdentity & { readonly botName?: string }) {
  return (
    <Inspector
      content={{
        active: "bot-notebook",
        resetKeys: [props.environmentId, props.botId],
        panes: [
          {
            key: "bot-notebook",
            render: () => (
              <BotNotebookScreen key={`${props.environmentId}:${props.botId}`} {...props} />
            ),
          },
        ],
      }}
    />
  );
}

function BotNotebookScreen({
  environmentId,
  botId,
  botName,
  onBack,
}: NotebookIdentity & { readonly botName?: string; readonly onBack?: () => void }) {
  const navigation = useNavigation();
  const openThreadLink = useOpenThreadLink(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const lock = useRef({ pending: false });
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<NotebookActionError | null>(null);
  const profile = useForkResource<BotProfile>(
    environmentId,
    `/bots/profile?botId=${encodeURIComponent(botId)}`,
    (event) => invalidatesBotNotebook(event, botId),
  );
  const run = (action: BotNotebookAction) => {
    void runBotNotebookAction({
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
  const openFile = (file: NotebookFile) =>
    navigation.dispatch(StackActions.push("BotNotebookNote", { environmentId, botId, ...file }));

  return (
    <NotebookScreen title="Workspace" subtitle={botName} onBack={onBack}>
      {profile.error ? (
        <NotebookLoadError message={profile.error.message} onRetry={profile.refresh} />
      ) : null}
      {profile.data ? (
        <NotebookSections
          profile={profile.data}
          disabled={pending || !canOperate}
          error={actionError}
          onAction={run}
          onOpenThread={openThread}
          onOpenFile={openFile}
        />
      ) : !profile.error ? (
        <AppActivityIndicator className="my-8" colorClassName="accent-icon" />
      ) : null}
    </NotebookScreen>
  );
}

export function BotNotebookNoteRouteScreen({ route }: StaticScreenProps<BotNotebookNoteParams>) {
  const navigation = useNavigation();
  const { botId, kind, name, title } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const note = useForkResource<{ readonly name: string; readonly text: string }>(
    environmentId,
    botNotePath(botId, kind, name),
    (event) => invalidatesBot(event, botId, "profile"),
  );
  const { nativeTextStyle } = useMarkdownPreviewStyles();
  return (
    <NotebookScreen title={title} onBack={() => navigation.goBack()}>
      {note.data ? (
        kind !== "note" || name.endsWith(".md") ? (
          <SelectableMarkdownText
            markdown={note.data.text}
            textStyle={nativeTextStyle}
            onLinkPress={openWebLink}
          />
        ) : (
          <Text selectable className="font-mono text-sm text-foreground">
            {note.data.text}
          </Text>
        )
      ) : note.error ? (
        <NotebookLoadError message={note.error.message} onRetry={note.refresh} />
      ) : (
        <AppActivityIndicator className="my-8" colorClassName="accent-icon" />
      )}
    </NotebookScreen>
  );
}

function NotebookScreen(props: {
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
            contentContainerClassName="gap-5 px-5 pt-4"
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
          >
            {props.children}
          </ScreenScrollView>
        </ScreenScrollViewSurface>
      </ScreenContent>
    </View>
  );
}

function NotebookLoadError(props: { readonly message: string; readonly onRetry: () => void }) {
  return (
    <View className="gap-1 px-2">
      <NotebookError message={props.message} />
      <Button label="Retry" tone="text" size="compact" onPress={props.onRetry} />
    </View>
  );
}

function NotebookError({ message }: { readonly message: string }) {
  return (
    <Text accessibilityLiveRegion="polite" selectable className="text-sm text-danger-foreground">
      {message}
    </Text>
  );
}

function NotebookRow(props: { readonly divided?: boolean; readonly children: ReactNode }) {
  return (
    <View className={cn("gap-1 px-4 py-3", props.divided && "border-t border-border-subtle")}>
      {props.children}
    </View>
  );
}

function openWebLink(href: string) {
  void tryOpenWebLink(href, "markdown-link");
}

function RoleSection({ role }: { readonly role: string }) {
  const { nativeTextStyle } = useMarkdownPreviewStyles();
  const [expanded, setExpanded] = useState(false);
  const [height, setHeight] = useState(0);
  const collapsedHeight = Math.ceil(nativeTextStyle.lineHeight * 4);
  const canCollapse = height > collapsedHeight;
  const collapsed = canCollapse && !expanded;
  return (
    <SettingsSection title="Role">
      <NotebookRow>
        <View style={collapsed ? { maxHeight: collapsedHeight, overflow: "hidden" } : undefined}>
          <View
            onLayout={(event) => {
              // Yoga can report the clipped height while collapsed.
              if (!collapsed) setHeight(event.nativeEvent.layout.height);
            }}
          >
            <SelectableMarkdownText
              markdown={role}
              textStyle={nativeTextStyle}
              onLinkPress={openWebLink}
            />
          </View>
        </View>
        {canCollapse ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            onPress={() => setExpanded(!expanded)}
            className="min-h-9 justify-center self-start active:opacity-70"
          >
            <Text className="font-t3-medium text-sm text-primary-text">
              {expanded ? "Show less" : "Show all"}
            </Text>
          </Pressable>
        ) : null}
      </NotebookRow>
    </SettingsSection>
  );
}

const CONNECTOR_STATUS = {
  ok: { label: "OK", color: "text-adaptive-emerald-700-300" },
  degraded: { label: "Degraded", color: "text-warning-foreground" },
  down: { label: "Down", color: "text-danger-foreground" },
} as const;

const NOTEBOOK_TABS = [
  { value: "items", label: "Items" },
  { value: "library", label: "Library" },
  { value: "profile", label: "Profile" },
] as const satisfies ReadonlyArray<{ value: BotNotebookTab; label: string }>;

type NotebookActionError = {
  readonly type: BotNotebookAction["type"];
  readonly message: string;
};

function NotebookSections({
  profile,
  disabled,
  error,
  onAction,
  onOpenThread,
  onOpenFile,
}: {
  readonly profile: BotProfile;
  readonly disabled: boolean;
  readonly error: NotebookActionError | null;
  readonly onAction: (action: BotNotebookAction) => void;
  readonly onOpenThread: (threadId: string) => void;
  readonly onOpenFile: (file: NotebookFile) => void;
}) {
  const view = botNotebookView(profile);
  const [tab, setTab] = useState<BotNotebookTab>("items");
  const [doneExpanded, setDoneExpanded] = useState(false);
  const [threadsExpanded, setThreadsExpanded] = useState(false);
  const errorInSection = error !== null && botNotebookErrorInSection(view, tab, error.type);
  const sectionError = (type: BotNotebookAction["type"]) =>
    errorInSection && error.type === type ? error.message : null;
  const props = { view, disabled, onAction, onOpenThread, sectionError };
  return (
    <>
      <SegmentedControl options={NOTEBOOK_TABS} selected={tab} onSelect={setTab} role="tab" />
      {error && !errorInSection ? <NotebookError message={error.message} /> : null}
      {tab === "items" ? (
        <ItemsTab
          {...props}
          doneExpanded={doneExpanded}
          onDoneExpandedChange={setDoneExpanded}
          threadsExpanded={threadsExpanded}
          onThreadsExpandedChange={setThreadsExpanded}
        />
      ) : tab === "library" ? (
        <LibraryTab notes={profile.notes} onOpenFile={onOpenFile} />
      ) : (
        <ProfileTab {...props} profile={profile} onOpenFile={onOpenFile} />
      )}
    </>
  );
}

type TabProps = {
  readonly view: ReturnType<typeof botNotebookView>;
  readonly disabled: boolean;
  readonly onAction: (action: BotNotebookAction) => void;
  readonly onOpenThread: (threadId: string) => void;
  readonly sectionError: (type: BotNotebookAction["type"]) => string | null;
};

function ItemsTab({
  view,
  disabled,
  onAction,
  onOpenThread,
  sectionError,
  doneExpanded,
  onDoneExpandedChange,
  threadsExpanded,
  onThreadsExpandedChange,
}: TabProps & {
  readonly doneExpanded: boolean;
  readonly onDoneExpandedChange: (expanded: boolean) => void;
  readonly threadsExpanded: boolean;
  readonly onThreadsExpandedChange: (expanded: boolean) => void;
}) {
  const handbackError = sectionError("handback");
  const reopenError = sectionError("reopen");
  const renderThread = (thread: NotebookThread) => (
    <ThreadRow
      key={thread.threadId}
      thread={thread}
      disabled={disabled}
      onOpen={onOpenThread}
      onHandBack={(threadId) => onAction({ type: "handback", threadId })}
    />
  );
  const errorRow = handbackError ? (
    <NotebookRow>
      <NotebookError message={handbackError} />
    </NotebookRow>
  ) : null;
  const cards = [
    ...view.open.map(({ item, threads }) => ({
      key: `item:${item.id}`,
      content: (
        <>
          <View className="flex-row items-center gap-2">
            <Text numberOfLines={1} className="min-w-0 flex-1 text-base text-foreground">
              {item.title}
            </Text>
            {item.status === "waiting" ? (
              <Text className="rounded-md bg-warning px-1.5 py-0.5 font-t3-medium text-xs text-warning-foreground">
                Waiting
              </Text>
            ) : null}
            <Age at={item.updatedAt} />
          </View>
          {item.note ? <ClampedNote key={item.note} text={item.note} /> : null}
          {threads.length > 0 ? <View className="ps-3">{threads.map(renderThread)}</View> : null}
        </>
      ),
    })),
    ...(view.unlinked.length > 0
      ? [{ key: "unlinked", content: <>{view.unlinked.map(renderThread)}</> }]
      : []),
  ];
  return (
    <>
      {/* Each piece of work gets its own card, so In progress reads as separate jobs. */}
      <View className="gap-3">
        {cards.length === 0 ? (
          <SettingsSection title="In progress">
            {errorRow}
            <NotebookRow divided={handbackError !== null}>
              <Text className="text-sm text-foreground-muted">Nothing in progress.</Text>
            </NotebookRow>
          </SettingsSection>
        ) : (
          cards.map((card, index) => (
            <SettingsSection key={card.key} {...(index === 0 ? { title: "In progress" } : {})}>
              {index === 0 ? errorRow : null}
              <NotebookRow divided={index === 0 && handbackError !== null}>
                {card.content}
              </NotebookRow>
            </SettingsSection>
          ))
        )}
      </View>
      {view.done.length > 0 ? (
        <DoneSection
          view={view}
          expanded={doneExpanded}
          onExpandedChange={onDoneExpandedChange}
          error={reopenError}
          disabled={disabled}
          onReopen={(itemId) => onAction({ type: "reopen", itemId })}
          renderThread={renderThread}
        />
      ) : null}
      {view.finished.length > 0 ? (
        <FoldSection
          title="Threads"
          expanded={threadsExpanded}
          onExpandedChange={onThreadsExpandedChange}
        >
          {view.finished.map(renderThread)}
        </FoldSection>
      ) : null}
    </>
  );
}

const FOLD_INSET = Platform.OS === "android" ? "px-4" : "px-2";

/** As on desktop: a bare fold title outside any card, then a light card-free list. */
function FoldSection(props: {
  readonly title: string;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly error?: string | null;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-1">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: props.expanded }}
        onPress={() => props.onExpandedChange(!props.expanded)}
        className={cn("min-h-8 flex-row items-center gap-1.5 active:opacity-70", FOLD_INSET)}
      >
        <Chevron expanded={props.expanded} />
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
          {props.title}
        </Text>
      </Pressable>
      {props.error ? (
        <View className={FOLD_INSET}>
          <NotebookError message={props.error} />
        </View>
      ) : null}
      {props.expanded ? <View className={FOLD_INSET}>{props.children}</View> : null}
    </View>
  );
}

/** Settled items, each with the threads it ran, set apart from the next. */
function DoneSection({
  view,
  expanded,
  onExpandedChange,
  error,
  disabled,
  onReopen,
  renderThread,
}: {
  readonly view: TabProps["view"];
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly error: string | null;
  readonly disabled: boolean;
  readonly onReopen: (itemId: number) => void;
  readonly renderThread: (thread: NotebookThread) => ReactNode;
}) {
  return (
    <FoldSection title="Done" expanded={expanded} onExpandedChange={onExpandedChange} error={error}>
      <View className="gap-2.5">
        {view.done.map(({ item, threads }) => (
          <View key={item.id}>
            <View className="min-h-9 flex-row items-center gap-2">
              <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground-muted">
                {item.title}
              </Text>
              {item.status === "done" ? (
                <Age at={item.updatedAt} />
              ) : (
                <Text className="text-xs text-foreground-muted">Set aside</Text>
              )}
              {canReopenBotItem(item) ? (
                <Button
                  label="Reopen"
                  accessibilityLabel={`Reopen ${item.title}`}
                  size="compact"
                  disabled={disabled}
                  onPress={() => onReopen(item.id)}
                />
              ) : null}
            </View>
            {threads.length > 0 ? <View className="ps-5">{threads.map(renderThread)}</View> : null}
          </View>
        ))}
      </View>
    </FoldSection>
  );
}

/** Every file the bot keeps, newest first. */
function LibraryTab({
  notes,
  onOpenFile,
}: {
  readonly notes: BotProfile["notes"];
  readonly onOpenFile: (file: NotebookFile) => void;
}) {
  if (notes.length === 0) {
    return <Text className="px-2 text-sm text-foreground-muted">No files yet.</Text>;
  }
  const sorted = [...notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <SettingsSection>
      {sorted.map((note, index) => {
        const dot = note.name.lastIndexOf(".");
        const extension = dot > 0 ? note.name.slice(dot + 1).toUpperCase() : null;
        return (
          <NotebookRow key={note.name} divided={index > 0}>
            <FileRow
              title={note.name}
              wrapTitle
              trailing={
                <>
                  {extension ? (
                    <Text className="text-2xs font-t3-medium text-foreground-muted opacity-50">
                      {extension}
                    </Text>
                  ) : null}
                  <Age at={note.updatedAt} />
                </>
              }
              onPress={() => onOpenFile({ kind: "note", name: note.name, title: note.name })}
            />
          </NotebookRow>
        );
      })}
    </SettingsSection>
  );
}

function ProfileTab({
  view,
  disabled,
  onAction,
  sectionError,
  profile,
  onOpenFile,
}: TabProps & {
  readonly profile: BotProfile;
  readonly onOpenFile: (file: NotebookFile) => void;
}) {
  const { notebook, skills } = profile;
  const runError = sectionError("run");
  return (
    <>
      {profile.role.trim() ? (
        <RoleSection key={profile.role} role={profile.role} />
      ) : (
        <SettingsSection title="Role">
          <NotebookRow>
            <Text className="text-sm text-foreground-muted">Not set. Set it on desktop.</Text>
          </NotebookRow>
        </SettingsSection>
      )}
      {notebook.routines.length > 0 ? (
        <SettingsSection title="Routines">
          {runError ? (
            <NotebookRow>
              <NotebookError message={runError} />
            </NotebookRow>
          ) : null}
          {notebook.routines.map((routine, index) => {
            const next = routine.nextDueAt ? botNotebookNextTime(routine.nextDueAt) : "";
            return (
              <NotebookRow key={routine.id} divided={index > 0 || runError !== null}>
                <View className="flex-row items-center gap-1">
                  <View className="min-w-0 flex-1 gap-1">
                    <Text numberOfLines={1} className="text-base text-foreground">
                      {routine.title}
                    </Text>
                    <Text numberOfLines={2} className="text-sm text-foreground-muted">
                      {botScheduleLabel(routine.schedule)}
                      {next ? ` · next ${next}` : ""}
                    </Text>
                  </View>
                  <Menu
                    actions={[{ id: "run", title: "Run now", attributes: { disabled } }]}
                    onPressAction={({ nativeEvent }) => {
                      if (nativeEvent.event === "run")
                        onAction({ type: "run", routineId: routine.id });
                    }}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Actions for ${routine.title}`}
                      className="h-11 w-11 items-center justify-center"
                    >
                      <SymbolView name="ellipsis" size={18} tintColorClassName="accent-icon" />
                    </Pressable>
                  </Menu>
                </View>
              </NotebookRow>
            );
          })}
        </SettingsSection>
      ) : null}
      {skills.length > 0 ? (
        <SettingsSection title="Skills">
          {skills.map((skill, index) => (
            <NotebookRow key={skill.path} divided={index > 0}>
              <FileRow
                title={skill.name}
                detail={skill.description}
                trailing={
                  skill.shared ? (
                    <Text className="text-xs text-foreground-muted">shared</Text>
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
            </NotebookRow>
          ))}
        </SettingsSection>
      ) : null}
      <SettingsSection title="Connectors">
        {view.connectors.length === 0 ? (
          <NotebookRow>
            <Text className="text-sm text-foreground-muted">None yet. Add them on desktop.</Text>
          </NotebookRow>
        ) : (
          view.connectors.map((connector, index) => {
            const status = CONNECTOR_STATUS[connector.status];
            return (
              <NotebookRow key={connector.id} divided={index > 0}>
                <View className="flex-row items-center gap-2">
                  <Text numberOfLines={1} className="min-w-0 flex-1 text-base text-foreground">
                    {connector.name}
                  </Text>
                  <Text className={cn("font-t3-medium text-xs", status.color)}>{status.label}</Text>
                </View>
              </NotebookRow>
            );
          })
        )}
      </SettingsSection>
      {notebook.memory.length > 0 ? <MemorySection memory={notebook.memory} /> : null}
    </>
  );
}

function Age({ at }: { readonly at: string }) {
  return <Text className="text-xs text-foreground-muted tabular-nums">{relativeTime(at)}</Text>;
}

function ThreadRow({
  thread,
  disabled,
  onOpen,
  onHandBack,
}: {
  readonly thread: NotebookThread;
  readonly disabled: boolean;
  readonly onOpen: (threadId: string) => void;
  readonly onHandBack: (threadId: string) => void;
}) {
  const state = botNotebookThreadState(thread.status);
  const title = thread.title ?? "Untitled thread";
  return (
    <View className="flex-row items-center gap-2">
      <Pressable
        accessibilityRole="button"
        onPress={() => onOpen(thread.threadId)}
        className="min-h-9 min-w-0 flex-1 flex-row items-center gap-2 active:opacity-70"
      >
        <Text
          numberOfLines={1}
          className={cn(
            "min-w-0 flex-1 text-sm",
            state === "active" ? "text-foreground" : "text-foreground-muted",
          )}
        >
          {title}
        </Text>
        {thread.takenOver ? null : state === "active" ? (
          <Text className="font-t3-medium text-xs text-adaptive-blue-600-400">Working</Text>
        ) : state === "stopped" ? (
          <Text className="text-xs text-danger-foreground">Stopped</Text>
        ) : (
          <Age at={thread.createdAt} />
        )}
        <Chevron />
      </Pressable>
      {thread.takenOver ? (
        <Button
          label="Hand back"
          accessibilityLabel={`Hand back ${title}`}
          size="compact"
          disabled={disabled}
          onPress={() => onHandBack(thread.threadId)}
        />
      ) : null}
    </View>
  );
}

const MEMORY_PREVIEW_COUNT = 6;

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

function MemorySection({ memory }: { readonly memory: BotNotebook["memory"] }) {
  const [expanded, setExpanded] = useState(false);
  const { nativeTextStyle } = useMarkdownPreviewStyles();
  const shown = expanded ? memory : memory.slice(0, MEMORY_PREVIEW_COUNT);
  return (
    <SettingsSection title="Memory">
      {shown.map((entry, index) => (
        <NotebookRow key={entry.id} divided={index > 0}>
          <SelectableMarkdownText
            markdown={entry.text}
            textStyle={nativeTextStyle}
            onLinkPress={openWebLink}
          />
        </NotebookRow>
      ))}
      {memory.length > MEMORY_PREVIEW_COUNT ? (
        <NotebookRow divided>
          <FoldRow
            expanded={expanded}
            label={expanded ? "Show less" : "Show all"}
            onPress={() => setExpanded(!expanded)}
          />
        </NotebookRow>
      ) : null}
    </SettingsSection>
  );
}

function FileRow(props: {
  readonly title: string;
  /** Shows the whole name instead of cutting it to one line. */
  readonly wrapTitle?: boolean;
  readonly detail?: string;
  readonly trailing: ReactNode;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      className="gap-1 active:opacity-70"
    >
      <View className="flex-row items-center gap-2">
        <SymbolView name="doc.text" size={15} tintColorClassName="accent-icon-muted" />
        <Text
          numberOfLines={props.wrapTitle ? undefined : 1}
          className="min-w-0 flex-1 text-base text-foreground"
        >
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

function FoldRow(props: {
  readonly expanded: boolean;
  readonly label: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.expanded }}
      onPress={props.onPress}
      className="min-h-8 flex-row items-center gap-2 active:opacity-70"
    >
      <Text className="flex-1 text-sm text-foreground-muted">{props.label}</Text>
      <Chevron expanded={props.expanded} />
    </Pressable>
  );
}

function Chevron({ expanded = false }: { readonly expanded?: boolean }) {
  return (
    <SymbolView
      name={expanded ? "chevron.down" : "chevron.right"}
      size={12}
      tintColorClassName="accent-icon-muted"
    />
  );
}
