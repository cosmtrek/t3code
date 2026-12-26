import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  CircleAlertIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";

import { cn } from "../../lib/utils";
import { useQuietThreadShell, useThreadShell } from "../../state/entities";
import { resolveForkThreadStatus, type ForkThreadStatus } from "../threadStatus";
import type { InboxDelegation, LinkedThread } from "../types";
import type { FollowUpMarkerState, OpenFollowUpState } from "./inboxView";

/** The sidebar row's status words, icons and colors, so a thread reads the same in both places. */
export const SIDEBAR_STATUS: Readonly<
  Record<Exclude<ForkThreadStatus, "ready">, { label: string; icon: LucideIcon; className: string }>
> = {
  preparing: { label: "Setting up", icon: CircleDashedIcon, className: "text-info-foreground" },
  working: { label: "Working", icon: CircleDashedIcon, className: "text-info-foreground" },
  waiting: { label: "Waiting", icon: CircleDotDashedIcon, className: "text-muted-foreground" },
  approval: { label: "Approval", icon: ShieldQuestionIcon, className: "text-warning-foreground" },
  input: {
    label: "Input",
    icon: MessageCircleQuestionIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  action: {
    label: "Needs you",
    icon: CircleAlertIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  request: { label: "Request", icon: UserRoundIcon, className: "text-guest-foreground" },
  limited: { label: "Limited", icon: CircleAlertIcon, className: "text-warning-foreground" },
  failed: { label: "Failed", icon: CircleAlertIcon, className: "text-error-foreground" },
};

export const FOLLOW_UP_STATE_WORDS: Readonly<Record<FollowUpMarkerState, string>> = {
  approval: SIDEBAR_STATUS.approval.label,
  input: SIDEBAR_STATUS.input.label,
  request: SIDEBAR_STATUS.request.label,
  limited: SIDEBAR_STATUS.limited.label,
  failed: SIDEBAR_STATUS.failed.label,
  working: "Working",
  ready: "Ready",
  replied: "Replied",
  done: "Done",
  delegated: "Delegated",
};

export const FOLLOW_UP_STATE_CLASS: Readonly<Record<FollowUpMarkerState, string>> = {
  approval: SIDEBAR_STATUS.approval.className,
  input: SIDEBAR_STATUS.input.className,
  request: SIDEBAR_STATUS.request.className,
  limited: SIDEBAR_STATUS.limited.className,
  failed: SIDEBAR_STATUS.failed.className,
  working: SIDEBAR_STATUS.working.className,
  ready: "text-success-foreground",
  replied: "text-success-foreground",
  done: "text-muted-foreground",
  delegated: "text-muted-foreground",
};

export const FOLLOW_UP_DOT_CLASS: Readonly<Record<OpenFollowUpState, string>> = {
  approval: "bg-warning",
  input: "bg-indigo-500 dark:bg-indigo-400",
  failed: "bg-error",
  limited: "bg-warning",
  request: "bg-guest",
  working: "bg-info",
  ready: "bg-success",
  replied: "bg-success",
  delegated: "bg-muted-foreground/50",
};

export function resolveFollowUpThreadStatus(
  delegation: Pick<InboxDelegation, "handler" | "thread">,
  shell: EnvironmentThreadShell | null | undefined,
): ForkThreadStatus | null {
  const { handler, thread } = delegation;
  const openable = !handler && thread !== null && thread.status !== "deleted";
  const current = openable && thread.detachedAt === null;
  if (!current) return null;
  const shellStatus = shell ? resolveForkThreadStatus(shell) : null;
  return thread.status === "failed" &&
    (shellStatus === null || shellStatus === "ready" || shellStatus === "waiting")
    ? "failed"
    : (shellStatus ?? (thread.status === "running" ? "working" : null));
}

export function useFollowUpThreadInfo(
  environmentId: EnvironmentId,
  delegation: Pick<InboxDelegation, "handler" | "thread">,
) {
  const { handler, thread } = delegation;
  const openable = !handler && thread !== null && thread.status !== "deleted";
  const shell = useQuietThreadShell(
    openable ? scopeThreadRef(environmentId, ThreadId.make(thread.threadId)) : null,
  );
  const status = resolveFollowUpThreadStatus(delegation, shell);
  const title = shell?.title.trim() || thread?.title?.trim() || null;
  const deleted = !handler && thread?.status === "deleted";
  return { status, title, deleted };
}

export function useInboxThreadStatus(
  threadRef: ScopedThreadRef,
  fallback?: LinkedThread["status"],
) {
  const shell = useThreadShell(threadRef);
  return shell ? resolveForkThreadStatus(shell) : fallback === "running" ? "working" : null;
}

export function followUpActivityAt(
  delegation: Pick<InboxDelegation, "settledAt" | "lastSentAt" | "thread" | "createdAt">,
  updatedAt?: string | null,
) {
  return (
    updatedAt ??
    delegation.settledAt ??
    delegation.lastSentAt ??
    delegation.thread?.runCompletedAt ??
    delegation.createdAt
  );
}

/** Every delegation status draws as one icon and one word, so a column of them lines up. */
export function StatusLabel({
  icon: Icon,
  label,
  className,
}: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly className: string;
}) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 text-xs font-medium", className)}>
      <Icon aria-hidden className="size-3 shrink-0" />
      {label}
    </span>
  );
}
