package store

import (
	"database/sql"
	"fmt"
	"os"
	"strings"
	"time"
)

// schemaVersion is the current canonical schema version. Bump it and add the
// corresponding migration step whenever the schema changes.
//
// History:
//
//	1 — initial canonical schema.
//	2 — documents.path and documents.frontmatter_json, so markdown export can
//	    reproduce a document's original location and unmodelled frontmatter
//	    fields (links, command env, color, session) without data loss.
//	3 — documents_path_idx, so a path lookup is an indexed query instead of a
//	    scan of every document row.
//	4 — dropped the graph_nodes, edges, and graph_edge_violations tables. They
//	    were carried over from the legacy derived index with the intent of
//	    becoming the store's write path, but nothing ever populated them: the
//	    derived index owns every graph projection and rebuilds it from the store
//	    documents, so the store copies only duplicated derived state.
//	5 — made the store the source of truth for workspace configuration. Added
//	    the workspace_config singleton (port, appearance, panel ratios, command
//	    timeout, canvas flags, integration hosts/projects) and dropped the
//	    never-populated workspace_gui_settings table it replaces. The graph
//	    directory colors and graph layout tables stay and are now written here
//	    rather than in the derived index.
//	6 — moved asset bytes into the store: attachments gained `content` (the
//	    file's bytes, NULL for rows whose file still lives on disk) and `size`,
//	    so a purged workspace keeps its images inside flow.db. Serving reads the
//	    row first and falls back to disk for legacy rows.
//	7 — moved the workspace version marker into the store. Added the
//	    workspace_state singleton (the Flow version that last opened the
//	    workspace), so the pre-upgrade snapshot decision reads it from the
//	    database through a non-migrating inspection open instead of a
//	    `.flow/config/version` file. The table is never dropped, so the version
//	    survives every later migration.
//	8 — added pinned_blocks for pinned-block bookmarks, and backfilled
//	    per-block identity/creation metadata (`tunes.flowBlock`) into every
//	    stored block so legacy content can be pinned and grouped by date.
//	9 — one `list-item` block per list, checklist and toggle item.
//	10 — added graph_canvas_sections for manual canvas sections: a named group
//	     of node ids whose container rectangle is derived from its members.
//	11 — added documents.revision, an integer version that increments on every
//	     real write so clients can detect external updates and declare an exact
//	     base revision on save.
const schemaVersion = 11

// schemaMigration is one ordered schema step. Steps run inside a single
// transaction and each applied version is recorded, so the bookkeeping shows
// which versions actually ran rather than only the final target.
type schemaMigration struct {
	version int
	apply   func(transaction *sql.Tx) error
}

// schemaMigrations lists every step after the initial schema, oldest first. The
// initial schema itself is created whole by applySchema for a fresh database.
var schemaMigrations = []schemaMigration{
	{version: 2, apply: migrateToVersion2},
	{version: 3, apply: migrateToVersion3},
	{version: 4, apply: migrateToVersion4},
	{version: 5, apply: migrateToVersion5},
	{version: 6, apply: migrateToVersion6},
	{version: 7, apply: migrateToVersion7},
	{version: 8, apply: migrateToVersion8},
	{version: 9, apply: migrateToVersion9},
	{version: 10, apply: migrateToVersion10},
	{version: 11, apply: migrateToVersion11},
}

// migrateToVersion2 adds the document path and preserved frontmatter columns.
func migrateToVersion2(transaction *sql.Tx) error {
	if _, err := transaction.Exec(`ALTER TABLE documents ADD COLUMN path TEXT NOT NULL DEFAULT ''`); err != nil {
		return fmt.Errorf("add documents.path: %w", err)
	}
	if _, err := transaction.Exec(`ALTER TABLE documents ADD COLUMN frontmatter_json TEXT NOT NULL DEFAULT '{}'`); err != nil {
		return fmt.Errorf("add documents.frontmatter_json: %w", err)
	}
	return nil
}

