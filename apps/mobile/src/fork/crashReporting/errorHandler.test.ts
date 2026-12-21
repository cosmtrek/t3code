import { expect, it, vi } from "vite-plus/test";

import { createCrashRecorder, installErrorHandler } from "./errorHandler";

it("chains to the previous handler once even if reporting recurses and throws", () => {
  const previous = vi.fn();
  let handler = previous as (error: unknown, fatal?: boolean) => void;
  const nested = new Error("recursive");
  const record = vi.fn(() => {
    handler(nested);
    throw new Error("write failed");
  });
  installErrorHandler(
    {
      getGlobalHandler: () => handler,
      setGlobalHandler: (next) => {
        handler = next;
      },
    },
    record,
  );
  const original = new Error("original");
  handler(original, true);
  handler(original, false);
  expect(record.mock.calls).toHaveLength(2);
  expect(previous.mock.calls).toEqual([
    [nested, undefined],
    [original, true],
    [nested, undefined],
    [original, false],
  ]);
});

it("limits non-fatal writes, bypasses the limit for fatal writes, and honors pause", () => {
  let now = 0;
  let enabled = true;
  const sync = vi.fn();
  const asyncWrite = vi.fn();
  const record = createCrashRecorder(
    (json: string, fatal) => {
      if (fatal) sync(json);
      else asyncWrite(json);
    },
    () => now,
    () => enabled,
  );
  for (let index = 0; index < 6; index++) record(() => "non-fatal", false);
  record(() => "fatal", true);
  expect(asyncWrite).toHaveBeenCalledTimes(5);
  expect(sync).toHaveBeenCalledExactlyOnceWith("fatal");
  now = 60_000;
  enabled = false;
  const skipped = vi.fn(() => "paused");
  record(skipped, true);
  record(skipped, false);
  expect(skipped).not.toHaveBeenCalled();
  enabled = true;
  record(() => "resumed", false);
  expect(asyncWrite).toHaveBeenLastCalledWith("resumed");
});
