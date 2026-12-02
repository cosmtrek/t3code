import { BellIcon } from "lucide-react";
import type { ReactNode } from "react";

import { SURFACE } from "../ui/styles";

export function BotCard({
  icon,
  title,
  note,
  time,
  footerTime,
  headerAction,
  children,
  actions,
}: {
  readonly icon?: ReactNode;
  readonly title: string;
  readonly note?: string | null;
  readonly time?: string;
  readonly footerTime?: boolean;
  readonly headerAction?: ReactNode;
  readonly children?: ReactNode;
  readonly actions?: ReactNode;
}) {
  const standard = Boolean(children || actions || footerTime);
  return (
    <article
      aria-label={title}
      className={standard ? SURFACE : "rounded-xl bg-foreground/5 px-3 py-1.5 text-xs"}
    >
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <span aria-hidden className="shrink-0 text-muted-foreground">
          {icon ?? <BellIcon className="size-3.5" />}
        </span>
        <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="min-w-0 truncate font-medium">{title}</span>
          {note ? (
            <span className="max-w-[65%] shrink-0 truncate text-muted-foreground">· {note}</span>
          ) : null}
        </div>
        {time && !footerTime ? (
          <span className="max-w-[55%] shrink-0 truncate text-muted-foreground/70 tabular-nums">
            {time}
          </span>
        ) : null}
        {headerAction}
      </div>
      {children}
      {time && footerTime ? (
        <span className="text-xs text-muted-foreground/70 tabular-nums">{time}</span>
      ) : null}
      {actions ? <div className="flex items-center justify-end gap-1.5">{actions}</div> : null}
    </article>
  );
}
