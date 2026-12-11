import { ForkApiError } from "@t3tools/fork-client/http";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { ForgeDiagnostics } from "./ForgesSettingsPanel";
import { forgeErrorMessage, prepareForge } from "./settings";

it("keeps consecutive and empty argv entries and explains restricted access", () => {
  expect(
    prepareForge("demo", "/opt/forge adapter", '["", "two words", "--mode=read"]', false),
  ).toEqual({
    forge: {
      id: "demo",
      kind: "stdio",
      command: "/opt/forge adapter",
      args: ["", "two words", "--mode=read"],
      enabled: false,
    },
  });
  expect(prepareForge("example", "/opt/forge", "[]", true)).toHaveProperty("error");
  expect(prepareForge("demo", "/opt/forge", "[1]", true)).toHaveProperty("error");
  expect(forgeErrorMessage(new ForkApiError(403, "forbidden", ""))).toContain(
    "does not have permission",
  );
  expect(forgeErrorMessage(new ForkApiError(403, "managed", ""))).toContain("managed policy");
});

it("renders the server's distinct probe steps and capability summary", () => {
  const output = renderToStaticMarkup(
    <ForgeDiagnostics
      result={{
        descriptor: null,
        capabilities: ["issues.read"],
        diagnostics: [],
        steps: [
          { id: "initialize", status: "passed" },
          { id: "auth", status: "unchecked" },
          { id: "capabilities", status: "failed", detail: "UPSTREAM_ERROR" },
        ],
      }}
    />,
  );
  expect(output).toContain("Start adapter and negotiate protocol");
  expect(output).toContain("Not checked");
  expect(output).toContain("UPSTREAM_ERROR");
  expect(output).toContain("issues.read");
});
