import { botInitial } from "@t3tools/fork-client/bots";
import { cn } from "../../lib/utils";

export function BotAvatar({
  name,
  compact = false,
}: {
  readonly name: string;
  readonly compact?: boolean;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full bg-primary/15 font-bold text-primary",
        compact ? "size-4 text-2xs" : "size-6 text-xs",
      )}
    >
      {botInitial(name)}
    </span>
  );
}
