import * as NodeSqlite from "node:sqlite";
import type { ForkUiScopeKind, ForkUiWidgetState } from "@t3tools/fork-client/ui";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../../config.ts";
import { parseAttachmentFileExtension } from "../../attachmentStore.ts";

export class UiStoreError extends Schema.TaggedError<UiStoreError>()("ForkUiStoreError", {
  cause: Schema.Defect(),
}) {}

type Row = {
  widget_id: string;
  attachment_id: string;
  scope_kind: ForkUiScopeKind;
  scope_id: string;
  sandbox_version: number;
  revision: number;
  state_json: string | null;
  updated_at: string;
};

export interface NewWidget {
  readonly widgetId: string;
  readonly attachmentId: string;
  readonly scopeKind: ForkUiScopeKind;
  readonly scopeId: string;
  readonly stateJson: string | null;
  readonly at: string;
}

function snapshot(row: Row): ForkUiWidgetState {
  return {
    widgetId: row.widget_id,
    attachmentId: row.attachment_id,
    scopeKind: row.scope_kind,
    scopeId: row.scope_id,
    sandboxVersion: row.sandbox_version,
    revision: row.revision,
    hasState: row.state_json !== null,
    state: row.state_json === null ? null : JSON.parse(row.state_json),
    updatedAt: row.updated_at,
  };
}

export function openUiDatabase(filePath: string) {
  const db = new NodeSqlite.DatabaseSync(filePath);
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS ui_widgets (
        widget_id TEXT PRIMARY KEY,
        attachment_id TEXT UNIQUE NOT NULL,
        scope_kind TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        sandbox_version INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0,
        state_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ui_widgets_scope ON ui_widgets (scope_kind, scope_id);
    `);
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    close: () => db.close(),
    get(widgetId: string) {
      const row = db.prepare("SELECT * FROM ui_widgets WHERE widget_id = ?").get(widgetId) as
        | Row
        | undefined;
      return row ? snapshot(row) : null;
    },
    attachmentVersion(attachmentId: string) {
      const row = db
        .prepare("SELECT sandbox_version FROM ui_widgets WHERE attachment_id = ?")
        .get(attachmentId);
      return row ? Number(row.sandbox_version) : null;
    },
    getSourceState(attachmentId: string, threadId: string) {
      const row = db
        .prepare(
          "SELECT state_json FROM ui_widgets WHERE attachment_id = ? AND scope_kind = 'thread' AND scope_id = ?",
        )
        .get(attachmentId, threadId);
      return (row?.state_json ?? null) as string | null;
    },
    register(widgets: ReadonlyArray<NewWidget>) {
      const insert = db.prepare(`INSERT INTO ui_widgets
        (widget_id, attachment_id, scope_kind, scope_id, sandbox_version, revision, state_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, 2, ?, ?, ?, ?)`);
      db.exec("BEGIN");
      try {
        for (const widget of widgets)
          insert.run(
            widget.widgetId,
            widget.attachmentId,
            widget.scopeKind,
            widget.scopeId,
            Number(widget.stateJson !== null),
            widget.stateJson,
            widget.at,
            widget.at,
          );
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    save(widgetId: string, baseRevision: number, stateJson: string, at: string) {
      const row = db
        .prepare(`UPDATE ui_widgets SET state_json = ?, revision = revision + 1, updated_at = ?
        WHERE widget_id = ? AND revision = ? RETURNING *`)
        .get(stateJson, at, widgetId, baseRevision) as Row | undefined;
      return row ? snapshot(row) : null;
    },
    deleteAttachments(ids: ReadonlyArray<string>) {
      if (ids.length === 0) return;
      db.prepare(
        "DELETE FROM ui_widgets WHERE attachment_id IN (SELECT value FROM json_each(?))",
      ).run(JSON.stringify(ids));
    },
    deleteByScope(scopeKind: ForkUiScopeKind, scopeId: string) {
      db.prepare("DELETE FROM ui_widgets WHERE scope_kind = ? AND scope_id = ?").run(
        scopeKind,
        scopeId,
      );
    },
  };
}

const make = Effect.gen(function* () {
  const { stateDir } = yield* ServerConfig;
  const path = yield* Path.Path;
  let database: ReturnType<typeof openUiDatabase> | undefined;
  yield* Effect.addFinalizer(() => Effect.sync(() => database?.close()));
  const use = <A>(operation: (db: ReturnType<typeof openUiDatabase>) => A) =>
    Effect.try({
      try: () => operation((database ??= openUiDatabase(path.join(stateDir, "ui.sqlite")))),
      catch: (cause) => new UiStoreError({ cause }),
    });
  return {
    get: (id: string) => use((db) => db.get(id)),
    attachmentVersion: (id: string) => use((db) => db.attachmentVersion(id)),
    getSourceState: (id: string, threadId: string) => use((db) => db.getSourceState(id, threadId)),
    register: (widgets: ReadonlyArray<NewWidget>) => use((db) => db.register(widgets)),
    save: (id: string, baseRevision: number, state: string, at: string) =>
      use((db) => db.save(id, baseRevision, state, at)),
    deleteAttachments: (ids: ReadonlyArray<string>) => use((db) => db.deleteAttachments(ids)),
    deleteByScope: (kind: ForkUiScopeKind, id: string) => use((db) => db.deleteByScope(kind, id)),
  };
});

export class UiStore extends Context.Service<UiStore, Effect.Success<typeof make>>()(
  "t3/fork/ui/store/UiStore",
) {}
export const uiStoreLayer = Layer.effect(UiStore, make);

// Only an HTML attachment's resolved on-disk name can select the sandbox policy.
export const sandboxVersionForAsset = Effect.fn("ForkUiStore.sandboxVersionForAsset")(function* (
  store: UiStore["Service"],
  resolvedPath: string,
) {
  const path = yield* Path.Path;
  if (path.extname(resolvedPath).toLowerCase() !== ".html") return null;
  const fs = yield* FileSystem.FileSystem;
  const { attachmentsDir } = yield* ServerConfig;
  const [file, root] = yield* Effect.all([
    fs.realPath(resolvedPath).pipe(Effect.orElseSucceed(() => path.resolve(resolvedPath))),
    fs.realPath(attachmentsDir).pipe(Effect.orElseSucceed(() => path.resolve(attachmentsDir))),
  ]);
  if (path.dirname(file) !== root) return null;
  const id = path.basename(file).slice(0, -5).toLowerCase();
  return parseAttachmentFileExtension(id) === "html" ? yield* store.attachmentVersion(id) : null;
});
