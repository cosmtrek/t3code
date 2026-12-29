import { useAtomValue } from "@effect/atom-react";
import { ProjectId, ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, MessageSquareTextIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { ComposerControl, ComposerSelectControl } from "../../components/chat/ComposerControl";
import {
  ComposerEffortColumn,
  describeComposerEffort,
} from "../../components/chat/ComposerModelEffort";
import { ProviderModelPicker } from "../../components/chat/ProviderModelPicker";
import type { TraitsSelectionInput } from "../../components/chat/TraitsPicker";
import { ComposerContextLabel } from "../../components/ComposerContextLabel";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/menu";
import { Select, SelectItem, SelectPopup } from "../../components/ui/select";
import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { ForkApiError } from "@t3tools/fork-client/http";
import { BotAvatar } from "../bot/BotAvatar";
import { forkRequest } from "../forkApiAccess";
import type { ConversationKind, DelegateOptions, DelegationScope, InboxMessage } from "../types";
import { useForkResource } from "../useForkResource";
import { anchorOf, defaultScope, gistOf, nameOrUnknown, quoteOfMessage } from "./inboxView";
import { ReplyBox, useSendKey } from "./ReplyBox";
import { useThreadLaunchPlace } from "./useThreadLaunchPlace";

const SCOPE_LABELS: Readonly<Record<DelegationScope, string>> = {
  chain: "This message and its replies",
  range: "From this message on",
};

const LATEST = "";

/** The handler choice that means an Agent thread rather than a bot. */
const AGENT = "agent";
const HANDLER_STORAGE_KEY = "t3code:fork-inbox-handler";

export interface BotHandlerChoice {
  readonly id: string;
  readonly name: string;
}

export interface BotHandlers {
  readonly default: BotHandlerChoice | null;
  readonly bots: ReadonlyArray<BotHandlerChoice & { readonly paused: boolean }>;
}

function readStoredHandler(): string | null {
  try {
    return localStorage.getItem(HANDLER_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeHandler(handler: string) {
  try {
    localStorage.setItem(HANDLER_STORAGE_KEY, handler);
  } catch {
    // Private windows may refuse storage; the choice then lasts for this visit.
  }
}

/** The last handler while it is still offered, else the first running bot, else an Agent. */
function initialHandler(bots: BotHandlers["bots"]): string {
  const stored = readStoredHandler();
  if (stored === AGENT || bots.some((bot) => bot.id === stored)) return stored!;
  return (bots.find((bot) => !bot.paused) ?? bots[0])?.id ?? AGENT;
}

export interface DelegateTarget {
  readonly channelId: string;
  readonly conversation: {
    readonly id: string;
    readonly name: string;
    readonly kind: ConversationKind;
  };
  readonly message: InboxMessage;
  /** What the chat shows after the message, for where a range ends. */
  readonly later: ReadonlyArray<InboxMessage>;
}

/** Hands messages to a bot or an Agent thread, with optional instructions. */
export function DelegateDialog({
  environmentId,
  target,
  bots,
  onClose,
  onDelegated,
}: {
  readonly environmentId: EnvironmentId;
  readonly target: DelegateTarget;
  /** The channel's bots, offered beside an Agent thread. */
  readonly bots: BotHandlers["bots"];
  readonly onClose: () => void;
  /** A new follow-up started, with a bot or a new thread. */
  readonly onDelegated: () => void;
}) {
  const navigate = useNavigate();
  const [handler, setHandler] = useState(() => initialHandler(bots));
  const bot = bots.find((candidate) => candidate.id === handler) ?? null;
  const [scope, setScope] = useState<DelegationScope>(defaultScope(target.conversation.kind));
  const [untilMessageId, setUntilMessageId] = useState(LATEST);
  const anchorMessageId = anchorOf(target.message, scope);
  const query = new URLSearchParams({
    channelId: target.channelId,
    conversationId: target.conversation.id,
    anchorMessageId,
  });
  const options = useForkResource<DelegateOptions>(
    environmentId,
    `/inbox/delegate-options?${query.toString()}`,
    () => false,
  );
  const [forceNew, setForceNew] = useState(false);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sendKey = useSendKey();
  const data = options.data;
  const untilMessage = target.later.find((message) => message.id === untilMessageId) ?? null;
  const replyCount = target.message.rootId == null ? (target.message.replyCount ?? 0) : 0;
  const scopeLabel =
    scope === "chain"
      ? replyCount > 0
        ? `With ${replyCount} ${replyCount === 1 ? "reply" : "replies"}`
        : "With its replies"
      : target.later.length === 0
        ? "From here on"
        : `${(untilMessage === null ? target.later.length : target.later.indexOf(untilMessage) + 1) + 1} messages from here`;
  const {
    projectId: chosenProject,
    project,
    workspaceStrategy,
    picker,
    model,
    setModel,
  } = useThreadLaunchPlace(environmentId, data);
  const chosenModel = model ?? project?.defaultModel ?? null;

  const openThread = (threadId: string) => {
    onClose();
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: ThreadId.make(threadId) },
    });
  };

  const handOff = async (chosen: BotHandlerChoice) => {
    setSubmitting(true);
    setError(null);
    try {
      const instructions = note.trim();
      await forkRequest(environmentId, "/bots/follow-up", {
        method: "POST",
        body: {
          channelId: target.channelId,
          conversationId: target.conversation.id,
          anchorMessageId,
          pickedMessageId: target.message.id,
          scope,
          ...(scope === "range" && untilMessageId !== LATEST ? { untilMessageId } : {}),
          botId: chosen.id,
          ...(instructions ? { note: instructions } : {}),
        },
      });
      setSubmitting(false);
      onDelegated();
    } catch (cause) {
      setSubmitting(false);
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const submit = async () => {
    if (chosenProject === null || workspaceStrategy === null) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await forkRequest<{
        threadId: string;
        existing: boolean;
        delegationId: string;
      }>(environmentId, "/inbox/delegate", {
        method: "POST",
        body: {
          channelId: target.channelId,
          conversationId: target.conversation.id,
          anchorMessageId,
          pickedMessageId: target.message.id,
          scope,
          ...(scope === "range" && untilMessageId !== LATEST ? { untilMessageId } : {}),
          projectId: chosenProject,
          note,
          modelSelection: model,
          workspaceStrategy,
          replaceThreadId: forceNew ? (data?.existing?.threadId ?? null) : null,
        },
      });
      setSubmitting(false);
      if (result.existing) openThread(result.threadId);
      else onDelegated();
    } catch (cause) {
      setSubmitting(false);
      setError(
        cause instanceof ForkApiError && cause.code === "scope_too_long"
          ? `${cause.message} Choose fewer messages.`
          : cause instanceof Error
            ? cause.message
            : String(cause),
      );
    }
  };

  const existing = data?.existing ?? null;
  const askAboutExisting = bot === null && existing !== null && !forceNew;
  const canDelegate =
    !submitting &&
    (bot !== null ||
      (data !== null &&
        chosenProject !== null &&
        chosenModel !== null &&
        workspaceStrategy !== null));

  const quote = (
    <div className="min-w-0 border-s-2 border-border ps-3 text-sm">
      <p className="truncate">
        <span className="font-medium">{nameOrUnknown(target.message.author.name)}</span>
        {target.conversation.kind === "dm" ? null : (
          <span className="text-muted-foreground">
            {" · "}
            {nameOrUnknown(target.conversation.name)}
          </span>
        )}
      </p>
      <p className="truncate">{gistOf(target.message)}</p>
      {bot !== null || (data !== null && !askAboutExisting) ? (
        <div className="-ms-1.75 mt-1 flex min-w-0 flex-wrap items-center gap-0.5">
          <Select value={scope} onValueChange={(value) => value && setScope(value)}>
            <ComposerSelectControl size="xs" aria-label="Messages">
              <ComposerContextLabel>{scopeLabel}</ComposerContextLabel>
              <ChevronDownIcon data-composer-control-chevron className="opacity-60" />
            </ComposerSelectControl>
            <SelectPopup align="start">
              {(Object.keys(SCOPE_LABELS) as DelegationScope[]).map((option) => (
                <SelectItem key={option} value={option}>
                  {SCOPE_LABELS[option]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {scope === "range" && target.later.length > 0 ? (
            <Select
              value={untilMessageId}
              onValueChange={(value) => value !== null && setUntilMessageId(value)}
            >
              <ComposerSelectControl size="xs" className="min-w-0 shrink" aria-label="Through">
                <ComposerContextLabel>
                  {untilMessage === null
                    ? "through the latest"
                    : `through ${quoteOfMessage(untilMessage)}`}
                </ComposerContextLabel>
                <ChevronDownIcon data-composer-control-chevron className="opacity-60" />
              </ComposerSelectControl>
              <SelectPopup align="start">
                <SelectItem value={LATEST}>The latest message</SelectItem>
                {[target.message, ...target.later].map((message) => (
                  <SelectItem key={message.id} value={message.id}>
                    {quoteOfMessage(message)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  const chooseHandler = (value: unknown) => {
    setHandler(value as string);
    setError(null);
    storeHandler(value as string);
  };
  // Boxed so the control's and menu's icon margins keep it in line with the bot avatars.
  const agentIcon = (
    <span aria-hidden className="flex size-4 shrink-0 text-muted-foreground">
      <MessageSquareTextIcon className="size-4" />
    </span>
  );
  const handlerPicker = (
    <Menu>
      <MenuTrigger
        render={<ComposerControl size="sm" className="ms-1.5 min-w-0 shrink self-start" />}
        aria-label="Handler"
      >
        {bot ? <BotAvatar name={bot.name} size="sm" /> : agentIcon}
        <ComposerContextLabel>{bot ? bot.name : "Agent thread"}</ComposerContextLabel>
        <ChevronDownIcon data-composer-control-chevron className="opacity-60" />
      </MenuTrigger>
      <MenuPopup align="start" side="bottom" className="w-[min(18rem,calc(100vw-2rem))]">
        {bots.length > 0 ? (
          <>
            <MenuGroup>
              <MenuGroupLabel>Bots</MenuGroupLabel>
              <MenuRadioGroup value={handler} onValueChange={chooseHandler}>
                {bots.map((candidate) => (
                  <MenuRadioItem key={candidate.id} value={candidate.id} closeOnClick>
                    <span className="flex min-w-0 items-center gap-2">
                      <BotAvatar name={candidate.name} size="sm" />
                      <span className="truncate">{candidate.name}</span>
                      {candidate.paused ? (
                        <span className="shrink-0 text-muted-foreground">Paused</span>
                      ) : null}
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
            <MenuSeparator />
          </>
        ) : null}
        <MenuRadioGroup value={handler} onValueChange={chooseHandler}>
          <MenuRadioItem value={AGENT} closeOnClick>
            <span className="flex min-w-0 items-center gap-2">
              {agentIcon}
              <span className="truncate">Agent thread</span>
            </span>
          </MenuRadioItem>
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );

  const replyBox = (actions: ReactNode) => (
    <ReplyBox
      aria-label="Request"
      value={note}
      autoFocus
      {...(bot ? { maxLength: 1000 } : {})}
      placeholder={
        bot
          ? `Add instructions for ${bot.name}, or leave blank.`
          : "What should the agent do? Leave blank to have it read and report back."
      }
      onChange={(event) => setNote(event.target.value)}
      onKeyDown={(event) => {
        if (sendKey.isSend(event)) {
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }
      }}
      status={error ? <span className="text-error-foreground">{error}</span> : null}
      actions={actions}
      sending={submitting}
      canSend={canDelegate}
      sendLabel={bot ? `Hand to ${bot.name}` : "Delegate"}
    />
  );

  let body: ReactNode;
  if (bot) {
    body = replyBox(null);
  } else if (options.error) {
    body = <p className="text-sm text-error-foreground">{options.error.message}</p>;
  } else if (data === null) {
    body = <p className="text-sm text-muted-foreground">Loading…</p>;
  } else if (askAboutExisting) {
    body = (
      <p className="text-sm">
        {existing.status === "archived"
          ? "These messages' thread is archived. Open it, or start a new one."
          : `These messages already have a thread${existing.title ? `: ${existing.title}` : ""}.`}
      </p>
    );
  } else if (data.projects.length === 0) {
    body = (
      <p className="text-sm text-muted-foreground">Add a project in this environment first.</p>
    );
  } else {
    body = (
      <div className="flex flex-col gap-1.5">
        {replyBox(
          <DelegateModelPicker
            environmentId={environmentId}
            projectId={chosenProject}
            selection={chosenModel}
            onChange={setModel}
          />,
        )}
        {picker}
      </div>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-xl">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canDelegate) return;
            void (bot ? handOff(bot) : submit());
          }}
        >
          <DialogHeader>
            <DialogTitle>Delegate</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              {quote}
              {handlerPicker}
              {body}
            </div>
          </DialogPanel>
          {askAboutExisting ? (
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setForceNew(true)}>
                Start a new thread
              </Button>
              <Button type="button" onClick={() => openThread(existing.threadId)}>
                {existing.status === "archived" ? "Open archived thread" : "Open thread"}
              </Button>
            </DialogFooter>
          ) : null}
        </form>
      </DialogPopup>
    </Dialog>
  );
}

/** T3 Code's own model picker, with the model's effort levels docked beside it as in the composer. */
export function DelegateModelPicker({
  environmentId,
  projectId,
  selection,
  triggerClassName,
  disabled = false,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: string | null;
  readonly selection: ModelSelection | null;
  readonly triggerClassName?: string;
  readonly disabled?: boolean;
  readonly onChange: (selection: ModelSelection) => void;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const effortDisplay = useClientSettings((client) => client.effortDisplay);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(
    providers,
    settings,
    projectId === null ? null : ProjectId.make(projectId),
  );
  const instanceId = selection?.instanceId ?? entries[0]?.instanceId ?? null;
  if (instanceId === null) {
    return <span className="px-2 text-xs text-muted-foreground">No providers</span>;
  }
  const entry = entries.find((candidate) => candidate.instanceId === instanceId);
  const model = selection?.model ?? "";
  const traits: TraitsSelectionInput | null = entry
    ? {
        provider: entry.driverKind,
        instanceId: entry.instanceId,
        models: entry.models,
        model,
        modelOptions: selection?.options ?? [],
        allowPromptInjectedEffort: false,
        onModelOptionsChange: (options) => {
          if (!disabled) onChange(createModelSelection(instanceId, model, options));
        },
      }
    : null;
  const effort = describeComposerEffort(traits, effortDisplay, "sm");
  return (
    <ProviderModelPicker
      environmentId={environmentId}
      activeInstanceId={instanceId}
      model={model}
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={getCustomModelOptionsByInstance(
        settings,
        providers,
        instanceId,
        model,
      )}
      isComposerOwned={false}
      disabled={disabled}
      {...(disabled ? { open: false } : {})}
      popupAlign="end"
      {...(triggerClassName === undefined ? {} : { triggerClassName })}
      triggerSuffix={effort.suffix}
      triggerDetail={effort.detail}
      effortColumn={<ComposerEffortColumn traits={traits} />}
      onInstanceModelChange={(nextInstanceId, nextModel) => {
        if (!disabled) onChange(createModelSelection(nextInstanceId, nextModel));
      }}
    />
  );
}
