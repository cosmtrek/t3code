import { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page as browserPage } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { InboxDelegation } from "../types";
import { HandOffNoteDialog, HandToBot } from "./HandToBot";
import { FollowUpStatus } from "./InboxList";

const bots = [
  { id: "bot_7e2b3011-aaaa", name: "Ops", paused: false },
  { id: "bot_91c0ffee-bbbb", name: "Support", paused: true },
];

function NoteDialog({
  onSubmit,
  onClose,
}: {
  readonly onSubmit: (botId: string, text: string) => void;
  readonly onClose: () => void;
}) {
  const [note, setNote] = useState({ botId: bots[0]!.id, text: "" });
  return (
    <HandOffNoteDialog
      bots={bots}
      botId={note.botId}
      text={note.text}
      pending={false}
      onChange={(change) => setNote((current) => ({ ...current, ...change }))}
      onClose={onClose}
      onSubmit={() => onSubmit(note.botId, note.text)}
    />
  );
}

describe("HandToBot", () => {
  it("aligns menu labels and separates bots from menu actions", async () => {
    await using screen = await render(
      <HandToBot
        handlers={{ default: bots[0]!, bots }}
        pending={false}
        onHandOff={vi.fn()}
        onAddNote={vi.fn()}
        onDelegate={vi.fn()}
      />,
    );
    await screen.getByRole("button", { name: "Choose a bot" }).click();
    const menu = browserPage.getByRole("menu");
    await expect.element(menu.getByText("Hand to Bot", { exact: true })).toBeVisible();
    const labels = ["Ops", "Support (paused)", "Add instructions…", "Delegate to thread…"];
    const leftEdges = [];
    for (const label of labels) {
      const row = menu.getByRole("menuitem", { name: label, exact: true });
      const text = row.getByText(label, { exact: true });
      await expect.element(text).toBeVisible();
      leftEdges.push(text.element().getBoundingClientRect().left);
    }
    expect(new Set(leftEdges).size).toBe(1);
    const separator = menu.getByRole("separator");
    await expect.element(separator).toBeVisible();
    expect(separator.element().previousElementSibling?.textContent).toContain("Support");
    expect(separator.element().nextElementSibling?.textContent).toBe("Add instructions…");
  });
});

describe("HandOffNoteDialog", () => {
  it("names the chosen bot, takes a multi-line note, and offers Cancel", async () => {
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    await using _screen = await render(<NoteDialog onSubmit={onSubmit} onClose={onClose} />);
    const dialog = browserPage.getByRole("dialog", { name: "Add instructions" });
    const trigger = dialog.getByRole("combobox", { name: "Bot" });
    await expect.element(trigger.getByText("Ops", { exact: true })).toBeVisible();
    expect(trigger.element().textContent).not.toMatch(/bot_/);

    await trigger.click();
    await browserPage.getByRole("option", { name: /Support/ }).click();
    await expect.element(trigger.getByText("Support", { exact: true })).toBeVisible();
    expect(trigger.element().textContent).not.toMatch(/bot_/);

    const submit = dialog.getByRole("button", { name: "Hand to Bot" });
    await expect.element(submit).toBeDisabled();
    const note = dialog.getByRole("textbox", { name: "Note" });
    await expect.element(note).toHaveAttribute("placeholder", "What should the bot do?");
    await expect.element(note).toHaveAttribute("rows", "3");
    await note.fill("Check the logs\nthen reply");
    await expect.element(submit).toBeVisible();
    const popup = document.querySelector('[data-slot="dialog-popup"]')!.getBoundingClientRect();
    const footer = submit.element().getBoundingClientRect();
    expect(footer.bottom).toBeLessThanOrEqual(Math.min(popup.bottom, window.innerHeight));
    await submit.click();
    expect(onSubmit).toHaveBeenCalledWith(bots[1]!.id, "Check the logs\nthen reply");

    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(onClose).toHaveBeenCalled();
  });
});

describe("FollowUpStatus for a bot", () => {
  const handled = {
    id: "follow-up",
    channelId: "ch1",
    conversationId: "c1",
    conversationName: "Team",
    anchorMessageId: "m1",
    scope: "chain",
    preview: "Which one?",
    createdAt: "2026-11-30T10:00:00.000Z",
    thread: null,
    handler: { id: "ops", kind: "bot", name: "Ops" },
    agentUnseen: false,
    hasDraft: false,
    lastSentAt: null,
    settledAt: null,
  } satisfies InboxDelegation;

  it.each([
    ["Working", handled],
    ["Needs you", { ...handled, hasDraft: true }],
    ["Done", { ...handled, handlerStatus: "done" }],
    ["Done", { ...handled, settledAt: "2026-11-30T11:00:00.000Z" }],
  ] as const)("reads as the bot's name and %s", async (word, delegation) => {
    await using screen = await render(
      <FollowUpStatus environmentId={EnvironmentId.make("env")} delegation={delegation} />,
    );
    await expect.element(screen.getByText("Ops", { exact: true })).toBeVisible();
    await expect.element(screen.getByText(word, { exact: true })).toBeVisible();
    await expect.element(screen.getByText(/handling/)).not.toBeInTheDocument();
  });
});
