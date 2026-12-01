import { BotIcon, ChevronDownIcon, MessageSquarePlusIcon, PencilLineIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogClose,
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
import { Textarea } from "../../components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { BotAvatar } from "../bot/BotAvatar";
import { IconAction } from "./IconAction";

export interface BotHandlerChoice {
  readonly id: string;
  readonly name: string;
}

export interface BotHandlers {
  readonly default: BotHandlerChoice | null;
  readonly bots: ReadonlyArray<BotHandlerChoice & { readonly paused: boolean }>;
}

export function HandToBot({
  handlers,
  pending,
  onHandOff,
  onAddNote,
  onDelegate,
}: {
  readonly handlers: BotHandlers | null;
  readonly pending: boolean;
  readonly onHandOff: (bot: BotHandlerChoice) => void;
  readonly onAddNote: (bot: BotHandlerChoice | null) => void;
  /** Given, the menu also offers delegating to an agent thread, so one control does both. */
  readonly onDelegate?: (() => void) | undefined;
}) {
  if (!handlers || handlers.bots.length === 0) return null;
  const selected = handlers.default;

  const picker = (
    <MenuPopup align="end">
      <HandToBotItems
        handlers={handlers}
        onHandOff={onHandOff}
        onAddNote={onAddNote}
        onDelegate={onDelegate}
      />
    </MenuPopup>
  );

  if (!selected) {
    const label = onDelegate ? "Delegate or hand to bot" : "Hand to Bot";
    return (
      <Menu>
        <Tooltip>
          <TooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={label}
                    disabled={pending}
                  />
                }
              />
            }
          >
            <BotIcon />
          </TooltipTrigger>
          <TooltipPopup side="top">{label}</TooltipPopup>
        </Tooltip>
        {picker}
      </Menu>
    );
  }

  return (
    <span className="inline-flex shrink-0 items-center">
      <IconAction
        label={`Hand to ${selected.name}`}
        disabled={pending}
        onClick={() => onHandOff(selected)}
      >
        <BotAvatar name={selected.name} size="sm" />
      </IconAction>
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label="Choose a bot"
              size="icon-xs"
              variant="ghost-muted"
              disabled={pending}
            />
          }
        >
          <ChevronDownIcon />
        </MenuTrigger>
        {picker}
      </Menu>
    </span>
  );
}

export function HandToBotItems({
  handlers,
  onHandOff,
  onAddNote,
  onDelegate,
}: {
  readonly handlers: BotHandlers;
  readonly onHandOff: (bot: BotHandlerChoice) => void;
  readonly onAddNote: (bot: BotHandlerChoice | null) => void;
  readonly onDelegate?: (() => void) | undefined;
}) {
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>Hand to Bot</MenuGroupLabel>
        {handlers.bots.map((bot) => (
          <MenuItem key={bot.id} onClick={() => onHandOff(bot)}>
            <BotAvatar name={bot.name} size="sm" />
            <span>
              {bot.name}
              {bot.paused ? " (paused)" : ""}
            </span>
          </MenuItem>
        ))}
      </MenuGroup>
      <MenuSeparator />
      <MenuItem onClick={() => onAddNote(handlers.default)}>
        <span aria-hidden className="flex size-4 shrink-0 text-muted-foreground">
          <PencilLineIcon className="size-4" />
        </span>
        <span>Add instructions…</span>
      </MenuItem>
      {onDelegate ? (
        <MenuItem onClick={onDelegate}>
          <span aria-hidden className="flex size-4 shrink-0 text-muted-foreground">
            <MessageSquarePlusIcon className="size-4" />
          </span>
          <span>Delegate to thread…</span>
        </MenuItem>
      ) : null}
    </>
  );
}

/** Hands a message to a chosen bot with a note saying what to do. */
export function HandOffNoteDialog({
  bots,
  botId,
  text,
  pending,
  onChange,
  onClose,
  onSubmit,
}: {
  readonly bots: BotHandlers["bots"];
  readonly botId: string;
  readonly text: string;
  readonly pending: boolean;
  readonly onChange: (change: { readonly botId?: string; readonly text?: string }) => void;
  readonly onClose: () => void;
  readonly onSubmit: () => void;
}) {
  const chosen = bots.find((bot) => bot.id === botId);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (chosen && text.trim()) onSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Add instructions</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-3">
              <Select
                value={botId}
                onValueChange={(value) => {
                  if (value) onChange({ botId: value });
                }}
              >
                <SelectTrigger aria-label="Bot">
                  {/* Without children the value would render the bot's id. */}
                  <SelectValue placeholder="Choose a bot">
                    {chosen ? <BotChoice name={chosen.name} /> : null}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {bots.map((bot) => (
                    <SelectItem key={bot.id} value={bot.id}>
                      <BotChoice name={bot.name} paused={bot.paused} />
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Textarea
                aria-label="Note"
                placeholder="What should the bot do?"
                rows={3}
                value={text}
                maxLength={1000}
                onChange={(event) => onChange({ text: event.target.value })}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose disabled={pending} render={<Button type="button" variant="outline" />}>
              Cancel
            </DialogClose>
            <Button type="submit" disabled={pending || !chosen || !text.trim()}>
              Hand to Bot
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function BotChoice({ name, paused = false }: { readonly name: string; readonly paused?: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <BotAvatar name={name} size="sm" />
      <span className="truncate">{name}</span>
      {paused ? <span className="shrink-0 text-muted-foreground">Paused</span> : null}
    </span>
  );
}
