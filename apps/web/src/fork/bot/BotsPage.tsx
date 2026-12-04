import { useAtomValue } from "@effect/atom-react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import {
  ThreadId,
  type ChatAttachment,
  type EnvironmentId,
  type ModelSelection,
  type RuntimeMode,
} from "@t3tools/contracts";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import { Atom } from "effect/reactivity";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  BotMessageSquareIcon,
  CheckIcon,
  ArrowUpToLineIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleUserRoundIcon,
  ClockIcon,
  QuoteIcon,
  ExternalLinkIcon,
  FileTextIcon,
  InboxIcon,
  InfoIcon,
  MessageSquareWarningIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";

import {
  resolveRuntimeModeOption,
  runtimeModeOptions,
} from "../../components/chat/runtimeModeConfig";
import { AssistantSelectionToolbar } from "../../components/chat/AssistantSelectionToolbar";
import ChatMarkdown from "../../components/ChatMarkdown";
import { MarkdownQuoteContext } from "../../components/chat/AssistantCitationChip";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../components/ui/collapsible";
import { MarkdownThreadChipContext } from "../../components/chat/MarkdownThreadLink";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { useNowMinute } from "../../hooks/useNowMinute";
import { resolveSidebarRowStatus } from "../../components/Sidebar.logic";
import { BotCard } from "./BotCard";
import { BotThreadLink, type OpenBotThread } from "./BotThreadLink";
import { MessageCopyButton } from "../../components/chat/MessageCopyButton";
import { MESSAGE_HEADING_LEVEL } from "../../components/chat/TimelineRowParts";
import { HtmlRenderFrame } from "../../components/chat/HtmlRenderFrame";
import { BotWorkspacePanel, useBotWorkspace } from "./BotWorkspacePanel";
import { Alert, AlertAction, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { SettingsGroup } from "../../components/settings/SettingsGroup";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
} from "../../components/settings/settingsLayout";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { SidebarInset, useMobileSidebarSheetMounted } from "../../components/ui/sidebar";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../../components/ui/number-field";
import { Spinner } from "../../components/ui/spinner";
import { formatWorkingTimerNow } from "../../components/chat/TimelineWorkGroupRows.logic";
import { tickTextContent } from "../../lib/tickTextContent";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { WorkEntryIcon } from "../../components/chat/TimelineToolActivityIcon";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { getTriggerDisplayModelName } from "../../components/chat/providerIconUtils";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { EnvironmentMachineIcon } from "../../components/EnvironmentMachineIcon";
import {
  deriveProviderInstanceEntries,
  providerInstanceEntriesFor,
  shouldShowInstanceBadge,
} from "../../providerInstances";
import {
  useConnectedEnvironmentIds,
  useEnvironmentMachines,
  useEnvironments,
} from "../../state/environments";
import {
  EMPTY_SERVER_PROVIDERS,
  primaryServerKeybindingsAtom,
  serverEnvironment,
} from "../../state/server";
import { PanelLayoutControls } from "../../components/chat/PanelLayoutControls";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isElectron } from "../../env";
import { resolveShortcutCommand, shortcutLabelForCommand } from "../../keybindings";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { ForkApiError } from "@t3tools/fork-client/http";
import { forkRequest } from "../forkApiAccess";
import { DelegateModelPicker } from "../inbox/DelegateDialog";
import { SIDEBAR_STATUS } from "../inbox/DelegationPane";
import { IconAction } from "../inbox/IconAction";
import { Collapsed, useShownRows } from "../ui/disclosure";
import { CARD, CARD_ROW, INLINE_ACTION, LIST_ROW, PILL, SURFACE } from "../ui/styles";
import { requestConfirmDialog } from "../../confirmDialog";
import { PaneHeader } from "../inbox/PaneHeader";
import { formatSpan, useFormatTimestamp } from "../presentation";
import type {
  BotActivity,
  BotChatRow,
  BotConnectorInstance,
  BotConnectorSettings,
  BotChatView,
  BotWorkspace,
  BotWorkspaceTab,
  BotWorkspaceCard,
  BotWorkspaceThreadLiveState,
  BotWorkspaceThreadStatus,
  BotNoteKind,
  BotPermission,
  BotQuestion,
  BotSettings,
  PendingBotMessage,
  ShownBotMessage,
} from "@t3tools/fork-client/bots";
import {
  embeddedBotWorkspace,
  botFailureLabel,
  botFailureTime,
  botWorkspaceThreadState,
  BOT_WORKSPACE_ITEM_LABELS,
  formatBotWorkspaceRunDuration,
  isBotWorkspaceThreadWorking,
  botNotePath,
  botScheduleLabel,
  enabledBotConnectors,
  partitionBotWorkspace,
  canReopenBotItem,
  botRoutineNote,
  groupBotChat,
  groupBotWorkspaceDone,
  pendingBotMessage,
  withPendingMessages,
} from "@t3tools/fork-client/bots";
import { TimelineSystemDivider } from "../../components/chat/TimelineSystemDivider";
import { useProject, useQuietThreadShell } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { botStep } from "./botStep";
import { subscribeToForkEvents, useForkResource, type ForkResource } from "../useForkResource";
import { invalidatesBot } from "@t3tools/fork-client/sse";
import { useBotListing } from "./botListings";
import { useBotChatPaging } from "@t3tools/fork-client/useBotChatPaging";
import { BotComposer, type BotComposerHandle } from "./BotComposer";
import { BotAvatar } from "./BotAvatar";
import { formatDayAwareTimestamp, formatShortTimestamp } from "../../timestampFormat";
import { formatBotRoutineTime } from "./botSchedule";
import { openFullBotThread } from "./botWorkspacePanelActions";
import { BotMessageAttachments } from "./BotMessageAttachments";
import { revealCitedText } from "./revealCitedText";

const ENVIRONMENT_STORAGE_KEY = "t3code:bots-environment";
const BOT_STORAGE_KEY = "t3code:bots-selected";
const WORKSPACE_STORAGE_KEY = "t3code:bots-workspace";

const readStored = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const store = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode: the choice lasts for this page only.
  }
};

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export interface BotsSearch {
  readonly environmentId?: EnvironmentId;
  readonly botId?: string;
}

/** The sidebar opens a bot by its link; the page reopens the last one opened. */
export function rememberBot(environmentId: string, botId: string) {
  store(ENVIRONMENT_STORAGE_KEY, environmentId);
  store(BOT_STORAGE_KEY, botId);
}

export function BotsPage() {
  const search = useSearch({ from: "/_chat/bots" });
  const { environments } = useEnvironments();
  const chosen = search.environmentId ?? readStored(ENVIRONMENT_STORAGE_KEY);
  // Every known environment, so a reconnect does not unmount the page and its open dialog.
  const environment =
    environments.find((candidate) => candidate.environmentId === chosen) ?? environments[0] ?? null;

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 flex-1 flex-col bg-background">
        {environment ? (
          <EnvironmentBots
            key={environment.environmentId}
            environmentId={environment.environmentId}
            botId={search.botId ?? readStored(BOT_STORAGE_KEY)}
          />
        ) : (
          <>
            <PaneHeader edge="list">
              <h1 className="truncate px-1 text-sm font-medium">Bots</h1>
            </PaneHeader>
            <BotsEmpty title="No environment" description="Connect an environment to use bots." />
          </>
        )}
      </div>
    </SidebarInset>
  );
}

function BotsEmpty({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description?: string;
  readonly children?: ReactNode;
}) {
  return (
    <Empty size="compact">
      <EmptyMedia variant="icon">
        <BotMessageSquareIcon />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {description ? <EmptyDescription>{description}</EmptyDescription> : null}
      </EmptyHeader>
      {children}
    </Empty>
  );
}

function EnvironmentBots({
  environmentId,
  botId,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string | null;
}) {
  const navigate = useNavigate();
  const listing = useBotListing(environmentId);
  const [creating, setCreating] = useState(false);
  const bots = listing.data?.bots ?? [];
  const bot = bots.find((candidate) => candidate.id === botId) ?? bots[0] ?? null;
  const unsupported = listing.error?.status === 404;

  if (bot) {
    return (
      <div className="relative flex min-h-0 flex-1">
        <BotChat
          key={JSON.stringify([environmentId, bot.id])}
          environmentId={environmentId}
          botId={bot.id}
        />
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <PaneHeader edge="list">
        <h1 className="truncate px-1 text-sm font-medium">Bots</h1>
      </PaneHeader>
      {listing.data === null && listing.loading ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner />
        </div>
      ) : unsupported ? (
        <BotsEmpty
          title="No bots here"
          description="This environment runs a T3 Code build without bots."
        />
      ) : listing.error ? (
        <BotsEmpty title="Bots could not load" description={listing.error.message} />
      ) : (
        <BotsEmpty
          title="No bots yet"
          description="A bot is a teammate you tell its job in plain words."
        >
          <Button size="sm" onClick={() => setCreating(true)}>
            New bot
          </Button>
        </BotsEmpty>
      )}
      {creating ? (
        <CreateBotDialog
          environmentId={environmentId}
          onClose={() => setCreating(false)}
          onCreated={(createdId) => {
            setCreating(false);
            rememberBot(environmentId, createdId);
            void navigate({ to: "/bots", search: { environmentId, botId: createdId } });
          }}
        />
      ) : null}
    </div>
  );
}

