package core

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/lex/flow/internal/store"
)

// seedPreUpgradeStore imports the standard fixture tree into a fresh store so
// the snapshot and rollback tests operate on real documents.
func seedPreUpgradeStore(t *testing.T, storePath string) {
	t.Helper()

	if _, err := ImportWorkspace(ImportRequest{
		StorePath: storePath,
		DataPath:  fixtureTree(t),
	}); err != nil {
		t.Fatalf("ImportWorkspace() error = %v", err)
	}
}

// documentBodies reads every store document as an id → body_json map.
func documentBodies(t *testing.T, storePath string) map[string]string {
	t.Helper()

	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	defer func() { _ = database.Close() }()

	documents, err := database.ListDocuments(store.DocumentFilter{})
	if err != nil {
		t.Fatalf("ListDocuments() error = %v", err)
	}

	bodies := make(map[string]string, len(documents))
	for _, document := range documents {
		bodies[document.ID] = document.BodyJSON
	}
	return bodies
}

func TestRunPreUpgradeSnapshotsBeforeAnyMutation(t *testing.T) {
	t.Parallel()

	storePath := filepath.Join(t.TempDir(), "flow.db")
	seedPreUpgradeStore(t, storePath)

	before, err := os.ReadFile(storePath)
	if err != nil {
		t.Fatalf("ReadFile(before) error = %v", err)
	}

	var order []string
	result, err := RunPreUpgrade(PreUpgradeRequest{
		StorePath:   storePath,
		BackupsDir:  filepath.Join(t.TempDir(), "backups"),
		FromVersion: "0.11.0",
		ToVersion:   "0.12.0",
		// Simulate a pending risky schema migration.
		SchemaVersionAt: func(string) (int, error) {
			order = append(order, "schema")
			return 1, nil
		},
		TargetSchemaVersion: store.TargetSchemaVersion(),
		SnapshotDatabase: func(src string, dst string) error {
			order = append(order, "snapshot")
			return store.SnapshotDatabase(src, dst)
		},
		ExportMarkdown: func(string, string) error {
			order = append(order, "export")
			return nil
		},
	})
	if err != nil {
		t.Fatalf("RunPreUpgrade() error = %v", err)
	}

	if !result.Performed {
		t.Fatal("RunPreUpgrade() did not perform a snapshot")
	}
	if result.Reason != PreUpgradeReasonVersionAndSchema {
		t.Fatalf("reason = %q, want %q", result.Reason, PreUpgradeReasonVersionAndSchema)
	}

	// The snapshot must precede both the export and any migration. A pending
	// migration makes the markdown export unsafe, so only schema + snapshot run.
	if want := []string{"schema", "snapshot"}; !reflect.DeepEqual(order, want) {
		t.Fatalf("call order = %v, want %v", order, want)
	}

	if _, err := os.Stat(filepath.Join(result.SnapshotPath, "flow.db")); err != nil {
		t.Fatalf("snapshot database missing: %v", err)
	}

	// No migration ran, so the database is byte-for-byte unchanged.
	after, err := os.ReadFile(storePath)
	if err != nil {
		t.Fatalf("ReadFile(after) error = %v", err)
	}
	if !bytes.Equal(before, after) {
		t.Fatal("database mutated during snapshot; snapshot must precede any mutation")
	}
}

func TestRunPreUpgradeExportsMarkdownForVersionUpgrade(t *testing.T) {
	t.Parallel()

	storePath := filepath.Join(t.TempDir(), "flow.db")
	seedPreUpgradeStore(t, storePath)

	var order []string
	result, err := RunPreUpgrade(PreUpgradeRequest{
		StorePath:   storePath,
		BackupsDir:  filepath.Join(t.TempDir(), "backups"),
		FromVersion: "0.10.0",
		ToVersion:   "0.12.0",
		SnapshotDatabase: func(src string, dst string) error {
			order = append(order, "snapshot")
			return store.SnapshotDatabase(src, dst)
		},
		ExportMarkdown: func(storePath string, outDir string) error {
			order = append(order, "export")
			_, err := ExportWorkspace(ExportRequest{StorePath: storePath, OutDir: outDir})
			return err
		},
	})
	if err != nil {
		t.Fatalf("RunPreUpgrade() error = %v", err)
	}

	if result.Reason != PreUpgradeReasonVersionUpgrade {
		t.Fatalf("reason = %q, want %q", result.Reason, PreUpgradeReasonVersionUpgrade)
	}
	if want := []string{"snapshot", "export"}; !reflect.DeepEqual(order, want) {
		t.Fatalf("call order = %v, want %v", order, want)
	}

	if result.MarkdownSnapshot == "" {
		t.Fatal("MarkdownSnapshot = empty, want an exported markdown tree")
	}
	entries, err := os.ReadDir(result.MarkdownSnapshot)
	if err != nil {
		t.Fatalf("ReadDir(markdown snapshot) error = %v", err)
	}
	if len(entries) == 0 {
		t.Fatal("markdown snapshot is empty")
	}
	if _, err := os.Stat(filepath.Join(result.SnapshotPath, "snapshot.json")); err != nil {
		t.Fatalf("snapshot manifest missing: %v", err)
	}
}

