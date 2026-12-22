import Constants from "expo-constants";
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

interface CrashFile {
  readonly fileName: string;
  readonly json: string;
}

interface NativeCrashReporter {
  recordBreadcrumb?(event: string, dataJson: string | null): void;
  recordHeartbeat?(routeName: string | null): void;
  getPreviousSessionAsync?(): Promise<string | null>;
  writeCrashSync(json: string): boolean;
  writeCrashAsync(json: string): Promise<boolean>;
  prepareExitScanAsync(): Promise<boolean>;
  collectHistoricalExitInfosAsync(): Promise<number>;
  listCrashReportsAsync(): Promise<CrashFile[]>;
  isRecordingEnabledAsync(): Promise<boolean>;
  setRecordingEnabledAsync(enabled: boolean): Promise<boolean>;
  clearCrashReportsAsync(): Promise<number>;
}

export const isForkLocalCrashBuild = Constants.expoConfig?.extra?.forkLocalCrashReporting === true;

let cached: NativeCrashReporter | null | undefined;

export function getCrashReporter() {
  if (!isForkLocalCrashBuild || Platform.OS !== "android") return null;
  if (cached === undefined) {
    try {
      cached = requireOptionalNativeModule<NativeCrashReporter>("T3ForkCrashReporter");
    } catch {
      cached = null;
    }
  }
  return cached;
}
