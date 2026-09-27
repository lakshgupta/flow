package workspace

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/lex/flow/internal/store"
)

// seedLegacyDatabase creates a workspace whose only database sits at the legacy
// `.flow/config/flow.db` path and holds one probe note, returning the root.
func seedLegacyDatabase(t *testing.T) Root {
	t.Helper()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	legacy := LegacyDatabasePath(root.FlowPath)
	if err := os.MkdirAll(filepath.Dir(legacy), 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}

	database, err := store.Open(legacy)
	if err != nil {
		t.Fatalf("store.Open(legacy) error = %v", err)
	}
	if _, err := database.CreateDocument(relocationProbeDocument("relocate-note")); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	return root
}

func relocationProbeDocument(id string) store.Document {
	return store.Document{
		ID:          id,
		Type:        "note",
		FeatureSlug: "demo",
		Graph:       "demo",
		Title:       "Relocation probe",
		Description: "Written before relocation",
		BodyJSON:    `[{"type":"paragraph","data":{"text":"probe"}}]`,
		Tags:        []string{"relocation"},
	}
}

func storedDocumentIDs(t *testing.T, path string) map[string]bool {
	t.Helper()

	database, err := store.Open(path)
	if err != nil {
		t.Fatalf("store.Open(%s) error = %v", path, err)
	}
	defer func() { _ = database.Close() }()

	records, err := database.ListDocuments(store.DocumentFilter{})
	if err != nil {
		t.Fatalf("ListDocuments() error = %v", err)
	}

	ids := make(map[string]bool, len(records))
	for _, record := range records {
		ids[record.ID] = true
	}
	return ids
}

func TestRelocateLegacyDatabaseMovesFileToWorkspaceRoot(t *testing.T) {
	t.Parallel()

	root := seedLegacyDatabase(t)
	legacy := LegacyDatabasePath(root.FlowPath)
	canonical := FlowDatabasePath(root.FlowPath)

	before, err := store.SchemaVersionAt(legacy)
	if err != nil {
		t.Fatalf("SchemaVersionAt(legacy) error = %v", err)
	}

	if err := RelocateLegacyDatabase(root.FlowPath); err != nil {
		t.Fatalf("RelocateLegacyDatabase() error = %v", err)
	}

	if _, err := os.Stat(canonical); err != nil {
		t.Fatalf("canonical database missing after relocation: %v", err)
	}
	if _, err := os.Stat(legacy); !os.IsNotExist(err) {
		t.Fatalf("legacy database survived relocation: %v", err)
	}

	// Content and schema survive the move.
	if ids := storedDocumentIDs(t, canonical); !ids["relocate-note"] {
		t.Fatalf("relocated database is missing the probe document; got %v", ids)
	}
	after, err := store.SchemaVersionAt(canonical)
	if err != nil {
		t.Fatalf("SchemaVersionAt(canonical) error = %v", err)
	}
	if after != before {
		t.Fatalf("schema version after relocation = %d, want %d", after, before)
	}
}

func TestRelocateLegacyDatabaseIsIdempotent(t *testing.T) {
	t.Parallel()

	root := seedLegacyDatabase(t)
	if err := RelocateLegacyDatabase(root.FlowPath); err != nil {
		t.Fatalf("RelocateLegacyDatabase() error = %v", err)
	}

	canonical := FlowDatabasePath(root.FlowPath)
	info, err := os.Stat(canonical)
	if err != nil {
		t.Fatalf("Stat(canonical) error = %v", err)
	}

	if err := RelocateLegacyDatabase(root.FlowPath); err != nil {
		t.Fatalf("second RelocateLegacyDatabase() error = %v", err)
	}

	repeated, err := os.Stat(canonical)
	if err != nil {
		t.Fatalf("Stat(canonical) after second call error = %v", err)
	}
	if !repeated.ModTime().Equal(info.ModTime()) {
		t.Fatalf("second relocation touched the database: modtime %v -> %v", info.ModTime(), repeated.ModTime())
	}
}

func TestRelocateLegacyDatabaseWithoutLegacyIsNoop(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	if err := os.MkdirAll(root.ConfigDirPath, 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}

	if err := RelocateLegacyDatabase(root.FlowPath); err != nil {
		t.Fatalf("RelocateLegacyDatabase() error = %v", err)
	}
	if _, err := os.Stat(FlowDatabasePath(root.FlowPath)); !os.IsNotExist(err) {
		t.Fatalf("relocation created a database that did not exist: %v", err)
	}
}

