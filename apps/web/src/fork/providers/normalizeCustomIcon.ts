import { parseForkLocalAcpCustomIconDataUrl } from "@t3tools/fork-client/local-acp-icons";

export const CUSTOM_ICON_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/svg+xml";

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 4_096;

function readBitmapHeaderDimensions(
  bytes: Uint8Array,
  mimeType: string,
): { readonly width: number; readonly height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    mimeType === "image/png" &&
    bytes.length >= 24 &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(12) === 0x49484452
  ) {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (
    mimeType === "image/gif" &&
    bytes.length >= 10 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (
    mimeType === "image/webp" &&
    bytes.length >= 30 &&
    view.getUint32(0) === 0x52494646 &&
    view.getUint32(8) === 0x57454250
  ) {
    const chunk = view.getUint32(12);
    if (chunk === 0x56503858) {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
      return { width, height };
    }
    if (chunk === 0x5650384c && bytes[20] === 0x2f) {
      const packed = view.getUint32(21, true);
      return { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === 0x56503820 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    }
  }
  if (mimeType === "image/jpeg" && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      while (offset < bytes.length && bytes[offset] !== 0xff) offset++;
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) break;
      const marker = bytes[offset++]!;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) break;
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 <= bytes.length) {
        return { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
      }
      offset += length;
    }
  }
  return null;
}

async function prepareSvg(file: File): Promise<Blob> {
  const parsed = new DOMParser().parseFromString(await file.text(), "image/svg+xml");
  const svg = parsed.documentElement;
  if (
    svg.localName !== "svg" ||
    svg.namespaceURI !== "http://www.w3.org/2000/svg" ||
    parsed.getElementsByTagName("parsererror").length > 0
  ) {
    throw new Error("The SVG file is invalid.");
  }
  const needsDimension = (name: string) => {
    const dimension = svg.getAttribute(name)?.trim();
    return !dimension || dimension.endsWith("%");
  };
  if (needsDimension("width") || needsDimension("height")) {
    const values = svg
      .getAttribute("viewBox")
      ?.trim()
      .split(/[\s,]+/)
      .map(Number);
    const width = values?.[2];
    const height = values?.[3];
    if (
      values?.length !== 4 ||
      !values.every(Number.isFinite) ||
      width === undefined ||
      height === undefined ||
      width <= 0 ||
      height <= 0
    ) {
      throw new Error("The SVG needs a valid viewBox or explicit dimensions.");
    }
    const scale = 96 / Math.max(width, height);
    svg.setAttribute("width", String(width * scale));
    svg.setAttribute("height", String(height * scale));
  }
  return new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
}

export async function normalizeCustomIcon(file: File): Promise<string> {
  if (!CUSTOM_ICON_ACCEPT.split(",").includes(file.type)) {
    throw new Error("Choose a PNG, JPEG, WebP, GIF, or SVG image.");
  }
  if (file.size > MAX_FILE_BYTES) throw new Error("Choose an image no larger than 2 MiB.");
  let blob: Blob;
  if (file.type === "image/svg+xml") {
    blob = await prepareSvg(file);
  } else {
    const rawBytes = new Uint8Array(await file.arrayBuffer());
    const header = readBitmapHeaderDimensions(rawBytes, file.type);
    if (
      header !== null &&
      (header.width < 1 ||
        header.height < 1 ||
        header.width > MAX_IMAGE_DIMENSION ||
        header.height > MAX_IMAGE_DIMENSION)
    ) {
      throw new Error("Choose an image no larger than 4096 × 4096 pixels.");
    }
    blob = file;
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode().catch(() => {
      throw new Error("The image could not be decoded.");
    });
    const { naturalWidth: width, naturalHeight: height } = image;
    if (width < 1 || height < 1 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
      throw new Error("Choose an image no larger than 4096 × 4096 pixels.");
    }
    const canvas = document.createElement("canvas");
    const encode = (size: number) => {
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("Canvas is unavailable.");
      const scale = size / Math.max(width, height);
      const scaledWidth = width * scale;
      const scaledHeight = height * scale;
      context.drawImage(
        image,
        (size - scaledWidth) / 2,
        (size - scaledHeight) / 2,
        scaledWidth,
        scaledHeight,
      );
      return canvas.toDataURL("image/png");
    };
    let dataUrl: string;
    try {
      dataUrl = encode(96);
      if (dataUrl.length > 24_576) dataUrl = encode(64);
    } catch {
      throw new Error("The image could not be converted to PNG.");
    }
    const normalized = parseForkLocalAcpCustomIconDataUrl(dataUrl);
    if (normalized === null) throw new Error("The image could not be saved as a PNG under 32 KiB.");
    return normalized;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
