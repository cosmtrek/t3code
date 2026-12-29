import { textDirection } from "@t3tools/shared/textDirection";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { SURFACE } from "../ui/styles";

export function BotCard({
  icon,
  title,
  headerActions,
  children,
  meta,
  footerActions,
  wrapTitle = false,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly headerActions?: ReactNode;
  readonly children?: ReactNode;
  readonly meta?: ReactNode;
  readonly footerActions?: ReactNode;
  readonly wrapTitle?: boolean;
}) {
  return (
    <article aria-label={title} className={cn(SURFACE, "group/card")}>
      <header className="flex min-w-0 items-center gap-2 text-xs">
        <span aria-hidden className="shrink-0 text-muted-foreground">
          {icon}
        </span>
        <span
          dir={textDirection(title)}
          className={
            wrapTitle
              ? "min-w-0 flex-1 font-medium whitespace-pre-wrap break-words"
              : "min-w-0 flex-1 truncate font-medium"
          }
        >
          {title}
        </span>
        {headerActions ? (
          <div className="-my-1 flex shrink-0 items-center gap-1 opacity-0 transition-opacity duration-120 group-hover/card:opacity-100 group-focus-within/card:opacity-100 group-has-data-popup-open/card:opacity-100 pointer-coarse:opacity-100">
            {headerActions}
          </div>
        ) : null}
      </header>
      {children ? <div className="flex min-w-0 flex-col gap-2">{children}</div> : null}
      {meta || footerActions ? (
        <footer className="flex min-w-0 items-center gap-2">
          {meta ? (
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground/70 tabular-nums">
              {meta}
            </span>
          ) : null}
          {footerActions ? (
            <div className="ml-auto flex shrink-0 items-center gap-1.5">{footerActions}</div>
          ) : null}
        </footer>
      ) : null}
    </article>
  );
}
