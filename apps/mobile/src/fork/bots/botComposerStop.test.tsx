import { showBotComposerStop, useBotComposerStop } from "@t3tools/fork-client/botComposerStop";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

it("keeps Stop pending until the working span ends or the retry timer elapses", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const host = document.createElement("div");
  const root = createRoot(host);
  const onStop = vi.fn();

  function Composer({
    workingSince,
    hasDraft,
  }: {
    workingSince: string | null;
    hasDraft: boolean;
  }) {
    const stop = useBotComposerStop(workingSince, onStop);
    const showStop = showBotComposerStop(workingSince, hasDraft, stop.phase);
    return (
      <button
        type="button"
        disabled={showStop && stop.phase === "pending"}
        onClick={showStop ? stop.requestStop : undefined}
        data-guard-send={stop.phase === "landed"}
      >
        {showStop ? "Stop" : "Send"}
      </button>
    );
  }

  const render = (workingSince: string | null, hasDraft = false) =>
    act(() => root.render(<Composer workingSince={workingSince} hasDraft={hasDraft} />));
  const button = () => host.querySelector("button")!;

  try {
    await render("first", true);
    expect(button().textContent).toBe("Send");
    await render("first");
    expect(button().textContent).toBe("Stop");
    await act(() => button().click());
    expect(onStop).toHaveBeenCalledTimes(1);

    await render("first", true);
    expect(button().textContent).toBe("Stop");
    await act(() => vi.advanceTimersByTimeAsync(9_999));
    expect(button().disabled).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(button().disabled).toBe(false);
    await act(() => button().click());
    expect(onStop).toHaveBeenCalledTimes(2);

    await render(null, true);
    expect(button().textContent).toBe("Send");
    expect(button().dataset.guardSend).toBe("true");
    await render("second", true);
    expect(button().textContent).toBe("Send");
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(button().dataset.guardSend).toBe("false");

    await render("second");
    await act(() => button().click());
    await render("third", true);
    expect(button().textContent).toBe("Send");
    expect(button().dataset.guardSend).toBe("true");
  } finally {
    await act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