// migrateToVersion3 indexes the document path used by path lookups.
func migrateToVersion3(transaction *sql.Tx) error {
	if _, err := transaction.Exec(`CREATE INDEX IF NOT EXISTS documents_path_idx ON documents(path)`); err != nil {
		return fmt.Errorf("create documents_path_idx: %w", err)
	}
	return nil
}

// migrateToVersion4 drops the graph projection tables that were carried over
// from the legacy derived index but never promoted to the write path. Every
// graph projection is derived from the documents and lives in
// `.flow/config/flow.index`, which is rebuilt from this store after each
// mutation, so keeping a second empty copy here only duplicated derived state.
func migrateToVersion4(transaction *sql.Tx) error {
	for _, table := range []string{"edges", "graph_nodes", "graph_edge_violations"} {
		if _, err := transaction.Exec(`DROP TABLE IF EXISTS ` + table); err != nil {
			return fmt.Errorf("drop %s: %w", table, err)
		}
	}
	return nil
}

// migrateToVersion5 makes the store the source of truth for workspace
// configuration. It creates the workspace_config singleton and drops the
// never-populated workspace_gui_settings table that the index used to own. The
// graph directory colors and graph layout tables already exist and are simply
// now written through this package.
func migrateToVersion5(transaction *sql.Tx) error {
	if _, err := transaction.Exec(workspaceConfigTableSQL); err != nil {
		return fmt.Errorf("create workspace_config: %w", err)
	}

	if _, err := transaction.Exec(`DROP TABLE IF EXISTS workspace_gui_settings`); err != nil {
		return fmt.Errorf("drop workspace_gui_settings: %w", err)
	}

	return nil
}

// migrateToVersion6 moves asset bytes into the store. `content` is nullable so
// every existing row keeps working: a NULL means the file still lives on disk
// and the serve path falls back to reading it. `size` defaults to 0 for the
// same reason and is filled in as rows are rewritten with their bytes.
func migrateToVersion6(transaction *sql.Tx) error {
	if _, err := transaction.Exec(`ALTER TABLE attachments ADD COLUMN content BLOB`); err != nil {
		return fmt.Errorf("add attachments.content: %w", err)
	}
	if _, err := transaction.Exec(`ALTER TABLE attachments ADD COLUMN size INTEGER NOT NULL DEFAULT 0`); err != nil {
		return fmt.Errorf("add attachments.size: %w", err)
	}
	return nil
}

// migrateToVersion7 adds the workspace_state singleton that holds the Flow
// version which last opened the workspace. It is created with IF NOT EXISTS so
// the step is idempotent and a database that already carries the table (built
// fresh at v7) migrates cleanly.
func migrateToVersion7(transaction *sql.Tx) error {
	if _, err := transaction.Exec(workspaceStateTableSQL); err != nil {
		return fmt.Errorf("create workspace_state: %w", err)
	}
	return nil
}

// migrateToVersion8 adds pinned-block bookmarks and gives every stored block
// the identity/creation metadata pins are keyed on. Blocks are stored as an
// array of Editor.js block objects; the metadata lives in each block's tune
// data because Editor.js drops its own block id from saved output while tune
// data round-trips. A block that already has `tunes.flowBlock` keeps its
// values, so the step is idempotent and re-running it cannot re-date content.
func migrateToVersion8(transaction *sql.Tx) error {
	if _, err := transaction.Exec(pinnedBlocksTableSQL); err != nil {
		return fmt.Errorf("create pinned_blocks: %w", err)
	}

	rows, err := transaction.Query(`SELECT id, created_at, body_json FROM documents`)
	if err != nil {
		return fmt.Errorf("read documents for block metadata: %w", err)
	}
	type documentBody struct {
		id        string
		createdAt string
		body      []byte
	}
	var documents []documentBody
	for rows.Next() {
		var document documentBody
		var body string
		if err := rows.Scan(&document.id, &document.createdAt, &body); err != nil {
			_ = rows.Close()
			return fmt.Errorf("scan document for block metadata: %w", err)
		}
		document.body = []byte(body)
		documents = append(documents, document)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return fmt.Errorf("iterate documents for block metadata: %w", err)
	}
	_ = rows.Close()

	for _, document := range documents {
		body, changed, err := backfillBlockMetadata(document.body, document.createdAt)
		if err != nil {
			return fmt.Errorf("backfill block metadata for %s: %w", document.id, err)
		}
		if !changed {
			continue
		}
		if _, err := transaction.Exec(`UPDATE documents SET body_json = ? WHERE id = ?`, string(body), document.id); err != nil {
			return fmt.Errorf("write block metadata for %s: %w", document.id, err)
		}
	}

	return nil
}

