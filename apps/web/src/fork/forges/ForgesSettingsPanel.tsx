import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ForgeConfig,
  ForgeList,
  ForgeListing,
  ForgeProbeDetails,
  ForgeProbeResult,
} from "@t3tools/fork-client/forges/admin";
import { invalidatesForges } from "@t3tools/fork-client/sse";
import { CableIcon, EllipsisIcon, PlusIcon } from "lucide-react";
import { useId, useState } from "react";

import { EnvironmentRow } from "../../components/settings/EnvironmentRow";
import { SettingsPageContainer, SettingsSection } from "../../components/settings/settingsLayout";
import { useSettingsScope } from "../../components/settings/SettingsScopeContext";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../../components/ui/menu";
import { Switch } from "../../components/ui/switch";
import { useEnvironments } from "../../state/environments";
import { useManagedPolicy } from "../../state/managedPolicy";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../../state/session";
import { forkRequest } from "../forkApiAccess";
import { useForkResource } from "../useForkResource";
import { forgeErrorMessage, forgeName, prepareForge, SIMULATIONS } from "./settings";

const post = <T,>(environmentId: EnvironmentId, action: string, body: unknown) =>
  forkRequest<T>(environmentId, `/forges/${action}`, { method: "POST", body });

export function ForgesSettingsPanel() {
  const { scope, search, selectScope } = useSettingsScope();
  const { environments } = useEnvironments();
  const editableId =
    scope.kind === "environment" || scope.kind === "checkout" || scope.kind === "project"
      ? scope.environmentId
      : null;
  const ids =
    editableId !== null ? [editableId] : scope.kind === "unavailable" ? [] : scope.environmentIds;
  return (
    <SettingsPageContainer>
      {ids.map((environmentId) => (
        <EnvironmentForges
          key={environmentId}
          environmentId={environmentId}
          title={
            ids.length === 1
              ? "Forges"
              : (environments.find((item) => item.environmentId === environmentId)?.label ??
                environmentId)
          }
          editable={editableId !== null}
          select={() => selectScope({ ...search, machine: environmentId })}
        />
      ))}
    </SettingsPageContainer>
  );
}

function EnvironmentForges({
  environmentId,
  title,
  editable,
  select,
}: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly editable: boolean;
  readonly select: () => void;
}) {
  const permitted = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const denied = useEnvironmentScopeDenied(environmentId, AuthProvidersManageScope);
  const resource = useForkResource<ForgeList>(
    environmentId,
    permitted ? "/forges" : null,
    invalidatesForges,
  );
  const listing = permitted && resource.error?.status !== 403 ? resource.data : null;
  const policy = useManagedPolicy(environmentId);
  const locked = policy?.lockedSettings.includes("providerInstances") === true;
  const writable = editable && !locked && resource.error === null && listing?.configError === null;
  const [adding, setAdding] = useState(false);
  return (
    <SettingsSection
      title={title}
      id={editable ? "forges" : undefined}
      headerAction={
        editable ? (
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={!writable}
            onClick={() => setAdding(true)}
          >
            <PlusIcon /> Add forge
          </Button>
        ) : (
          <Button size="xs" variant="outline" onClick={select}>
            Edit on this environment
          </Button>
        )
      }
    >
      {locked ? (
        <Notice>This environment's managed policy locks Forge configuration.</Notice>
      ) : null}
      {denied ? <Notice>Your session does not have permission to manage forges.</Notice> : null}
      {resource.error ? <Notice>{forgeErrorMessage(resource.error)}</Notice> : null}
      {listing === null && resource.error === null && !denied ? <Notice>Loading…</Notice> : null}
      {listing?.configError ? (
        <Notice>The server could not read its Forge configuration.</Notice>
      ) : null}
      {listing?.forges.map((entry) => (
        <ForgeRow
          key={entry.forge.id}
          entry={entry}
          environmentId={environmentId}
          editable={writable}
          canTest={editable && !locked && resource.error === null}
          refresh={resource.refresh}
        />
      ))}
      {adding && writable ? (
        <ForgeDialog
          environmentId={environmentId}
          close={() => setAdding(false)}
          refresh={resource.refresh}
        />
      ) : null}
    </SettingsSection>
  );
}

function Notice({ children }: { readonly children: string }) {
  return <p className="px-3 py-2 text-sm text-muted-foreground sm:px-4">{children}</p>;
}

