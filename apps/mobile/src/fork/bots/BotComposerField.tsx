import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, View } from "react-native";
import Animated from "react-native-reanimated";

import {
  ComposerEditor,
  type ComposerEditorHandle,
  type ComposerEditorSelection,
} from "../../components/ComposerEditor";
import {
  COMPOSER_BOTTOM_GUTTER,
  ComposerSurface,
  INLINE_EDITOR_MIN_WIDTH,
  useCompactComposerEditor,
  useComposerChrome,
  useComposerTextStyle,
} from "../../components/ComposerSurface";
import { ComposerActionButton } from "../../components/ComposerToolbar";
import { AppText as Text } from "../../components/ui/AppText";
import { useComposerTextRole } from "../../features/settings/appearance/useScaledTextRole";
import {
  ComposerDictationButton,
  ComposerDictationError,
  ComposerDictationLevelPill,
  VoiceWaveform,
} from "../../features/voice-input/ComposerDictationControl";
import { useVoiceInputController } from "../../features/voice-input/useVoiceInputController";
import { resolveVoiceComposerPresentation } from "../../features/voice-input/voiceInputPresentation";

import { appAtomRegistry } from "../../state/atom-registry";
import { botComposerFocusAtom } from "../ui/botWidgetActions";

// The thread composer's editor starts after its attachment button; this keeps the same text inset.
const EDITOR_LEADING_INSET = 14;

/**
 * The bot chat's message box: upstream's issue comment box (thread composer chrome, one row that
 * grows with the draft, dictation, round send) with the bot's own draft and attachments.
 */
