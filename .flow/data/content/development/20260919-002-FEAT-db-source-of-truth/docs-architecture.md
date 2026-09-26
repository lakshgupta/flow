---
id: development/20260919-002-FEAT-db-source-of-truth/docs-architecture
type: task
graph: development/20260919-002-FEAT-db-source-of-truth
title: Update architecture docs for the DB-canonical invariants
description: docs/architecture.md and AGENTS.md state DB canonical, markdown export-only, flow.db replaces flow.index
tags:
    - documentation
    - architecture
status: Done
links:
    - node: development/20260919-002-FEAT-db-source-of-truth/stop-file-reads
      context: Docs describe the model only after files stop being canonical
      relationships:
        - depends-on
---

# Update architecture docs for the DB-canonical invariants

Rewrite the invariant and design-principles sections of `docs/architecture.md` (and the matching wording in `AGENTS.md`) so they state that `flow.db` is canonical, content is block JSON, and markdown is an export. Remove the now-false "Markdown is canonical" and "index is derived and rebuildable" claims.

**Acceptance Criteria**
- `docs/architecture.md` describes `flow.db` as the single source of truth and markdown as export-only; the derived-index invariant is gone.
- `AGENTS.md` architecture notes agree with the new model.
- No remaining statement in either doc says Markdown is canonical or that the index is deletable/rebuildable.

**Evidence Strategy**
- Record the diff of the changed sections and a grep showing no stale invariant claims.

## Changes

`docs/architecture.md` (98 lines changed):
- One-sentence summary now says content lives in `.flow/config/flow.db` as Editor.js block JSON with Markdown export-only.
- Design Principles: "Markdown is canonical" / "Index is derived & rebuildable" / "Write Markdown first" replaced by "The database is canonical", "Markdown is export-only", "Index is a derived cache (projection of `flow.db`, never built from files)", "Durable writes" (WAL + `synchronous=FULL`, one transaction, `document_revisions`, integrity checks, pre-upgrade snapshots), and "Write DB first".
- System Context diagram and caption route through `flow.db` with `flow.index` as a cache and `.flow/data/*.md` export-only.
- Workspace tree documents `flow.db`, `version`, and `backups/<from>-<ts>/{flow.db,markdown/,snapshot.json}`; marks `data/` as the export-only tree; notes the `attachments` table.
- Domain Model: types are `documents` rows with `body_json`; graph membership is the `documents.graph` column, not a filesystem path.
- "Derived Index Architecture" → **Store & Derived Projections**: `internal/store` (canonical DB), `internal/blockjson` (codec), `internal/index` (store-projected cache); the old "delete flow.index → rebuild from Markdown" invariant is replaced with a from-`flow.db` invariant plus the `RunPreUpgrade` rollback snapshot.
- Component Responsibilities: added `internal/store` and `internal/blockjson`; `internal/workspace` is store-backed; `internal/markdown` is no longer a live read path; `internal/index` is store-projected.
- Core Flows: Init opens/creates the DB and imports legacy Markdown once; Mutation is one DB transaction + revision + derived projection with no Markdown write; Export/Import are the only `.flow/data` read/write paths.
- Multi-Surface Runtime: desktop bootstraps the store; workspace switching projects the derived index from the DB.
- Graph Operations rename: store `graph`/`path` columns move with an on-disk directory rename only for asset co-location.
- Architectural Invariants rewritten to the DB-canonical set.
- Nav anchor `#derived-index-architecture` → `#store--derived-projections`; workflow/test-command package lists updated.

`AGENTS.md`:
- Architecture Notes now state the DB is the source of truth, the index is a cache rebuilt from `flow.db` (never from Markdown), mutations write the DB first then refresh the index, and Markdown is export-only (`.flow/data` untouched on the normal path).

## Evidence
- Stale-claim grep: `grep -rniE "markdown is (the )?(source of truth|canonical)|index is (derived and )?rebuildable|index is deletable|write markdown first|rebuilt from markdown" docs/architecture.md AGENTS.md` → **(none)**.
- `git diff --stat docs/architecture.md AGENTS.md` → `docs/architecture.md | 98 +++---`, `AGENTS.md | 5 +--` (61 insertions, 42 deletions).
- Docs-only change: no code touched, so Go/frontend suites are unaffected.