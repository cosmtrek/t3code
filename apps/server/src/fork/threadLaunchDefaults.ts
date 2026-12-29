import { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "@t3tools/contracts/orchestrationV2";
import { isProviderAvailable } from "@t3tools/contracts/server";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

import { resolveRuntimeMode } from "../mcp/delegatedTaskModes.ts";
import * as Project from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";

const decodeModelSelection = Schema.decodeUnknownEffect(ModelSelection);
const decodeWorkspaceStrategy = Schema.decodeUnknownEffect(
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
);

export const activeProjects = Effect.fn("ForkThreadLaunch.activeProjects")(function* () {
  const projects = yield* Project.ProjectService;
  const shells = yield* projects.listShells().pipe(Effect.orElseSucceed(() => []));
  return shells.filter((shell) => !shell.archivedAt);
});

type Providers = Effect.Success<ProviderRegistry.ProviderRegistry["Service"]["getProviders"]>;

/** With no default set, a new thread takes the first ready provider's default model. */
export function firstProviderDefault(providers: Providers): ModelSelection | null {
  const provider = providers.find(
    (candidate) =>
      candidate.enabled &&
      candidate.installed &&
      isProviderAvailable(candidate) &&
      candidate.models.length > 0,
  );
  if (!provider) return null;
  const model =
    provider.models.find((candidate) => candidate.isDefault && !candidate.isCustom) ??
    provider.models.find((candidate) => !candidate.isCustom) ??
    provider.models[0]!;
  return { instanceId: provider.instanceId, model: model.slug };
}

export const projectDefaults = Effect.fn("ForkThreadLaunch.projectDefaults")(function* (
  project: OrchestrationProjectShell,
) {
  const settings = yield* ServerSettings.ServerSettingsService.pipe(
    Effect.flatMap((service) => service.getSettings),
  );
  const providers = yield* ProviderRegistry.ProviderRegistry.pipe(
    Effect.flatMap((registry) => registry.getProviders),
  );
  const resolved = resolveProjectSettings(settings, project.id, project).settings;
  const selection =
    resolveNewThreadModelSelection({
      defaultSelection: resolved.defaultModelSelection,
      fallbackSelection: resolved.fallbackModelSelection,
      providers,
      settings: resolved,
      projectId: project.id,
      now: DateTime.toEpochMillis(yield* DateTime.now),
    }).selection ?? firstProviderDefault(providers);
  return { selection, runtimeMode: resolved.defaultRuntimeMode, providers };
});

export const resolveLaunchChoices = Effect.fn("ForkThreadLaunch.resolveLaunchChoices")(function* <
  E,
>(
  defaults: Effect.Success<ReturnType<typeof projectDefaults>>,
  selection: unknown,
  workspace: unknown,
  reject: (message: string, field: string, cause?: unknown) => E,
) {
  const modelSelection =
    selection === undefined || selection === null
      ? defaults.selection
      : yield* decodeModelSelection(selection).pipe(
          Effect.mapError((cause) => reject("The model is not valid.", "modelSelection", cause)),
        );
  if (modelSelection === null) {
    return yield* Effect.fail(
      reject("This project has no default model; choose one.", "modelSelection"),
    );
  }
  const workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy =
    workspace === undefined || workspace === null
      ? { type: "root" }
      : yield* decodeWorkspaceStrategy(workspace).pipe(
          Effect.mapError((cause) =>
            reject("The workspace is not valid.", "workspaceStrategy", cause),
          ),
        );
  if (workspaceStrategy.type === "existing_worktree") {
    const fileSystem = yield* FileSystem.FileSystem;
    const stat = yield* fileSystem
      .stat(workspaceStrategy.worktreePath)
      .pipe(
        Effect.mapError((cause) =>
          reject("That checkout does not exist.", "workspaceStrategy", cause),
        ),
      );
    if (stat.type !== "Directory") {
      return yield* Effect.fail(reject("That checkout does not exist.", "workspaceStrategy"));
    }
  }
  const runtimeMode = yield* resolveRuntimeMode(defaults.runtimeMode, undefined, {
    modelSelection,
    supportedRuntimeModes: defaults.providers.find(
      (provider) => provider.instanceId === modelSelection.instanceId,
    )?.supportedRuntimeModes,
  }).pipe(Effect.orElseSucceed(() => defaults.runtimeMode));
  return { modelSelection, runtimeMode, workspaceStrategy };
});
