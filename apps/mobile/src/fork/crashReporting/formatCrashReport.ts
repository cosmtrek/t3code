const MAX_BYTES = 48 * 1024;
const trimOrder = ["trace", "componentStack", "stack", "description", "message"] as const;
type DetailField = (typeof trimOrder)[number];
type Details = Partial<Record<DetailField, string>>;

interface CrashReport {
  readonly reportId: string;
  readonly kind: "js" | "render" | "rejection";
  readonly fatal: boolean;
  readonly occurredAt: string;
  readonly sessionId: string;
  readonly app: {
    readonly version: string | null;
    readonly buildNumber: string | null;
    readonly variant: string | null;
    readonly platform: string;
    readonly osVersion: string;
    readonly deviceModel: string | null;
  };
  readonly error?: Details;
  readonly exitInfo?: Details;
}

function redact(value: string) {
  return value
    .replace(
      /("(?:authorization|(?:set-)?cookie|wsTicket|dpop|[a-z0-9_]*(?:token|key|secret))"\s*:\s*)"(?:[^"\\]|\\[\s\S])*(?:"|\\?$)/gi,
      '$1"[REDACTED]"',
    )
    .replace(/\b(authorization|(?:set-)?cookie)\s*[:=][^\r\n]*/gi, "$1: [REDACTED]")
    .replace(/\b(dpop)\s*:[^\r\n]*/gi, "$1: [REDACTED]")
    .replace(/\bBearer\s+[^\s"',;]+/gi, "Bearer [REDACTED]")
    .replace(
      /([?&](?:wsTicket|dpop|[a-z0-9_]*token|[a-z0-9_]*key|[a-z0-9_]*secret)=)[^\s&#"']+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /\b(wsTicket|dpop|[a-z0-9_]*token|[a-z0-9_]*key|[a-z0-9_]*secret)=[^\s&#"',;]+/gi,
      "$1=[REDACTED]",
    );
}

function utf8Size(value: string) {
  let size = 0;
  for (const character of value) {
    const point = character.codePointAt(0) ?? 0;
    size += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return size;
}

export function formatCrashReport(report: CrashReport): string | null {
  const error = report.error && { ...report.error };
  const exitInfo = report.exitInfo && { ...report.exitInfo };
  const sanitized = { ...report, error, exitInfo };
  const details = [exitInfo, error];
  for (const detail of details) {
    for (const key of trimOrder) {
      const value = detail?.[key];
      if (detail && value !== undefined) detail[key] = redact(value);
    }
  }

  const fit = () => {
    const json = JSON.stringify(sanitized);
    return utf8Size(json) <= MAX_BYTES ? json : null;
  };
  const full = fit();
  if (full !== null) return full;

  for (const key of trimOrder) {
    for (const detail of details) {
      const original = detail?.[key];
      if (!detail || original === undefined) continue;
      delete detail[key];
      let best = fit();
      if (best === null) continue;

      let low = 1;
      let high = original.length;
      while (low <= high) {
        const index = Math.floor((low + high) / 2);
        const last = original.charCodeAt(index - 1);
        const end = last >= 0xd800 && last <= 0xdbff ? index - 1 : index;
        detail[key] = original.slice(0, end) + "…";
        const result = fit();
        if (result === null) {
          high = index - 1;
        } else {
          best = result;
          low = index + 1;
        }
      }
      return best;
    }
  }
  return null;
}
