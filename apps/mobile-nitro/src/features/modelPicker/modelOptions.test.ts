import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { buildModelOptions, groupByProvider } from "./modelOptions.ts";

const makeConfig = (hiddenModels: ReadonlyArray<string>) =>
  ({
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        models: ["a", "b", "c"].map((slug) => ({ slug, name: slug, isCustom: false })),
      },
    ],
    settings: {
      providerInstances: {},
      projectSettingsOverrides: {},
      providerModelPreferences: { codex: { hiddenModels, modelOrder: [] } },
    },
  }) as unknown as ServerConfig;

const select = (model: string) => ({ instanceId: "codex", model }) as ModelSelection;
const keys = (options: ReturnType<typeof buildModelOptions>) => options.map((o) => o.key);

describe("buildModelOptions", () => {
  it("reuses one list across visible selections", () => {
    const config = makeConfig(["c"]);
    const first = buildModelOptions(config, select("a"), null);
    expect(buildModelOptions(config, select("b"), null)).toBe(first);
    expect(keys(first)).toEqual(["codex:a", "codex:b"]);
  });

  it("keeps a selected hidden model listed", () => {
    const config = makeConfig(["c"]);
    buildModelOptions(config, select("a"), null);
    expect(keys(buildModelOptions(config, select("c"), null))).toEqual([
      "codex:a",
      "codex:b",
      "codex:c",
    ]);
    expect(keys(buildModelOptions(config, select("b"), null))).toEqual(["codex:a", "codex:b"]);
  });

  it("preserves official ACP provider icon URLs on options and groups", () => {
    const iconUrl = "https://cdn.agentclientprotocol.com/registry/v1/latest/devin.svg";
    const config = {
      providers: [
        {
          instanceId: "acpRegistry_devin",
          driver: "acpRegistry",
          displayName: "Devin",
          iconUrl,
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [{ slug: "swe-2-flash", name: "SWE-2 Flash", isCustom: false }],
        },
        {
          instanceId: "codex",
          driver: "codex",
          displayName: "Codex",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [{ slug: "gpt", name: "GPT", isCustom: false }],
        },
      ],
      settings: {
        providerInstances: {
          acpRegistry_devin: { enabled: true, driver: "acpRegistry" },
        },
        projectSettingsOverrides: {},
        providerModelPreferences: {},
      },
    } as unknown as ServerConfig;

    const options = buildModelOptions(config, null, null);
    expect(options.map((o) => [o.providerKey, o.providerIconUrl])).toEqual([
      ["acpRegistry_devin", iconUrl],
      ["codex", null],
    ]);

    const groups = groupByProvider(options);
    expect(groups.map((g) => [g.providerKey, g.providerIconUrl])).toEqual([
      ["acpRegistry_devin", iconUrl],
      ["codex", null],
    ]);
  });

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
    expect(options[0]?.providerIconUrl).toBe("fork-icon:deepseek");
    expect(groupByProvider(options)[0]?.providerIconUrl).toBe("fork-icon:deepseek");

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
    expect(nextOptions[0]?.providerIconUrl).toBeNull();
    expect(groupByProvider(nextOptions)[0]?.providerIconUrl).toBeNull();
    expect(buildModelOptions(config, null, null)).toBe(options);
  });
});
