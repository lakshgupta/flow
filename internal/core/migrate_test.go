package core

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
)

// writeMarkdown renders a document with the production serializer and writes it
// to the tree, mirroring how the application persists markdown.
func writeMarkdown(t *testing.T, root string, relativePath string, document markdown.Document) {
	t.Helper()
	encoded, err := markdown.SerializeDocument(document)
	if err != nil {
		t.Fatalf("serialize %s: %v", relativePath, err)
	}
	target := filepath.Join(root, filepath.FromSlash(relativePath))
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		t.Fatalf("mkdir for %s: %v", relativePath, err)
	}
	if err := os.WriteFile(target, encoded, 0o644); err != nil {
		t.Fatalf("write %s: %v", relativePath, err)
	}
}

func fixtureTree(t *testing.T) string {
	t.Helper()
	root := t.TempDir()

	writeMarkdown(t, root, "home.md", markdown.HomeDocument{
		Metadata: markdown.CommonFields{ID: "home", Type: markdown.HomeType, Title: "Flow Home"},
		Body:     "# Flow Home\n\nWelcome.\n",
	})

	writeMarkdown(t, root, "content/notes/20260919-001-NOTE-alpha.md", markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:          "notes/20260919-001-NOTE-alpha",
				Type:        markdown.NoteType,
				Graph:       "notes/20260919-001-NOTE-alpha",
				Title:       "Alpha",
				Description: "First note",
				Tags:        []string{"notes", "alpha"},
				CreatedAt:   "2026-09-19T10:00:00Z",
				UpdatedAt:   "2026-09-19T11:00:00Z",
			},
			Links: []markdown.NodeLink{{Node: "home", Context: "index", Relationships: []string{"child"}}},
		},
		Body: "## Detail\n\nSome **body** text.\n",
	})

	writeMarkdown(t, root, "content/development/20260919-002-FEAT-beta/task-a.md", markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{
				ID:        "development/20260919-002-FEAT-beta/task-a",
				Type:      markdown.TaskType,
				Graph:     "development/20260919-002-FEAT-beta",
				Title:     "Task A",
				UpdatedAt: "2026-09-19T12:00:00Z",
			},
			Status:    "Ready",
			Session:   "session-1",
			SessionAt: "2026-09-19T12:30:00Z",
			Links:     []markdown.NodeLink{{Node: "home", Context: "backlog", Relationships: []string{"waiting"}}},
		},
		Body: "- [ ] first step\n- [x] second step\n",
	})

	writeMarkdown(t, root, "content/commands/20260919-003-CMD-greet.md", markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "commands/20260919-003-CMD-greet",
				Type:  markdown.CommandType,
				Graph: "commands/20260919-003-CMD-greet",
				Title: "Greet",
			},
			Name: "greet",
			Run:  "echo hello",
			Env:  map[string]string{"GREETING": "hi"},
		},
		Body: "Greets the world.\n",
	})

	// A document exercising every codec construct, written in the codec's own
	// canonical spacing so the round-trip must be byte-exact.
	writeMarkdown(t, root, "content/notes/20260919-004-NOTE-rich.md", markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:        "notes/20260919-004-NOTE-rich",
				Type:      markdown.NoteType,
				Graph:     "notes/20260919-004-NOTE-rich",
				Title:     "Rich body",
				Tags:      []string{"notes"},
				CreatedAt: "2026-09-19T09:00:00Z",
				UpdatedAt: "2026-09-19T09:30:00Z",
			},
		},
		Body: "# Heading one\n\nParagraph with **bold**, *italic*, `code`, and a [link](https://example.com).\n\n## Heading two\n\n- first\n- second\n  - nested\n\n1. ordered one\n2. ordered two\n\n- [ ] todo\n- [x] done\n\n> quoted line\n\n```bash\nflow service\n```\n\n```mermaid\ngraph TD;\n```\n\n| Key | Value |\n| --- | --- |\n| a | b |\n\n![diagram](/api/files?path=a.png)\n\n---\n\n#### Deep heading stays raw\n",
	})

	return root
}

