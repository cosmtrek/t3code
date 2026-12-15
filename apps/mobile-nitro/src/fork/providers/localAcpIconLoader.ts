import {
  parseForkLocalAcpCustomIconDataUrl,
  parseForkLocalAcpIconToken,
} from "@t3tools/fork-client/local-acp-icons";
import { ImageLoader } from "nitro-ui-renderer/hybrids";
import { imageLoaderFor, svgImageLoaderFor } from "../../ui/RemoteImage.tsx";

const svgUrls = new Map<string, string>();

function presetSvgUrl(
  preset: NonNullable<ReturnType<typeof parseForkLocalAcpIconToken>>,
  appearance: "light" | "dark",
): string {
  const key = `${preset.id}:${appearance}`;
  const cached = svgUrls.get(key);
  if (cached !== undefined) return cached;
  const url = `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="${preset.viewBox}"><path fill="${preset.color[appearance]}" d="${preset.path}"/></svg>`,
  )}`;
  svgUrls.set(key, url);
  return url;
}

const withFallback = new WeakMap<ImageLoader, WeakMap<ImageLoader, ImageLoader>>();

export function localAcpIconLoader(
  url: string | null | undefined,
  appearance: "light" | "dark",
  fallback: ImageLoader,
): ImageLoader | null {
  const preset = parseForkLocalAcpIconToken(url);
  const png = parseForkLocalAcpCustomIconDataUrl(url);
  const loader =
    preset !== null
      ? svgImageLoaderFor(presetSvgUrl(preset, appearance), 72)
      : png !== null
        ? imageLoaderFor(png)
        : null;
  if (loader === null) return null;
  let fallbacks = withFallback.get(loader);
  if (fallbacks === undefined) {
    fallbacks = new WeakMap();
    withFallback.set(loader, fallbacks);
  }
  const cached = fallbacks.get(fallback);
  if (cached !== undefined) return cached;
  const result = new ImageLoader(() => loader.loadImage().catch(() => fallback.loadImage()));
  fallbacks.set(fallback, result);
  return result;
}
