import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useResolveClassNames } from "uniwind";
import * as Atom from "effect/reactivity/Atom";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  parseThreadLinkHref,
  threadLinkCandidates,
  threadLinkRefs,
} from "@t3tools/shared/threadLinks";
import {
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-list";
import { CONTEXT_CHIP_ICON_SOURCES } from "../../lib/contextChipIcons.generated";
import type { MarkdownLinkCustomization } from "../../native/SelectableMarkdownText";
import { enrichedThreadLinkCustomization } from "../../native/useEnrichedLinkVariants";
import { environmentThreadShells } from "../../state/threads";

const noStatuses = Atom.make<ReadonlyMap<string, ThreadListStatus>>(new Map());
const threadStatuses = Atom.family((key: string) => {
  const refs = JSON.parse(key) as ReadonlyArray<ScopedThreadRef>;
  return Atom.make((get) => {
    const statuses = new Map<string, ThreadListStatus>();
    for (const ref of refs) {
      const shell = get(environmentThreadShells.quietThreadShellAtom(ref));
      if (shell) statuses.set(scopedThreadKey(ref), resolveThreadListRowStatus(shell));
    }
    return statuses;
  });
});

export function useBotThreadLinkStatus(markdown: string, environmentId: EnvironmentId) {
  const muted = useResolveClassNames("text-foreground-muted").color;
  const working = useResolveClassNames("text-adaptive-sky-600-400").color;
  const warning = useResolveClassNames("text-warning-foreground").color;
  const input = useResolveClassNames("text-adaptive-indigo-600-300").color;
  const request = useResolveClassNames("text-adaptive-fuchsia-600-300").color;
  const failed = useResolveClassNames("text-danger-foreground").color;
  const refs = threadLinkRefs(markdown, environmentId);
  const statuses = useAtomValue(
    refs.length === 0 ? noStatuses : threadStatuses(JSON.stringify(refs)),
  );
  const colors = {
    connecting: muted,
    reconnecting: muted,
    offline: muted,
    ready: muted,
    preparing: working,
    working,
    waiting: muted,
    approval: warning,
    input,
    action: input,
    request,
    failed,
    limited: warning,
  };
  return (href: string): MarkdownLinkCustomization | undefined => {
    const link = parseThreadLinkHref(href);
    if (!link) return undefined;
    const definition = enrichedThreadLinkCustomization(href);
    const status = threadLinkCandidates(link, environmentId)
      .map((ref) => statuses.get(scopedThreadKey(ref)))
      .find((candidate) => candidate !== undefined);
    if (!definition?.chip || status === undefined) return definition;
    const color = colors[status];
    if (typeof color !== "string") return definition;
    return {
      ...definition,
      icon: CONTEXT_CHIP_ICON_SOURCES["circle-dashed"],
      iconTintColor: color,
      chip: { ...definition.chip, tintsIcon: false },
    };
  };
}
