import { expect, it } from "vite-plus/test";

import { activeRouteName, createLocalExitScanner } from "./localDiagnostics";

it("reads only names from the active route chain", () => {
  const state = {
    index: 1,
    routes: [
      { key: "other-key", name: "Other" },
      {
        key: "home-key",
        name: "Home",
        params: { screen: "Injected", url: "https://example.invalid" },
        state: {
          routes: [{ name: "Other" }, { name: "Thread", params: { threadId: "private-id" } }],
        },
      },
    ],
  };
  expect(activeRouteName(state)).toBe("Home > Thread");
  expect(activeRouteName(undefined)).toBeNull();
});

it("forces a fresh exit scan after a failed startup scan", async () => {
  let attempts = 0;
  const scan = createLocalExitScanner(async () => {
    attempts++;
    if (attempts === 1) throw new Error("unavailable");
  });
  expect(scan.started()).toBe(false);
  const first = scan.run(false);
  await first;
  expect(scan.started()).toBe(true);
  expect(scan.run(false)).toBe(first);
  expect(attempts).toBe(1);
  await scan.run(true);
  expect(attempts).toBe(2);
});
