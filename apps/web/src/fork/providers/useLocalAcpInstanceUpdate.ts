import { withProviderConfig } from "@t3tools/client-runtime/provider-instance-settings";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import { localAcpIconConfig } from "@t3tools/fork-client/local-acp-icons";
import { useStableCallback } from "../../hooks/useStableCallback";

function withoutNonLocalAcpIcon(instance: ProviderInstanceConfig): ProviderInstanceConfig {
  const config = instance.config;
  if (
    config === null ||
    typeof config !== "object" ||
    Array.isArray(config) ||
    !Object.hasOwn(config, "forkLocalAcpIcon")
  ) {
    return instance;
  }
  const record = config as Readonly<Record<string, unknown>>;
  if (record.source === "local") return instance;
  const { forkLocalAcpIcon: _removedLocalIcon, ...withoutLocalIcon } = record;
  return withProviderConfig(
    instance,
    Object.keys(withoutLocalIcon).length > 0 ? withoutLocalIcon : undefined,
  );
}

export function useLocalAcpInstanceUpdate(
  scope: string,
  instance: ProviderInstanceConfig,
  onUpdate: (next: ProviderInstanceConfig) => Promise<boolean>,
) {
  const readCurrent = useStableCallback(() => ({ scope, instance, onUpdate }));

  return {
    update: (next: ProviderInstanceConfig) => {
      const current = readCurrent();
      if (current.scope !== scope) return Promise.resolve(false);
      if (localAcpIconConfig(instance) === null) return onUpdate(next);
      return onUpdate(withoutNonLocalAcpIcon(next));
    },
    updateConfig: (
      update: (config: Readonly<Record<string, unknown>>) => Record<string, unknown>,
    ) => {
      const current = readCurrent();
      if (current.scope !== scope) return Promise.resolve(false);
      const config = localAcpIconConfig(current.instance);
      if (config === null) return Promise.resolve(false);
      const nextConfig = update(config);
      if (Object.is(nextConfig, config)) return Promise.resolve(false);
      return current.onUpdate(
        withProviderConfig(
          current.instance,
          Object.keys(nextConfig).length > 0 ? nextConfig : undefined,
        ),
      );
    },
  };
}
