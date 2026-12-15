import {
  LOCAL_ACP_ICON_PRESETS,
  autoLocalAcpIconPreset,
  parseForkLocalAcpIconToken,
  type ForkLocalAcpIconConfig,
} from "@t3tools/fork-client/local-acp-icons";
import { ImageIcon, UploadIcon } from "lucide-react";
import { type DragEvent, useLayoutEffect, useRef, useState } from "react";

import { AcpRegistryAgentIcon } from "../../components/settings/AcpRegistryIcon";
import { SettingResetButton, SettingsRow } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { Spinner } from "../../components/ui/spinner";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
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

function DefaultAcpGlyph(props: { readonly className: string }) {
  return (
    <AcpRegistryAgentIcon
      className={cn("rounded-none bg-transparent text-foreground/80", props.className)}
      fallbackClassName="size-full"
      icon={null}
    />
  );
}

function CurrentIconMark(props: { readonly iconUrl: string | null; readonly className: string }) {
  return props.iconUrl === null ? (
    <DefaultAcpGlyph className={props.className} />
  ) : (
    <LocalAcpIcon key={props.iconUrl} url={props.iconUrl} className={props.className} />
  );
}

export function LocalAcpIconPicker(props: {
  readonly config: Readonly<Record<string, unknown>>;
  readonly iconUrl: string | null;
  readonly disabled?: boolean | undefined;
  readonly picker: ReturnType<typeof useLocalAcpIconPicker>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [isDropTarget, setIsDropTarget] = useState(false);
  const autoPreset = autoLocalAcpIconPreset(props.config.commandPath);
  const preset = parseForkLocalAcpIconToken(props.iconUrl);
  const configured = props.config.forkLocalAcpIcon;
  const hasExplicitIcon = Object.hasOwn(props.config, "forkLocalAcpIcon");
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
  const value = !hasExplicitIcon
    ? "auto"
    : (preset?.id ?? (custom ? "custom" : isDefault ? "default" : "unavailable"));
  const description =
    value === "auto"
      ? `Automatic (${autoPreset?.label ?? "Default"})`
      : value === "default"
        ? "Default ACP icon"
        : value === "custom"
          ? "Custom image"
          : value === "unavailable"
            ? "Unavailable (Default)"
            : (preset?.label ?? "Default ACP icon");
  const statusNode = props.picker.isUploadingIcon ? (
    <LocalAcpIconProcessing />
  ) : props.picker.error ? (
    <span role="alert" className="text-destructive">
      {props.picker.error}
    </span>
  ) : undefined;
  const activeTile = value === "auto" ? (autoPreset?.id ?? "default") : value;
  const gridColsClassName = LOCAL_ACP_ICON_PRESETS.length >= 2 ? "grid-cols-3" : "grid-cols-2";
  const selectPreset = (icon: ForkLocalAcpIconConfig | undefined) => {
    props.picker.select(icon);
    setOpen(false);
  };
  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDropTarget(false);
    if (props.disabled) return;
    const file = event.dataTransfer.files[0];
    if (file !== undefined) void props.picker.upload(file);
  };

  return (
    <SettingsRow
      title="Instance icon"
      description={description}
      resetAction={
        hasExplicitIcon || props.picker.isUploadingIcon ? (
          <SettingResetButton
            ariaLabel="Reset icon to automatic"
            tooltip="Reset to automatic"
            disabled={props.disabled ?? false}
            onClick={() => props.picker.select(undefined)}
          />
        ) : null
      }
      status={statusNode}
      control={
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            type="file"
            accept={CUSTOM_ICON_ACCEPT}
            aria-label="Upload instance icon"
            className="sr-only"
            disabled={props.disabled}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file !== undefined) void props.picker.upload(file);
            }}
          />
          <Popover
            open={open}
            onOpenChange={(nextOpen) => {
              setOpen(nextOpen);
              if (!nextOpen) setIsDropTarget(false);
            }}
          >
            <PopoverTrigger
              render={
                <Button type="button" size="sm" variant="outline" disabled={props.disabled}>
                  <CurrentIconMark iconUrl={props.iconUrl} className="size-4" />
                  Choose icon
                </Button>
              }
            />
            <PopoverPopup side="bottom" align="end" sideOffset={6} width="md" padding="compact">
              <div className="grid w-full min-w-0 gap-3 py-1">
                <div className="grid min-w-0 gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Preset icons
                    </span>
                    {hasExplicitIcon ? (
                      <button
                        type="button"
                        className="shrink-0 cursor-pointer rounded text-2xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        onClick={() => selectPreset(undefined)}
                      >
                        Reset
                      </button>
                    ) : null}
                  </div>
                  <div
                    className={cn("grid gap-2", gridColsClassName)}
                    role="group"
                    aria-label="Preset icons"
                  >
                    <button
                      type="button"
                      aria-label={autoPreset === null ? "Default (Auto)" : "Default ACP"}
                      aria-pressed={activeTile === "default"}
                      className={cn(
                        "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border px-2 py-2.5 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        activeTile === "default"
                          ? "border-ring bg-accent/20 text-foreground"
                          : "border-border/70 bg-background/60 text-foreground hover:bg-muted/50",
                      )}
                      onClick={() =>
                        selectPreset(autoPreset === null ? undefined : { kind: "none" })
                      }
                    >
                      <DefaultAcpGlyph className="size-5" />
                      <span className="mt-0.5 text-xs font-medium leading-tight">Default</span>
                      <span className="text-2xs leading-tight text-muted-foreground">
                        {autoPreset === null ? "Auto" : "ACP"}
                      </span>
                    </button>
                    {LOCAL_ACP_ICON_PRESETS.map(({ id, label }) => {
                      const isDetected = autoPreset?.id === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          aria-label={isDetected ? `${label} (Auto)` : `${label} Official`}
                          aria-pressed={activeTile === id}
                          className={cn(
                            "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border px-2 py-2.5 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            activeTile === id
                              ? "border-ring bg-accent/20 text-foreground"
                              : "border-border/70 bg-background/60 text-foreground hover:bg-muted/50",
                          )}
                          onClick={() =>
                            selectPreset(isDetected ? undefined : { kind: "preset", presetId: id })
                          }
                        >
                          <LocalAcpIcon url={`fork-icon:${id}`} className="size-5" />
                          <span className="mt-0.5 text-xs font-medium leading-tight">{label}</span>
                          <span className="text-2xs leading-tight text-muted-foreground">
                            {isDetected ? "Auto" : "Official"}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center gap-2.5" aria-hidden="true">
                  <div className="h-px flex-1 bg-border" />
                  <span className="text-2xs uppercase tracking-wider text-muted-foreground">
                    or upload a file
                  </span>
                  <div className="h-px flex-1 bg-border" />
                </div>

                <div
                  className={cn(
                    "flex min-w-0 items-center justify-between gap-2 rounded-xl border border-dashed px-2.5 py-2.5 transition-colors",
                    isDropTarget ? "border-ring bg-accent/20" : "border-border/80 bg-muted/20",
                  )}
                  onDragEnter={(event) => {
                    event.preventDefault();
                    setIsDropTarget(true);
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setIsDropTarget(true);
                  }}
                  onDragLeave={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                    setIsDropTarget(false);
                  }}
                  onDrop={handleDrop}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border/70 bg-card">
                      {custom && props.iconUrl !== null ? (
                        <LocalAcpIcon key={props.iconUrl} url={props.iconUrl} className="size-4" />
                      ) : (
                        <ImageIcon aria-hidden="true" className="size-4 text-muted-foreground" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-foreground">Custom image</p>
                      <p className="truncate text-2xs text-muted-foreground">PNG, SVG, WebP</p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={props.disabled || props.picker.isUploadingIcon}
                    onClick={() => inputRef.current?.click()}
                  >
                    <UploadIcon />
                    Choose file
                  </Button>
                </div>

                {props.picker.isUploadingIcon ? (
                  <div className="text-xs text-muted-foreground">
                    <LocalAcpIconProcessing />
                  </div>
                ) : null}
                {props.picker.error ? (
                  <p role="alert" className="text-xs text-destructive">
                    {props.picker.error}
                  </p>
                ) : null}
              </div>
            </PopoverPopup>
          </Popover>
        </div>
      }
    />
  );
}
