import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { page as browserPage, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { InboxMessage } from "../types";
import { DelegateDialog, type DelegateTarget } from "./DelegateDialog";

const requests = vi.hoisted(() => [] as Array<{ path: string; body: unknown }>);

vi.mock(import("../useForkResource"), async (original) => ({
  ...(await original()),
  useForkResource: (() => ({
    data: null,
    error: null,
    loading: true,
    refresh: async () => {},
  })) as never,
}));
vi.mock(import("../forkApiAccess"), async (original) => ({
  ...(await original()),
  forkRequest: (async (_environmentId: unknown, path: string, init?: { body?: unknown }) => {
    requests.push({ path, body: init?.body });
    return {};
  }) as never,
}));

const message: InboxMessage = {
  id: "m1",
  createdAt: "2026-11-30T10:00:00.000Z",
  author: { id: "u1", name: "Ada", isSelf: false },
  mentionsSelf: false,
  text: "Which one?",
  attachments: [],
  links: [],
};
const target: DelegateTarget = {
  channelId: "ch1",
  conversation: { id: "c1", name: "Team", kind: "group" },
  message,
  later: [],
};
const bots = [
  { id: "paused", name: "Support", paused: true },
  { id: "ops", name: "Ops", paused: false },
];

const dialog = (onDelegated = vi.fn()) => (
  <DelegateDialog
    environmentId={EnvironmentId.make("env")}
    target={target}
    bots={bots}
    onClose={() => {}}
    onDelegated={onDelegated}
  />
);

/** A clean slate of requests and remembered choices, cleared again when the test ends. */
function freshState() {
  localStorage.clear();
  requests.length = 0;
  return { [Symbol.dispose]: () => localStorage.clear() };
}

describe("DelegateDialog", () => {
  it("hands to the first running bot with no note, straight from the focused box", async () => {
    using _state = freshState();
    const onDelegated = vi.fn();
    await using _screen = await render(dialog(onDelegated));
    const popup = browserPage.getByRole("dialog", { name: "Delegate" });
    await expect
      .element(popup.getByRole("button", { name: "Handler" }).getByText("Ops", { exact: true }))
      .toBeVisible();
    const box = popup.getByRole("textbox", { name: "Request" });
    await expect.element(box).toHaveFocus();
    await expect
      .element(box)
      .toHaveAttribute("placeholder", "Add instructions for Ops, or leave blank.");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(onDelegated).toHaveBeenCalled());
    expect(requests).toEqual([
      {
        path: "/bots/follow-up",
        body: {
          channelId: "ch1",
          conversationId: "c1",
          anchorMessageId: "m1",
          pickedMessageId: "m1",
          scope: "chain",
          botId: "ops",
        },
      },
    ]);
  });

  it("sends the note to the chosen bot and remembers the choice", async () => {
    using _state = freshState();
    {
      await using _screen = await render(dialog());
      const popup = browserPage.getByRole("dialog", { name: "Delegate" });
      await popup.getByRole("button", { name: "Handler" }).click();
      await browserPage.getByRole("menuitemradio", { name: /Support/ }).click();
      await popup.getByRole("textbox", { name: "Request" }).fill("Check the logs");
      await popup.getByRole("button", { name: "Hand to Support" }).click();
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      expect(requests[0]!.body).toMatchObject({ botId: "paused", note: "Check the logs" });
    }
    await using _screen = await render(dialog());
    await expect
      .element(
        browserPage.getByRole("button", { name: "Handler" }).getByText("Support", { exact: true }),
      )
      .toBeVisible();
  });

  it("switches to an Agent thread with the project controls", async () => {
    using _state = freshState();
    await using _screen = await render(dialog());
    const popup = browserPage.getByRole("dialog", { name: "Delegate" });
    await popup.getByRole("button", { name: "Handler" }).click();
    const menu = browserPage.getByRole("menu");
    await expect.element(menu.getByText("Bots", { exact: true })).toBeVisible();
    await menu.getByRole("menuitemradio", { name: "Agent thread" }).click();
    await expect
      .element(
        popup.getByRole("button", { name: "Handler" }).getByText("Agent thread", { exact: true }),
      )
      .toBeVisible();
    // The Agent's projects load from the server; this test leaves them loading.
    await expect.element(popup.getByText("Loading…")).toBeVisible();
    expect(localStorage.getItem("t3code:fork-inbox-handler")).toBe("agent");
  });
});
