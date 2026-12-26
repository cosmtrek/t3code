import type { BotHtmlRenderReference } from "@t3tools/fork-client/bots";
import { UiStore, type NewWidget } from "../ui/store.ts";
import { BotStoreError } from "./store.ts";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { HTML_RENDER_MAX_TITLE_LENGTH, type HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { attachmentStoragePaths, resolveAttachmentRelativePath } from "../../attachmentPaths.ts";
import {
  createAttachmentId,
  parseAttachmentFileExtension,
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPathById,
  toSafeThreadAttachmentSegment,
} from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as HtmlRender from "../../htmlRender/HtmlRender.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { BotRuntime } from "./BotRuntime.ts";
import { toolError } from "./connectors/types.ts";
import { shellQuote } from "./shellQuote.ts";
import { nowIso } from "./operations.ts";

const renderPath = (attachmentsDir: string, attachmentId: string) =>
  resolveAttachmentRelativePath({ attachmentsDir, relativePath: `${attachmentId}.html` });

const removeRenderFiles = (fs: FileSystem.FileSystem, files: ReadonlyArray<string>) =>
  Effect.forEach(
    files,
    (path) =>
      fs
        .remove(path, { force: true })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not remove a Bot render file.", { path, cause }),
          ),
        ),
    { discard: true },
  );

export const removeBotRenders = Effect.fn("ForkBot.removeBotRenders")(function* (
  attachmentIds: ReadonlyArray<string>,
) {
  if (attachmentIds.length === 0) return;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const widgets = yield* UiStore;
  for (const id of attachmentIds) {
    if (parseAttachmentFileExtension(id) !== "html") continue;
    const path = renderPath(attachmentsDir, id);
    if (path !== null) yield* removeRenderFiles(fs, attachmentStoragePaths(path));
  }
  yield* widgets
    .deleteAttachments(attachmentIds)
    .pipe(
      Effect.mapError(
        (cause) => new BotStoreError({ operation: "removeRenders", path: "ui.sqlite", cause }),
      ),
    );
});

const workerRunPages = Effect.fn("ForkBot.workerRunPages")(function* (
  projectId: string,
  threadId: string,
  runId: string,
) {
  const segment = toSafeThreadAttachmentSegment(threadId);
  if (segment === null) return [];
  const threads = yield* ThreadManagement.ThreadManagementService;
  const records = yield* threads.getProjectThreadRecords(
    { projectId: ProjectId.make(projectId), threadId: ThreadId.make(threadId) },
    ["turnItems"],
    {
      turnItemRunId: RunId.make(runId),
      turnItemTypes: ["dynamic_tool"],
      turnItemStatuses: ["completed"],
    },
  );
  const seen = new Set<string>();
  return records.turnItems
    .toSorted((left, right) => left.ordinal - right.ordinal)
    .flatMap((item) => {
      if (item.type !== "dynamic_tool" || item.status !== "completed") return [];
      const page = htmlRenderFromToolItem(item);
      if (
        page === undefined ||
        parseAttachmentFileExtension(page.attachmentId) !== "html" ||
        parseThreadSegmentFromAttachmentId(page.attachmentId) !== segment ||
        seen.has(page.attachmentId)
      )
        return [];
      seen.add(page.attachmentId);
      return [page];
    });
});

export const workerRenderHints = Effect.fn("ForkBot.workerRenderHints")(function* (
  tool: string,
  projectId: string,
  threadId: string,
  runIds: ReadonlyArray<string>,
) {
  const ids = new Set<string>();
  for (const runId of new Set(runIds)) {
    const pages = yield* workerRunPages(projectId, threadId, runId).pipe(
      Effect.orElseSucceed(() => []),
    );
    for (const { attachmentId } of pages) ids.add(attachmentId);
  }
  return [...ids].map(
    (attachmentId) =>
      `Publish its page with \`${tool} render --from-thread ${shellQuote(threadId)} --attachment ${shellQuote(attachmentId)}\`.`,
  );
});

const workerSources = Effect.fn("ForkBot.workerRenderSources")(function* (
  botId: string,
  threadId: string,
  attachment: string | undefined,
) {
  const runtime = yield* BotRuntime;
  const owned = yield* (yield* runtime.store).getThread(threadId);
  if (owned?.botId !== botId) return yield* toolError("That Worker thread is not yours.");
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(ThreadId.make(threadId))
    .pipe(Effect.mapError(() => toolError("Could not read the Worker thread.")));
  if (shell === null) return yield* toolError("The Worker thread no longer exists.");
  const records = yield* threads
    .getProjectThreadRecords({ projectId: shell.projectId, threadId: ThreadId.make(threadId) }, [
      "runs",
    ])
    .pipe(Effect.mapError(() => toolError("Could not read the Worker's runs.")));
  const runs = records.runs
    .filter((run) => run.status === "completed")
    .toSorted((left, right) => right.ordinal - left.ordinal);
  for (const run of attachment === undefined ? runs.slice(0, 1) : runs) {
    const pages = yield* workerRunPages(shell.projectId, threadId, run.id).pipe(
      Effect.mapError(() => toolError("Could not read the Worker's pages.")),
    );
    if (attachment === undefined && pages.length > 0) return pages.slice(0, 8);
    const selected = pages.find((page) => page.attachmentId === attachment);
    if (selected !== undefined) return [selected];
  }
  return yield* toolError("No matching HTML pages in the Worker's completed runs.");
});

