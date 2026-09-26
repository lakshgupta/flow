---
id: development/20260919-002-FEAT-db-source-of-truth/findings
type: note
graph: development/20260919-002-FEAT-db-source-of-truth
title: Durability and data-loss review findings
description: 'Severity-ordered review findings for the DB migration: 1 High, 7 Medium and 7 Low, all resolved, plus residual risks'
tags:
    - review
    - durability
links:
    - node: development/20260919-002-FEAT-db-source-of-truth/review-migration
      context: Findings produced by this review run
      relationships:
        - maps-to
---

# Durability and data-loss review findings

Review of the DB source-of-truth migration: `internal/store` (schema, WAL/FULL, transactions, revisions, backups), the import/export and pre-upgrade paths, attachment handling, and any leftover markdown-canonical code. Severity-ordered.

## High — resolved during this review

**H1. An identity change could lose the document and its revision history.**
*Area: correctness / data loss.*

`workspace.persistDocument` handled `previousID != record.ID` (an explicit id change via the API `id` field or `flow update --id`) with `DeleteDocument(previousID)` and then a separate `CreateDocument(record)`. Two independent transactions meant a crash between them left **neither** row — the document was gone — and `DeleteDocument` had already cascaded away `document_revisions`, so a successful rename also discarded the document's entire history.

*Fix:* new `store.RenameDocument(previousID, doc)` renames the row in place in one transaction (`UPDATE documents SET id = …`), moving `document_revisions` and `attachments` to the new id, appending a revision only when the body changed. `persistDocument` now uses it. Regression coverage: `internal/store.TestRenameDocumentIsAtomicAndCarriesRevisions` (revisions carried over, rename onto a taken id refused, fault injection inside the rename leaves the original intact) and `internal/workspace.TestUpdateDocumentIDChangeMovesRevisionsAtomically`. Both are mutation-checked: restoring the delete-then-create pair fails with `revisions after rename = 1, want 2`. See task `rename-atomicity`.

## Medium

**M1. Concurrent saves fail fast with `SQLITE_BUSY` instead of waiting.**
*Area: durability / correctness.* Store connections set `busy_timeout(5000)`, but in WAL mode SQLite returns `SQLITE_BUSY` immediately when another connection holds the write lock. Observed directly in `cmd/flow.TestServiceKillMidSavePreservesContent`: a save returned **500** with `database is locked (5) (SQLITE_BUSY)` in well under 500 ms while another connection held the lock. The doc comment "so short-lived concurrent processes wait instead of failing" is therefore inaccurate. Impact: a second in-flight save (service + CLI, or two browser tabs) can fail instead of retrying; no content is lost (the previous revision stays intact) but the edit depends on the next autosave. **Resolved** by `write-serialization`: per-path write locking plus bounded `SQLITE_BUSY`/`SQLITE_LOCKED` retry, and `store.Open` reads the recorded schema version first so a current database runs no DDL and takes no write lock. Tests: `store.TestUpdateDocumentRetriesTransientWriteLock`, `store.TestOpenDoesNotWriteWhenSchemaIsCurrent`, `store.TestConcurrentUpdatesAllPersist`, `workspace.TestConcurrentSavesBothPersist`, and the overlapping-save scenario in `cmd/flow.TestServiceKillMidSavePreservesContent`.

**M2. Import is not transactional.**
*Area: durability.* `core.ImportWorkspace` upserts document by document, so a failure partway leaves a partially imported database. Mitigated by the timestamped source-tree backup and by bootstrap being best-effort (`SkipInvalid`), but an explicit `flow import` that fails mid-run leaves mixed state. **Resolved** by `atomic-import-export`: `core.ImportWorkspace` reads and parses the whole tree before the store is opened, and `store.ImportDocuments` upserts the batch in one transaction. Tests: `store.TestImportDocumentsIsAllOrNothing`, `core.TestImportFailureLeavesStoreUnchanged`.

