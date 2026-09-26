package workspace

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/lex/flow/internal/buildinfo"
	"github.com/lex/flow/internal/config"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
)

func TestEnsureInitializedCreatesWorkspaceBaseline(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	if err := EnsureInitialized(root); err != nil {
		t.Fatalf("EnsureInitialized() error = %v", err)
	}

	gitignorePath := filepath.Join(root.FlowPath, ".gitignore")
	gitignoreData, err := os.ReadFile(gitignorePath)
	if err != nil {
		t.Fatalf("ReadFile(.gitignore) error = %v", err)
	}
	if string(gitignoreData) != WorkspaceGitignoreContent {
		t.Fatalf(".gitignore = %q, want %q", string(gitignoreData), WorkspaceGitignoreContent)
	}

	// Configuration is canonical in the store: initializing a workspace must not
	// create a flow.yaml file.
	if _, err := os.Stat(root.ConfigPath); !os.IsNotExist(err) {
		t.Fatalf("Stat(config) err = %v, want flow.yaml absent", err)
	}
	if _, err := os.Stat(FlowDatabasePath(root.FlowPath)); err != nil {
		t.Fatalf("Stat(flow.db) error = %v", err)
	}
	workspaceConfig, err := WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("WorkspaceConfig() error = %v", err)
	}
	if workspaceConfig.GUI.Port != config.DefaultGUIPort {
		t.Fatalf("configured port = %d, want default %d", workspaceConfig.GUI.Port, config.DefaultGUIPort)
	}

	homePath := filepath.ToSlash(filepath.Join(DataDirName, HomeFileName))
	home := mustLoadDocument(t, root, homePath)
	if home.Kind() != markdown.HomeType {
		t.Fatalf("stored home kind = %q, want %q", home.Kind(), markdown.HomeType)
	}

	// The running version is recorded in the store, which is now the marker's
	// home, and no legacy version file is written.
	recorded, err := store.WorkspaceVersionAt(FlowDatabasePath(root.FlowPath))
	if err != nil {
		t.Fatalf("WorkspaceVersionAt() error = %v", err)
	}
	if recorded != buildinfo.ProjectVersion() {
		t.Fatalf("recorded version = %q, want %q", recorded, buildinfo.ProjectVersion())
	}
	if _, err := os.Stat(filepath.Join(root.ConfigDirPath, legacyVersionFileName)); !os.IsNotExist(err) {
		t.Fatalf("version file present after init: %v", err)
	}
}

