import { Atom } from "effect/reactivity";
import { projectForkLocalAcpConfig } from "@t3tools/fork-client/local-acp-icons";
import { createServerEnvironmentAtoms } from "@t3tools/client-runtime/state/server";
import {
  createOutdatedServerDescriptionCommand,
  createOutdatedServerUpdateCommand,
} from "@t3tools/client-runtime/state/outdatedServerUpdate";
import { createEnvironmentServerConfigsAtom } from "@t3tools/client-runtime/state/shell";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSession } from "./session";

const rawServerEnvironment = createServerEnvironmentAtoms(connectionAtomRuntime, {
  initialConfigValueAtom: environmentSession.initialConfigValueAtom,
  omitKeybindings: true,
  sparseSettings: true,
  usageLimitSources: true,
  hostPressure: true,
  usageLimitsCommand: true,
  providerCatalogsOnDemand: true,
  providerCatalogDigests: true,
  providerStatusDeltas: true,
  modelCapabilityProfiles: true,
  omitRefreshedProviders: true,
});

const configValueAtom = Atom.family(
  (environmentId: Parameters<typeof rawServerEnvironment.configValueAtom>[0]) =>
    Atom.make((get) => {
      const config = get(rawServerEnvironment.configValueAtom(environmentId));
      return config === null ? null : projectForkLocalAcpConfig(config);
    }),
);

export const serverEnvironment = {
  ...rawServerEnvironment,
  configValueAtom,
  providersValueAtom: Atom.family(
    (environmentId: Parameters<typeof rawServerEnvironment.providersValueAtom>[0]) =>
      Atom.make((get) => get(configValueAtom(environmentId))?.providers ?? null),
  ),
};

export const describeOutdatedServer = createOutdatedServerDescriptionCommand(connectionAtomRuntime);
export const updateOutdatedServer = createOutdatedServerUpdateCommand(connectionAtomRuntime);
export const environmentServerConfigsAtom = createEnvironmentServerConfigsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});
