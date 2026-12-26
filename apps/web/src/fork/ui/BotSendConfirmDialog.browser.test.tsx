import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { HtmlRenderDialog } from "~/components/chat/HtmlRenderDialog";

import { act, render } from "../../../test/render";
import { BotSendConfirmDialog, cancelBotSend, confirmBotSend } from "./BotSendConfirmDialog";

it("keeps the full-screen iframe mounted during a host-wide send confirmation", async () => {
  await using _screen = await render(
    <>
      <HtmlRenderDialog
        htmlRender={{ attachmentId: "test", height: 480, title: "Chart" }}
        threadRef={undefined}
        src="about:blank"
        onClose={() => undefined}
      />
      <BotSendConfirmDialog />
    </>,
  );
  const iframe = document.querySelector('iframe[title="Chart"]');
  expect(iframe).not.toBeNull();
  const request = {
    instanceId: "chart",
    view: window,
    botName: "Build bot",
    text: "Post <this>\n\n  as written",
  };
  const first = await act(() => ({ result: confirmBotSend(request) }));
  try {
    const dialog = page.getByRole("alertdialog", { name: "Send message to Build bot?" });
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().textContent).toContain(request.text);
    expect(confirmBotSend({ ...request, instanceId: "another chart" })).toBeNull();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(first.result).resolves.toBe(false);
    expect(document.querySelector('iframe[title="Chart"]')).toBe(iframe);

    const second = await act(() => ({ result: confirmBotSend(request) }));
    await dialog.getByRole("button", { name: "Send" }).click();
    await expect(second.result).resolves.toBe(true);
    expect(document.querySelector('iframe[title="Chart"]')).toBe(iframe);
  } finally {
    await act(() => cancelBotSend(request.instanceId));
  }
});
