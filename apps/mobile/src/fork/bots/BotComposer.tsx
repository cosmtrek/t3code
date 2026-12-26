import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { showBotComposerStop, useBotComposerStop } from "@t3tools/fork-client/botComposerStop";
import type { PendingBotMessage } from "@t3tools/fork-client/bots";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { ComposerAttachmentStrip } from "../../components/ComposerAttachmentStrip";
import type { FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { BotComposerField } from "./BotComposerField";
import { ComposerAttachmentButton } from "../../features/threads/ComposerAttachmentButton";
import { appAtomRegistry } from "../../state/atom-registry";
import { composerAttachmentUploadsAtom } from "../../state/composer-attachment-uploads";
import { abortComposerDraftOperations } from "../../state/composerDraftOperations";
import { useEnvironmentServerConfig } from "../../state/entities";
import { environmentServerConfigsAtom } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useComposerAttachmentActions } from "../../state/use-composer-attachment-actions";
import {
  clearComposerDraftContent,
  composerDraftsLoadedAtom,
  getComposerDraftSnapshot,
  removeComposerDraftAttachment,
  setComposerDraftText,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { workspaceConnections } from "../../state/workspace";
import { asForkError } from "../forkApi";
import { canSendBotDraft, sendBotDraft } from "./botComposerSend";
import { botDraftKey } from "./botDraftKey";

const postingDraftKeysAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(Atom.keepAlive);
const postingAtom = Atom.family((key: string) =>
  Atom.map(postingDraftKeysAtom, (keys) => keys.has(key)),
);

function setPosting(key: string, posting: boolean) {
  appAtomRegistry.update(postingDraftKeysAtom, (keys) => {
    const next = new Set(keys);
    if (posting) next.add(key);
    else next.delete(key);
    return next;
  });
}

export function BotComposer(props: {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly botName: string | undefined;
  readonly workingSince: string | null;
  readonly onStop: (() => void) | undefined;
  readonly bottomInset: number;
  readonly contentMaxWidth: number | undefined;
  readonly onFocusChange: (focused: boolean) => void;
  readonly onPressPreview: (source: FilePreviewSource) => void;
  readonly onPending: (entry: PendingBotMessage) => void;
  readonly onSent: (key: string, messageId: string) => void;
  readonly onError: (message: string | null, pendingKey?: string) => void;
}) {
  const { environmentId, botId } = props;
  const key = botDraftKey(environmentId, botId);
  const navigation = useNavigation();
  const draft = useComposerDraft(key);
  const draftsLoaded = useAtomValue(composerDraftsLoadedAtom);
  const config = useEnvironmentServerConfig(environmentId);
  const connected = useRemoteEnvironmentRuntime(environmentId)?.connectionState === "connected";
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const uploads = useAtomValue(composerAttachmentUploadsAtom);
  const posting = useAtomValue(postingAtom(key));
  const intakeRef = useRef({ pickers: 0, images: 0 });
  const [intake, setIntake] = useState({ pickers: 0, images: 0 });
  const changeIntake = (kind: "pickers" | "images", delta: number) => {
    const current = intakeRef.current;
    const next = { ...current, [kind]: Math.max(0, current[kind] + delta) };
    intakeRef.current = next;
    setIntake(next);
  };
  const preparing = intake.pickers + intake.images > 0;
  const stop = useBotComposerStop(props.workingSince, props.onStop);
  const hasDraftContent = draft.text.trim() !== "" || draft.attachments.length > 0 || preparing;
  const showStop =
    draftsLoaded &&
    props.onStop !== undefined &&
    showBotComposerStop(props.workingSince, hasDraftContent, stop.phase);
  const canAttach = draftsLoaded && connected && canOperate && config !== null;
  const actions = useComposerAttachmentActions({
    draftKey: key,
    serverConfig: config,
    locked: !canAttach || posting,
    appendReference: false,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels native attachment intake when the composer leaves this draft
  useEffect(() => () => abortComposerDraftOperations(key), [key]);
  const withIntake = async (
    kind: "pickers" | "images",
    count: number,
    action: () => Promise<unknown>,
  ) => {
    if (!canAttach || appAtomRegistry.get(postingAtom(key))) return;
    changeIntake(kind, count);
    await action()
      .catch((cause: unknown) => props.onError(asForkError(cause).message))
      .finally(() => changeIntake(kind, -count));
  };
  const submit = async () => {
    const atom = postingAtom(key);
    if (appAtomRegistry.get(atom) || intakeRef.current.pickers + intakeRef.current.images > 0) {
      return false;
    }
    const snapshot = getComposerDraftSnapshot(key);
    if (
      !canSendBotDraft({
        draft: snapshot,
        environmentId,
        connected: appAtomRegistry
          .get(workspaceConnections.environmentsAtom)
          .some(
            (entry) =>
              entry.environmentId === environmentId && entry.connectionState === "connected",
          ),
        canOperate: readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
        config: appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId),
        uploads: appAtomRegistry.get(composerAttachmentUploadsAtom),
      })
    )
      return false;

    setPosting(key, true);
    props.onError(null);
    let pendingKey: string | undefined;
    return sendBotDraft({
      environmentId,
      botId,
      draft: snapshot,
      onPending: (entry) => {
        pendingKey = entry.key;
        props.onPending(entry);
      },
    })
      .then(
        (messageId) => {
          clearComposerDraftContent(key);
          if (pendingKey !== undefined) props.onSent(pendingKey, messageId);
          return true;
        },
        (cause: unknown) => {
          if (
            pendingKey !== undefined &&
            getComposerDraftSnapshot(key).text === snapshot.text &&
            getComposerDraftSnapshot(key).attachments.length === snapshot.attachments.length
          ) {
            clearComposerDraftContent(key);
          }
          props.onError(asForkError(cause).message, pendingKey);
          return false;
        },
      )
      .finally(() => setPosting(key, false));
  };

  return (
    <BotComposerField
      ownerKey={key}
      label={props.botName ?? "Bot"}
      blocked={draftsLoaded ? null : "Loading draft…"}
      posting={posting}
      bottomInset={props.bottomInset}
      contentMaxWidth={props.contentMaxWidth}
      copy={{
        placeholder: props.botName ? `Message ${props.botName}` : "Message",
        send: "Send message",
        sending: "Sending message",
        submit: "Send",
      }}
      draftState={{
        text: draft.text,
        readText: () => getComposerDraftSnapshot(key).text,
        onChangeText: (text) => {
          if (!appAtomRegistry.get(postingAtom(key))) setComposerDraftText(key, text);
        },
      }}
      attachments={{
        canSubmit:
          !preparing &&
          canSendBotDraft({ draft, environmentId, connected, canOperate, config, uploads }),
        renderButton: ({ size, disabled }) => (
          <ComposerAttachmentButton
            size={size}
            disabled={disabled || !canAttach || preparing}
            supportsFiles={config !== null}
            onPickMedia={(source) =>
              withIntake("pickers", 1, () => actions.onPickDraftMedia(source))
            }
            onPickFiles={() => withIntake("pickers", 1, actions.onPickDraftFiles)}
          />
        ),
        strip:
          draft.attachments.length > 0 || intake.images > 0 ? (
            <View className="px-[14px] pb-2.5 pt-2">
              <ComposerAttachmentStrip
                environmentId={environmentId}
                attachments={draft.attachments}
                pendingImageCount={intake.images}
                onRemove={(id) => {
                  if (!appAtomRegistry.get(postingAtom(key)))
                    removeComposerDraftAttachment(key, id);
                }}
                onPressPreview={posting ? undefined : props.onPressPreview}
                onPressDocument={
                  posting
                    ? undefined
                    : (attachment) =>
                        navigation.navigate("NewTaskAttachment", {
                          environmentId,
                          draftKey: key,
                          attachmentId: attachment.id,
                          name: attachment.name,
                          mimeType: attachment.mimeType,
                          sizeBytes: String(attachment.sizeBytes),
                        })
                }
              />
            </View>
          ) : null,
        onPasteImages: (uris) =>
          void withIntake("images", uris.length, () => actions.onNativePasteImages(uris)),
        onPasteImagesPending: (delta) => changeIntake("images", delta),
      }}
      stopAction={
        showStop ? { pending: stop.phase === "pending", onPress: stop.requestStop } : null
      }
      guardSendPress={stop.phase === "landed"}
      onSubmit={submit}
      onHeightChange={() => undefined}
      onFocusChange={props.onFocusChange}
    />
  );
}
