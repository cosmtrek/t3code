import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useState } from "react";

import { forkRequest } from "../forkApi";
import { readBotWidgetState } from "./botWidgetStateStore";

import { verifyBotAttachment, type BotAttachmentRoute } from "./verifyBotAttachment";

export function useVerifiedBotAttachment(
  environmentId: EnvironmentId | null,
  route: BotAttachmentRoute,
) {
  const { attachmentId, forkBotId, forkMessageId, forkWidgetId, forkSandboxVersion } = route;
  const key = JSON.stringify([
    environmentId,
    attachmentId,
    forkBotId,
    forkMessageId,
    forkWidgetId,
    forkSandboxVersion,
  ]);
  const [verified, setVerified] = useState<{
    key: string;
    value: Awaited<ReturnType<typeof verifyBotAttachment>>;
  }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- verifies the route against the environment before enabling document privileges
  useEffect(() => {
    if (!environmentId || !forkBotId || !forkMessageId) return;
    const abort = new AbortController();
    const params = {
      attachmentId,
      forkBotId,
      forkMessageId,
      ...(forkWidgetId === undefined ? {} : { forkWidgetId }),
      ...(forkSandboxVersion === undefined ? {} : { forkSandboxVersion }),
    };
    void verifyBotAttachment(environmentId, params, abort.signal, {
      request: forkRequest,
      readWidget: readBotWidgetState,
    }).then(
      (value) => {
        if (!abort.signal.aborted) setVerified({ key, value });
      },
      () => {
        if (!abort.signal.aborted) setVerified({ key, value: null });
      },
    );
    return () => abort.abort();
  }, [
    key,
    environmentId,
    attachmentId,
    forkBotId,
    forkMessageId,
    forkWidgetId,
    forkSandboxVersion,
  ]);
  return verified?.key === key ? verified.value : undefined;
}
