import { useRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { rebaseProviderInstance } from "@t3tools/client-runtime/provider-instance-saves";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { resolveForkLocalAcpIconUrl } from "@t3tools/fork-client/local-acp-icons";
import { act, render, type Screen } from "../../../test/render";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  configWithLocalAcpIcon,
  LocalAcpIconPicker,
  useLocalAcpIconPicker,
} from "./LocalAcpIconPicker";

import { useLocalAcpInstanceUpdate } from "./useLocalAcpInstanceUpdate";

const driver = ProviderDriverKind.make("acpRegistry");
function Fixture(props: { readonly scope: string | null }) {
  const [config, setConfig] = useState<Readonly<Record<string, unknown>>>({
    source: "local",
    commandPath: "dsh",
  });
  const picker = useLocalAcpIconPicker(props.scope, (choice) => {
    setConfig((current) => configWithLocalAcpIcon(current, choice));
  });
  return (
    <>
      <button
        type="button"
        onClick={() => setConfig((current) => ({ ...current, commandPath: "new-dsh" }))}
      >
        Change command
      </button>
      <LocalAcpIconPicker
        config={config}
        iconUrl={resolveForkLocalAcpIconUrl({ driver, config })}
        picker={picker}
      />
      <output>{JSON.stringify(config)}</output>
    </>
  );
}

const trigger = (screen: Screen) => screen.getByRole("button", { name: /Choose icon/i });
const currentConfig = (screen: Screen): Record<string, unknown> =>
  JSON.parse(screen.container.querySelector("output")!.textContent!);

async function choose(screen: Screen, name: RegExp) {
  await trigger(screen).click();
  await page.getByRole("button", { name }).click();
}

function upload(screen: Screen, file: File) {
  return act(() => {
    const input = screen.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(input.value).toBe("");
  });
}

async function makeImage(color: string): Promise<File> {
  const canvas = new OffscreenCanvas(8, 8);
  const context = canvas.getContext("2d")!;
  context.fillStyle = color;
  context.fillRect(0, 0, 8, 8);
  return new File([await canvas.convertToBlob()], "logo.png", { type: "image/png" });
}

it("selects Default, clears back to Auto on detected preset, pins preset for custom command, uploads, and resets", async () => {
  await using screen = await render(<Fixture scope="local-acp" />);
  await expect.element(screen.getByText("Automatic (DeepSeek)")).toBeVisible();
  await choose(screen, /^Default ACP$/);
  expect(currentConfig(screen).forkLocalAcpIcon).toEqual({ kind: "none" });
  await choose(screen, /^DeepSeek \(Auto\)$/);
  expect(currentConfig(screen)).not.toHaveProperty("forkLocalAcpIcon");
  await screen.getByRole("button", { name: "Change command" }).click();
  await choose(screen, /^DeepSeek Official$/);
  expect(currentConfig(screen).forkLocalAcpIcon).toEqual({ kind: "preset", presetId: "deepseek" });
  await upload(screen, await makeImage("red"));
  await expect
    .poll(() => currentConfig(screen).forkLocalAcpIcon)
    .toEqual({
      kind: "custom",
      dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
    });
  await screen.getByRole("button", { name: "Reset icon to automatic" }).click();
  expect(currentConfig(screen)).not.toHaveProperty("forkLocalAcpIcon");
  await expect.element(screen.getByText("Automatic (Default)")).toBeVisible();
});

it("discards out-of-order uploads, keeps later config edits, and cancels on source changes", async () => {
  await using screen = await render(<Fixture scope="local-acp" />);
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const switched = Promise.withResolvers<void>();
  const nativeDecode = HTMLImageElement.prototype.decode;
  using decode = vi.spyOn(HTMLImageElement.prototype, "decode");
  for (const gate of [first, second, switched]) {
    decode.mockImplementationOnce(function (this: HTMLImageElement) {
      return gate.promise.then(() => nativeDecode.call(this));
    });
  }
  using revoke = vi.spyOn(URL, "revokeObjectURL");
  await upload(screen, await makeImage("red"));
  await upload(screen, await makeImage("blue"));
  await screen.getByRole("button", { name: "Change command" }).click();
  first.resolve();
  await expect.poll(() => revoke.mock.calls.length).toBe(1);
  expect(currentConfig(screen)).not.toHaveProperty("forkLocalAcpIcon");
  second.resolve();
  await expect
    .poll(() => currentConfig(screen))
    .toMatchObject({
      commandPath: "new-dsh",
      forkLocalAcpIcon: {
        kind: "custom",
        dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
      },
    });
  const selected = currentConfig(screen).forkLocalAcpIcon;
  await upload(screen, await makeImage("green"));
  await screen.rerender(<Fixture scope={null} />);
  switched.resolve();
  await expect.poll(() => revoke.mock.calls.length).toBe(3);
  expect(currentConfig(screen).forkLocalAcpIcon).toEqual(selected);
});