func TestRunPreUpgradeToleratesExportFailureAfterDatabaseSnapshot(t *testing.T) {
	t.Parallel()

	storePath := filepath.Join(t.TempDir(), "flow.db")
	seedPreUpgradeStore(t, storePath)
	original := documentBodies(t, storePath)

	backupsDir := filepath.Join(t.TempDir(), "backups")
	before, err := os.ReadFile(storePath)
	if err != nil {
		t.Fatalf("ReadFile(before) error = %v", err)
	}

	result, err := RunPreUpgrade(PreUpgradeRequest{
		StorePath:   storePath,
		BackupsDir:  backupsDir,
		FromVersion: "0.11.0",
		ToVersion:   "0.12.0",
		ExportMarkdown: func(string, string) error {
			return errors.New("disk full")
		},
	})
	if err != nil {
		t.Fatalf("RunPreUpgrade() error = %v, want the export failure tolerated", err)
	}

	// The database snapshot is the rollback point that actually restores
	// content, so it must survive the export failure and be reported as usable.
	if !result.Performed {
		t.Fatal("Performed = false, want the database snapshot taken")
	}
	if result.MarkdownSnapshot != "" {
		t.Fatalf("MarkdownSnapshot = %q, want empty after a failed export", result.MarkdownSnapshot)
	}
	if !strings.Contains(result.MarkdownExportError, "disk full") {
		t.Fatalf("MarkdownExportError = %q, want the export failure reported", result.MarkdownExportError)
	}

	snapshotDatabase := filepath.Join(result.SnapshotPath, "flow.db")
	if _, err := os.Stat(snapshotDatabase); err != nil {
		t.Fatalf("database snapshot missing after a failed export: %v", err)
	}

	// The snapshot restores the content even though the readable tree is absent.
	if got := documentBodies(t, snapshotDatabase); !reflect.DeepEqual(got, original) {
		t.Fatalf("snapshot content:\n got %v\nwant %v", got, original)
	}

	// No partial markdown tree may remain, and the manifest must explain itself.
	if _, err := os.Stat(filepath.Join(result.SnapshotPath, "markdown")); !os.IsNotExist(err) {
		t.Fatalf("partial markdown tree left in the snapshot: %v", err)
	}
	manifestBytes, err := os.ReadFile(filepath.Join(result.SnapshotPath, "snapshot.json"))
	if err != nil {
		t.Fatalf("read snapshot manifest: %v", err)
	}
	var manifest struct {
		Markdown      bool   `json:"markdown"`
		MarkdownError string `json:"markdownError"`
	}
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		t.Fatalf("decode snapshot manifest: %v", err)
	}
	if manifest.Markdown {
		t.Fatal("manifest.markdown = true, want false when the export failed")
	}
	if !strings.Contains(manifest.MarkdownError, "disk full") {
		t.Fatalf("manifest.markdownError = %q, want the failure recorded with the snapshot", manifest.MarkdownError)
	}

	// The source database is untouched by the snapshot and the failed export.
	after, err := os.ReadFile(storePath)
	if err != nil {
		t.Fatalf("ReadFile(after) error = %v", err)
	}
	if !bytes.Equal(before, after) {
		t.Fatal("database changed after a failed pre-upgrade export")
	}

	if got := documentBodies(t, storePath); !reflect.DeepEqual(got, original) {
		t.Fatalf("document content changed:\n got %v\nwant %v", got, original)
	}

	version, err := store.SchemaVersionAt(storePath)
	if err != nil {
		t.Fatalf("SchemaVersionAt() error = %v", err)
	}
	if version != store.TargetSchemaVersion() {
		t.Fatalf("schema version = %d, want %d", version, store.TargetSchemaVersion())
	}
}

