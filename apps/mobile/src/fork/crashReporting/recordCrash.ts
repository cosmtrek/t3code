import * as Application from "expo-application";
import Constants from "expo-constants";
import { Platform } from "react-native";

import { createCrashRecorder, installErrorHandler } from "./errorHandler";
import { formatCrashReport } from "./formatCrashReport";
import { getCrashReporter, isForkLocalCrashBuild } from "./nativeCrashReporter";

let enabled = true;
let enabledGeneration = 0;
let sessionId: string | undefined;
let sequence = 0;
let installed = false;
let scanTimer: ReturnType<typeof setTimeout> | undefined;
let exitScan: Promise<void> | undefined;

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

export function scanLocalExits(): Promise<void> {
  if (scanTimer !== undefined) {
    clearTimeout(scanTimer);
    scanTimer = undefined;
  }
  exitScan ??= Promise.resolve()
    .then(async () => {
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
    })
    .catch(() => undefined);
  return exitScan;
}

export function scheduleLocalExitScan() {
  if (!isForkLocalCrashBuild || Platform.OS !== "android" || exitScan || scanTimer !== undefined) {
    return;
  }
  scanTimer = setTimeout(() => void scanLocalExits(), 2500);
}
