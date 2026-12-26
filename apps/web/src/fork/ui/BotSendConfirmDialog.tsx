import { useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";

interface Confirmation {
  readonly instanceId: string;
  readonly view: Window;
  readonly botName: string;
  readonly text: string;
  readonly resolve: (confirmed: boolean) => void;
}

let pending: Confirmation | null = null;
const listeners = new Set<() => void>();
const read = () => pending;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const publish = () => {
  for (const listener of listeners) listener();
};

export function isBotSendConfirmActive() {
  return pending !== null;
}

export function confirmBotSend(request: Omit<Confirmation, "resolve">): Promise<boolean> | null {
  if (isBotSendConfirmActive()) return null;
  return new Promise((resolve) => {
    pending = { ...request, resolve };
    publish();
  });
}

function finish(request: Confirmation | null, confirmed: boolean) {
  if (!request || pending !== request) return;
  pending = null;
  request.resolve(confirmed);
  publish();
}

export function cancelBotSend(instanceId: string) {
  if (pending?.instanceId === instanceId) finish(pending, false);
}

export function BotSendConfirmDialog() {
  const request = useSyncExternalStore(subscribe, read);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  return request
    ? createPortal(
        <>
          <div className="relative z-70" ref={setContainer} />
          {container?.ownerDocument === request.view.document ? (
            <AlertDialog open onOpenChange={(open) => !open && finish(request, false)}>
              <AlertDialogPopup portalContainer={container}>
                <AlertDialogHeader>
                  <AlertDialogTitle>Send message to {request.botName}?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Review the message before sending.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <ScrollArea scrollFade>
                  <div className="px-6 pb-4 text-sm whitespace-pre-wrap wrap-anywhere">
                    {request.text}
                  </div>
                </ScrollArea>
                <AlertDialogFooter>
                  <Button variant="outline" onClick={() => finish(request, false)}>
                    Cancel
                  </Button>
                  <Button onClick={() => finish(request, true)}>Send</Button>
                </AlertDialogFooter>
              </AlertDialogPopup>
            </AlertDialog>
          ) : null}
        </>,
        request.view.document.body,
      )
    : null;
}
