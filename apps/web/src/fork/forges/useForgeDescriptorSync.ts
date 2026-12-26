import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  clearForgeDescriptors,
  updateForgeDescriptors,
} from "@t3tools/client-runtime/source-control-clients";
import { makeForgeDescriptorSync, reconcileForgeWatches } from "@t3tools/fork-client/forges/sync";
import { useEffect, useRef } from "react";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { forkRequest } from "../forkApiAccess";
import { subscribeToForkEvents } from "../useForkResource";

const watch = makeForgeDescriptorSync<EnvironmentId>({
  read: (environmentId, signal) => forkRequest(environmentId, "/forges/descriptors", { signal }),
  subscribe: subscribeToForkEvents,
  update: updateForgeDescriptors,
  clear: clearForgeDescriptors,
});

export function useForgeDescriptorSync() {
  const { environments } = useEnvironments();
  const permitted = useEnvironmentsWithScope(environments, AuthOrchestrationReadScope);
  const connectedKey = environments
    .filter(
      ({ environmentId, connection }) =>
        connection.phase === "connected" && permitted.has(environmentId),
    )
    .map(({ environmentId }) => environmentId)
    .sort()
    .join("\n");
  const active = useRef(new Map<EnvironmentId, () => void>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates subscriptions when environment connections or read permissions change
  useEffect(() => {
    const connected = connectedKey === "" ? [] : (connectedKey.split("\n") as EnvironmentId[]);
    reconcileForgeWatches(active.current, connected, watch);
  }, [connectedKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases descriptor scopes when the owning sidebar unmounts
  useEffect(() => {
    const subscriptions = active.current;
    return () => reconcileForgeWatches(subscriptions, [], watch);
  }, []);
}
