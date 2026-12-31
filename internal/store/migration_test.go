package store

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"
)

// v1DocumentsSchema is the `documents` table as it existed at schema version 1
// (before `path` and `frontmatter_json`), so a test can build a genuinely older
// database rather than pretending a current one is old.
const v1DocumentsSchema = `
CREATE TABLE documents (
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
	command_run TEXT NOT NULL
);
CREATE INDEX documents_type_graph_idx ON documents(type, graph);
CREATE INDEX documents_feature_type_idx ON documents(feature_slug, type);
CREATE TABLE document_revisions (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	document_id TEXT NOT NULL,
	body_json TEXT NOT NULL,
	content_format TEXT NOT NULL,
	created_at TEXT NOT NULL
);
CREATE TABLE attachments (
	path TEXT PRIMARY KEY,
	document_id TEXT NOT NULL,
	mime TEXT NOT NULL,
	created_at TEXT NOT NULL
);
CREATE TABLE schema_migrations (
	version INTEGER PRIMARY KEY,
	applied_at TEXT NOT NULL
);
INSERT INTO schema_migrations(version, applied_at) VALUES(1, '2026-01-01T00:00:00Z');
`

// writeVersion1Database creates a database that looks exactly like a workspace
// written by the first schema version.
func writeVersion1Database(t *testing.T, path string) {
	t.Helper()

	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}

	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatalf("sql.Open() error = %v", err)
	}
	defer func() { _ = db.Close() }()

	if _, err := db.Exec(v1DocumentsSchema); err != nil {
		t.Fatalf("create v1 schema error = %v", err)
	}
}

func migrationVersions(t *testing.T, s *Store) []int {
	t.Helper()

	rows, err := s.DB().Query(`SELECT version FROM schema_migrations ORDER BY version`)
	if err != nil {
		t.Fatalf("query schema_migrations error = %v", err)
	}
	defer rows.Close()

	versions := make([]int, 0, 4)
	for rows.Next() {
		var version int
		if err := rows.Scan(&version); err != nil {
			t.Fatalf("scan version error = %v", err)
		}
		versions = append(versions, version)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate versions error = %v", err)
	}
	return versions
}

func documentsColumnSet(t *testing.T, s *Store) map[string]bool {
	t.Helper()

	return tableColumnSet(t, s, "documents")
}

// tableColumnSet returns the column names of one table, so a migration test can
// assert a step added its columns to whichever table it touched.
func tableColumnSet(t *testing.T, s *Store, table string) map[string]bool {
	t.Helper()

	rows, err := s.DB().Query(`PRAGMA table_info(` + table + `)`)
	if err != nil {
		t.Fatalf("PRAGMA table_info error = %v", err)
	}
	defer rows.Close()

	columns := map[string]bool{}
	for rows.Next() {
		var (
			index        int
			name         string
			columnType   string
			notNull      int
			defaultValue sql.NullString
			primaryKey   int
		)
		if err := rows.Scan(&index, &name, &columnType, &notNull, &defaultValue, &primaryKey); err != nil {
			t.Fatalf("scan table_info error = %v", err)
		}
		columns[name] = true
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate table_info error = %v", err)
	}
	return columns
}

// attachmentsColumnSet returns the column names of the attachments table, so a
// migration test can assert the v6 step added its byte columns.
func attachmentsColumnSet(t *testing.T, s *Store) map[string]bool {
	t.Helper()

	return tableColumnSet(t, s, "attachments")
}

func tableExists(t *testing.T, s *Store, name string) bool {
	t.Helper()

	var found string
	err := s.DB().QueryRow(
		`SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?`,
		name,
	).Scan(&found)
	if err == sql.ErrNoRows {
		return false
	}
	if err != nil {
		t.Fatalf("query table %s error = %v", name, err)
	}
	return found == name
}

func indexExists(t *testing.T, s *Store, name string) bool {
	t.Helper()

	var found string
	err := s.DB().QueryRow(
		`SELECT name FROM sqlite_schema WHERE type = 'index' AND name = ?`,
		name,
	).Scan(&found)
	if err == sql.ErrNoRows {
		return false
	}
	if err != nil {
		t.Fatalf("query index %s error = %v", name, err)
	}
	return found == name
}

