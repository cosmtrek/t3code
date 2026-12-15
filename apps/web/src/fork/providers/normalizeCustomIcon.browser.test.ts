import { expect, it, vi } from "vite-plus/test";
import { normalizeCustomIcon } from "./normalizeCustomIcon";

function svg(body: string): File {
  return new File([body], "logo.svg", { type: "image/svg+xml" });
}

async function makeBitmap(width: number, height: number): Promise<Blob> {
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.fillRect(0, 0, width, height);
  return canvas.convertToBlob();
}

async function pixels(dataUrl: string) {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  return { canvas, context };
}

it("rasterizes a viewBox-only SVG into a centered transparent square and releases the URL", async () => {
  using revoke = vi.spyOn(URL, "revokeObjectURL");
  const dataUrl = await normalizeCustomIcon(
    svg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" fill="red"/></svg>',
    ),
  );
  const { canvas, context } = await pixels(dataUrl);
  expect([canvas.width, canvas.height]).toEqual([96, 96]);
  expect([...context.getImageData(48, 48, 1, 1).data]).toEqual([255, 0, 0, 255]);
  expect(context.getImageData(48, 0, 1, 1).data[3]).toBe(0);
  expect(context.getImageData(48, 95, 1, 1).data[3]).toBe(0);
  expect(revoke).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^blob:/));
});

it("rejects malformed SVG and oversized files and bitmaps", async () => {
  await expect(
    normalizeCustomIcon(svg('<svg xmlns="http://www.w3.org/2000/svg">')),
  ).rejects.toThrow("SVG");
  const oversized = new File([new Uint8Array(2 * 1024 * 1024 + 1)], "large.png", {
    type: "image/png",
  });
  await expect(normalizeCustomIcon(oversized)).rejects.toThrow("2 MiB");
  const bitmap = await makeBitmap(4097, 1);
  using decodeSpy = vi.spyOn(HTMLImageElement.prototype, "decode");
  await expect(
    normalizeCustomIcon(new File([bitmap], "wide.png", { type: "image/png" })),
  ).rejects.toThrow("4096");
  expect(decodeSpy).not.toHaveBeenCalled();

  const forgedHeader = new Uint8Array(24);
  forgedHeader.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const forgedView = new DataView(forgedHeader.buffer);
  forgedView.setUint32(8, 13);
  forgedView.setUint32(12, 0x49484452);
  forgedView.setUint32(16, 5000);
  forgedView.setUint32(20, 5000);
  await expect(
    normalizeCustomIcon(new File([forgedHeader], "bomb.png", { type: "image/png" })),
  ).rejects.toThrow("4096");
  expect(decodeSpy).not.toHaveBeenCalled();
});

it("retries at 64 px when the 96 px PNG exceeds the initial budget", async () => {
  using encode = vi
    .spyOn(HTMLCanvasElement.prototype, "toDataURL")
    .mockReturnValueOnce("data:image/png;base64," + "A".repeat(24_577));
  const bitmap = await makeBitmap(16, 8);
  const result = await normalizeCustomIcon(new File([bitmap], "logo.png", { type: "image/png" }));
  const { canvas } = await pixels(result);
  expect([canvas.width, canvas.height]).toEqual([64, 64]);
  expect(encode).toHaveBeenCalledTimes(2);
});