func readTree(t *testing.T, root string) map[string]string {
	t.Helper()
	files := map[string]string{}
	err := filepath.WalkDir(root, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() || !strings.EqualFold(filepath.Ext(entry.Name()), ".md") {
			return nil
		}
		relative, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		files[filepath.ToSlash(relative)] = string(data)
		return nil
	})
	if err != nil {
		t.Fatalf("walk tree: %v", err)
	}
	return files
}

func TestImportExportRoundTripsMarkdownTree(t *testing.T) {
	dataRoot := fixtureTree(t)
	storePath := filepath.Join(t.TempDir(), "flow.db")

	imported, err := ImportWorkspace(ImportRequest{StorePath: storePath, DataPath: dataRoot})
	if err != nil {
		t.Fatalf("import: %v", err)
	}
	if imported.Imported != 5 {
		t.Fatalf("imported = %d, want 5", imported.Imported)
	}

	outDir := filepath.Join(t.TempDir(), "export")
	exported, err := ExportWorkspace(ExportRequest{StorePath: storePath, OutDir: outDir})
	if err != nil {
		t.Fatalf("export: %v", err)
	}
	if exported.Exported != imported.Imported {
		t.Fatalf("exported = %d, want %d", exported.Exported, imported.Imported)
	}

	original := readTree(t, dataRoot)
	restored := readTree(t, outDir)

	if len(restored) != len(original) {
		t.Fatalf("exported %d files, want %d: %v", len(restored), len(original), restored)
	}
	for path, want := range original {
		got, ok := restored[path]
		if !ok {
			t.Fatalf("missing exported file %s", path)
		}
		if got != want {
			t.Fatalf("round-trip mismatch for %s:\n--- want ---\n%s\n--- got ---\n%s", path, want, got)
		}
	}
	if _, err := os.Stat(outDir); err != nil {
		t.Fatalf("export directory missing: %v", err)
	}
}

func TestExportImportExportIsIdempotent(t *testing.T) {
	dataRoot := fixtureTree(t)
	firstStore := filepath.Join(t.TempDir(), "flow.db")

	if _, err := ImportWorkspace(ImportRequest{StorePath: firstStore, DataPath: dataRoot}); err != nil {
		t.Fatalf("first import: %v", err)
	}
	firstExport := filepath.Join(t.TempDir(), "export-a")
	if _, err := ExportWorkspace(ExportRequest{StorePath: firstStore, OutDir: firstExport}); err != nil {
		t.Fatalf("first export: %v", err)
	}

	// Re-import into a fresh store and export again: the tree must be a fixed
	// point, so repeated migration cycles never drift.
	secondStore := filepath.Join(t.TempDir(), "flow.db")
	if _, err := ImportWorkspace(ImportRequest{StorePath: secondStore, DataPath: firstExport}); err != nil {
		t.Fatalf("second import: %v", err)
	}
	secondExport := filepath.Join(t.TempDir(), "export-b")
	if _, err := ExportWorkspace(ExportRequest{StorePath: secondStore, OutDir: secondExport}); err != nil {
		t.Fatalf("second export: %v", err)
	}

	first := readTree(t, firstExport)
	second := readTree(t, secondExport)
	if len(first) != len(second) {
		t.Fatalf("file sets differ: %d vs %d", len(first), len(second))
	}
	for path, want := range first {
		if second[path] != want {
			t.Fatalf("export is not a fixed point for %s:\n--- first ---\n%s\n--- second ---\n%s", path, want, second[path])
		}
	}
}

