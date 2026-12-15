// Native mention chips accept raster network and file URIs.
export const isRasterIconUrl = (url: string | undefined): url is string =>
  url !== undefined &&
  url !== "" &&
  !/^(?:fork-icon:|data:)/iu.test(url) &&
  !/\.svg(?:$|[?#])/iu.test(url);
