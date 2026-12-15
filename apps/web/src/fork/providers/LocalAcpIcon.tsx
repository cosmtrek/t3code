import {
  parseForkLocalAcpCustomIconDataUrl,
  parseForkLocalAcpIconToken,
} from "@t3tools/fork-client/local-acp-icons";
import { useState, type CSSProperties } from "react";
import { ACPRegistryIcon } from "../../components/Icons";
import { cn } from "../../lib/utils";

export function isForkLocalAcpIconUrl(url: string | null | undefined): boolean {
  return (
    parseForkLocalAcpIconToken(url) !== null || parseForkLocalAcpCustomIconDataUrl(url) !== null
  );
}

export function LocalAcpIcon(props: {
  readonly url: string;
  readonly className?: string | undefined;
}) {
  const [failed, setFailed] = useState(false);
  const preset = parseForkLocalAcpIconToken(props.url);
  if (preset !== null) {
    return (
      <svg
        aria-hidden
        className={cn("fill-(--fork-icon-light) dark:fill-(--fork-icon-dark)", props.className)}
        viewBox={preset.viewBox}
        style={
          {
            "--fork-icon-light": preset.color.light,
            "--fork-icon-dark": preset.color.dark,
          } as CSSProperties
        }
      >
        <path d={preset.path} />
      </svg>
    );
  }
  if (failed) return <ACPRegistryIcon className={props.className} />;
  return (
    <img
      src={props.url}
      alt=""
      decoding="async"
      // oxlint-disable-next-line shadcn/no-arbitrary-values -- Local ACP uploads specify a three-pixel corner radius.
      className={cn("object-contain rounded-[3px]", props.className)}
      onError={() => setFailed(true)}
    />
  );
}