// TestGoldenReimportPreservesBodyJSON is the migration's golden test: import a
// workspace, export it, import the exported tree into a fresh store, and require
// the same number of documents with byte-identical stored bodies. It runs over
// the real `.flow/data` when present (the strongest corpus available) and falls
// back to the generated fixture otherwise.
func TestGoldenReimportPreservesBodyJSON(t *testing.T) {
	source := filepath.Join("..", "..", ".flow", "data")
	if _, err := os.Stat(source); err != nil {
		source = fixtureTree(t)
	}

	firstStore := filepath.Join(t.TempDir(), "a.db")
	first, err := ImportWorkspace(ImportRequest{StorePath: firstStore, DataPath: source})
	if err != nil {
		t.Fatalf("first import: %v", err)
	}
	exported := filepath.Join(t.TempDir(), "export")
	if _, err := ExportWorkspace(ExportRequest{StorePath: firstStore, OutDir: exported}); err != nil {
		t.Fatalf("export: %v", err)
	}

	secondStore := filepath.Join(t.TempDir(), "b.db")
	second, err := ImportWorkspace(ImportRequest{StorePath: secondStore, DataPath: exported})
	if err != nil {
		t.Fatalf("re-import: %v", err)
	}
	if second.Imported != first.Imported {
		t.Fatalf("re-imported %d documents, want %d", second.Imported, first.Imported)
	}

	bodiesA := bodiesByID(t, firstStore)
	bodiesB := bodiesByID(t, secondStore)
	if len(bodiesA) != len(bodiesB) {
		t.Fatalf("document counts differ: %d vs %d", len(bodiesA), len(bodiesB))
	}
	for id, body := range bodiesA {
		if bodiesB[id] != body {
			t.Fatalf("body_json for %s changed across re-import:\n--- first ---\n%s\n--- second ---\n%s", id, body, bodiesB[id])
		}
	}
}

func bodiesByID(t *testing.T, storePath string) map[string]string {
	t.Helper()
	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer func() { _ = database.Close() }()

	documents, err := database.ListDocuments(store.DocumentFilter{})
	if err != nil {
		t.Fatalf("list documents: %v", err)
	}
	bodies := make(map[string]string, len(documents))
	for _, document := range documents {
		bodies[document.ID] = document.BodyJSON
	}
	return bodies
}

func TestImportPreservesNestedCodeInListItems(t *testing.T) {
	dataRoot := t.TempDir()
	writeMarkdown(t, dataRoot, "content/notes/20260919-005-NOTE-steps.md", markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "notes/20260919-005-NOTE-steps",
				Type:  markdown.NoteType,
				Graph: "notes/20260919-005-NOTE-steps",
				Title: "Steps",
			},
		},
		Body: "1. Open the GUI:\n\n    ```bash\n    flow service\n    ```\n\n    It opens a browser.\n",
	})

	storePath := filepath.Join(t.TempDir(), "flow.db")
	if _, err := ImportWorkspace(ImportRequest{StorePath: storePath, DataPath: dataRoot}); err != nil {
		t.Fatalf("import: %v", err)
	}

	outDir := filepath.Join(t.TempDir(), "export")
	if _, err := ExportWorkspace(ExportRequest{StorePath: storePath, OutDir: outDir}); err != nil {
		t.Fatalf("export: %v", err)
	}

	exported := readTree(t, outDir)
	body := exported["content/notes/20260919-005-NOTE-steps.md"]
	for _, want := range []string{"Open the GUI:", "flow service", "It opens a browser."} {
		if !strings.Contains(body, want) {
			t.Fatalf("exported body dropped %q:\n%s", want, body)
		}
	}
}

func TestImportWorkspaceBacksUpOriginals(t *testing.T) {
	dataRoot := fixtureTree(t)
	backupDir := filepath.Join(t.TempDir(), "backups")
	storePath := filepath.Join(t.TempDir(), "flow.db")

	result, err := ImportWorkspace(ImportRequest{StorePath: storePath, DataPath: dataRoot, BackupDir: backupDir})
	if err != nil {
		t.Fatalf("import: %v", err)
	}
	if result.BackupPath == "" {
		t.Fatal("expected a backup path")
	}
	backedUp := readTree(t, result.BackupPath)
	original := readTree(t, dataRoot)
	if len(backedUp) != len(original) {
		t.Fatalf("backup holds %d files, want %d", len(backedUp), len(original))
	}
	for path, want := range original {
		if backedUp[path] != want {
			t.Fatalf("backup mismatch for %s", path)
		}
	}
	// The originals must survive the import.
	if len(readTree(t, dataRoot)) != len(original) {
		t.Fatal("import deleted the original markdown tree")
	}
}

