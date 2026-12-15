import {
  LOCAL_ACP_ICON_PRESETS,
  autoLocalAcpIconPreset,
  parseForkLocalAcpIconToken,
  type ForkLocalAcpIconConfig,
} from "@t3tools/fork-client/local-acp-icons";
import { useLayoutEffect, useRef, useState } from "react";

import { AcpRegistryAgentIcon } from "../../components/settings/AcpRegistryIcon";
import { SettingsRow } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { useStableCallback } from "../../hooks/useStableCallback";
import { Spinner } from "../../components/ui/spinner";
import { LocalAcpIcon } from "./LocalAcpIcon";
import { CUSTOM_ICON_ACCEPT, normalizeCustomIcon } from "./normalizeCustomIcon";

export function configWithLocalAcpIcon(
  config: Readonly<Record<string, unknown>>,
  icon: ForkLocalAcpIconConfig | undefined,
): Record<string, unknown> {
  const { forkLocalAcpIcon: _icon, ...rest } = config;
  return icon === undefined ? rest : { ...rest, forkLocalAcpIcon: icon };
}

export function useLocalAcpIconPicker(
  scope: string | null,
  onChange: (icon: ForkLocalAcpIconConfig | undefined) => void,
) {
  const uploadSeqRef = useRef(0);
  const change = useStableCallback(onChange);
  const activeScope = useRef(scope);
  const [pending, setPending] = useState<{ scope: string } | null>(null);
  const [error, setError] = useState<{ scope: string; message: string } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds the outstanding image decode to the mounted instance or dialog source
  useLayoutEffect(() => {
    activeScope.current = scope;
    return () => {
      uploadSeqRef.current++;
      activeScope.current = null;
    };
  }, [scope]);

  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setPending(null);
    setError(null);
  }
  const activePending = pending !== null && pending.scope === scope;
  const cancel = () => {
    uploadSeqRef.current++;
    setPending(null);
    setError(null);
  };
  return {
    isUploadingIcon: activePending,
    error: error?.scope === scope ? error.message : null,
    cancel,
    select: (icon: ForkLocalAcpIconConfig | undefined) => {
      cancel();
      change(icon);
    },
    upload: async (file: File) => {
      if (scope === null || activeScope.current !== scope) return;
      const seq = ++uploadSeqRef.current;
      setError(null);
      setPending({ scope });
      try {
        const dataUrl = await normalizeCustomIcon(file);
        if (seq === uploadSeqRef.current) change({ kind: "custom", dataUrl });
      } catch (cause) {
        if (seq === uploadSeqRef.current) {
          setError({
            scope,
            message: cause instanceof Error ? cause.message : "The image could not be processed.",
          });
        }
      } finally {
        if (seq === uploadSeqRef.current) setPending(null);
      }
    },
  };
}

export function LocalAcpIconProcessing() {
  return (
    <span role="status" className="inline-flex items-center gap-1.5">
      <Spinner aria-hidden="true" />
      Processing icon…
    </span>
  );
}

export function LocalAcpIconPicker(props: {
  readonly config: Readonly<Record<string, unknown>>;
  readonly iconUrl: string | null;
  readonly disabled?: boolean | undefined;
  readonly picker: ReturnType<typeof useLocalAcpIconPicker>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const autoPreset = autoLocalAcpIconPreset(props.config.commandPath);
  const preset = parseForkLocalAcpIconToken(props.iconUrl);
  const configured = props.config.forkLocalAcpIcon;
  const custom =
    configured !== null &&
    typeof configured === "object" &&
    "kind" in configured &&
    configured.kind === "custom";
  const isDefault =
    configured !== null &&
    typeof configured === "object" &&
    "kind" in configured &&
    configured.kind === "none";
  const value = !Object.hasOwn(props.config, "forkLocalAcpIcon")
    ? "auto"
    : (preset?.id ?? (custom ? "custom" : isDefault ? "default" : "unavailable"));
  const autoLabel = `Auto (${autoPreset?.label ?? "Default"})`;
  const selectedLabel =
    value === "auto"
      ? autoLabel
      : value === "default"
        ? "Default"
        : value === "custom"
          ? "Custom image"
          : value === "unavailable"
            ? "Unavailable (Default)"
            : (preset?.label ?? "Default");
  const statusNode = props.picker.isUploadingIcon ? (
    <LocalAcpIconProcessing />
  ) : props.picker.error ? (
    <span role="alert" className="text-destructive">
      {props.picker.error}
    </span>
  ) : undefined;
  return (
    <SettingsRow
      title="Instance icon"
      description="Official preset or custom PNG/SVG image."
      status={statusNode}
      control={
        <div className="flex w-full max-w-full flex-col gap-2 @min-[32rem]/settings-row:w-56">
          <div className="flex w-full items-center gap-2">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border/70 bg-card">
              {props.iconUrl === null ? (
                <AcpRegistryAgentIcon
                  className="size-4 rounded-none bg-transparent text-foreground/80"
                  fallbackClassName="size-full"
                  icon={null}
                />
              ) : (
                <LocalAcpIcon key={props.iconUrl} url={props.iconUrl} className="size-4" />
              )}
            </span>
            <Select
              value={value}
              disabled={props.disabled}
              onValueChange={(selection) => {
                if (typeof selection !== "string") return;
                if (selection === "auto") props.picker.select(undefined);
                else if (selection === "default") props.picker.select({ kind: "none" });
                else if (selection === "custom" || selection === "unavailable") return;
                else props.picker.select({ kind: "preset", presetId: selection });
              }}
            >
              <SelectTrigger size="sm" className="min-w-0 flex-1" aria-label="Instance icon">
                <SelectValue>{selectedLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                <SelectItem value="auto">{autoLabel}</SelectItem>
                <SelectItem value="default">Default</SelectItem>
                {value === "unavailable" ? (
                  <SelectItem value="unavailable" disabled>
                    Unavailable (Default)
                  </SelectItem>
                ) : null}
                {LOCAL_ACP_ICON_PRESETS.map(({ id, label }) => (
                  <SelectItem key={id} value={id}>
                    {label}
                  </SelectItem>
                ))}
                {custom ? (
                  <SelectItem value="custom" disabled>
                    Custom image
                  </SelectItem>
                ) : null}
              </SelectPopup>
            </Select>
          </div>
          <input
            ref={inputRef}
            type="file"
            accept={CUSTOM_ICON_ACCEPT}
            aria-label="Upload instance icon"
            hidden
            disabled={props.disabled}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file !== undefined) void props.picker.upload(file);
            }}
          />
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={props.disabled}
              onClick={() => inputRef.current?.click()}
            >
              {custom ? "Replace image" : "Upload image"}
            </Button>
            {custom || props.picker.isUploadingIcon ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={props.disabled}
                onClick={() => props.picker.select(undefined)}
              >
                Remove
              </Button>
            ) : null}
          </div>
        </div>
      }
    />
  );
}
