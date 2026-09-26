package store

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSchemaVersionAtReportsRecordedVersionWithoutMigrating(t *testing.T) {
	t.Parallel()

	path := filepath.Join(t.TempDir(), "flow.db")
	database, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	version, err := SchemaVersionAt(path)
	if err != nil {
		t.Fatalf("SchemaVersionAt() error = %v", err)
	}
	if version != TargetSchemaVersion() {
		t.Fatalf("SchemaVersionAt() = %d, want %d", version, TargetSchemaVersion())
	}

	if TargetSchemaVersion() < 1 {
		t.Fatalf("TargetSchemaVersion() = %d, want at least 1", TargetSchemaVersion())
	}
}

func TestSchemaVersionAtTreatsMissingDatabaseAsFresh(t *testing.T) {
	t.Parallel()

	version, err := SchemaVersionAt(filepath.Join(t.TempDir(), "absent", "flow.db"))
	if err != nil {
		t.Fatalf("SchemaVersionAt() error = %v", err)
	}
	if version != 0 {
		t.Fatalf("SchemaVersionAt() = %d, want 0", version)
	}
}

func TestSnapshotDatabaseCopiesCommittedState(t *testing.T) {
	t.Parallel()

	path := filepath.Join(t.TempDir(), "flow.db")
	database, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if _, err := database.CreateDocument(Document{
		ID:       "home",
		Type:     "home",
		Path:     "home.md",
		BodyJSON: `[{"type":"paragraph","data":{"text":"hi"}}]`,
	}); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	destination := filepath.Join(t.TempDir(), "snapshot", "flow.db")
	if err := SnapshotDatabase(path, destination); err != nil {
		t.Fatalf("SnapshotDatabase() error = %v", err)
	}

	snapshot, err := Open(destination)
	if err != nil {
		t.Fatalf("Open(snapshot) error = %v", err)
	}
	defer func() { _ = snapshot.Close() }()

	document, err := snapshot.GetDocument("home")
	if err != nil {
		t.Fatalf("GetDocument(snapshot) error = %v", err)
	}
	if document.BodyJSON != `[{"type":"paragraph","data":{"text":"hi"}}]` {
		t.Fatalf("snapshot body = %q, want the committed body", document.BodyJSON)
	}
}

func TestSnapshotDatabaseRefusesExistingTarget(t *testing.T) {
	t.Parallel()

	path := filepath.Join(t.TempDir(), "flow.db")
	database, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	destination := filepath.Join(t.TempDir(), "flow.db")
	if err := os.WriteFile(destination, []byte("existing"), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}
	if err := SnapshotDatabase(path, destination); err == nil {
		t.Fatal("SnapshotDatabase() error = nil, want a refusal for an existing target")
	}
}