export function CreateBotDialog({
  environmentId,
  onClose,
  onCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
  readonly onCreated: (botId: string) => void;
}) {
  const briefHintId = useId();
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [model, setModel] = useState<ModelSelection | null>(null);
  const [pickedMode, setPickedMode] = useState<RuntimeMode | null>(null);
  const modes = useRuntimeModes(environmentId, model?.instanceId ?? null);
  const runtimeMode = runtimeModeWithin(pickedMode ?? "auto", modes);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canCreate = name.trim() !== "" && !submitting;

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const trimmedBrief = brief.trim();
      const result = await forkRequest<{ botId: string }>(environmentId, "/bots/create", {
        method: "POST",
        body: {
          name,
          modelSelection: model,
          runtimeMode,
          ...(trimmedBrief === "" ? {} : { brief: trimmedBrief }),
        },
      });
      onCreated(result.botId);
    } catch (cause) {
      setSubmitting(false);
      setError(errorText(cause));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (canCreate) void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>New bot</DialogTitle>
            <DialogDescription>Describe its job now or later in the chat.</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3">
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-foreground">Name</span>
                <Input
                  autoFocus
                  value={name}
                  maxLength={60}
                  placeholder="Release Watcher"
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <div>
                <label className="block">
                  <span className="mb-1.5 flex items-baseline justify-between gap-2 text-xs">
                    <span className="font-medium text-foreground">What should it do?</span>
                    <span className="text-muted-foreground" aria-hidden>
                      Optional
                    </span>
                  </span>
                  <Textarea
                    aria-describedby={briefHintId}
                    rows={3}
                    value={brief}
                    placeholder="Watch for new releases, open a thread to run the upgrade checklist, and ask me before merging."
                    onChange={(event) => setBrief(event.target.value)}
                  />
                </label>
                <p id={briefHintId} className="mt-1 text-2xs text-muted-foreground">
                  Sent as the first message. The bot adds the rules you give it to its role and
                  saves details to memory.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <span className="mb-1.5 block text-xs font-medium text-foreground">Model</span>
                  <DelegateModelPicker
                    environmentId={environmentId}
                    projectId={null}
                    selection={model}
                    onChange={setModel}
                  />
                </div>
                <div>
                  <span className="mb-1.5 block text-xs font-medium text-foreground">
                    Permission mode
                  </span>
                  <RuntimeModeSelect modes={modes} value={runtimeMode} onChange={setPickedMode} />
                </div>
              </div>
              <span className="block text-2xs text-muted-foreground">
                {resolveRuntimeModeOption(runtimeMode).description}
              </span>
              {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!canCreate}>
              {submitting ? <Spinner size="sm" /> : null}
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function botCardTime(start: string, end: string) {
  return botFailureTime(
    start,
    end,
    (iso) => formatDayAwareTimestamp(iso, "24-hour"),
    (iso) => formatShortTimestamp(iso, "24-hour"),
  );
}

function BotRoutineCard({
  row,
  viewThread,
  ...replyProps
}: Omit<BotReplyProps, "message" | "showMeta"> & {
  readonly row: Extract<BotChatRow, { readonly kind: "routine" }>;
  readonly viewThread: ReactNode;
}) {
  const hasReports = row.reports.length > 0;
  const note = botRoutineNote(row);
  const time = botCardTime(row.start, row.end);
  return (
    <BotCard
      icon={<ClockIcon className="size-3.5" />}
      title={row.title}
      meta={note ? `${time} · ${note}` : time}
      headerActions={
        hasReports ? (
          <>
            <MessageCopyButton
              text={row.reports
                .map((report) => report.text)
                .filter(Boolean)
                .join("\n\n")}
              label="Copy report"
              size="icon-xs"
              variant="ghost"
              className="-my-1 [&_svg]:size-3.75!"
            />
            {viewThread}
          </>
        ) : (
          viewThread
        )
      }
    >
      {hasReports ? (
        <div className="flex min-w-0 flex-col gap-3">
          {row.reports.map((report) => (
            <BotReply key={report.id} {...replyProps} message={report} />
          ))}
        </div>
      ) : null}
    </BotCard>
  );
}

function BotInboxCard({
  row,
  environmentId,
}: {
  readonly row: Extract<BotChatRow, { kind: "handoff" | "sent" }>;
  readonly environmentId: EnvironmentId;
}) {
  const time = botCardTime(row.message.createdAt, row.message.createdAt);
  const preview = row.message.text.trim() ? (
    <p className="line-clamp-2 text-xs text-muted-foreground">{row.message.text}</p>
  ) : null;
  if (row.kind === "sent") {
    return (
      <BotCard
        icon={<CheckIcon className="size-3.5 text-success-foreground" />}
        title="Sent"
        meta={
          <>
            <time dateTime={row.message.createdAt}>{time}</time>
            {row.message.event.channelName ? ` · ${row.message.event.channelName}` : null}
          </>
        }
      >
        {preview}
      </BotCard>
    );
  }
  const source = row.message.event;
  return (
    <BotCard
      icon={<InboxIcon className="size-3.5" />}
      title="Handoff"
      meta={`${time} · ${source.channelName} · ${source.conversationName}`}
      headerActions={
        <IconAction
          label="Open original message"
          className="-my-1 [&_svg]:size-3.75!"
          render={
            <Link
              to="/inbox"
              search={{
                environmentId,
                channelId: source.channelId,
                conversationId: source.conversationId,
                messageId: source.messageId,
              }}
            />
          }
        >
          <ExternalLinkIcon />
        </IconAction>
      }
    >
      {preview || source.instructions ? (
        <>
          {preview}
          {source.instructions ? (
            <p className="text-xs whitespace-pre-wrap wrap-anywhere">{source.instructions}</p>
          ) : null}
        </>
      ) : null}
    </BotCard>
  );
}

export function BotChat({
  environmentId,
  botId,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
}) {
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const formatTimestamp = useFormatTimestamp();
  const detail = useForkResource<BotChatView>(
    environmentId,
    `/bots/bot?botId=${encodeURIComponent(botId)}&view=chat`,
    (event) => invalidatesBot(event, botId, "chat"),
  );
  const composerRef = useRef<BotComposerHandle>(null);
  const [chatViewport, setChatViewport] = useState<HTMLDivElement | null>(null);
  const [pending, setPending] = useState<ReadonlyArray<PendingBotMessage>>([]);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  // Wide screens remember the choice; narrow ones float it over the chat, closed until asked.
  const wide = useMediaQuery("xl");
  const [workspaceHidden, setWorkspaceHidden] = useState(
    () => readStored(WORKSPACE_STORAGE_KEY) === "hidden",
  );
  const [workspaceFloating, setWorkspaceFloating] = useState(false);
  const [fileOpenedOverlay, setFileOpenedOverlay] = useState(false);
  const workspaceOpen = wide ? !workspaceHidden : workspaceFloating;
  const setWorkspaceOpen = (next: boolean) => {
    if (!wide) return setWorkspaceFloating(next);
    setWorkspaceHidden(!next);
    store(WORKSPACE_STORAGE_KEY, next ? "shown" : "hidden");
  };
  const data = detail.data;
  const toggleWorkspace = () => {
    setWorkspaceOpen(!workspaceOpen);
    setFileOpenedOverlay(false);
  };
  const toggleWorkspaceFromShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!data || mobileSidebarSheetMounted) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) toggleWorkspace();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the workspace panel shortcut
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isCommandPaletteOpen()) return;
      const command = resolveShortcutCommand(event, keybindings, {
        context: {
          terminalFocus: isTerminalFocused(),
          terminalOpen: false,
          previewFocus: false,
          previewOpen: false,
          modelPickerOpen: false,
          isWeb: !isElectron,
          isDesktop: isElectron,
        },
      });
      if (command === "rightPanel.toggle") toggleWorkspaceFromShortcut(event);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [keybindings]);
  const paging = useBotChatPaging(environmentId, botId, data, forkRequest);
  const { beforeSeq, loadOlder } = paging;
  const [chatStart, setChatStart] = useState<HTMLDivElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches the history boundary in the reversed scroll viewport
  useEffect(() => {
    if (beforeSeq === null || !chatViewport || !chatStart) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadOlder();
      },
      { root: chatViewport, rootMargin: "96px 0px 0px" },
    );
    observer.observe(chatStart);
    return () => observer.disconnect();
  }, [beforeSeq, chatStart, chatViewport, loadOlder]);
  const lastPostId = paging.chat.findLast((message) => message.role !== "user")?.id ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server the user has seen the bot's latest post, here or when the tab comes back
  useEffect(() => {
    if (lastPostId === null) return;
    const markSeen = () => {
      if (document.visibilityState !== "visible") return;
      void forkRequest(environmentId, "/bots/seen", { method: "POST", body: { botId } }).catch(
        () => undefined,
      );
    };
    markSeen();
    document.addEventListener("visibilitychange", markSeen);
    return () => document.removeEventListener("visibilitychange", markSeen);
  }, [environmentId, botId, lastPostId]);
  const workThreadId = data?.bot.workThreadId ?? null;
  const cwd = data?.workspacePath;
  const files = useBotWorkspace(environmentId, botId, workThreadId, cwd);
  const embeddedProfile = embeddedBotWorkspace(data);
  const profile = useForkResource<BotWorkspace>(
    environmentId,
    data && !embeddedProfile && workspaceOpen && files.pageSelected
      ? `/bots/profile?botId=${encodeURIComponent(botId)}`
      : null,
    (event) => invalidatesBot(event, botId, "profile"),
  );
  const profileData = embeddedProfile ?? profile.data;
  const openFileInPanel = (path: string, line?: number) => {
    if (!wide && !workspaceOpen) setFileOpenedOverlay(true);
    files.open(path, line);
    setWorkspaceOpen(true);
  };
  const chat = withPendingMessages(paging.chat, pending);
  // The server starts the bot's turn before it answers, so the message shows before that.
  const send = async (message: string, attachments?: ReadonlyArray<ChatAttachment>) => {
    const entry = pendingBotMessage(message, attachments);
    const carried = new Set(paging.chat.map((line) => line.id));
    setPending((current) => [
      ...current.filter((other) => other.messageId === undefined || !carried.has(other.messageId)),
      entry,
    ]);
    setError(null);
    try {
      const { messageId } = await forkRequest<{ messageId: string }>(environmentId, "/bots/send", {
        method: "POST",
        body: {
          botId,
          text: entry.text,
          ...(entry.attachments ? { attachments: entry.attachments } : {}),
        },
      });
      setPending((current) =>
        current.map((other) => (other.key === entry.key ? { ...other, messageId } : other)),
      );
      return null;
    } catch (cause) {
      const error = errorText(cause);
      if (entry.attachments) {
        setPending((current) => current.filter((other) => other.key !== entry.key));
      } else {
        setError(error);
        setPending((current) =>
          current.map((other) => (other.key === entry.key ? { ...other, failed: true } : other)),
        );
      }
      return error;
    }
  };
  const retry = (entry: PendingBotMessage) => {
    setPending((current) => current.filter((other) => other !== entry));
    void send(entry.text);
  };

  const setPaused = async (paused: boolean) => {
    try {
      await forkRequest(environmentId, "/bots/pause", { method: "POST", body: { botId, paused } });
      await detail.refresh();
      return null;
    } catch (cause) {
      return errorText(cause);
    }
  };
  const resumeFromChat = async () => {
    setError(null);
    setError(await setPaused(false));
  };

  // A citation links to a thread; here its source is a post in this chat.
  const revealOnCitationClick = (event: MouseEvent) => {
    if (!revealCitedText(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const openThread: OpenBotThread = (ref, intent) => {
    if (intent === "alternate" || intent === "main") {
      void openFullBotThread(navigate, ref);
      return;
    }
    setFileOpenedOverlay(false);
    files.openThread(ref);
    setWorkspaceOpen(true);
  };
  const openChatFile = useStableCallback(openFileInPanel);
  const retryChatMessage = useStableCallback(retry);
  const openChatThread = useStableCallback(openThread);
  const workThreadRef =
    workThreadId === null ? null : scopeThreadRef(environmentId, ThreadId.make(workThreadId));

  const viewThread = workThreadRef ? (
    <IconAction
      label="Open thread"
      className="-my-1 [&_svg]:size-3.75!"
      {...trigger((intent) => openThread(workThreadRef, intent))}
    >
      <ExternalLinkIcon />
    </IconAction>
  ) : null;

  const openPanelControls = (
    <div
      className={cn(
        "absolute top-[var(--workspace-controls-top)] right-[var(--workspace-controls-right)] z-50 mr-px flex h-[var(--workspace-topbar-height)] items-center gap-1 [-webkit-app-region:no-drag]",
        mobileSidebarSheetMounted && "hidden",
      )}
      data-workspace-titlebar-controls
    >
      <PanelLayoutControls
        showTerminalControl={false}
        showThreadPanelControl={false}
        terminalAvailable={false}
        terminalOpen={false}
        terminalShortcutLabel={null}
        threadPanelOpen={false}
        threadPanelPresentation="inline"
        threadPanelShortcutLabel={null}
        onToggleThreadPanel={() => undefined}
        rightPanelAvailable={data !== null}
        rightPanelOpen={data !== null && workspaceOpen}
        rightPanelShortcutLabel={shortcutLabelForCommand(keybindings, "rightPanel.toggle")}
        onToggleTerminal={() => undefined}
        onToggleRightPanel={toggleWorkspace}
      />
    </div>
  );

  return (
    <>
      {openPanelControls}
      <section className="flex min-w-72 flex-1 flex-col">
        <PaneHeader
          edge="list"
          className={cn(
            (!wide || !workspaceOpen) && "pr-(--workspace-controls-right) after:w-8 after:shrink-0",
          )}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {data ? (
              <>
                <h2 className="min-w-0 max-w-full">
                  <button
                    type="button"
                    aria-expanded={workspaceOpen && files.pageSelected && files.page === "profile"}
                    onClick={() => {
                      files.showPage("profile");
                      setFileOpenedOverlay(false);
                      setWorkspaceOpen(true);
                    }}
                    className="flex max-w-full cursor-pointer items-center gap-2 rounded-md px-1 py-0.5 text-sm font-medium transition-colors duration-120 hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    <BotAvatar name={data.bot.name} />
                    <span className="truncate">{data.bot.name}</span>
                  </button>
                </h2>
                <BotHeaderDetails environmentId={environmentId} data={data} />
              </>
            ) : null}
          </div>
        </PaneHeader>
        <AssistantSelectionToolbar
          viewport={chatViewport}
          // Citations name a thread; here it stands for the bot's chat, which owns the message ids.
          threadRef={{ environmentId, threadId: ThreadId.make(botId) }}
          onCite={(citation, sourceAnchor) =>
            composerRef.current?.cite(citation, sourceAnchor) ?? false
          }
        />
        {/* Reversed, so the newest message stays in view as messages arrive. */}
        <div
          ref={setChatViewport}
          data-assistant-citation-viewport=""
          className="flex min-h-0 flex-1 scrollbar-gutter-both flex-col-reverse overflow-y-auto"
          onClickCapture={revealOnCitationClick}
        >
          <div className="relative mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6">
            {beforeSeq !== null ? (
              <div
                ref={setChatStart}
                aria-hidden="true"
                className="pointer-events-none absolute top-0 h-px w-px"
              />
            ) : null}
            {paging.loadingOlder || paging.olderFailed ? (
              <div className="flex justify-center">
                {paging.loadingOlder ? (
                  <Spinner size="sm" tone="muted" />
                ) : (
                  <Button type="button" variant="ghost" size="sm" onClick={loadOlder}>
                    Retry
                  </Button>
                )}
              </div>
            ) : null}
            {data?.chat.length === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">
                Tell {data.bot.name} what it is responsible for.
              </p>
            ) : null}
            <MarkdownThreadChipContext value={{ Chip: BotThreadLink, onOpen: openChatThread }}>
              {groupBotChat(chat, "last").map((row) =>
                row.kind === "handoff" || row.kind === "sent" ? (
                  <BotInboxCard key={row.id} row={row} environmentId={environmentId} />
                ) : row.kind === "event" ? (
                  <BotCard
                    key={row.id}
                    icon={<InfoIcon className="size-3.5" />}
                    title={row.text}
                    meta={botCardTime(row.createdAt, row.createdAt)}
                  />
                ) : row.kind === "routine" ? (
                  <BotRoutineCard
                    key={row.id}
                    row={row}
                    viewThread={viewThread}
                    environmentId={environmentId}
                    botId={botId}
                    workThreadId={workThreadId}
                    cwd={cwd}
                    onOpenFileInPanel={openChatFile}
                  />
                ) : row.kind === "failure" ? (
                  <BotCard
                    key={row.id}
                    icon={<CircleAlertIcon className="size-3.5 text-destructive-foreground" />}
                    title={botFailureLabel(row.text, row.count)}
                    meta={botCardTime(row.start, row.end)}
                    headerActions={viewThread}
                  />
                ) : (
                  <Fragment key={row.message.id}>
                    {row.timeBreak ? (
                      <TimelineSystemDivider label={formatTimestamp(row.message.createdAt)} />
                    ) : null}
                    <ChatLine
                      message={row.message}
                      environmentId={environmentId}
                      botId={botId}
                      workThreadId={workThreadId}
                      cwd={cwd}
                      onOpenFileInPanel={openChatFile}
                      onRetry={retryChatMessage}
                    />
                  </Fragment>
                ),
              )}
            </MarkdownThreadChipContext>
            {data?.questions.map((question) => (
              <QuestionCard
                key={question.id}
                environmentId={environmentId}
                botId={botId}
                question={question}
              />
            ))}
            {data?.workingSince ? (
              <WorkingRow
                environmentId={environmentId}
                since={data.workingSince}
                botId={botId}
                data={data}
                onOpen={openChatThread}
              />
            ) : null}
          </div>
        </div>
        <div
          // Same bottom gap as the thread composer, so both composers line up side by side.
          className="mx-auto w-full max-w-3xl px-4 pb-4 sm:pb-5"
          onClickCapture={revealOnCitationClick}
        >
          {data?.bot.paused ? (
            <div className="mb-2">
              <article
                aria-label="Paused. New messages and routines wait until you resume."
                className="flex min-w-0 items-center gap-2 rounded-xl bg-foreground/5 px-3 py-1.5 text-xs"
              >
                <PauseIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-medium">
                  Paused. New messages and routines wait until you resume.
                </span>
                <button
                  type="button"
                  className={cn(PILL, "shrink-0")}
                  onClick={() => void resumeFromChat()}
                >
                  Resume
                </button>
              </article>
            </div>
          ) : null}
          <BotComposer
            ref={composerRef}
            environmentId={environmentId}
            botId={botId}
            placeholder={data ? `Message ${data.bot.name}` : ""}
            status={error ? <span className="text-destructive-foreground">{error}</span> : null}
            onSend={send}
          />
        </div>
      </section>
      {data && workspaceOpen ? (
        <BotWorkspacePanel
          files={files}
          cwd={cwd}
          name={data.bot.name}
          hasThread={workThreadId !== null}
          overlay={!wide}
          onCloseFile={(id) => {
            if (files.close(id) === 0 && !wide && fileOpenedOverlay && files.threadTab === null) {
              setWorkspaceOpen(false);
              setFileOpenedOverlay(false);
            }
          }}
        >
          {profileData ? (
            <WorkspaceContent
              view={files.page}
              environmentId={environmentId}
              botId={botId}
              detail={profileData}
              onOpenThread={openThread}
              onOpenFile={(path) => files.open(path)}
              doneShown={files.doneShown}
              onDoneShownChange={files.setDoneShown}
              profileControls={{
                bot: { ...data.bot, ...profileData.bot },
                workThreadAction: workThreadRef ? (
                  <button
                    type="button"
                    aria-label="Open work thread"
                    className={cn(
                      INLINE_ACTION,
                      "inline-flex shrink-0 items-center gap-1 rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    )}
                    {...trigger((intent) => openThread(workThreadRef, intent))}
                  >
                    Work thread
                    <ExternalLinkIcon aria-hidden className="size-3" />
                  </button>
                ) : null,
                settingsShown: files.settingsShown,
                onSettingsShownChange: files.setSettingsShown,
                onPause: setPaused,
                onDelete: () => setDeleting(true),
                onSaved: async () => {
                  await Promise.all([detail.refresh(), profile.refresh()]);
                },
              }}
            />
          ) : (
            <BotProfileStatus profile={profile} />
          )}
        </BotWorkspacePanel>
      ) : null}
      {deleting && data ? (
        <DeleteBotDialog
          environmentId={environmentId}
          botId={data.bot.id}
          name={data.bot.name}
          onClose={() => setDeleting(false)}
        />
      ) : null}
    </>
  );
}

function BotHeaderDetails({
  environmentId,
  data,
}: {
  readonly environmentId: EnvironmentId;
  readonly data: BotChatView;
}) {
  const { environments } = useEnvironments();
  const connected = useConnectedEnvironmentIds();
  const environment =
    connected.length > 1
      ? environments.find((candidate) => candidate.environmentId === environmentId)?.label
      : undefined;
  const machine = useEnvironmentMachines().get(environmentId) ?? "server";
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const { entry, badge, label } = botModelPresentation(
    config?.providers ?? EMPTY_SERVER_PROVIDERS,
    data.bot.modelSelection,
  );
  return (
    <div className="flex min-w-0 items-center gap-1.5 overflow-hidden text-xs whitespace-nowrap text-muted-foreground">
      {environment ? (
        <>
          <EnvironmentMachineIcon
            kind={machine}
            className="size-3 shrink-0 stroke-muted-foreground"
          />
          <span className="min-w-0 truncate">{environment}</span>
          <span aria-hidden>·</span>
        </>
      ) : null}
      {entry ? (
        <ProviderInstanceIcon
          {...entry}
          showBadge={badge && entry.accentColor !== undefined}
          badgeContent="none"
          badgeClassName="h-2 min-w-2 px-0"
          iconClassName="size-3 shrink-0 opacity-60"
        />
      ) : null}
      <span className="min-w-0 truncate">{label}</span>
      {data.bot.paused ? <span className="shrink-0">· Paused</span> : null}
    </div>
  );
}

function botModelPresentation(
  providers: Parameters<typeof deriveProviderInstanceEntries>[0],
  selection: ModelSelection,
) {
  const entries = deriveProviderInstanceEntries(providers);
  const entry = entries.find((candidate) => candidate.instanceId === selection.instanceId);
  const badge = entry !== undefined && shouldShowInstanceBadge(entry, entries);
  const model = entry?.models.find((candidate) => candidate.slug === selection.model);
  const modelLabel = model ? getTriggerDisplayModelName(model, entry?.driverKind) : selection.model;
  return { entry, badge, label: badge ? `${modelLabel} · ${entry.displayName}` : modelLabel };
}

/** The bot at work, as the thread timeline's working row, with its latest step under it. */
function WorkingRow({
  environmentId,
  since,
  botId,
  data,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly since: string;
  readonly botId: string;
  readonly data: BotChatView;
  readonly onOpen: OpenBotThread;
}) {
  // Pushed between reads; a newer read carries the line too, so it wins.
  const [pushed, setPushed] = useState<{
    readonly read: BotChatView;
    readonly activity: BotActivity;
  } | null>(null);
  const onActivity = useEffectEvent((activity: BotActivity) => setPushed({ read: data, activity }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the server's live status line for this bot's turn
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
  const activity = pushed !== null && pushed.read === data ? pushed.activity : data.activity;
  const trigger = useSideThreadTrigger();
  const ref =
    activity === null ? null : scopeThreadRef(environmentId, ThreadId.make(activity.threadId));
  const thread = useQuietThreadShell(ref);
  const project = useProject(
    thread === null ? null : scopeProjectRef(environmentId, thread.projectId),
  );
  const root = thread?.worktreePath ?? project?.workspaceRoot ?? undefined;
  const step = activity === null ? null : botStep(activity.step, root);
  return (
    <div className="flex min-w-0 flex-col gap-1 px-1 text-sm text-muted-foreground">
      <span className="tabular-nums">
        Working for{" "}
        <span ref={tickTextContent(() => formatWorkingTimerNow(since, environmentId), true)} />
      </span>
      {activity && ref ? (
        <button
          type="button"
          {...trigger((intent) => onOpen(ref, intent))}
          // The negative margin keeps the icon in line with "Working for" while the hover has room.
          className="group -mx-1.5 flex w-fit enabled:cursor-pointer max-w-[calc(100%+--spacing(3))] min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 text-left text-xs transition-colors duration-120 outline-none enabled:hover:bg-foreground/5 enabled:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <WorkEntryIcon
            name={step?.icon ?? "message-circle"}
            className="size-3.5 shrink-0 opacity-70"
          />
          <span
            // The full step only when the label is cut off, and only over the text itself.
            onPointerEnter={(event) => {
              const label = event.currentTarget;
              label.title = label.scrollWidth > label.clientWidth ? (label.textContent ?? "") : "";
            }}
            className="min-w-0 truncate text-muted-foreground group-enabled:group-hover:text-foreground"
          >
            {step?.label ?? activity.text}
          </span>
          <span className="hidden shrink-0 text-muted-foreground group-enabled:group-hover:inline">
            Open thread
          </span>
        </button>
      ) : null}
    </div>
  );
}

type BotReplyProps = {
  readonly message: ShownBotMessage;
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  /** Where the bot wrote its replies: images and files they name load through it. */
  readonly workThreadId: string | null;
  readonly cwd: string | undefined;
  readonly onOpenFileInPanel: (path: string, line?: number) => void;
  readonly showMeta?: boolean;
};

/** Drawn as a thread's timeline draws its messages, so the two read the same. */
function ChatLine({
  onRetry,
  ...props
}: Omit<BotReplyProps, "showMeta"> & {
  readonly onRetry: (entry: PendingBotMessage) => void;
}) {
  const { message, environmentId, cwd, onOpenFileInPanel } = props;
  if (message.role === "user") {
    const pending = message.pending;
    const waiting = message.turnRunId === null;
    return (
      <div className="group flex flex-col items-end gap-1">
        <div
          className={cn(
            "max-w-[80%] min-w-0",
            message.text !== "" && "rounded-2xl bg-message p-3 text-message-foreground",
          )}
        >
          {/* As a thread draws a user message, so citations show as their cards. */}
          {message.text !== "" ? (
            <MarkdownQuoteContext value={renderBotQuote}>
              <ChatMarkdown
                text={message.text}
                cwd={cwd}
                onOpenFileInPanel={onOpenFileInPanel}
                environmentId={environmentId}
                className="text-message-foreground user-message-markdown"
                lineBreaks
                parseRawHtml={false}
                extensions={USER_MESSAGE_MARKDOWN}
              />
            </MarkdownQuoteContext>
          ) : null}
          {message.attachments?.length ? (
            <BotMessageAttachments
              attachments={message.attachments}
              environmentId={environmentId}
              hasText={message.text !== ""}
              pending={pending !== undefined}
            />
          ) : null}
        </div>
        {pending?.failed ? (
          <span className="flex items-center gap-1 pe-1 text-xs text-destructive-foreground">
            Not sent
            <Button size="xs" variant="ghost" onClick={() => onRetry(pending)}>
              Retry
            </Button>
          </span>
        ) : waiting ? (
          <span className="pe-1 text-xs text-muted-foreground">Waiting for the bot</span>
        ) : (
          <MessageMeta text={message.text} createdAt={message.createdAt} />
        )}
      </div>
    );
  }
  return <BotReply {...props} showMeta />;
}

function BotReply({
  message,
  environmentId,
  botId,
  workThreadId,
  cwd,
  onOpenFileInPanel,
  showMeta,
}: BotReplyProps) {
  return (
    <div className="group flex min-w-0 flex-col gap-3 px-1">
      {message.renders?.map((render) => (
        <div key={render.attachmentId} className="html-preview-lane min-w-0">
          <HtmlRenderFrame
            environmentId={environmentId}
            htmlRender={render}
            threadRef={undefined}
          />
        </div>
      ))}
      {message.text === "" ? null : (
        <div className="flex flex-col gap-1.5">
          <div
            data-assistant-citation-source={message.id}
            data-assistant-citation-environment={environmentId}
            data-assistant-citation-thread={botId}
          >
            <ChatMarkdown
              text={message.text}
              cwd={cwd}
              onOpenFileInPanel={onOpenFileInPanel}
              environmentId={environmentId}
              threadRef={
                workThreadId === null
                  ? undefined
                  : scopeThreadRef(environmentId, ThreadId.make(workThreadId))
              }
              headingLevelOffset={MESSAGE_HEADING_LEVEL}
              className={BOT_MARKDOWN_RULE}
            />
          </div>
          {showMeta ? <MessageMeta text={message.text} createdAt={message.createdAt} /> : null}
        </div>
      )}
    </div>
  );
}

/** Copy and the time, on hover as the timeline shows them; always shown on touch screens. */
function MessageMeta({ text, createdAt }: { readonly text: string; readonly createdAt: string }) {
  const formatTimestamp = useFormatTimestamp();
  return (
    <div className="flex items-center gap-2 pe-1 opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
      <MessageCopyButton text={text} variant="ghost" />
      <span className="text-xs text-muted-foreground/70 tabular-nums">
        {formatTimestamp(createdAt)}
      </span>
    </div>
  );
}

function renderBotQuote({
  preview,
  content,
  inline,
}: {
  readonly preview: string;
  readonly content: ReactNode;
  readonly inline: boolean;
}) {
  return (
    <Collapsible render={inline ? <span className="block" /> : undefined}>
      <CollapsibleTrigger className="group flex w-full min-w-0 items-center gap-1.5 rounded-md bg-foreground/5 px-2 py-1 text-left text-xs hover:bg-foreground/10">
        <QuoteIcon aria-hidden className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{preview}</span>
        <ChevronDownIcon aria-hidden className="size-3 shrink-0 group-data-open:rotate-180" />
      </CollapsibleTrigger>
      <CollapsiblePanel animate={false} render={inline ? <span className="block" /> : undefined}>
        {content}
      </CollapsiblePanel>
    </Collapsible>
  );
}

const USER_MESSAGE_MARKDOWN = { userMessage: true, leadingWhitespace: true } as const;

/** "3h", as the sidebar dates threads. */
const shortSince = (iso: string) => formatSpan(Date.now() - Date.parse(iso));

/** A clickable profile row; the negative margin keeps its text aligned with plain rows. */
const PROFILE_ROW =
  "-mx-1.5 min-w-0 cursor-pointer rounded-md px-1.5 py-1 text-left outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

function WorkspaceSection({
  title,
  action,
  collapsed,
  onCollapsedChange,
  count,
  card = false,
  children,
}: {
  readonly title: string;
  readonly action?: ReactNode;
  /** With a change handler, the title folds the section away. */
  readonly collapsed?: boolean;
  readonly onCollapsedChange?: (collapsed: boolean) => void;
  /** Shown at the right of a folding title; hovering swaps it for the fold arrow. */
  readonly count?: number;
  /** Sets the content on one soft surface under the title. */
  readonly card?: boolean;
  readonly children?: ReactNode;
}) {
  const heading = <span className="min-w-0 truncate">{title}</span>;
  return (
    <section className="flex flex-col gap-1.5 px-3">
      <div className={cn("flex items-center gap-2", onCollapsedChange ? "h-7" : "h-6")}>
        {onCollapsedChange ? (
          <button
            type="button"
            onClick={() => onCollapsedChange(!collapsed)}
            aria-expanded={!collapsed}
            className="group/fold flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-3.5 text-left text-xs font-medium text-muted-foreground outline-none transition-colors duration-120 group-data-[profile]/workspace:pl-11.5 hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span className="flex min-w-0 flex-1">{heading}</span>
            {/* Both share one cell, so the title keeps its width when the arrow replaces the count. */}
            <span className="grid shrink-0 grid-cols-1 grid-rows-1 items-center justify-items-end">
              {count === undefined ? null : (
                <span className="col-start-1 row-start-1 font-normal text-muted-foreground/70 tabular-nums group-hover/fold:invisible group-focus-visible/fold:invisible pointer-coarse:invisible">
                  {count}
                </span>
              )}
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "col-start-1 row-start-1 size-3.5",
                  count !== undefined &&
                    "invisible group-hover/fold:visible group-focus-visible/fold:visible pointer-coarse:visible",
                  collapsed && "-rotate-90",
                )}
              />
            </span>
          </button>
        ) : (
          <h3 className="flex min-w-0 flex-1 px-3.5 text-xs font-medium text-muted-foreground group-data-[profile]/workspace:pl-11.5">
            {heading}
          </h3>
        )}
        {action ? <div className="flex group-data-[profile]/workspace:pr-3.5">{action}</div> : null}
      </div>
      {collapsed ? null : card ? (
        <div className={cn(SURFACE, "group-data-[profile]/workspace:pl-11.5")}>{children}</div>
      ) : (
        children
      )}
    </section>
  );
}

/** Rules match the timestamp divider; `!` beats the unlayered dark-mode chat-markdown rule meant for bubbles. */
const BOT_MARKDOWN_RULE = "[&_hr]:border-border/70!";

/** A narrow panel: headings stay below the section titles and paragraphs close; `!` beats the unlayered chat-markdown rules. */
const PROFILE_MARKDOWN =
  "text-sm [&_:is(h1,h2,h3,h4,h5,h6)]:mt-3! [&_:is(h1,h2,h3,h4,h5,h6)]:mb-1! [&_:is(h1,h2,h3,h4,h5,h6)]:text-sm! [&_:is(p,ul,ol)]:my-1.5! [&>:first-child]:mt-0!";

const MEMORY_SHOWN = 6;

function MemoryList({
  memory,
  busy,
  onForget,
  onMoveToRole,
}: {
  readonly memory: BotWorkspace["memory"];
  readonly busy: boolean;
  readonly onForget: (id: number) => void;
  readonly onMoveToRole: (id: number) => void;
}) {
  const { shown, toggle } = useShownRows(memory, MEMORY_SHOWN);
  return (
    <>
      <ul className="-mx-1.5 flex flex-col">
        {shown.map((note) => (
          <MemoryRow
            key={note.id}
            text={note.text}
            busy={busy}
            onForget={() => onForget(note.id)}
            onMoveToRole={() => onMoveToRole(note.id)}
          />
        ))}
      </ul>
      {toggle}
    </>
  );
}

const LIBRARY_SHOWN = 10;

/** Every file the bot keeps, newest first, one per row; older ones wait behind "Show more". */
function LibraryList({
  notes,
  onOpen,
}: {
  readonly notes: BotWorkspace["notes"];
  readonly onOpen: (name: string) => void;
}) {
  const { shown, toggle } = useShownRows(
    notes.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    LIBRARY_SHOWN,
  );
  if (notes.length === 0) {
    return <p className="text-xs text-muted-foreground">Ask in chat to save a file here.</p>;
  }
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col">
        {shown.map((note) => {
          const dot = note.name.lastIndexOf(".");
          const extension = dot > 0 ? note.name.slice(dot + 1).toUpperCase() : null;
          return (
            <li key={note.name}>
              <button
                type="button"
                onClick={() => onOpen(note.name)}
                className={cn(
                  LIST_ROW,
                  "w-[calc(100%+0.75rem)] cursor-pointer py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                )}
              >
                <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 text-sm wrap-anywhere">{note.name}</span>
                {extension ? (
                  <span className="shrink-0 text-3xs font-medium tracking-wide text-muted-foreground/70">
                    {extension}
                  </span>
                ) : null}
                <span className="w-8 shrink-0 text-right text-muted-foreground/70 tabular-nums">
                  {shortSince(note.updatedAt)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {toggle}
    </div>
  );
}

/** Text past two lines opens on a click; nothing changes when it already fits. */
function ClampedLines({
  text,
  collapseNewlines = false,
  className,
}: {
  readonly text: string;
  readonly collapseNewlines?: boolean;
  readonly className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [cut, setCut] = useState(false);
  const display =
    collapseNewlines && !expanded
      ? text.trim().replace(/\s*\n+\s*/g, " ")
      : text.trim().replace(/\n{3,}/g, "\n\n");
  return (
    <p
      ref={(node) => {
        if (node && !expanded) setCut(node.scrollHeight > node.clientHeight + 1);
      }}
      onClick={cut || expanded ? () => setExpanded(!expanded) : undefined}
      className={cn(
        "min-w-0 wrap-anywhere",
        collapseNewlines && !expanded ? "whitespace-normal" : "whitespace-pre-wrap",
        !expanded && "line-clamp-2",
        (cut || expanded) && "cursor-pointer",
        className,
      )}
    >
      {display}
    </p>
  );
}

/** One remembered fact, with a way to forget it or move a rule filed here into the role. */
function MemoryRow({
  text,
  busy,
  onForget,
  onMoveToRole,
}: {
  readonly text: string;
  readonly busy: boolean;
  readonly onForget: () => void;
  readonly onMoveToRole: () => void;
}) {
  return (
    <li className="group/memory flex min-w-0 items-start gap-1 rounded-md py-1 ps-1.5 pe-0.5 hover:bg-foreground/5">
      <span
        aria-hidden
        className="mt-[calc(0.5lh-2px)] size-1 shrink-0 rounded-full bg-muted-foreground/70"
      />
      <ClampedLines text={text} className="flex-1 ps-1 text-xs leading-relaxed" />
      <span className="-my-0.5 flex opacity-0 group-hover/memory:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
        <IconAction label="Move to role: it is a rule" disabled={busy} onClick={onMoveToRole}>
          <ArrowUpToLineIcon />
        </IconAction>
        <IconAction label="Forget" disabled={busy} onClick={onForget}>
          <Trash2Icon />
        </IconAction>
      </span>
    </li>
  );
}

function BotProfileStatus({ profile }: { readonly profile: ForkResource<BotWorkspace> }) {
  return profile.error ? (
    <Alert variant="error">
      <AlertDescription>{profile.error.message}</AlertDescription>
      <AlertAction>
        <Button size="xs" variant="ghost" onClick={() => void profile.refresh()}>
          Retry
        </Button>
      </AlertAction>
    </Alert>
  ) : (
    <div className="flex justify-center p-4">
      <Spinner />
    </div>
  );
}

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
      if (shell) {
        states.set(id, {
          status: resolveSidebarRowStatus(shell),
          startedAt: resolveThreadWorkingStartedAt(shell),
          updatedAt: shell.updatedAt,
        });
      }
    }
    return states;
  });
});

function WorkspaceContent({
  view,
  environmentId,
  botId,
  detail,
  onOpenThread,
  onOpenFile,
  doneShown,
  onDoneShownChange,
  profileControls,
}: {
  readonly view: BotWorkspaceTab;
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly detail: BotWorkspace;
  readonly onOpenThread: OpenBotThread;
  /** Opens a workspace file, relative to the workspace, as a panel tab. */
  readonly onOpenFile: (path: string) => void;
  readonly doneShown: boolean;
  readonly onDoneShownChange: (shown: boolean) => void;
  readonly profileControls: BotProfileControls;
}) {
  const { threads, memory, role } = detail;
  const [error, setError] = useState<string | null>(null);
  const [openFile, setOpenFile] = useState<OpenFile | null>(null);
  // One action at a time: a second click while one runs would fire it twice.
  const [pending, setPending] = useState<string | null>(null);
  const post = async (key: string, path: string, body: Record<string, unknown>) => {
    if (pending !== null) return;
    setPending(key);
    setError(null);
    try {
      await forkRequest(environmentId, path, { method: "POST", body: { botId, ...body } });
    } catch (cause) {
      setError(errorText(cause));
    }
    setPending(null);
  };
  const handBack = (threadId: string) =>
    void post(`thread:${threadId}`, "/bots/thread/handback", { threadId });
  const runNow = (routineId: number) =>
    void post(`routine:${routineId}`, "/bots/routine/run", { routineId });
  const removeRoutine = async (routineId: number, title: string) => {
    const message = `Delete the routine "${title}"? It will stop running.`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (confirmed) await post(`routine:${routineId}`, "/bots/routine/remove", { routineId });
  };
  const forget = async (memoryId: number) => {
    const message = "Forget this memory? The bot will no longer know it.";
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (confirmed) await post(`memory:${memoryId}`, "/bots/memory/forget", { memoryId });
  };
  const liveStates = useAtomValue(
    view === "work" && threads.length > 0
      ? workspaceThreadStates(
          JSON.stringify([environmentId, threads.map((thread) => thread.threadId)]),
        )
      : emptyWorkspaceThreadStates,
  );
  const { active, routines, done } = partitionBotWorkspace(detail, liveStates);
  const reopen = (itemId: number) => void post(`item:${itemId}`, "/bots/item/reopen", { itemId });
  const cardProps = {
    environmentId,
    liveStates,
    onOpen: onOpenThread,
    onHandBack: handBack,
    onReopen: reopen,
    busy: pending !== null,
  };

  return (
    <>
      <div
        data-profile={view === "profile" ? "" : undefined}
        className="group/workspace flex min-h-0 flex-1 scrollbar-gutter-both flex-col gap-5 overflow-y-auto py-4"
      >
        {error ? (
          <p className="px-3 text-xs text-destructive-foreground group-data-[profile]/workspace:pl-14.5">
            {error}
          </p>
        ) : null}
        {view === "work" ? (
          <>
            {active.length > 0 ? (
              <WorkspaceSection title="Active">
                <div className="flex flex-col gap-2.5">
                  {active.map((card) => (
                    <WorkspaceCard key={cardKey(card)} card={card} {...cardProps} />
                  ))}
                </div>
              </WorkspaceSection>
            ) : (
              <WorkspaceSection title="Active" card>
                <p className="text-xs text-muted-foreground">Nothing active.</p>
              </WorkspaceSection>
            )}
            <WorkspaceSection title="Routines" card>
              {routines.length === 0 ? (
                <p className="text-xs text-muted-foreground">Ask in chat to set a routine.</p>
              ) : null}
              {routines.map(({ routine, threads }) => {
                const next = routine.nextDueAt ? formatBotRoutineTime(routine.nextDueAt) : "";
                return (
                  <div key={routine.id} className="flex flex-col gap-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm">{routine.title}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          {botScheduleLabel(routine.schedule)}
                          {next ? ` · next ${next}` : ""}
                        </div>
                      </div>
                      <span className="flex">
                        <IconAction
                          label="Run now"
                          disabled={pending !== null}
                          onClick={() => runNow(routine.id)}
                        >
                          <PlayIcon />
                        </IconAction>
                        <IconAction
                          label="Delete routine"
                          disabled={pending !== null}
                          onClick={() => void removeRoutine(routine.id, routine.title)}
                        >
                          <Trash2Icon />
                        </IconAction>
                      </span>
                    </div>
                    {threads.length > 0 ? (
                      <div className="-mx-2.5 flex flex-col">
                        {threads.map((thread) => (
                          <ThreadLink
                            key={thread.threadId}
                            thread={thread}
                            liveState={liveStates.get(thread.threadId)}
                            {...cardProps}
                          />
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </WorkspaceSection>
            {done.length > 0 ? (
              <WorkspaceSection
                title="Done"
                count={done.length}
                collapsed={!doneShown}
                onCollapsedChange={(collapsed) => onDoneShownChange(!collapsed)}
              >
                <DoneGroups cards={done} actions={cardProps} />
              </WorkspaceSection>
            ) : null}
          </>
        ) : (
          <BotProfile environmentId={environmentId} detail={detail} controls={profileControls}>
            <RoleEditor key={botId} environmentId={environmentId} botId={botId} role={role} />
            {memory.length > 0 ? (
              <WorkspaceSection title="Memory" card>
                <MemoryList
                  memory={memory}
                  busy={pending !== null}
                  onForget={forget}
                  onMoveToRole={(memoryId) =>
                    void post(`memory:${memoryId}`, "/bots/memory/to-role", { memoryId })
                  }
                />
              </WorkspaceSection>
            ) : null}
            <WorkspaceSection title="Library" card>
              <LibraryList notes={detail.notes} onOpen={(name) => onOpenFile(`notes/${name}`)} />
            </WorkspaceSection>
            {detail.skills.length > 0 ? (
              <WorkspaceSection title="Skills" card>
                {detail.skills.map((skill) => (
                  <button
                    key={skill.path}
                    type="button"
                    onClick={() =>
                      setOpenFile({
                        kind: skill.shared ? "shared-skill" : "skill",
                        name: skill.folder,
                        title: skill.name,
                      })
                    }
                    className={cn(PROFILE_ROW, "flex flex-col")}
                  >
                    <span className="flex min-w-0 items-center gap-1.5 text-sm">
                      <span className="min-w-0 flex-1 truncate">{skill.name}</span>
                      {skill.shared ? (
                        <span className="shrink-0 text-xs text-muted-foreground/70">shared</span>
                      ) : null}
                    </span>
                    {skill.description ? (
                      <span className="line-clamp-2 text-xs text-muted-foreground">
                        {skill.description}
                      </span>
                    ) : null}
                  </button>
                ))}
              </WorkspaceSection>
            ) : null}
          </BotProfile>
        )}
      </div>
      {openFile !== null ? (
        <NoteDialog
          environmentId={environmentId}
          botId={botId}
          file={openFile}
          onClose={() => setOpenFile(null)}
        />
      ) : null}
    </>
  );
}

/** Saves one connector instance; the server keeps the bot's other settings and connectors. */
const saveBotConnector = (
  environmentId: EnvironmentId,
  botId: string,
  settings: BotSettings,
  id: string,
  value: BotConnectorSettings,
) =>
  forkRequest(environmentId, "/bots/settings", {
    method: "POST",
    body: {
      botId,
      settings: {
        turnsPerDay: settings.turnsPerDay,
        connectors: { [id]: value },
      },
    },
  });

/** The connectors the bot uses; + turns another on, a row opens its permissions. */
function ConnectorsSection({
  environmentId,
  botId,
  detail,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly detail: BotWorkspace;
}) {
  const settings = detail.bot.settings;
  const enabled = enabledBotConnectors(detail);
  const addable = detail.connectors.filter((instance) => !enabled.includes(instance));
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const editingInstance = detail.connectors.find((instance) => instance.id === editing);
  const add = async (instance: BotConnectorInstance) => {
    setError(null);
    try {
      await saveBotConnector(environmentId, botId, settings, instance.id, {
        ...(settings.connectors[instance.id] ?? CONNECTOR_OFF),
        enabled: true,
      });
      setEditing(instance.id);
    } catch (cause) {
      setError(errorText(cause));
    }
  };
  return (
    <WorkspaceSection
      title="Connectors"
      card
      action={
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label="Add connector"
                title="Add connector"
              />
            }
          >
            <PlusIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            {addable.length > 0 ? (
              addable.map((instance) => (
                <MenuItem key={instance.id} onClick={() => void add(instance)}>
                  {instance.name}
                </MenuItem>
              ))
            ) : (
              <MenuItem disabled>Chat channels you add in Settings show up here</MenuItem>
            )}
          </MenuPopup>
        </Menu>
      }
    >
      {enabled.map((instance) => (
        <ConnectorSummary
          key={instance.id}
          instance={instance}
          value={settings.connectors[instance.id]!}
          onOpen={() => setEditing(instance.id)}
        />
      ))}
      {enabled.length === 0 ? (
        <p className="text-xs text-muted-foreground">Ask in chat to connect a service.</p>
      ) : null}
      {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
      {editingInstance ? (
        <ConnectorDialog
          key={editingInstance.id}
          environmentId={environmentId}
          botId={botId}
          settings={settings}
          instance={editingInstance}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </WorkspaceSection>
  );
}

/** One connector's permissions and its kind's own settings; each change saves at once. */
function ConnectorDialog({
  environmentId,
  botId,
  settings,
  instance,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly settings: BotSettings;
  readonly instance: BotConnectorInstance;
  readonly onClose: () => void;
}) {
  // Opens only for a connector in use, possibly before the profile shows it on.
  const [value, setValue] = useState({
    ...(settings.connectors[instance.id] ?? CONNECTOR_OFF),
    enabled: true,
  });
  const [error, setError] = useState<string | null>(null);
  const save = async (patch: Partial<BotConnectorSettings>) => {
    const before = value;
    const next = { ...value, ...patch };
    setValue(next);
    setError(null);
    try {
      await saveBotConnector(environmentId, botId, settings, instance.id, next);
      return true;
    } catch (cause) {
      setValue(before);
      setError(errorText(cause));
      return false;
    }
  };
  const chat = instance.kind === "chat";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{instance.name}</DialogTitle>
          <DialogDescription>
            {instance.status !== "ok" && instance.reason !== null
              ? `Now: ${instance.reason}.`
              : chat
                ? `Reads and sends as you with t3bot ${instance.id}. Others see only you.`
                : `Its command is t3bot ${instance.id}.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            {instance.operations.length > 0 || chat ? (
              <SettingsGroup>
                {instance.operations.map((operation) => (
                  <SettingsRow
                    key={operation.id}
                    title={operation.label}
                    control={
                      <PermissionSelect
                        label={`${operation.label} in ${instance.name}`}
                        value={value.permissions[operation.id] ?? "ask"}
                        onChange={(permission) =>
                          void save({
                            permissions: { ...value.permissions, [operation.id]: permission },
                          })
                        }
                      />
                    }
                  />
                ))}
                {chat ? (
                  <ChatRows
                    botId={botId}
                    instance={instance}
                    value={value}
                    onChange={(patch) => void save(patch)}
                  />
                ) : null}
              </SettingsGroup>
            ) : null}
            {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="destructive-outline"
            onClick={() =>
              void save({ enabled: false }).then((saved) => {
                if (saved) onClose();
              })
            }
          >
            Remove
          </Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** One connector the bot has on: its command, what it may do unasked, and whether it works now. */
function ConnectorSummary({
  instance,
  value,
  onOpen,
}: {
  readonly instance: BotConnectorInstance;
  readonly value: BotConnectorSettings;
  readonly onOpen: () => void;
}) {
  const facts = [
    ...instance.operations.map(
      (operation) =>
        `${operation.label}: ${value.permissions[operation.id] === "allow" ? "allowed" : "asks you"}`,
    ),
    ...(instance.kind === "chat" && value.config.mentions === true ? ["Wakes on @-mentions"] : []),
  ];
  return (
    <button type="button" onClick={onOpen} className={cn(PROFILE_ROW, "flex flex-col")}>
      <span className="flex min-w-0 items-center gap-1.5 text-sm">
        <span className="min-w-0 flex-1 truncate">{instance.name}</span>
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          t3bot {instance.id}
        </span>
      </span>
      {instance.status !== "ok" && instance.reason !== null ? (
        <span className="line-clamp-2 text-xs text-warning-foreground">{instance.reason}</span>
      ) : null}
      {facts.length > 0 ? (
        <span className="line-clamp-2 text-xs text-muted-foreground">{facts.join(" · ")}</span>
      ) : null}
    </button>
  );
}

interface OpenFile {
  readonly kind: BotNoteKind;
  /** The note's file name, or the skill's folder. */
  readonly name: string;
  readonly title: string;
}

function NoteDialog({
  environmentId,
  botId,
  file,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly file: OpenFile;
  readonly onClose: () => void;
}) {
  const name = file.kind === "note" ? file.name : "SKILL.md";
  const note = useForkResource<{ name: string; text: string }>(
    environmentId,
    botNotePath(botId, file.kind, file.name),
    (event) => invalidatesBot(event, botId, "profile"),
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{file.title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {note.data ? (
            name.endsWith(".md") ? (
              <ChatMarkdown text={note.data.text} cwd={undefined} className="text-sm" />
            ) : (
              <pre className="text-xs whitespace-pre-wrap wrap-anywhere">{note.data.text}</pre>
            )
          ) : note.error ? (
            <p className="text-sm text-destructive-foreground">{note.error.message}</p>
          ) : (
            <Spinner />
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function QuestionCard({
  environmentId,
  botId,
  question,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly question: BotQuestion;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [what, ...rest] = question.text.split("\n\n");
  const details = rest.join("\n\n");
  const answer = async (approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await forkRequest(environmentId, "/bots/question/answer", {
        method: "POST",
        body: { botId, questionId: question.id, approve },
      });
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };
  return (
    <BotCard
      icon={<MessageSquareWarningIcon className="size-3.5" />}
      title="Needs you"
      meta={`Lapses ${new Date(question.expiresAt).toLocaleString()}`}
      footerActions={
        <>
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => void answer(false)}
          >
            Decline
          </Button>
          <Button size="xs" disabled={busy} onClick={() => void answer(true)}>
            Approve
          </Button>
        </>
      }
    >
      <p className="text-sm">
        Wants to <strong className="font-medium">{what}</strong>
      </p>
      {details ? (
        <pre className="max-h-48 overflow-y-auto text-xs whitespace-pre-wrap wrap-anywhere text-muted-foreground">
          {details}
        </pre>
      ) : null}
      {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
    </BotCard>
  );
}

/** The modes the bot's provider offers, all when it reports none; `null` is the picker's first. */
function useRuntimeModes(environmentId: EnvironmentId, instanceId: string | null) {
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const resolved =
    instanceId ?? providerInstanceEntriesFor(providers, settings, null)[0]?.instanceId;
  const supported = providers.find(
    (provider) => provider.instanceId === resolved,
  )?.supportedRuntimeModes;
  return supported && supported.length > 0
    ? runtimeModeOptions.filter((mode) => supported.includes(mode))
    : runtimeModeOptions;
}

/** Mirrors the server: a mode the provider lacks runs as the broadest narrower one it has. */
function runtimeModeWithin(wanted: RuntimeMode, modes: ReadonlyArray<RuntimeMode>): RuntimeMode {
  const rank = runtimeModeOptions.indexOf(wanted);
  return modes.findLast((mode) => runtimeModeOptions.indexOf(mode) <= rank) ?? modes[0] ?? wanted;
}

function RuntimeModeSelect({
  modes,
  value,
  onChange,
}: {
  readonly modes: ReadonlyArray<RuntimeMode>;
  readonly value: RuntimeMode;
  readonly onChange: (mode: RuntimeMode) => void;
}) {
  return (
    <Select
      value={value}
      onValueChange={(mode) => {
        if (mode) onChange(mode);
      }}
    >
      <SelectTrigger aria-label="Permission mode" size="sm" className="w-40">
        <SelectValue>{resolveRuntimeModeOption(value).label}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {modes.map((mode) => (
          <SelectItem key={mode} value={mode}>
            {resolveRuntimeModeOption(mode).label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

const PERMISSION_LABELS: Record<BotPermission, string> = {
  allow: "Allow",
  ask: "Ask me",
};

function PermissionSelect({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: BotPermission;
  readonly onChange: (value: BotPermission) => void;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next) onChange(next);
      }}
    >
      <SelectTrigger aria-label={label} size="sm">
        <SelectValue>{PERMISSION_LABELS[value]}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        {(["allow", "ask"] as const).map((permission) => (
          <SelectItem key={permission} value={permission}>
            {PERMISSION_LABELS[permission]}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** A whole number that saves when the field is left or stepped, as T3's own interval fields do. */
function CountField({
  label,
  value,
  min,
  max,
  onCommit,
}: {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<number | null>(value);
  return (
    <NumberField
      value={draft}
      min={min}
      max={max}
      step={1}
      size="sm"
      className="w-32"
      onValueChange={setDraft}
      onValueCommitted={(next) => {
        const whole = next === null ? value : Math.round(next);
        setDraft(whole);
        if (whole !== value) onCommit(whole);
      }}
    >
      <NumberFieldGroup>
        <NumberFieldDecrement aria-label={`Fewer ${label}`} />
        <NumberFieldInput aria-label={label} />
        <NumberFieldIncrement aria-label={`More ${label}`} />
      </NumberFieldGroup>
    </NumberField>
  );
}

const CONNECTOR_OFF: BotConnectorSettings = { enabled: false, permissions: {}, config: {} };

function ProfileSettingRow({
  title,
  description,
  control,
}: {
  readonly title: string;
  readonly description?: string;
  readonly control: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <div className="min-w-32 flex-1">
        <p className="text-sm">{title}</p>
        {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      </div>
      <div className="ml-auto flex max-w-full min-w-0 items-center gap-1">{control}</div>
    </div>
  );
}

interface BotProfileControls {
  readonly bot: BotChatView["bot"] & BotWorkspace["bot"];
  readonly workThreadAction: ReactNode;
  readonly settingsShown: boolean;
  readonly onSettingsShownChange: (shown: boolean) => void;
  readonly onPause: (paused: boolean) => Promise<string | null>;
  readonly onDelete: () => void;
  readonly onSaved: () => Promise<void>;
}

function BotProfile({
  environmentId,
  detail,
  controls,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly detail: BotWorkspace;
  readonly controls: BotProfileControls;
  readonly children: ReactNode;
}) {
  const {
    bot,
    workThreadAction,
    settingsShown,
    onSettingsShownChange,
    onPause,
    onDelete,
    onSaved,
  } = controls;
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const [editingName, setEditingName] = useState(false);
  const cancelRename = useRef(false);
  const [saving, setSaving] = useState<{
    name: string;
    modelSelection: ModelSelection;
    settings: BotSettings;
  } | null>(null);
  const current = saving ?? bot;
  const modes = useRuntimeModes(environmentId, current.modelSelection.instanceId);
  const [error, setError] = useState<{ field: "name" | "settings"; text: string } | null>(null);
  const [pausePending, setPausePending] = useState(false);
  const [pauseError, setPauseError] = useState<string | null>(null);
  const settings = current.settings;
  const save = async (
    patch: Partial<BotSettings> & { name?: string; modelSelection?: ModelSelection },
  ) => {
    if (saving !== null) return;
    const { name, modelSelection, ...settingsPatch } = patch;
    const next = {
      name: name ?? current.name,
      modelSelection: modelSelection ?? current.modelSelection,
      settings: { ...settings, ...settingsPatch },
    };
    setSaving(next);
    setError(null);
    try {
      await forkRequest(environmentId, "/bots/settings", {
        method: "POST",
        body: {
          botId: bot.id,
          ...(name === undefined ? {} : { name }),
          ...(modelSelection === undefined ? {} : { modelSelection }),
          settings: {
            turnsPerDay: next.settings.turnsPerDay,
            runtimeMode: next.settings.runtimeMode,
            threadModel: next.settings.threadModel,
          },
        },
      });
      await onSaved();
    } catch (cause) {
      setError({ field: name === undefined ? "settings" : "name", text: errorText(cause) });
    }
    setSaving(null);
  };
  const finishRename = (input: HTMLInputElement) => {
    const name = input.value.trim();
    setEditingName(false);
    if (!cancelRename.current && name !== "" && name !== current.name) void save({ name });
  };
  const pause = async (paused: boolean) => {
    setPausePending(true);
    setPauseError(null);
    setPauseError(await onPause(paused));
    setPausePending(false);
  };
  const pauseLabel = bot.paused ? "Resume bot" : "Pause bot";
  const { label: modelLabel } = botModelPresentation(
    config?.providers ?? EMPTY_SERVER_PROVIDERS,
    current.modelSelection,
  );

  return (
    <>
      <section aria-label="Bot identity" className="px-3">
        <div className={SURFACE}>
          <div className="flex items-start gap-2">
            <BotAvatar name={current.name} />
            <div className="min-w-0 flex-1">
              {editingName ? (
                <Input
                  autoFocus
                  size="sm"
                  aria-label="Bot name"
                  maxLength={60}
                  defaultValue={current.name}
                  onBlur={(event) => finishRename(event.currentTarget)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key !== "Enter" && event.key !== "Escape") return;
                    event.preventDefault();
                    event.stopPropagation();
                    cancelRename.current = event.key === "Escape";
                    event.currentTarget.blur();
                  }}
                />
              ) : (
                <button
                  type="button"
                  aria-label={`Rename ${current.name}`}
                  disabled={saving !== null}
                  className="block max-w-full cursor-pointer truncate rounded-sm text-left text-sm font-medium hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default"
                  onClick={() => {
                    cancelRename.current = false;
                    setEditingName(true);
                  }}
                >
                  {current.name}
                </button>
              )}
              <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <span className="min-w-0 truncate">{modelLabel}</span>
                {workThreadAction}
              </div>
              {error?.field === "name" ? (
                <p role="alert" className="mt-1 text-xs text-destructive-foreground">
                  {error.text}
                </p>
              ) : null}
              {pauseError ? (
                <p role="alert" className="mt-1 text-xs text-destructive-foreground">
                  {pauseError}
                </p>
              ) : null}
            </div>
            <SharedTooltipTrigger label={pauseLabel} render={<span className="flex shrink-0" />}>
              <Switch
                aria-label={pauseLabel}
                checked={!bot.paused}
                disabled={pausePending}
                onCheckedChange={(running) => void pause(!running)}
              />
            </SharedTooltipTrigger>
          </div>
        </div>
      </section>
      {children}
      <WorkspaceSection
        title="Settings"
        collapsed={!settingsShown}
        onCollapsedChange={(collapsed) => onSettingsShownChange(!collapsed)}
        card
      >
        <fieldset className="contents" disabled={saving !== null}>
          <ProfileSettingRow
            title="Model"
            description="Its own turns: reading, planning, and replying to you."
            control={
              <DelegateModelPicker
                environmentId={environmentId}
                projectId={null}
                selection={current.modelSelection}
                triggerClassName={cn(
                  SETTINGS_PICKER_TRIGGER_CLASSNAME,
                  "max-w-40 shrink sm:max-w-40",
                )}
                onChange={(modelSelection) => void save({ modelSelection })}
              />
            }
          />
          <ProfileSettingRow
            title="Threads it starts"
            description={
              settings.threadModel === null
                ? "Same as its own model. It can still pick another for a thread."
                : "It can still pick another for a thread."
            }
            control={
              <>
                {settings.threadModel !== null ? (
                  <SettingResetButton
                    ariaLabel="Use its own model for threads it starts"
                    onClick={() => void save({ threadModel: null })}
                  />
                ) : null}
                <DelegateModelPicker
                  environmentId={environmentId}
                  projectId={null}
                  selection={settings.threadModel ?? current.modelSelection}
                  triggerClassName={cn(
                    SETTINGS_PICKER_TRIGGER_CLASSNAME,
                    "max-w-40 shrink sm:max-w-40",
                  )}
                  onChange={(threadModel) => void save({ threadModel })}
                />
              </>
            }
          />
          <ProfileSettingRow
            title="Permission mode"
            description={resolveRuntimeModeOption(settings.runtimeMode).description}
            control={
              <RuntimeModeSelect
                modes={modes}
                value={runtimeModeWithin(settings.runtimeMode, modes)}
                onChange={(runtimeMode) => void save({ runtimeMode })}
              />
            }
          />
          <ProfileSettingRow
            title="Turns a day"
            description={`${bot.turnsToday} used today.`}
            control={
              <CountField
                key={settings.turnsPerDay}
                label="turns a day"
                value={settings.turnsPerDay}
                min={1}
                max={10_000}
                onCommit={(turnsPerDay) => void save({ turnsPerDay })}
              />
            }
          />
          {error?.field === "settings" ? (
            <p role="alert" className="text-xs text-destructive-foreground">
              {error.text}
            </p>
          ) : null}
        </fieldset>
      </WorkspaceSection>
      {settingsShown ? (
        <>
          <ConnectorsSection environmentId={environmentId} botId={bot.id} detail={detail} />
          <div className="pl-14.5">
            <div className="-ml-2">
              <Button size="xs" variant="ghost-destructive" onClick={onDelete}>
                Delete bot
              </Button>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}

function ChatRows({
  botId,
  instance,
  value,
  onChange,
}: {
  readonly botId: string;
  readonly instance: BotConnectorInstance;
  readonly value: BotConnectorSettings;
  readonly onChange: (patch: Partial<BotConnectorSettings>) => void;
}) {
  const saved = typeof value.config.signature === "string" ? value.config.signature : "";
  const mentions = value.config.mentions === true;
  const [signature, setSignature] = useState(saved);
  const mentionBot = instance.info.mentionBot as { id: string; name: string } | null | undefined;
  const holder = mentionBot != null && mentionBot.id !== botId ? mentionBot.name : null;
  const setConfig = (patch: Record<string, unknown>) =>
    onChange({ config: { signature: saved, mentions, ...patch } });
  return (
    <>
      <SettingsRow
        title="Signature"
        description="Added on its own line to what it sends; {bot} is its name. Empty sends as written."
        control={
          <Input
            aria-label={`Signature in ${instance.name}`}
            value={signature}
            maxLength={200}
            placeholder="None"
            onChange={(event) => setSignature(event.target.value)}
            onBlur={() => {
              if (signature !== saved) setConfig({ signature });
            }}
            className="w-48"
          />
        }
      />
      <SettingsRow
        title="Wake on my @-mentions"
        description={
          holder !== null && !mentions
            ? `One bot per channel. ${holder} has them now; turning this on moves them here.`
            : "One bot per channel."
        }
        control={
          <Switch
            aria-label={`Wake on my @-mentions in ${instance.name}`}
            checked={mentions}
            onCheckedChange={(next) => setConfig({ mentions: next })}
          />
        }
      />
    </>
  );
}

const FOLLOW_LABELS = {
  now: "when it stops",
  attention: "when it fails or needs someone",
  routine: "only at its routines",
} as const;

const cardKey = (card: BotWorkspaceCard) =>
  card.kind === "item" ? `item:${card.item.id}` : `thread:${card.thread.threadId}`;

type CardActions = {
  readonly environmentId: EnvironmentId;
  readonly liveStates: ReadonlyMap<string, BotWorkspaceThreadLiveState>;
  readonly onOpen: OpenBotThread;
  readonly onHandBack: (threadId: string) => void;
  readonly onReopen: (itemId: number) => void;
  readonly busy: boolean;
};

function DoneGroups({
  cards,
  actions,
}: {
  readonly cards: ReadonlyArray<BotWorkspaceCard>;
  readonly actions: CardActions;
}) {
  const now = Date.parse(`${useNowMinute()}:00Z`);
  return (
    <div className="flex flex-col gap-4">
      {groupBotWorkspaceDone(cards, now).map((group) => (
        <DoneGroup key={group.title} group={group} actions={actions} />
      ))}
    </div>
  );
}

function DoneGroup({
  group,
  actions,
}: {
  readonly group: ReturnType<typeof groupBotWorkspaceDone>[number];
  readonly actions: CardActions;
}) {
  const { shown, toggle } = useShownRows(group.cards, 6);
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="px-3.5 text-xs font-medium text-muted-foreground">{group.title}</h4>
      <div className="flex flex-col gap-2.5">
        {shown.map((card) => (
          <WorkspaceCard key={cardKey(card)} card={card} {...actions} />
        ))}
      </div>
      {toggle}
    </div>
  );
}

/** One piece of work: an item with the threads it ran, or a thread of no item on its own. */
function WorkspaceCard({
  card,
  onReopen,
  ...rest
}: CardActions & { readonly card: BotWorkspaceCard }) {
  if (card.kind === "thread") {
    return (
      <div className={CARD}>
        {card.routineTitle === undefined ? null : (
          <p className="truncate px-2.5 pt-1 text-xs text-muted-foreground">{card.routineTitle}</p>
        )}
        <ThreadLink
          thread={card.thread}
          liveState={rest.liveStates.get(card.thread.threadId)}
          {...rest}
        />
      </div>
    );
  }
  const { item, status, threads } = card;
  const settled = item.status === "done" || item.setAside;
  const reopenable = settled && canReopenBotItem(item);
  return (
    <div className={CARD}>
      <div className="group/item flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm">
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            settled ? "text-muted-foreground" : "font-medium",
          )}
        >
          {item.title}
        </span>
        {status === "needs-you" ? (
          <Badge size="sm" variant="warning">
            <span aria-hidden className="size-1.5 rounded-full bg-current" />
            {BOT_WORKSPACE_ITEM_LABELS[status]}
          </Badge>
        ) : status ? (
          <span
            className={cn(
              "shrink-0 text-xs",
              status === "in-progress" ? "text-info-foreground" : "text-muted-foreground",
            )}
          >
            {BOT_WORKSPACE_ITEM_LABELS[status]}
          </span>
        ) : null}
        {/* Both share one cell, so the row keeps its width when Reopen replaces the time. */}
        <span className="grid shrink-0 grid-cols-1 grid-rows-1 items-center justify-items-end text-xs">
          <span
            className={cn(
              "col-start-1 row-start-1 tabular-nums",
              item.setAside && item.status !== "done"
                ? "text-muted-foreground"
                : "text-muted-foreground/70",
              reopenable &&
                "group-focus-within/item:invisible group-hover/item:invisible pointer-coarse:invisible",
            )}
          >
            {item.setAside && item.status !== "done" ? "Set aside" : shortSince(item.updatedAt)}
          </span>
          {reopenable ? (
            <button
              type="button"
              disabled={rest.busy}
              onClick={() => onReopen(item.id)}
              className={cn(
                PILL,
                "col-start-1 row-start-1 -my-0.5 opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
              )}
            >
              Reopen
            </button>
          ) : null}
        </span>
      </div>
      {settled ? (
        item.note.trim() ? (
          <p className="-mt-1 mb-1.5 truncate px-2.5 text-xs text-muted-foreground/70">
            {item.note}
          </p>
        ) : null
      ) : item.note ? (
        <ClampedLines
          text={`Next: ${item.note}`}
          collapseNewlines
          className="-mt-1 mb-1.5 px-2.5 text-xs leading-relaxed text-muted-foreground"
        />
      ) : null}
      {threads.map((thread) => (
        <ThreadLink
          key={thread.threadId}
          thread={thread}
          liveState={rest.liveStates.get(thread.threadId)}
          {...rest}
        />
      ))}
    </div>
  );
}

const THREAD_STATUS = {
  ...SIDEBAR_STATUS,
  takenOver: {
    icon: CircleUserRoundIcon,
    className: "text-warning-foreground",
    label: "Yours until handed back",
  },
  active: { icon: CircleDotIcon, className: "text-info-foreground", label: "Working" },
  stopped: { icon: CircleAlertIcon, className: "text-destructive-foreground/80", label: "Stopped" },
  finished: { icon: CircleCheckIcon, className: "text-muted-foreground/70", label: "Finished" },
  ready: { icon: CircleCheckIcon, className: "text-success-foreground", label: "Done" },
} satisfies Record<BotWorkspaceThreadStatus | "takenOver", (typeof SIDEBAR_STATUS)["working"]>;

function ThreadRunDuration({
  startedAt,
  environmentId,
}: {
  readonly startedAt: string;
  readonly environmentId: EnvironmentId;
}) {
  const now = Date.parse(`${useNowMinute()}:00Z`);
  return formatBotWorkspaceRunDuration(startedAt, toServerClock(environmentId, now));
}

function ThreadLink({
  thread,
  liveState,
  environmentId,
  onOpen,
  onHandBack,
  busy,
}: {
  readonly thread: BotWorkspace["threads"][number];
  readonly liveState: BotWorkspaceThreadLiveState | undefined;
  readonly environmentId: EnvironmentId;
  readonly onOpen: OpenBotThread;
  readonly onHandBack: (threadId: string) => void;
  readonly busy: boolean;
}) {
  const trigger = useSideThreadTrigger();
  const ref = scopeThreadRef(environmentId, ThreadId.make(thread.threadId));
  const state = liveState?.status ?? botWorkspaceThreadState(thread.status);
  const active = isBotWorkspaceThreadWorking(state);
  const { icon: Icon, className, label } = THREAD_STATUS[thread.takenOver ? "takenOver" : state];
  const startedAt = active ? liveState?.startedAt : null;
  return (
    <div className={cn(CARD_ROW, "text-xs")}>
      <Icon aria-hidden className={cn("size-3.5 shrink-0", className)} />
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              aria-description={label}
              {...trigger((intent) => onOpen(ref, intent))}
              className={cn(
                "flex min-w-0 flex-1 cursor-pointer items-center text-left hover:text-foreground",
                active ? "text-foreground" : "text-muted-foreground",
              )}
            />
          }
        >
          <span className="min-w-0 flex-1 truncate">{thread.title ?? "Untitled thread"}</span>
        </TooltipTrigger>
        <TooltipPopup side="top">Wakes the bot {FOLLOW_LABELS[thread.follow]}</TooltipPopup>
      </Tooltip>
      {thread.takenOver ? (
        <Button
          size="xs"
          variant="ghost-muted"
          className="-my-1"
          disabled={busy}
          onClick={() => onHandBack(thread.threadId)}
        >
          Hand back
        </Button>
      ) : (
        <span className="shrink-0 text-muted-foreground/70 tabular-nums">
          {startedAt ? (
            <ThreadRunDuration startedAt={startedAt} environmentId={environmentId} />
          ) : (
            shortSince(thread.createdAt)
          )}
        </span>
      )}
    </div>
  );
}

function RoleEditor({
  environmentId,
  botId,
  role,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly role: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value = draft ?? role;
  const cancel = () => {
    setDraft(null);
    setError(null);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await forkRequest(environmentId, "/bots/role", {
        method: "POST",
        body: { botId, role: value },
      });
      setDraft(null);
    } catch (cause) {
      setError(errorText(cause));
    }
    setSaving(false);
  };

  if (draft === null) {
    return (
      <WorkspaceSection
        title="Role"
        card
        action={
          <IconAction label="Edit role" onClick={() => setDraft(role)}>
            <PencilIcon />
          </IconAction>
        }
      >
        {role.trim() === "" ? (
          <p className="text-xs text-muted-foreground">Tell this bot its role in chat.</p>
        ) : (
          <Collapsed>
            <ChatMarkdown
              text={role}
              cwd={undefined}
              headingLevelOffset={3}
              className={PROFILE_MARKDOWN}
            />
          </Collapsed>
        )}
      </WorkspaceSection>
    );
  }

  return (
    <WorkspaceSection title="Role" card>
      <Textarea
        autoFocus
        value={value}
        placeholder="What this bot is responsible for, and its rules. The bot changes it only with your approval."
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") cancel();
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && draft !== role) {
            event.preventDefault();
            void save();
          }
        }}
        className="min-h-32"
      />
      {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
      <div className="flex justify-end gap-1.5">
        <Button size="xs" variant="ghost" onClick={cancel}>
          Cancel
        </Button>
        <Button size="xs" disabled={saving || draft === role} onClick={() => void save()}>
          Save
        </Button>
      </div>
    </WorkspaceSection>
  );
}

function DeleteBotDialog({
  environmentId,
  botId,
  name,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly name: string;
  readonly onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const remove = async () => {
    setDeleting(true);
    try {
      await forkRequest(environmentId, "/bots/delete", { method: "POST", body: { botId } });
      onClose();
    } catch (cause) {
      setError(cause instanceof ForkApiError ? cause.message : errorText(cause));
      setDeleting(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Delete {name}?</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <p className="text-sm text-muted-foreground">
            Its chat, workspace, and role are deleted. Threads it started stay as ordinary threads.
          </p>
          {error ? <p className="mt-2 text-xs text-destructive-foreground">{error}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={deleting} onClick={() => void remove()}>
            Delete
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
