import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";

export type ForkLocalAcpIconConfig =
  | { readonly kind: "preset"; readonly presetId: string }
  | { readonly kind: "custom"; readonly dataUrl: string }
  | { readonly kind: "none" };

export const LOCAL_ACP_ICON_PRESETS = [
  {
    id: "deepseek",
    label: "DeepSeek",
    executableNames: ["dsh", "dsh.cmd", "dsh.exe"],
    viewBox: "0 0 50 50",
    color: { light: "#4D6BFE", dark: "#5C78FF" },
    // deepseek-ai/deepseek-harness, apps/web/public/favicon.svg.
    path: "M48.8354 10.0479C48.3232 9.79199 48.1025 10.2798 47.8032 10.5278C47.7007 10.6079 47.6143 10.7119 47.5273 10.8076C46.7793 11.624 45.9048 12.1597 44.7622 12.0957C43.0923 12 41.666 12.5356 40.4058 13.8398C40.1377 12.2319 39.2476 11.272 37.8926 10.6558C37.1836 10.3359 36.4668 10.0156 35.9702 9.31982C35.6235 8.82373 35.5293 8.27197 35.356 7.72754C35.2456 7.3999 35.1353 7.06396 34.7651 7.00781C34.3633 6.94385 34.2056 7.2876 34.0479 7.57568C33.418 8.75195 33.1733 10.0479 33.1973 11.3599C33.2524 14.312 34.4736 16.6641 36.8999 18.3359C37.1758 18.5278 37.2466 18.7197 37.1597 19C36.9946 19.5757 36.7974 20.1357 36.624 20.7119C36.5137 21.0801 36.3486 21.1597 35.9624 21C34.6309 20.4321 33.481 19.5918 32.4644 18.5757C30.7393 16.8721 29.1792 14.9917 27.2334 13.52C26.7764 13.1758 26.3193 12.856 25.8467 12.5518C23.8618 10.584 26.1069 8.96777 26.627 8.77588C27.1704 8.57568 26.8159 7.8877 25.0591 7.896C23.3022 7.90381 21.6953 8.50391 19.647 9.30371C19.3477 9.42383 19.0322 9.51172 18.7095 9.58398C16.8501 9.22363 14.9199 9.14355 12.9033 9.37598C9.10596 9.80762 6.07275 11.6396 3.84326 14.7681C1.16455 18.5278 0.53418 22.7998 1.30664 27.2559C2.11768 31.9521 4.46582 35.8398 8.07373 38.8799C11.8159 42.0322 16.1255 43.5762 21.041 43.2803C24.0269 43.104 27.3516 42.6963 31.1016 39.4561C32.0469 39.936 33.0396 40.1279 34.686 40.272C35.9546 40.3921 37.1758 40.208 38.1211 40.0078C39.6021 39.688 39.4995 38.2881 38.9639 38.0322C34.623 35.9678 35.5762 36.8081 34.71 36.1279C36.9155 33.4639 40.2402 30.6958 41.54 21.728C41.6426 21.0161 41.5557 20.5679 41.54 19.9917C41.5322 19.6396 41.6108 19.5039 42.0049 19.4639C43.0923 19.3359 44.1479 19.0317 45.1167 18.4878C47.9292 16.9199 49.064 14.3438 49.3315 11.2559C49.3711 10.7837 49.3237 10.2959 48.8354 10.0479ZM24.3262 37.8398C20.1196 34.4639 18.0791 33.3521 17.2358 33.3999C16.4482 33.4482 16.5898 34.3682 16.7632 34.9678C16.9443 35.5601 17.1812 35.9683 17.5117 36.4878C17.7402 36.832 17.8979 37.3442 17.2832 37.728C15.9282 38.584 13.5728 37.4399 13.4624 37.3838C10.7207 35.7358 8.42822 33.5601 6.81348 30.584C5.25342 27.7197 4.34766 24.6479 4.19775 21.3677C4.1582 20.5757 4.38672 20.2959 5.15869 20.1519C6.17529 19.96 7.22314 19.9199 8.23926 20.0718C12.5327 20.7119 16.1885 22.6719 19.2529 25.7759C21.002 27.5439 22.3252 29.6558 23.6885 31.7202C25.1377 33.9121 26.6978 36 28.6831 37.7119C29.3843 38.312 29.9434 38.7681 30.479 39.104C28.8643 39.2881 26.1699 39.3281 24.3262 37.8398ZM26.3433 24.6001C26.3433 24.248 26.6191 23.9678 26.9658 23.9678C27.0444 23.9678 27.1152 23.9839 27.1782 24.0078C27.2651 24.04 27.3438 24.0879 27.4067 24.1602C27.5171 24.272 27.5801 24.4321 27.5801 24.6001C27.5801 24.9521 27.3042 25.2319 26.9575 25.2319C26.6108 25.2319 26.3433 24.9521 26.3433 24.6001ZM32.6064 27.8799C32.2046 28.0479 31.8027 28.1919 31.4165 28.208C30.8179 28.2397 30.1641 27.9922 29.8096 27.688C29.2583 27.2158 28.8643 26.9521 28.6987 26.1279C28.6279 25.7759 28.6675 25.2319 28.7305 24.9199C28.8721 24.248 28.7144 23.8159 28.2495 23.4238C27.8716 23.104 27.3911 23.0161 26.8633 23.0161C26.666 23.0161 26.4849 22.9277 26.3511 22.856C26.1304 22.7441 25.9492 22.4639 26.1226 22.1201C26.1777 22.0078 26.4458 21.7358 26.5088 21.688C27.2256 21.272 28.0527 21.4077 28.8169 21.7197C29.5259 22.0161 30.0615 22.5601 30.834 23.3281C31.6216 24.2559 31.7632 24.5117 32.2124 25.208C32.5669 25.752 32.8901 26.312 33.1104 26.9521C33.2446 27.3521 33.0713 27.6802 32.6064 27.8799Z",
  },
  {
    id: "trae",
    label: "TRAE",
    executableNames: ["traex", "traex.cmd", "traex.exe"],
    viewBox: "0 0 48 48",
    color: { light: "#0AB861", dark: "#32F08C" },
    // trae.ai, official icon-logo SVG centered in 48x48 (light/dark --icon-icon-brand).
    path: "M48 41.142H6.857v-6.854H0V6.858h48zM6.857 34.288h34.286V13.715H6.857zm17.145-10.391-4.849 4.848-4.848-4.848 4.848-4.848zm13.713-.003-4.848 4.848-4.848-4.848 4.848-4.848z",
  },
] as const;

