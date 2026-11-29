import { botInitial } from "@t3tools/fork-client/bots";

export function BotAvatar({ name }: { readonly name: string }) {
  return (
    <span
      aria-hidden
      className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-bold text-primary"
    >
      {botInitial(name)}
    </span>
  );
}
