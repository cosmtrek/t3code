export const FORK_UI_MAX_STATE_BYTES = 65_536;
export const FORK_UI_MAX_ACTION_TEXT_CHARS = 16_000;
export const T3UI_READY_METHOD = "t3ui/ready";
export const T3UI_STATE_CHANGE_METHOD = "t3ui/state-change";
export const T3UI_STATE_SYNC_METHOD = "t3ui/state-sync";
export const T3UI_FILL_DRAFT_METHOD = "t3ui/fill-draft";
export const T3UI_SEND_MESSAGE_METHOD = "t3ui/send-message";

export type ForkUiScopeKind = "bot" | "thread";
export interface ForkUiStateSnapshot {
  readonly widgetId: string;
  readonly revision: number;
  readonly hasState: boolean;
  readonly state: unknown;
}
export interface ForkUiSavedState extends ForkUiStateSnapshot {
  readonly updatedAt: string;
}
export interface ForkUiWidgetState extends ForkUiSavedState {
  readonly attachmentId: string;
  readonly scopeKind: ForkUiScopeKind;
  readonly scopeId: string;
  readonly sandboxVersion: number;
}
export interface ForkUiStateEvent {
  readonly type: "ui-state";
  readonly widgetId: string;
  readonly scopeKind: ForkUiScopeKind;
  readonly scopeId: string;
  readonly revision: number;
  readonly updatedAt: string;
}
type Notification<Method, Params> = {
  readonly jsonrpc: "2.0";
  readonly method: Method;
  readonly params: Params;
};
export type T3UiStateSync = Notification<
  typeof T3UI_STATE_SYNC_METHOD,
  ForkUiStateSnapshot & { readonly ackOnly?: boolean }
>;
export type T3UiGuestMessage =
  | Notification<typeof T3UI_READY_METHOD, Omit<ForkUiStateSnapshot, "state">>
  | Notification<
      typeof T3UI_STATE_CHANGE_METHOD,
      { widgetId: string; state: unknown; clientSeq: number }
    >
  | (Notification<
      typeof T3UI_FILL_DRAFT_METHOD | typeof T3UI_SEND_MESSAGE_METHOD,
      { widgetId: string; text: string }
    > & { readonly id: number });
export type T3UiHostMessage =
  | T3UiStateSync
  | {
      readonly jsonrpc: "2.0";
      readonly id: number;
      readonly result: { ok: boolean; reason?: string } | { sent: boolean; reason?: string };
    };

