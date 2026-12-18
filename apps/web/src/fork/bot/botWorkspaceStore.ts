import type { EnvironmentId } from "@t3tools/contracts";
import type { BotWorkspaceTab } from "@t3tools/fork-client/bots";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../../lib/storage";
import type { BotThreadTarget } from "./botWorkspacePanelActions";

export type BotWorkspaceWidthTier = "overview" | "detail";

export const BOT_PANEL_WIDTHS_STORAGE_KEY = "t3code:bots-panel-widths:v2";
export const BOT_PANEL_WIDTH_TIERS = {
  overview: { defaultWidth: 380, minWidth: 300, maxWidth: 520 },
  detail: { defaultWidth: 560, minWidth: 420, maxWidth: 840 },
} as const satisfies Record<
  BotWorkspaceWidthTier,
  { readonly defaultWidth: number; readonly minWidth: number; readonly maxWidth: number }
>;

export interface BotWorkspaceRecentFile {
  readonly relativePath: string;
  readonly revealLine?: number;
}

export type BotWorkspaceDetailEntry =
  | {
      readonly kind: "thread";
      readonly target: BotThreadTarget;
      readonly title?: string;
    }
  | {
      readonly kind: "file";
      readonly relativePath: string;
      readonly revealLine?: number;
      readonly revealRequestId: number;
    }
  | {
      readonly kind: "memory";
      readonly name: string;
      readonly title: string;
    }
  | {
      readonly kind: "skill";
      readonly skillKind: "skill" | "shared-skill";
      readonly folder: string;
      readonly title: string;
    }
  | {
      readonly kind: "preview";
      readonly id: string;
      readonly previewKind: "routine" | "approval" | "citation";
      readonly title: string;
      readonly subtitle?: string;
      readonly body: string;
      readonly markdown?: boolean;
      readonly meta?: string;
    };

/** What a bot's Workspace panel shows: root tab (`Work` | `Profile`) plus a unified drill-down stack. */
export interface BotWorkspaceView {
  readonly page: BotWorkspaceTab;
  readonly stack: ReadonlyArray<BotWorkspaceDetailEntry>;
  readonly recentFiles: ReadonlyArray<BotWorkspaceRecentFile>;
  readonly doneShown: boolean;
  readonly settingsShown: boolean;
}

export const DEFAULT_BOT_WORKSPACE_VIEW: BotWorkspaceView = {
  page: "work",
  stack: [],
  recentFiles: [],
  doneShown: false,
  settingsShown: false,
};

const MAX_RECENT_FILES = 5;

function sameThreadTarget(left: BotThreadTarget, right: BotThreadTarget): boolean {
  if ("viaEnvironmentId" in left || "viaEnvironmentId" in right) {
    return (
      "viaEnvironmentId" in left &&
      "viaEnvironmentId" in right &&
      left.viaEnvironmentId === right.viaEnvironmentId &&
      left.environmentId === right.environmentId &&
      left.threadId === right.threadId
    );
  }
  return left.environmentId === right.environmentId && left.threadId === right.threadId;
}

function sameDetailIdentity(
  left: BotWorkspaceDetailEntry,
  right: BotWorkspaceDetailEntry,
): boolean {
  if (left.kind !== right.kind) return false;
  switch (left.kind) {
    case "thread":
      return sameThreadTarget(left.target, (right as typeof left).target);
    case "file":
      return left.relativePath === (right as typeof left).relativePath;
    case "memory":
      return left.name === (right as typeof left).name;
    case "skill":
      return (
        left.skillKind === (right as typeof left).skillKind &&
        left.folder === (right as typeof left).folder
      );
    case "preview":
      return left.id === (right as typeof left).id;
  }
}

function recordRecentFile(
  recentFiles: ReadonlyArray<BotWorkspaceRecentFile>,
  entry: BotWorkspaceDetailEntry,
): ReadonlyArray<BotWorkspaceRecentFile> {
  if (entry.kind !== "file") return recentFiles;
  const next: BotWorkspaceRecentFile = {
    relativePath: entry.relativePath,
    ...(entry.revealLine === undefined ? {} : { revealLine: entry.revealLine }),
  };
  return [next, ...recentFiles.filter((file) => file.relativePath !== entry.relativePath)].slice(
    0,
    MAX_RECENT_FILES,
  );
}

interface BotWorkspaceStore {
  readonly byBot: Readonly<Record<string, BotWorkspaceView>>;
  readonly update: (key: string, patch: Partial<BotWorkspaceView>) => void;
  readonly selectPage: (key: string, page: BotWorkspaceTab) => void;
  readonly pushDetail: (key: string, entry: BotWorkspaceDetailEntry) => void;
  readonly replaceTop: (key: string, entry: BotWorkspaceDetailEntry) => void;
  readonly popDetail: (key: string) => void;
  readonly clearStack: (key: string) => void;
}