**M3. Export replaces the output tree non-atomically.**
*Area: durability.* `core.ExportWorkspace` does `os.RemoveAll(OutDir)` and then `os.Rename(tempDir, OutDir)`. A crash in that window destroys the previous export tree where one existed (the write itself is otherwise temp-then-rename and covered by `TestExportFailureLeavesPreviousTreeUntouched`). **Resolved** by `atomic-import-export`: the previous tree is parked (never deleted), the new tree is activated, and the parked copy is removed only after success — a failed activation is restored. Test: `core.TestExportActivationFailureRestoresPreviousTree`.

**M4. Revision history grows without bound.**
*Area: durability / storage.* Every body-changing save appends a `document_revisions` row; the editor autosaves on a 400 ms idle / 4 s max-gap cadence. There is no retention, pruning, or compaction, so a long-lived workspace grows unbounded in `flow.db`. **Resolved** by `revision-retention`: every revision append prunes to the newest `DefaultRevisionRetention` (50) inside the same transaction, so no write path can forget it, and `PruneRevisions` applies the cap database-wide for pre-existing history. Tests: `store.TestUpdateDocumentAppliesRetentionToHistory`, `store.TestPruneRevisionsTrimsWholeDatabase`.

**M5. The `attachments` table is never populated, and the docs claim it is.**
*Area: correctness / documentation.* `POST /api/files` writes the file next to the document but records no row; a single-document delete leaves the asset on disk; `docs/architecture.md` states "the store's `attachments` table tracks their document references". Impact: orphaned assets accumulate and there is no reference map for archives/restores. **Resolved** by `attachment-tracking`: an upload records an `attachments` row linked to its document, document moves/merges and graph renames repath their rows, and deleting a document removes the files its rows name (never orphaning an asset). Tests: `workspace.TestUploadedAssetIsRecordedAndDeletedWithItsDocument`, `workspace.TestMovingADocumentRepathsItsRecordedAttachments`, `workspace.TestMergingKeepsMergedAttachmentsAlive`, `store.TestAttachmentRecordsAndListsByDocument`, `store.TestAttachmentRepathAndDeleteCascade`, `httpapi.TestNewMuxUploadRecordsAttachmentInStore`. `docs/architecture.md` now describes the real behaviour.

## Low

- **L1 — every applied schema version is recorded (fixed).** `schemaMigrations` is an ordered step list and `applyMigrationSteps` records one `schema_migrations` row per step, so the table is a real history of what ran. Tests: `store.TestOpenMigratesAVersion1DatabaseStepByStep`, `store.TestMigrationStepsRecordEachAppliedVersion`.
- **L2 — an explicit `--store` is guarded (fixed).** New `workspace.GuardStoreUpgrade(root, storePath)` snapshots the database a command was actually pointed at (skipping the canonical one, already guarded by `resolveRoot`), and `flow import`/`flow export` call it before opening the store. Tests: `workspace.TestGuardStoreUpgradeSnapshotsExplicitStoreBeforeMigration`, `workspace.TestGuardStoreUpgradeSkipsAStoreWithNothingPending`, `cmd/flow.TestExportStoreFlagIsGuardedBeforeMigration`.
- **L3 — orphan rows are detected, not just prevented (fixed).** Foreign keys are deliberately not used (deletes already cascade inside their transaction, and a failed delete must roll the whole unit back), so `IntegrityCheck` now also counts revisions/attachments whose document is gone (empty-`document_id` uploads excluded by design) and fails with the count. Test: `workspace.TestEveryDocumentDeletePathCascadesReferences`.
- **L4 — store rows commit before the disk move (fixed).** `RenameGraph` persists every rewritten row first and only then renames the directory, so a failure leaves the export tree stale (which the next export rewrites) while every document stays reachable from the store; the error says so explicitly. Test: `workspace.TestRenameGraphKeepsContentReachableWhenTheDiskRenameFails`. A whole graph rename is still several store transactions — the store is canonical, so a partial store update is visible through the normal read path rather than hidden by a disk layout.
- **L5 — a failed markdown export no longer blocks access (fixed).** Once the database snapshot is on disk, an export failure is recorded on the result (`MarkdownExportError`) and in `snapshot.json` (`markdown: false`, `markdownError`) instead of deleting the snapshot and aborting; the partial tree is removed so the rollback point cannot look complete, and the next export regenerates it. Test: `core.TestRunPreUpgradeToleratesExportFailureAfterDatabaseSnapshot`.
- **L6 — path lookup is one indexed query (fixed).** `documents.path` is indexed (`documents_path_idx`, created by the v3 step) and the lookup queries it directly instead of listing documents. Test: `store.TestPathLookupIsIndexedAndSingleQuery`.
- **L7 — delete and reference stripping are one unit (fixed).** New `store.ApplyUpdatesAndDelete` applies the rewritten referencers and the deletes in a single transaction, and the delete path uses it. Test: `store.TestUpdatesAndDeleteAreOneTransaction`.

