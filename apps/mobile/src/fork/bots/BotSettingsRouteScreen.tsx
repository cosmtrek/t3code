import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { EnvironmentId, type ModelSelection, type RuntimeMode } from "@t3tools/contracts";
import type { BotSettings, BotWorkspace } from "@t3tools/fork-client/bots";
import { useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Menu } from "../../components/ui/Menu";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsScreen } from "../../features/settings/components/SettingsScreen";
import { SettingsSection } from "../../features/settings/components/SettingsSection";
import { ThreadSettingsPickerScreen } from "../../features/threads/ThreadSettingsSheet";
import { runtimeModeChoicesForSupportedModes } from "../../features/threads/thread-settings-options";
import { cn } from "../../lib/cn";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { resolveProviderOptionDescriptors } from "../../lib/providerOptions";
import { useEnvironmentServerConfig } from "../../state/entities";
import { forkRequest } from "../forkApi";
import { useForkResource } from "../useForkResource";
import { useBotListings, useListedBot } from "./botListings";
import { invalidatesBotWorkspace } from "./botWorkspace";

type BotSettingsParams = { readonly environmentId: string; readonly botId: string };
type BotModelTarget = "bot" | "threads" | "memory";
type BotModelParams = BotSettingsParams & { readonly target: BotModelTarget };

type SettingsPatch = Partial<Omit<BotSettings, "connectors">> & {
  readonly name?: string;
  readonly modelSelection?: ModelSelection;
};

const MODEL_TITLES = { bot: "Bot model", threads: "Thread model", memory: "Memory model" } as const;

/** The server keeps whatever a save leaves out; only the turn budget is always sent. */
function saveBotSettings(
  environmentId: EnvironmentId,
  botId: string,
  settings: BotSettings,
  patch: SettingsPatch,
) {
  const { name, modelSelection, ...settingsPatch } = patch;
  return forkRequest(environmentId, "/bots/settings", {
    method: "POST",
    body: {
      botId,
      ...(name === undefined ? {} : { name }),
      ...(modelSelection === undefined ? {} : { modelSelection }),
      settings: { turnsPerDay: settings.turnsPerDay, ...settingsPatch },
    },
  });
}

function useBotSettingsData(environmentId: EnvironmentId, botId: string) {
  // Watching the listings keeps the bot's name, model and pause state current here.
  useBotListings();
  const bot = useListedBot(environmentId, botId);
  const profile = useForkResource<BotWorkspace>(
    environmentId,
    `/bots/profile?botId=${encodeURIComponent(botId)}`,
    (event) => invalidatesBotWorkspace(event, botId),
  );
  return { bot, profile };
}

function useModelLabel(environmentId: EnvironmentId) {
  const config = useEnvironmentServerConfig(environmentId);
  return (selection: ModelSelection) =>
    buildModelOptions(config, selection, undefined, null).find(
      (option) =>
        option.selection.instanceId === selection.instanceId &&
        option.selection.model === selection.model,
    )?.label ?? selection.model;
}