// migrateToVersion9 replaces the nested-tree list block shapes with one
// `list-item` block per item. Documents and revisions are rewritten in place;
// the first split item keeps the legacy block id and tune data, so pins on a
// whole list resolve to its first item. The rewrite is idempotent because
// `list-item` blocks are left untouched.
func migrateToVersion9(transaction *sql.Tx) error {
	documents, err := transaction.Query(`SELECT id, created_at, body_json FROM documents`)
	if err != nil {
		return fmt.Errorf("read documents for list items: %w", err)
	}
	type bodyRow struct {
		id        string
		createdAt string
		body      string
	}
	var documentBodies []bodyRow
	for documents.Next() {
		var row bodyRow
		if err := documents.Scan(&row.id, &row.createdAt, &row.body); err != nil {
			_ = documents.Close()
			return fmt.Errorf("scan document for list items: %w", err)
		}
		documentBodies = append(documentBodies, row)
	}
	if err := documents.Err(); err != nil {
		_ = documents.Close()
		return fmt.Errorf("iterate documents for list items: %w", err)
	}
	_ = documents.Close()

	for _, row := range documentBodies {
		body, changed, err := splitLegacyListBlocks([]byte(row.body), row.createdAt)
		if err != nil {
			return fmt.Errorf("split list blocks for %s: %w", row.id, err)
		}
		if !changed {
			continue
		}
		if _, err := transaction.Exec(`UPDATE documents SET body_json = ? WHERE id = ?`, string(body), row.id); err != nil {
			return fmt.Errorf("write list blocks for %s: %w", row.id, err)
		}
	}

	revisions, err := transaction.Query(`SELECT id, created_at, body_json FROM document_revisions`)
	if err != nil {
		return fmt.Errorf("read revisions for list items: %w", err)
	}
	type revisionRow struct {
		id        int64
		createdAt string
		body      string
	}
	var revisionBodies []revisionRow
	for revisions.Next() {
		var row revisionRow
		if err := revisions.Scan(&row.id, &row.createdAt, &row.body); err != nil {
			_ = revisions.Close()
			return fmt.Errorf("scan revision for list items: %w", err)
		}
		revisionBodies = append(revisionBodies, row)
	}
	if err := revisions.Err(); err != nil {
		_ = revisions.Close()
		return fmt.Errorf("iterate revisions for list items: %w", err)
	}
	_ = revisions.Close()

	for _, row := range revisionBodies {
		body, changed, err := splitLegacyListBlocks([]byte(row.body), row.createdAt)
		if err != nil {
			return fmt.Errorf("split list blocks in revision %d: %w", row.id, err)
		}
		if !changed {
			continue
		}
		if _, err := transaction.Exec(`UPDATE document_revisions SET body_json = ? WHERE id = ?`, string(body), row.id); err != nil {
			return fmt.Errorf("write list blocks in revision %d: %w", row.id, err)
		}
	}
	return nil
}

// migrateToVersion10 adds the manual canvas sections table: each row is one
// named group of node ids for a graph. The section rectangle is not stored
// because it is derived from the live member node positions.
func migrateToVersion10(transaction *sql.Tx) error {
	if _, err := transaction.Exec(graphCanvasSectionsTableSQL); err != nil {
		return fmt.Errorf("create graph_canvas_sections: %w", err)
	}
	return nil
}