func TestEnsureInitializedSnapshotsBeforeVersionUpgrade(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	if err := EnsureInitialized(root); err != nil {
		t.Fatalf("EnsureInitialized() error = %v", err)
	}

	// Simulate the workspace having last been opened by an older binary by
	// recording an older version in the store, which is now the marker's home.
	database, err := store.Open(FlowDatabasePath(root.FlowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	if err := database.SetWorkspaceVersion("0.0.1"); err != nil {
		t.Fatalf("SetWorkspaceVersion() error = %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	if err := EnsureInitialized(root); err != nil {
		t.Fatalf("EnsureInitialized() second run error = %v", err)
	}

	backupsDir := filepath.Join(root.ConfigDirPath, BackupsDirName)
	entries, err := os.ReadDir(backupsDir)
	if err != nil {
		t.Fatalf("ReadDir(backups) error = %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("snapshot count = %d, want 1", len(entries))
	}
	if !strings.HasPrefix(entries[0].Name(), "0.0.1-") {
		t.Fatalf("snapshot dir = %q, want a 0.0.1- prefix", entries[0].Name())
	}

	snapshotDir := filepath.Join(backupsDir, entries[0].Name())
	if _, err := os.Stat(filepath.Join(snapshotDir, "flow.db")); err != nil {
		t.Fatalf("snapshot database missing: %v", err)
	}

	// The recorded version advances only after a successful initialization.
	recorded, err := store.WorkspaceVersionAt(FlowDatabasePath(root.FlowPath))
	if err != nil {
		t.Fatalf("WorkspaceVersionAt() error = %v", err)
	}
	if recorded != buildinfo.ProjectVersion() {
		t.Fatalf("recorded version = %q, want %q", recorded, buildinfo.ProjectVersion())
	}
}

// TestVersionReadFallsBackToLegacyFileAndRecordRemovesIt covers the transition
// away from the pre-store marker: a workspace that only has a `config/version`
// file and no store reads that version, and recording the running version then
// writes the store row and deletes the legacy file.
func TestVersionReadFallsBackToLegacyFileAndRecordRemovesIt(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	if err := os.MkdirAll(root.ConfigDirPath, 0o755); err != nil {
		t.Fatalf("MkdirAll(config) error = %v", err)
	}
	legacyPath := filepath.Join(root.ConfigDirPath, legacyVersionFileName)
	if err := os.WriteFile(legacyPath, []byte("0.9.0\n"), 0o644); err != nil {
		t.Fatalf("WriteFile(legacy) error = %v", err)
	}

	version, err := readWorkspaceVersionForFlow(root.FlowPath)
	if err != nil {
		t.Fatalf("readWorkspaceVersionForFlow() error = %v", err)
	}
	if version != "0.9.0" {
		t.Fatalf("version = %q, want 0.9.0 from the legacy file", version)
	}

	if err := recordWorkspaceVersionForFlow(root.FlowPath); err != nil {
		t.Fatalf("recordWorkspaceVersionForFlow() error = %v", err)
	}
	if _, err := os.Stat(legacyPath); !os.IsNotExist(err) {
		t.Fatalf("legacy version file still present after record: %v", err)
	}

	recorded, err := readWorkspaceVersionForFlow(root.FlowPath)
	if err != nil {
		t.Fatalf("readWorkspaceVersionForFlow() after record error = %v", err)
	}
	if recorded != buildinfo.ProjectVersion() {
		t.Fatalf("recorded version = %q, want %q", recorded, buildinfo.ProjectVersion())
	}
}

// TestEnsureInitializedMigratesUsingTheLegacyVersionFile covers the transition
// end to end: a workspace whose store is still at the previous schema and whose
// version is only in the legacy file reads that version without migrating,
// snapshots the pre-migration database under that version, migrates, records
// the running version in the store, and deletes the legacy file.
func TestEnsureInitializedMigratesUsingTheLegacyVersionFile(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	if err := os.MkdirAll(root.ConfigDirPath, 0o755); err != nil {
		t.Fatalf("MkdirAll(config) error = %v", err)
	}

	// Build a store that looks pre-v7: drop the state table and record only the
	// older schema versions, so opening it would migrate.
	database, err := store.Open(FlowDatabasePath(root.FlowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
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

	legacyPath := filepath.Join(root.ConfigDirPath, legacyVersionFileName)
	if err := os.WriteFile(legacyPath, []byte("0.9.0\n"), 0o644); err != nil {
		t.Fatalf("WriteFile(legacy) error = %v", err)
	}

	// Reading the version must not migrate the database.
	version, err := readWorkspaceVersionForFlow(root.FlowPath)
	if err != nil {
		t.Fatalf("readWorkspaceVersionForFlow() error = %v", err)
	}
	if version != "0.9.0" {
		t.Fatalf("version = %q, want 0.9.0 from the legacy file", version)
	}
	if recorded, err := store.SchemaVersionAt(FlowDatabasePath(root.FlowPath)); err != nil {
		t.Fatalf("SchemaVersionAt() error = %v", err)
	} else if recorded != 6 {
		t.Fatalf("schema version = %d, want 6 (reading the version must not migrate)", recorded)
	}

	if err := EnsureInitialized(root); err != nil {
		t.Fatalf("EnsureInitialized() error = %v", err)
	}

	// Exactly one snapshot, named after the version the legacy file recorded,
	// and taken from the pre-migration database.
	entries, err := os.ReadDir(filepath.Join(root.ConfigDirPath, BackupsDirName))
	if err != nil {
		t.Fatalf("ReadDir(backups) error = %v", err)
	}
	if len(entries) != 1 || !strings.HasPrefix(entries[0].Name(), "0.9.0-") {
		t.Fatalf("snapshots = %v, want exactly one 0.9.0- snapshot", entries)
	}
	snapshotDatabase := filepath.Join(root.ConfigDirPath, BackupsDirName, entries[0].Name(), "flow.db")
	if snapshotVersion, err := store.SchemaVersionAt(snapshotDatabase); err != nil {
		t.Fatalf("SchemaVersionAt(snapshot) error = %v", err)
	} else if snapshotVersion != 6 {
		t.Fatalf("snapshot schema version = %d, want the pre-migration 6", snapshotVersion)
	}

	// The workspace store migrated, recorded the running version, and dropped
	// the legacy file.
	if current, err := store.SchemaVersionAt(FlowDatabasePath(root.FlowPath)); err != nil {
		t.Fatalf("SchemaVersionAt() after init error = %v", err)
	} else if current != store.TargetSchemaVersion() {
		t.Fatalf("schema version after init = %d, want %d", current, store.TargetSchemaVersion())
	}
	recorded, err := store.WorkspaceVersionAt(FlowDatabasePath(root.FlowPath))
	if err != nil {
		t.Fatalf("WorkspaceVersionAt() error = %v", err)
	}
	if recorded != buildinfo.ProjectVersion() {
		t.Fatalf("recorded version = %q, want %q", recorded, buildinfo.ProjectVersion())
	}
	if _, err := os.Stat(legacyPath); !os.IsNotExist(err) {
		t.Fatalf("legacy version file still present after init: %v", err)
	}
}
