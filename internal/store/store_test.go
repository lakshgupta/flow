package store

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"
)

// openTestStore opens a store in a fresh temp workspace.
func openTestStore(t *testing.T) (*Store, string) {
	t.Helper()

	// Literal paths keep this package free of a workspace → core → store import
	// cycle; the workspace contract itself is asserted in internal/workspace.
	flowPath := filepath.Join(t.TempDir(), ".flow")
	path := filepath.Join(flowPath, "config", "flow.db")

	s, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })

	return s, path
}

func TestSchemaCreatesCanonicalTables(t *testing.T) {
	s, _ := openTestStore(t)

	wantTables := []string{
		"documents",
		"document_revisions",
		"attachments",
		"graph_layout_positions",
		"graph_layout_viewports",
		"workspace_config",
		"workspace_state",
		"workspace_graph_directory_colors",
		"schema_migrations",
	}

	// The graph projections are derived from the documents and live only in the
	// index, so the store must not carry a second copy of them. The GUI settings
	// table was likewise replaced by the workspace_config singleton in v5.
	for _, dropped := range []string{"graph_nodes", "edges", "graph_edge_violations", "workspace_gui_settings"} {
		var name string
		err := s.DB().QueryRow(
			`SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?`,
			dropped,
		).Scan(&name)
		if err != sql.ErrNoRows {
			t.Fatalf("store table %q = %v (want ErrNoRows: derived projections belong to the index)", dropped, err)
		}
	}

	for _, table := range wantTables {
		var name string
		err := s.DB().QueryRow(
			`SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?`,
			table,
		).Scan(&name)
		if err != nil {
			t.Fatalf("table %q missing: %v", table, err)
		}
	}

	version, err := s.currentSchemaVersion()
	if err != nil {
		t.Fatalf("currentSchemaVersion() error = %v", err)
	}
	if version != schemaVersion {
		t.Fatalf("schema version = %d, want %d", version, schemaVersion)
	}
}

func TestOpenAppliesDurabilityPragmas(t *testing.T) {
	s, _ := openTestStore(t)

	journalMode, err := s.JournalMode()
	if err != nil {
		t.Fatalf("JournalMode() error = %v", err)
	}
	if journalMode != "wal" {
		t.Fatalf("journal_mode = %q, want %q", journalMode, "wal")
	}

	synchronous, err := s.Synchronous()
	if err != nil {
		t.Fatalf("Synchronous() error = %v", err)
	}
	if synchronous != "full" {
		t.Fatalf("synchronous = %q, want %q", synchronous, "full")
	}
}

func TestOpenIsIdempotentAcrossReopen(t *testing.T) {
	s, path := openTestStore(t)

	if _, err := s.DB().Exec(
		`INSERT INTO documents (id, type, feature_slug, graph, title, description_text, body_json, content_format, tags_json, created_at, updated_at, task_status, command_name, command_run)
		 VALUES ('doc-1', 'note', 'demo', 'demo', 'Title', '', '[]', 'editorjs', '[]', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '', '', '')`,
	); err != nil {
		t.Fatalf("insert document: %v", err)
	}

	if err := s.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("reopen Open() error = %v", err)
	}
	defer func() { _ = reopened.Close() }()

	version, err := reopened.currentSchemaVersion()
	if err != nil {
		t.Fatalf("currentSchemaVersion() error = %v", err)
	}
	if version != schemaVersion {
		t.Fatalf("schema version after reopen = %d, want %d", version, schemaVersion)
	}

	var migrationRows int
	if err := reopened.DB().QueryRow(`SELECT COUNT(*) FROM schema_migrations`).Scan(&migrationRows); err != nil {
		t.Fatalf("count migrations: %v", err)
	}
	if migrationRows != 1 {
		t.Fatalf("schema_migrations rows = %d, want 1 (idempotent)", migrationRows)
	}

	var title string
	if err := reopened.DB().QueryRow(`SELECT title FROM documents WHERE id = 'doc-1'`).Scan(&title); err != nil {
		t.Fatalf("read document after reopen: %v", err)
	}
	if title != "Title" {
		t.Fatalf("document title after reopen = %q, want %q", title, "Title")
	}
}