const STEP_NAMES = {
  initialize: "Start adapter and negotiate protocol",
  auth: "Verify sign-in",
  capabilities: "Read capabilities",
} as const;
const STEP_STATUS = { passed: "Passed", failed: "Failed", unchecked: "Not checked" } as const;

export function ForgeDiagnostics({ result }: { readonly result: ForgeProbeDetails }) {
  return (
    <div className="grid gap-2 text-xs">
      {result.descriptor ? (
        <div className="grid gap-0.5">
          <p className="font-medium">{result.descriptor.label}</p>
          <p className="break-words text-muted-foreground">
            Web: {result.descriptor.webAuthorities.join(", ")}
          </p>
          {result.descriptor.sshAuthorities.length ? (
            <p className="break-words text-muted-foreground">
              SSH: {result.descriptor.sshAuthorities.join(", ")}
            </p>
          ) : null}
        </div>
      ) : null}
      <ol aria-label="Connection check" className="grid gap-0.5">
        {result.steps.map((step) => (
          <li
            key={step.id}
            className={step.status === "failed" ? "text-destructive" : "text-muted-foreground"}
          >
            {STEP_NAMES[step.id]} · {STEP_STATUS[step.status]}
            {step.detail ? ` · ${step.detail}` : ""}
          </li>
        ))}
      </ol>
      {result.capabilities.length ? (
        <p className="break-words text-muted-foreground">
          Capabilities: {result.capabilities.join(", ")}
        </p>
      ) : null}
      {result.diagnostics.length ? (
        <pre className="max-h-32 overflow-auto whitespace-pre-wrap text-muted-foreground">
          {result.diagnostics.join("\n")}
        </pre>
      ) : null}
    </div>
  );
}

