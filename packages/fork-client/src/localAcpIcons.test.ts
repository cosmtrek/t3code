import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";
import {
  autoLocalAcpIconPreset,
  parseForkLocalAcpCustomIconDataUrl,
  parseForkLocalAcpIconToken,
  projectForkLocalAcpProviderIcons,
  resolveForkLocalAcpIconUrl,
} from "./localAcpIcons.ts";

const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXCkAAAAASUVORK5CYII=";
const driver = ProviderDriverKind.make("acpRegistry");
const instanceId = ProviderInstanceId.make("local_acp");
const local = (config: Readonly<Record<string, unknown>> = {}) => ({
  driver,
  config: { source: "local", commandPath: "dsh", ...config },
});

describe("Local ACP icons", () => {
  it.each(["dsh", "DSH.EXE", ' "C:\\Users\\name\\dsh.cmd" ', "/opt/bin/dsh", "' /opt/bin/DSH '"])(
    "recognizes DeepSeek from %s",
    (command) => expect(autoLocalAcpIconPreset(command)?.id).toBe("deepseek"),
  );

  it.each([
    "traex",
    "TRAEX.EXE",
    ' "C:\\Users\\name\\traex.cmd" ',
    "/opt/bin/traex",
    "' /opt/bin/TRAEX '",
  ])("recognizes TRAE from %s", (command) =>
    expect(autoLocalAcpIconPreset(command)?.id).toBe("trae"),
  );

  it.each([
    "dsh-other",
    "/opt/bin/dsh.js",
    "trae",
    "traex-other",
    "/opt/bin/traex.js",
    "node",
    "dsh --stdio",
  ])("leaves %s on the default icon", (command) =>
    expect(autoLocalAcpIconPreset(command)).toBeNull(),
  );

  it("resolves all choices from settings with a safe unknown-preset fallback", () => {
    expect(resolveForkLocalAcpIconUrl(local())).toBe("fork-icon:deepseek");
    expect(resolveForkLocalAcpIconUrl(local({ commandPath: "traex" }))).toBe("fork-icon:trae");
    expect(
      resolveForkLocalAcpIconUrl(local({ commandPath: "node", commandArgs: ["dsh"] })),
    ).toBeNull();
    expect(resolveForkLocalAcpIconUrl(local({ forkLocalAcpIcon: { kind: "none" } }))).toBeNull();
    expect(
      resolveForkLocalAcpIconUrl(
        local({ commandPath: "node", forkLocalAcpIcon: { kind: "preset", presetId: "deepseek" } }),
      ),
    ).toBe("fork-icon:deepseek");
    expect(
      resolveForkLocalAcpIconUrl(
        local({ commandPath: "node", forkLocalAcpIcon: { kind: "preset", presetId: "trae" } }),
      ),
    ).toBe("fork-icon:trae");
    expect(
      resolveForkLocalAcpIconUrl(local({ forkLocalAcpIcon: { kind: "custom", dataUrl: png } })),
    ).toBe(png);
    expect(
      resolveForkLocalAcpIconUrl(
        local({ forkLocalAcpIcon: { kind: "preset", presetId: "future" } }),
      ),
    ).toBeNull();
    expect(
      resolveForkLocalAcpIconUrl(
        local({ source: "registry", forkLocalAcpIcon: { kind: "custom", dataUrl: png } }),
      ),
    ).toBeNull();
    expect(parseForkLocalAcpIconToken("fork-icon:deepseek")?.id).toBe("deepseek");
    expect(parseForkLocalAcpIconToken("fork-icon:trae")?.id).toBe("trae");
    expect(parseForkLocalAcpIconToken("fork-icon:constructor")).toBeNull();
  });

  it("accepts only bounded canonical Base64 PNG data with IHDR dimensions", () => {
    expect(parseForkLocalAcpCustomIconDataUrl(png)).toBe(png);
    const prefix = "data:image/png;base64,";
    const bytes = Uint8Array.from(atob(png.slice(prefix.length)), (byte) => byte.charCodeAt(0));
    for (const [offset, value] of [
      [0, 0],
      [8, 12],
      [12, 0],
      [16, 257],
      [20, 0],
    ] as const) {
      const invalid = bytes.slice();
      new DataView(invalid.buffer).setUint32(offset, value);
      expect(
        parseForkLocalAcpCustomIconDataUrl(prefix + btoa(String.fromCharCode(...invalid))),
      ).toBeNull();
    }
    const headerOnlyPng = bytes.slice(0, 33);
    const missingIendPng = bytes.slice(0, bytes.length - 12);
    const oversizedBytes = new Uint8Array(24_600);
    oversizedBytes.set(bytes.slice(0, 33), 0);
    const idatLength = oversizedBytes.length - 33 - 12 - 12;
    const oversizedView = new DataView(oversizedBytes.buffer);
    oversizedView.setUint32(33, idatLength);
    oversizedView.setUint32(37, 0x49444154);
    const iendOffset = 33 + 12 + idatLength;
    oversizedView.setUint32(iendOffset, 0);
    oversizedView.setUint32(iendOffset + 4, 0x49454e44);
    let oversizedBinary = "";
    for (let index = 0; index < oversizedBytes.length; index++) {
      oversizedBinary += String.fromCharCode(oversizedBytes[index]!);
    }
    const oversizedValidPng = prefix + btoa(oversizedBinary);
    expect(oversizedValidPng.length).toBeGreaterThan(32_768);
    for (const value of [
      png.replace("image/png", "image/jpeg"),
      png.replace("iV", "i!"),
      png.replace("iV", "i="),
      png.replace("II=", "IJ="),
      png + "=",
      png + "\n",
      prefix + btoa(String.fromCharCode(...headerOnlyPng)),
      prefix + btoa(String.fromCharCode(...missingIendPng)),
      oversizedValidPng,
    ]) {
      expect(parseForkLocalAcpCustomIconDataUrl(value)).toBeNull();
    }
  });

  it("scopes a stable provider list by settings and distrusts raw nonlocal tokens", () => {
    const providers = [{ driver, instanceId }] as ServerProvider[];
    const settingsA = { [instanceId]: local() };
    const settingsB = {
      [instanceId]: local({ forkLocalAcpIcon: { kind: "custom", dataUrl: png } }),
    };
    const a = projectForkLocalAcpProviderIcons(providers, settingsA);
    expect(a[0]?.iconUrl).toBe("fork-icon:deepseek");
    expect(projectForkLocalAcpProviderIcons(providers, settingsB)[0]?.iconUrl).toBe(png);
    expect(projectForkLocalAcpProviderIcons(providers, settingsA)).toBe(a);
    const cdnUrl = "https://cdn.agentclientprotocol.com/agents/example.svg";
    const registrySettings = { [instanceId]: local({ source: "registry" }) };
    expect(
      projectForkLocalAcpProviderIcons([{ ...providers[0]!, iconUrl: cdnUrl }], registrySettings)[0]
        ?.iconUrl,
    ).toBe(cdnUrl);
    expect(projectForkLocalAcpProviderIcons(a, registrySettings)[0]?.iconUrl).toBeUndefined();
  });
});
