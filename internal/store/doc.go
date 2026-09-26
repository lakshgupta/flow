// Package store owns the canonical workspace database `.flow/config/flow.db`.
//
// Unlike the legacy internal/index projection — which is derived from Markdown
// files and rebuildable — this database is the single source of truth for
// workspace content (design/20260919-002-FEAT-db-source-of-truth). Document
// bodies are stored as Editor.js block JSON; Markdown is produced only by
// export.
//
// Durability model:
//
//   - WAL journaling, so a writer never blocks readers and commits are cheap.
//   - synchronous=FULL, so a committed transaction is durable across power loss.
//   - per-path write serialization inside a process plus bounded retry on
//     SQLITE_BUSY, so an overlapping save waits instead of failing (WAL mode
//     returns SQLITE_BUSY to a second writer without honoring busy_timeout).
//   - no DDL on open once the schema is current, so read-only commands never
//     take a write lock while another process is writing.
//   - one transaction per mutation, so a failed write leaves no partial state.
//   - append-on-save revisions, bounded by the retention policy
//     (DefaultRevisionRetention: the newest N per document, enforced on every
//     write and by PruneRevisions), and VACUUM INTO backups for recovery.
package store
