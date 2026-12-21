import { useEffect, useState } from "react";
import { Alert, Share, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { SettingsSection } from "../../features/settings/components/SettingsSection";
import { SettingsSwitchRow } from "../../features/settings/components/SettingsSwitchRow";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { getCrashReporter } from "./nativeCrashReporter";
import { changeLocalCrashRecording, scanLocalExits } from "./recordCrash";

interface Report {
  readonly fileName: string;
  readonly json: string;
  readonly title: string;
  readonly details: string;
  readonly summary: string;
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function label(value: unknown, fallback: string) {
  return typeof value === "string" || typeof value === "number" ? String(value) : fallback;
}

function describe(file: { fileName: string; json: string }): Report | null {
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(file.json);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    data = object(parsed);
  } catch {
    return null;
  }
  const app = object(data.app);
  const details = object(data.error);
  const exit = object(data.exitInfo);
  const kind = {
    js: data.fatal ? "Fatal JavaScript error" : "JavaScript error",
    render: "Render error",
    rejection: "Unhandled rejection",
    jvm: "Android crash",
    android_exit: "Android process exit",
  };
  const title =
    typeof data.kind === "string" && Object.hasOwn(kind, data.kind)
      ? kind[data.kind as keyof typeof kind]
      : "Crash report";
  const date = new Date(label(data.occurredAt, ""));
  const occurredAt = Number.isNaN(date.getTime()) ? "Unknown time" : date.toLocaleString();
  const version = label(app.version, "unknown");
  const build = label(app.buildNumber, "unknown");
  const message = label(details.message ?? exit.description ?? exit.reasonName, "").slice(0, 180);
  return {
    ...file,
    title,
    details: JSON.stringify(data, null, 2),
    summary: [occurredAt, `Version ${version} · Build ${build}`, message]
      .filter(Boolean)
      .join("\n"),
  };
}

export function ForkLocalCrashLogsSection() {
  const [reports, setReports] = useState<Report[] | null>(null);
  const [recording, setRecording] = useState<boolean | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the native crash queue when Diagnostics opens
  useEffect(() => {
    let active = true;
    const native = getCrashReporter();
    if (!native) return;
    void native
      .isRecordingEnabledAsync()
      .then((enabled) => {
        if (active) setRecording(enabled);
      })
      .catch(() => undefined);
    void scanLocalExits()
      .then(() => native.listCrashReportsAsync())
      .then((files) => {
        if (active) setReports(files.map(describe).filter((report) => report !== null));
      })
      .catch(() => {
        if (active) setUnavailable(true);
      });
    return () => {
      active = false;
    };
  }, []);

  if (!getCrashReporter()) return null;

  const copy = (report: Report) =>
    void tryCopyTextWithHaptic(report.json, { target: "local crash log" });
  const changeRecording = async (enabled: boolean) => {
    setBusy(true);
    if (await changeLocalCrashRecording(enabled)) {
      setRecording(enabled);
    } else {
      Alert.alert("Could not save crash log setting.");
    }
    setBusy(false);
  };
  const clear = () => {
    Alert.alert(
      "Clear all local crash logs?",
      "Previously saved logs will be deleted from this device.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear all",
          style: "destructive",
          onPress: () => {
            const native = getCrashReporter();
            if (!native) return;
            setClearing(true);
            void native
              .clearCrashReportsAsync()
              .then(
                async () => {
                  setReports([]);
                  setExpanded(null);
                  setUnavailable(false);
                  try {
                    const files = await native.listCrashReportsAsync();
                    setReports(files.map(describe).filter((report) => report !== null));
                  } catch {
                    setUnavailable(true);
                  }
                },
                () => Alert.alert("Could not clear local crash logs."),
              )
              .finally(() => setClearing(false));
          },
        },
      ],
    );
  };
  const latest = reports?.[0];

  return (
    <SettingsSection title="Local crash logs">
      <SettingsSwitchRow
        icon="doc.text"
        label="Record local crash logs"
        value={recording ?? true}
        disabled={recording === null || busy}
        onValueChange={(value) => void changeRecording(value)}
      />
      <Text className="px-4 py-3 text-sm text-foreground-muted">
        {unavailable
          ? "Could not read local crash logs."
          : reports === null
            ? "Reading local crash logs…"
            : reports.length === 0
              ? "No local crash logs recorded."
              : `${reports.length} saved ${reports.length === 1 ? "log" : "logs"}`}
      </Text>
      {latest ? (
        <ListActionRow icon="doc.on.doc" label="Copy latest" onPress={() => copy(latest)} />
      ) : null}
      <ListActionRow
        icon="trash"
        label="Clear all"
        tone="danger"
        loading={clearing}
        disabled={reports === null && !unavailable}
        onPress={clear}
      />
      {reports?.map((report) => (
        <View key={report.fileName}>
          <ListActionRow
            icon={expanded === report.fileName ? "chevron.up" : "chevron.down"}
            label={report.title}
            description={report.summary}
            onPress={() => setExpanded(expanded === report.fileName ? null : report.fileName)}
          />
          {expanded === report.fileName ? (
            <>
              <Text selectable className="px-4 py-3 font-mono text-xs text-foreground">
                {report.details}
              </Text>
              <ListActionRow icon="doc.on.doc" label="Copy" onPress={() => copy(report)} />
              <ListActionRow
                icon="square.and.arrow.up"
                label="Share"
                onPress={() => {
                  void Share.share({ message: report.json }).catch(() =>
                    Alert.alert("Could not share local crash log."),
                  );
                }}
              />
            </>
          ) : null}
        </View>
      ))}
    </SettingsSection>
  );
}
