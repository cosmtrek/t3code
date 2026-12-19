import type { WorkEntryIconName } from "@t3tools/client-runtime/work-log/entry-icon";
import { View } from "react-native";

import { T3Wordmark } from "../../components/T3Wordmark";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { PullRequestGlyph } from "../../features/pull-requests/pullRequestGlyphs";
import { BrowserAppIcon } from "../../features/threads/BrowserAppIcon";

const symbols = {
  bot: "robot",
  brain: "brain",
  browser: { ios: "globe", android: "public" },
  check: "checkmark",
  "list-todo": "checklist",
  "circle-alert": { ios: "exclamationmark.triangle", android: "error" },
  code: "chevron.left.forwardslash.chevron.right",
  device: "iphone",
  eye: "eye",
  globe: "globe",
  hammer: "hammer",
  "message-circle": "bubble.left",
  search: "magnifyingglass",
  "square-pen": "square.and.pencil",
  terminal: "terminal",
  "pull-request": PullRequestGlyph.pullRequest,
  wrench: { ios: "wrench", android: "build" },
  x: "xmark",
  zap: { ios: "bolt", android: "bolt" },
} satisfies Record<Exclude<WorkEntryIconName, "computer" | "t3-code">, AppSymbolName>;

export function BotStepIcon(props: {
  readonly icon: WorkEntryIconName | undefined;
  readonly highlighted?: boolean;
}) {
  const colorClassName = props.highlighted ? "accent-adaptive-sky-600-400" : "accent-icon-muted";
  return (
    <View pointerEvents="none" className="size-3.5 shrink-0 items-center justify-center">
      {props.icon === "t3-code" ? (
        <T3Wordmark height={8} colorClassName={colorClassName} />
      ) : props.icon === "computer" ? (
        <BrowserAppIcon size={14} colorClassName={colorClassName} />
      ) : (
        <SymbolView
          name={props.icon === undefined ? "circle.dashed" : symbols[props.icon]}
          size={14}
          tintColorClassName={colorClassName}
          type="monochrome"
          weight="medium"
        />
      )}
    </View>
  );
}