**M6. The home document cannot be updated through the CLI or the generic document API.**
*Area: correctness.* `workspace.applyDocumentPatch` (`internal/workspace/mutations.go`) handles note/task/command but has no `markdown.HomeDocument` case, so `flow node update --id home --body/--title …` fails with `unsupported document type markdown.HomeDocument` — reproduced while running this review. The same function backs the generic `PUT /api/documents/:id`; only the GUI's dedicated `/api/home` handler can write home. Before the DB flip home was a plain file that could be edited directly, so this became reachable only once the store became canonical. Impact: the workspace manual (home) cannot be maintained through the primary agent/CLI path. **Resolved** by `home-update-support`: `applyDocumentPatch` gained a `markdown.HomeDocument` case (common fields + body) and `UpdateDocumentByPath` skips graph-path derivation for home, so the CLI, the generic document API, and the desktop path all work; a rename/move request is rejected instead of ignored. Tests: `workspace.TestUpdateHomeDocumentThroughTheDocumentPatchPath`, `httpapi.TestNewMuxUpdatesHomeThroughDocumentAPI`.

**M7. Concurrent index rebuilds could rename a half-written projection into place.**
*Area: correctness.* `rebuildMu` serialized `ensureIndexExists` only; two overlapping rebuilds shared a single `flow.index.tmp`, so one could rename a partially written index over the live one (`query document parse failure: … no such table: parse_failures`). **Resolved** by `write-serialization`: the mutex now covers `Rebuild` and `RebuildFromWorkspaceDocuments`, and the temp index file is per-process and removed when the rename does not happen. Test: `index.TestConcurrentRebuildsLeaveACompleteIndex`.

All Medium findings above are resolved. The L1–L7 evidence is recorded in the `durability-hardening` task.

## Residual risks and untested paths

- Multi-process writers are partially modeled: contention, kill-mid-save, and two overlapping saves through the live service are covered (`cmd/flow.TestServiceKillMidSavePreservesContent`), but a save racing a separate CLI process is not.
- Caller-level multi-document mutations are covered for graph delete and for a failed graph rename (`workspace.TestEveryDocumentDeletePathCascadesReferences`, `workspace.TestRenameGraphKeepsContentReachableWhenTheDiskRenameFails`); a graph rename is still several store transactions, so a crash mid-rename leaves some rows renamed (content reachable, layout rewritable).
- `RenameDocument` and `ApplyUpdatesAndDelete` rollback are proven by fault injection (and a failing delete), not by a real `SIGKILL` mid-transaction on disk; the service-level kill tests cover the write path instead.
- The `flow sync` (jira/aha) write paths were not re-reviewed against the new store path.
- Attachments are now implemented and covered (upload, repath on move/merge, cascade on delete).

## Legacy markdown-canonical check

No leftover markdown-canonical code was found on the operating path: `ParseDocument`/`collectMarkdownFiles` are reachable only from `internal/core/migrate.go` (import/export) and `internal/index` refuses to rebuild projections from files unless a store projector is registered. The only stale statement found is the `attachments` claim in `docs/architecture.md` (finding M5).