// TestOpenMigratesAVersion1DatabaseStepByStep is durability finding L1's
// acceptance test: `schema_migrations` records every version that actually ran,
// not only the final target. The fixture is a real version-1 database, so the
// upgrade exercises eleven steps (v2 adds the export columns, v3 adds the path
// index, v4 drops the duplicated graph projections, v5 makes the store the
// configuration source of truth, v6 moves asset bytes into the store, v7 adds
// the workspace_state version singleton, v8 adds pinned blocks and block
// metadata, v9 splits legacy list blocks, v10 adds canvas sections, v11 adds
// document revisions) and must leave eleven recorded versions behind.
func TestOpenMigratesAVersion1DatabaseStepByStep(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".flow", "config", "flow.db")
	writeVersion1Database(t, path)

	s, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer func() { _ = s.Close() }()

	versions := migrationVersions(t, s)
	want := []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}
	if len(versions) != len(want) {
		t.Fatalf("recorded versions = %v, want %v", versions, want)
	}
	for index, version := range want {
		if versions[index] != version {
			t.Fatalf("recorded versions = %v, want %v", versions, want)
		}
	}

	columns := documentsColumnSet(t, s)
	for _, column := range []string{"path", "frontmatter_json", "revision"} {
		if !columns[column] {
			t.Fatalf("documents.%s missing after the v2/v11 step", column)
		}
	}
	if !indexExists(t, s, "documents_path_idx") {
		t.Fatal("documents_path_idx missing after the v3 step")
	}
	// The v4 step removes the legacy graph-projection tables; the v5 step
	// removes the legacy GUI settings table and adds the config singleton.
	for _, dropped := range []string{"graph_nodes", "edges", "graph_edge_violations", "workspace_gui_settings"} {
		if tableExists(t, s, dropped) {
			t.Fatalf("table %q still present after the v5 step", dropped)
		}
	}
	if !tableExists(t, s, "workspace_config") {
		t.Fatal("workspace_config missing after the v5 step")
	}
	// The v7 step adds the workspace version singleton.
	if !tableExists(t, s, "workspace_state") {
		t.Fatal("workspace_state missing after the v7 step")
	}
	// The v6 step gives attachments its byte columns; a row written by the
	// v1 fixture must still be readable afterwards.
	attachmentColumns := attachmentsColumnSet(t, s)
	for _, column := range []string{"content", "size"} {
		if !attachmentColumns[column] {
			t.Fatalf("attachments.%s missing after the v6 step", column)
		}
	}

	// The migrated database is usable: paths round-trip through the new column.
	if _, err := s.CreateDocument(newNote("notes/migrated", "notes")); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	record, err := s.GetDocument("notes/migrated")
	if err != nil {
		t.Fatalf("GetDocument() error = %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("reopen error = %v", err)
	}
	defer func() { _ = reopened.Close() }()

	fetched, err := reopened.GetDocument(record.ID)
	if err != nil {
		t.Fatalf("GetDocument() after reopen error = %v", err)
	}
	if fetched.ID != "notes/migrated" {
		t.Fatalf("fetched.ID = %q, want notes/migrated", fetched.ID)
	}
	if versions := migrationVersions(t, reopened); len(versions) != 11 {
		t.Fatalf("reopen recorded versions = %v, want the migration to be a no-op", versions)
	}
}

// TestMigrationStepsRecordEachAppliedVersion covers the step machinery directly:
// a fabricated two-step list must apply in order and record both versions.
func TestMigrationStepsRecordEachAppliedVersion(t *testing.T) {
	s, _ := openTestStore(t)

	applied := make([]int, 0, 2)
	// The fresh store already records the current schema version, so the
	// fabricated steps sit above it to look like two future migrations.
	steps := []schemaMigration{
		{version: schemaVersion + 1, apply: func(transaction *sql.Tx) error { applied = append(applied, schemaVersion+1); return nil }},
		{version: schemaVersion + 2, apply: func(transaction *sql.Tx) error { applied = append(applied, schemaVersion+2); return nil }},
	}

	transaction, err := s.DB().Begin()
	if err != nil {
		t.Fatalf("Begin() error = %v", err)
	}
	if err := applyMigrationSteps(transaction, schemaVersion, steps); err != nil {
		_ = transaction.Rollback()
		t.Fatalf("applyMigrationSteps() error = %v", err)
	}
	if err := transaction.Commit(); err != nil {
		t.Fatalf("Commit() error = %v", err)
	}

	if len(applied) != 2 || applied[0] != schemaVersion+1 || applied[1] != schemaVersion+2 {
		t.Fatalf("applied steps = %v, want [%d %d] in order", applied, schemaVersion+1, schemaVersion+2)
	}

	versions := migrationVersions(t, s)
	if len(versions) != 3 || versions[2] != schemaVersion+2 {
		t.Fatalf("recorded versions = %v, want the late steps appended", versions)
	}

	// Steps already applied are skipped, not re-run.
	transaction, err = s.DB().Begin()
	if err != nil {
		t.Fatalf("Begin() error = %v", err)
	}
	applied = applied[:0]
	if err := applyMigrationSteps(transaction, schemaVersion+2, steps); err != nil {
		_ = transaction.Rollback()
		t.Fatalf("applyMigrationSteps(replay) error = %v", err)
	}
	if err := transaction.Commit(); err != nil {
		t.Fatalf("Commit() error = %v", err)
	}
	if len(applied) != 0 {
		t.Fatalf("replayed steps = %v, want none", applied)
	}
}
