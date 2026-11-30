import {
  enabledBotConnectors,
  partitionBotNotebook,
  type BotProfile,
} from "@t3tools/fork-client/bots";
import { invalidatesBot, type ForkEvent } from "@t3tools/fork-client/sse";

export type BotNotebookTab = "items" | "profile";

export function botNotebookView(profile: BotProfile) {
  const work = partitionBotNotebook(profile.notebook);
  const connectors = enabledBotConnectors(profile);
  const profileEmpty = [
    !profile.role.trim() && "No role",
    profile.notebook.routines.length === 0 && "No routines",
    profile.skills.length === 0 && "No skills",
    connectors.length === 0 && "No connectors",
    profile.notebook.memory.length === 0 && "No memory",
    profile.notes.length === 0 && "No notes",
  ].filter((label) => label !== false);
  return {
    ...work,
    inProgressCount: work.open.length + work.unlinked.length,
    doneCount: work.done.length + work.finished.length,
    routineCount: profile.notebook.routines.length,
    connectors,
    profileEmpty,
  };
}

/**
 * Where a failed action's error shows: in the section holding its button when the open tab
 * shows that section, otherwise above the tab so it never disappears.
 */
export function botNotebookErrorInSection(
  view: ReturnType<typeof botNotebookView>,
  tab: BotNotebookTab,
  type: BotNotebookAction["type"],
) {
  switch (type) {
    case "handback":
      return tab === "items";
    case "reopen":
      return tab === "items" && view.doneCount > 0;
    case "run":
      return tab === "profile" && view.routineCount > 0;
  }
}

export function invalidatesBotNotebook(event: ForkEvent, botId: string) {
  return invalidatesBot(event, botId, "chat") || invalidatesBot(event, botId, "profile");
}

export type BotNotebookAction =
  | { readonly type: "run"; readonly routineId: number }
  | { readonly type: "reopen"; readonly itemId: number }
  | { readonly type: "handback"; readonly threadId: string };

export async function runBotNotebookAction(input: {
  readonly lock: { pending: boolean };
  readonly botId: string;
  readonly action: BotNotebookAction;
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
      case "reopen":
        await post("/bots/item/reopen", { botId, itemId: action.itemId });
        break;
      case "handback":
        await post("/bots/thread/handback", { botId, threadId: action.threadId });
        break;
    }
  } catch (cause) {
    onError(cause instanceof Error ? cause.message : String(cause));
  } finally {
    lock.pending = false;
    onPending(false);
  }
}

// Match the Notebook's compact, local schedule display without using the system's language.
export function botNotebookNextTime(iso: string, now = Date.now()): string {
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
