import { expect, it } from "vite-plus/test";

import { DEFAULT_BOT_WORKSPACE_VIEW, useBotWorkspaceStore } from "./botWorkspaceStore";

it("restores saved tabs with a Work fallback and preserves the panel state", async () => {
  const { storage, name } = useBotWorkspaceStore.persist.getOptions();
  const previous = useBotWorkspaceStore.getState().byBot;
  try {
    const savedView = { ...DEFAULT_BOT_WORKSPACE_VIEW, surface: "file", doneShown: true } as const;
    const { settingsShown: _settingsShown, ...legacyView } = savedView;
    await storage!.setItem(name!, {
      state: {
        byBot: Object.fromEntries(
          ["items", "library", "unknown", "work", "profile"].map((page) => [
            page,
            page === "profile"
              ? { ...savedView, page, settingsShown: true }
              : { ...legacyView, page },
          ]),
        ),
      },
      version: 0,
    });
    await useBotWorkspaceStore.persist.rehydrate();

    expect(useBotWorkspaceStore.getState().byBot).toEqual({
      items: { ...savedView, page: "work" },
      library: { ...savedView, page: "work" },
      unknown: { ...savedView, page: "work" },
      work: { ...savedView, page: "work" },
      profile: { ...savedView, page: "profile", settingsShown: true },
    });
  } finally {
    useBotWorkspaceStore.setState({ byBot: previous });
  }
});
