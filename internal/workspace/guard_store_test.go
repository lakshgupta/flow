package workspace

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/lex/flow/internal/store"
)

// TestGuardStoreUpgradeSnapshotsExplicitStoreBeforeMigration covers the
// `--store` escape hatch: a command that targets a database outside the
// workspace must not migrate it without a rollback point either.
func TestGuardStoreUpgradeSnapshotsExplicitStoreBeforeMigration(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	foreignPath := filepath.Join(t.TempDir(), "foreign.db")
	seedBackedUpStore(t, foreignPath)

	// Roll the database back one schema version so opening it would migrate:
	// recorded version 2 with the v3 index dropped is exactly what a binary
	// upgrade finds. The attachments table goes back to its pre-v6 shape too,
	// because a genuine v2 database has no byte columns for step 6 to collide
	// with.
	database, err := store.Open(foreignPath)
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	if _, err := database.DB().Exec(`DROP INDEX IF EXISTS documents_path_idx`); err != nil {
		t.Fatalf("drop v3 index: %v", err)
	}
	if _, err := database.DB().Exec(`
		DROP TABLE attachments;
		CREATE TABLE attachments (
			path TEXT PRIMARY KEY,
			document_id TEXT NOT NULL,
			mime TEXT NOT NULL,
			created_at TEXT NOT NULL
		);
		CREATE INDEX attachments_document_idx ON attachments(document_id);
	`); err != nil {
		t.Fatalf("rebuild pre-v6 attachments: %v", err)
	}
	if _, err := database.DB().Exec(`DELETE FROM schema_migrations`); err != nil {
		t.Fatalf("clear schema versions: %v", err)
	}
	if _, err := database.DB().Exec(
		`INSERT INTO schema_migrations(version, applied_at) VALUES(2, '2026-01-01T00:00:00Z')`,
	); err != nil {
		t.Fatalf("record schema version 2: %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	// The canonical database is skipped: resolving the workspace already guarded
	// it, so a second snapshot would only duplicate rollback points.
	if err := GuardStoreUpgrade(root, root.DatabasePath); err != nil {
		t.Fatalf("GuardStoreUpgrade(canonical) error = %v", err)
	}
	if entries := backupEntries(t, root); len(entries) != 0 {
		t.Fatalf("canonical path produced snapshots: %v", entries)
	}

	if err := GuardStoreUpgrade(root, foreignPath); err != nil {
		t.Fatalf("GuardStoreUpgrade(foreign) error = %v", err)
	}

	entries := backupEntries(t, root)
	if len(entries) != 1 {
		t.Fatalf("backups = %v, want exactly one snapshot for the pending migration", entries)
	}

	snapshotDatabase := filepath.Join(root.ConfigDirPath, BackupsDirName, entries[0], "flow.db")
	version, err := store.SchemaVersionAt(snapshotDatabase)
	if err != nil {
		t.Fatalf("SchemaVersionAt(snapshot) error = %v", err)
	}
	if version != 2 {
		t.Fatalf("snapshot schema version = %d, want the pre-migration 2", version)
	}

	// The guard only copies: the target is still at version 2, so nothing was
	// migrated before the rollback point existed.
	version, err = store.SchemaVersionAt(foreignPath)
	if err != nil {
		t.Fatalf("SchemaVersionAt(foreign) error = %v", err)
	}
	if version != 2 {
		t.Fatalf("target schema version = %d, want 2 (the guard must not migrate)", version)
	}

	// Opening the store afterwards migrates it, and the rollback point survives
	// the migration.
	migrated, err := store.Open(foreignPath)
	if err != nil {
		t.Fatalf("store.Open(migrated) error = %v", err)
	}
	documents, err := migrated.ListDocuments(store.DocumentFilter{})
	if err != nil {
		t.Fatalf("ListDocuments() error = %v", err)
	}
	documentCount := len(documents)
	if err := migrated.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	version, err = store.SchemaVersionAt(foreignPath)
	if err != nil {
		t.Fatalf("SchemaVersionAt(migrated) error = %v", err)
	}
	if version != store.TargetSchemaVersion() {
		t.Fatalf("migrated schema version = %d, want %d", version, store.TargetSchemaVersion())
	}
	if documentCount == 0 {
		t.Fatal("migration lost every document")
	}
	if _, err := os.Stat(snapshotDatabase); err != nil {
		t.Fatalf("rollback point removed after migration: %v", err)
	}
}

// TestGuardStoreUpgradeSkipsAStoreWithNothingPending keeps the guard from
// spraying snapshots: a database already at the running version and schema gets
// none.
func TestGuardStoreUpgradeSkipsAStoreWithNothingPending(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	if err := recordWorkspaceVersion(root); err != nil {
		t.Fatalf("recordWorkspaceVersion() error = %v", err)
	}

	foreignPath := filepath.Join(t.TempDir(), "foreign.db")
	seedBackedUpStore(t, foreignPath)

	if err := GuardStoreUpgrade(root, foreignPath); err != nil {
		t.Fatalf("GuardStoreUpgrade() error = %v", err)
	}
	if entries := backupEntries(t, root); len(entries) != 0 {
		t.Fatalf("snapshots taken with nothing pending: %v", entries)
	}

	// An empty store path is not a store to guard.
	if err := GuardStoreUpgrade(root, "   "); err != nil {
		t.Fatalf("GuardStoreUpgrade(blank) error = %v", err)
	}
	if entries := backupEntries(t, root); len(entries) != 0 {
		t.Fatalf("blank store path produced snapshots: %v", entries)
	}
}

// seedBackedUpStore creates a store at path with one document.
func seedBackedUpStore(t *testing.T, path string) {
	t.Helper()

	database, err := store.Open(path)
	if err != nil {
		t.Fatalf("store.Open(%s) error = %v", path, err)
	}
	now := time.Now().UTC()
	if _, err := database.CreateDocument(store.Document{
		ID:            "home",
		Type:          "home",
		Title:         "Manual",
		BodyJSON:      `{"blocks":[]}`,
		ContentFormat: store.DefaultContentFormat,
		Path:          "home.md",
		CreatedAt:     now,
		UpdatedAt:     now,
	}); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
}

// backupEntries lists the snapshot directory names recorded for a workspace.
func backupEntries(t *testing.T, root Root) []string {
	t.Helper()

	entries, err := os.ReadDir(filepath.Join(root.ConfigDirPath, BackupsDirName))
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		t.Fatalf("ReadDir(backups) error = %v", err)
	}

	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}
