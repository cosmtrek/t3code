import { localAcpIconConfig } from "@t3tools/fork-client/local-acp-icons";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import { useRef } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";

type Update = (instance: ProviderInstanceConfig) => ProviderInstanceConfig;

function withChanges<T extends object>(latest: T, before: T, after: T): T {
  const next = { ...latest };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof T>) {
    if (
      Object.is(before[key], after[key]) &&
      Object.hasOwn(before, key) === Object.hasOwn(after, key)
    ) {
      continue;
    }
    if (Object.hasOwn(after, key)) next[key] = after[key];
    else delete next[key];
  }
  return next;
}

export function useLocalAcpInstanceUpdate(
  scope: string,
  instance: ProviderInstanceConfig,
  onUpdate: (next: ProviderInstanceConfig) => Promise<boolean>,
) {
  const current = useRef({
    scope,
    instance,
    onUpdate,
    saved: undefined as ProviderInstanceConfig | undefined,
    pending: new Set<Update>(),
  });
  const currentWrite = useStableCallback(() => {
    if (current.current.scope !== scope) {
      current.current = { scope, instance, onUpdate, saved: undefined, pending: new Set() };
    } else {
      if (current.current.instance !== instance) current.current.saved = undefined;
      current.current.instance = instance;
      current.current.onUpdate = onUpdate;
    }
    return current.current;
  });

  const save = async (apply: Update) => {
    const source = currentWrite();
    const latest = [...source.pending].reduce(
      (instance, update) => update(instance),
      source.saved ?? source.instance,
    );
    const next = apply(latest);
    if (next === latest) return false;
    source.pending.add(apply);
    try {
      const saved = await source.onUpdate(next);
      if (saved && currentWrite() === source) source.saved = apply(source.saved ?? source.instance);
      return saved;
    } finally {
      source.pending.delete(apply);
    }
  };

  return {
    update: (next: ProviderInstanceConfig) => {
      const before = localAcpIconConfig(instance);
      if (before === null) return onUpdate(next);
      return save((latest) => {
        const updated = withChanges(latest, instance, next);
        if (Object.is(next.config, instance.config)) return updated;
        const config = next.config;
        if (config === null || typeof config !== "object" || Array.isArray(config)) {
          return updated;
        }
        const latestConfig = latest.config;
        const mergedConfig = withChanges(
          latestConfig !== null && typeof latestConfig === "object"
            ? (latestConfig as Readonly<Record<string, unknown>>)
            : {},
          before,
          config as Readonly<Record<string, unknown>>,
        );
        if (mergedConfig.source !== "local" && Object.hasOwn(mergedConfig, "forkLocalAcpIcon")) {
          const { forkLocalAcpIcon: _removedLocalIcon, ...withoutLocalIcon } = mergedConfig;
          return { ...updated, config: withoutLocalIcon };
        }
        return {
          ...updated,
          config: mergedConfig,
        };
      });
    },
    updateConfig: (
      update: (config: Readonly<Record<string, unknown>>) => Record<string, unknown>,
    ) =>
      save((latest) => {
        const config = localAcpIconConfig(latest);
        return config === null ? latest : { ...latest, config: update(config) };
      }),
  };
}
