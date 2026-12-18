import { cn } from "../../lib/utils";
import { botInitial } from "@t3tools/fork-client/bots";

export function BotAvatar({
  name,
  size = "md",
}: {
  readonly name: string;
  readonly size?: "sm" | "compact" | "md";
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center bg-foreground/[0.07] font-semibold text-foreground/80",
        size === "sm"
          ? // oxlint-disable-next-line shadcn/no-arbitrary-values -- The compact bot avatar uses a fixed four-pixel radius.
            "size-4 rounded-[4px] text-3xs"
          : size === "compact"
            ? "size-5 rounded-sm text-2xs"
            : "size-6 rounded-md text-xs",
      )}
    >
      {botInitial(name)}
    </span>
  );
}
