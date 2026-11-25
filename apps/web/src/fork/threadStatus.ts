import {
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";

/** A thread's work state in fork rows, which show no connection states. */
export type ForkThreadStatus = Exclude<ThreadListStatus, "connecting" | "reconnecting" | "offline">;

/** Upstream reports a connection state only during an active run, so it reads as working here. */
export function resolveForkThreadStatus(thread: ThreadListRowStatusInput): ForkThreadStatus {
  const status = resolveThreadListRowStatus(thread);
  return status === "connecting" || status === "reconnecting" || status === "offline"
    ? "working"
    : status;
}
