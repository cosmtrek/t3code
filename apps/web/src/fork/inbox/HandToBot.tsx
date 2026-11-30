import { ChevronDownIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { BotAvatar } from "../bot/BotAvatar";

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
  const selected = handlers?.default ?? null;
  if (!handlers || handlers.bots.length === 0 || (!pickerOnly && !selected)) return null;

  return (
    <span className="inline-flex shrink-0 items-center">
      {!pickerOnly && selected ? (
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={pending}
          onClick={() => onHandOff(selected)}
        >
          <BotAvatar name={selected.name} size="sm" />
          <span className="max-w-32 truncate">Hand to {selected.name}</span>
        </Button>
      ) : null}
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label={pickerOnly ? undefined : "Choose a bot"}
              size={pickerOnly ? "xs" : "icon-xs"}
              variant="ghost-muted"
              disabled={pending}
            />
          }
        >
          {pickerOnly ? "Hand to Bot" : null}
          <ChevronDownIcon />
        </MenuTrigger>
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
      </Menu>
    </span>
  );
}