it("drops failed concurrent edits, rebases completed uploads onto succeeded saves, and strips icons off registry sources", async () => {
  const futureIcon = { kind: "future-icon", version: 2 };
  const initialConfig = { source: "local", commandPath: "dsh", forkLocalAcpIcon: futureIcon };
  const initialInstance: ProviderInstanceConfig = { driver, config: initialConfig };
  const failedSave = Promise.withResolvers<boolean>();
  const succeededSave = Promise.withResolvers<boolean>();
  const persist = vi
    .fn<(next: ProviderInstanceConfig) => Promise<boolean>>()
    .mockReturnValueOnce(failedSave.promise)
    .mockResolvedValueOnce(true)
    .mockReturnValueOnce(succeededSave.promise)
    .mockResolvedValue(true);

  function EditFixture() {
    const [instance, setInstance] = useState(initialInstance);
    const readInstance = useStableCallback(() => instance);
    const lastSave = useRef<Promise<ProviderInstanceConfig | undefined> | null>(null);
    const onUpdate = async (next: ProviderInstanceConfig) => {
      const previousSave = lastSave.current;
      let saved = false;
      const save = (async () => {
        const latest = (await previousSave) ?? readInstance();
        const rebased = rebaseProviderInstance(instance, next, latest);
        saved = await persist(rebased);
        if (saved) {
          setInstance(rebased);
          return rebased;
        }
        return undefined;
      })();
      lastSave.current = save;
      await save;
      if (lastSave.current === save) lastSave.current = null;
      return saved;
    };
    const edits = useLocalAcpInstanceUpdate("one", instance, onUpdate);
    const currentRecord =
      instance.config !== null && typeof instance.config === "object"
        ? (instance.config as Readonly<Record<string, unknown>>)
        : {};
    return (
      <>
        <button
          type="button"
          onClick={() =>
            void edits.update({
              ...instance,
              config: { ...currentRecord, commandPath: "updated" },
            })
          }
        >
          Change executable
        </button>
        <button
          type="button"
          onClick={() =>
            void edits.updateConfig((latest) => configWithLocalAcpIcon(latest, { kind: "none" }))
          }
        >
          Choose default icon
        </button>
        <button
          type="button"
          onClick={() =>
            void edits.updateConfig((latest) =>
              configWithLocalAcpIcon(latest, { kind: "preset", presetId: "deepseek" }),
            )
          }
        >
          Pin preset icon
        </button>
        <button
          type="button"
          onClick={() =>
            void edits.update({
              ...instance,
              config: { ...currentRecord, source: "registry", agentId: "devin" },
            })
          }
        >
          Switch to registry
        </button>
        <output>{JSON.stringify(instance.config)}</output>
      </>
    );
  }
  await using screen = await render(<EditFixture />);

  // Edit A fails while icon edit B is already queued: B must not carry A's failed commandPath.
  await screen.getByRole("button", { name: "Change executable" }).click();
  expect(persist).toHaveBeenNthCalledWith(1, {
    driver,
    config: { ...initialConfig, commandPath: "updated" },
  });
  await screen.getByRole("button", { name: "Choose default icon" }).click();
  expect(persist).toHaveBeenCalledTimes(1);
  failedSave.resolve(false);
  await expect
    .poll(() => currentConfig(screen))
    .toEqual({ source: "local", commandPath: "dsh", forkLocalAcpIcon: { kind: "none" } });
  expect(persist).toHaveBeenNthCalledWith(2, {
    driver,
    config: { source: "local", commandPath: "dsh", forkLocalAcpIcon: { kind: "none" } },
  });

  // Edit C succeeds while icon edit D is queued: D rebases onto C's updated commandPath.
  await screen.getByRole("button", { name: "Change executable" }).click();
  expect(persist).toHaveBeenNthCalledWith(3, {
    driver,
    config: { source: "local", commandPath: "updated", forkLocalAcpIcon: { kind: "none" } },
  });
  await screen.getByRole("button", { name: "Pin preset icon" }).click();
  succeededSave.resolve(true);
  await expect
    .poll(() => currentConfig(screen))
    .toEqual({
      source: "local",
      commandPath: "updated",
      forkLocalAcpIcon: { kind: "preset", presetId: "deepseek" },
    });
  expect(persist).toHaveBeenNthCalledWith(4, {
    driver,
    config: {
      source: "local",
      commandPath: "updated",
      forkLocalAcpIcon: { kind: "preset", presetId: "deepseek" },
    },
  });

  // Switching away from local source removes forkLocalAcpIcon.
  await screen.getByRole("button", { name: "Switch to registry" }).click();
  await expect
    .poll(() => currentConfig(screen))
    .toEqual({ source: "registry", commandPath: "updated", agentId: "devin" });
  expect(persist).toHaveBeenNthCalledWith(5, {
    driver,
    config: { source: "registry", commandPath: "updated", agentId: "devin" },
  });
});