export function BotComposerField(props: {
  /** Names this draft to dictation, so a recording started here lands here. */
  readonly ownerKey: string;
  readonly label: string;
  readonly blocked: string | null;
  readonly posting: boolean;
  readonly bottomInset: number;
  readonly contentMaxWidth?: number;
  readonly copy: {
    readonly placeholder: string;
    readonly send: string;
    readonly sending: string;
    readonly submit: string;
  };
  readonly draftState: {
    readonly text: string;
    readonly readText: () => string;
    readonly onChangeText: (text: string) => void;
  };
  readonly attachments: {
    readonly strip: ReactNode;
    readonly renderButton: (props: {
      readonly size: ReturnType<typeof useComposerChrome>["controlSize"];
      readonly disabled: boolean;
    }) => ReactNode;
    readonly canSubmit: boolean;
    readonly onPasteImages: (uris: ReadonlyArray<string>) => void;
    readonly onPasteImagesPending: (delta: number) => void;
  };
  readonly stopAction: { readonly pending: boolean; readonly onPress: () => void } | null;
  readonly guardSendPress: boolean;
  /** Resolves true once the message is sent. */
  readonly onSubmit: (body: string) => Promise<boolean>;
  readonly onHeightChange: (height: number) => void;
  readonly onFocusChange: (focused: boolean) => void;
}) {
  const draft = props.draftState.text;
  const readDraft = props.draftState.readText;
  const changeDraft = props.draftState.onChangeText;
  const editorRef = useRef<ComposerEditorHandle>(null);
  const [selection, setSelection] = useState<ComposerEditorSelection>({ start: 0, end: 0 });
  const bodyText = useComposerTextRole();
  const textStyle = useComposerTextStyle(bodyText);
  const chrome = useComposerChrome();
  const [focused, setFocused] = useState(false);
  // Animate only while typing, as the thread composer does; a restored draft lands in place.
  const compactEditor = useCompactComposerEditor(
    bodyText,
    draft.length > 0,
    Platform.OS === "ios" && focused,
  );
  const voiceInput = useVoiceInputController({
    ownerKey: props.ownerKey,
    label: props.label,
    readDraftMessage: readDraft,
    selection,
    disabled: props.blocked !== null,
    hidden: props.blocked !== null,
    onChangeDraftMessage: changeDraft,
    onChangeSelection: setSelection,
  });
  const voicePresentation = resolveVoiceComposerPresentation(voiceInput.state);
  const dictationCoversDraft =
    !voiceInput.draftHadText &&
    (voiceInput.state.phase === "recording" ||
      voiceInput.state.phase === "transcribing" ||
      voiceInput.state.phase === "post-processing");
  const dictationLevelFloats =
    voiceInput.draftHadText &&
    (voiceInput.state.phase === "recording" || voiceInput.state.phase === "transcribing");
  const firstLineHeight = Math.ceil(bodyText.lineHeight);
  const locked = props.posting || voiceInput.blocksSubmission;
  const screenFocused = useIsFocused();
  const focusAtom = botComposerFocusAtom(props.ownerKey);
  const requestFocus = useAtomValue(focusAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the native editor after a widget inserts text
  useEffect(() => {
    if (!requestFocus || !screenFocused || props.blocked !== null || locked) return;
    const frame = requestAnimationFrame(() => {
      const editor = editorRef.current;
      if (!editor) return;
      const end = readDraft().length;
      editor.focus();
      editor.setSelection({ start: end, end });
      appAtomRegistry.set(focusAtom, false);
    });
    return () => cancelAnimationFrame(frame);
  }, [requestFocus, screenFocused, props.blocked, locked, readDraft, focusAtom]);
  const canSend = props.blocked === null && !locked && props.attachments.canSubmit;

  const sending = useRef(false);
  const flushAndSubmit = async () => {
    await editorRef.current?.flushPendingInput();
    await props.onSubmit(readDraft());
  };
  const send = () => {
    if (!canSend || sending.current) return Promise.resolve();
    sending.current = true;
    // `finally` on the promise: the React Compiler does not compile a `try` without a `catch`.
    return flushAndSubmit().finally(() => {
      sending.current = false;
    });
  };
  const stopAction = props.stopAction;
  const primaryButton = stopAction ? (
    <ComposerActionButton
      size={chrome.controlSize}
      accessibilityLabel={stopAction.pending ? "Stopping bot" : "Stop bot"}
      icon="stop.fill"
      variant="danger"
      disabled={stopAction.pending}
      onPress={stopAction.onPress}
    />
  ) : (
    <ComposerActionButton
      size={chrome.controlSize}
      accessibilityLabel={props.posting ? props.copy.sending : props.copy.send}
      icon="arrow.up"
      variant="primary"
      disabled={!canSend}
      onPress={() => {
        if (!props.guardSendPress) void send();
      }}
    />
  );
  const editor = (
    <ComposerEditor
      ref={editorRef}
      multiline
      value={draft}
      readOnly={locked}
      selection={selection}
      onChangeText={(text) => {
        if (!locked) changeDraft(text);
      }}
      onSelectionChange={setSelection}
      onPasteImages={locked ? undefined : props.attachments.onPasteImages}
      onPasteImagesPending={props.attachments.onPasteImagesPending}
      placeholder={props.copy.placeholder}
      onFocus={() => {
        setFocused(true);
        props.onFocusChange(true);
      }}
      onBlur={() => {
        setFocused(false);
        props.onFocusChange(false);
      }}
      onSubmit={() => void send()}
      submitTitle={props.copy.submit}
      {...compactEditor.editorProps}
      textStyle={textStyle}
    />
  );
  const dictationButton = (
    <ComposerDictationButton
      size={chrome.controlSize}
      state={voiceInput.state}
      statusLabel={voicePresentation.statusLabel}
      isAvailable={voiceInput.isAvailable}
      disabled={locked}
      onStart={voiceInput.start}
      onStop={voiceInput.stop}
      onCancel={voiceInput.cancel}
    />
  );
  const coverableEditor = (
    <>
      <View
        collapsable={false}
        accessibilityElementsHidden={dictationCoversDraft}
        importantForAccessibility={dictationCoversDraft ? "no-hide-descendants" : "auto"}
        pointerEvents={dictationCoversDraft ? "none" : "auto"}
        style={{ flex: 1, minHeight: 0, opacity: dictationCoversDraft ? 0 : 1 }}
      >
        {editor}
      </View>
      {dictationCoversDraft ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
          className="absolute inset-x-0 top-0 flex-row items-center"
          style={
            compactEditor.isExpanded
              ? {
                  top: compactEditor.editorProps.contentInsetVertical,
                  height: firstLineHeight,
                }
              : { bottom: 0 }
          }
        >
          <VoiceWaveform audioLevels={voiceInput.audioLevels} height={firstLineHeight} />
        </View>
      ) : null}
    </>
  );

  return (
    <Animated.View
      onLayout={(event) => props.onHeightChange(event.nativeEvent.layout.height)}
      className={Platform.OS === "android" ? "bg-screen px-[12px]" : "px-[12px]"}
      style={{ paddingTop: 6, paddingBottom: props.bottomInset + COMPOSER_BOTTOM_GUTTER }}
    >
      <View
        className={
          Platform.OS === "android"
            ? "hidden"
            : "absolute inset-0 bg-linear-to-b from-screen/0 via-screen/60 to-screen/90"
        }
        pointerEvents="none"
      />
      <View className="w-full self-center" style={{ maxWidth: props.contentMaxWidth }}>
        {dictationLevelFloats ? (
          <View pointerEvents="none" className="absolute inset-x-0 bottom-full z-10 pb-2">
            <ComposerDictationLevelPill audioLevels={voiceInput.audioLevels} />
          </View>
        ) : null}
        <ComposerSurface
          animateLayout={false}
          style={{
            borderRadius: chrome.borderRadius,
            borderCurve: "circular",
            overflow: "hidden",
            paddingVertical: chrome.paddingVertical,
          }}
        >
          {props.blocked !== null ? (
            <View className="h-[44px] flex-row items-center">
              <Text
                className="min-w-0 flex-1 text-base text-foreground-muted"
                style={{ paddingLeft: EDITOR_LEADING_INSET }}
                numberOfLines={1}
                ellipsizeMode="tail"
              >
                {props.blocked}
              </Text>
              {primaryButton}
            </View>
          ) : (
            <>
              <ComposerDictationError
                error={voiceInput.state.phase === "error" ? voiceInput.state.error : null}
                code={voiceInput.state.errorCode}
                onDismiss={voiceInput.cancel}
              />
              {props.attachments.strip}
              <View onLayout={compactEditor.onRowLayout}>
                <View className="flex-row items-end">
                  {props.attachments.renderButton({
                    size: chrome.controlSize,
                    disabled: locked,
                  })}
                  <Animated.View
                    className="min-w-0 flex-1"
                    onLayout={compactEditor.onEditorLayout}
                    style={[
                      { minWidth: compactEditor.isExpanded ? 0 : INLINE_EDITOR_MIN_WIDTH },
                      compactEditor.containerStyle,
                      compactEditor.isExpanded ? { flex: 0, width: 0 } : undefined,
                    ]}
                  />
                  {/* TalkBack orders siblings by position; outside this row the editor reads after Send. */}
                  <Animated.View
                    accessible={dictationCoversDraft || undefined}
                    accessibilityLabel={
                      dictationCoversDraft
                        ? (voicePresentation.statusLabel ?? props.copy.placeholder)
                        : undefined
                    }
                    style={compactEditor.editorStyle}
                  >
                    {coverableEditor}
                  </Animated.View>
                  <View
                    className="min-w-0 shrink flex-row items-center"
                    style={
                      compactEditor.isExpanded ? { flex: 1, justifyContent: "flex-end" } : undefined
                    }
                  >
                    {dictationButton}
                    {primaryButton}
                  </View>
                </View>
              </View>
            </>
          )}
        </ComposerSurface>
      </View>
    </Animated.View>
  );
}
