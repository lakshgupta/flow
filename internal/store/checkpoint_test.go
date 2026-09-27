package store

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"
)

// TestCheckpointFileFlushesWriteAheadLog proves that CheckpointFile makes the
// single main database file carry a committed row that still lived only in the
// write-ahead log, which is what makes relocating the file safe.
func TestCheckpointFileFlushesWriteAheadLog(t *testing.T) {
	t.Parallel()

	path := filepath.Join(t.TempDir(), "flow.db")

	// Create the probe table and let a clean close checkpoint the schema into
	// the main file, so a copy without its write-ahead log is still readable.
	database, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if _, err := database.DB().Exec(`CREATE TABLE checkpoint_probe (id INTEGER PRIMARY KEY, note TEXT NOT NULL)`); err != nil {
		t.Fatalf("create probe table: %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	// A committed row now lives only in the write-ahead log, because the
	// connection stays open and nothing has checkpointed it.
	database, err = Open(path)
	if err != nil {
		t.Fatalf("reopen error = %v", err)
	}
	defer func() { _ = database.Close() }()

	if _, err := database.DB().Exec(`INSERT INTO checkpoint_probe (note) VALUES ('flushed')`); err != nil {
		t.Fatalf("insert probe row: %v", err)
	}

	if got := countProbeRows(t, mainFileCopy(t, path)); got != 0 {
		t.Fatalf("precondition failed: main file already has %d probe rows", got)
	}

	if err := CheckpointFile(path); err != nil {
		t.Fatalf("CheckpointFile() error = %v", err)
	}

	if got := countProbeRows(t, mainFileCopy(t, path)); got != 1 {
		t.Fatalf("main file has %d probe rows after checkpoint, want 1", got)
	}
}

// mainFileCopy copies only the main database file — no `-wal` or `-shm` — so a
// query against it sees exactly what the single file carries.
func mainFileCopy(t *testing.T, path string) string {
	t.Helper()

	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	dst := filepath.Join(t.TempDir(), "main.db")
	if err := os.WriteFile(dst, data, 0o600); err != nil {
		t.Fatalf("write main file copy: %v", err)
	}
	return dst
}

func countProbeRows(t *testing.T, path string) int {
	t.Helper()

	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatalf("open main file copy: %v", err)
	}
	defer func() { _ = db.Close() }()

	var count int
	if err := db.QueryRow(`SELECT COUNT(*) FROM checkpoint_probe`).Scan(&count); err != nil {
		t.Fatalf("count probe rows: %v", err)
	}
	return count
}

// TestCheckpointFileDoesNotMigrate pins the other half of the contract: the
// helper inspects a database without advancing its schema, so relocating an old
// workspace can never silently upgrade it.
func TestCheckpointFileDoesNotMigrate(t *testing.T) {
	t.Parallel()

	path := filepath.Join(t.TempDir(), "flow.db")

	database, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	// Rewind to version 6 and drop the v7 table, so any code path that migrates
	// would bring the database back to the current version. A fresh store records
	// only its target version, so the history is written out explicitly.
	if _, err := database.DB().Exec(`
		DROP TABLE workspace_state;
		DELETE FROM schema_migrations;
		INSERT INTO schema_migrations (version, applied_at) VALUES
			(1, '2026-01-01T00:00:00Z'),
			(2, '2026-01-01T00:00:00Z'),
			(3, '2026-01-01T00:00:00Z'),
			(4, '2026-01-01T00:00:00Z'),
			(5, '2026-01-01T00:00:00Z'),
			(6, '2026-01-01T00:00:00Z');
	`); err != nil {
		t.Fatalf("rewind to v6: %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	if err := CheckpointFile(path); err != nil {
		t.Fatalf("CheckpointFile() error = %v", err)
	}

	version, err := SchemaVersionAt(path)
	if err != nil {
		t.Fatalf("SchemaVersionAt() error = %v", err)
	}
	if version != 6 {
		t.Fatalf("schema version after CheckpointFile = %d, want 6 (no migration)", version)
	}
}
