import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { resolveForkLocalAcpIconUrl } from "@t3tools/fork-client/local-acp-icons";
import { act, render, type Screen } from "../../../test/render";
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

it("preserves unknown icon settings during edits and merges a completed upload into a queued edit", async () => {
  const futureIcon = { kind: "future-icon", version: 2 };
  const config = { source: "local", commandPath: "dsh", forkLocalAcpIcon: futureIcon };
  const instance = { driver, config };
  const save = Promise.withResolvers<boolean>();
  const onUpdate = vi
    .fn<(next: ProviderInstanceConfig) => Promise<boolean>>()
    .mockReturnValueOnce(save.promise)
    .mockResolvedValueOnce(true);
  function EditFixture() {
    const edits = useLocalAcpInstanceUpdate("one", instance, onUpdate);
    return (
      <>
        <button
          type="button"
          onClick={() =>
            void edits.update({ ...instance, config: { ...config, commandPath: "updated" } })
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
          Finish icon update
        </button>
        <button
          type="button"
          onClick={() =>
            void edits.update({
              ...instance,
              config: { ...config, source: "registry", agentId: "devin" },
            })
          }
        >
          Switch to registry
        </button>
      </>
    );
  }
  await using screen = await render(<EditFixture />);
  await screen.getByRole("button", { name: "Change executable" }).click();
  expect(onUpdate).toHaveBeenNthCalledWith(1, {
    driver,
    config: { ...config, commandPath: "updated" },
  });
  await screen.getByRole("button", { name: "Finish icon update" }).click();
  expect(onUpdate).toHaveBeenNthCalledWith(2, {
    driver,
    config: { ...config, commandPath: "updated", forkLocalAcpIcon: { kind: "none" } },
  });
  save.resolve(true);
  await screen.getByRole("button", { name: "Switch to registry" }).click();
  expect(onUpdate).toHaveBeenNthCalledWith(3, {
    driver,
    config: { source: "registry", commandPath: "updated", agentId: "devin" },
  });
});
