import { expect, it } from "vite-plus/test";

import { describeCrashReport } from "./describeCrashReport";

it.each([
  ["react_host_exception", "React host exception"],
  ["react_host_destroy", "React host foreground teardown"],
  ["blank_screen", "Blank screen"],
  ["js_stall", "JavaScript heartbeat stalled"],
  ["soft_exception", "React Native soft exception"],
])("describes %s reports", (kind, title) => {
  const report = describeCrashReport({
    fileName: "crash.json",
    json: JSON.stringify({ kind, error: { message: "example" } }),
  });
  expect(report?.title).toBe(title);
  expect(report?.summary).toContain("example");
});

it("summarizes the previous session with its reason, time and UI state", () => {
  const at = "2026-12-22T05:00:00.000Z";
  const report = describeCrashReport({
    fileName: "previous-session.json",
    json: JSON.stringify({
      kind: "previous_session",
      occurredAt: at,
      exitInfo: { reasonName: "USER_REQUESTED", description: "removed from Recents" },
      diagnostics: {
        snapshot: {
          lastRouteName: "Home > Thread",
          activity: { name: "MainActivity", state: "stopped" },
          fragment: { name: "ScreenStackFragment" },
        },
      },
    }),
  });
  expect(report?.title).toBe("Previous session");
  expect(report?.summary?.split("\n")).toEqual([
    "USER_REQUESTED",
    new Date(at).toLocaleString(),
    "Home > Thread",
    "MainActivity · stopped",
    "ScreenStackFragment",
  ]);
});
