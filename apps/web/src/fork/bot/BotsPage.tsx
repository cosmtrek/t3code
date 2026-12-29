import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import * as Atom from "effect/reactivity/Atom";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  BotMessageSquareIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SquareIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotIcon,
  ClockIcon,
  CopyIcon,
  QuoteIcon,
  ExternalLinkIcon,
  MessageSquareIcon,
  ForwardIcon,
  FileTextIcon,
  InboxIcon,
  InfoIcon,
  MessageSquareWarningIcon,
  MoreHorizontalIcon,
  PanelRightOpenIcon,
  PauseIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import {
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
import { resolveForkThreadStatus } from "../threadStatus";
import { BotCard } from "./BotCard";
import { BotThreadLink, type OpenBotThread } from "./BotThreadLink";
import { MessageCopyButton } from "../../components/chat/MessageCopyButton";
import { MESSAGE_HEADING_LEVEL } from "../../components/chat/TimelineRowParts";
import { BotHtmlActionsContext, BotHtmlRenderFrame } from "../ui/BotHtmlRenderFrame";
import { BotSendConfirmDialog } from "../ui/BotSendConfirmDialog";
import { botWidgetState } from "../ui/botWidgetState";
import type { BotReportPreview } from "./botWorkspaceStore";
import { BotWorkspacePanel, useBotWorkspace } from "./BotWorkspacePanel";
import { toastManager } from "../../components/ui/toast";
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
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/menu";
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
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { textDirection } from "@t3tools/shared/textDirection";
import { plainPreview } from "@t3tools/fork-client/text";
import { getTriggerDisplayModelName } from "../../components/chat/providerIconUtils";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { EnvironmentMachineIcon } from "../../components/EnvironmentMachineIcon";
import {
  brandProviderInstanceEntries,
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
import { observeResize } from "../../lib/observeResize";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { ForkApiError } from "@t3tools/fork-client/http";
import { forkRequest } from "../forkApiAccess";
import { DelegateModelPicker } from "../inbox/DelegateDialog";
import { SIDEBAR_STATUS } from "../inbox/followUpStatus";
import { IconAction } from "../inbox/IconAction";
import { Collapsed, useShownRows } from "../ui/disclosure";
import { CARD, CARD_ROW, INLINE_ACTION, PILL, SURFACE } from "../ui/styles";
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
  BotWorkspaceAttentionKind,
  BotWorkspaceTab,
  BotWorkspaceCard,
  BotWorkspaceThreadLiveState,
  BotWorkspaceThreadStatus,
  BotWorkspaceRoutine,
  RoutineWorkerRef,
  BotPermission,
  BotQuestion,
  BotQuestionAnswer,
  BotSettings,
  PendingBotMessage,
  ShownBotMessage,
} from "@t3tools/fork-client/bots";
import {
  embeddedBotWorkspace,
  botFailureLabel,
  hasExpandableText,
  botFailureTime,
  botWorkspaceThreadState,
  BOT_WORKSPACE_ITEM_LABELS,
  formatBotWorkspaceRunDuration,
  isBotWorkspaceThreadDimmed,
  isBotWorkspaceThreadWorking,
  resolveRoutineWorkerStatus,
  BOT_MEMORY_INDEX,
  botScheduleLabel,
  enabledBotConnectors,
  partitionBotWorkspace,
  canReopenBotItem,
  botRoutineNote,
  groupBotChat,
  groupBotWorkspaceDone,
  mergeRoutineWorkers,
  pendingBotMessage,
  withPendingMessages,
} from "@t3tools/fork-client/bots";
import { useProject, useQuietThreadShell } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { botStep } from "./botStep";
import { subscribeToForkEvents, useForkResource, type ForkResource } from "../useForkResource";
import { invalidatesBot } from "@t3tools/fork-client/sse";
import { useBotListing } from "./botListings";
import { useBotChatPaging } from "@t3tools/fork-client/useBotChatPaging";
import { BotComposer, type BotComposerHandle } from "./BotComposer";
import { BotAvatar } from "./BotAvatar";
import { ContinueInThreadDialog, type BotContinuationTarget } from "./ContinueInThreadDialog";
import { formatDayAwareTimestamp, formatShortTimestamp } from "../../timestampFormat";
import { formatBotRoutineTime } from "./botSchedule";
import { openFullBotThread } from "./botWorkspacePanelActions";
import { BotMessageAttachments } from "./BotMessageAttachments";
import { highlightCitationInDocument, revealCitedText } from "./revealCitedText";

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
            explicitBotId={search.botId ?? null}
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
  explicitBotId,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string | null;
  readonly explicitBotId: string | null;
}) {
  const navigate = useNavigate();
  const listing = useBotListing(environmentId);
  const [creating, setCreating] = useState(false);
  const bots = listing.data?.bots ?? [];
  const requestedMissing =
    explicitBotId !== null &&
    listing.data !== null &&
    !bots.some((candidate) => candidate.id === explicitBotId);
  const bot = requestedMissing
    ? null
    : (bots.find((candidate) => candidate.id === botId) ?? bots[0] ?? null);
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
  const fallbackBot = bots[0] ?? null;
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
      ) : requestedMissing ? (
        <BotsEmpty
          title="Bot not found"
          description="This bot is no longer available in this environment."
        >
          {fallbackBot ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                rememberBot(environmentId, fallbackBot.id);
                void navigate({
                  to: "/bots",
                  search: { environmentId, botId: fallbackBot.id },
                  replace: true,
                });
              }}
            >
              Open {fallbackBot.name}
            </Button>
          ) : null}
        </BotsEmpty>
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
                  Sent as the first message. The bot adds the rules you give it to its instructions.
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
              {error ? <p className="text-xs text-error-foreground">{error}</p> : null}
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
  onOpenInPanel,
  onOpenThread,
  onContinue,
  ...replyProps
}: Omit<BotReplyProps, "message" | "showMeta"> & {
  readonly row: Extract<BotChatRow, { readonly kind: "routine" }>;
  readonly onOpenThread: OpenBotThread;
  readonly onContinue: (target: BotContinuationTarget) => void;
  readonly onOpenInPanel: (report: {
    readonly id: string;
    readonly title: string;
    readonly meta: string;
    readonly body: string;
    readonly reports: ReadonlyArray<BotReportPreview>;
  }) => void;
}) {
  const lastReport = row.reports.at(-1);
  const note = botRoutineNote(row);
  const time = botCardTime(row.start, row.end);
  const meta = note ? `${time} · ${note}` : time;
  const combinedText = row.reports
    .map((report) => report.text)
    .filter(Boolean)
    .join("\n\n");
  const hasReportText = combinedText.length > 0;
  const reports = row.reports.map(({ id, text, renders }) => ({
    messageId: id,
    text,
    renders: renders ?? [],
  }));
  const canOpenReport = hasReportText || reports.some((report) => report.renders.length > 0);
  return (
    <BotCard
      icon={<ClockIcon className="size-3.5" />}
      title={row.title}
      meta={meta}
      headerActions={
        <>
          {canOpenReport && lastReport ? (
            <ContinueThreadAction
              onClick={() =>
                onContinue({
                  messageId: lastReport.id,
                  contextLabel: row.title,
                  preview: plainPreview(combinedText) || "Routine report",
                })
              }
            />
          ) : null}
          <RoutineCardActions
            workers={row.workers ?? []}
            environmentId={replyProps.environmentId}
            workThreadId={replyProps.workThreadId}
            onOpen={onOpenThread}
            reportText={combinedText}
            onOpenReport={
              canOpenReport
                ? () =>
                    onOpenInPanel({
                      id: `routine:${row.id}`,
                      title: row.title,
                      meta,
                      body: combinedText,
                      reports,
                    })
                : undefined
            }
          />
        </>
      }
    >
      {lastReport ? (
        <Collapsed>
          <div className="flex min-w-0 flex-col gap-3">
            {row.reports.map((report) => (
              <BotReply
                key={report.id}
                {...replyProps}
                message={report}
                textFirst
                hideRenderOpenInPanel
              />
            ))}
          </div>
        </Collapsed>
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

function ContinueThreadAction({ onClick }: { readonly onClick: () => void }) {
  return (
    <IconAction label="Continue in thread" onClick={onClick}>
      <ForwardIcon />
    </IconAction>
  );
}

function RoutineCardActions({
  workers,
  environmentId,
  workThreadId,
  onOpen,
  reportText,
  onOpenReport,
}: {
  readonly workers: ReadonlyArray<RoutineWorkerRef>;
  readonly environmentId: EnvironmentId;
  readonly workThreadId: string | null;
  readonly onOpen: OpenBotThread;
  readonly reportText: string;
  readonly onOpenReport: (() => void) | undefined;
}) {
  const trigger = useSideThreadTrigger();
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: "Report copied" }),
    onError: () => toastManager.add({ type: "error", title: "Could not copy report" }),
  });
  const open = (id: string) =>
    trigger((intent) => onOpen(scopeThreadRef(environmentId, ThreadId.make(id)), intent));
  const threadId = workers[0]?.threadId ?? workThreadId;
  if (!onOpenReport && workers.length <= 1) {
    return threadId === null ? null : (
      <IconAction label="Open thread" {...open(threadId)}>
        <ExternalLinkIcon />
      </IconAction>
    );
  }
  return (
    <Menu>
      <MenuTrigger render={<IconAction label={onOpenReport ? "More actions" : "Open thread"} />}>
        {onOpenReport ? <MoreHorizontalIcon /> : <ExternalLinkIcon />}
      </MenuTrigger>
      <MenuPopup align="end" className="w-[min(18rem,calc(100vw-2rem))]">
        {onOpenReport ? (
          <>
            <MenuItem onClick={onOpenReport}>
              <PanelRightOpenIcon />
              Open in panel
            </MenuItem>
            {reportText ? (
              <MenuItem onClick={() => copyToClipboard(reportText)}>
                <CopyIcon />
                Copy report
              </MenuItem>
            ) : null}
          </>
        ) : null}
        {workers.length > 1 ? (
          <>
            {onOpenReport ? <MenuSeparator /> : null}
            <RoutineWorkerMenuGroup workers={workers} environmentId={environmentId} open={open} />
            {workThreadId !== null ? (
              <>
                <MenuSeparator />
                <MenuItem {...open(workThreadId)}>
                  <ExternalLinkIcon />
                  Bot work thread
                </MenuItem>
              </>
            ) : null}
          </>
        ) : threadId !== null ? (
          <MenuItem {...open(threadId)}>
            <ExternalLinkIcon />
            Open thread
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

function RoutineWorkerMenuGroup({
  workers,
  environmentId,
  open,
}: {
  readonly workers: ReadonlyArray<RoutineWorkerRef>;
  readonly environmentId: EnvironmentId;
  readonly open: (id: string) => ReturnType<ReturnType<typeof useSideThreadTrigger>>;
}) {
  const liveStates = useWorkspaceThreadStates(
    environmentId,
    workers.map((worker) => worker.threadId),
  );
  return (
    <MenuGroup>
      <MenuGroupLabel>Workers</MenuGroupLabel>
      {workers.map((worker) => {
        const state = resolveRoutineWorkerStatus(worker.status, liveStates.get(worker.threadId));
        const status = THREAD_STATUS[state];
        const title = worker.title ?? "Worker";
        return (
          <MenuItem
            key={worker.threadId}
            aria-description={status.label}
            {...open(worker.threadId)}
          >
            <span
              aria-hidden
              className={cn("size-1.5 shrink-0 rounded-full bg-current", status.className)}
            />
            <span
              dir={textDirection(title)}
              className={cn(
                "min-w-0 flex-1 truncate",
                isBotWorkspaceThreadDimmed(state) && "text-muted-foreground",
              )}
            >
              {title}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground/70 tabular-nums">
              {shortSince(worker.updatedAt)}
            </span>
          </MenuItem>
        );
      })}
    </MenuGroup>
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
  const [timelineGutter, setTimelineGutter] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- matches the composer lane to the scrollport's classic scrollbar gutters
  useEffect(() => {
    if (!chatViewport) return;
    const measure = () =>
      setTimelineGutter((chatViewport.offsetWidth - chatViewport.clientWidth) / 2);
    measure();
    return observeResize(chatViewport, measure);
  }, [chatViewport]);
  const [pending, setPending] = useState<ReadonlyArray<PendingBotMessage>>([]);
  const [continuation, setContinuation] = useState<BotContinuationTarget | null>(null);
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
    data && !embeddedProfile && workspaceOpen
      ? `/bots/profile?botId=${encodeURIComponent(botId)}`
      : null,
    (event) => invalidatesBot(event, botId, "profile"),
  );
  const profileData = embeddedProfile ?? profile.data;
  const openFileInPanel = (path: string, line?: number) => {
    if (!wide && !workspaceOpen) setFileOpenedOverlay(true);
    files.openFile(path, line);
    setWorkspaceOpen(true);
  };
  const openPreviewInPanel = (preview: Parameters<typeof files.openPreview>[0]) => {
    const open = () => {
      if (!wide && !workspaceOpen) setFileOpenedOverlay(true);
      files.openPreview(preview);
      setWorkspaceOpen(true);
    };
    if (preview.reports?.some((report) => report.renders.length > 0)) {
      void botWidgetState.flushAll().then(open);
    } else open();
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
      const messageError = errorText(cause);
      setError(messageError);
      setPending((current) =>
        current.map((other) => (other.key === entry.key ? { ...other, failed: true } : other)),
      );
      return messageError;
    }
  };
  const retry = (entry: PendingBotMessage) => {
    setPending((current) => current.filter((other) => other !== entry));
    void send(entry.text, entry.attachments);
  };
  const cancelWaiting = async (message: ShownBotMessage) => {
    const pendingEntry = message.pending;
    if (pendingEntry) {
      setPending((current) => current.filter((other) => other.key !== pendingEntry.key));
    }
    const serverMessageId = pendingEntry ? pendingEntry.messageId : message.id;
    if (!serverMessageId) return;
    setError(null);
    try {
      await forkRequest(environmentId, "/bots/chat/cancel", {
        method: "POST",
        body: { botId, messageId: serverMessageId },
      });
      await detail.refresh();
    } catch (cause) {
      setError(errorText(cause));
    }
  };
  const stopTurn = async () => {
    setError(null);
    try {
      await forkRequest(environmentId, "/bots/stop", { method: "POST", body: { botId } });
      await detail.refresh();
    } catch (cause) {
      setError(errorText(cause));
    }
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
    const handled = revealCitedText(event.target, {
      onUnavailable: async (citation) => {
        const result = await paging.loadAroundMessage(citation.messageId);
        if (result.found) {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
          if (highlightCitationInDocument(citation)) return;
        }
        openPreviewInPanel({
          id: `citation:${citation.messageId}:${citation.start}`,
          previewKind: "citation",
          title: "Cited excerpt",
          subtitle: result.message
            ? "From earlier in this chat"
            : "Quoted from an earlier response",
          body: citation.text,
          ...(result.message ? { meta: formatTimestamp(result.message.createdAt) } : {}),
        });
      },
    });
    if (!handled) return;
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
  const cancelChatMessage = useStableCallback((message: ShownBotMessage) => {
    void cancelWaiting(message);
  });
  const openChatThread = useStableCallback(openThread);
  const openRoutineReport = useStableCallback(
    (report: {
      readonly id: string;
      readonly title: string;
      readonly meta: string;
      readonly body: string;
      readonly reports: ReadonlyArray<BotReportPreview>;
    }) => {
      openPreviewInPanel({
        id: report.id,
        previewKind: "routine",
        title: report.title,
        meta: report.meta,
        body: report.body,
        reports: report.reports,
        markdown: true,
      });
    },
  );
  const workThreadRef =
    workThreadId === null ? null : scopeThreadRef(environmentId, ThreadId.make(workThreadId));

  const viewThread = workThreadRef ? (
    <IconAction label="Open thread" {...trigger((intent) => openThread(workThreadRef, intent))}>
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
    <BotHtmlActionsContext
      value={
        data
          ? {
              botId,
              botName: data.bot.name,
              wide,
              cite: (citation) => composerRef.current?.cite(citation) ?? false,
              fillDraft: (text) => composerRef.current?.fillDraft(text) ?? false,
              send,
              openRender: (messageId, render) =>
                openPreviewInPanel({
                  id: `render:${messageId}:${render.attachmentId}`,
                  previewKind: "render",
                  title: render.title,
                  body: "",
                  reports: [{ messageId, text: "", renders: [render] }],
                }),
            }
          : null
      }
    >
      <BotSendConfirmDialog />
      <section className={cn("flex flex-1 flex-col", wide ? "min-w-[420px]" : "min-w-0")}>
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
          {/* Inside the header, never a floating sibling: desktop drag regions ignore z-index. */}
          {data && workspaceOpen ? null : openPanelControls}
        </PaneHeader>
        {data === null ? (
          detail.error ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <BotsEmpty title="Bot could not load" description={detail.error.message}>
                <Button size="sm" variant="outline" onClick={() => void detail.refresh()}>
                  Retry
                </Button>
              </BotsEmpty>
            </div>
          ) : (
            <div className="flex flex-1 items-center justify-center">
              <Spinner />
            </div>
          )
        ) : (
          <>
            <AssistantSelectionToolbar
              viewport={chatViewport}
              isWorking={data.workingSince !== null}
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
              <div className="relative mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4 px-4 py-6">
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
                {data.chat.length === 0 ? (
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
                        onOpenInPanel={openRoutineReport}
                        onOpenThread={openChatThread}
                        onContinue={setContinuation}
                        environmentId={environmentId}
                        botId={botId}
                        workThreadId={workThreadId}
                        cwd={cwd}
                        onOpenFileInPanel={openChatFile}
                      />
                    ) : row.kind === "failure" ? (
                      <BotEndingCard key={row.id} row={row} viewThread={viewThread} />
                    ) : (
                      <div key={row.message.id} className="flex flex-col gap-2">
                        {row.timeBreak ? (
                          <div
                            role="separator"
                            className="pt-2 text-center text-xs text-muted-foreground/70 tabular-nums"
                          >
                            {formatTimestamp(row.message.createdAt)}
                          </div>
                        ) : null}
                        <ChatLine
                          message={row.message}
                          environmentId={environmentId}
                          botId={botId}
                          workThreadId={workThreadId}
                          cwd={cwd}
                          onOpenFileInPanel={openChatFile}
                          onContinue={setContinuation}
                          onRetry={retryChatMessage}
                          onCancel={cancelChatMessage}
                        />
                      </div>
                    ),
                  )}
                </MarkdownThreadChipContext>
                {data.workingSince ? (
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
              // Same bottom gap and reading width as the thread composer, so both composers align.
              className="mx-auto max-w-(--chat-content-max-width) px-4 pb-4 sm:pb-5"
              style={{ width: `calc(100% - ${timelineGutter * 2}px)` }}
              onClickCapture={revealOnCitationClick}
            >
              {data.questions.length > 0 ? (
                <div className="mb-2">
                  <ApprovalDock
                    environmentId={environmentId}
                    botId={botId}
                    questions={data.questions}
                    onInspect={(question) => {
                      const [what, ...rest] = question.text.split("\n\n");
                      const details = rest.join("\n\n");
                      openPreviewInPanel({
                        id: `approval:${question.id}`,
                        previewKind: "approval",
                        title: "Approval details",
                        subtitle: what ? `Wants to ${what}` : "Needs you",
                        meta: `Lapses ${new Date(question.expiresAt).toLocaleString()}`,
                        body: details || question.text,
                      });
                    }}
                  />
                </div>
              ) : null}
              {data.bot.paused ? (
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
                placeholder={`Message ${data.bot.name}`}
                status={error ? <span className="text-error-foreground">{error}</span> : null}
                workingSince={data.workingSince}
                onStop={() => void stopTurn()}
                onSend={send}
              />
            </div>
          </>
        )}
      </section>
      {data && continuation ? (
        <ContinueInThreadDialog
          key={continuation.messageId}
          environmentId={environmentId}
          botId={botId}
          botName={data.bot.name}
          target={continuation}
          onClose={() => setContinuation(null)}
          onBotThreadStarted={() => {
            void detail.refresh();
            void profile.refresh();
          }}
        />
      ) : null}
      {data && workspaceOpen ? (
        <BotWorkspacePanel
          files={files}
          cwd={cwd}
          memoryPath={profileData?.memory.path}
          name={data.bot.name}
          hasThread={workThreadId !== null}
          overlay={!wide}
          titlebarControls={openPanelControls}
          workThreadAction={
            workThreadRef ? (
              <IconAction
                label="Open work thread"
                {...trigger((intent) => openThread(workThreadRef, intent))}
              >
                <MessageSquareIcon />
              </IconAction>
            ) : null
          }
          onCloseOverlay={() => {
            setWorkspaceOpen(false);
            setFileOpenedOverlay(false);
          }}
          onCloseDetail={() => {
            if (!wide && fileOpenedOverlay) {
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
              onOpenMemory={(name, title) => {
                files.openMemory(name, title);
                setWorkspaceOpen(true);
              }}
              onOpenSkill={(skillKind, folder, title) => {
                files.openSkill(skillKind, folder, title);
                setWorkspaceOpen(true);
              }}
              doneShown={files.doneShown}
              onDoneShownChange={files.setDoneShown}
              profileControls={{
                bot: { ...data.bot, ...profileData.bot },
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
    </BotHtmlActionsContext>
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
    config?.settings,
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
  settings?: Parameters<typeof brandProviderInstanceEntries>[1] | undefined,
) {
  const derived = deriveProviderInstanceEntries(providers);
  const entries = settings ? brandProviderInstanceEntries(derived, settings) : derived;
  const entry = entries.find((candidate) => candidate.instanceId === selection.instanceId);
  const badge = entry !== undefined && shouldShowInstanceBadge(entry, entries);
  const model = entry?.models.find((candidate) => candidate.slug === selection.model);
  const modelLabel = model ? getTriggerDisplayModelName(model, entry?.driverKind) : selection.model;
  return { entry, badge, label: badge ? `${modelLabel} · ${entry.displayName}` : modelLabel };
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

/** The bot at work: quiet single-line row showing the latest step; click expands recent 3–5 steps. */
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
  const [expanded, setExpanded] = useState(false);
  const [pushed, setPushed] = useState<{
    readonly read: BotChatView;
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
  const baseSteps =
    data.recentActivity && data.recentActivity.length > 0
      ? data.recentActivity
      : data.activity
        ? [data.activity]
        : [];
  const steps = mergeRecentActivities(baseSteps, pushed.read === data ? pushed.items : []);
  const latest = steps.at(-1) ?? null;
  const trigger = useSideThreadTrigger();
  const threadId = latest?.threadId ?? data.bot.workThreadId;
  const ref = threadId === null ? null : scopeThreadRef(environmentId, ThreadId.make(threadId));
  const thread = useQuietThreadShell(ref);
  const project = useProject(
    thread === null ? null : scopeProjectRef(environmentId, thread.projectId),
  );
  const root = thread?.worktreePath ?? project?.workspaceRoot ?? data.workspacePath;
  const m = useMessages();
  const parsedSteps = steps.map((entry) => ({
    entry,
    step: botStep(entry.step, root),
  }));
  const latestParsed = parsedSteps.at(-1) ?? null;
  const canExpand = parsedSteps.length > 0 || ref !== null;

  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-sm text-muted-foreground">
      {canExpand ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
          className="group flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-1 py-1 text-left transition-colors duration-120 outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <WorkEntryIcon
            name={latestParsed?.step?.icon ?? "message-circle"}
            className="size-3.5 shrink-0 text-info-foreground opacity-80"
          />
          <span className="shrink-0 text-xs font-medium tabular-nums">
            Working for{" "}
            <span
              ref={tickTextContent(() => formatWorkingTimerNow(since, environmentId, m), true)}
            />
          </span>
          {latestParsed ? (
            <>
              <span aria-hidden className="text-muted-foreground/50">
                ·
              </span>
              <span
                onPointerEnter={(event) => {
                  const label = event.currentTarget;
                  label.title =
                    label.scrollWidth > label.clientWidth ? (label.textContent ?? "") : "";
                }}
                className="min-w-0 truncate text-xs text-muted-foreground group-hover:text-foreground"
              >
                {latestParsed.step?.label ?? latestParsed.entry.text}
              </span>
            </>
          ) : null}
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-150",
              expanded && "rotate-180",
            )}
          />
        </button>
      ) : (
        <span className="px-1 text-xs font-medium tabular-nums">
          Working for{" "}
          <span ref={tickTextContent(() => formatWorkingTimerNow(since, environmentId, m), true)} />
        </span>
      )}
      {expanded && canExpand ? (
        <div className={cn(SURFACE, "gap-1.5 py-2.5 text-xs")}>
          {parsedSteps.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {parsedSteps.map(({ entry, step }, index) => (
                <li
                  key={`${entry.threadId}:${entry.text}`}
                  className="flex min-w-0 items-center gap-2 text-muted-foreground"
                >
                  <WorkEntryIcon
                    name={step?.icon ?? "message-circle"}
                    className="size-3.5 shrink-0 opacity-70"
                  />
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate",
                      index === parsedSteps.length - 1 && "text-foreground",
                    )}
                  >
                    {step?.label ?? entry.text}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {ref ? (
            <div className="flex pt-0.5">
              <button
                type="button"
                {...trigger((intent) => onOpen(ref, intent))}
                className={cn(INLINE_ACTION, "inline-flex items-center gap-2 text-xs")}
              >
                <ExternalLinkIcon aria-hidden className="size-3.5 shrink-0" />
                Open thread
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

type BotReplyProps = {
  readonly textFirst?: boolean;
  readonly hideRenderOpenInPanel?: boolean;
  readonly message: ShownBotMessage;
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  /** Where the bot wrote its replies: images and files they name load through it. */
  readonly workThreadId: string | null;
  readonly cwd: string | undefined;
  readonly onOpenFileInPanel: (path: string, line?: number) => void;
  readonly showMeta?: boolean;
  readonly onContinue?: (target: BotContinuationTarget) => void;
};

/** Drawn as a thread's timeline draws its messages, so the two read the same. */
function ChatLine({
  onRetry,
  onCancel,
  ...props
}: Omit<BotReplyProps, "showMeta"> & {
  readonly onRetry: (entry: PendingBotMessage) => void;
  readonly onCancel: (message: ShownBotMessage) => void;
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
          <span className="flex items-center gap-1.5 pe-1 text-xs text-error-foreground">
            <span>Not sent</span>
            <span aria-hidden className="text-muted-foreground/60">
              ·
            </span>
            <button
              type="button"
              onClick={() => onRetry(pending)}
              className="cursor-pointer font-medium text-foreground hover:opacity-80"
            >
              Retry
            </button>
            <span aria-hidden className="text-muted-foreground/60">
              ·
            </span>
            <button type="button" onClick={() => onCancel(message)} className={INLINE_ACTION}>
              Cancel
            </button>
          </span>
        ) : waiting ? (
          <span className="flex items-center gap-1.5 pe-1 text-xs text-muted-foreground">
            <span>Waiting for the bot</span>
            <span aria-hidden className="text-muted-foreground/60">
              ·
            </span>
            <button type="button" onClick={() => onCancel(message)} className={INLINE_ACTION}>
              Cancel
            </button>
          </span>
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
  textFirst,
  hideRenderOpenInPanel,
  onContinue,
}: BotReplyProps) {
  const pages = message.renders?.map((render) => (
    <div key={render.attachmentId} className="html-preview-lane min-w-0">
      <BotHtmlRenderFrame
        environmentId={environmentId}
        render={render}
        messageId={message.id}
        {...(hideRenderOpenInPanel ? { hideOpenInPanel: true } : {})}
      />
    </div>
  ));
  const hasContent = message.text !== "" || Boolean(message.attachments?.length || pages?.length);
  const canContinue =
    hasContent &&
    message.role === "bot" &&
    message.pending === undefined &&
    onContinue !== undefined;
  const meta =
    showMeta && (message.text !== "" || canContinue) ? (
      <MessageMeta
        text={message.text}
        createdAt={message.createdAt}
        {...(canContinue
          ? {
              onContinue: () =>
                onContinue({
                  messageId: message.id,
                  contextLabel: "Bot reply",
                  preview: plainPreview(message.text) || "Attachment",
                }),
            }
          : {})}
      />
    ) : null;
  const markdown =
    message.text === "" ? null : (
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
        {meta}
      </div>
    );
  return (
    <div className="group flex min-w-0 flex-col gap-3 px-1">
      {textFirst ? markdown : pages}
      {textFirst ? pages : markdown}
      {markdown === null ? meta : null}
    </div>
  );
}

function MessageMeta({
  text,
  createdAt,
  onContinue,
}: {
  readonly text: string;
  readonly createdAt: string;
  readonly onContinue?: () => void;
}) {
  const formatTimestamp = useFormatTimestamp();
  return (
    <div className="flex items-center gap-2 pe-1 opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
      {text ? <MessageCopyButton text={text} size="icon-xs" variant="ghost" /> : null}
      {onContinue ? <ContinueThreadAction onClick={onContinue} /> : null}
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
    <section className="flex flex-col gap-1.5 ps-3 pe-1.5">
      <div className={cn("flex items-center gap-2", onCollapsedChange ? "h-7" : "h-6")}>
        {onCollapsedChange ? (
          <button
            type="button"
            onClick={() => onCollapsedChange(!collapsed)}
            aria-expanded={!collapsed}
            className="group/fold flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-3.5 text-left text-xs font-medium text-muted-foreground outline-none transition-colors duration-120 hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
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
          <h3 className="flex min-w-0 flex-1 px-3.5 text-xs font-medium text-muted-foreground">
            {heading}
          </h3>
        )}
        {action ? <div className="flex">{action}</div> : null}
      </div>
      {collapsed ? null : card ? <div className={SURFACE}>{children}</div> : children}
    </section>
  );
}

/** Rules match the timestamp divider; `!` beats the unlayered dark-mode chat-markdown rule meant for bubbles. */
const BOT_MARKDOWN_RULE = "[&_hr]:border-border/70!";

/** A narrow panel: headings stay below the section titles and paragraphs close; `!` beats the unlayered chat-markdown rules. */
const PROFILE_MARKDOWN =
  "text-sm [&_:is(h1,h2,h3,h4,h5,h6)]:mt-3! [&_:is(h1,h2,h3,h4,h5,h6)]:mb-1! [&_:is(h1,h2,h3,h4,h5,h6)]:text-sm! [&_:is(p,ul,ol)]:my-1.5! [&>:first-child]:mt-0!";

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
          status: resolveForkThreadStatus(shell),
          startedAt: resolveThreadWorkingStartedAt(shell),
          updatedAt: shell.updatedAt,
        });
      }
    }
    return states;
  });
});

function useWorkspaceThreadStates(environmentId: EnvironmentId, threadIds: ReadonlyArray<string>) {
  return useAtomValue(
    threadIds.length > 0
      ? workspaceThreadStates(JSON.stringify([environmentId, threadIds]))
      : emptyWorkspaceThreadStates,
  );
}

function WorkspaceContent({
  view,
  environmentId,
  botId,
  detail,
  onOpenThread,
  onOpenMemory,
  onOpenSkill,
  doneShown,
  onDoneShownChange,
  profileControls,
}: {
  readonly view: BotWorkspaceTab;
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly detail: BotWorkspace;
  readonly onOpenThread: OpenBotThread;
  readonly onOpenMemory: (name: string, title: string) => void;
  readonly onOpenSkill: (
    skillKind: "skill" | "shared-skill",
    folder: string,
    title: string,
  ) => void;
  readonly doneShown: boolean;
  readonly onDoneShownChange: (shown: boolean) => void;
  readonly profileControls: BotProfileControls;
}) {
  const { threads, memory, instructions } = detail;
  const [error, setError] = useState<string | null>(null);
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
  const runNow = (routineId: number) =>
    void post(`routine:${routineId}`, "/bots/routine/run", { routineId });
  const removeRoutine = async (routineId: number, title: string) => {
    const message = `Delete the routine "${title}"? It will stop running.`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (confirmed) await post(`routine:${routineId}`, "/bots/routine/remove", { routineId });
  };
  const liveStates = useWorkspaceThreadStates(
    environmentId,
    view === "work" ? threads.map((thread) => thread.threadId) : [],
  );
  const { needsYou, ready, working, routines, done } = partitionBotWorkspace(detail, liveStates);
  const reopen = (itemId: number) => void post(`item:${itemId}`, "/bots/item/reopen", { itemId });
  const settleItem = (itemId: number) =>
    void post(`settle:${itemId}`, "/bots/item/done", { itemId });
  const settleThread = (threadId: string) =>
    void post(`settle-thread:${threadId}`, "/bots/thread/settle", { threadId });
  const cardProps = {
    environmentId,
    liveStates,
    onOpen: onOpenThread,
    onReopen: reopen,
    onSettleItem: settleItem,
    onSettleThread: settleThread,
    busy: pending !== null,
  };
  const hasActiveWork = needsYou.length > 0 || ready.length > 0 || working.length > 0;

  return (
    <div className="flex min-h-0 flex-1 scrollbar-gutter-stable flex-col gap-5 overflow-y-auto py-4">
      {error ? <p className="ps-3 pe-1.5 text-xs text-error-foreground">{error}</p> : null}
      {view === "work" ? (
        <>
          {!hasActiveWork ? (
            <WorkspaceSection title="Active" card>
              <p className="text-xs text-muted-foreground">Nothing active.</p>
            </WorkspaceSection>
          ) : (
            <>
              {needsYou.length > 0 ? (
                <WorkspaceSection title="Needs you">
                  <div className="flex flex-col gap-2.5">
                    {needsYou.map((card) => (
                      <WorkspaceCard
                        key={cardKey(card)}
                        card={card}
                        sectionKind="needs-you"
                        {...cardProps}
                      />
                    ))}
                  </div>
                </WorkspaceSection>
              ) : null}
              {ready.length > 0 ? (
                <WorkspaceSection title="Ready">
                  <div className="flex flex-col gap-2.5">
                    {ready.map((card) => (
                      <WorkspaceCard
                        key={cardKey(card)}
                        card={card}
                        sectionKind="ready"
                        {...cardProps}
                      />
                    ))}
                  </div>
                </WorkspaceSection>
              ) : null}
              {working.length > 0 ? (
                <WorkspaceSection title="Working">
                  <div className="flex flex-col gap-2.5">
                    {working.map((card) => (
                      <WorkspaceCard
                        key={cardKey(card)}
                        card={card}
                        sectionKind="working"
                        {...cardProps}
                      />
                    ))}
                  </div>
                </WorkspaceSection>
              ) : null}
            </>
          )}
          <WorkspaceSection title="Routines" card>
            {routines.length === 0 ? (
              <p className="text-xs text-muted-foreground">Ask in chat to set a routine.</p>
            ) : null}
            {routines.map(({ routine, threads }) => (
              <WorkspaceRoutineRow
                key={routine.id}
                routine={routine}
                threads={threads}
                environmentId={environmentId}
                liveStates={liveStates}
                onOpen={onOpenThread}
                busy={pending !== null}
                onRunNow={() => runNow(routine.id)}
                onRemove={() => void removeRoutine(routine.id, routine.title)}
              />
            ))}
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
          <InstructionsEditor
            key={botId}
            environmentId={environmentId}
            botId={botId}
            instructions={instructions}
          />
          {memory.fileCount > 0 || memory.threadId != null ? (
            <WorkspaceSection title="Memory">
              <div className={CARD}>
                {memory.fileCount > 0 ? (
                  <button
                    type="button"
                    className={cn(
                      CARD_ROW,
                      "w-full cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    )}
                    onClick={() => onOpenMemory(BOT_MEMORY_INDEX, "Memory")}
                  >
                    <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0">
                      <span className="block text-sm">Memory</span>
                      <span className="block text-xs text-muted-foreground">
                        {memory.fileCount} {memory.fileCount === 1 ? "file" : "files"}
                        {memory.updatedAt === null
                          ? null
                          : ` · updated ${shortSince(memory.updatedAt)}`}
                      </span>
                    </span>
                  </button>
                ) : null}
                {memory.threadId != null ? (
                  <MemoryThreadLink
                    environmentId={environmentId}
                    threadId={memory.threadId}
                    lastRun={memory.lastRun}
                    onOpen={onOpenThread}
                  />
                ) : null}
              </div>
            </WorkspaceSection>
          ) : null}
          {detail.skills.length > 0 ? (
            <WorkspaceSection title="Skills">
              <div className={CARD}>
                {detail.skills.map((skill) => (
                  <button
                    key={skill.path}
                    type="button"
                    onClick={() =>
                      onOpenSkill(skill.shared ? "shared-skill" : "skill", skill.folder, skill.name)
                    }
                    className={cn(
                      CARD_ROW,
                      "w-full cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    )}
                  >
                    <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{skill.name}</span>
                      {skill.description ? (
                        <span className="line-clamp-2 text-xs text-muted-foreground">
                          {skill.description}
                        </span>
                      ) : null}
                    </span>
                    {skill.shared ? (
                      <span className="shrink-0 text-xs text-muted-foreground/70">shared</span>
                    ) : null}
                  </button>
                ))}
              </div>
            </WorkspaceSection>
          ) : null}
        </BotProfile>
      )}
    </div>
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
      {error ? <p className="text-xs text-error-foreground">{error}</p> : null}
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
            {error ? <p className="text-xs text-error-foreground">{error}</p> : null}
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

/** Sticky single-card stepper for pending approvals anchored directly above BotComposer. */
function ApprovalDock({
  environmentId,
  botId,
  questions,
  onInspect,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly questions: ReadonlyArray<BotQuestion>;
  readonly onInspect: (question: BotQuestion) => void;
}) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<{ readonly questionId: number; readonly text: string } | null>(
    null,
  );
  const index = Math.max(
    0,
    selectedId === null ? 0 : questions.findIndex((candidate) => candidate.id === selectedId),
  );
  const question = questions[index] ?? questions[0];
  if (!question) return null;
  const total = questions.length;
  const busy = busyId === question.id;
  const [what, ...rest] = question.text.split("\n\n");
  const details = rest.join("\n\n");
  const answer = async (approve: boolean, settle = false) => {
    setBusyId(question.id);
    setError(null);
    try {
      const outcome = await forkRequest<BotQuestionAnswer>(environmentId, "/bots/question/answer", {
        method: "POST",
        body: { botId, questionId: question.id, approve, ...(settle ? { settle } : {}) },
      });
      if (outcome?.ok === false) toastManager.add({ type: "error", title: outcome.output });
    } catch (cause) {
      setError({ questionId: question.id, text: errorText(cause) });
      setBusyId(null);
    }
  };
  const stepTo = (nextIndex: number) => {
    const wrapped = (nextIndex + total) % total;
    const next = questions[wrapped];
    if (next) setSelectedId(next.id);
  };
  return (
    <article
      aria-label="Needs you"
      data-bot-approval-dock=""
      className={cn(SURFACE, "max-h-56 overflow-hidden")}
    >
      <header className="flex min-w-0 shrink-0 items-center gap-2 text-xs">
        <MessageSquareWarningIcon
          aria-hidden
          className="size-3.5 shrink-0 text-warning-foreground"
        />
        <span className="text-2xs font-medium text-muted-foreground">Needs you</span>
        {total > 1 ? (
          <div className="flex items-center gap-0.5 text-2xs text-muted-foreground tabular-nums">
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label="Previous approval"
              onClick={() => stepTo(index - 1)}
            >
              <ChevronLeftIcon />
            </Button>
            <span>
              {index + 1} / {total}
            </span>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label="Next approval"
              onClick={() => stepTo(index + 1)}
            >
              <ChevronRightIcon />
            </Button>
          </div>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => onInspect(question)}
            className={cn(INLINE_ACTION, "text-xs")}
          >
            Inspect
          </button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden">
        <p className="shrink-0 text-sm">
          Wants to <strong className="font-medium">{what}</strong>
        </p>
        {details ? (
          <pre className="min-h-0 flex-1 overflow-y-auto text-xs whitespace-pre-wrap wrap-anywhere text-muted-foreground">
            {details}
          </pre>
        ) : null}
        {error?.questionId === question.id ? (
          <p className="shrink-0 text-xs text-error-foreground">{error.text}</p>
        ) : null}
      </div>
      <footer className="flex min-w-0 shrink-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground/70 tabular-nums">
          Lapses {new Date(question.expiresAt).toLocaleString()}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => void answer(false)}
          >
            Decline
          </Button>
          {question.canSettle ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void answer(true)}
                className={cn(PILL, "inline-flex h-6 items-center px-2.5")}
              >
                Approve
              </button>
              <Button
                type="button"
                size="xs"
                disabled={busy}
                onClick={() => void answer(true, true)}
              >
                Approve and settle
              </Button>
            </>
          ) : (
            <Button type="button" size="xs" disabled={busy} onClick={() => void answer(true)}>
              Approve
            </Button>
          )}
        </div>
      </footer>
    </article>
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
      <SelectTrigger aria-label="Permission mode" size="sm" className="w-full min-w-0">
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

/** Label left, a control filling the right share; one line at the panel's default width. */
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
    <div className="grid min-h-8 grid-cols-[minmax(min-content,1fr)_minmax(0,1.25fr)] items-center gap-3">
      <div className="min-w-0">
        <p className="text-sm">{title}</p>
        {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      </div>
      <div className="relative flex min-w-0 items-center justify-end">{control}</div>
    </div>
  );
}

function ProfileSettingGroup({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}

const PROFILE_PICKER_TRIGGER = cn(
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  "w-full flex-1 text-left sm:max-w-none",
);

interface BotProfileControls {
  readonly bot: BotChatView["bot"] & BotWorkspace["bot"];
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
  const { bot, settingsShown, onSettingsShownChange, onPause, onDelete, onSaved } = controls;
  const cancelRename = useRef(false);
  const [saving, setSaving] = useState<{
    name: string;
    modelSelection: ModelSelection;
    settings: BotSettings;
  } | null>(null);
  const current = saving ?? bot;
  const modes = useRuntimeModes(environmentId, current.modelSelection.instanceId);
  const [error, setError] = useState<string | null>(null);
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
            memoryModel: next.settings.memoryModel,
          },
        },
      });
      await onSaved();
    } catch (cause) {
      setError(errorText(cause));
    }
    setSaving(null);
  };
  const finishRename = (input: HTMLInputElement) => {
    const name = input.value.trim();
    if (cancelRename.current || name === "") input.value = current.name;
    cancelRename.current = false;
    if (input.value.trim() !== current.name) void save({ name });
  };
  const pause = async (paused: boolean) => {
    setPausePending(true);
    setPauseError(null);
    setPauseError(await onPause(paused));
    setPausePending(false);
  };
  const pauseLabel = bot.paused ? "Resume bot" : "Pause bot";

  return (
    <>
      {children}
      <ConnectorsSection environmentId={environmentId} botId={bot.id} detail={detail} />
      <WorkspaceSection
        title="Settings"
        collapsed={!settingsShown}
        onCollapsedChange={(collapsed) => onSettingsShownChange(!collapsed)}
        card
      >
        <fieldset className="flex flex-col gap-4" disabled={saving !== null}>
          <ProfileSettingGroup title="General">
            <ProfileSettingRow
              title="Name"
              control={
                <Input
                  key={current.name}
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
              }
            />
            <ProfileSettingRow
              title="Running"
              {...(bot.paused ? { description: "Paused. It runs nothing until resumed." } : {})}
              control={
                <SharedTooltipTrigger
                  label={pauseLabel}
                  render={<span className="flex shrink-0" />}
                >
                  <Switch
                    aria-label={pauseLabel}
                    checked={!bot.paused}
                    disabled={pausePending}
                    onCheckedChange={(running) => void pause(!running)}
                  />
                </SharedTooltipTrigger>
              }
            />
            {pauseError ? (
              <p role="alert" className="text-xs text-error-foreground">
                {pauseError}
              </p>
            ) : null}
          </ProfileSettingGroup>
          <ProfileSettingGroup title="Models">
            <ProfileSettingRow
              title="Bot"
              control={
                <DelegateModelPicker
                  environmentId={environmentId}
                  projectId={null}
                  selection={current.modelSelection}
                  triggerClassName={PROFILE_PICKER_TRIGGER}
                  onChange={(modelSelection) => void save({ modelSelection })}
                />
              }
            />
            <ProfileSettingRow
              title="Threads"
              control={
                <>
                  {settings.threadModel !== null ? (
                    <span className="absolute right-full mr-1 flex">
                      <SettingResetButton
                        ariaLabel="Use the bot's model for threads it starts"
                        onClick={() => void save({ threadModel: null })}
                      />
                    </span>
                  ) : null}
                  <DelegateModelPicker
                    environmentId={environmentId}
                    projectId={null}
                    selection={settings.threadModel ?? current.modelSelection}
                    triggerClassName={PROFILE_PICKER_TRIGGER}
                    onChange={(threadModel) => void save({ threadModel })}
                  />
                </>
              }
            />
            <ProfileSettingRow
              title="Memory"
              control={
                <>
                  {settings.memoryModel != null ? (
                    <span className="absolute right-full mr-1 flex">
                      <SettingResetButton
                        ariaLabel="Use the bot's model for memory"
                        onClick={() => void save({ memoryModel: null })}
                      />
                    </span>
                  ) : null}
                  <DelegateModelPicker
                    environmentId={environmentId}
                    projectId={null}
                    selection={settings.memoryModel ?? current.modelSelection}
                    triggerClassName={PROFILE_PICKER_TRIGGER}
                    onChange={(memoryModel) => void save({ memoryModel })}
                  />
                </>
              }
            />
          </ProfileSettingGroup>
          <ProfileSettingGroup title="Limits">
            <ProfileSettingRow
              title="Permission mode"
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
              description={`${bot.turnsToday} used today`}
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
          </ProfileSettingGroup>
          {error ? (
            <p role="alert" className="text-xs text-error-foreground">
              {error}
            </p>
          ) : null}
          <ProfileSettingRow
            title="Delete bot"
            description="Deletes its chat, workspace, and instructions."
            control={
              <Button
                size="sm"
                variant="destructive-outline"
                aria-label="Delete bot"
                onClick={onDelete}
              >
                Delete
              </Button>
            }
          />
        </fieldset>
      </WorkspaceSection>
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
  const mentions = value.config.mentions === true;
  const mentionBot = instance.info.mentionBot as { id: string; name: string } | null | undefined;
  const holder = mentionBot != null && mentionBot.id !== botId ? mentionBot.name : null;
  return (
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
          onCheckedChange={(next) => onChange({ config: { mentions: next } })}
        />
      }
    />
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
  readonly onReopen: (itemId: number) => void;
  readonly onSettleItem: (itemId: number) => void;
  readonly onSettleThread: (threadId: string) => void;
  readonly busy: boolean;
};

type WorkSectionKind = "needs-you" | "ready" | "working" | "done";

function AttentionBadge({ kind }: { readonly kind: BotWorkspaceAttentionKind | undefined }) {
  if (kind === "input") {
    return (
      <span
        className={cn(
          "inline-flex h-5 shrink-0 items-center gap-1 rounded-sm bg-current/10 px-1 text-xs leading-none font-medium sm:h-4 sm:text-3xs",
          SIDEBAR_STATUS.input.className,
        )}
      >
        <span aria-hidden className="size-1.5 rounded-full bg-current" />
        Input
      </span>
    );
  }
  return (
    <Badge size="sm" variant="warning">
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {kind === "approval" ? "Approval" : BOT_WORKSPACE_ITEM_LABELS["needs-you"]}
    </Badge>
  );
}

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
          <WorkspaceCard key={cardKey(card)} card={card} sectionKind="done" {...actions} />
        ))}
      </div>
      {toggle}
    </div>
  );
}

/** One piece of work: an item with the threads it ran, or a thread of no item on its own. */
function WorkspaceCard({
  card,
  sectionKind,
  onReopen,
  onSettleItem,
  onSettleThread,
  ...rest
}: CardActions & {
  readonly card: BotWorkspaceCard;
  readonly sectionKind: WorkSectionKind;
}) {
  if (card.kind === "thread") {
    const settleable = sectionKind === "ready" && card.thread.settled !== true;
    return (
      <div className={CARD}>
        {card.routineTitle === undefined ? null : (
          <p className="truncate px-2.5 pt-1 text-xs text-muted-foreground">{card.routineTitle}</p>
        )}
        <ThreadLink
          thread={card.thread}
          liveState={rest.liveStates.get(card.thread.threadId)}
          onSettle={settleable ? () => onSettleThread(card.thread.threadId) : undefined}
          {...rest}
        />
      </div>
    );
  }
  const { item, status, attentionKind, threads } = card;
  const settled = item.status === "done" || item.setAside;
  const reopenable = settled && canReopenBotItem(item);
  const settleable = sectionKind === "ready" && !settled;
  const actionLabel = reopenable ? "Reopen" : settleable ? "Settle" : null;
  const onAction = reopenable
    ? () => onReopen(item.id)
    : settleable
      ? () => onSettleItem(item.id)
      : undefined;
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
          <AttentionBadge kind={attentionKind} />
        ) : status === "waiting" ? (
          <span className="shrink-0 text-xs text-muted-foreground">
            {BOT_WORKSPACE_ITEM_LABELS.waiting}
          </span>
        ) : null}
        {/* Both share one cell, so the row keeps its width when Settle/Reopen replaces the time. */}
        <span className="grid shrink-0 grid-cols-1 grid-rows-1 items-center justify-items-end text-xs">
          <span
            className={cn(
              "col-start-1 row-start-1 tabular-nums",
              item.setAside && item.status !== "done"
                ? "text-muted-foreground"
                : "text-muted-foreground/70",
              actionLabel !== null &&
                "group-focus-within/item:invisible group-hover/item:invisible pointer-coarse:invisible",
            )}
          >
            {item.setAside && item.status !== "done" ? "Set aside" : shortSince(item.updatedAt)}
          </span>
          {actionLabel !== null && onAction ? (
            <button
              type="button"
              disabled={rest.busy}
              onClick={onAction}
              className={cn(
                PILL,
                "col-start-1 row-start-1 -my-0.5 opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
              )}
            >
              {actionLabel}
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

function WorkspaceRoutineRow({
  routine,
  threads,
  environmentId,
  liveStates: activeLiveStates,
  onOpen,
  busy,
  onRunNow,
  onRemove,
}: {
  readonly routine: BotWorkspaceRoutine;
  readonly threads: BotWorkspace["threads"];
  readonly environmentId: EnvironmentId;
  readonly liveStates: ReadonlyMap<string, BotWorkspaceThreadLiveState>;
  readonly onOpen: OpenBotThread;
  readonly busy: boolean;
  readonly onRunNow: () => void;
  readonly onRemove: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const next = routine.nextDueAt ? formatBotRoutineTime(routine.nextDueAt) : "";
  const activeById = new Map(threads.map((thread) => [thread.threadId, thread]));
  const recentWorkers = expanded
    ? mergeRoutineWorkers(routine.recentWorkers ?? []).filter(
        (worker) => !activeById.has(worker.threadId),
      )
    : [];
  const mergedRows = [...activeById.values(), ...recentWorkers];
  const { shown, toggle } = useShownRows(mergedRows, Math.max(5, threads.length));
  const liveStates = useWorkspaceThreadStates(
    environmentId,
    shown.flatMap((row) => ("follow" in row ? [] : [row.threadId])),
  );
  return (
    <div className="flex flex-col gap-0.5">
      <div className="group/routine flex min-w-0 items-center gap-2 rounded-lg px-1 py-1.5 transition-colors duration-120 hover:bg-foreground/5 focus-within:bg-foreground/5 group-has-data-popup-open/routine:bg-foreground/5">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-lg text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3.5 shrink-0 text-muted-foreground/70", expanded && "rotate-90")}
          />
          <span className="min-w-0">
            <span className="block truncate text-sm" dir={textDirection(routine.title)}>
              {routine.title}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {botScheduleLabel(routine.schedule)}
            </span>
          </span>
        </button>
        <span className="grid shrink-0 grid-cols-1 grid-rows-1 items-center justify-items-end text-xs">
          <span className="col-start-1 row-start-1 text-muted-foreground/70 tabular-nums group-focus-within/routine:invisible group-hover/routine:invisible pointer-coarse:invisible">
            {next || "Scheduled"}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              onRunNow();
            }}
            className={cn(
              PILL,
              "col-start-1 row-start-1 -my-0.5 opacity-0 group-hover/routine:opacity-100 group-focus-within/routine:opacity-100 pointer-coarse:opacity-100",
            )}
          >
            Run now
          </button>
        </span>
        <div className="shrink-0 opacity-0 transition-opacity duration-120 group-hover/routine:opacity-100 group-focus-within/routine:opacity-100 group-has-data-popup-open/routine:opacity-100 pointer-coarse:opacity-100">
          <Menu>
            <MenuTrigger
              render={<IconAction label={`Actions for ${routine.title}`} disabled={busy} />}
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem
                variant="destructive"
                onClick={(event) => {
                  event.stopPropagation();
                  onRemove();
                }}
              >
                <Trash2Icon className="size-3.5" />
                Delete routine
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>
      {expanded ? (
        <div className="group/prompt flex min-w-0 flex-col gap-1.5 px-1 py-1.5">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
            Prompt
            <div className="opacity-0 transition-opacity duration-120 group-hover/prompt:opacity-100 group-focus-within/prompt:opacity-100 pointer-coarse:opacity-100">
              <MessageCopyButton
                text={routine.prompt}
                label="Copy prompt"
                size="icon-xs"
                variant="ghost"
              />
            </div>
          </div>
          <Collapsed>
            <p
              dir="auto"
              className="text-xs whitespace-pre-wrap wrap-anywhere text-muted-foreground"
            >
              {routine.prompt}
            </p>
          </Collapsed>
        </div>
      ) : null}
      {shown.length > 0 ? (
        <div className="-mx-2.5 flex flex-col gap-1.5">
          {expanded ? (
            <div className="px-3.5 pt-1 text-xs font-medium text-muted-foreground">Recent runs</div>
          ) : null}
          <div className="flex flex-col gap-0.5">
            {shown.map((row) =>
              "follow" in row ? (
                <ThreadLink
                  key={row.threadId}
                  thread={row}
                  liveState={activeLiveStates.get(row.threadId)}
                  environmentId={environmentId}
                  onOpen={onOpen}
                />
              ) : (
                <RoutineWorkerLink
                  key={row.threadId}
                  worker={row}
                  liveState={liveStates.get(row.threadId)}
                  environmentId={environmentId}
                  onOpen={onOpen}
                />
              ),
            )}
          </div>
          {expanded ? toggle : null}
        </div>
      ) : null}
    </div>
  );
}

function RoutineWorkerLink({
  worker,
  liveState,
  environmentId,
  onOpen,
}: {
  readonly worker: RoutineWorkerRef;
  readonly liveState: BotWorkspaceThreadLiveState | undefined;
  readonly environmentId: EnvironmentId;
  readonly onOpen: OpenBotThread;
}) {
  const trigger = useSideThreadTrigger();
  const state = resolveRoutineWorkerStatus(worker.status, liveState);
  const status = THREAD_STATUS[state];
  const title = worker.title ?? "Worker";
  const ref = scopeThreadRef(environmentId, ThreadId.make(worker.threadId));
  return (
    <button
      type="button"
      aria-description={status.label}
      {...trigger((intent) => onOpen(ref, intent))}
      className={cn(
        CARD_ROW,
        "w-full cursor-pointer text-start text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
      )}
    >
      <status.icon aria-hidden className={cn("size-3.5 shrink-0", status.className)} />
      <span
        dir={textDirection(title)}
        className={cn(
          "min-w-0 flex-1 truncate",
          isBotWorkspaceThreadDimmed(state) && "text-muted-foreground",
        )}
      >
        {title}
      </span>
      <span className="shrink-0 text-muted-foreground/70 tabular-nums">
        {shortSince(worker.updatedAt)}
      </span>
    </button>
  );
}

const THREAD_STATUS = {
  ...SIDEBAR_STATUS,
  active: { icon: CircleDotIcon, className: "text-info-foreground", label: "Working" },
  stopped: { icon: CircleAlertIcon, className: "text-error-foreground/80", label: "Stopped" },
  finished: { icon: CircleCheckIcon, className: "text-muted-foreground/70", label: "Finished" },
  ready: { icon: CircleCheckIcon, className: "text-success-foreground", label: "Done" },
} satisfies Record<BotWorkspaceThreadStatus, (typeof SIDEBAR_STATUS)["working"]>;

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

function MemoryThreadLink({
  environmentId,
  threadId,
  lastRun,
  onOpen,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly lastRun: BotWorkspace["memory"]["lastRun"];
  readonly onOpen: OpenBotThread;
}) {
  const trigger = useSideThreadTrigger();
  const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
  return (
    <button
      type="button"
      {...trigger((intent) => onOpen(ref, intent))}
      className={cn(
        CARD_ROW,
        "w-full cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
      )}
    >
      <MessageSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0">
        <span className="block text-sm">Memory thread</span>
        <span className="block text-xs text-muted-foreground">
          {lastRun == null
            ? "First run in progress"
            : lastRun.failed
              ? "Last run failed"
              : `Last run ${shortSince(lastRun.at)} · changed ${lastRun.changed} ${lastRun.changed === 1 ? "file" : "files"}`}
        </span>
      </span>
    </button>
  );
}

function ThreadLink({
  thread,
  liveState,
  environmentId,
  onOpen,
  onSettle,
  busy,
}: {
  readonly thread: BotWorkspace["threads"][number];
  readonly liveState: BotWorkspaceThreadLiveState | undefined;
  readonly environmentId: EnvironmentId;
  readonly onOpen: OpenBotThread;
  readonly onSettle?: (() => void) | undefined;
  readonly busy?: boolean;
}) {
  const trigger = useSideThreadTrigger();
  const ref = scopeThreadRef(environmentId, ThreadId.make(thread.threadId));
  const routineWorker = thread.routineId != null;
  const state =
    thread.settled === true
      ? "finished"
      : routineWorker
        ? resolveRoutineWorkerStatus(thread.status, liveState)
        : (liveState?.status ?? botWorkspaceThreadState(thread.status));
  const active = isBotWorkspaceThreadWorking(state);
  const dimmed = routineWorker ? isBotWorkspaceThreadDimmed(state) : !active;
  const { icon: Icon, className, label } = THREAD_STATUS[state];
  const startedAt = active ? liveState?.startedAt : null;
  return (
    <div className={cn(CARD_ROW, "group/row text-xs")}>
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
                dimmed ? "text-muted-foreground" : "text-foreground",
              )}
            />
          }
        >
          <span dir={textDirection(thread.title ?? "")} className="min-w-0 flex-1 truncate">
            {thread.title ?? "Untitled thread"}
          </span>
        </TooltipTrigger>
        <TooltipPopup side="top">Wakes the bot {FOLLOW_LABELS[thread.follow]}</TooltipPopup>
      </Tooltip>
      <span className="grid shrink-0 grid-cols-1 grid-rows-1 items-center justify-items-end text-xs">
        <span
          className={cn(
            "col-start-1 row-start-1 text-muted-foreground/70 tabular-nums",
            onSettle &&
              "group-focus-within/row:invisible group-hover/row:invisible pointer-coarse:invisible",
          )}
        >
          {startedAt ? (
            <ThreadRunDuration startedAt={startedAt} environmentId={environmentId} />
          ) : (
            shortSince(thread.createdAt)
          )}
        </span>
        {onSettle ? (
          <button
            type="button"
            disabled={busy}
            onClick={onSettle}
            className={cn(
              PILL,
              "col-start-1 row-start-1 -my-0.5 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
            )}
          >
            Settle
          </button>
        ) : null}
      </span>
    </div>
  );
}

function InstructionsEditor({
  environmentId,
  botId,
  instructions,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly instructions: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value = draft ?? instructions;
  const cancel = () => {
    setDraft(null);
    setError(null);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await forkRequest(environmentId, "/bots/instructions", {
        method: "POST",
        body: { botId, instructions: value },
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
        title="Instructions"
        card
        action={
          <IconAction label="Edit instructions" onClick={() => setDraft(instructions)}>
            <PencilIcon />
          </IconAction>
        }
      >
        {instructions.trim() === "" ? (
          <p className="text-xs text-muted-foreground">Give this bot instructions in chat.</p>
        ) : (
          <Collapsed>
            <ChatMarkdown
              text={instructions}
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
    <WorkspaceSection title="Instructions" card>
      <Textarea
        autoFocus
        value={value}
        placeholder="What this bot is responsible for, and its rules. The bot changes it only with your approval."
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") cancel();
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && draft !== instructions) {
            event.preventDefault();
            void save();
          }
        }}
        className="min-h-32"
      />
      {error ? <p className="text-xs text-error-foreground">{error}</p> : null}
      <div className="flex justify-end gap-1.5">
        <Button size="xs" variant="ghost" onClick={cancel}>
          Cancel
        </Button>
        <Button size="xs" disabled={saving || draft === instructions} onClick={() => void save()}>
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
            Its chat, workspace, and instructions are deleted. Threads it started stay as ordinary
            threads.
          </p>
          {error ? <p className="mt-2 text-xs text-error-foreground">{error}</p> : null}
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

function BotEndingCard({
  row,
  viewThread,
}: {
  readonly row: Extract<BotChatRow, { kind: "failure" }>;
  readonly viewThread: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const Icon = {
    error: CircleAlertIcon,
    restart: RefreshCwIcon,
    stop: SquareIcon,
    undo: RotateCcwIcon,
  }[row.icon];
  const Disclosure = open ? ChevronUpIcon : ChevronDownIcon;
  const title = botFailureLabel(row.label, row.count);
  const expandable = hasExpandableText(title, row.detail);
  const expanded = expandable && open;
  return (
    <BotCard
      icon={<Icon className={cn("size-3.5", row.tone === "error" && "text-error-foreground")} />}
      title={title}
      wrapTitle={expanded}
      meta={botCardTime(row.start, row.end)}
      headerActions={
        <>
          {expandable ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-expanded={open}
              aria-label={open ? "Hide details" : "Show details"}
              onClick={() => setOpen(!open)}
            >
              <Disclosure aria-hidden />
            </Button>
          ) : null}
          {viewThread}
        </>
      }
    >
      {expanded && row.detail !== undefined ? (
        <div className="whitespace-pre-wrap text-xs break-words">{row.detail}</div>
      ) : null}
    </BotCard>
  );
}