func TestImportWorkspaceIsIdempotent(t *testing.T) {
	dataRoot := fixtureTree(t)
	storePath := filepath.Join(t.TempDir(), "flow.db")

	if _, err := ImportWorkspace(ImportRequest{StorePath: storePath, DataPath: dataRoot}); err != nil {
		t.Fatalf("first import: %v", err)
	}
	if _, err := ImportWorkspace(ImportRequest{StorePath: storePath, DataPath: dataRoot}); err != nil {
		t.Fatalf("second import: %v", err)
	}

	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer func() { _ = database.Close() }()

	documents, err := database.ListDocuments(store.DocumentFilter{})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(documents) != 5 {
		t.Fatalf("documents = %d, want 5", len(documents))
	}
}

func TestBootstrapWorkspaceImportsOnce(t *testing.T) {
	dataRoot := fixtureTree(t)
	storePath := filepath.Join(t.TempDir(), "flow.db")

	_, bootstrapped, err := BootstrapWorkspace(BootstrapRequest{ImportRequest{StorePath: storePath, DataPath: dataRoot}})
	if err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	if !bootstrapped {
		t.Fatal("expected the first bootstrap to import")
	}

	_, bootstrapped, err = BootstrapWorkspace(BootstrapRequest{ImportRequest{StorePath: storePath, DataPath: dataRoot}})
	if err != nil {
		t.Fatalf("second bootstrap: %v", err)
	}
	if bootstrapped {
		t.Fatal("expected the second bootstrap to be a no-op")
	}
}

func TestBootstrapWorkspaceNoMarkdownIsNoop(t *testing.T) {
	dataRoot := t.TempDir()
	storePath := filepath.Join(t.TempDir(), "flow.db")

	_, bootstrapped, err := BootstrapWorkspace(BootstrapRequest{ImportRequest{StorePath: storePath, DataPath: dataRoot}})
	if err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	if bootstrapped {
		t.Fatal("expected no import when there is no markdown")
	}
}

// TestRestoreFromExportReproducesContentAfterDataLoss is the migration's
// disaster-recovery acceptance test. It imports a workspace, exports it (the
// portable artifact a rollback/restore consumes), then destroys the database and
// its WAL/SHM sidecars to simulate total data loss. Re-importing the exported
// tree into a fresh database must reproduce every document's stored content
// exactly.
func TestRestoreFromExportReproducesContentAfterDataLoss(t *testing.T) {
	dataRoot := fixtureTree(t)
	storeDir := t.TempDir()
	storePath := filepath.Join(storeDir, "flow.db")

	if _, err := ImportWorkspace(ImportRequest{StorePath: storePath, DataPath: dataRoot}); err != nil {
		t.Fatalf("import: %v", err)
	}
	before := contentSnapshot(t, storePath)
	if len(before) == 0 {
		t.Fatal("snapshot before loss is empty")
	}

	// The portable recovery artifact plus a physical copy, matching what
	// RunPreUpgrade writes into .flow/config/backups/<from>-<ts>/.
	exportDir := filepath.Join(t.TempDir(), "markdown")
	if _, err := ExportWorkspace(ExportRequest{StorePath: storePath, OutDir: exportDir}); err != nil {
		t.Fatalf("export: %v", err)
	}
	databaseCopy := filepath.Join(t.TempDir(), "flow.db")
	if err := store.SnapshotDatabase(storePath, databaseCopy); err != nil {
		t.Fatalf("snapshot database: %v", err)
	}

	// Destroy the database and its WAL/SHM sidecars: a total loss.
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if err := os.Remove(storePath + suffix); err != nil && !os.IsNotExist(err) {
			t.Fatalf("remove %s: %v", storePath+suffix, err)
		}
	}

	// The markdown export alone restores the content.
	if _, err := ImportWorkspace(ImportRequest{StorePath: storePath, DataPath: exportDir}); err != nil {
		t.Fatalf("restore from export: %v", err)
	}
	assertContentEqual(t, "restore from markdown export", before, contentSnapshot(t, storePath))

	// The physical snapshot is an equally valid restore path.
	lostAgain := t.TempDir()
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if err := os.Remove(storePath + suffix); err != nil && !os.IsNotExist(err) {
			t.Fatalf("remove %s: %v", storePath+suffix, err)
		}
	}
	restoredFromSnapshot := filepath.Join(lostAgain, "flow.db")
	if err := copyFile(databaseCopy, restoredFromSnapshot); err != nil {
		t.Fatalf("restore database snapshot: %v", err)
	}
	assertContentEqual(t, "restore from database snapshot", before, contentSnapshot(t, restoredFromSnapshot))
}

