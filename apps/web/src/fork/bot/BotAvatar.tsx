import { cn } from "../../lib/utils";
import { botInitial } from "@t3tools/fork-client/bots";

export function BotAvatar({
  name,
  size = "md",
}: {
  readonly name: string;
  readonly size?: "sm" | "md";
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full bg-primary/15 font-bold text-primary",
        size === "sm" ? "size-4 text-3xs" : "size-6 text-xs",
      )}
    >
      {botInitial(name)}
    </span>
  );
}
