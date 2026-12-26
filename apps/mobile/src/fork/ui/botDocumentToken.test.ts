import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { createForkHttpTransport } from "../forkHttpTransport";

it("mints with mobile access, renews on 401, and uses only the scoped token in the document URL", async () => {
  const access = (host: string, wsTicket: string) => ({
    httpBase: `https://${host}/api/fork`,
    wsBase: `wss://${host}/api/fork`,
    query: { wsTicket },
    credentials: false,
  });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ token: "scoped+token", expiresAt: "" }));
  vi.stubGlobal("fetch", fetch);
  using _fetch = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const readAccess = vi
    .fn()
    .mockResolvedValueOnce(access("old.example", "expired"))
    .mockResolvedValueOnce(access("new.example", "reusable"));
  const { forkWidgetDocumentUri } = createForkHttpTransport(readAccess);
  const signal = new AbortController().signal;
  const url = await forkWidgetDocumentUri(EnvironmentId.make("env"), "a/b", signal);
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    "https://new.example/api/fork/ui/widgets/a%2Fb/document-token?wsTicket=reusable",
    { method: "POST", credentials: "omit", signal },
  );
  expect(readAccess).toHaveBeenLastCalledWith("env", { renew: true });
  expect(url).toBe(
    "https://new.example/api/fork/ui/widgets/a%2Fb/document?t3ui-doc-token=scoped%2Btoken",
  );
});
