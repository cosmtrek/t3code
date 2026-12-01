import { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page as browserPage } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { InboxDelegation } from "../types";
import { HandOffNoteDialog } from "./HandToBot";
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

describe("HandOffNoteDialog", () => {
  it("names the chosen bot, takes a multi-line note, and offers Cancel", async () => {
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    await using _screen = await render(<NoteDialog onSubmit={onSubmit} onClose={onClose} />);
    const dialog = browserPage.getByRole("dialog", { name: "Hand off with note" });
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
