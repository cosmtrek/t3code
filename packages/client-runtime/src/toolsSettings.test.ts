import {
  suggestMcpServerName,
  type AgentMcpServer,
  type McpServerConfig,
  type McpServerOAuth,
} from "@t3tools/contracts/agentTools";
import { describe, expect, it } from "vite-plus/test";

import { isAgentMcpServerInT3 } from "./toolsSettings.ts";

const transport = { type: "http", url: "https://tracker.example/mcp", headers: [] } as const;
const agentServer = (
  name: string,
  serverTransport: AgentMcpServer["transport"] = transport,
): AgentMcpServer => ({
  name,
  transport: serverTransport,
  valuesToEnter: [],
  dropped: [],
  sources: [],
});
const saved: McpServerConfig = { enabled: true, transport };

const slack = { ...transport, url: "https://mcp.slack.com/mcp" };
const slackOAuth = { clientId: "public-client", callbackPort: 3118 };

function matchesSlackOAuth(found: McpServerOAuth, savedOAuth?: McpServerOAuth) {
  return isAgentMcpServerInT3(
    { ...agentServer("slack"), transport: { ...slack, oauth: found } },
    {
      slack: {
        enabled: true,
        transport: { ...slack, ...(savedOAuth === undefined ? {} : { oauth: savedOAuth }) },
      },
    },
  );
}

describe("isAgentMcpServerInT3", () => {
  it("recognizes the numbered name an import picks for a long or reserved name", () => {
    for (const [name, taken] of [
      ["a".repeat(60), new Set(["a".repeat(48)])],
      ["t3-code", new Set(["t3-code-2"])],
    ] as const) {
      const server = agentServer(name);
      const imported = suggestMcpServerName(name, taken);
      expect(isAgentMcpServerInT3(server, { [imported]: saved })).toBe(true);
      expect(
        isAgentMcpServerInT3(server, {
          [imported]: { ...saved, transport: { ...transport, url: "https://other.example/mcp" } },
        }),
      ).toBe(false);
    }
  });

  it("pairs each variable once, ignoring case only in HTTP header names", () => {
    type Variable = { name: string; value: string; sensitive: boolean };
    const http = (headers: ReadonlyArray<Variable>) => ({
      type: "http" as const,
      url: transport.url,
      headers,
    });
    const stdio = (env: ReadonlyArray<Variable>) => ({
      type: "stdio" as const,
      command: "node",
      args: [],
      env,
    });
    const v = (name: string, value: string, sensitive = false) => ({ name, value, sensitive });
    const cases = [
      [
        http([v("Authorization", "", true), v("X-Key", "${KEY}")]),
        http([v("authorization", "", true), v("x-key", "${KEY}")]),
        true,
      ],
      [http([v("X-Key", "${KEY}")]), http([v("x-key", "${OTHER}")]), false],
      [http([v("X", "one"), v("x", "one")]), http([v("x", "one"), v("X", "two")]), false],
      [http([v("X", "", true), v("x", "two")]), http([v("X", "one"), v("x", "two")]), true],
      [stdio([v("API_KEY", "${API_KEY}")]), stdio([v("api_key", "${API_KEY}")]), false],
    ] as const;
    for (const [found, own, expected] of cases) {
      expect(
        isAgentMcpServerInT3(agentServer("s", found), { s: { enabled: true, transport: own } }),
      ).toBe(expected);
    }
  });

  it("requires the same OAuth client and registration settings", () => {
    expect(matchesSlackOAuth(slackOAuth)).toBe(false);
    expect(matchesSlackOAuth(slackOAuth, slackOAuth)).toBe(true);
    for (const different of [
      { clientId: "another-client" },
      { callbackPort: 3119 },
      { issuer: "https://auth.example" },
      { tokenEndpoint: "https://auth.example/token" },
    ]) {
      expect(matchesSlackOAuth(slackOAuth, { ...slackOAuth, ...different })).toBe(false);
    }
  });

  it("matches secret placeholders only when the saved client has a secret", () => {
    const placeholder = { ...slackOAuth, clientSecret: { value: "", sensitive: true } };
    const redacted = {
      ...slackOAuth,
      clientSecret: { value: "", sensitive: true, valueRedacted: true },
    };
    expect(matchesSlackOAuth(placeholder, slackOAuth)).toBe(false);
    expect(matchesSlackOAuth(slackOAuth, redacted)).toBe(false);
    expect(matchesSlackOAuth(placeholder, redacted)).toBe(true);
  });

  it("requires identical unredacted secret references", () => {
    const reference = {
      ...slackOAuth,
      clientSecret: { value: "${SLACK_SECRET}", sensitive: false },
    };
    expect(matchesSlackOAuth(reference, reference)).toBe(true);
    expect(
      matchesSlackOAuth(reference, {
        ...slackOAuth,
        clientSecret: { value: "${OTHER_SECRET}", sensitive: false },
      }),
    ).toBe(false);
    expect(
      matchesSlackOAuth(reference, {
        ...slackOAuth,
        clientSecret: { ...reference.clientSecret, sensitive: true },
      }),
    ).toBe(false);
  });
});
