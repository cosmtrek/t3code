import type { EnvironmentId } from "@t3tools/contracts";
import type { BotWorkspaceTab } from "@t3tools/fork-client/bots";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";
import type { BotThreadTarget } from "./botWorkspacePanelActions";

/** What a bot's Workspace panel shows; its file tabs live in the right panel store. */
export interface BotWorkspaceView {
  readonly surface: "page" | "file" | "thread";
  readonly page: BotWorkspaceTab;
  readonly threadTab: BotThreadTarget | null;
  readonly doneShown: boolean;
}

export const DEFAULT_BOT_WORKSPACE_VIEW: BotWorkspaceView = {
  surface: "page",
  page: "items",
  threadTab: null,
  doneShown: false,
};

interface BotWorkspaceStore {
  readonly byBot: Readonly<Record<string, BotWorkspaceView>>;
  readonly update: (key: string, patch: Partial<BotWorkspaceView>) => void;
}

export const botWorkspaceKey = (environmentId: EnvironmentId, botId: string) =>
  `${environmentId}\u0000${botId}`;

export const useBotWorkspaceStore = create<BotWorkspaceStore>()(
  persist(
    (set) => ({
      byBot: {},
      update: (key, patch) =>
        set((state) => ({
          byBot: {
            ...state.byBot,
            [key]: { ...(state.byBot[key] ?? DEFAULT_BOT_WORKSPACE_VIEW), ...patch },
          },
        })),
    }),
    {
      name: "t3code:bots-workspace:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ byBot: state.byBot }),
    },
  ),
);

/** The restored thread tab when its thread is gone, so the panel falls back to Items. */
export function withoutMissingThread(
  view: BotWorkspaceView,
  threadGone: boolean,
): BotWorkspaceView {
  if (!threadGone || view.threadTab === null) return view;
  return {
    ...view,
    threadTab: null,
    ...(view.surface === "thread" ? { surface: "page", page: "items" } : {}),
  };
}
