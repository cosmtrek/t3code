import { BotIcon, ChevronDownIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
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
  pickerOnly = false,
  onHandOff,
  onAddNote,
  onDelegate,
}: {
  readonly handlers: BotHandlers | null;
  readonly pending: boolean;
  readonly pickerOnly?: boolean;
  readonly onHandOff: (bot: BotHandlerChoice) => void;
  readonly onAddNote: (bot: BotHandlerChoice | null) => void;
  /** Given, the menu also offers delegating to an agent thread, so one control does both. */
  readonly onDelegate?: () => void;
}) {
  if (!handlers || handlers.bots.length === 0) return null;
  const selected = handlers.default;

  const picker = (
    <MenuPopup align="end">
      {handlers.bots.map((bot) => (
        <MenuItem key={bot.id} onClick={() => onHandOff(bot)}>
          <BotAvatar name={bot.name} size="sm" />
          {bot.name}
          {bot.paused ? " (paused)" : ""}
        </MenuItem>
      ))}
      <MenuItem onClick={() => onAddNote(selected)}>Hand off with note…</MenuItem>
      {onDelegate ? (
        <>
          <MenuSeparator />
          <MenuItem onClick={onDelegate}>Delegate to thread…</MenuItem>
        </>
      ) : null}
    </MenuPopup>
  );

  if (pickerOnly) {
    return (
      <Menu>
        <MenuTrigger render={<Button size="xs" variant="ghost-muted" disabled={pending} />}>
          Hand to Bot
          <ChevronDownIcon />
        </MenuTrigger>
        {picker}
      </Menu>
    );
  }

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
