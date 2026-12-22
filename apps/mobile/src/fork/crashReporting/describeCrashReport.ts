export interface Report {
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

export function describeCrashReport(file: { fileName: string; json: string }): Report | null {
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
    previous_session: "Previous session",
    react_host_exception: "React host exception",
    react_host_destroy: "React host foreground teardown",
    blank_screen: "Blank screen",
    js_stall: "JavaScript heartbeat stalled",
    soft_exception: "React Native soft exception",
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
  const snapshot = object(object(data.diagnostics).snapshot);
  const activity = object(snapshot.activity);
  const fragment = object(snapshot.fragment);
  const location = [
    label(snapshot.lastRouteName, ""),
    [label(activity.name, ""), label(activity.state, "")].filter(Boolean).join(" · "),
    label(fragment.name, ""),
  ].filter(Boolean);
  const summary =
    data.kind === "previous_session"
      ? [label(exit.reasonName, "Unknown reason"), occurredAt, ...location]
      : [occurredAt, `Version ${version} · Build ${build}`, message, ...location];
  return {
    ...file,
    title,
    details: JSON.stringify(data, null, 2),
    summary: summary.filter(Boolean).join("\n"),
  };
}