export function BotSettingsRouteScreen({ route }: StaticScreenProps<BotSettingsParams>) {
  const navigation = useNavigation();
  const m = useMessages();
  const { botId } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const { bot, profile } = useBotSettingsData(environmentId, botId);
  const modelLabel = useModelLabel(environmentId);
  const config = useEnvironmentServerConfig(environmentId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);

  const run = async (task: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError(null);
    try {
      await task();
      profile.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
    lock.current = false;
    setPending(false);
  };

  if (!bot || !profile.data) {
    return (
      <SettingsScreen title="Settings">
        {profile.error ? (
          <Text className="p-5 text-sm text-danger-foreground">{profile.error.message}</Text>
        ) : (
          <AppActivityIndicator className="my-8" colorClassName="accent-icon" />
        )}
      </SettingsScreen>
    );
  }

  const { settings, turnsToday } = profile.data.bot;
  const save = (patch: SettingsPatch) =>
    run(() => saveBotSettings(environmentId, botId, settings, patch));
  const openModel = (target: BotModelTarget) =>
    navigation.dispatch(StackActions.push("BotModel", { environmentId, botId, target }));
  const supportedModes = buildModelOptions(config, bot.modelSelection, undefined, null).find(
    (option) =>
      option.selection.instanceId === bot.modelSelection.instanceId &&
      option.selection.model === bot.modelSelection.model,
  )?.supportedRuntimeModes;
  const modes = runtimeModeChoicesForSupportedModes(supportedModes);
  const modeLabel = (mode: RuntimeMode) => {
    const choice = modes.find((entry) => entry.mode === mode);
    return choice ? m(choice.label) : mode;
  };

  return (
    <SettingsScreen title="Settings">
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4 pb-10"
      >
        <SettingsSection title="General">
          <ValueRow
            label="Name"
            value={bot.name}
            disabled={pending}
            onPress={() =>
              Dialog.prompt({
                title: "Rename bot",
                initialValue: bot.name,
                confirmText: "Save",
                onConfirm: (value) => {
                  const name = value.trim();
                  if (name !== "" && name !== bot.name) void save({ name });
                },
              })
            }
          />
          <ListToggleRow
            label="Running"
            {...(bot.paused ? { description: "Paused. It runs nothing until resumed." } : {})}
            value={!bot.paused}
            disabled={pending}
            onValueChange={(running) =>
              void run(() =>
                forkRequest(environmentId, "/bots/pause", {
                  method: "POST",
                  body: { botId, paused: !running },
                }),
              )
            }
          />
        </SettingsSection>
        <SettingsSection title="Models">
          <ValueRow
            label="Bot"
            value={modelLabel(bot.modelSelection)}
            disabled={pending}
            onPress={() => openModel("bot")}
          />
          <ValueRow
            label="Threads"
            value={settings.threadModel === null ? "Same as bot" : modelLabel(settings.threadModel)}
            disabled={pending}
            onPress={() => openModel("threads")}
            {...(settings.threadModel === null
              ? {}
              : {
                  onReset: () => void save({ threadModel: null }),
                  resetLabel: "Use the bot's model for threads it starts",
                })}
          />
          <ValueRow
            label="Memory"
            value={settings.memoryModel === null ? "Same as bot" : modelLabel(settings.memoryModel)}
            disabled={pending}
            onPress={() => openModel("memory")}
            {...(settings.memoryModel === null
              ? {}
              : {
                  onReset: () => void save({ memoryModel: null }),
                  resetLabel: "Use the bot's model for memory",
                })}
          />
        </SettingsSection>
        <SettingsSection title="Limits">
          <Menu
            actions={modes.map((choice) => ({
              id: choice.mode,
              title: m(choice.label),
              state: choice.mode === settings.runtimeMode ? "on" : undefined,
            }))}
            onPressAction={({ nativeEvent }) => {
              const choice = modes.find((entry) => entry.mode === nativeEvent.event);
              if (choice && choice.mode !== settings.runtimeMode) {
                void save({ runtimeMode: choice.mode });
              }
            }}
          >
            <ValueRow
              label="Permission mode"
              value={modeLabel(settings.runtimeMode)}
              disabled={pending}
              chevron="chevron.down"
            />
          </Menu>
          <ValueRow
            label="Turns a day"
            value={`${settings.turnsPerDay} · ${turnsToday} used today`}
            disabled={pending}
            onPress={() =>
              Dialog.prompt({
                title: "Turns a day",
                message: "From 1 to 10,000.",
                initialValue: String(settings.turnsPerDay),
                confirmText: "Save",
                onConfirm: (value) => {
                  const turnsPerDay = Number(value.trim());
                  if (!Number.isInteger(turnsPerDay) || turnsPerDay < 1 || turnsPerDay > 10_000) {
                    Dialog.alert("Turns a day", "Give 1 to 10,000 turns a day.");
                  } else if (turnsPerDay !== settings.turnsPerDay) {
                    void save({ turnsPerDay });
                  }
                },
              })
            }
          />
        </SettingsSection>
        {error ? (
          <Text
            accessibilityLiveRegion="polite"
            selectable
            className="px-2 text-sm text-danger-foreground"
          >
            {error}
          </Text>
        ) : null}
        <SettingsSection footer="Deletes its chat, workspace, and instructions.">
          <ListActionRow
            label="Delete bot"
            tone="danger"
            loading={pending}
            onPress={() =>
              Dialog.confirm({
                title: `Delete ${bot.name}?`,
                message: "Deletes its chat, workspace, and instructions.",
                confirmText: "Delete",
                destructive: true,
                onConfirm: () =>
                  void run(async () => {
                    await forkRequest(environmentId, "/bots/delete", {
                      method: "POST",
                      body: { botId },
                    });
                    navigation.dispatch(StackActions.popToTop());
                  }),
              })
            }
          />
        </SettingsSection>
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function ValueRow(props: {
  readonly label: string;
  readonly value: string;
  readonly disabled?: boolean;
  readonly onPress?: () => void;
  readonly onReset?: () => void;
  readonly resetLabel?: string;
  readonly chevron?: "chevron.right" | "chevron.down";
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.label}, ${props.value}`}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={cn(
        "min-h-14 flex-row items-center gap-3 bg-grouped-card px-4 py-3 active:opacity-70",
        props.disabled && "opacity-45",
      )}
    >
      <Text textRole="body" className="text-foreground">
        {props.label}
      </Text>
      <Text
        textRole="footnote"
        className="min-w-0 flex-1 text-right text-foreground-muted"
        numberOfLines={1}
      >
        {props.value}
      </Text>
      {props.onReset ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={props.resetLabel}
          hitSlop={8}
          disabled={props.disabled}
          onPress={props.onReset}
          className="active:opacity-70"
        >
          <SymbolView
            name="arrow.uturn.backward"
            size={14}
            tintColorClassName="accent-icon"
            type="monochrome"
          />
        </Pressable>
      ) : null}
      <SymbolView
        name={props.chevron ?? "chevron.right"}
        size={14}
        tintColorClassName="accent-chevron"
        type="monochrome"
      />
    </Pressable>
  );
}

/** Each pick saves at once, in order; the sheet shows the latest pick before the server echoes it. */
export function BotModelRouteScreen({ route }: StaticScreenProps<BotModelParams>) {
  const navigation = useNavigation();
  const { botId, target } = route.params;
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const { bot, profile } = useBotSettingsData(environmentId, botId);
  const config = useEnvironmentServerConfig(environmentId);
  const [picked, setPicked] = useState<{
    readonly model?: ModelSelection;
    readonly runtimeMode?: RuntimeMode;
  }>({});
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const settings = profile.data?.bot.settings;
  const saved =
    bot === undefined || settings === undefined
      ? null
      : target === "bot"
        ? bot.modelSelection
        : ((target === "threads" ? settings.threadModel : settings.memoryModel) ??
          bot.modelSelection);
  const selectedModel = picked.model ?? saved;
  const models = buildModelOptions(config, selectedModel, undefined, null);
  const selectedOption = models.find(
    (option) =>
      option.selection.instanceId === selectedModel?.instanceId &&
      option.selection.model === selectedModel.model,
  );

  if (!settings || !selectedModel) {
    return (
      <View className="flex-1 items-center justify-center bg-sheet">
        <AppActivityIndicator colorClassName="accent-icon" />
      </View>
    );
  }

  const save = (patch: SettingsPatch) => {
    queue.current = queue.current
      .then(() => saveBotSettings(environmentId, botId, settings, patch))
      .catch((cause: unknown) =>
        Dialog.alert(
          `Could not save the ${MODEL_TITLES[target].toLowerCase()}`,
          cause instanceof Error ? cause.message : String(cause),
        ),
      );
  };
  const pickModel = (model: ModelSelection) => {
    setPicked((current) => ({ ...current, model }));
    save(
      target === "bot"
        ? { modelSelection: model }
        : target === "threads"
          ? { threadModel: model }
          : { memoryModel: model },
    );
  };

  return (
    <ThreadSettingsPickerScreen
      environmentId={environmentId}
      projectId={null}
      cwd={null}
      providerGroups={groupByProvider(models)}
      selectedModel={selectedModel}
      prompt=""
      onPromptChange={() => {}}
      onSelectModel={(option) => pickModel(option.selection)}
      optionDescriptors={resolveProviderOptionDescriptors({
        capabilities: selectedOption?.capabilities,
        selections: selectedModel.options,
      })}
      onUpdateOptionSelections={(options) => pickModel({ ...selectedModel, options })}
      runtimeMode={picked.runtimeMode ?? settings.runtimeMode}
      onUpdateRuntimeMode={(runtimeMode) => {
        setPicked((current) => ({ ...current, runtimeMode }));
        save({ runtimeMode });
      }}
      onClose={() => navigation.goBack()}
    />
  );
}