// migrateToVersion11 adds the durable document revision number. Existing rows
// start at revision 1, matching the first revision of a fresh document.
func migrateToVersion11(transaction *sql.Tx) error {
	var count int
	if err := transaction.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('documents') WHERE name = 'revision'`).Scan(&count); err != nil {
		return fmt.Errorf("check documents.revision: %w", err)
	}
	if count > 0 {
		return nil
	}
	if _, err := transaction.Exec(`ALTER TABLE documents ADD COLUMN revision INTEGER NOT NULL DEFAULT 1`); err != nil {
		return fmt.Errorf("add documents.revision: %w", err)
	}
	return nil
}

// graphCanvasSectionsTableSQL creates the manual canvas sections table. Shared
// by the initial schema and the v10 migration so a fresh database and a
// migrated one agree.
const graphCanvasSectionsTableSQL = `
CREATE TABLE IF NOT EXISTS graph_canvas_sections (
	graph_path TEXT NOT NULL,
	section_id TEXT NOT NULL,
	title TEXT NOT NULL,
	node_ids_json TEXT NOT NULL,
	sort_order INTEGER NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (graph_path, section_id)
);

CREATE INDEX IF NOT EXISTS graph_canvas_sections_graph_idx ON graph_canvas_sections(graph_path, sort_order);
`

// pinnedBlocksTableSQL creates the pin table. Shared by the initial schema and
// the v8 migration so a fresh database and a migrated one agree.
const pinnedBlocksTableSQL = `
CREATE TABLE IF NOT EXISTS pinned_blocks (
	document_id TEXT NOT NULL,
	block_id TEXT NOT NULL,
	pinned_at TEXT NOT NULL,
	PRIMARY KEY (document_id, block_id)
);

CREATE INDEX IF NOT EXISTS pinned_blocks_pinned_idx ON pinned_blocks(pinned_at);
`

// workspaceStateTableSQL creates the workspace version singleton. It is shared
// by the initial schema and the v7 migration so both paths produce the same
// table, and the table is deliberately kept across every later migration so the
// recorded version is still readable while an upgrade is pending.
const workspaceStateTableSQL = `
CREATE TABLE IF NOT EXISTS workspace_state (
	singleton_key INTEGER NOT NULL PRIMARY KEY CHECK(singleton_key = 1),
	version TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
`

// workspaceConfigTableSQL creates the workspace configuration singleton. It is
// shared by the initial schema and the v5 migration so both paths produce the
// same table.
const workspaceConfigTableSQL = `
CREATE TABLE IF NOT EXISTS workspace_config (
	singleton_key INTEGER NOT NULL PRIMARY KEY CHECK(singleton_key = 1),
	port INTEGER NOT NULL,
	appearance TEXT NOT NULL,
	panel_left_ratio REAL NOT NULL,
	panel_right_ratio REAL NOT NULL,
	command_timeout TEXT NOT NULL DEFAULT '',
	graph_canvas_enabled_json TEXT NOT NULL DEFAULT '{}',
	jira_json TEXT NOT NULL DEFAULT '{}',
	aha_json TEXT NOT NULL DEFAULT '{}',
	updated_at TEXT NOT NULL
);
`

// schemaSQL creates the canonical store schema. It is executed inside a single
// transaction and is written with IF NOT EXISTS so a partially applied schema
// can be completed idempotently.
//
//	9 — one list item per block. Every `nested-list`, `checklist` and
//	    `toggle-list` block in documents and revisions is split into `list-item`
//	    blocks (marker, depth, content, checked, collapsed). The first item
//	    keeps the legacy block id and tunes so existing pins follow it.
//
// `documents.body_json` holds Editor.js block data; `content_format` records
// how to interpret it. The workspace configuration and layout tables hold user
// state that is not derived from documents; the derived graph projections
// (edges, graph nodes, edge violations) live in `.flow/config/flow.index` and
// are not duplicated here.
const schemaSQL = `
CREATE TABLE IF NOT EXISTS documents (
	id TEXT PRIMARY KEY,
	type TEXT NOT NULL,
	feature_slug TEXT NOT NULL,
	graph TEXT NOT NULL,
	title TEXT NOT NULL,
	description_text TEXT NOT NULL,
	body_json TEXT NOT NULL,
	content_format TEXT NOT NULL,
	tags_json TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	task_status TEXT NOT NULL,
	command_name TEXT NOT NULL,
	command_run TEXT NOT NULL,
	path TEXT NOT NULL DEFAULT '',
	frontmatter_json TEXT NOT NULL DEFAULT '{}',
	revision INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS documents_type_graph_idx ON documents(type, graph);
CREATE INDEX IF NOT EXISTS documents_feature_type_idx ON documents(feature_slug, type);
CREATE INDEX IF NOT EXISTS documents_path_idx ON documents(path);

CREATE TABLE IF NOT EXISTS document_revisions (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	document_id TEXT NOT NULL,
	body_json TEXT NOT NULL,
	content_format TEXT NOT NULL,
	created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS document_revisions_document_idx ON document_revisions(document_id, id);

CREATE TABLE IF NOT EXISTS attachments (
	path TEXT PRIMARY KEY,
	document_id TEXT NOT NULL,
	mime TEXT NOT NULL,
	created_at TEXT NOT NULL,
	content BLOB,
	size INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS attachments_document_idx ON attachments(document_id);

CREATE TABLE IF NOT EXISTS graph_layout_positions (
	graph_path TEXT NOT NULL,
	document_id TEXT NOT NULL,
	x REAL NOT NULL,
	y REAL NOT NULL,
	width REAL,
	height REAL,
	z_index INTEGER,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (graph_path, document_id)
);

CREATE INDEX IF NOT EXISTS graph_layout_positions_graph_idx ON graph_layout_positions(graph_path, document_id);

CREATE TABLE IF NOT EXISTS graph_layout_viewports (
	graph_path TEXT NOT NULL PRIMARY KEY,
	x REAL NOT NULL,
	y REAL NOT NULL,
	zoom REAL NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_graph_directory_colors (
	graph_path TEXT NOT NULL PRIMARY KEY,
	color TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

` + graphCanvasSectionsTableSQL + `
` + pinnedBlocksTableSQL + `
` + workspaceConfigTableSQL + `
` + workspaceStateTableSQL + `
`

// TargetSchemaVersion returns the schema version this binary expects. A
// recorded version below it means a pending migration the caller must treat as
// risky.
func TargetSchemaVersion() int {
	return schemaVersion
}

// SchemaVersionAt reports the schema version recorded at path without applying
// any migration, so callers can detect a pending upgrade before mutating the
// database. A missing database, or one with no migrations table yet, is
// reported as 0 (fresh).
func SchemaVersionAt(path string) (int, error) {
	if strings.TrimSpace(path) == "" {
		return 0, fmt.Errorf("store: database path must not be empty")
	}

	if _, err := os.Stat(path); err != nil {
		if os.IsNotExist(err) {
			return 0, nil
		}
		return 0, fmt.Errorf("store: stat database: %w", err)
	}

	db, err := openForInspection(path)
	if err != nil {
		return 0, err
	}
	defer func() { _ = db.Close() }()

	var version sql.NullInt64
	if err := db.QueryRow(`SELECT MAX(version) FROM schema_migrations`).Scan(&version); err != nil {
		if strings.Contains(err.Error(), "no such table") {
			return 0, nil
		}
		return 0, fmt.Errorf("store: read schema version: %w", err)
	}
	if !version.Valid {
		return 0, nil
	}
	return int(version.Int64), nil
}

// migrate applies pending schema versions. It is idempotent: re-running against
// an up-to-date database is a no-op and takes no write lock, which is what lets
// read-only commands open the store while another process is writing.
func (s *Store) migrate() error {
	current, err := s.currentSchemaVersion()
	if err != nil {
		if !isNoSuchTableError(err) {
			return err
		}
		// A database with no migration bookkeeping yet is fresh (or predates the
		// schema); build the canonical schema directly.
		return retryWriteError(s.applySchema)
	}

	if current > schemaVersion {
		return fmt.Errorf(
			"store: database schema version %d is newer than supported version %d",
			current,
			schemaVersion,
		)
	}

	if current == schemaVersion {
		return nil
	}

	// A fresh database is created at the current version directly.
	if current == 0 {
		return retryWriteError(s.applySchema)
	}

	return retryWriteError(func() error { return s.applyMigrations(current) })
}

// isNoSuchTableError reports whether err came from querying a table that does
// not exist yet, which is how a fresh database reports its schema version.
func isNoSuchTableError(err error) bool {
	if err == nil {
		return false
	}
	return strings.Contains(strings.ToLower(err.Error()), "no such table")
}

// applyMigrations upgrades an existing database from one schema version to the
// current one inside a single transaction.
func (s *Store) applyMigrations(from int) error {
	transaction, err := s.db.Begin()
	if err != nil {
		return fmt.Errorf("store: begin migration transaction: %w", err)
	}
	defer func() { _ = transaction.Rollback() }()

	if err := applyMigrationSteps(transaction, from, schemaMigrations); err != nil {
		return err
	}

	if err := transaction.Commit(); err != nil {
		return fmt.Errorf("store: commit migration transaction: %w", err)
	}
	return nil
}

// applyMigrationSteps applies every step newer than from, oldest first, and
// records each version as it is applied. Recording per step (rather than only
// the final target) means schema_migrations is an accurate history of what ran,
// so an interrupted upgrade is visible instead of looking like one big jump.
func applyMigrationSteps(transaction *sql.Tx, from int, steps []schemaMigration) error {
	for _, step := range steps {
		if step.version <= from {
			continue
		}

		if err := step.apply(transaction); err != nil {
			return fmt.Errorf("store: migrate to v%d: %w", step.version, err)
		}

		if _, err := transaction.Exec(
			`INSERT OR REPLACE INTO schema_migrations(version, applied_at) VALUES(?, ?)`,
			step.version,
			time.Now().UTC().Format(time.RFC3339Nano),
		); err != nil {
			return fmt.Errorf("store: record schema version %d: %w", step.version, err)
		}
	}

	return nil
}

// applySchema creates the canonical schema and records the schema version in
// one transaction.
func (s *Store) applySchema() error {
	transaction, err := s.db.Begin()
	if err != nil {
		return fmt.Errorf("store: begin schema transaction: %w", err)
	}
	defer func() { _ = transaction.Rollback() }()

	if _, err := transaction.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
		version INTEGER PRIMARY KEY,
		applied_at TEXT NOT NULL
	);`); err != nil {
		return fmt.Errorf("store: create migrations table: %w", err)
	}

	if _, err := transaction.Exec(schemaSQL); err != nil {
		return fmt.Errorf("store: create schema: %w", err)
	}

	if _, err := transaction.Exec(
		`INSERT OR REPLACE INTO schema_migrations(version, applied_at) VALUES(?, ?)`,
		schemaVersion,
		time.Now().UTC().Format(time.RFC3339Nano),
	); err != nil {
		return fmt.Errorf("store: record schema version: %w", err)
	}

	if err := transaction.Commit(); err != nil {
		return fmt.Errorf("store: commit schema transaction: %w", err)
	}

	return nil
}

// currentSchemaVersion returns the highest applied schema version, or 0 for a
// fresh database.
func (s *Store) currentSchemaVersion() (int, error) {
	var version sql.NullInt64
	err := s.db.QueryRow(`SELECT MAX(version) FROM schema_migrations`).Scan(&version)
	if err != nil {
		return 0, fmt.Errorf("store: read schema version: %w", err)
	}
	if !version.Valid {
		return 0, nil
	}
	return int(version.Int64), nil
}
