import {
  withDeviceHubQuery,
  type DeviceHubAccess,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ForkApiError, forkApiErrorFrom } from "@t3tools/fork-client/http";

export function createForkHttpTransport(
  readForkAccess: (
    environmentId: EnvironmentId,
    options?: { readonly renew?: boolean },
  ) => Promise<DeviceHubAccess | null>,
) {
  /** `path` is below `/api/fork`, such as `/bots`. Renews the ticket once on 401. */
  async function forkRequest<T>(
    environmentId: EnvironmentId,
    path: string,
    init?: Parameters<typeof forkRequestWithBase>[2],
  ): Promise<T> {
    return (await forkRequestWithBase<T>(environmentId, path, init)).data;
  }

  async function forkRequestWithBase<T>(
    environmentId: EnvironmentId,
    path: string,
    init: {
      readonly method?: "GET" | "POST";
      readonly body?: unknown;
      readonly signal?: AbortSignal;
    } = {},
  ) {
    const send = (access: DeviceHubAccess) =>
      fetch(withDeviceHubQuery(`${access.httpBase}${path}`, access), {
        method: init.method ?? "GET",
        credentials: access.credentials ? "include" : "omit",
        ...(init.body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) }),
        ...(init.signal ? { signal: init.signal } : {}),
      });
    let access = await readForkAccess(environmentId);
    if (access === null) {
      throw new ForkApiError(0, "unreachable", "This environment is not connected.");
    }
    let response = await send(access);
    if (response.status === 401) {
      const renewed = await readForkAccess(environmentId, { renew: true });
      if (renewed !== null) {
        access = renewed;
        response = await send(access);
      }
    }
    if (!response.ok) throw await forkApiErrorFrom(response);
    return { data: (await response.json()) as T, httpBase: access.httpBase };
  }

  async function forkWidgetDocumentUri(
    environmentId: EnvironmentId,
    widgetId: string,
    signal: AbortSignal,
  ) {
    const path = `/ui/widgets/${encodeURIComponent(widgetId)}`;
    const { data, httpBase } = await forkRequestWithBase<{ token: string }>(
      environmentId,
      `${path}/document-token`,
      { method: "POST", signal },
    );
    return `${httpBase}${path}/document?t3ui-doc-token=${encodeURIComponent(data.token)}`;
  }

  return { forkRequest, forkWidgetDocumentUri };
}
