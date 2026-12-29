import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { ProjectId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  ContinueInThreadOptions,
  ContinueInThreadOwnership,
  ContinueInThreadRequest,
  ContinueInThreadResponse,
  ContinueInThreadScope,
} from "@t3tools/fork-client/bots";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { buildModelOptions, serverConfigForCwd } from "../../lib/modelOptions";
import { useEnvironmentServerConfig } from "../../state/entities";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { asForkError, forkRequest } from "../forkApi";
import { GROUP_RADIUS } from "./BotCard";

export type ContinueInThreadTarget = {
  readonly messageId: string;
  readonly contextLabel: string;
  readonly preview: string;
};

type Picker = "Where" | "Project" | "Model";

type SheetProps = {
  readonly environmentId: EnvironmentId;
  readonly botId: string;
  readonly botName: string;
  readonly target: ContinueInThreadTarget;
  readonly onClose: () => void;
  readonly onStarted: (threadId: string, ownership: ContinueInThreadOwnership) => void;
};

export function ContinueInThreadSheet({
  environmentId,
  botId,
  botName,
  target,
  onClose,
  onStarted,
}: SheetProps) {
  const { messageId } = target;
  const { bottom, top } = useSafeAreaInsets();
  const config = useEnvironmentServerConfig(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [read, setRead] = useState<{ options: ContinueInThreadOptions } | { error: string } | null>(
    null,
  );
  const [scope, setScope] = useState<ContinueInThreadScope>("message");
  const [ownership, setOwnership] = useState<ContinueInThreadOwnership>("bot");
  const [projectId, setProjectId] = useState<string | null>(null);
  const [model, setModel] = useState<ModelSelection | null>(null);
  const [expandedPicker, setExpandedPicker] = useState<Picker | null>(null);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const submitPending = useRef(false);
  const mounted = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps late launch results from navigating an unmounted sheet
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads launch options for the selected Bot message
  useEffect(() => {
    if (read !== null) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ botId, messageId });
    void forkRequest<ContinueInThreadOptions>(environmentId, `/bots/continue-options?${query}`, {
      signal: controller.signal,
    }).then(
      (options) => {
        if (!controller.signal.aborted) setRead({ options });
      },
      (cause: unknown) => {
        if (!controller.signal.aborted) setRead({ error: asForkError(cause).message });
      },
    );
    return () => controller.abort();
  }, [environmentId, botId, messageId, read]);

  const options = read && "options" in read ? read.options : null;
  const project = options?.projects.find(
    (entry) => entry.id === (projectId ?? options.defaultProjectId),
  );
  const modelOptions = project
    ? buildModelOptions(
        serverConfigForCwd(config, project.workspaceRoot),
        project.defaultModel,
        undefined,
        ProjectId.make(project.id),
      )
    : [];
  const selection = model ?? project?.defaultModel ?? null;
  const selectedOption = modelOptions.find(
    ({ selection: candidate }) =>
      candidate.instanceId === selection?.instanceId && candidate.model === selection.model,
  );
  const isOptionUnavailable = (option: (typeof modelOptions)[number]) =>
    option.isUnavailable === true ||
    option.providerSubProviders?.some(
      (subProvider) =>
        subProvider.name === option.subtitle && subProvider.unavailableReason !== undefined,
    ) === true;
  const modelLabel = selectedOption?.shortName ?? selectedOption?.label ?? selection?.model;
  const validModel = config
    ? selectedOption !== undefined && !isOptionUnavailable(selectedOption)
    : model === null && selection !== null;
  const canStart = canOperate && !!project && validModel;
  const togglePicker = (picker: Picker) => {
    setExpandedPicker((current) => (current === picker ? null : picker));
  };
  const botThreadLabel = `${botName} thread`;
  const scopeLabel = scope === "message" ? "This message" : "Recent messages";

  const close = () => {
    if (!submitPending.current) onClose();
  };

  const start = async () => {
    if (
      !canStart ||
      !options ||
      !project ||
      submitPending.current ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }
    const body: ContinueInThreadRequest = {
      botId,
      messageId,
      projectId: project.id,
      modelSelection: model,
      workspaceStrategy: options.defaultWorkspaceStrategy,
      ownership,
      scope,
      note: note.trim(),
    };
    submitPending.current = true;
    setSubmitting(true);
    setSubmitError(null);
    let result: ContinueInThreadResponse;
    try {
      result = await forkRequest<ContinueInThreadResponse>(
        environmentId,
        "/bots/continue-in-thread",
        {
          method: "POST",
          body,
        },
      );
    } catch (cause) {
      if (!mounted.current) return;
      submitPending.current = false;
      setSubmitting(false);
      setSubmitError(asForkError(cause).message);
      return;
    }
    if (mounted.current) onStarted(result.threadId, ownership);
  };

  return (
    <Modal transparent animationType="slide" onRequestClose={close}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        className="flex-1 justify-end bg-backdrop"
        style={{ paddingTop: top }}
      >
        <View
          accessibilityViewIsModal
          className="w-full max-w-xl shrink self-center rounded-t-3xl bg-sheet-solid"
          style={{ paddingBottom: Math.max(bottom, 12) }}
        >
          <View className="flex-row items-center justify-between gap-3 px-4 pt-2">
            <Text className="shrink font-t3-semibold text-lg text-foreground">
              Continue in thread
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={close}
              disabled={submitting}
              className="min-h-11 justify-center px-2 active:opacity-70 disabled:opacity-50"
            >
              <Text className="text-sm text-foreground-muted">Cancel</Text>
            </Pressable>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            className="shrink"
            contentContainerClassName="gap-3 px-4 pb-3"
          >
            <View className="items-start gap-1 border-l-2 border-border pl-3">
              <Text numberOfLines={1} className="max-w-full font-t3-medium text-xs text-foreground">
                {botName} · {target.contextLabel}
              </Text>
              <Text numberOfLines={1} className="max-w-full text-sm text-foreground-muted">
                {target.preview || "Bot message"}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Scope: ${scopeLabel}`}
                accessibilityHint={
                  scope === "message" ? "Include recent messages" : "Use only this message"
                }
                disabled={submitting}
                onPress={() => setScope(scope === "message" ? "recent" : "message")}
                className="min-h-9 justify-center active:opacity-70"
              >
                <Text className="rounded-full bg-foreground/8 px-2.5 py-1 text-xs text-foreground">
                  {scopeLabel}
                </Text>
              </Pressable>
            </View>
            {read === null ? (
              <AppActivityIndicator colorClassName="accent-icon" />
            ) : "error" in read ? (
              <View className="gap-1">
                <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
                  {read.error}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setRead(null)}
                  className="min-h-9 justify-center self-start active:opacity-70"
                >
                  <Text className="text-sm text-foreground">Retry</Text>
                </Pressable>
              </View>
            ) : (
              <View className="gap-0.5 bg-grouped-card" style={{ borderRadius: GROUP_RADIUS }}>
                <ChoiceRow
                  label="Where"
                  expanded={expandedPicker === "Where"}
                  onToggle={togglePicker}
                  onCollapse={() => setExpandedPicker(null)}
                  value={ownership === "bot" ? botThreadLabel : "Standalone thread"}
                  selected={ownership}
                  disabled={submitting}
                  choices={[
                    { id: "bot", title: botThreadLabel },
                    { id: "standalone", title: "Standalone thread" },
                  ]}
                  onChange={(id) => setOwnership(id === "standalone" ? "standalone" : "bot")}
                />
                <ChoiceRow
                  label="Project"
                  expanded={expandedPicker === "Project"}
                  onToggle={togglePicker}
                  onCollapse={() => setExpandedPicker(null)}
                  value={project?.title ?? "No active projects"}
                  selected={project?.id}
                  disabled={submitting}
                  choices={read.options.projects}
                  onChange={(id) => {
                    if (id === project?.id) return;
                    setProjectId(id);
                    setModel(null);
                  }}
                />
                <ChoiceRow
                  label="Model"
                  expanded={expandedPicker === "Model"}
                  onToggle={togglePicker}
                  onCollapse={() => setExpandedPicker(null)}
                  value={
                    modelLabel ?? (modelOptions.length > 0 ? "Choose model" : "No models available")
                  }
                  selected={selectedOption?.key}
                  disabled={submitting}
                  choices={modelOptions.map((option) => ({
                    id: option.key,
                    title: option.label,
                    subtitle: option.providerLabel,
                    disabled: isOptionUnavailable(option),
                  }))}
                  onChange={(id) => {
                    const option = modelOptions.find((entry) => entry.key === id);
                    if (option && !isOptionUnavailable(option)) {
                      const fallback = project?.defaultModel;
                      setModel(
                        fallback?.instanceId === option.selection.instanceId &&
                          fallback.model === option.selection.model
                          ? null
                          : option.selection,
                      );
                    }
                  }}
                />
              </View>
            )}
            <AppTextInput
              accessibilityLabel="Optional note"
              placeholder="Optional note, or leave blank to break down next steps."
              placeholderTextColorClassName="accent-foreground-muted"
              className="min-h-16 rounded-xl border border-border px-3 py-2 text-sm text-foreground"
              textAlignVertical="top"
              multiline
              autoFocus
              editable={!submitting}
              maxLength={4000}
              value={note}
              onChangeText={setNote}
            />
            {submitError ? (
              <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
                {submitError}
              </Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: !canStart || submitting, busy: submitting }}
              disabled={!canStart || submitting}
              onPress={() => void start()}
              className="min-h-11 flex-row items-center justify-center gap-2 rounded-full bg-prominent-action px-5 active:opacity-70 disabled:opacity-50"
            >
              {submitting ? (
                <AppActivityIndicator colorClassName="accent-prominent-action-foreground" />
              ) : null}
              <Text className="font-t3-medium text-sm text-prominent-action-foreground">Start</Text>
            </Pressable>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function ChoiceRow(props: {
  readonly label: Picker;
  readonly value: string;
  readonly expanded: boolean;
  readonly onToggle: (picker: Picker) => void;
  readonly onCollapse: () => void;
  readonly selected: string | undefined;
  readonly choices: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly subtitle?: string;
    readonly disabled?: boolean;
  }>;
  readonly disabled: boolean;
  readonly onChange: (id: string) => void;
}) {
  const disabled = props.disabled || props.choices.length === 0;
  const expanded = !disabled && props.expanded;
  const content = (
    <>
      <Text className="text-sm text-foreground">{props.label}</Text>
      <Text numberOfLines={1} className="min-w-0 flex-1 text-right text-sm text-foreground-muted">
        {props.value}
      </Text>
      {!disabled ? (
        <SymbolView
          name={expanded ? "chevron.up" : "chevron.down"}
          size={11}
          tintColorClassName="accent-icon-muted"
        />
      ) : null}
    </>
  );
  const rowClass = "min-h-11 flex-row items-center gap-2 rounded-lg px-3";
  if (disabled) return <View className={rowClass}>{content}</View>;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${props.label}: ${props.value}`}
        accessibilityState={{ expanded }}
        onPress={() => props.onToggle(props.label)}
        className={`${rowClass} active:bg-row-hover`}
      >
        {content}
      </Pressable>
      {expanded ? (
        <View className="gap-0.5 px-3 pb-1">
          {props.choices.map((choice) => {
            const selected = choice.id === props.selected;
            return (
              <Pressable
                key={choice.id}
                accessibilityRole="button"
                accessibilityState={{ selected, disabled: choice.disabled === true }}
                disabled={choice.disabled}
                onPress={() => {
                  props.onChange(choice.id);
                  props.onCollapse();
                }}
                className="min-h-11 flex-row items-center gap-2 rounded-lg px-3 py-1.5 active:bg-row-hover disabled:opacity-50"
              >
                <View className="min-w-0 flex-1">
                  <Text className="text-sm text-foreground">{choice.title}</Text>
                  {choice.subtitle ? (
                    <Text className="text-xs text-foreground-muted">{choice.subtitle}</Text>
                  ) : null}
                </View>
                {selected ? (
                  <SymbolView name="checkmark" size={13} tintColorClassName="accent-icon" />
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}
