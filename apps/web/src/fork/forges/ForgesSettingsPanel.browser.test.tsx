import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render.tsx";
import { forkRequest } from "../forkApiAccess";
import { ForgesSettingsPanel } from "./ForgesSettingsPanel";

const fixture = vi.hoisted(() => ({ locked: false }));
const environmentId = EnvironmentId.make("forge-settings-example");

vi.mock("../../components/settings/SettingsScopeContext", async (original) => ({
  ...(await original<typeof import("../../components/settings/SettingsScopeContext")>()),
  useSettingsScope: () => ({
    scope: { kind: "environment", environmentId },
    search: {},
    selectScope: vi.fn(),
  }),
}));
vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  useEnvironments: () => ({ environments: [{ environmentId, label: "Example host" }] }),
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentScope: () => true,
  useEnvironmentScopeDenied: () => false,
}));
vi.mock("../../state/managedPolicy", async (original) => ({
  ...(await original<typeof import("../../state/managedPolicy")>()),
  useManagedPolicy: () =>
    fixture.locked ? { organization: "Example", lockedSettings: ["providerInstances"] } : undefined,
}));
vi.mock("../forkApiAccess", async (original) => ({
  ...(await original<typeof import("../forkApiAccess")>()),
  forkRequest: vi.fn(),
}));
vi.mock("../useForkResource", async (original) => ({
  ...(await original<typeof import("../useForkResource")>()),
  useForkResource: () => ({
    data: {
      forges: fixture.locked
        ? [
            {
              forge: { id: "example", kind: "example", enabled: false },
              status: "disabled",
              error: null,
              adapterVersion: null,
              diagnostics: [],
              probe: {
                descriptor: null,
                capabilities: [],
                diagnostics: [],
                steps: [{ id: "initialize", status: "passed" }],
              },
            },
          ]
        : [],
      configError: null,
    },
    error: null,
    loading: false,
    refresh: () => Promise.resolve(),
  }),
}));

it("shows the probe before saving and requires a fresh probe after an edit", async () => {
  vi.mocked(forkRequest)
    .mockReset()
    .mockImplementation((_environmentId, path) =>
      Promise.resolve(
        path === "/forges/probe"
          ? {
              ok: true,
              adapterVersion: "1.0",
              descriptor: {
                label: "Example Forge",
                webAuthorities: ["forge.example.com"],
                sshAuthorities: [],
              },
              steps: [{ id: "initialize", status: "passed" }],
              capabilities: ["issues.read"],
              diagnostics: [],
            }
          : {},
      ),
    );
  await using _screen = await render(<ForgesSettingsPanel />);
  await page.getByRole("button", { name: "Add forge" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Instance ID" }).fill("demo");
  await dialog.getByRole("textbox", { name: "Executable path" }).fill("/opt/forge-adapter");
  await dialog.getByRole("button", { name: "Probe", exact: true }).click();
  await expect.element(dialog.getByText("Example Forge")).toBeVisible();
  await expect.element(dialog.getByText("Web: forge.example.com")).toBeVisible();
  expect(forkRequest).toHaveBeenCalledTimes(1);

  await dialog.getByRole("textbox", { name: "Arguments (JSON array)" }).fill('["--read-only"]');
  await expect
    .element(dialog.getByRole("button", { name: "Save", exact: true }))
    .not.toBeInTheDocument();
  await dialog.getByRole("button", { name: "Probe", exact: true }).click();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(forkRequest).toHaveBeenLastCalledWith(environmentId, "/forges/save", {
    method: "POST",
    body: {
      create: true,
      forge: {
        id: "demo",
        kind: "stdio",
        command: "/opt/forge-adapter",
        args: ["--read-only"],
        enabled: true,
      },
    },
  });
});

it("keeps existing diagnostics visible under a lock without offering Test", async () => {
  fixture.locked = true;
  vi.mocked(forkRequest).mockClear();
  try {
    await using _screen = await render(<ForgesSettingsPanel />);
    await expect
      .element(page.getByText("This environment's managed policy locks Forge configuration."))
      .toBeVisible();
    await page.getByRole("button", { name: "More actions for Example Forge" }).click();
    await expect
      .element(page.getByRole("menuitem", { name: "Test", exact: true }))
      .not.toBeInTheDocument();
    await page.getByRole("menuitem", { name: "Show details" }).click();
    await expect
      .element(page.getByText("Start adapter and negotiate protocol · Passed"))
      .toBeVisible();
    expect(forkRequest).not.toHaveBeenCalled();
  } finally {
    fixture.locked = false;
  }
});
