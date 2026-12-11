import type { ForgeClientDescriptor } from "./index.ts";

export type ForgeConfig =
  | { readonly id: "example"; readonly kind: "example"; readonly enabled: boolean }
  | {
      readonly id: string;
      readonly kind: "stdio";
      readonly enabled: boolean;
      readonly command: string;
      readonly args: ReadonlyArray<string>;
    };

export interface ForgeCheckStep {
  readonly id: "initialize" | "auth" | "capabilities";
  readonly status: "passed" | "failed" | "unchecked";
  readonly detail?: string;
}

export interface ForgeProbeDetails {
  readonly descriptor: ForgeClientDescriptor | null;
  readonly capabilities: ReadonlyArray<string>;
  readonly steps: ReadonlyArray<ForgeCheckStep>;
  readonly diagnostics: ReadonlyArray<string>;
}

export type ForgeProbeResult = ForgeProbeDetails &
  (
    | { readonly ok: true; readonly adapterVersion: string }
    | { readonly ok: false; readonly code: string }
  );

export interface ForgeListing {
  readonly forge: ForgeConfig;
  readonly status: string;
  readonly error: string | null;
  readonly adapterVersion: string | null;
  readonly diagnostics: ReadonlyArray<string>;
  readonly probe?: ForgeProbeDetails | null;
  readonly simulation?: string | null;
}

export interface ForgeList {
  readonly forges: ReadonlyArray<ForgeListing>;
  readonly configError: string | null;
}
