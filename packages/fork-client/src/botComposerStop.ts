import { useEffect, useState } from "react";

type StopState =
  | { readonly phase: "pending" | "timedOut"; readonly workingSince: string }
  | { readonly phase: "landed" }
  | null;

function reconcileBotStop(state: StopState, workingSince: string | null): StopState {
  if (state === null || state.phase === "landed" || state.workingSince === workingSince)
    return state;
  return { phase: "landed" };
}

export function showBotComposerStop(
  workingSince: string | null,
  hasDraftContent: boolean,
  stopPhase: NonNullable<StopState>["phase"] | null,
): boolean {
  return (
    workingSince !== null &&
    (!hasDraftContent || stopPhase === "pending" || stopPhase === "timedOut")
  );
}

export function useBotComposerStop(workingSince: string | null, onStop: (() => void) | undefined) {
  const [state, setState] = useState<StopState>(null);
  const stop = reconcileBotStop(state, workingSince);
  if (stop !== state) setState(stop);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- timers re-enable an unsettled Stop and end the landed click guard
  useEffect(() => {
    if (stop === null || stop.phase === "timedOut") return;
    const pending = stop.phase === "pending";
    // oxlint-disable-next-line effecttsgo/global-timers -- React owns and disposes this UI timer outside an Effect runtime.
    const timeout = setTimeout(
      () =>
        setState((current) =>
          current === stop ? (pending ? { ...stop, phase: "timedOut" } : null) : current,
        ),
      pending ? 10_000 : 500,
    );
    return () => clearTimeout(timeout);
  }, [stop]);

  return {
    phase: stop?.phase ?? null,
    requestStop: () => {
      if (!onStop || workingSince === null || stop?.phase === "pending") return;
      setState({ phase: "pending", workingSince });
      onStop();
    },
  };
}