export const publishBotRender = Effect.fn("ForkBot.publishRender")(function* (
  botId: string,
  input:
    | { readonly html: string; readonly title: string; readonly height: number }
    | { readonly fromThread: string; readonly attachment?: string; readonly title?: string },
  renderer: HtmlRender.HtmlRender["Service"],
) {
  const runtime = yield* BotRuntime;
  const store = yield* runtime.store;
  const bot = yield* store.getBot(botId);
  const turn = yield* store.getTurn(botId);
  if (!bot?.workThreadId || turn === null || turn.threadId !== bot.workThreadId) {
    return yield* toolError("Render requires an active bot turn.");
  }
  const threadId = ThreadId.make(bot.workThreadId);
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const widgets = yield* UiStore;
  const created: string[] = [];
  const registrations: NewWidget[] = [];
  let widgetsRegistered = false;
  let registered = false;
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const pages: BotHtmlRenderReference[] = [];
      const at = yield* nowIso;
      const addPage = (page: HtmlRenderReference, stateJson: string | null) => {
        const widgetId = page.attachmentId;
        registrations.push({
          widgetId,
          attachmentId: page.attachmentId,
          scopeKind: "bot",
          scopeId: botId,
          stateJson,
          at,
        });
        pages.push({ ...page, widgetId, sandboxVersion: 2 });
      };
      if ("html" in input) {
        const page = yield* restore(
          renderer.publish({
            ...input,
            threadId,
            localImages: false,
            recordForMcp: false,
            sandboxV2: true,
          }),
        ).pipe(Effect.mapError((error) => toolError(error.message)));
        const path = renderPath(attachmentsDir, page.attachmentId);
        if (path !== null) created.push(path);
        addPage(page, null);
      } else {
        const sourcePages = yield* restore(
          workerSources(botId, input.fromThread, input.attachment),
        );
        if (sourcePages.length > 1 && input.title !== undefined) {
          return yield* toolError("--title can only override one Worker page.");
        }
        const sources = sourcePages.map((page) => ({
          page,
          path: resolveAttachmentPathById({ attachmentsDir, attachmentId: page.attachmentId }),
        }));
        if (sources.some(({ path }) => path === null))
          return yield* toolError("A Worker page file is missing.");
        for (const source of sources) {
          const attachmentId = createAttachmentId(threadId, "html");
          const path = attachmentId === null ? null : renderPath(attachmentsDir, attachmentId);
          if (attachmentId === null || path === null)
            return yield* toolError("Invalid work thread attachment path.");
          created.push(path);
          // Wait for the filesystem write before cleanup can remove its destination.
          yield* restore(fs.copyFile(source.path!, path).pipe(Effect.uninterruptible)).pipe(
            Effect.mapError(() => toolError("Could not copy a Worker page.")),
          );
          const stateJson = yield* widgets
            .getSourceState(source.page.attachmentId, input.fromThread)
            .pipe(Effect.mapError(() => toolError("Could not read the Worker page state.")));
          addPage(
            {
              ...source.page,
              attachmentId,
              title: input.title?.slice(0, HTML_RENDER_MAX_TITLE_LENGTH) ?? source.page.title,
            },
            stateJson,
          );
        }
      }
      yield* restore(
        runtime.turnLock.withPermit(
          Effect.uninterruptible(
            Effect.gen(function* () {
              if ((yield* store.getTurn(botId))?.runId !== turn.runId) {
                return yield* toolError(
                  "The active turn ended before the pages could be registered.",
                );
              }
              yield* widgets
                .register(registrations)
                .pipe(Effect.mapError(() => toolError("Could not register widget state.")));
              widgetsRegistered = true;
              yield* store.registerRenders(botId, turn.runId, pages, at);
              registered = true;
            }),
          ),
        ),
      );
      return `Prepared ${pages.length} HTML ${pages.length === 1 ? "page" : "pages"} for this turn.`;
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() =>
          registered
            ? Effect.void
            : Effect.gen(function* () {
                yield* removeRenderFiles(fs, created.flatMap(attachmentStoragePaths));
                if (widgetsRegistered)
                  yield* widgets.deleteAttachments(registrations.map((row) => row.attachmentId));
              }).pipe(
                Effect.catch((cause) =>
                  Effect.logError("Could not roll back Bot HTML pages.", { cause }),
                ),
              ),
        ),
      ),
    ),
  );
});