function ForgeRow({
  entry,
  environmentId,
  editable,
  canTest,
  refresh,
}: {
  readonly entry: ForgeListing;
  readonly environmentId: EnvironmentId;
  readonly editable: boolean;
  readonly canTest: boolean;
  readonly refresh: () => Promise<void>;
}) {
  const name = forgeName(entry);
  const [checking, setChecking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<ForgeProbeResult | null>(null);
  const [details, setDetails] = useState(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const result = entry.probe ?? tested;
  const simulation = entry.forge.enabled
    ? SIMULATIONS.find(([value]) => value === entry.simulation)?.[1]
    : undefined;
  const action = async (method: string, body: unknown) => {
    setChecking(method);
    setError(null);
    try {
      if (method === "test") {
        setTested(await post<ForgeProbeResult>(environmentId, method, body));
        setDetails(true);
      } else {
        await post(environmentId, method, body);
        if (method === "save") setTested(null);
      }
      await refresh();
      if (method === "remove") setRemoving(false);
    } catch (cause) {
      setError(forgeErrorMessage(cause));
    }
    setChecking(null);
  };
  return (
    <div className="border-t border-border/60 first:border-t-0">
      <EnvironmentRow
        icon={<CableIcon className="size-4" />}
        label={name}
        dimmed={!entry.forge.enabled}
        subtitle={
          checking === "test"
            ? "Checking…"
            : [entry.status, entry.adapterVersion, simulation].filter(Boolean).join(" · ")
        }
        below={
          error || entry.error ? (
            <p className="text-xs break-words text-destructive">{error ?? entry.error}</p>
          ) : null
        }
        detail={
          details && result ? (
            <div className="mt-2 border-t border-border/50 pt-2">
              <ForgeDiagnostics result={result} />
            </div>
          ) : null
        }
      >
        {editable ? (
          <Switch
            size="sm"
            checked={entry.forge.enabled}
            disabled={checking !== null}
            aria-label={`${entry.forge.enabled ? "Disable" : "Enable"} ${name}`}
            onCheckedChange={(enabled) =>
              void action("save", { forge: { ...entry.forge, enabled: Boolean(enabled) } })
            }
          />
        ) : null}
        {canTest || result ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={checking !== null}
                  aria-label={`More actions for ${name}`}
                />
              }
            >
              <EllipsisIcon className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="end">
              {result ? (
                <MenuItem onClick={() => setDetails(!details)}>
                  {details ? "Hide details" : "Show details"}
                </MenuItem>
              ) : null}
              {canTest ? (
                <MenuItem onClick={() => void action("test", { instanceId: entry.forge.id })}>
                  Test
                </MenuItem>
              ) : null}
              {editable && entry.forge.kind === "stdio" ? (
                <MenuItem onClick={() => setEditing(true)}>Edit…</MenuItem>
              ) : null}
              {editable && entry.forge.kind === "example" ? (
                <MenuSub>
                  <MenuSubTrigger>Simulate</MenuSubTrigger>
                  <MenuSubPopup>
                    <MenuRadioGroup
                      value={entry.simulation ?? "open"}
                      onValueChange={(state) => void action("simulate", { state })}
                    >
                      {SIMULATIONS.map(([state, label]) => (
                        <MenuRadioItem key={state} value={state}>
                          {label}
                        </MenuRadioItem>
                      ))}
                    </MenuRadioGroup>
                  </MenuSubPopup>
                </MenuSub>
              ) : null}
              {editable && entry.forge.kind === "stdio" ? (
                <MenuItem onClick={() => setRemoving(true)}>Remove…</MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
        ) : null}
      </EnvironmentRow>
      {editing && editable ? (
        <ForgeDialog
          environmentId={environmentId}
          entry={entry.forge}
          close={() => setEditing(false)}
          refresh={refresh}
        />
      ) : null}
      {removing && editable ? (
        <AlertDialog open onOpenChange={setRemoving}>
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {name}?</AlertDialogTitle>
              <AlertDialogDescription>
                This removes the adapter configuration from this environment.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
              <Button
                variant="destructive"
                disabled={checking !== null}
                onClick={() => void action("remove", { instanceId: entry.forge.id })}
              >
                Remove
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      ) : null}
    </div>
  );
}

function ForgeDialog({
  environmentId,
  entry,
  close,
  refresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly entry?: ForgeConfig;
  readonly close: () => void;
  readonly refresh: () => Promise<void>;
}) {
  const prefix = useId();
  const [id, setId] = useState(entry?.id ?? "");
  const [command, setCommand] = useState(entry?.kind === "stdio" ? entry.command : "");
  const [args, setArgs] = useState(JSON.stringify(entry?.kind === "stdio" ? entry.args : []));
  const [busy, setBusy] = useState(false);
  const [probe, setProbe] = useState<ForgeProbeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const edit = (set: (value: string) => void, value: string) => {
    set(value);
    setProbe(null);
    setError(null);
  };
  const submit = async (mode: "probe" | "save") => {
    const prepared = prepareForge(id.trim(), command, args, entry?.enabled ?? true);
    setError(null);
    if ("error" in prepared) {
      setError(prepared.error);
      return;
    }
    if (mode === "save" && probe?.ok !== true) return;
    setBusy(true);
    try {
      if (mode === "probe")
        setProbe(await post<ForgeProbeResult>(environmentId, "probe", prepared.forge));
      else {
        await post(environmentId, "save", { ...prepared, create: entry === undefined });
        await refresh();
        close();
      }
    } catch (cause) {
      if (mode === "probe") setProbe(null);
      setError(forgeErrorMessage(cause));
    }
    setBusy(false);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{entry ? "Edit forge" : "Add forge"}</DialogTitle>
          <DialogDescription>
            Choose a trusted adapter installed on this environment.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={prefix}
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submit(probe?.ok ? "save" : "probe");
            }}
          >
            <div className="grid gap-1">
              <Label htmlFor={`${prefix}-id`}>Instance ID</Label>
              <Input
                id={`${prefix}-id`}
                value={id}
                disabled={busy || entry !== undefined}
                required
                onChange={(event) => edit(setId, event.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor={`${prefix}-command`}>Executable path</Label>
              <Input
                id={`${prefix}-command`}
                value={command}
                disabled={busy}
                required
                onChange={(event) => edit(setCommand, event.target.value)}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor={`${prefix}-args`}>Arguments (JSON array)</Label>
              <Input
                id={`${prefix}-args`}
                value={args}
                disabled={busy}
                onChange={(event) => edit(setArgs, event.target.value)}
              />
            </div>
            {probe ? <ForgeDiagnostics result={probe} /> : null}
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>
            Cancel
          </Button>
          {probe?.ok ? (
            <Button variant="outline" disabled={busy} onClick={() => void submit("probe")}>
              Probe again
            </Button>
          ) : null}
          <Button type="submit" form={prefix} disabled={busy}>
            {busy ? "Working…" : probe?.ok ? "Save" : "Probe"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