// contentSnapshot returns every stored document keyed by id, with the fields
// that define user content. Timestamps are excluded: a restore is allowed to
// re-derive them, but no title, body, tag, graph or link may change.
func contentSnapshot(t *testing.T, storePath string) map[string]string {
	t.Helper()
	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer func() { _ = database.Close() }()

	documents, err := database.ListDocuments(store.DocumentFilter{})
	if err != nil {
		t.Fatalf("list documents: %v", err)
	}
	snapshot := make(map[string]string, len(documents))
	for _, document := range documents {
		snapshot[document.ID] = strings.Join([]string{
			document.Type,
			document.Graph,
			document.FeatureSlug,
			document.Title,
			document.Description,
			document.BodyJSON,
			document.ContentFormat,
			document.TaskStatus,
			document.CommandName,
			document.CommandRun,
			strings.Join(document.Tags, ","),
			document.FrontmatterJSON,
		}, "\x00")
	}
	return snapshot
}

func assertContentEqual(t *testing.T, label string, want map[string]string, got map[string]string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("%s: restored %d documents, want %d", label, len(got), len(want))
	}
	for id, wantContent := range want {
		gotContent, ok := got[id]
		if !ok {
			t.Fatalf("%s: document %s missing after restore", label, id)
		}
		if gotContent != wantContent {
			t.Fatalf("%s: document %s content changed across restore:\n--- want ---\n%s\n--- got ---\n%s", label, id, wantContent, gotContent)
		}
	}
}

func copyFile(source string, target string) error {
	data, err := os.ReadFile(source)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	return os.WriteFile(target, data, 0o644)
}

