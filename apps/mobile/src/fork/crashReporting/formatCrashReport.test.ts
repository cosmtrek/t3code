import { expect, it } from "vite-plus/test";

import { formatCrashReport } from "./formatCrashReport";

const base = {
  reportId: "report",
  kind: "render",
  fatal: false,
  occurredAt: "2026-12-21T00:00:00.000Z",
  sessionId: "session",
  app: {
    version: "1.0",
    buildNumber: "1",
    variant: "preview",
    platform: "android",
    osVersion: "36",
    deviceModel: null,
  },
} as const;

it("redacts credentials in messages, stacks and traces before serialization", () => {
  const json = formatCrashReport({
    ...base,
    error: {
      message:
        "https://relay.example/?wsTicket=abcdef&dpop=proof&token=tok&key=s3&client_secret=xyz",
      stack: "Authorization: Basic private\nCookie: sid=123; csrf=abc\nBearer private-token",
    },
    exitInfo: { trace: "Bearer trace-token" },
  });
  expect(json).not.toBeNull();
  for (const secret of [
    "abcdef",
    "proof",
    "=tok",
    "=s3",
    "=xyz",
    "Basic private",
    "sid=123",
    "csrf=abc",
    "private-token",
    "trace-token",
  ]) {
    expect(json).not.toContain(secret);
  }
  expect(JSON.parse(json ?? "{}").error.message).toContain("wsTicket=[REDACTED]&dpop=[REDACTED]");
});

it("budgets serialized UTF-8 and drops lower priority detail before reducing the message", () => {
  const text = '错误🧪"\\\n'.repeat(12_000);
  const json = formatCrashReport({
    ...base,
    error: { componentStack: text, stack: text, message: text },
    exitInfo: { trace: text, description: text },
  });
  expect(json).not.toBeNull();
  expect(new TextEncoder().encode(json ?? "").length).toBeLessThanOrEqual(48 * 1024);
  expect(new TextEncoder().encode(json ?? "").length).toBeGreaterThan(47 * 1024);
  const parsed = JSON.parse(json ?? "{}");
  expect(parsed.exitInfo).toEqual({});
  expect(parsed.error).toEqual({ message: expect.stringMatching(/^错误.*…$/s) });

  const traceTrimmed = JSON.parse(
    formatCrashReport({
      ...base,
      error: { componentStack: "component", stack: "stack", message: "message" },
      exitInfo: { trace: text, description: "description" },
    }) ?? "{}",
  );
  expect(traceTrimmed.error).toEqual({
    componentStack: "component",
    stack: "stack",
    message: "message",
  });
  expect(traceTrimmed.exitInfo).toMatchObject({
    description: "description",
    trace: expect.stringMatching(/…$/),
  });
});

it("redacts quoted credentials in serialized JSON while preserving other fields", () => {
  const message = JSON.stringify({
    headers: {
      Authorization: "Basic abc123",
      authorization: "Bearer xyz",
      Cookie: "session=private",
      "set-cookie": 'session="escaped"; Secure',
      Accept: "application/json",
    },
    wsTicket: "socket-ticket",
    dpop: "proof",
    access_token: "access",
    refresh_token: "refresh",
    apiKey: "camel",
    api_key: "snake",
    secret: 'before"after\\tail',
    requestId: "public",
  });
  const json = formatCrashReport({ ...base, error: { message } });
  expect(JSON.parse(JSON.parse(json ?? "{}").error.message)).toEqual({
    headers: {
      Authorization: "[REDACTED]",
      authorization: "[REDACTED]",
      Cookie: "[REDACTED]",
      "set-cookie": "[REDACTED]",
      Accept: "application/json",
    },
    wsTicket: "[REDACTED]",
    dpop: "[REDACTED]",
    access_token: "[REDACTED]",
    refresh_token: "[REDACTED]",
    apiKey: "[REDACTED]",
    api_key: "[REDACTED]",
    secret: "[REDACTED]",
    requestId: "public",
  });
});

it("redacts a quoted credential at the end of a truncated trace", () => {
  const json = formatCrashReport({
    ...base,
    exitInfo: { trace: '{"api_key":"truncated-secret\\' },
  });
  expect(JSON.parse(json ?? "{}").exitInfo.trace).toBe('{"api_key":"[REDACTED]"');
});

it("redacts DPoP headers and URL query values containing commas or semicolons", () => {
  const json = formatCrashReport({
    ...base,
    error: {
      message: "https://example.com/?secret=first,private-tail;more&other=1",
      stack: "DPoP: eyJhbGciOiJFUzI1NiJ9.private.signature\ndpop : another-proof\nkeep: ok",
    },
  });
  expect(json).not.toBeNull();
  for (const secret of ["private-tail", ";more", "eyJhbGciOiJFUzI1NiJ9", "another-proof"]) {
    expect(json).not.toContain(secret);
  }
  const parsed = JSON.parse(json ?? "{}");
  expect(parsed.error.message).toBe("https://example.com/?secret=[REDACTED]&other=1");
  expect(parsed.error.stack).toContain("DPoP: [REDACTED]");
  expect(parsed.error.stack).toContain("dpop: [REDACTED]");
  expect(parsed.error.stack).toContain("keep: ok");
});
