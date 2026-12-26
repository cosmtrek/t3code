// oxlint-disable-next-line effecttsgo/node-builtin-import -- In-memory document grants use opaque random tokens.
import * as NodeCrypto from "node:crypto";
import * as DateTime from "effect/DateTime";
import type { ForkUiStateEvent, ForkUiWidgetState } from "@t3tools/fork-client/ui";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

const TOKEN_TTL = 120_000;
const MAX_TOKENS = 2048;
const tokenDigest = (token: string) => NodeCrypto.createHash("sha256").update(token).digest();

export function createForkUiRuntime() {
  const grants = new Map<
    string,
    {
      readonly digest: Uint8Array;
      readonly widgetId: string;
      readonly scopeKind: ForkUiWidgetState["scopeKind"];
      readonly scopeId: string;
      readonly expiresAt: number;
    }
  >();
  const listeners = new Set<(event: ForkUiStateEvent) => void>();
  const missingDigest = new Uint8Array(32);
  return {
    mint(widget: ForkUiWidgetState, now: number) {
      for (const [key, grant] of grants) if (grant.expiresAt <= now) grants.delete(key);
      if (grants.size >= MAX_TOKENS) {
        const oldest = grants.keys().next();
        if (!oldest.done) grants.delete(oldest.value);
      }
      const token = NodeCrypto.randomBytes(32).toString("base64url");
      const digest = tokenDigest(token);
      const expiresAt = now + TOKEN_TTL;
      grants.set(digest.toString("hex"), {
        digest,
        widgetId: widget.widgetId,
        scopeKind: widget.scopeKind,
        scopeId: widget.scopeId,
        expiresAt,
      });
      return { token, expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAt)) };
    },
    verify(token: string, widgetId: string, now: number) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
      const digest = tokenDigest(token);
      const key = digest.toString("hex");
      const grant = grants.get(key);
      if (
        !NodeCrypto.timingSafeEqual(digest, grant?.digest ?? missingDigest) ||
        grant === undefined
      )
        return null;
      if (grant.expiresAt <= now) {
        grants.delete(key);
        return null;
      }
      if (grant.widgetId !== widgetId) return null;
      grants.delete(key);
      grants.set(key, grant);
      return grant;
    },
    subscribe(listener: (event: ForkUiStateEvent) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(event: ForkUiStateEvent) {
      for (const listener of listeners) listener(event);
    },
  };
}

export class ForkUiRuntime extends Context.Service<
  ForkUiRuntime,
  ReturnType<typeof createForkUiRuntime>
>()("t3/fork/ui/runtime/ForkUiRuntime") {}
export const uiRuntimeLayer = Layer.sync(ForkUiRuntime, createForkUiRuntime);
