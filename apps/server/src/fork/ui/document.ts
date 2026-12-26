import type { ForkUiStateSnapshot } from "@t3tools/fork-client/ui";
import { insertBeforeHtmlScripts } from "@t3tools/shared/htmlRender";

export const SANDBOX_V2_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; child-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts allow-forms";

export const UI_NO_STORE = { "Cache-Control": "private, no-store" } as const;
export const SANDBOX_V2_HEADERS = {
  ...UI_NO_STORE,
  "Content-Security-Policy": SANDBOX_V2_CSP,
  "Referrer-Policy": "no-referrer",
} as const;

const scriptEscapes: Readonly<Record<string, string>> = {
  "<": "\\u003c",
  ">": "\\u003e",
  "&": "\\u0026",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};

const T3UI_RUNTIME = String.raw`function (initial, preview) {
  let { revision, state, hasState } = initial;
  const { widgetId } = initial;
  const clone = (value) =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const listeners = new Set();
  const pending = new Map();
  let clientSeq = 0;
  let nextId = 0;
  let deliveringLocalChanges = false;
  const localChanges = [];
  const native = window.ReactNativeWebView;
  const postNative = native?.postMessage.bind(native);
  const emit = (message) => {
    if (postNative) postNative(JSON.stringify(message));
    else if (window.parent !== window) window.parent.postMessage(message, "*");
  };
  const notify = (value, source) => {
    for (const listener of listeners) {
      try {
        listener(clone(value), { revision, source });
      } catch {
        /* A listener cannot stop delivery. */
      }
    }
  };
  const action = (method, text, resultKey) => {
    const failure = (reason) => ({ [resultKey]: false, reason });
    if (preview) return Promise.resolve(failure("preview"));
    if (typeof text !== "string" || text.length > 16000)
      return Promise.resolve(failure("invalid_text"));
    return new Promise((resolve) => {
      const id = ++nextId;
      const finish = (result) => {
        clearTimeout(timeout);
        pending.delete(id);
        resolve(result);
      };
      const timeout = setTimeout(() => finish(failure("timeout")), 30000);
      pending.set(id, (result) => {
        if (
          typeof result === "object" &&
          result !== null &&
          typeof Reflect.get(result, resultKey) === "boolean"
)
          finish(result);
        else finish(failure("invalid_response"));
      });
      try {
        emit({ jsonrpc: "2.0", method, params: { widgetId, text }, id });
      } catch {
        finish(failure("unavailable"));
      }
    });
  };
  Object.defineProperty(window, "t3ui", {
    value: Object.freeze({
      widgetId,
      getState: (defaultState) => clone(hasState ? state : defaultState),
      setState(nextOrUpdater) {
        const next =
          typeof nextOrUpdater === "function"
            ? nextOrUpdater(hasState ? clone(state) : undefined)
            : nextOrUpdater;
        const serialized = JSON.stringify(next, (_key, value) => {
          if (
            value === undefined ||
            typeof value === "function" ||
            typeof value === "symbol" ||
            (typeof value === "number" && !Number.isFinite(value))
)
            throw new TypeError("Widget state must be JSON.");
          return value;
        });
        if (serialized === undefined) throw new TypeError("Widget state must be JSON.");
        if (new TextEncoder().encode(serialized).length > 65536)
          throw new RangeError("Widget state exceeds 64 KiB.");
        state = JSON.parse(serialized);
        hasState = true;
        if (preview) return;
        localChanges.push({ state: clone(state), clientSeq: ++clientSeq });
        if (deliveringLocalChanges) return;
        deliveringLocalChanges = true;
        try {
          for (const change of localChanges) {
            notify(change.state, "local");
            emit({ jsonrpc: "2.0", method: "t3ui/state-change", params: { widgetId, ...change } });
          }
        } finally {
          localChanges.length = 0;
          deliveringLocalChanges = false;
        }
      },
      onStateChange(listener) {
        if (preview) return () => {};
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      fillDraft: (text) => action("t3ui/fill-draft", text, "ok"),
      sendMessage: (text) => action("t3ui/send-message", text, "sent"),
    }),
  });
  if (preview) return;
  try {
    window.history.replaceState(null, "", window.location.pathname);
  } catch {
    /* Opaque origins may block this. */
  }
  window.addEventListener("message", (event) => {
    if (window.parent !== window && event.source !== window.parent) return;
    let data = event.data;
    try {
      if (typeof data === "string") data = JSON.parse(data);
    } catch {
      return;
    }
    if (typeof data !== "object" || data === null || Reflect.get(data, "jsonrpc") !== "2.0") return;
    if (Reflect.get(data, "method") === "t3ui/state-sync") {
      const params = Reflect.get(data, "params");
      if (
        !params ||
        params.widgetId !== widgetId ||
        !Number.isSafeInteger(params.revision) ||
        params.revision < revision ||
        typeof params.hasState !== "boolean"
)
        return;
      revision = params.revision;
      if (!params.ackOnly) {
        state = clone(params.state);
        hasState = params.hasState;
        notify(state, "host");
      }
    } else {
      const id = Reflect.get(data, "id");
      if (typeof id === "number") pending.get(id)?.(Reflect.get(data, "result"));
    }
  });
  emit({ jsonrpc: "2.0", method: "t3ui/ready", params: { widgetId, revision, hasState } });
}`;

function runtimeSource(snapshot: ForkUiStateSnapshot, preview: boolean) {
  const json = JSON.stringify(snapshot);
  const escaped = JSON.stringify(json).replace(
    /[<>&\u2028\u2029]/g,
    (character) => scriptEscapes[character]!,
  );
  return `(${T3UI_RUNTIME})(JSON.parse(${escaped}), ${preview});`;
}

export const SANDBOX_V2_MEASUREMENT_SCRIPT = runtimeSource(
  { widgetId: "", revision: 0, hasState: false, state: null },
  true,
);

export function injectWidgetDocument(html: string, snapshot: ForkUiStateSnapshot) {
  const { widgetId, revision, hasState, state } = snapshot;
  return insertBeforeHtmlScripts(
    html,
    `<script>${runtimeSource({ widgetId, revision, hasState, state }, false)}</script>`,
  );
}