export const isUiRevision = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function serializeUiState(value: unknown): string {
  const serialized = JSON.stringify(value, (_key, member: unknown) => {
    if (
      member === undefined ||
      typeof member === "function" ||
      typeof member === "symbol" ||
      (typeof member === "number" && !Number.isFinite(member))
    ) {
      throw new TypeError("Widget state must be JSON.");
    }
    return member;
  });
  if (serialized === undefined) throw new TypeError("Widget state must be JSON.");
  if (new TextEncoder().encode(serialized).length > FORK_UI_MAX_STATE_BYTES) {
    throw new RangeError("Widget state exceeds 64 KiB.");
  }
  return serialized;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseT3UiGuestMessage(raw: unknown): T3UiGuestMessage | undefined {
  let value: unknown = raw;
  try {
    if (typeof value === "string") {
      if (value.length > 6 * FORK_UI_MAX_STATE_BYTES) return;
      value = JSON.parse(value);
    }
    if (!isRecord(value) || value.jsonrpc !== "2.0" || !isRecord(value.params)) return;
    const { method, id } = value;
    const { widgetId, revision, hasState, state, clientSeq, text } = value.params;
    if (typeof widgetId !== "string" || widgetId.length === 0) return;
    if (
      id === undefined &&
      method === T3UI_READY_METHOD &&
      isUiRevision(revision) &&
      typeof hasState === "boolean"
    ) {
      return { jsonrpc: "2.0", method, params: { widgetId, revision, hasState } };
    }
    if (id === undefined && method === T3UI_STATE_CHANGE_METHOD && isUiRevision(clientSeq)) {
      return {
        jsonrpc: "2.0",
        method,
        params: { widgetId, state: JSON.parse(serializeUiState(state)), clientSeq },
      };
    }
    if (
      (method === T3UI_FILL_DRAFT_METHOD || method === T3UI_SEND_MESSAGE_METHOD) &&
      isUiRevision(id) &&
      typeof text === "string" &&
      text.length <= FORK_UI_MAX_ACTION_TEXT_CHARS
    ) {
      return { jsonrpc: "2.0", method, id, params: { widgetId, text } };
    }
  } catch {
    return;
  }
}

export function isSafeSandboxV2ImageUrl(value: unknown): value is string {
  return typeof value === "string" && /^data:image\/[a-z0-9][a-z0-9.+-]*(?:;[^,]*)?,/i.test(value);
}

export interface UiWidgetStateTransport {
  readonly getState: (environmentId: string, widgetId: string) => Promise<ForkUiWidgetState>;
  readonly postState: (
    environmentId: string,
    widgetId: string,
    body: { state: unknown; baseRevision: number },
  ) => Promise<ForkUiSavedState>;
}

interface Guest {
  readonly hostInstanceId: string;
  readonly postSync: (message: T3UiStateSync) => void;
}
interface MountedGuest extends Guest {
  observedRevision?: number;
}

interface Flight {
  readonly localVersion: number;
  readonly origin: string | undefined;
}

export function createUiWidgetStateStore(transport: UiWidgetStateTransport) {
  const entries = new Map<string, ReturnType<typeof createEntry>>();
  const key = (environmentId: string, widgetId: string) => `${environmentId}:${widgetId}`;

  function trim() {
    const clean = [...entries.entries()].filter(([, entry]) => entry.clean());
    for (const [entryKey, entry] of clean.slice(0, Math.max(0, clean.length - 64))) {
      entry.dispose();
      entries.delete(entryKey);
    }
  }

  function createEntry(environmentId: string, widgetId: string) {
    const guests = new Map<string, MountedGuest>();
    let confirmedRevision = 0;
    let confirmedState: unknown = null;
    let hasConfirmedState = false;
    let pendingState: unknown;
    let hasPendingWrite = false;
    let pendingBaseRevision = 0;
    let inFlight: Flight | null = null;
    let localVersion = 0;
    let lastError: unknown;
    let origin: string | undefined;
    let fetched = false;
    let targetCalibrationRevision = 0;
    let calibrateAfterWrite = false;
    let disposed = false;
    let getRequest: Promise<ForkUiWidgetState> | undefined;
    let calibration: Promise<void> | undefined;
    let writing: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let maxTimer: ReturnType<typeof setTimeout> | undefined;

    function stopTimers() {
      clearTimeout(timer);
      clearTimeout(maxTimer);
      timer = undefined;
      maxTimer = undefined;
    }

    function post(guest: MountedGuest, ackOnly = false) {
      const revision = hasPendingWrite && !ackOnly ? pendingBaseRevision : confirmedRevision;
      if (guest.observedRevision !== undefined && revision < guest.observedRevision) return;
      try {
        guest.postSync({
          jsonrpc: "2.0",
          method: T3UI_STATE_SYNC_METHOD,
          params: {
            widgetId,
            revision,
            hasState: hasPendingWrite || hasConfirmedState,
            state: JSON.parse(serializeUiState(hasPendingWrite ? pendingState : confirmedState)),
            ...(ackOnly ? { ackOnly } : {}),
          },
        });
        guest.observedRevision = Math.max(guest.observedRevision ?? 0, revision);
      } catch {
        // A failed frame delivery cannot interrupt persistence or delivery to its siblings.
      }
    }

    function confirm(snapshot: ForkUiStateSnapshot) {
      if (snapshot.revision < confirmedRevision) return false;
      confirmedRevision = snapshot.revision;
      confirmedState = snapshot.state;
      hasConfirmedState = snapshot.hasState;
      return true;
    }

    function read() {
      getRequest ??= Promise.resolve()
        .then(() => transport.getState(environmentId, widgetId))
        .finally(() => {
          getRequest = undefined;
        });
      return getRequest;
    }

    function calibrate(targetRevision = 0): Promise<void> {
      targetCalibrationRevision = Math.max(targetCalibrationRevision, targetRevision);
      calibration ??= read()
        .then((snapshot) => {
          if (disposed || snapshot.revision < confirmedRevision) return;
          if (inFlight !== null) {
            calibrateAfterWrite ||= snapshot.revision > confirmedRevision;
            return;
          }
          const changed = !fetched || snapshot.revision > confirmedRevision;
          fetched = true;
          confirm(snapshot);
          if (changed && !hasPendingWrite) for (const guest of guests.values()) post(guest);
        })
        .catch((error: unknown) => {
          if (!disposed) lastError = error;
        })
        .then(() => {
          calibration = undefined;
          const needsFollowUp = targetCalibrationRevision > confirmedRevision;
          if (!needsFollowUp || !hasPendingWrite || disposed) targetCalibrationRevision = 0;
          if (!disposed && !hasPendingWrite && needsFollowUp) return calibrate();
          trim();
        });
      return calibration;
    }

    function flush(): Promise<void> {
      if (writing !== undefined) return writing;
      if (disposed || !hasPendingWrite) return Promise.resolve();
      stopTimers();
      writing = Promise.resolve()
        .then(async () => {
          if (!fetched && calibration !== undefined) await calibration;
          let retriedConflict = false;
          while (!disposed && hasPendingWrite) {
            stopTimers();
            const flight = { localVersion, origin };
            inFlight = flight;
            try {
              const saved = await transport.postState(environmentId, widgetId, {
                state: pendingState,
                baseRevision: pendingBaseRevision,
              });
              if (disposed) return;
              confirm(saved);
              fetched = true;
              lastError = undefined;
              if (localVersion === flight.localVersion) {
                hasPendingWrite = false;
                retriedConflict = false;
              } else {
                pendingBaseRevision = Math.max(pendingBaseRevision, saved.revision);
              }
              for (const guest of guests.values())
                post(guest, guest.hostInstanceId === flight.origin || hasPendingWrite);
            } catch (error) {
              if (disposed) return;
              lastError = error;
              if (!isRecord(error) || error.status !== 409) return;
              try {
                // A calibration started before the conflict may describe the losing revision.
                await getRequest?.catch(() => undefined);
                const snapshot = await read();
                if (disposed) return;
                confirm(snapshot);
                fetched = true;
                if (localVersion > flight.localVersion && !retriedConflict) {
                  retriedConflict = true;
                  pendingBaseRevision = confirmedRevision;
                  continue;
                }
                stopTimers();
                pendingState = undefined;
                hasPendingWrite = false;
                for (const guest of guests.values()) post(guest);
              } catch (readError) {
                if (!disposed) lastError = readError;
              }
              return;
            } finally {
              inFlight = null;
            }
          }
        })
        .finally(() => {
          writing = undefined;
          if (targetCalibrationRevision <= confirmedRevision) targetCalibrationRevision = 0;
          if (
            !disposed &&
            !hasPendingWrite &&
            (calibrateAfterWrite || targetCalibrationRevision > 0)
          ) {
            calibrateAfterWrite = false;
            void calibrate();
          }
          trim();
        });
      return writing;
    }

    return {
      environmentId,
      widgetId,
      active: () => guests.size > 0,
      hasPendingWork: () => hasPendingWrite || writing !== undefined,
      clean: () => guests.size === 0 && !hasPendingWrite && !writing && !calibration,
      snapshot: () => ({
        confirmedRevision,
        confirmedState,
        hasConfirmedState,
        pendingState,
        hasPendingWrite,
        inFlight,
        localVersion,
        lastError,
      }),
      dispose() {
        disposed = true;
        stopTimers();
        guests.clear();
      },
      mount(guest: Guest) {
        const mounted: MountedGuest = {
          hostInstanceId: guest.hostInstanceId,
          postSync: (message) => guest.postSync(message),
        };
        guests.set(guest.hostInstanceId, mounted);
        return () => {
          if (guests.get(guest.hostInstanceId) !== mounted) return;
          guests.delete(guest.hostInstanceId);
          void flush();
          trim();
        };
      },
      ready(instanceId: string, guestRevision: number) {
        const guest = guests.get(instanceId);
        if (!guest) return;
        guest.observedRevision = guestRevision;
        if (hasPendingWrite || confirmedRevision > guestRevision) post(guest);
        if (!fetched || guestRevision > confirmedRevision) void calibrate(guestRevision);
      },
      change(instanceId: string, nextState: unknown) {
        const guest = guests.get(instanceId);
        if (!guest) return;
        pendingState = JSON.parse(serializeUiState(nextState));
        if (!hasPendingWrite) {
          pendingBaseRevision = guest.observedRevision ?? confirmedRevision;
        } else if (guest.observedRevision !== undefined) {
          pendingBaseRevision = Math.max(pendingBaseRevision, guest.observedRevision);
        }
        hasPendingWrite = true;
        localVersion++;
        origin = instanceId;
        for (const guest of guests.values()) if (guest.hostInstanceId !== instanceId) post(guest);
        clearTimeout(timer);
        // oxlint-disable-next-line effecttsgo/global-timers -- The widget coordinator runs in browser and React Native hosts.
        timer = setTimeout(() => void flush(), 300);
        // oxlint-disable-next-line effecttsgo/global-timers -- Max wait shares the host timer lifecycle.
        maxTimer ??= setTimeout(() => void flush(), 1500);
      },
      calibrate,
      reconnect() {
        if (hasPendingWrite && writing === undefined) return flush();
        if (guests.size > 0) return calibrate();
      },
      flush,
    };
  }

  const get = (environmentId: string, widgetId: string) =>
    entries.get(key(environmentId, widgetId));
  return {
    mount(environmentId: string, widgetId: string, guest: Guest) {
      const entryKey = key(environmentId, widgetId);
      const entry = entries.get(entryKey) ?? createEntry(environmentId, widgetId);
      entries.delete(entryKey);
      entries.set(entryKey, entry);
      return entry.mount(guest);
    },
    getSnapshot: (environmentId: string, widgetId: string) =>
      get(environmentId, widgetId)?.snapshot(),
    handleGuestReady: (
      environmentId: string,
      widgetId: string,
      instanceId: string,
      revision: number,
    ) => get(environmentId, widgetId)?.ready(instanceId, revision),
    handleGuestStateChange: (
      environmentId: string,
      widgetId: string,
      instanceId: string,
      state: unknown,
    ) => get(environmentId, widgetId)?.change(instanceId, state),
    handleSseEvent(environmentId: string, event: ForkUiStateEvent) {
      const entry = get(environmentId, event.widgetId);
      if (entry?.active()) return entry.calibrate(event.revision);
    },
    hasPendingWork(environmentId: string): boolean {
      for (const entry of entries.values()) {
        if (entry.environmentId === environmentId && entry.hasPendingWork()) return true;
      }
      return false;
    },
    handleReconnect(environmentId: string) {
      return Promise.all(
        [...entries.values()]
          .filter((entry) => entry.environmentId === environmentId)
          .map((entry) => entry.reconnect()),
      );
    },
    flush: (environmentId: string, widgetId: string) =>
      get(environmentId, widgetId)?.flush() ?? Promise.resolve(),
    flushAll: () => Promise.all([...entries.values()].map((entry) => entry.flush())),
    clearEnvironment(environmentId: string) {
      for (const [entryKey, entry] of entries) {
        if (entry.environmentId === environmentId) {
          entry.dispose();
          entries.delete(entryKey);
        }
      }
    },
    deleteWidget(environmentId: string, widgetId: string) {
      get(environmentId, widgetId)?.dispose();
      entries.delete(key(environmentId, widgetId));
    },
  };
}
