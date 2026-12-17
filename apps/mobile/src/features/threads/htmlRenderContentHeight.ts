export const CONTENT_HEIGHT_SCRIPT = `
(function () {
  const html = document.documentElement;
  const body = document.body;
  if (!body) return;
  let lastHeight = 0;
  let frame = 0;
  const range = document.createRange();
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      range.selectNodeContents(body);
      const fromBodyTop = range.getBoundingClientRect().bottom - body.getBoundingClientRect().top;
      const style = getComputedStyle(html);
      const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
      const bodyHeight = Math.max(fromBodyTop, body.offsetHeight) + padding;
      const height = Math.ceil(Math.max(1, bodyHeight, html.getBoundingClientRect().height));
      if (Math.abs(height - lastHeight) < 2 && lastHeight !== 0) return;
      lastHeight = height;
      window.ReactNativeWebView.postMessage(JSON.stringify({
        jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height }
      }));
    });
  };
  if (window.ResizeObserver) {
    const observer = new ResizeObserver(schedule);
    observer.observe(body);
    observer.observe(html);
  }
  new MutationObserver(schedule).observe(body, { attributes: true, childList: true, subtree: true, characterData: true });
  document.fonts?.ready.then(schedule);
  window.addEventListener("resize", schedule);
  window.addEventListener("load", schedule, true);
  schedule();
})();
true;
`;
