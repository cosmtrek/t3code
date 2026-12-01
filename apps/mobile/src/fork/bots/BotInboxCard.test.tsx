import type { BotChatEvent, BotChatMessage } from "@t3tools/fork-client/bots";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { BotInboxCard } from "./BotInboxCard";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, numberOfLines }: { children?: ReactNode; numberOfLines?: number }) => (
    <span data-lines={numberOfLines}>{children}</span>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <span data-symbol={name} />,
}));
vi.mock("../../components/ui/IconButton", () => ({
  IconButton: ({
    accessibilityLabel,
    onPress,
  }: {
    accessibilityLabel: string;
    onPress: () => void;
  }) => <button type="button" aria-label={accessibilityLabel} onClick={onPress} />,
}));
vi.mock("../../lib/openExternalUrl", () => ({
  tryOpenExternalUrl: vi.fn(async () => true),
}));

it("opens a Handoff when the adapter supplied a URL and shows confirmed Sent text", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _restore = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  using _unmount = { [Symbol.dispose]: () => act(() => root.unmount()) };
  const message = {
    id: "row",
    role: "event",
    text: "The build is ready.",
    createdAt: "2026-12-01T10:00:00Z",
    turnRunId: null,
  } satisfies BotChatMessage;
  const handoff = {
    channelId: "lark",
    conversationId: "builds",
    messageId: "origin",
    kind: "handoff",
    channelName: "Lark",
    conversationName: "Builds",
    instructions: "Check the build.",
  } satisfies BotChatEvent;
  const showHandoff = (event: typeof handoff & { openUrl?: string }) =>
    act(() =>
      root.render(
        <BotInboxCard
          row={{ kind: "handoff", id: message.id, message: { ...message, event } }}
          time="10:00"
        />,
      ),
    );

  showHandoff(handoff);
  expect(container.textContent).toContain("Lark · Builds");
  expect(container.textContent).toContain("Check the build.");
  expect(container.querySelector("button")).toBeNull();

  const openUrl = "https://chat.example.com/messages/origin";
  showHandoff({ ...handoff, openUrl });
  act(() =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Open original message"]')!
      .click(),
  );
  expect(tryOpenExternalUrl).toHaveBeenCalledWith(openUrl);

  act(() =>
    root.render(<BotInboxCard row={{ kind: "sent", id: message.id, message }} time="10:00" />),
  );
  expect(container.textContent).toContain("Sent");
  expect(container.textContent).toContain("10:00");
  expect(container.querySelector("[data-lines='2']")?.textContent).toBe(message.text);
});
