import type { NavigationState } from "@react-navigation/native";
import * as Application from "expo-application";
import Constants from "expo-constants";
import { AppState, Platform } from "react-native";

import { createCrashRecorder, installErrorHandler } from "./errorHandler";
import { formatCrashReport } from "./formatCrashReport";
import { activeRouteName, createLocalExitScanner } from "./localDiagnostics";
import { getCrashReporter, isForkLocalCrashBuild } from "./nativeCrashReporter";

let enabled = true;
let enabledGeneration = 0;
let sessionId: string | undefined;
let sequence = 0;
let installed = false;
let scanTimer: ReturnType<typeof setTimeout> | undefined;
let currentRouteName: string | null = null;

export async function changeLocalCrashRecording(value: boolean) {
  enabledGeneration += 1;
  const previous = enabled;
  if (!value) enabled = false;
  try {
    if ((await getCrashReporter()?.setRecordingEnabledAsync(value)) === true) {
      enabled = value;
      return true;
    }
  } catch {
    // Restore the previous choice if the native preference could not be saved.
  }
  enabled = previous;
  return false;
}

const record = createCrashRecorder(
  (json: string | null, fatal) => {
    if (json === null) return;
    const native = getCrashReporter();
    if (fatal) {
      native?.writeCrashSync(json);
    } else {
      void native?.writeCrashAsync(json).catch(() => undefined);
    }
  },
  Date.now,
  () => enabled && getCrashReporter() !== null,
);

export function recordLocalCrash(
  kind: "js" | "render" | "rejection",
  error: unknown,
  fatal = false,
  componentStack?: string,
) {
  record(() => {
    const now = Date.now();
    sessionId ??= `${now}-${Math.random().toString(36).slice(2)}`;
    const variant: unknown = Constants.expoConfig?.extra?.appVariant;
    return formatCrashReport({
      reportId: `${sessionId}-${++sequence}`,
      kind,
      fatal,
      occurredAt: new Date(now).toISOString(),
      sessionId,
      app: {
        version: Application.nativeApplicationVersion,
        buildNumber: Application.nativeBuildVersion,
        variant: typeof variant === "string" ? variant : null,
        platform: Platform.OS,
        osVersion: String(Platform.Version),
        deviceModel: Platform.OS === "android" ? Platform.constants.Model : null,
      },
      error: {
        message: error instanceof Error ? error.message : String(error),
        ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
        ...(componentStack ? { componentStack } : {}),
      },
    });
  }, fatal);
}

export function installLocalCrashHandler() {
  if (!isForkLocalCrashBuild || Platform.OS !== "android" || installed) return;
  const utils: Parameters<typeof installErrorHandler>[0] | undefined = Reflect.get(
    globalThis,
    "ErrorUtils",
  );
  if (!utils) return;
  installErrorHandler(utils, (error, fatal) => recordLocalCrash("js", error, fatal ?? false));
  installed = true;
}

const scanExits = createLocalExitScanner(async () => {
  const native = getCrashReporter();
  if (!native) return;
  const generation = enabledGeneration;
  const nativeEnabled = await native.prepareExitScanAsync();
  if (generation === enabledGeneration) {
    enabled = nativeEnabled;
  }
  if (nativeEnabled && enabled) {
    await native.collectHistoricalExitInfosAsync();
  }
});

export function scanLocalExits(force = false): Promise<void> {
  clearTimeout(scanTimer);
  scanTimer = undefined;
  return scanExits.run(force);
}

export function scheduleLocalExitScan() {
  if (
    !isForkLocalCrashBuild ||
    Platform.OS !== "android" ||
    scanExits.started() ||
    scanTimer !== undefined
  ) {
    return;
  }
  scanTimer = setTimeout(() => void scanLocalExits(), 2500);
}

export function recordLocalBreadcrumb(
  event: string,
  data?: Record<string, string | number | boolean | null>,
) {
  if (!enabled) return;
  try {
    getCrashReporter()?.recordBreadcrumb?.(event, data ? JSON.stringify(data) : null);
  } catch {
    // Diagnostics must not interrupt navigation or lifecycle callbacks.
  }
}

export function recordLocalNavigationState(state: NavigationState | undefined) {
  if (!getCrashReporter()) return;
  const name = activeRouteName(state);
  if (name === currentRouteName) return;
  currentRouteName = name;
  recordLocalBreadcrumb("nav.route", { route: name });
}

export function startLocalCrashDiagnostics() {
  const native = getCrashReporter();
  if (!native) return;
  scheduleLocalExitScan();
  const heartbeat = () => {
    if (!enabled || AppState.currentState !== "active") return;
    try {
      native.recordHeartbeat?.(currentRouteName);
    } catch {
      // The native module can be unavailable during a React instance reload.
    }
  };
  let interval: ReturnType<typeof setInterval> | undefined;
  const update = (state: string) => {
    clearInterval(interval);
    recordLocalBreadcrumb("app_state", { state });
    if (state === "active") {
      heartbeat();
      interval = setInterval(heartbeat, 10_000);
    }
  };
  const subscription = AppState.addEventListener("change", update);
  update(AppState.currentState ?? "unknown");
  return () => {
    subscription.remove();
    clearInterval(interval);
    clearTimeout(scanTimer);
    scanTimer = undefined;
  };
}