func TestIntegrityCheckHealthyAndCorrupted(t *testing.T) {
	s, path := openTestStore(t)

	// Grow the database beyond a single page so a late page can be corrupted
	// without touching page 1 (sqlite_schema) or the schema_migrations page.
	for i := 0; i < 200; i++ {
		body := make([]byte, 2048)
		for j := range body {
			body[j] = byte('a' + (i % 26))
		}
		if _, err := s.DB().Exec(
			`INSERT INTO documents (id, type, feature_slug, graph, title, description_text, body_json, content_format, tags_json, created_at, updated_at, task_status, command_name, command_run)
			 VALUES (?, 'note', 'demo', 'demo', 'Title', '', ?, 'editorjs', '[]', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '', '', '')`,
			"doc-"+string(rune('a'+i%26))+string(rune('0'+i/26)),
			string(body),
		); err != nil {
			t.Fatalf("insert document %d: %v", i, err)
		}
	}

	if err := s.IntegrityCheck(); err != nil {
		t.Fatalf("IntegrityCheck() on healthy DB error = %v", err)
	}

	if err := s.Checkpoint(); err != nil {
		t.Fatalf("Checkpoint() error = %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat database: %v", err)
	}
	if info.Size() < 4*4096 {
		t.Fatalf("database size = %d, want at least 4 pages for a corruption test", info.Size())
	}

	// Corrupt the documents b-tree page (page 3), leaving page 1
	// (sqlite_schema) and page 2 (schema_migrations) intact so Open still
	// succeeds and IntegrityCheck is the component that reports the damage.
	pageSize := 4096
	file, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		t.Fatalf("open database for corruption: %v", err)
	}
	garbage := make([]byte, pageSize)
	for i := range garbage {
		garbage[i] = 0xFF
	}
	if _, err := file.WriteAt(garbage, int64(2*pageSize)); err != nil {
		_ = file.Close()
		t.Fatalf("corrupt database: %v", err)
	}
	if err := file.Close(); err != nil {
		t.Fatalf("close corrupted database: %v", err)
	}

	corrupted, err := Open(path)
	if err != nil {
		// A corruption severe enough to fail Open is still detected; report it
		// as the expected failure.
		t.Logf("Open() rejected the corrupted database: %v", err)
		return
	}
	defer func() { _ = corrupted.Close() }()

	if err := corrupted.IntegrityCheck(); err == nil {
		t.Fatal("IntegrityCheck() on corrupted DB = nil, want an error")
	}
}

func TestBackupProducesRestorableSnapshot(t *testing.T) {
	s, _ := openTestStore(t)

	if _, err := s.DB().Exec(
		`INSERT INTO documents (id, type, feature_slug, graph, title, description_text, body_json, content_format, tags_json, created_at, updated_at, task_status, command_name, command_run)
		 VALUES ('doc-1', 'note', 'demo', 'demo', 'Snapshot', '', '[]', 'editorjs', '[]', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '', '', '')`,
	); err != nil {
		t.Fatalf("insert document: %v", err)
	}

	dst := filepath.Join(t.TempDir(), "backups", "snapshot.db")
	if err := s.Backup(dst); err != nil {
		t.Fatalf("Backup() error = %v", err)
	}

	backupDB, err := sql.Open("sqlite", "file:"+dst)
	if err != nil {
		t.Fatalf("open backup: %v", err)
	}
	defer func() { _ = backupDB.Close() }()

	var title string
	if err := backupDB.QueryRow(`SELECT title FROM documents WHERE id = 'doc-1'`).Scan(&title); err != nil {
		t.Fatalf("read backup document: %v", err)
	}
	if title != "Snapshot" {
		t.Fatalf("backup title = %q, want %q", title, "Snapshot")
	}

	// A backup must not silently overwrite an existing recovery point.
	if err := s.Backup(dst); err == nil {
		t.Fatal("Backup() over an existing target = nil, want an error")
	}
}
