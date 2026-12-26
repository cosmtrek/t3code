import {
  workEntryIconName,
  type WorkEntryIconName,
} from "@t3tools/client-runtime/work-log/entry-icon";
import { toolGroupAction } from "@t3tools/client-runtime/work-log/presentation";
import { formatFilePathPosition, splitFilePathPosition } from "@t3tools/shared/fileLinks";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { collectToolFilePaths } from "@t3tools/shared/toolActivity";
import { buildThreadFeed, workEntryRowLabel } from "@t3tools/client-runtime/work-log/thread-feed";
import { OrchestrationV2TurnItemJson } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { mSource } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

const decodeStep = Schema.decodeUnknownOption(OrchestrationV2TurnItemJson);

interface BotStep {
  readonly label: string;
  readonly icon: WorkEntryIconName;
}

const steps = new WeakMap<
  object,
  {
    readonly resolve: MessageResolver;
    readonly workspacePath: string | undefined;
    readonly result: BotStep | null;
  }
>();

export function botStep(
  step: unknown,
  workspacePath?: string,
  resolve: MessageResolver = mSource,
): BotStep | null {
  if (step === null || typeof step !== "object") return null;
  const cached = steps.get(step);
  if (cached?.resolve === resolve && cached.workspacePath === workspacePath) return cached.result;
  const item = Option.getOrNull(decodeStep(step));
  const entry =
    item === null
      ? undefined
      : buildThreadFeed(
          [
            {
              position: 0,
              visibility: "local",
              sourceThreadId: item.threadId,
              sourceItemId: item.id,
              item,
            },
          ],
          { resolve },
        )
          .flatMap((feedEntry) => (feedEntry.type === "activity-group" ? feedEntry.activities : []))
          .at(0)?.workEntry;
  let result: BotStep | null = null;
  if (entry !== undefined) {
    const paths = entry.changedFiles?.length
      ? entry.changedFiles
      : toolGroupAction(entry) === "read"
        ? collectToolFilePaths(
            item?.type === "dynamic_tool" ? { input: item.input } : entry.toolData,
          )
        : undefined;
    const changedFiles = paths?.map((path) => {
      const position = splitFilePathPosition(path);
      const relative = workspaceRelativeFilePath(position.path, workspacePath);
      return relative === null ? path : formatFilePathPosition({ ...position, path: relative });
    });
    result = {
      label: workEntryRowLabel(
        changedFiles?.length ? { ...entry, changedFiles } : entry,
        false,
        resolve,
      ),
      icon: workEntryIconName(entry),
    };
  }
  steps.set(step, { resolve, workspacePath, result });
  return result;
}
