import { FORK_UI_MAX_ACTION_TEXT_CHARS } from "@t3tools/fork-client/ui";

type ConfirmDialog = (
  title: string,
  message: string,
  buttons: Array<{ text: string; style?: "cancel"; onPress: () => void }>,
  options: { cancelable: boolean; onDismiss: () => void },
) => void;

export function confirmBotWidgetSend(alert: ConfirmDialog, botName: string, text: string) {
  return new Promise<boolean>((resolve) => {
    alert(
      `Send to ${botName}?`,
      text,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: "Send", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

let confirming = false;

export function createBotWidgetActionController(host: {
  readonly isActive: () => boolean;
  readonly isPosting: () => boolean;
  readonly sendUnavailable: () => "disconnected" | "forbidden" | undefined;
  readonly fill: (text: string) => void;
  readonly confirm: (text: string) => Promise<boolean>;
  readonly send: (text: string) => Promise<unknown>;
}) {
  let lastFill = -Infinity;
  const validText = (text: string) =>
    text.trim() !== "" && text.length <= FORK_UI_MAX_ACTION_TEXT_CHARS;
  const unavailable = () => (host.isActive() ? host.sendUnavailable() : "inactive");
  return {
    fillDraft(raw: string) {
      const now = Date.now();
      if (!host.isActive()) return { ok: false, reason: "inactive" };
      if (host.isPosting()) return { ok: false, reason: "sending" };
      if (!validText(raw)) return { ok: false, reason: "invalid_text" };
      if (now - lastFill < 500) return { ok: false, reason: "cooldown" };
      lastFill = now;
      host.fill(raw.trim());
      return { ok: true };
    },
    async sendMessage(raw: string) {
      if (confirming) return { sent: false, reason: "busy" };
      if (!validText(raw)) return { sent: false, reason: "invalid_text" };
      const reason = unavailable();
      if (reason) return { sent: false, reason };
      const text = raw.trim();
      confirming = true;
      try {
        if (!(await host.confirm(text))) return { sent: false, reason: "cancelled" };
        const changed = unavailable();
        if (changed) return { sent: false, reason: changed };
        await host.send(text);
        return { sent: true };
      } catch {
        return { sent: false, reason: "failed" };
      } finally {
        confirming = false;
      }
    },
  };
}

export function botWidgetDraftSuffix(existing: string, text: string) {
  return existing === "" ? text : `\n\n${text}`;
}