func TestRunPreUpgradeRestoresFromSnapshot(t *testing.T) {
	t.Parallel()

	storePath := filepath.Join(t.TempDir(), "flow.db")
	seedPreUpgradeStore(t, storePath)
	original := documentBodies(t, storePath)

	result, err := RunPreUpgrade(PreUpgradeRequest{
		StorePath:   storePath,
		BackupsDir:  filepath.Join(t.TempDir(), "backups"),
		FromVersion: "0.11.0",
		ToVersion:   "0.12.0",
	})
	if err != nil {
		t.Fatalf("RunPreUpgrade() error = %v", err)
	}
	if result.MarkdownSnapshot == "" {
		t.Fatal("MarkdownSnapshot = empty, want an exported markdown tree")
	}

	// Mutate the workspace after the snapshot: delete one document and rewrite
	// another. A rollback must recover both.
	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	if err := database.DeleteDocument("notes/20260919-001-NOTE-alpha"); err != nil {
		t.Fatalf("DeleteDocument() error = %v", err)
	}
	home, err := database.GetDocument("home")
	if err != nil {
		t.Fatalf("GetDocument(home) error = %v", err)
	}
	home.BodyJSON = `[{"type":"paragraph","data":{"text":"mutated"}}]`
	if _, err := database.UpdateDocument(home); err != nil {
		t.Fatalf("UpdateDocument(home) error = %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	if got := documentBodies(t, storePath); reflect.DeepEqual(got, original) {
		t.Fatal("mutation had no effect; test setup is wrong")
	}

	// Restore from the snapshot by re-importing the exported markdown tree.
	if _, err := ImportWorkspace(ImportRequest{
		StorePath: storePath,
		DataPath:  result.MarkdownSnapshot,
	}); err != nil {
		t.Fatalf("ImportWorkspace(restore) error = %v", err)
	}

	restored := documentBodies(t, storePath)
	if !reflect.DeepEqual(restored, original) {
		t.Fatalf("restored content differs:\n got %v\nwant %v", restored, original)
	}
}

func TestDiscardPreUpgradeSnapshotRemovesSnapshotAndEmptyBackupsDir(t *testing.T) {
	t.Parallel()

	backupsDir := filepath.Join(t.TempDir(), "backups")
	snapshotDir := filepath.Join(backupsDir, "0.11.0-20260101T000000.000000000Z")
	if err := os.MkdirAll(snapshotDir, 0o755); err != nil {
		t.Fatalf("MkdirAll(snapshot) error = %v", err)
	}
	if err := os.WriteFile(filepath.Join(snapshotDir, "flow.db"), []byte("db"), 0o644); err != nil {
		t.Fatalf("WriteFile(snapshot database) error = %v", err)
	}

	if err := DiscardPreUpgradeSnapshot(""); err != nil {
		t.Fatalf("DiscardPreUpgradeSnapshot(empty) error = %v, want a no-op", err)
	}
	if err := DiscardPreUpgradeSnapshot(snapshotDir); err != nil {
		t.Fatalf("DiscardPreUpgradeSnapshot() error = %v", err)
	}

	if _, err := os.Stat(snapshotDir); !os.IsNotExist(err) {
		t.Fatalf("snapshot still present after discard: %v", err)
	}
	// An empty backups directory is removed too, so a successful upgrade leaves
	// no trace of the rollback copy.
	if _, err := os.Stat(backupsDir); !os.IsNotExist(err) {
		t.Fatalf("empty backups directory left behind: %v", err)
	}
}

func TestDiscardPreUpgradeSnapshotRefusesPathOutsideABackupsDir(t *testing.T) {
	t.Parallel()

	directory := filepath.Join(t.TempDir(), "content")
	if err := os.MkdirAll(directory, 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}

	if err := DiscardPreUpgradeSnapshot(directory); err == nil {
		t.Fatal("DiscardPreUpgradeSnapshot(directory) error = nil, want a refusal")
	}
	if _, err := os.Stat(directory); err != nil {
		t.Fatalf("refused path was removed: %v", err)
	}
}

func TestRunPreUpgradeNoOpForFreshWorkspace(t *testing.T) {
	t.Parallel()

	result, err := RunPreUpgrade(PreUpgradeRequest{
		StorePath:   filepath.Join(t.TempDir(), "flow.db"),
		BackupsDir:  filepath.Join(t.TempDir(), "backups"),
		FromVersion: "0.11.0",
		ToVersion:   "0.12.0",
	})
	if err != nil {
		t.Fatalf("RunPreUpgrade() error = %v", err)
	}
	if result.Performed {
		t.Fatal("RunPreUpgrade() snapshotted a fresh workspace, want a no-op")
	}
}

func TestRunPreUpgradeNoOpWhenCurrent(t *testing.T) {
	t.Parallel()

	storePath := filepath.Join(t.TempDir(), "flow.db")
	seedPreUpgradeStore(t, storePath)

	backupsDir := filepath.Join(t.TempDir(), "backups")
	result, err := RunPreUpgrade(PreUpgradeRequest{
		StorePath:   storePath,
		BackupsDir:  backupsDir,
		FromVersion: "0.12.0",
		ToVersion:   "0.12.0",
	})
	if err != nil {
		t.Fatalf("RunPreUpgrade() error = %v", err)
	}
	if result.Performed {
		t.Fatal("RunPreUpgrade() snapshotted an up-to-date workspace, want a no-op")
	}
	if _, err := os.Stat(backupsDir); !os.IsNotExist(err) {
		t.Fatalf("backups directory created for a no-op: err = %v", err)
	}
}
