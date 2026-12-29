import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ContinueInThreadOptions,
  ContinueInThreadOwnership,
  ContinueInThreadRequest,
  ContinueInThreadResponse,
  ContinueInThreadScope,
} from "@t3tools/fork-client/bots";
import { textDirection } from "@t3tools/shared/textDirection";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, MessageSquareTextIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { ComposerControl, ComposerSelectControl } from "../../components/chat/ComposerControl";
import { ComposerContextLabel } from "../../components/ComposerContextLabel";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../../components/ui/menu";
import { Select, SelectItem, SelectPopup } from "../../components/ui/select";
import { forkRequest } from "../forkApiAccess";
import { DelegateModelPicker } from "../inbox/DelegateDialog";
import { ReplyBox, useSendKey } from "../inbox/ReplyBox";
import { useThreadLaunchPlace } from "../inbox/useThreadLaunchPlace";
import { useForkResource } from "../useForkResource";
import { BotAvatar } from "./BotAvatar";

export interface BotContinuationTarget {
  readonly messageId: string;
  readonly contextLabel: string;
  readonly preview: string;
}

const SCOPE_LABELS: Readonly<Record<ContinueInThreadScope, string>> = {
  message: "This message",
  recent: "Recent messages",
};

export function ContinueInThreadDialog({
  environmentId,
  botId,
  botName,
  target,
  onClose,
  onBotThreadStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly botName: string;
  readonly target: BotContinuationTarget;
  readonly onClose: () => void;
  readonly onBotThreadStarted: () => void;
}) {
  const navigate = useNavigate();
  const sendKey = useSendKey();
  const [scope, setScope] = useState<ContinueInThreadScope>("message");
  const [ownership, setOwnership] = useState<ContinueInThreadOwnership>("bot");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a submit that outlives the dialog must not navigate or update it
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const query = new URLSearchParams({ botId, messageId: target.messageId });
  const options = useForkResource<ContinueInThreadOptions>(
    environmentId,
    `/bots/continue-options?${query}`,
    () => false,
  );
  const { project, workspaceStrategy, picker, model, setModel } = useThreadLaunchPlace(
    environmentId,
    options.data,
    submitting,
  );
  const modelSelection = model ?? project?.defaultModel ?? null;
  const canStart =
    !submitting && project !== null && workspaceStrategy !== null && modelSelection !== null;

  const submit = async () => {
    if (!canStart) return;
    setSubmitting(true);
    setError(null);
    const body: ContinueInThreadRequest = {
      botId,
      messageId: target.messageId,
      projectId: project.id,
      modelSelection,
      workspaceStrategy,
      scope,
      ownership,
      note: note.trim(),
    };
    try {
      const result = await forkRequest<ContinueInThreadResponse>(
        environmentId,
        "/bots/continue-in-thread",
        {
          method: "POST",
          body,
        },
      );
      if (!mounted.current) return;
      if (ownership === "bot") onBotThreadStarted();
      onClose();
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: ThreadId.make(result.threadId) },
      });
    } catch (cause) {
      if (!mounted.current) return;
      setError(cause instanceof Error ? cause.message : String(cause));
      setSubmitting(false);
    }
  };

  const standaloneIcon = (
    <span aria-hidden className="flex size-4 shrink-0 text-muted-foreground">
      <MessageSquareTextIcon className="size-4" />
    </span>
  );
  const botAvatar = <BotAvatar name={botName} size="sm" />;
  const botThread = (
    <span dir="auto">
      <bdi dir={textDirection(botName)}>{botName}</bdi> thread
    </span>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-xl">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Continue in thread</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <div className="min-w-0 border-s-2 border-border ps-3 text-sm">
                <p className="truncate" dir="auto">
                  <bdi className="font-medium" dir={textDirection(botName)}>
                    {botName}
                  </bdi>
                  <span className="text-muted-foreground">
                    {" "}
                    · <bdi dir={textDirection(target.contextLabel)}>{target.contextLabel}</bdi>
                  </span>
                </p>
                <p className="truncate" dir="auto">
                  <bdi dir={textDirection(target.preview)}>{target.preview}</bdi>
                </p>
                <div className="-ms-1.75 mt-1 flex min-w-0 items-center">
                  <Select
                    value={scope}
                    onValueChange={(value) => value !== null && setScope(value)}
                    disabled={submitting}
                  >
                    <ComposerSelectControl size="xs" aria-label="Messages">
                      <ComposerContextLabel>{SCOPE_LABELS[scope]}</ComposerContextLabel>
                      <ChevronDownIcon data-composer-control-chevron className="opacity-60" />
                    </ComposerSelectControl>
                    <SelectPopup align="start">
                      <SelectItem value="message">{SCOPE_LABELS.message}</SelectItem>
                      <SelectItem value="recent">{SCOPE_LABELS.recent}</SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
              </div>
              <Menu disabled={submitting}>
                <MenuTrigger
                  render={
                    <ComposerControl size="sm" className="ms-1.5 min-w-0 shrink self-start" />
                  }
                  aria-label="Thread ownership"
                  disabled={submitting}
                >
                  {ownership === "bot" ? botAvatar : standaloneIcon}
                  <ComposerContextLabel>
                    {ownership === "bot" ? botThread : "Standalone thread"}
                  </ComposerContextLabel>
                  <ChevronDownIcon data-composer-control-chevron className="opacity-60" />
                </MenuTrigger>
                <MenuPopup align="start" className="w-[min(20rem,calc(100vw-2rem))]">
                  <MenuRadioGroup
                    value={ownership}
                    onValueChange={(value) => {
                      if (!submitting && (value === "bot" || value === "standalone"))
                        setOwnership(value);
                    }}
                  >
                    <MenuRadioItem value="bot" closeOnClick>
                      {botAvatar}
                      <span className="min-w-0">
                        <span className="block truncate">{botThread}</span>
                        <span className="block text-xs text-muted-foreground">
                          Stays under <bdi dir={textDirection(botName)}>{botName}</bdi> · notifies
                          only if needed
                        </span>
                      </span>
                    </MenuRadioItem>
                    <MenuRadioItem value="standalone" closeOnClick>
                      {standaloneIcon}
                      <span className="min-w-0">
                        <span className="block truncate">Standalone thread</span>
                        <span className="block text-xs text-muted-foreground">
                          Regular thread outside <bdi dir={textDirection(botName)}>{botName}</bdi>
                        </span>
                      </span>
                    </MenuRadioItem>
                  </MenuRadioGroup>
                </MenuPopup>
              </Menu>
              {options.data === null ? (
                options.error ? (
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm text-error-foreground">{options.error.message}</p>
                    <Button
                      size="xs"
                      variant="ghost"
                      type="button"
                      onClick={() => void options.refresh()}
                    >
                      Retry
                    </Button>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">Loading…</p>
                )
              ) : project === null ? (
                <p className="text-sm text-muted-foreground">
                  Add a project in this environment first.
                </p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <ReplyBox
                    aria-label="Request"
                    value={note}
                    autoFocus
                    maxLength={4000}
                    readOnly={submitting}
                    placeholder="What should we explore? Leave blank to break down next steps."
                    onChange={(event) => setNote(event.target.value)}
                    onKeyDown={(event) => {
                      if (sendKey.isSend(event)) {
                        event.preventDefault();
                        event.currentTarget.form?.requestSubmit();
                      }
                    }}
                    status={error ? <span className="text-error-foreground">{error}</span> : null}
                    actions={
                      <DelegateModelPicker
                        environmentId={environmentId}
                        projectId={project.id}
                        selection={modelSelection}
                        onChange={setModel}
                        disabled={submitting}
                      />
                    }
                    sending={submitting}
                    canSend={canStart}
                    sendLabel="Start"
                  />
                  {picker}
                </div>
              )}
            </div>
          </DialogPanel>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
