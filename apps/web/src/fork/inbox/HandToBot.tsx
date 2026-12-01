import { BotIcon, ChevronDownIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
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
}: {
  readonly handlers: BotHandlers | null;
  readonly pending: boolean;
  readonly pickerOnly?: boolean;
  readonly onHandOff: (bot: BotHandlerChoice) => void;
  readonly onAddNote: (bot: BotHandlerChoice | null) => void;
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
                    aria-label="Hand to Bot"
                    disabled={pending}
                  />
                }
              />
            }
          >
            <BotIcon />
          </TooltipTrigger>
          <TooltipPopup side="top">Hand to Bot</TooltipPopup>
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
