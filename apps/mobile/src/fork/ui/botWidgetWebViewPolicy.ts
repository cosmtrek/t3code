import { isSafeSandboxV2ImageUrl } from "@t3tools/fork-client/ui";

export function allowsBotWidgetImage(message: unknown) {
  if (
    typeof message !== "object" ||
    !message ||
    Reflect.get(message, "method") !== "t3/notifications/open-image"
  )
    return false;
  const params: unknown = Reflect.get(message, "params");
  if (typeof params !== "object" || !params || !isSafeSandboxV2ImageUrl(Reflect.get(params, "src")))
    return false;
  const images: unknown = Reflect.get(params, "images");
  return (
    images === undefined ||
    (Array.isArray(images) &&
      images.every(
        (image: unknown) =>
          typeof image === "object" &&
          image !== null &&
          isSafeSandboxV2ImageUrl(Reflect.get(image, "src")),
      ))
  );
}

export function botWidgetPostScript(message: object) {
  const escaped = JSON.stringify(JSON.stringify(message))
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
  return `window.postMessage(JSON.parse(${escaped}), "*"); true;`;
}

export function showBotWidgetPreview(activeMode: string) {
  return activeMode !== "source";
}

export function isSameBotWidgetDocument(sourceUri: string, loadedUri: string) {
  // Android reports history.replaceState through onLoadStart, including token removal.
  return sourceUri.split(/[?#]/, 1)[0] === loadedUri.split(/[?#]/, 1)[0];
}