func TestRelocateLegacyDatabaseLeavesLegacyFileWhenCanonicalExists(t *testing.T) {
	t.Parallel()

	root := seedLegacyDatabase(t)
	legacy := LegacyDatabasePath(root.FlowPath)

	canonical, err := store.Open(FlowDatabasePath(root.FlowPath))
	if err != nil {
		t.Fatalf("store.Open(canonical) error = %v", err)
	}
	if err := canonical.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	legacyBefore, err := os.ReadFile(legacy)
	if err != nil {
		t.Fatalf("ReadFile(legacy) error = %v", err)
	}

	if err := RelocateLegacyDatabase(root.FlowPath); err != nil {
		t.Fatalf("RelocateLegacyDatabase() error = %v", err)
	}

	legacyAfter, err := os.ReadFile(legacy)
	if err != nil {
		t.Fatalf("legacy file was removed: %v", err)
	}
	if !bytes.Equal(legacyBefore, legacyAfter) {
		t.Fatalf("legacy database was modified while both paths held a file")
	}
}

func TestRelocateLegacyDatabaseAbortsWhenCheckpointFails(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	legacy := LegacyDatabasePath(root.FlowPath)
	if err := os.MkdirAll(filepath.Dir(legacy), 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}
	if err := os.WriteFile(legacy, []byte("this is not a sqlite database"), 0o644); err != nil {
		t.Fatalf("WriteFile(legacy) error = %v", err)
	}

	if err := RelocateLegacyDatabase(root.FlowPath); err == nil {
		t.Fatal("RelocateLegacyDatabase() error = nil, want a checkpoint failure")
	}

	if _, err := os.Stat(legacy); err != nil {
		t.Fatalf("legacy file was moved or deleted despite the failure: %v", err)
	}
	if _, err := os.Stat(FlowDatabasePath(root.FlowPath)); !os.IsNotExist(err) {
		t.Fatalf("canonical database was created despite the failure: %v", err)
	}
}

func TestRelocateLegacyDatabaseKeepsLegacyWhenTargetIsNotWritable(t *testing.T) {
	t.Parallel()

	if runtime.GOOS == "windows" {
		t.Skip("directory permissions are enforced differently on Windows")
	}
	if os.Geteuid() == 0 {
		t.Skip("root bypasses directory permissions")
	}

	root := seedLegacyDatabase(t)
	legacy := LegacyDatabasePath(root.FlowPath)

	if err := os.Chmod(root.FlowPath, 0o555); err != nil {
		t.Fatalf("Chmod() error = %v", err)
	}
	defer func() { _ = os.Chmod(root.FlowPath, 0o755) }()

	if err := RelocateLegacyDatabase(root.FlowPath); err != nil {
		t.Fatalf("RelocateLegacyDatabase() error = %v, want a silent fallback", err)
	}

	if _, err := os.Stat(FlowDatabasePath(root.FlowPath)); !os.IsNotExist(err) {
		t.Fatalf("canonical database was created in a read-only workspace: %v", err)
	}
	if _, err := os.Stat(legacy); err != nil {
		t.Fatalf("legacy database was removed: %v", err)
	}
	if got := databasePathFor(root.FlowPath); got != legacy {
		t.Fatalf("databasePathFor() = %q, want the legacy path %q", got, legacy)
	}
}

func TestRelocateLegacyDatabaseFlushesWriteAheadLog(t *testing.T) {
	t.Parallel()

	root := seedLegacyDatabase(t)
	legacy := LegacyDatabasePath(root.FlowPath)

	// Write through a connection that stays open, so the newest document lives
	// only in the legacy write-ahead log until the relocation checkpoints it.
	database, err := store.Open(legacy)
	if err != nil {
		t.Fatalf("store.Open(legacy) error = %v", err)
	}
	if _, err := database.CreateDocument(relocationProbeDocument("wal-note")); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	if err := RelocateLegacyDatabase(root.FlowPath); err != nil {
		t.Fatalf("RelocateLegacyDatabase() error = %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	if ids := storedDocumentIDs(t, FlowDatabasePath(root.FlowPath)); !ids["wal-note"] {
		t.Fatalf("relocated database lost the write-ahead-log document; got %v", ids)
	}
}

func TestEnsureInitializedRelocatesLegacyDatabase(t *testing.T) {
	t.Parallel()

	root := seedLegacyDatabase(t)

	if err := EnsureInitialized(root); err != nil {
		t.Fatalf("EnsureInitialized() error = %v", err)
	}

	canonical := FlowDatabasePath(root.FlowPath)
	if _, err := os.Stat(canonical); err != nil {
		t.Fatalf("canonical database missing after EnsureInitialized: %v", err)
	}
	if _, err := os.Stat(LegacyDatabasePath(root.FlowPath)); !os.IsNotExist(err) {
		t.Fatalf("legacy database survived EnsureInitialized: %v", err)
	}
	if ids := storedDocumentIDs(t, canonical); !ids["relocate-note"] {
		t.Fatalf("EnsureInitialized lost the probe document; got %v", ids)
	}
}
