import { useEffect, useState } from "react";
import { Alert, Share, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { SettingsSection } from "../../features/settings/components/SettingsSection";
import { SettingsSwitchRow } from "../../features/settings/components/SettingsSwitchRow";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { describeCrashReport, type Report } from "./describeCrashReport";
import { getCrashReporter } from "./nativeCrashReporter";
import { changeLocalCrashRecording, scanLocalExits } from "./recordCrash";

export function ForkLocalCrashLogsSection() {
  const [reports, setReports] = useState<Report[] | null>(null);
  const [previousSession, setPreviousSession] = useState<Report | null>(null);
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
    void scanLocalExits(true)
      .then(() => Promise.all([native.listCrashReportsAsync(), native.getPreviousSessionAsync?.()]))
      .then(([files, previous]) => {
        if (!active) return;
        setReports(files.map(describeCrashReport).filter((report) => report !== null));
        setPreviousSession(
          previous
            ? describeCrashReport({ fileName: "previous-session.json", json: previous })
            : null,
        );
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
                  setPreviousSession(null);
                  setExpanded(null);
                  setUnavailable(false);
                  try {
                    const files = await native.listCrashReportsAsync();
                    setReports(files.map(describeCrashReport).filter((report) => report !== null));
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
      {(previousSession ? [previousSession, ...(reports ?? [])] : reports)?.map((report) => (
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