const PRESET_PREFIX = "fork-icon:";
const PNG_PREFIX = "data:image/png;base64,";
const MAX_DATA_URL_LENGTH = 32_768;
const validatedPngUrls = new Set<string>();
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

type LocalAcpIconPreset = (typeof LOCAL_ACP_ICON_PRESETS)[number];

function presetById(id: unknown): LocalAcpIconPreset | null {
  return LOCAL_ACP_ICON_PRESETS.find((preset) => preset.id === id) ?? null;
}

export function autoLocalAcpIconPreset(commandPath: unknown): LocalAcpIconPreset | null {
  if (typeof commandPath !== "string") return null;
  const executable = commandPath
    .trim()
    .replace(/^['"]+|['"]+$/g, "")
    .trim()
    .split(/[\\/]/)
    .at(-1);
  const name = executable?.toLowerCase();
  return (
    LOCAL_ACP_ICON_PRESETS.find((preset) =>
      preset.executableNames.some((candidate) => candidate === name),
    ) ?? null
  );
}

export function parseForkLocalAcpIconToken(value: unknown): LocalAcpIconPreset | null {
  return typeof value === "string" && value.startsWith(PRESET_PREFIX)
    ? presetById(value.slice(PRESET_PREFIX.length))
    : null;
}

export function parseForkLocalAcpCustomIconDataUrl(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length > MAX_DATA_URL_LENGTH ||
    !value.startsWith(PNG_PREFIX)
  ) {
    return null;
  }
  if (validatedPngUrls.has(value)) return value;
  const encoded = value.slice(PNG_PREFIX.length);
  if (encoded.length % 4 !== 0 || encoded.length < 44) return null;

  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  const end = encoded.length - padding;
  const decodedLength = (encoded.length / 4) * 3 - padding;
  const bytes = new Uint8Array(decodedLength);
  let bits = 0;
  let available = 0;
  let written = 0;
  for (let index = 0; index < end; index++) {
    const digit = BASE64.indexOf(encoded.charAt(index));
    if (digit === -1) return null;
    bits = (bits << 6) | digit;
    available += 6;
    if (available >= 8) {
      available -= 8;
      bytes[written++] = bits >>> available;
      bits &= (1 << available) - 1;
    }
  }
  if (bits !== 0 || written !== decodedLength || bytes.length < 57) return null;
  if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return null;
  const view = new DataView(bytes.buffer);
  if (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return null;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width < 1 || width > 256 || height < 1 || height > 256) return null;
  let offset = 33;
  let seenIdat = false;
  let seenIend = false;
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) return null;
    const chunkLength = view.getUint32(offset);
    if (chunkLength > bytes.length - offset - 12) return null;
    const chunkType = view.getUint32(offset + 4);
    const nextOffset = offset + 12 + chunkLength;
    if (chunkType === 0x49444154) {
      seenIdat = true;
    } else if (chunkType === 0x49454e44) {
      if (chunkLength !== 0 || nextOffset !== bytes.length) return null;
      seenIend = true;
      break;
    }
    offset = nextOffset;
  }
  if (!seenIdat || !seenIend) return null;
  if (validatedPngUrls.size >= 64) {
    const oldest = validatedPngUrls.values().next().value;
    if (oldest !== undefined) validatedPngUrls.delete(oldest);
  }
  validatedPngUrls.add(value);
  return value;
}

