import {
  enabledBotConnectors,
  partitionBotWorkspace,
  type BotWorkspaceThreadLiveState,
  type BotWorkspace,
  type BotWorkspaceTab,
} from "@t3tools/fork-client/bots";
import { invalidatesBot, type ForkEvent } from "@t3tools/fork-client/sse";

export function botWorkspaceView(
  profile: BotWorkspace,
  liveStates?: ReadonlyMap<string, BotWorkspaceThreadLiveState>,
) {
  const work = partitionBotWorkspace(profile, liveStates);
  return {
    ...work,
    connectors: enabledBotConnectors(profile),
  };
}

/**
 * Where a failed action's error shows: in the section holding its button when the open tab
 * shows that section, otherwise above the tab so it never disappears.
 */
export function botWorkspaceErrorInSection(
  view: ReturnType<typeof botWorkspaceView>,
  tab: BotWorkspaceTab,
  type: BotWorkspaceAction["type"],
) {
  switch (type) {
    case "reopen":
      return tab === "work" && view.done.length > 0;
    case "settle-item":
    case "settle-thread":
      return tab === "work" && view.ready.length > 0;
    case "run":
    case "remove":
      return tab === "work" && view.routines.length > 0;
  }
}

export function invalidatesBotWorkspace(event: ForkEvent, botId: string) {
  return invalidatesBot(event, botId, "chat") || invalidatesBot(event, botId, "profile");
}

export type BotWorkspaceAction =
  | { readonly type: "run"; readonly routineId: number }
  | { readonly type: "remove"; readonly routineId: number }
  | { readonly type: "reopen"; readonly itemId: number }
  | { readonly type: "settle-item"; readonly itemId: number }
  | { readonly type: "settle-thread"; readonly threadId: string };

export async function runBotWorkspaceAction(input: {
  readonly lock: { pending: boolean };
  readonly botId: string;
  readonly action: BotWorkspaceAction;
  readonly canOperate: () => boolean;
  readonly post: (path: string, body: object) => Promise<unknown>;
  readonly onPending: (pending: boolean) => void;
  readonly onError: (error: string | null) => void;
}) {
  const { lock, botId, action, canOperate, post, onPending, onError } = input;
  if (lock.pending || !canOperate()) return;
  lock.pending = true;
  onPending(true);
  onError(null);
  try {
    switch (action.type) {
      case "run":
        await post("/bots/routine/run", { botId, routineId: action.routineId });
        break;
      case "remove":
        await post("/bots/routine/remove", { botId, routineId: action.routineId });
        break;
      case "reopen":
        await post("/bots/item/reopen", { botId, itemId: action.itemId });
        break;
      case "settle-item":
        await post("/bots/item/done", { botId, itemId: action.itemId });
        break;
      case "settle-thread":
        await post("/bots/thread/settle", { botId, threadId: action.threadId });
        break;
    }
  } catch (cause) {
    onError(cause instanceof Error ? cause.message : String(cause));
  } finally {
    lock.pending = false;
    onPending(false);
  }
}

// Match the Workspace's compact, local schedule display without using the system's language.
export function botWorkspaceNextTime(iso: string, now = Date.now()): string {
  const next = new Date(iso);
  if (!Number.isFinite(next.getTime())) return "";
  const today = new Date(now);
  const dayNumber = (day: Date) => Date.UTC(day.getFullYear(), day.getMonth(), day.getDate());
  const days = (dayNumber(next) - dayNumber(today)) / 86_400_000;
  const time = next.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (days === 0) return time;
  if (days === 1) return `tomorrow ${time}`;
  if (days === -1) return `yesterday ${time}`;
  const date = next.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(today.getFullYear() !== next.getFullYear() ? { year: "numeric" } : {}),
  });
  return `${date} ${time}`;
}