func TestExportFailureLeavesPreviousTreeUntouched(t *testing.T) {
	storePath := filepath.Join(t.TempDir(), "flow.db")
	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	if _, err := database.CreateDocument(store.Document{
		ID:            "broken",
		Type:          "mystery",
		BodyJSON:      "[]",
		ContentFormat: store.DefaultContentFormat,
	}); err != nil {
		t.Fatalf("create document: %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}

	parent := t.TempDir()
	outDir := filepath.Join(parent, "export")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		t.Fatalf("seed export dir: %v", err)
	}
	sentinel := filepath.Join(outDir, "keep.md")
	if err := os.WriteFile(sentinel, []byte("keep me\n"), 0o644); err != nil {
		t.Fatalf("write sentinel: %v", err)
	}

	if _, err := ExportWorkspace(ExportRequest{StorePath: storePath, OutDir: outDir}); err == nil {
		t.Fatal("expected export to fail on the unsupported document type")
	}

	data, err := os.ReadFile(sentinel)
	if err != nil {
		t.Fatalf("previous export tree was disturbed: %v", err)
	}
	if string(data) != "keep me\n" {
		t.Fatalf("sentinel content = %q", string(data))
	}

	entries, err := os.ReadDir(parent)
	if err != nil {
		t.Fatalf("read parent: %v", err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".flow-export-") {
			t.Fatalf("temporary export dir left behind: %s", entry.Name())
		}
	}
}

// snapshotStore reads every stored document (id → record) so a test can prove
// the set is byte-for-byte unchanged after a failed mutation.
func snapshotStore(t *testing.T, storePath string) map[string]store.Document {
	t.Helper()
	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer func() { _ = database.Close() }()

	documents, err := database.ListDocuments(store.DocumentFilter{})
	if err != nil {
		t.Fatalf("list documents: %v", err)
	}
	snapshot := make(map[string]store.Document, len(documents))
	for _, document := range documents {
		snapshot[document.ID] = document
	}
	return snapshot
}

// revisionCounts reads each document's revision count, so a test can prove an
// aborted import did not append history either.
func revisionCounts(t *testing.T, storePath string) map[string]int {
	t.Helper()
	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer func() { _ = database.Close() }()

	documents, err := database.ListDocuments(store.DocumentFilter{})
	if err != nil {
		t.Fatalf("list documents: %v", err)
	}
	counts := make(map[string]int, len(documents))
	for _, document := range documents {
		revisions, err := database.ListRevisions(document.ID)
		if err != nil {
			t.Fatalf("list revisions for %s: %v", document.ID, err)
		}
		counts[document.ID] = len(revisions)
	}
	return counts
}

// TestImportFailureLeavesStoreUnchanged is the import atomicity acceptance test.
// The tree contains both an edited document that sorts *before* a malformed file
// and the malformed file itself, so a per-document import would persist the edit
// before failing. A strict run must instead fail with the store exactly as it
// was: same documents, same bodies, same revision history.
func TestImportFailureLeavesStoreUnchanged(t *testing.T) {
	dataRoot := fixtureTree(t)
	storePath := filepath.Join(t.TempDir(), "flow.db")

	if _, err := ImportWorkspace(ImportRequest{StorePath: storePath, DataPath: dataRoot}); err != nil {
		t.Fatalf("baseline import: %v", err)
	}
	before := snapshotStore(t, storePath)
	revisionsBefore := revisionCounts(t, storePath)

	// Edit a document that sorts before the malformed file, proving the failure
	// happened after at least one document would have been written.
	writeMarkdown(t, dataRoot, "content/notes/20260919-001-NOTE-alpha.md", markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:        "notes/20260919-001-NOTE-alpha",
				Type:      markdown.NoteType,
				Graph:     "notes/20260919-001-NOTE-alpha",
				Title:     "Alpha changed by a partial import",
				UpdatedAt: "2026-09-20T00:00:00Z",
			},
		},
		Body: "## Detail\n\nSome **body** text.\n",
	})

	// Malformed YAML frontmatter. `content/zzz-…` sorts after every other
	// content file and before `home.md`.
	broken := filepath.Join(dataRoot, "content", "zzz-broken.md")
	if err := os.WriteFile(broken, []byte("---\ntype: [unclosed\n---\n\nbody\n"), 0o644); err != nil {
		t.Fatalf("write malformed file: %v", err)
	}

	if _, err := ImportWorkspace(ImportRequest{StorePath: storePath, DataPath: dataRoot}); err == nil {
		t.Fatal("expected a strict import to fail on the malformed file")
	}

	after := snapshotStore(t, storePath)
	if len(after) != len(before) {
		t.Fatalf("documents after failed import = %d, want %d", len(after), len(before))
	}
	for id, want := range before {
		got, ok := after[id]
		if !ok {
			t.Fatalf("document %s disappeared after a failed import", id)
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("document %s changed after a failed import:\n got %+v\nwant %+v", id, got, want)
		}
	}
	if got := revisionCounts(t, storePath); !reflect.DeepEqual(got, revisionsBefore) {
		t.Fatalf("revision history changed after a failed import: got %v, want %v", got, revisionsBefore)
	}

	// The malformed file is the only failure: removing it lets the same import
	// succeed and apply the edit.
	if err := os.Remove(broken); err != nil {
		t.Fatalf("remove malformed file: %v", err)
	}
	if _, err := ImportWorkspace(ImportRequest{StorePath: storePath, DataPath: dataRoot}); err != nil {
		t.Fatalf("import after removing the malformed file: %v", err)
	}
	repaired, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer func() { _ = repaired.Close() }()
	alpha, err := repaired.GetDocument("notes/20260919-001-NOTE-alpha")
	if err != nil {
		t.Fatalf("read alpha: %v", err)
	}
	if alpha.Title != "Alpha changed by a partial import" {
		t.Fatalf("alpha title = %q, want the edited title", alpha.Title)
	}
}

