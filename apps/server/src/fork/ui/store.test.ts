import { describe, expect, it } from "vite-plus/test";
import { openUiDatabase } from "./store.ts";

describe("widget storage", () => {
  it("registers batches atomically and preserves saved null versus an unsaved widget", () => {
    const db = openUiDatabase(":memory:");
    try {
      const row = {
        widgetId: "a",
        attachmentId: "attachment",
        scopeKind: "thread",
        scopeId: "thread",
        stateJson: null,
        at: "2026-12-26",
      } as const;
      expect(() => db.register([row, { ...row, widgetId: "b" }])).toThrow();
      expect(db.get("a")).toBeNull();
      db.register([row]);
      expect(db.get("a")).toMatchObject({ revision: 0, hasState: false, state: null });
      expect(db.save("a", 0, "null", row.at)).toMatchObject({
        revision: 1,
        hasState: true,
        state: null,
      });
      expect(db.save("a", 0, "true", row.at)).toBeNull();
      expect(db.getSourceState(row.attachmentId, "another")).toBeNull();
      const saved = db.getSourceState(row.attachmentId, row.scopeId);
      expect(saved).toBe("null");
      db.register([
        {
          ...row,
          widgetId: "b",
          attachmentId: "copy",
          scopeKind: "bot",
          scopeId: "bot",
          stateJson: saved,
        },
      ]);
      expect(db.get("b")).toMatchObject({ revision: 1, hasState: true, state: null });
      db.deleteByScope("bot", "bot");
      expect(db.get("b")).toBeNull();
      expect(db.attachmentVersion(row.attachmentId)).toBe(2);
      db.deleteAttachments([row.attachmentId]);
      expect(db.get("a")).toBeNull();
    } finally {
      db.close();
    }
  });
});