export const botWorkspaceKey = (environmentId: EnvironmentId, botId: string) =>
  `${environmentId}\u0000${botId}`;

type LegacyBotWorkspaceView = Partial<BotWorkspaceView> & {
  readonly surface?: "page" | "file" | "thread";
  readonly threadTab?: BotThreadTarget | null;
};

function normalizePersistedView(raw: LegacyBotWorkspaceView | undefined): BotWorkspaceView {
  const page: BotWorkspaceTab = raw?.page === "profile" ? "profile" : "work";
  const doneShown = raw?.doneShown === true;
  const settingsShown = raw?.settingsShown === true;
  const recentFiles = Array.isArray(raw?.recentFiles)
    ? raw.recentFiles
        .filter(
          (item): item is BotWorkspaceRecentFile =>
            typeof item === "object" && item !== null && typeof item.relativePath === "string",
        )
        .slice(0, MAX_RECENT_FILES)
    : [];
  let stack: ReadonlyArray<BotWorkspaceDetailEntry> = [];
  if (Array.isArray(raw?.stack)) {
    stack = raw.stack.filter(
      (entry): entry is BotWorkspaceDetailEntry =>
        typeof entry === "object" &&
        entry !== null &&
        typeof entry.kind === "string" &&
        entry.kind !== "preview",
    );
  } else if (raw?.surface === "thread" && raw.threadTab != null) {
    stack = [{ kind: "thread", target: raw.threadTab }];
  }
  return {
    page,
    stack,
    recentFiles,
    doneShown,
    settingsShown,
  };
}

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
      selectPage: (key, page) =>
        set((state) => ({
          byBot: {
            ...state.byBot,
            [key]: {
              ...(state.byBot[key] ?? DEFAULT_BOT_WORKSPACE_VIEW),
              page,
              stack: [],
            },
          },
        })),
      pushDetail: (key, entry) =>
        set((state) => {
          const current = state.byBot[key] ?? DEFAULT_BOT_WORKSPACE_VIEW;
          const top = current.stack.at(-1);
          const stack =
            top !== undefined && sameDetailIdentity(top, entry)
              ? [...current.stack.slice(0, -1), entry]
              : [...current.stack, entry];
          return {
            byBot: {
              ...state.byBot,
              [key]: {
                ...current,
                stack,
                recentFiles: recordRecentFile(current.recentFiles, entry),
              },
            },
          };
        }),
      replaceTop: (key, entry) =>
        set((state) => {
          const current = state.byBot[key] ?? DEFAULT_BOT_WORKSPACE_VIEW;
          const stack = current.stack.length > 0 ? [...current.stack.slice(0, -1), entry] : [entry];
          return {
            byBot: {
              ...state.byBot,
              [key]: {
                ...current,
                stack,
                recentFiles: recordRecentFile(current.recentFiles, entry),
              },
            },
          };
        }),
      popDetail: (key) =>
        set((state) => {
          const current = state.byBot[key] ?? DEFAULT_BOT_WORKSPACE_VIEW;
          if (current.stack.length === 0) return state;
          return {
            byBot: {
              ...state.byBot,
              [key]: {
                ...current,
                stack: current.stack.slice(0, -1),
              },
            },
          };
        }),
      clearStack: (key) =>
        set((state) => {
          const current = state.byBot[key] ?? DEFAULT_BOT_WORKSPACE_VIEW;
          if (current.stack.length === 0) return state;
          return {
            byBot: {
              ...state.byBot,
              [key]: {
                ...current,
                stack: [],
              },
            },
          };
        }),
    }),
    {
      name: "t3code:bots-workspace:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({
        byBot: Object.fromEntries(
          Object.entries(state.byBot).map(([key, view]) => [
            key,
            {
              ...view,
              stack: view.stack.filter((entry) => entry.kind !== "preview"),
            },
          ]),
        ),
      }),
      merge: (persisted, current) => {
        const saved = persisted as
          | Partial<{ readonly byBot: Readonly<Record<string, LegacyBotWorkspaceView>> }>
          | undefined;
        return {
          ...current,
          byBot: Object.fromEntries(
            Object.entries(saved?.byBot ?? current.byBot).map(([key, view]) => [
              key,
              normalizePersistedView(view),
            ]),
          ),
        };
      },
    },
  ),
);

/** Drops a restored top thread entry when its thread is gone so the panel falls back cleanly. */
export function withoutMissingThread(
  view: BotWorkspaceView,
  threadGone: boolean,
): BotWorkspaceView {
  const top = view.stack.at(-1);
  if (!threadGone || top?.kind !== "thread") return view;
  const remaining = view.stack.slice(0, -1);
  return {
    ...view,
    stack: remaining,
    ...(remaining.length === 0 ? { page: "work" as const } : {}),
  };
}