// TestExportActivationFailureRestoresPreviousTree is the export crash-safety
// acceptance test: the failure is injected at the exact step where the previous
// tree has been moved aside and the new one is not yet in place. The destination
// must end up with the previous tree restored and intact, with no temporary or
// parked directories left behind.
func TestExportActivationFailureRestoresPreviousTree(t *testing.T) {
	storePath := filepath.Join(t.TempDir(), "flow.db")
	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	if _, err := database.CreateDocument(store.Document{
		ID:            "20260920-001-NOTE-exported",
		Type:          "note",
		Graph:         "notes",
		Title:         "Exported",
		BodyJSON:      `[{"type":"paragraph","data":{"text":"hello"}}]`,
		ContentFormat: store.DefaultContentFormat,
	}); err != nil {
		t.Fatalf("create document: %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("close store: %v", err)
	}

	parent := t.TempDir()
	outDir := filepath.Join(parent, "export")
	nested := filepath.Join(outDir, "nested")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatalf("seed export dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(outDir, "keep.md"), []byte("keep me\n"), 0o644); err != nil {
		t.Fatalf("write sentinel: %v", err)
	}
	if err := os.WriteFile(filepath.Join(nested, "deep.md"), []byte("keep me too\n"), 0o644); err != nil {
		t.Fatalf("write nested sentinel: %v", err)
	}

	original := activateExportTree
	activateExportTree = func(string, string) error {
		return errors.New("injected activation failure")
	}
	t.Cleanup(func() { activateExportTree = original })

	if _, err := ExportWorkspace(ExportRequest{StorePath: storePath, OutDir: outDir}); err == nil {
		t.Fatal("expected the export to fail on the injected activation error")
	}

	for path, want := range map[string]string{
		filepath.Join(outDir, "keep.md"): "keep me\n",
		filepath.Join(nested, "deep.md"): "keep me too\n",
	} {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("previous export tree lost %s: %v", path, err)
		}
		if string(data) != want {
			t.Fatalf("%s = %q, want %q", path, string(data), want)
		}
	}

	entries, err := os.ReadDir(parent)
	if err != nil {
		t.Fatalf("read export parent: %v", err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".flow-export-") || strings.Contains(entry.Name(), ".previous-") {
			t.Fatalf("leftover export directory after a failed activation: %s", entry.Name())
		}
	}

	// With activation healthy again the export replaces the tree for real.
	activateExportTree = original
	result, err := ExportWorkspace(ExportRequest{StorePath: storePath, OutDir: outDir})
	if err != nil {
		t.Fatalf("export after restoring activation: %v", err)
	}
	if result.Exported != 1 {
		t.Fatalf("exported = %d, want 1", result.Exported)
	}
	if _, err := os.Stat(filepath.Join(outDir, "keep.md")); !os.IsNotExist(err) {
		t.Fatalf("stale file survived a successful export: %v", err)
	}
	exported, err := os.ReadFile(filepath.Join(outDir, "content", "notes", "20260920-001-NOTE-exported.md"))
	if err != nil {
		t.Fatalf("read exported document: %v", err)
	}
	if !strings.Contains(string(exported), "hello") {
		t.Fatalf("exported document does not hold the stored body: %s", string(exported))
	}
}

