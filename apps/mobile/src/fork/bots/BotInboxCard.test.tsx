import type { BotChatEvent, BotChatMessage } from "@t3tools/fork-client/bots";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { BotInboxCard } from "./BotInboxCard";

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  Pressable: ({
    accessibilityLabel,
    onPress,
  }: {
    accessibilityLabel: string;
    onPress: () => void;
  }) => <button type="button" aria-label={accessibilityLabel} onClick={onPress} />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, numberOfLines }: { children?: ReactNode; numberOfLines?: number }) => (
    <span data-lines={numberOfLines}>{children}</span>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name, tintColorClassName }: { name: string; tintColorClassName?: string }) => (
    <span data-symbol={name} className={tintColorClassName} />
  ),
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
  const [handoffHeader, handoffBody, handoffFooter] = Array.from(
    container.firstElementChild!.children,
  );
  expect(handoffHeader?.textContent).toBe("Handoff");
  expect(handoffBody?.textContent).toBe("The build is ready.Check the build.");
  expect(handoffFooter?.textContent).toBe("10:00 · Lark · Builds");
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
    root.render(
      <BotInboxCard
        row={{
          kind: "sent",
          id: message.id,
          message: {
            ...message,
            event: {
              kind: "sent",
              channelId: handoff.channelId,
              conversationId: handoff.conversationId,
              messageId: "outgoing",
            },
          },
        }}
        time="10:00"
      />,
    ),
  );
  const [sentHeader, sentBody, sentFooter] = Array.from(container.firstElementChild!.children);
  expect(sentHeader?.textContent).toBe("Sent");
  expect(sentHeader?.querySelector('[data-symbol="checkmark"]')?.className).toBe(
    "accent-adaptive-emerald-700-300",
  );
  expect(sentHeader?.querySelector('[class*="bg-adaptive-emerald"]')).toBeNull();
  expect(sentBody?.querySelector("[data-lines='2']")?.textContent).toBe(message.text);
  expect(sentFooter?.textContent).toBe("10:00");
});
