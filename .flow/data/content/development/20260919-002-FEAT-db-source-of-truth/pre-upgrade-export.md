---
id: development/20260919-002-FEAT-db-source-of-truth/pre-upgrade-export
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Auto-export rollback snapshot before upgrades and risky migrations
description: Automatic rollback snapshot (DB copy + markdown export) before version upgrades/pending schema migrations; aborts without mutating the DB on failure — DONE
tags:
    - implementation
    - durability
status: Done
links:
    - node: development/20260919-002-FEAT-db-source-of-truth/import-export
      context: Rollback snapshots are produced by the export pipeline
      relationships:
        - depends-on
---

# Auto-export rollback snapshot before upgrades and risky migrations

Before a version upgrade or risky schema migration, automatically export a rollback snapshot (e.g. `.flow/config/backups/<from-version>-<timestamp>/`) and proceed only after it succeeds. If the export fails, abort the upgrade without mutating the DB.

**Acceptance Criteria**
- A simulated upgrade path writes the snapshot before any DB mutation (asserted by ordering/call-spy test).
- A forced export failure aborts the upgrade; the DB schema version and content are unchanged.
- A rollback test restores content from a snapshot and verifies document equality.

**Evidence Strategy**
- `go test ./internal/store ./internal/core -run 'TestPreUpgrade|TestRollback'`; record snapshot path and rollback result in the task body.

## Evidence

**Store primitives (`internal/store`).**
- `SchemaVersionAt(path)` (`schema.go`) reads the recorded schema version through a read-only connection (`mode=ro`) **without applying migrations**, so a pending upgrade is detectable before anything mutates; a missing database (or one with no `schema_migrations` table) reports 0. `TargetSchemaVersion()` exposes the version the binary expects.
- `SnapshotDatabase(src, dst)` (`health.go`) writes a consistent `VACUUM INTO` copy of an existing database **without opening/migrating it** and refuses an existing target, so it captures the exact pre-upgrade state and never overwrites an earlier recovery point. `Open` was refactored onto a shared `openHandle`.

**Orchestration (`internal/core/preupgrade.go`).**
- `RunPreUpgrade` short-circuits (no-op) for a fresh workspace or one already at the running version with no pending migration. Otherwise it creates `.flow/config/backups/<from-version>-<timestamp>/` and, in order, (1) the physical database snapshot, then (2) the portable markdown export — both before the caller opens the store. The markdown export is skipped while a migration is pending (the pre-migration schema may not decode); the database snapshot covers that case. A `snapshot.json` manifest records from/to version, reason (`version-upgrade`, `schema-migration`, `version-upgrade+schema-migration`), timestamp, and artifacts.
- Any failure removes the partial snapshot directory and returns an error, so the caller aborts without touching the database.

**Wiring (`internal/workspace`).**
- `EnsureInitialized` guards the workspace before seeding config/home; `GuardUpgrade(root)` is also called from `cmd/flow`'s `resolveRoot`, so **every** CLI command (including read-only `search`/`node`) is guarded, not just `init`/`create`. `openFlowStore` guards before the one-time bootstrap import as well.
- `.flow/config/version` records the Flow version that last completed initialization/guard; the marker advances only after the rollback point exists, so a repeated open in the same state does not snapshot again.

**Validation.**
- `go test ./internal/store -run 'TestSchemaVersion|TestSnapshotDatabase'` → ok: version peek without migration, missing DB = 0, snapshot opens with the committed document, existing-target refusal.
- `go test ./internal/core -run 'TestRunPreUpgrade'` → ok: `TestRunPreUpgradeSnapshotsBeforeAnyMutation` (call-spy order `schema → snapshot`, export skipped while migrating, and the database is **byte-for-byte unchanged** after the snapshot), `TestRunPreUpgradeExportsMarkdownForVersionUpgrade` (order `snapshot → export`, markdown tree + manifest written), `TestRunPreUpgradeAbortsOnExportFailure` (no partial snapshot left, DB bytes and document bodies unchanged, schema version unchanged), `TestRunPreUpgradeRestoresFromSnapshot` (**rollback**: delete one document + rewrite another, then re-import the markdown snapshot → restored id→body_json map equals the original), plus fresh-workspace and up-to-date no-ops.
- `go test ./internal/workspace -run 'TestEnsureInitialized'` → ok: a simulated older `.flow/config/version` produces exactly one `0.0.1-<timestamp>` snapshot containing `flow.db`, and the marker advances to the running version.
- End-to-end CLI smoke (throwaway workspace): after `flow init` and a simulated older marker, `flow search home` writes `.flow/config/backups/0.0.9-<timestamp>/{flow.db,markdown/,snapshot.json}` with reason `version-upgrade`, and a second `flow search` creates **no** additional snapshot.
- `go vet ./...` clean; `gofmt` clean on all changed files; full `go test ./...` → exit 0.