// TestStoreDocumentEncodingRoundTripIsStable proves the property the store's
// no-op detection depends on: reading a stored row back and re-encoding it
// produces a row the store already holds, so saving it writes nothing. If any
// persisted column is not idempotent under that round-trip, a save that changed
// nothing still looks like a change — it rewrites the row, bumps updated_at,
// invalidates other writers' declared base snapshots, and forces the derived
// index to be rebuilt for nothing.
//
// Tags were the case that broke this: they are read back from the normalized
// tags_json column (empty rather than null) but were re-encoded into the preserved
// frontmatter as null, so every tagless document looked modified on its next save.
//
// The check runs through a real store rather than comparing two in-memory records,
// because the asymmetry only appears once a row has been persisted and read back.
func TestStoreDocumentEncodingRoundTripIsStable(t *testing.T) {
	t.Parallel()

	documents := []struct {
		name         string
		relativePath string
		document     markdown.Document
	}{
		{
			name:         "home without tags",
			relativePath: "home.md",
			document: markdown.HomeDocument{
				Metadata: markdown.CommonFields{ID: "home", Type: markdown.HomeType, Title: "Home"},
				Body:     "# Home\n\nBody\n",
			},
		},
		{
			name:         "note without tags or links",
			relativePath: "content/demo/notes/plain.md",
			document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{CommonFields: markdown.CommonFields{ID: "note-plain", Type: markdown.NoteType, Title: "Plain"}},
				Body:     "plain body\n",
			},
		},
		{
			name:         "note with tags and links",
			relativePath: "content/demo/notes/linked.md",
			document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "note-linked", Type: markdown.NoteType, Title: "Linked", Tags: []string{"implementation"}},
					Links:        []markdown.NodeLink{{Node: "note-plain"}},
				},
				Body: "linked body\n",
			},
		},
		{
			name:         "task without tags",
			relativePath: "content/demo/execution/task.md",
			document: markdown.TaskDocument{
				Metadata: markdown.TaskMetadata{CommonFields: markdown.CommonFields{ID: "task-1", Type: markdown.TaskType, Title: "Task"}, Status: "Ready"},
				Body:     "task body\n",
			},
		},
		{
			name:         "command without tags or env",
			relativePath: "content/demo/execution/command.md",
			document: markdown.CommandDocument{
				Metadata: markdown.CommandMetadata{CommonFields: markdown.CommonFields{ID: "command-1", Type: markdown.CommandType, Title: "Command"}, Name: "build", Run: "make"},
				Body:     "command body\n",
			},
		},
	}

	for _, testCase := range documents {
		testCase := testCase
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()

			record, err := StoreDocumentFromMarkdown(testCase.relativePath, testCase.document)
			if err != nil {
				t.Fatalf("StoreDocumentFromMarkdown() error = %v", err)
			}

			database, err := store.Open(filepath.Join(t.TempDir(), "flow.db"))
			if err != nil {
				t.Fatalf("store.Open() error = %v", err)
			}
			defer func() { _ = database.Close() }()
			if _, err := database.CreateDocument(record); err != nil {
				t.Fatalf("CreateDocument() error = %v", err)
			}

			stored, err := database.GetDocument(record.ID)
			if err != nil {
				t.Fatalf("GetDocument() error = %v", err)
			}
			decoded, err := MarkdownDocumentFromStore(stored)
			if err != nil {
				t.Fatalf("MarkdownDocumentFromStore() error = %v", err)
			}
			reEncoded, err := StoreDocumentFromMarkdown(testCase.relativePath, decoded)
			if err != nil {
				t.Fatalf("StoreDocumentFromMarkdown(re-encoded) error = %v", err)
			}

			if stored.FrontmatterJSON != reEncoded.FrontmatterJSON {
				t.Fatalf("frontmatter is not round-trip stable:\n stored = %s\n  saved = %s", stored.FrontmatterJSON, reEncoded.FrontmatterJSON)
			}
			if stored.BodyJSON != reEncoded.BodyJSON {
				t.Fatalf("body is not round-trip stable:\n stored = %s\n  saved = %s", stored.BodyJSON, reEncoded.BodyJSON)
			}
			if !reflect.DeepEqual(stored.Tags, reEncoded.Tags) {
				t.Fatalf("tags are not round-trip stable: %v -> %v", stored.Tags, reEncoded.Tags)
			}

			// The point of the round-trip: writing back what was read must be a
			// no-op, so nothing derived from the row has to be refreshed.
			reEncoded.BaseUpdatedAt = stored.UpdatedAt
			if _, written, err := database.UpdateDocumentReportingChange(reEncoded); err != nil {
				t.Fatalf("UpdateDocumentReportingChange(re-encoded) error = %v", err)
			} else if written {
				t.Fatalf("re-saving a %s rewrote the row: stored = %+v\n  saved = %+v", testCase.name, stored, reEncoded)
			}
		})
	}
}