export function localAcpIconConfig(
  instance: Pick<ProviderInstanceConfig, "driver" | "config"> | undefined,
): Readonly<Record<string, unknown>> | null {
  const config = asRecord(instance?.config);
  return instance?.driver === "acpRegistry" && config?.source === "local" ? config : null;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

export function resolveForkLocalAcpIconUrl(
  instance: Pick<ProviderInstanceConfig, "driver" | "config"> | undefined,
): string | null {
  const config = localAcpIconConfig(instance);
  if (config === null) return null;
  if (!Object.hasOwn(config, "forkLocalAcpIcon")) {
    const preset = autoLocalAcpIconPreset(config.commandPath);
    return preset === null ? null : PRESET_PREFIX + preset.id;
  }
  const icon = asRecord(config.forkLocalAcpIcon);
  if (icon?.kind === "custom") return parseForkLocalAcpCustomIconDataUrl(icon.dataUrl);
  if (icon?.kind !== "preset") return null;
  const preset = presetById(icon.presetId);
  return preset === null ? null : PRESET_PREFIX + preset.id;
}

type ProviderIcons = ReadonlyArray<ServerProvider>;
type ProviderInstances = ServerConfig["settings"]["providerInstances"];
const iconProjections = new WeakMap<ProviderIcons, WeakMap<ProviderInstances, ProviderIcons>>();

export function projectForkLocalAcpProviderIcons(
  providers: ProviderIcons,
  instances: ProviderInstances,
): ProviderIcons {
  let projections = iconProjections.get(providers);
  if (projections === undefined) {
    projections = new WeakMap();
    iconProjections.set(providers, projections);
  }
  const cached = projections.get(instances);
  if (cached !== undefined) return cached;
  let changed = false;
  const next = providers.map((provider) => {
    if (provider.driver !== "acpRegistry") return provider;
    const instance = Object.hasOwn(instances, provider.instanceId)
      ? instances[provider.instanceId]
      : undefined;
    const local = localAcpIconConfig(instance);
    const iconUrl = local === null ? provider.iconUrl : resolveForkLocalAcpIconUrl(instance);
    // Fork URLs are trusted only when produced from this environment's Local ACP settings.
    const safeIconUrl =
      local === null &&
      iconUrl !== undefined &&
      iconUrl !== null &&
      /^(?:fork-icon:|data:)/i.test(iconUrl)
        ? null
        : iconUrl;
    if ((safeIconUrl ?? undefined) === provider.iconUrl) return provider;
    changed = true;
    const { iconUrl: _iconUrl, ...rest } = provider;
    return safeIconUrl == null ? rest : { ...rest, iconUrl: safeIconUrl };
  });
  const projection = changed ? next : providers;
  projections.set(instances, projection);
  return projection;
}

const configProjections = new WeakMap<ServerConfig, ServerConfig>();

export function projectForkLocalAcpConfig(config: ServerConfig): ServerConfig {
  if (config.settings?.providerInstances === undefined) return config;
  const cached = configProjections.get(config);
  if (cached !== undefined) return cached;
  const providers = projectForkLocalAcpProviderIcons(
    config.providers,
    config.settings.providerInstances,
  );
  const projection = providers === config.providers ? config : { ...config, providers };
  configProjections.set(config, projection);
  if (projection !== config) configProjections.set(projection, projection);
  return projection;
}
