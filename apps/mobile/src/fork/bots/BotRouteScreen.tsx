import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { plainPreview } from "@t3tools/fork-client/text";
import { KeyboardAwareLegendList } from "@legendapp/list/keyboard";
import type { LegendListRef } from "@legendapp/list/react-native";
import Animated from "react-native-reanimated";
import { useResolveClassNames } from "uniwind";
import { themeColorWithContrast } from "../../lib/mobileTheme";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  BotActivity,
  BotChatMessage,
  BotChatRow,
  BotChatView,
  BotQuestion,
  BotQuestionAnswer,
  PendingBotMessage,
  ShownBotMessage,
} from "@t3tools/fork-client/bots";
import {
  botFailureLabel,
  hasExpandableText,
  botFailureTime,
  botRoutineNote,
  groupBotChat,
  resolveRoutineWorkerStatus,
  withPendingMessages,
} from "@t3tools/fork-client/bots";
import { invalidatesBot } from "@t3tools/fork-client/sse";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import type * as React from "react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  Alert,
  AppState,
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { mSource, useMessages } from "gt-react-native";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { formatWorkingDurationLabel } from "@t3tools/client-runtime/state/models";
import { KeyboardStickyView } from "react-native-keyboard-controller";

import { useComposerBottomInset } from "../../components/ComposerSurface";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useMarkdownPreviewStyles } from "../../features/files/FileMarkdownPreview";
import { useAdaptiveWorkspaceLayout } from "../../features/layout/AdaptiveWorkspaceLayout";
import { useAndroidWorkspaceBack } from "../../features/layout/workspace/useAndroidWorkspaceNavigation";
import { useOpenThreadLink } from "../../features/threads/useOpenThreadLink";
import { useVisibleSecondClock } from "../../features/threads/use-visible-second-clock";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { ANDROID_READING_MAX_WIDTH, CHAT_CONTENT_MAX_WIDTH } from "../../lib/layout";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { deriveBottomControlInsets, type NativeLayoutMetrics } from "../../lib/reserved-regions";
import { NativeLayoutObserver } from "../../native/NativeLayoutObserver";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { useDeviceType, useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { NativeScrollViewMarker } from "../../native/NativeScrollViewMarker";
import { useEnvironmentServerConfig } from "../../state/entities";
import { getComposerDraftSnapshot, setComposerDraftText } from "../../state/use-composer-drafts";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { useEnvironments } from "../../state/environments";
import { asForkError, forkRequest, subscribeToForkEvents } from "../forkApi";
import { useStableCallback } from "../../lib/useStableCallback";
import { useForkResource } from "../useForkResource";
import {
  BotWorkspaceInspector,
  botWorkspaceThreadLabel,
  useBotWorkspaceThreadStates,
} from "./BotWorkspaceRouteScreen";
import { useOpenBotWorkspace } from "./botWorkspaceNavigation";
import { BotUserMarkdown } from "./BotUserMarkdown";
import { BotAssistantMarkdown } from "./BotAssistantMarkdown";
import { appendBotCitation } from "./botCitation";
import { botDraftKey } from "./botDraftKey";
import { BotCard, BotCardAction, GROUP_RADIUS } from "./BotCard";
import { BotInboxCard } from "./BotInboxCard";
import { failPendingBotSend, sendPendingBotMessage } from "./botComposerSend";
import { BotComposer } from "./BotComposer";
import { botFileLink } from "./botFileLink";
import { BotMessageAttachments } from "./BotMessageAttachments";
import { activateBotRender, emptyBotRenderPool, updateBotRenderPool } from "./botRenderPool";
import { BotMessageRenders } from "./BotMessageRenders";
import { ClampedRoutineReports } from "./ClampedRoutineReports";
import type { ContinueInThreadTarget } from "./ContinueInThreadSheet";
import { useBotThreadLinkStatus } from "./useBotThreadLinkStatus";
import { botStep } from "./botStep";
import { BotStepIcon } from "./BotStepIcon";
import { useBotChatPaging } from "@t3tools/fork-client/useBotChatPaging";
import {
  THREAD_FEED_MAINTAIN_SCROLL_AT_END,
  THREAD_FEED_MAINTAIN_SCROLL_AT_END_THRESHOLD,
} from "../../features/threads/threadFeedEndFollow";

export type BotParams = {
  readonly environmentId: string;
  readonly botId: string;
};

function BotChatScrollView(props: React.ComponentPropsWithRef<typeof Animated.ScrollView>) {
  return (
    <NativeScrollViewMarker style={{ flex: 1 }}>
      <Animated.ScrollView {...props} />
    </NativeScrollViewMarker>
  );
}

function botChatRowKey(row: BotChatRow) {
  return row.kind === "message" ? row.message.id : row.id;
}

function botChatRowType(row: BotChatRow) {
  return row.kind;
}

function BotChatRowSeparator() {
  return <View className="h-4" />;
}

export function BotRouteScreen({ route }: StaticScreenProps<BotParams>) {
  return (
    <BotRoute
      key={`${route.params.environmentId}:${route.params.botId}`}
      environmentId={EnvironmentId.make(route.params.environmentId)}
      botId={route.params.botId}
    />
  );
}

/** A bot's chat, as the desktop bot page shows it: its posts, its questions, and a composer. */
function BotRoute(props: { readonly environmentId: EnvironmentId; readonly botId: string }) {
  const { environmentId, botId } = props;
  const navigation = useNavigation();
  const returnToList = useAndroidWorkspaceBack();
  const { layout } = useAdaptiveWorkspaceLayout();
  const openWorkspace = useOpenBotWorkspace();
  const [workspaceInspector, setWorkspaceInspector] = useState(false);
  const openThreadRef = useOpenThreadLink(environmentId);
  const composerBottomInset = useComposerBottomInset();
  const deviceType = useDeviceType();
  const usesNativeWorkspaceColumns = useNativeWorkspaceColumnsSupported();
  const [screenMetrics, setScreenMetrics] = useState<NativeLayoutMetrics | null>(null);
  const columnMetrics = useNativeColumnLayoutMetrics();
  const controlInsets = deriveBottomControlInsets(
    usesNativeWorkspaceColumns ? columnMetrics : screenMetrics,
  );
  const [composerFocused, setComposerFocused] = useState(false);
  const [dockHeight, setDockHeight] = useState(0);
  const [pending, setPending] = useState<ReadonlyArray<PendingBotMessage>>([]);
  const retries = useRef(new Set<string>());
  const connected = useRemoteEnvironmentRuntime(environmentId)?.connectionState === "connected";
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<FilePreviewSource | null>(null);
  const listRef = useRef<LegendListRef>(null);

  const detail = useForkResource<BotChatView>(
    environmentId,
    `/bots/bot?botId=${encodeURIComponent(botId)}&view=chat`,
    (event) => invalidatesBot(event, botId, "chat"),
  );
  const data = detail.data;
  const openContinue = useStableCallback((target: ContinueInThreadTarget) => {
    if (!data || !connected || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
      return;
    navigation.dispatch(
      StackActions.push("BotContinueInThread", {
        environmentId,
        botId,
        botName: data.bot.name,
        ...target,
      }),
    );
  });
  const onContinue = connected && canOperate && data ? openContinue : undefined;
  const paging = useBotChatPaging(environmentId, botId, data, forkRequest);
  const persistedChat = paging.chat;
  const [renderPool, setRenderPool] = useState(() =>
    updateBotRenderPool(emptyBotRenderPool, data?.chat ?? []),
  );
  const [renderChat, setRenderChat] = useState(data?.chat);
  const activeRenderPool =
    renderChat === data?.chat ? renderPool : updateBotRenderPool(renderPool, data?.chat ?? []);
  if (renderChat !== data?.chat) {
    setRenderChat(data?.chat);
    setRenderPool(activeRenderPool);
  }
  const activateRender = useStableCallback((key: string) =>
    setRenderPool((pool) => activateBotRender(pool, key)),
  );
  useMarkSeen(environmentId, botId, persistedChat);

  const openThread = useStableCallback((threadId: string) =>
    openThreadRef(scopeThreadRef(environmentId, ThreadId.make(threadId))),
  );
  const onLinkPress = useStableCallback((href: string) => {
    const link = parseThreadLinkHref(href);
    if (link) {
      openThreadRef(scopeThreadRef(link.environmentId ?? environmentId, link.threadId));
      return;
    }
    const file = data
      ? botFileLink(href, {
          environmentId,
          workThreadId: data.bot.workThreadId,
          workspacePath: data.workspacePath,
        })
      : null;
    if (file?.screen === "ThreadFile") {
      navigation.navigate(file.screen, file.params);
      return;
    }
    if (file?.screen === "NewTaskFile") {
      navigation.navigate(file.screen, file.params);
      return;
    }
    void tryOpenWebLink(href, "markdown-link");
  });

  const cite = useStableCallback((citation: AssistantCitation) => {
    const key = botDraftKey(environmentId, botId);
    const next = appendBotCitation(getComposerDraftSnapshot(key).text, citation);
    if (next === null) {
      Dialog.alert(
        "Could not add quote",
        "This quote would make the message too long to send. Shorten the draft or select less text.",
      );
      return;
    }
    setComposerDraftText(key, next);
  });

  const rows = groupBotChat(withPendingMessages(persistedChat, pending), "last");
  // The server starts the bot's turn before it answers, so the message shows before that.
  const showPending = (entry: PendingBotMessage) => {
    const confirmedIds = new Set(persistedChat.map((message) => message.id));
    setPending((current) => [
      ...current.filter((other) => !other.messageId || !confirmedIds.has(other.messageId)),
      entry,
    ]);
    void listRef.current?.scrollToEnd({ animated: false });
  };
  const confirmSent = (key: string, messageId: string) => {
    setPending((current) =>
      current.map((entry) => (entry.key === key ? { ...entry, messageId } : entry)),
    );
  };
  const reportSendError = (message: string | null, pendingKey?: string) => {
    if (pendingKey !== undefined) {
      setPending((current) => failPendingBotSend(current, pendingKey));
    }
    setError(message);
  };
  const retry = useStableCallback(async (entry: PendingBotMessage) => {
    if (
      retries.current.has(entry.key) ||
      !connected ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    retries.current.add(entry.key);
    setError(null);
    setPending((current) =>
      current.map((other) => (other.key === entry.key ? { ...other, failed: false } : other)),
    );
    try {
      confirmSent(entry.key, await sendPendingBotMessage(environmentId, botId, entry));
    } catch (cause) {
      reportSendError(asForkError(cause).message, entry.key);
    }
    retries.current.delete(entry.key);
  });
  const cancelWaiting = useStableCallback(async (message: ShownBotMessage) => {
    const pendingEntry = message.pending;
    if (pendingEntry) {
      setPending((current) => current.filter((other) => other.key !== pendingEntry.key));
    }
    const serverMessageId = pendingEntry ? pendingEntry.messageId : message.id;
    if (
      !serverMessageId ||
      !connected ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    setError(null);
    await forkRequest(environmentId, "/bots/chat/cancel", {
      method: "POST",
      body: { botId, messageId: serverMessageId },
    })
      .then(() => detail.refresh())
      .catch((cause: unknown) => setError(asForkError(cause).message));
  });
  const stopTurn = useStableCallback(async () => {
    if (!connected || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      return;
    }
    setError(null);
    await forkRequest(environmentId, "/bots/stop", {
      method: "POST",
      body: { botId },
    })
      .then(() => detail.refresh())
      .catch((cause: unknown) => setError(asForkError(cause).message));
  });
  const setPaused = (paused: boolean) => {
    setError(null);
    void forkRequest(environmentId, "/bots/pause", {
      method: "POST",
      body: { botId, paused },
    }).catch((cause: unknown) => setError(asForkError(cause).message));
  };

  const workThreadId = data?.bot.workThreadId ?? null;
  const status = data?.bot.paused ? "Paused" : null;
  const { environments } = useEnvironments();
  const environmentLabel = environments.find(
    (environment) => environment.environmentId === environmentId,
  )?.label;
  const config = useEnvironmentServerConfig(environmentId);
  const selection = data?.bot.modelSelection;
  const provider = config?.providers.find((entry) => entry.instanceId === selection?.instanceId);
  const model = provider?.models.find((entry) => entry.slug === selection?.model);
  const modelLabel = model
    ? (resolveModelShortName(model, provider?.driver) ?? model.name)
    : selection?.model;
  const subtitle = [environmentLabel, modelLabel, status].filter(Boolean).join(" · ");
  const contentMaxWidth =
    Platform.OS === "android"
      ? ANDROID_READING_MAX_WIDTH
      : layout.usesSplitView
        ? CHAT_CONTENT_MAX_WIDTH
        : undefined;
  // LegendList does not invalidate visible rows when only the renderItem closure changes.
  const workspacePath = data?.workspacePath ?? "";
  const listAppearance = {
    workThreadId,
    workspacePath,
    contentMaxWidth,
    activeRenders: activeRenderPool.active,
    onContinue,
  };
  const questions = data?.questions ?? [];
  const { height: windowHeight } = useWindowDimensions();

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={data?.bot.name ?? ""}
        subtitle={subtitle}
        onBack={layout.usesSplitView ? undefined : returnToList}
        actions={[
          ...(workThreadId === null
            ? []
            : [
                {
                  accessibilityLabel: "Work thread",
                  icon: "arrow.up.right.square" as const,
                  onPress: () => openThread(workThreadId),
                },
              ]),
          {
            accessibilityLabel: "Workspace",
            icon: "sidebar.right",
            onPress: () =>
              openWorkspace({ environmentId, botId }, () => setWorkspaceInspector(true)),
          },
        ]}
      />
      {workspaceInspector ? (
        <BotWorkspaceInspector
          environmentId={environmentId}
          botId={botId}
          botName={data?.bot.name}
        />
      ) : null}
      <ScreenContent>
        {!usesNativeWorkspaceColumns ? <NativeLayoutObserver onChange={setScreenMetrics} /> : null}
        {data ? (
          // oxlint-disable-next-line t3code/require-registered-list-scroll -- BotChatScrollView is passed only on iOS, where the native header needs it.
          <KeyboardAwareLegendList
            ref={listRef}
            style={{ flex: 1 }}
            {...(Platform.OS === "ios" ? { ScrollViewComponent: BotChatScrollView } : {})}
            applyWorkaroundForContentInsetHitTestBug
            contentInsetAdjustmentBehavior="automatic"
            keyboardOffset={composerBottomInset}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            keyboardLiftBehavior="whenAtEnd"
            scrollsChildToFocus={false}
            maintainScrollAtEnd={THREAD_FEED_MAINTAIN_SCROLL_AT_END}
            maintainScrollAtEndThreshold={THREAD_FEED_MAINTAIN_SCROLL_AT_END_THRESHOLD}
            maintainVisibleContentPosition
            alignItemsAtEnd
            initialScrollAtEnd
            estimatedItemSize={120}
            onStartReached={paging.beforeSeq === null ? undefined : paging.loadOlder}
            onStartReachedThreshold={0.25}
            data={rows}
            extraData={listAppearance}
            keyExtractor={botChatRowKey}
            getItemType={botChatRowType}
            ItemSeparatorComponent={BotChatRowSeparator}
            contentContainerStyle={{
              paddingHorizontal: 16,
              paddingTop: 8,
              paddingBottom: dockHeight + 16,
            }}
            ListHeaderComponent={
              paging.loadingOlder || paging.olderFailed ? (
                <View className="items-center pb-4">
                  {paging.loadingOlder ? (
                    <AppActivityIndicator colorClassName="accent-icon" />
                  ) : (
                    <Button label="Retry" tone="text" onPress={paging.loadOlder} />
                  )}
                </View>
              ) : null
            }
            ListEmptyComponent={
              <EmptyState
                title="No messages yet"
                detail={`Write to ${data.bot.name} below.`}
                variant="plain"
              />
            }
            ListFooterComponent={
              data.workingSince !== null ? (
                <View className="w-full self-center pt-4" style={{ maxWidth: contentMaxWidth }}>
                  <WorkingRow
                    environmentId={environmentId}
                    botId={botId}
                    data={data}
                    onOpen={openThread}
                  />
                </View>
              ) : null
            }
            renderItem={({ item }) => (
              <View className="w-full self-center" style={{ maxWidth: contentMaxWidth }}>
                <ChatRow
                  row={item}
                  activeRenders={activeRenderPool.active}
                  onActivateRender={activateRender}
                  environmentId={environmentId}
                  botId={botId}
                  botName={data.bot.name}
                  workThreadId={workThreadId}
                  workspacePath={workspacePath}
                  openThread={openThread}
                  onContinue={onContinue}
                  onRetry={connected && canOperate ? retry : undefined}
                  onCancel={connected && canOperate ? cancelWaiting : undefined}
                  onCite={cite}
                  onLinkPress={onLinkPress}
                  onPressPreview={setPreview}
                />
              </View>
            )}
          />
        ) : (
          <View className="flex-1 items-center px-4 pt-2">
            {detail.error ? (
              <View className="w-full items-center gap-3">
                <EmptyState
                  title="Couldn't load this bot"
                  detail={detail.error.message}
                  variant="plain"
                />
                <Button label="Retry" tone="text" onPress={detail.refresh} />
              </View>
            ) : (
              <AppActivityIndicator className="my-12" colorClassName="accent-icon" />
            )}
          </View>
        )}
        <KeyboardStickyView
          enabled={deviceType !== "duo-unfolded" || composerFocused}
          pointerEvents="box-none"
          style={{ position: "absolute", bottom: 0, left: 0, right: 0, top: 0 }}
          offset={{ closed: 0, opened: composerBottomInset }}
        >
          <View
            pointerEvents="box-none"
            onLayout={(event) => setDockHeight(event.nativeEvent.layout.height)}
            style={{
              position: "absolute",
              bottom: controlInsets.bottom,
              left: controlInsets.left,
              right: controlInsets.right,
            }}
          >
            <View className="w-full gap-2 self-center px-3" style={{ maxWidth: contentMaxWidth }}>
              {error ? (
                <Text selectable className="px-1 text-sm text-danger-foreground">
                  {error}
                </Text>
              ) : null}
              {questions.length > 0 ? (
                <ApprovalDock
                  environmentId={environmentId}
                  botId={botId}
                  questions={questions}
                  maxHeight={Math.round(windowHeight * 0.32)}
                />
              ) : null}
              {data?.bot.paused ? (
                <View
                  className="flex-row items-center gap-3 border-continuous bg-grouped-card px-3.5 py-2.5"
                  style={{ borderRadius: GROUP_RADIUS }}
                >
                  <SymbolView
                    name="slash.circle"
                    size={16}
                    tintColorClassName="accent-icon-muted"
                  />
                  <Text className="flex-1 text-sm text-foreground-muted">
                    Paused. It reads your messages when it resumes.
                  </Text>
                  <Button size="compact" label="Resume" onPress={() => setPaused(false)} />
                </View>
              ) : null}
            </View>
            <BotComposer
              environmentId={environmentId}
              botId={botId}
              botName={data?.bot.name}
              workingSince={data?.workingSince ?? null}
              onStop={connected && canOperate ? stopTurn : undefined}
              bottomInset={composerBottomInset}
              contentMaxWidth={contentMaxWidth}
              onFocusChange={setComposerFocused}
              onPressPreview={setPreview}
              onPending={showPending}
              onSent={confirmSent}
              onError={reportSendError}
            />
          </View>
        </KeyboardStickyView>
      </ScreenContent>
      <FilePreviewModal source={preview} onRequestClose={() => setPreview(null)} />
    </View>
  );
}

function mergeRecentActivities(
  base: ReadonlyArray<BotActivity>,
  pushed: ReadonlyArray<BotActivity>,
): ReadonlyArray<BotActivity> {
  const result: BotActivity[] = [];
  for (const entry of [...base, ...pushed]) {
    const key = `${entry.threadId}:${entry.text}`;
    const existing = result.findIndex((item) => `${item.threadId}:${item.text}` === key);
    if (existing !== -1) result.splice(existing, 1);
    result.push(entry);
  }
  return result.slice(-5);
}

/** Recent step lines for the current working span, combining read data with live SSE pushes. */
function useRecentActivities(
  environmentId: EnvironmentId,
  botId: string,
  data: BotChatView | null,
): ReadonlyArray<BotActivity> {
  const [pushed, setPushed] = useState<{
    readonly read: BotChatView | null;
    readonly items: ReadonlyArray<BotActivity>;
  }>({ read: data, items: [] });
  const onActivity = useEffectEvent((activity: BotActivity) =>
    setPushed((previous) => {
      const prior = previous.read === data ? previous.items : [];
      return { read: data, items: mergeRecentActivities(prior, [activity]) };
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the server's live status lines for this bot's turn
  useEffect(
    () =>
      subscribeToForkEvents(environmentId, (event) => {
        if (
          event.type === "bot-activity" &&
          event.botId === botId &&
          event.text !== undefined &&
          event.threadId !== undefined
        ) {
          onActivity({
            text: event.text,
            threadId: event.threadId,
            ...(event.step === undefined ? {} : { step: event.step }),
          });
        }
      }),
    [environmentId, botId],
  );
  const base =
    data?.recentActivity && data.recentActivity.length > 0
      ? data.recentActivity
      : data?.activity
        ? [data.activity]
        : [];
  return mergeRecentActivities(base, pushed.read === data ? pushed.items : []);
}

/** Tells the server the user has seen the bot's latest post, here or when the app comes back. */
function useMarkSeen(
  environmentId: EnvironmentId,
  botId: string,
  chat: ReadonlyArray<BotChatMessage>,
) {
  const focused = useIsFocused();
  const lastPostId = chat.findLast((message) => message.role !== "user")?.id ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the seen post to the server while the screen shows it
  useEffect(() => {
    if (!focused || lastPostId === null) return;
    const markSeen = () => {
      if (AppState.currentState !== "active") return;
      void forkRequest(environmentId, "/bots/seen", { method: "POST", body: { botId } }).catch(
        () => undefined,
      );
    };
    markSeen();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") markSeen();
    });
    return () => subscription.remove();
  }, [environmentId, botId, lastPostId, focused]);
}

type BotReplyProps = {
  readonly botName: string;
  readonly textFirst?: boolean;
  readonly onContinue?: ((target: ContinueInThreadTarget) => void) | undefined;
  readonly message: ShownBotMessage;
  readonly activeRenders: ReadonlySet<string>;
  readonly onActivateRender: (key: string) => void;
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly workThreadId: string | null;
  readonly workspacePath: string;
  readonly onCite: (citation: AssistantCitation) => void;
  readonly onLinkPress: (href: string) => void;
  readonly onPressPreview: (source: FilePreviewSource) => void;
};

type ChatLineProps = BotReplyProps & {
  readonly onRetry: ((entry: PendingBotMessage) => void) | undefined;
  readonly onCancel: ((message: ShownBotMessage) => void) | undefined;
};

function RoutineWorkersMenu({
  environmentId,
  workers,
  workThreadId,
  hasReports,
  hasReportText,
  combinedText,
  openThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly workers: NonNullable<Extract<BotChatRow, { kind: "routine" }>["workers"]>;
  readonly workThreadId: string | null;
  readonly hasReports: boolean;
  readonly hasReportText: boolean;
  readonly combinedText: string;
  readonly openThread: (threadId: string) => void;
}) {
  const liveStates = useBotWorkspaceThreadStates(
    environmentId,
    workers.map((worker) => worker.threadId),
  );
  const actions = [
    ...(hasReportText ? [{ id: "copy-report", title: "Copy report" }] : []),
    ...workers.map((entry) => {
      const state = resolveRoutineWorkerStatus(entry.status, liveStates.get(entry.threadId));
      return {
        id: entry.threadId,
        title: entry.title || "Worker",
        subtitle: `${botWorkspaceThreadLabel(state, entry.status)} · ${formatCompactRelativeTime(entry.updatedAt, mSource)}`,
      };
    }),
    ...(workThreadId === null ? [] : [{ id: "bot-work-thread", title: "Bot work thread" }]),
  ];
  return (
    <Menu
      actions={actions}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "copy-report") {
          copyTextWithHaptic(combinedText);
        } else if (nativeEvent.event === "bot-work-thread" && workThreadId !== null) {
          openThread(workThreadId);
        } else {
          openThread(nativeEvent.event);
        }
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={hasReports ? "Routine actions" : "Open thread"}
        hitSlop={12}
        className="size-11 items-center justify-center rounded-md active:opacity-50"
      >
        <SymbolView
          name={hasReports ? "ellipsis" : "arrow.up.right.square"}
          size={15}
          tintColorClassName="accent-icon-muted"
        />
      </Pressable>
    </Menu>
  );
}

function ChatRow({
  row,
  openThread,
  onContinue,
  ...lineProps
}: Omit<ChatLineProps, "message"> & {
  readonly row: BotChatRow;
  readonly openThread: (threadId: string) => void;
}) {
  const { workThreadId } = lineProps;
  if (row.kind === "handoff" || row.kind === "sent") {
    return <BotInboxCard row={row} time={chatTime(row.message.createdAt)} />;
  }
  if (row.kind === "event") {
    return (
      <BotCard
        icon={<SymbolView name="info.circle" size={13} tintColorClassName="accent-icon-muted" />}
        title={row.text}
        meta={chatTime(row.createdAt)}
      />
    );
  }
  const viewThread =
    workThreadId === null ? null : (
      <BotCardAction
        accessibilityLabel="Open thread"
        icon="arrow.up.right.square"
        onPress={() => openThread(workThreadId)}
      />
    );
  if (row.kind === "routine") {
    const lastReport = row.reports.at(-1);
    const workers = row.workers ?? [];
    const hasReports = lastReport !== undefined;
    const combinedText = row.reports
      .map((report) => report.text)
      .filter(Boolean)
      .join("\n\n");
    const hasReportText = combinedText.trim().length > 0;
    const singleThreadId = workers[0]?.threadId ?? workThreadId;
    const singleActions = [
      ...(hasReportText ? [{ id: "copy-report", title: "Copy report" }] : []),
      ...(singleThreadId === null ? [] : [{ id: singleThreadId, title: "Open thread" }]),
    ];
    const openAction =
      workers.length > 1 ? (
        <RoutineWorkersMenu
          environmentId={lineProps.environmentId}
          workers={workers}
          workThreadId={workThreadId}
          hasReports={hasReports}
          hasReportText={hasReportText}
          combinedText={combinedText}
          openThread={openThread}
        />
      ) : singleActions.length === 0 ? null : !hasReports && singleThreadId !== null ? (
        <BotCardAction
          accessibilityLabel="Open thread"
          icon="arrow.up.right.square"
          onPress={() => openThread(singleThreadId)}
        />
      ) : (
        <Menu
          actions={singleActions}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "copy-report") {
              copyTextWithHaptic(combinedText);
            } else {
              openThread(nativeEvent.event);
            }
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={hasReports ? "Routine actions" : "Open thread"}
            hitSlop={12}
            className="size-11 items-center justify-center rounded-md active:opacity-50"
          >
            <SymbolView
              name={hasReports ? "ellipsis" : "arrow.up.right.square"}
              size={15}
              tintColorClassName="accent-icon-muted"
            />
          </Pressable>
        </Menu>
      );
    const note = botRoutineNote(row);
    const time = botFailureTime(row.start, row.end, chatTime, minuteTime);
    return (
      <BotCard
        icon={<SymbolView name="clock" size={13} tintColorClassName="accent-icon-muted" />}
        title={row.title}
        meta={note ? `${time} · ${note}` : time}
        headerActions={
          <>
            {lastReport && onContinue ? (
              <BotCardAction
                icon="arrow.uturn.forward"
                accessibilityLabel="Continue in thread"
                onPress={() =>
                  onContinue({
                    messageId: lastReport.id,
                    contextLabel: row.title,
                    preview: plainPreview(combinedText).replace(/\s+/g, " "),
                  })
                }
              />
            ) : null}
            {openAction}
          </>
        }
      >
        {lastReport ? (
          <ClampedRoutineReports>
            <View className="gap-3">
              {row.reports.map((report) => (
                <BotReply key={report.id} {...lineProps} message={report} textFirst />
              ))}
            </View>
          </ClampedRoutineReports>
        ) : null}
      </BotCard>
    );
  }
  if (row.kind === "failure") {
    return (
      <BotEndingCard
        row={row}
        viewThread={viewThread}
        meta={botFailureTime(row.start, row.end, chatTime, minuteTime)}
      />
    );
  }
  return (
    <View className="gap-2">
      {row.timeBreak ? (
        <Text className="pt-2 text-center text-xs text-foreground-muted tabular-nums opacity-70">
          {chatTime(row.message.createdAt)}
        </Text>
      ) : null}
      <ChatLine {...lineProps} message={row.message} onContinue={onContinue} />
    </View>
  );
}

function ChatLine(props: ChatLineProps) {
  return props.message.role === "user" ? <UserChatLine {...props} /> : <BotReply {...props} />;
}

function UserChatLine(props: ChatLineProps) {
  const { message, onRetry, onCancel } = props;
  const { nativeTextStyle } = useMarkdownPreviewStyles();
  const linkCustomization = useBotThreadLinkStatus(message.text, props.environmentId);
  const userStyle = useResolveClassNames("text-user-bubble-foreground bg-user-bubble");
  const userCodeStyle = useResolveClassNames("text-md-user-code-text bg-md-user-code-bg");
  const userFenceStyle = useResolveClassNames("bg-md-user-fence-bg");
  const userInlineCodeStyle = useResolveClassNames("text-user-bubble-foreground-muted");
  const userLinkStyle = useResolveClassNames("text-md-link");
  const userColor = String(userStyle.color);
  return (
    <View className="max-w-[88%] gap-1 self-end">
      {message.attachments?.length ? (
        <BotMessageAttachments
          messageId={message.id}
          environmentId={props.environmentId}
          attachments={message.attachments}
          pending={message.pending !== undefined}
          onPressPreview={props.onPressPreview}
        />
      ) : null}
      {message.text !== "" ? (
        <View className="self-end rounded-2xl bg-user-bubble px-3.5 py-2.5">
          <BotUserMarkdown
            markdown={message.text}
            userMessage
            textStyle={{
              ...nativeTextStyle,
              color: userColor,
              strongColor: userColor,
              mutedColor: userColor,
              fileTextColor: userColor,
              quoteMarkerColor: userColor,
              dividerColor: userColor,
              linkColor: themeColorWithContrast(
                String(userLinkStyle.color),
                String(userStyle.backgroundColor),
              ),
              inlineCodeColor: String(userInlineCodeStyle.color),
              codeColor: String(userCodeStyle.color),
              codeBackgroundColor: String(userCodeStyle.backgroundColor),
              codeBlockBackgroundColor: String(userFenceStyle.backgroundColor),
            }}
            onLinkPress={props.onLinkPress}
            linkCustomization={linkCustomization}
          />
        </View>
      ) : null}
      {message.pending?.failed ? (
        <View className="flex-row items-center gap-1.5 self-end pe-1">
          <Text className="text-xs text-danger-foreground">Not sent ·</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: !onRetry }}
            disabled={!onRetry}
            onPress={() => {
              if (message.pending) onRetry?.(message.pending);
            }}
            className="active:opacity-70 disabled:opacity-50"
          >
            <Text className="font-t3-medium text-xs text-foreground">Retry</Text>
          </Pressable>
          {onCancel ? (
            <>
              <Text className="text-xs text-foreground-muted">·</Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => onCancel(message)}
                className="active:opacity-70"
              >
                <Text className="text-xs text-foreground-muted">Cancel</Text>
              </Pressable>
            </>
          ) : null}
        </View>
      ) : message.turnRunId === null ? (
        <View className="flex-row items-center gap-1.5 self-end pe-1">
          <Text className="text-xs text-foreground-muted">Waiting for the bot</Text>
          {onCancel ? (
            <>
              <Text className="text-xs text-foreground-muted">·</Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => onCancel(message)}
                className="active:opacity-70"
              >
                <Text className="text-xs text-foreground">Cancel</Text>
              </Pressable>
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function BotReply(props: BotReplyProps) {
  const { message, onContinue } = props;
  const renders = message.renders ?? [];
  const attachments = message.attachments ?? [];
  if (message.text === "" && renders.length === 0 && attachments.length === 0) return null;
  const pages =
    renders.length > 0 ? (
      <BotMessageRenders
        environmentId={props.environmentId}
        workThreadId={props.workThreadId === null ? undefined : ThreadId.make(props.workThreadId)}
        botId={props.botId}
        botName={props.botName}
        renders={renders}
        messageId={message.id}
        activeRenders={props.activeRenders}
        onActivate={props.onActivateRender}
      />
    ) : null;
  const markdown =
    message.text !== "" ? (
      <BotAssistantMarkdown
        markdown={message.text}
        messageId={message.id}
        environmentId={props.environmentId}
        botId={props.botId}
        workThreadId={props.workThreadId}
        workspacePath={props.workspacePath}
        onLinkPress={props.onLinkPress}
        onPressPreview={props.onPressPreview}
        onCite={props.onCite}
      />
    ) : null;
  return (
    <View className="gap-3">
      {props.textFirst ? markdown : pages}
      {props.textFirst ? pages : markdown}
      {attachments.length > 0 ? (
        <BotMessageAttachments
          messageId={message.id}
          environmentId={props.environmentId}
          attachments={attachments}
          pending={message.pending !== undefined}
          onPressPreview={props.onPressPreview}
        />
      ) : null}
      {!props.textFirst && message.pending === undefined ? (
        <View className="min-h-11 flex-row items-center gap-1">
          {message.text.trim() ? (
            <BotCardAction
              icon="doc.on.doc"
              accessibilityLabel="Copy reply"
              onPress={() => copyTextWithHaptic(message.text)}
            />
          ) : null}
          {onContinue ? (
            <BotCardAction
              icon="arrow.uturn.forward"
              accessibilityLabel="Continue in thread"
              onPress={() =>
                onContinue({
                  messageId: message.id,
                  contextLabel: "Bot reply",
                  preview: plainPreview(message.text).replace(/\s+/g, " "),
                })
              }
            />
          ) : null}
          <Text className="text-xs text-foreground-muted tabular-nums opacity-70">
            {chatTime(message.createdAt)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function minuteTime(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** "14:49", "Yesterday 09:10" or "Nov 26 18:05". */
function chatTime(iso: string) {
  const date = new Date(iso);
  const time = minuteTime(iso);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return time;
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `Yesterday ${time}`;
  const day = date.toLocaleDateString([], {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
  return `${day} ${time}`;
}

function WorkingRow(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly data: BotChatView;
  readonly onOpen: (threadId: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const steps = useRecentActivities(props.environmentId, props.botId, props.data);
  const latest = steps.at(-1) ?? null;
  const messages = useMessages();
  const parsedSteps = steps.map((entry) => ({
    entry,
    step: botStep(entry.step, props.data.workspacePath, messages),
  }));
  const latestStep = parsedSteps.at(-1)?.step;
  const latestLabel = latestStep?.label ?? latest?.text;
  const nowMs = toServerClock(props.environmentId, useVisibleSecondClock(true));
  const elapsed =
    props.data.workingSince === null
      ? null
      : formatWorkingDurationLabel(nowMs - Date.parse(props.data.workingSince), messages);
  const targetThreadId = latest?.threadId ?? props.data.bot.workThreadId;
  const canExpand = steps.length > 0 || targetThreadId !== null;

  return (
    <View className="gap-2">
      <View className="flex-row items-center gap-2 px-1">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          disabled={!canExpand}
          onPress={() => setExpanded((open) => !open)}
          className="min-w-0 flex-1 flex-row items-center gap-2 active:opacity-70"
        >
          <BotStepIcon icon={latestStep?.icon} highlighted />
          <Text className="flex-1 text-sm text-foreground-muted" numberOfLines={1}>
            {latestLabel ? `Working · ${latestLabel}` : "Working"}
          </Text>
          {elapsed !== null ? (
            <Text className="text-xs text-foreground-muted tabular-nums opacity-70">{elapsed}</Text>
          ) : null}
          {canExpand ? (
            <SymbolView
              name="chevron.down"
              size={11}
              tintColorClassName="accent-icon-muted"
              style={{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }}
            />
          ) : null}
        </Pressable>
      </View>
      {expanded && canExpand ? (
        <View
          className="gap-2 border-continuous bg-grouped-card px-3.5 py-2.5"
          style={{ borderRadius: GROUP_RADIUS }}
        >
          {parsedSteps.map(({ entry, step }, index) => (
            <View key={`${entry.threadId}:${entry.text}`} className="flex-row items-start gap-2">
              <BotStepIcon icon={step?.icon} />
              <Text
                numberOfLines={2}
                className={
                  index === parsedSteps.length - 1
                    ? "min-w-0 flex-1 text-xs text-foreground"
                    : "min-w-0 flex-1 text-xs text-foreground-muted"
                }
              >
                {step?.label ?? entry.text}
              </Text>
            </View>
          ))}
          {targetThreadId ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => props.onOpen(targetThreadId)}
              className="flex-row items-center gap-2 self-start pt-0.5 active:opacity-70"
            >
              <SymbolView
                name="arrow.up.right.square"
                size={14}
                tintColorClassName="accent-icon-muted"
              />
              <Text className="font-t3-medium text-xs text-foreground-muted">Open thread</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** Sticky single-card stepper for pending approvals, capped at 32vh. */
function ApprovalDock(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly questions: ReadonlyArray<BotQuestion>;
  readonly maxHeight: number;
}) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<{ readonly questionId: number; readonly text: string } | null>(
    null,
  );
  const total = props.questions.length;
  const index = Math.max(
    0,
    selectedId === null ? 0 : props.questions.findIndex((candidate) => candidate.id === selectedId),
  );
  const question = props.questions[index] ?? props.questions[0];
  if (!question) return null;
  const busy = busyId === question.id;
  const [what, ...rest] = question.text.split("\n\n");
  const details = rest.join("\n\n");
  const stepTo = (nextIndex: number) => {
    const next = props.questions[(nextIndex + total) % total];
    if (next) setSelectedId(next.id);
  };
  const answer = async (approve: boolean, settle = false) => {
    setBusyId(question.id);
    setError(null);
    await forkRequest<BotQuestionAnswer>(props.environmentId, "/bots/question/answer", {
      method: "POST",
      body: {
        botId: props.botId,
        questionId: question.id,
        approve,
        ...(settle ? { settle } : {}),
      },
    })
      .then((outcome) => {
        if (outcome?.ok === false) Alert.alert("Approval could not run", outcome.output);
      })
      .catch((cause: unknown) => {
        setError({ questionId: question.id, text: asForkError(cause).message });
        setBusyId(null);
      });
  };
  return (
    <View style={{ maxHeight: props.maxHeight }}>
      <BotCard
        icon={
          <SymbolView
            name="exclamationmark.shield"
            size={14}
            tintColorClassName="accent-warning-foreground"
            type="monochrome"
            weight="semibold"
          />
        }
        title="Needs you"
        headerActions={
          total > 1 ? (
            <View className="flex-row items-center gap-1.5">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Previous approval"
                hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                onPress={() => stepTo(index - 1)}
                className="active:opacity-60"
              >
                <SymbolView name="chevron.left" size={12} tintColorClassName="accent-icon-muted" />
              </Pressable>
              <Text className="text-xs text-foreground-muted tabular-nums">
                {index + 1} / {total}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Next approval"
                hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                onPress={() => stepTo(index + 1)}
                className="active:opacity-60"
              >
                <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
              </Pressable>
            </View>
          ) : undefined
        }
        meta={`Lapses ${new Date(question.expiresAt).toLocaleString()}`}
        footerActions={
          <>
            <Button
              size="compact"
              tone="text"
              label="Decline"
              disabled={busy}
              onPress={() => void answer(false)}
            />
            {question.canSettle ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => void answer(true)}
                  className="rounded-full bg-foreground/8 px-2.5 py-1 active:bg-foreground/12 disabled:opacity-50"
                >
                  <Text className="font-t3-medium text-xs text-foreground">Approve</Text>
                </Pressable>
                <Button
                  size="compact"
                  tone="primary"
                  label="Approve and settle"
                  disabled={busy}
                  onPress={() => void answer(true, true)}
                />
              </>
            ) : (
              <Button
                size="compact"
                tone="primary"
                label="Approve"
                disabled={busy}
                onPress={() => void answer(true)}
              />
            )}
          </>
        }
      >
        <Text className="text-sm text-foreground">
          Wants to <Text className="font-t3-medium">{what}</Text>
        </Text>
        {details !== "" ? (
          <ScrollView
            nestedScrollEnabled
            style={{ maxHeight: Math.max(72, props.maxHeight - 130), flexGrow: 0 }}
          >
            <Text selectable className="text-xs text-foreground-muted">
              {details}
            </Text>
          </ScrollView>
        ) : null}
        {error?.questionId === question.id ? (
          <Text className="text-xs text-danger-foreground">{error.text}</Text>
        ) : null}
      </BotCard>
    </View>
  );
}

function BotEndingCard({
  row,
  viewThread,
  meta,
}: {
  readonly row: Extract<BotChatRow, { kind: "failure" }>;
  readonly viewThread: React.ReactNode;
  readonly meta: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const title = botFailureLabel(row.label, row.count);
  const expandable = hasExpandableText(title, row.detail);
  const expanded = expandable && open;
  const icon = {
    error: "exclamationmark.circle",
    restart: "arrow.clockwise",
    stop: "stop.fill",
    undo: "arrow.uturn.backward",
  } as const;
  return (
    <BotCard
      icon={
        <SymbolView
          name={icon[row.icon]}
          size={13}
          tintColorClassName={
            row.tone === "error" ? "accent-danger-foreground" : "accent-icon-muted"
          }
        />
      }
      title={title}
      wrapTitle={expanded}
      meta={meta}
      headerActions={
        <>
          {expandable ? (
            <BotCardAction
              icon={open ? "chevron.up" : "chevron.down"}
              expanded={open}
              accessibilityLabel={open ? "Hide details" : "Show details"}
              onPress={() => setOpen(!open)}
            />
          ) : null}
          {viewThread}
        </>
      }
    >
      {expanded && row.detail !== undefined ? (
        <Text className="text-xs text-foreground">{row.detail}</Text>
      ) : null}
    </BotCard>
  );
}
