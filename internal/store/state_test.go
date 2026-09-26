package store

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWorkspaceVersionAtTreatsMissingDatabaseAsFresh(t *testing.T) {
	t.Parallel()

	version, err := WorkspaceVersionAt(filepath.Join(t.TempDir(), "absent", "flow.db"))
	if err != nil {
		t.Fatalf("WorkspaceVersionAt() error = %v", err)
	}
	if version != "" {
		t.Fatalf("WorkspaceVersionAt() = %q, want an empty version for an absent database", version)
	}
}

// TestSetWorkspaceVersionRoundTrips records a version, reads it back through the
// inspection helper, then overwrites it, so the singleton always reflects the
// most recently recorded value.
func TestSetWorkspaceVersionRoundTrips(t *testing.T) {
	t.Parallel()

	s, path := openTestStore(t)
	if err := s.SetWorkspaceVersion("0.12.0"); err != nil {
		t.Fatalf("SetWorkspaceVersion() error = %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	version, err := WorkspaceVersionAt(path)
	if err != nil {
		t.Fatalf("WorkspaceVersionAt() error = %v", err)
	}
	if version != "0.12.0" {
		t.Fatalf("WorkspaceVersionAt() = %q, want 0.12.0", version)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if err := reopened.SetWorkspaceVersion("0.13.0"); err != nil {
		t.Fatalf("SetWorkspaceVersion(overwrite) error = %v", err)
	}
	if err := reopened.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	version, err = WorkspaceVersionAt(path)
	if err != nil {
		t.Fatalf("WorkspaceVersionAt() after overwrite error = %v", err)
	}
	if version != "0.13.0" {
		t.Fatalf("WorkspaceVersionAt() = %q, want 0.13.0 after overwrite", version)
	}
}

func TestSetWorkspaceVersionRejectsEmptyVersion(t *testing.T) {
	t.Parallel()

	s, _ := openTestStore(t)
	if err := s.SetWorkspaceVersion("   "); err == nil {
		t.Fatal("SetWorkspaceVersion(blank) error = nil, want a validation failure")
	}
}

// TestWorkspaceVersionAtTreatsAPreV7DatabaseAsUnrecorded rewinds the schema to
// v6 by dropping the workspace_state table and its migration record. Reading the
// version must report "unrecorded" and must not run the pending v7 migration.
func TestWorkspaceVersionAtTreatsAPreV7DatabaseAsUnrecorded(t *testing.T) {
	t.Parallel()

	s, path := openTestStore(t)
	if _, err := s.DB().Exec(`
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
	if err := s.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	version, err := WorkspaceVersionAt(path)
	if err != nil {
		t.Fatalf("WorkspaceVersionAt() error = %v", err)
	}
	if version != "" {
		t.Fatalf("WorkspaceVersionAt() = %q, want an empty version for a pre-v7 database", version)
	}

	recorded, err := SchemaVersionAt(path)
	if err != nil {
		t.Fatalf("SchemaVersionAt() error = %v", err)
	}
	if recorded != 6 {
		t.Fatalf("SchemaVersionAt() = %d, want 6 (the inspection read must not migrate)", recorded)
	}
}

// TestWorkspaceVersionAtDoesNotMigrateAPendingDatabase keeps the row present
// while a v7 migration is pending: the version is still readable, and reading it
// must leave the schema at v6 until something opens the store for real.
func TestWorkspaceVersionAtDoesNotMigrateAPendingDatabase(t *testing.T) {
	t.Parallel()

	s, path := openTestStore(t)
	if err := s.SetWorkspaceVersion("0.12.0"); err != nil {
		t.Fatalf("SetWorkspaceVersion() error = %v", err)
	}
	if _, err := s.DB().Exec(`
		DELETE FROM schema_migrations;
		INSERT INTO schema_migrations (version, applied_at) VALUES
			(1, '2026-01-01T00:00:00Z'),
			(2, '2026-01-01T00:00:00Z'),
			(3, '2026-01-01T00:00:00Z'),
			(4, '2026-01-01T00:00:00Z'),
			(5, '2026-01-01T00:00:00Z'),
			(6, '2026-01-01T00:00:00Z');
	`); err != nil {
		t.Fatalf("rewind migration record: %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	version, err := WorkspaceVersionAt(path)
	if err != nil {
		t.Fatalf("WorkspaceVersionAt() error = %v", err)
	}
	if version != "0.12.0" {
		t.Fatalf("WorkspaceVersionAt() = %q, want 0.12.0", version)
	}

	if recorded, err := SchemaVersionAt(path); err != nil {
		t.Fatalf("SchemaVersionAt() error = %v", err)
	} else if recorded != 6 {
		t.Fatalf("SchemaVersionAt() = %d, want 6 (the inspection read must not migrate)", recorded)
	}

	migrated, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if err := migrated.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	if recorded, err := SchemaVersionAt(path); err != nil {
		t.Fatalf("SchemaVersionAt() after Open error = %v", err)
	} else if recorded != TargetSchemaVersion() {
		t.Fatalf("SchemaVersionAt() after Open = %d, want %d", recorded, TargetSchemaVersion())
	}
}

func TestWorkspaceVersionAtFailsOnUnreadableDatabase(t *testing.T) {
	t.Parallel()

	path := filepath.Join(t.TempDir(), "flow.db")
	if err := os.WriteFile(path, []byte("this is not a sqlite database"), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	if _, err := WorkspaceVersionAt(path); err == nil {
		t.Fatal("WorkspaceVersionAt(corrupt) error = nil, want a read error")
	}
}
