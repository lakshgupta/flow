package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
	"github.com/lex/flow/internal/workspace"
)

func TestImportExportCLIRoundTripsWorkspace(t *testing.T) {
	rootDir := t.TempDir()

	document := markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "notes/welcome",
				Type:  markdown.NoteType,
				Graph: "notes/welcome",
				Title: "Welcome",
			},
		},
		Body: "# Welcome\n\nA **note** body.\n",
	}
	encoded, err := markdown.SerializeDocument(document)
	if err != nil {
		t.Fatalf("SerializeDocument() error = %v", err)
	}

	sourcePath := filepath.Join(rootDir, ".flow", workspace.DataDirName, "content", "notes", "welcome.md")
	if err := os.MkdirAll(filepath.Dir(sourcePath), 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}
	if err := os.WriteFile(sourcePath, encoded, 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	stdout, stderr := runForTest(t, []string{"import"}, rootDir)
	if stderr != "" {
		t.Fatalf("import stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "Imported 1 document(s)") {
		t.Fatalf("import stdout = %q", stdout)
	}

	// The canonical database and a timestamped source backup must exist.
	if _, err := os.Stat(filepath.Join(rootDir, ".flow", workspace.ConfigDirName, "flow.db")); err != nil {
		t.Fatalf("database missing after import: %v", err)
	}
	backups, err := os.ReadDir(filepath.Join(rootDir, ".flow", workspace.ConfigDirName, "backups"))
	if err != nil || len(backups) != 1 {
		t.Fatalf("backups = %v, err = %v; want one backup entry", backups, err)
	}

	outDir := filepath.Join(t.TempDir(), "export")
	stdout, stderr = runForTest(t, []string{"export", "--out", outDir}, rootDir)
	if stderr != "" {
		t.Fatalf("export stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "Exported 1 document(s)") {
		t.Fatalf("export stdout = %q", stdout)
	}

	exported, err := os.ReadFile(filepath.Join(outDir, "content", "notes", "welcome.md"))
	if err != nil {
		t.Fatalf("read exported document: %v", err)
	}
	if string(exported) != string(encoded) {
		t.Fatalf("exported document differs:\n--- want ---\n%s\n--- got ---\n%s", encoded, exported)
	}
}

// TestExportStoreFlagIsGuardedBeforeMigration covers `--store <path>`: the
// command migrates the database it is pointed at, so it has to take a rollback
// snapshot of that database first, exactly like the canonical one.
func TestExportStoreFlagIsGuardedBeforeMigration(t *testing.T) {
	rootDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(rootDir, ".flow", workspace.DataDirName), 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}

	foreignPath := filepath.Join(t.TempDir(), "foreign.db")
	database, err := store.Open(foreignPath)
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	now := time.Now().UTC()
	if _, err := database.CreateDocument(store.Document{
		ID:            "notes/foreign",
		Type:          "note",
		Graph:         "notes/foreign",
		Title:         "Foreign",
		BodyJSON:      `[{"type":"paragraph","data":{"text":"Body"}}]`,
		ContentFormat: store.DefaultContentFormat,
		Path:          "content/notes/foreign.md",
		CreatedAt:     now,
		UpdatedAt:     now,
	}); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	// Roll the schema back one version: opening it would migrate, which is
	// exactly the case the guard exists for. The attachments table returns to
	// its pre-v6 shape as well, so step 6 has no column to collide with.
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

	outDir := filepath.Join(t.TempDir(), "export")
	stdout, stderr := runForTest(t, []string{"export", "--store", foreignPath, "--out", outDir}, rootDir)
	if stderr != "" {
		t.Fatalf("export stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "Exported 1 document(s)") {
		t.Fatalf("export stdout = %q", stdout)
	}

	// The rollback point must capture the database before the migration ran.
	backups, err := os.ReadDir(filepath.Join(rootDir, ".flow", workspace.ConfigDirName, workspace.BackupsDirName))
	if err != nil {
		t.Fatalf("ReadDir(backups) error = %v", err)
	}
	if len(backups) != 1 {
		t.Fatalf("backups = %v, want one snapshot for the pending migration", backups)
	}
	snapshotPath := filepath.Join(rootDir, ".flow", workspace.ConfigDirName, workspace.BackupsDirName, backups[0].Name(), "flow.db")
	version, err := store.SchemaVersionAt(snapshotPath)
	if err != nil {
		t.Fatalf("SchemaVersionAt(snapshot) error = %v", err)
	}
	if version != 2 {
		t.Fatalf("snapshot schema version = %d, want the pre-migration 2", version)
	}

	// The command itself then migrates the store it was pointed at.
	version, err = store.SchemaVersionAt(foreignPath)
	if err != nil {
		t.Fatalf("SchemaVersionAt(foreign) error = %v", err)
	}
	if version != store.TargetSchemaVersion() {
		t.Fatalf("foreign schema version = %d, want %d after export", version, store.TargetSchemaVersion())
	}
}

func TestImportAndExportHelp(t *testing.T) {
	rootDir := t.TempDir()

	stdout, stderr := runForTest(t, []string{"import", "--help"}, rootDir)
	if stderr != "" || !strings.Contains(stdout, "flow [-g] import") {
		t.Fatalf("import --help stdout = %q, stderr = %q", stdout, stderr)
	}

	stdout, stderr = runForTest(t, []string{"export", "--help"}, rootDir)
	if stderr != "" || !strings.Contains(stdout, "flow [-g] export") {
		t.Fatalf("export --help stdout = %q, stderr = %q", stdout, stderr)
	}
}

func TestExportRequiresOutDirectory(t *testing.T) {
	rootDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(rootDir, ".flow", workspace.DataDirName), 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}

	stderr := runExpectErrorForTest(t, []string{"export"}, rootDir)
	if !strings.Contains(stderr, "--out") {
		t.Fatalf("export error = %q, want an --out requirement", stderr)
	}
}
