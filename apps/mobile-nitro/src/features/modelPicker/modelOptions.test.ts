import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerConfig,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { buildModelOptions, groupByProvider } from "./modelOptions.ts";

it("refreshes the model and group icons without a provider snapshot change", () => {
  const instanceId = ProviderInstanceId.make("local_acp");
  const driver = ProviderDriverKind.make("acpRegistry");
  const providers: ServerConfig["providers"] = [
    {
      instanceId,
      driver,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      checkedAt: "2026-01-01T00:00:00.000Z",
      slashCommands: [],
      skills: [],
      auth: { status: "authenticated" },
      models: [{ slug: "test", name: "Test", isCustom: false, capabilities: null }],
    },
  ];
  const config = {
    providers,
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver, config: { source: "local", commandPath: "dsh" } },
      },
    },
  } as ServerConfig;
  const options = buildModelOptions(config, null, null);
  expect(options[0]?.iconUrl).toBe("fork-icon:deepseek");
  expect(groupByProvider(options)[0]?.iconUrl).toBe("fork-icon:deepseek");

  const changed = {
    ...config,
    settings: {
      ...config.settings,
      providerInstances: {
        [instanceId]: {
          driver,
          config: { source: "local", commandPath: "dsh", forkLocalAcpIcon: { kind: "none" } },
        },
      },
    },
  };
  const nextOptions = buildModelOptions(changed, null, null);
  expect(nextOptions).toHaveLength(1);
  expect(nextOptions[0]?.providerKey).toBe(instanceId);
  expect(nextOptions[0]?.iconUrl).toBeUndefined();
  expect(groupByProvider(nextOptions)[0]?.iconUrl).toBeUndefined();
  expect(buildModelOptions(config, null, null)).toBe(options);
});
