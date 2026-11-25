import { useId, useState, type ReactNode } from "react";

import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { SHOW_MORE } from "./styles";

function ShowMoreButton({
  expanded,
  controls,
  onToggle,
}: {
  readonly expanded: boolean;
  readonly controls?: string;
  readonly onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onToggle}
      className={SHOW_MORE}
    >
      {expanded ? "Show less" : "Show more"}
    </button>
  );
}

export function useShownRows<Row>(rows: ReadonlyArray<Row>, limit: number) {
  const [expanded, setExpanded] = useState(false);
  return {
    shown: expanded ? rows : rows.slice(0, limit),
    toggle:
      rows.length > limit ? (
        <ShowMoreButton expanded={expanded} onToggle={() => setExpanded(!expanded)} />
      ) : null,
  };
}

export function Collapsed({ children }: { readonly children: ReactNode }) {
  const contentId = useId();
  const [expanded, setExpanded] = useState(false);
  const [cut, setCut] = useState(false);
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <div
        id={contentId}
        ref={(node) => {
          if (!node || expanded) return;
          const measure = () => setCut(node.scrollHeight > node.clientHeight);
          measure();
          // Content can resize while the clamped viewport stays the same height.
          const content = node.firstElementChild;
          return observeResize(content ? [node, content] : node, measure);
        }}
        className={cn(
          "w-full min-w-0",
          !expanded && "max-h-44 overflow-hidden",
          !expanded && cut && "mask-b-from-50%",
        )}
      >
        <div className="flow-root">{children}</div>
      </div>
      {cut || expanded ? (
        <ShowMoreButton
          expanded={expanded}
          controls={contentId}
          onToggle={() => setExpanded(!expanded)}
        />
      ) : null}
    </div>
  );
}
