import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { textDirection } from "@t3tools/shared/textDirection";
import { ChevronDownIcon, FolderGit2Icon, FolderGitIcon, FolderIcon } from "lucide-react";
import { useState } from "react";

import { ComposerControl } from "../../components/chat/ComposerControl";
import { ComposerContextLabel } from "../../components/ComposerContextLabel";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { WorktreeBaseBranchPicker } from "../../components/WorktreeBaseBranchPicker";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import type { DelegateOptions, WorkspaceStrategy } from "../types";

type WorkspaceMode = WorkspaceStrategy["type"];

interface LaunchPlace {
  readonly projectId: string | null;
  readonly workspaceMode?: WorkspaceMode;
  readonly baseRef?: string;
  readonly startFromOrigin?: boolean;
  readonly worktreePath?: string;
  readonly model?: ModelSelection;
}

const WORKSPACE_MODE_LABELS: Readonly<Record<"root" | "worktree", string>> = {
  root: "Project checkout",
  worktree: "New worktree",
};

export function useThreadLaunchPlace(
  environmentId: EnvironmentId,
  data: Pick<DelegateOptions, "projects" | "defaultProjectId" | "defaultWorkspaceStrategy"> | null,
  disabled = false,
) {
  const [choice, setChoice] = useState<LaunchPlace>({ projectId: null });
  const [placeOpen, setPlaceOpen] = useState(false);
  const projects = data?.projects;
  const project =
    projects?.find((candidate) => candidate.id === choice.projectId) ??
    projects?.find((candidate) => candidate.id === data?.defaultProjectId) ??
    projects?.[0] ??
    null;
  const chosenProject = project?.id ?? null;
  const activeChoice: LaunchPlace =
    choice.projectId === chosenProject ? choice : { projectId: chosenProject };
  // Pin the first usable project. Switching or losing it clears all project-scoped choices.
  if (data !== null && choice.projectId !== chosenProject) {
    setChoice(activeChoice);
  }
  if (disabled && placeOpen) setPlaceOpen(false);
  const { workspaceMode, baseRef, startFromOrigin = false, worktreePath, model } = activeChoice;
  // The last thread's checkout belongs to its project; another project starts in its own.
  const defaultWorkspace: WorkspaceStrategy =
    data && chosenProject === data.defaultProjectId
      ? data.defaultWorkspaceStrategy
      : { type: "root" };
  const chosenMode = workspaceMode ?? defaultWorkspace.type;
  const refs = useEnvironmentQuery(
    // Existing worktrees are listed in the workspace menu; read them once it opens.
    project && (chosenMode !== "root" || placeOpen)
      ? vcsEnvironment.listRefs({
          environmentId,
          input: { cwd: project.workspaceRoot, refKind: "local", limit: 200 },
        })
      : null,
  ).data?.refs;
  const worktrees = [
    ...(defaultWorkspace.type === "existing_worktree"
      ? [{ path: defaultWorkspace.worktreePath, branch: null as string | null }]
      : []),
    ...(refs ?? []).flatMap((ref) =>
      ref.worktreePath && ref.worktreePath !== project?.workspaceRoot
        ? [{ path: ref.worktreePath, branch: ref.name }]
        : [],
    ),
  ].filter((entry, index, all) => all.findIndex((other) => other.path === entry.path) === index);
  const chosenWorktreePath =
    worktreePath ??
    (defaultWorkspace.type === "existing_worktree"
      ? defaultWorkspace.worktreePath
      : (worktrees[0]?.path ?? null));
  const chosenBaseRef =
    baseRef ?? (refs === undefined ? null : (refs.find((ref) => ref.current)?.name ?? "main"));
  const workspaceStrategy: WorkspaceStrategy | null =
    chosenMode === "root"
      ? { type: "root" }
      : chosenMode === "worktree"
        ? chosenBaseRef === null
          ? null
          : { type: "worktree", baseRef: chosenBaseRef, startFromOrigin }
        : chosenWorktreePath === null
          ? null
          : { type: "existing_worktree", worktreePath: chosenWorktreePath };

  const place =
    data === null ? null : (
      <Menu open={placeOpen && !disabled} onOpenChange={setPlaceOpen} disabled={disabled}>
        <MenuTrigger
          render={<ComposerControl size="xs" className="min-w-0 shrink" />}
          aria-label="Project and workspace"
        >
          {chosenMode === "root" ? (
            <FolderIcon className="size-3" />
          ) : (
            <FolderGit2Icon className="size-3" />
          )}
          <ComposerContextLabel>
            {project ? <bdi dir={textDirection(project.title)}>{project.title}</bdi> : null}
            {chosenMode === "root" ? null : (
              <span className="text-muted-foreground">
                {" · "}
                {chosenMode === "worktree" ? (
                  "New worktree"
                ) : (
                  <span dir="ltr">
                    {worktrees.find((entry) => entry.path === chosenWorktreePath)?.branch ??
                      "Worktree"}
                  </span>
                )}
              </span>
            )}
          </ComposerContextLabel>
          <ChevronDownIcon data-composer-control-chevron className="opacity-60" />
        </MenuTrigger>
        <MenuPopup align="start" side="bottom" className="w-[min(21rem,calc(100vw-2rem))]">
          <MenuGroup>
            <MenuGroupLabel>Project</MenuGroupLabel>
            <MenuRadioGroup
              value={chosenProject ?? ""}
              onValueChange={(value) => {
                if (!disabled && typeof value === "string" && value !== chosenProject) {
                  setChoice({ projectId: value });
                }
              }}
            >
              {data.projects.map((candidate) => (
                <MenuRadioItem key={candidate.id} value={candidate.id} closeOnClick>
                  <span className="min-w-0 truncate" dir={textDirection(candidate.title)}>
                    {candidate.title}
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
          <MenuSeparator />
          <MenuGroup>
            <MenuGroupLabel>Workspace</MenuGroupLabel>
            <MenuRadioGroup
              value={chosenMode === "existing_worktree" ? (chosenWorktreePath ?? "") : chosenMode}
              onValueChange={(value) => {
                if (disabled || typeof value !== "string") return;
                setChoice(
                  value === "root" || value === "worktree"
                    ? { ...activeChoice, workspaceMode: value }
                    : { ...activeChoice, workspaceMode: "existing_worktree", worktreePath: value },
                );
              }}
            >
              <MenuRadioItem value="root" closeOnClick>
                <span className="flex min-w-0 items-center gap-1.5">
                  <FolderIcon className="size-3" />
                  {WORKSPACE_MODE_LABELS.root}
                </span>
              </MenuRadioItem>
              <MenuRadioItem value="worktree" closeOnClick>
                <span className="flex min-w-0 items-center gap-1.5">
                  <FolderGit2Icon className="size-3" />
                  {WORKSPACE_MODE_LABELS.worktree}
                </span>
              </MenuRadioItem>
              {worktrees.map((entry) => (
                <MenuRadioItem key={entry.path} value={entry.path} closeOnClick>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <FolderGitIcon className="size-3" />
                    <Tooltip>
                      <TooltipTrigger render={<span className="min-w-0 truncate" dir="ltr" />}>
                        {entry.branch ?? entry.path}
                      </TooltipTrigger>
                      <TooltipPopup dir="ltr">{entry.branch ?? entry.path}</TooltipPopup>
                    </Tooltip>
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
        </MenuPopup>
      </Menu>
    );

  const picker = (
    <div className="flex min-w-0 items-center gap-0.5 px-1.5">
      {place}
      {chosenMode === "worktree" && project ? (
        <WorktreeBaseBranchPicker
          key={project.id}
          environmentId={environmentId}
          cwd={project.workspaceRoot}
          value={chosenBaseRef ?? ""}
          onValueChange={(value) => setChoice({ ...activeChoice, baseRef: value })}
          startFromOrigin={startFromOrigin}
          onStartFromOriginChange={(checked) =>
            setChoice({ ...activeChoice, startFromOrigin: checked })
          }
          disabled={disabled}
          compact
        />
      ) : null}
    </div>
  );
  return {
    projectId: chosenProject,
    project,
    workspaceStrategy,
    picker,
    model: model ?? null,
    setModel: (selection: ModelSelection) => {
      if (!disabled) setChoice({ ...activeChoice, model: selection });
    },
  };
}
