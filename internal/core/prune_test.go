package core

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
)

// pruneFixture builds a data tree imported into a fresh store and returns both
// paths, so every prune test starts from a store that already mirrors the tree.
func pruneFixture(t *testing.T) (string, string) {
	t.Helper()
	dataRoot := fixtureTree(t)
	storePath := filepath.Join(t.TempDir(), "flow.db")
	if _, err := ImportWorkspace(ImportRequest{StorePath: storePath, DataPath: dataRoot}); err != nil {
		t.Fatalf("ImportWorkspace() error = %v", err)
	}
	return dataRoot, storePath
}

// classifyCounts is the shorthand for asserting bucket tallies.
type classifyCounts struct {
	newFiles    int
	identical   int
	storeWins   int
	fileWins    int
	unparseable int
	duplicate   int
}

func countsOf(classification ImportClassification) classifyCounts {
	return classifyCounts{
		newFiles:    classification.New,
		identical:   classification.Identical,
		storeWins:   classification.StoreWins,
		fileWins:    classification.FileWins,
		unparseable: classification.Unparseable,
		duplicate:   classification.Duplicate,
	}
}

func TestClassifyImportBuckets(t *testing.T) {
	dataRoot, storePath := pruneFixture(t)

	// identical: the untouched fixture files already match their rows.
	// new: a document the store has never seen.
	writeMarkdown(t, dataRoot, "content/notes/20260920-001-NOTE-fresh.md", markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "notes/20260920-001-NOTE-fresh",
				Type:  markdown.NoteType,
				Graph: "notes/20260920-001-NOTE-fresh",
				Title: "Fresh",
			},
		},
		Body: "Not in the store yet.\n",
	})

	// store-wins: the file body differs from the row.
	stalePath := filepath.Join(dataRoot, "content", "notes", "20260919-001-NOTE-alpha.md")
	stale, err := os.ReadFile(stalePath)
	if err != nil {
		t.Fatalf("read alpha: %v", err)
	}
	if err := os.WriteFile(stalePath, []byte(strings.Replace(string(stale), "Some **body** text.", "Stale file text.", 1)), 0o644); err != nil {
		t.Fatalf("write stale alpha: %v", err)
	}

	// unparseable: a markdown file with no id.
	if err := os.WriteFile(filepath.Join(dataRoot, "content", "notes", "no-id.md"), []byte("---\ntype: note\n---\n\norphan\n"), 0o644); err != nil {
		t.Fatalf("write id-less note: %v", err)
	}

	// duplicate: two files claiming one id.
	duplicateBody := "---\nid: notes/dup\ntype: note\ngraph: notes/dup\ntitle: Dup\n---\n\nbody\n"
	if err := os.WriteFile(filepath.Join(dataRoot, "content", "notes", "dup-a.md"), []byte(duplicateBody), 0o644); err != nil {
		t.Fatalf("write dup-a: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dataRoot, "content", "notes", "dup-b.md"), []byte(duplicateBody), 0o644); err != nil {
		t.Fatalf("write dup-b: %v", err)
	}

	classification, err := ClassifyImport(ClassifyRequest{StorePath: storePath, DataPath: dataRoot})
	if err != nil {
		t.Fatalf("ClassifyImport() error = %v", err)
	}

	got := countsOf(classification)
	// new = the fresh note + dup-a (the first claimant of the duplicate id);
	// dup-b is the duplicate, no-id.md the unparseable one.
	want := classifyCounts{newFiles: 2, identical: 4, storeWins: 1, unparseable: 1, duplicate: 1}
	if got != want {
		t.Fatalf("classification counts = %+v, want %+v", got, want)
	}

	// Unparseable and duplicate files are reported as kept, with a reason.
	kept := classification.Kept()
	if len(kept) != 2 {
		t.Fatalf("Kept() len = %d, want 2", len(kept))
	}
	for _, file := range kept {
		if strings.TrimSpace(file.Reason) == "" {
			t.Fatalf("kept file %s has no reason", file.RelativePath)
		}
	}
}

func TestClassifyImportPrefersMarkdownWhenAsked(t *testing.T) {
	dataRoot, storePath := pruneFixture(t)

	stalePath := filepath.Join(dataRoot, "content", "notes", "20260919-001-NOTE-alpha.md")
	stale, err := os.ReadFile(stalePath)
	if err != nil {
		t.Fatalf("read alpha: %v", err)
	}
	if err := os.WriteFile(stalePath, []byte(strings.Replace(string(stale), "Some **body** text.", "Edited file text.", 1)), 0o644); err != nil {
		t.Fatalf("write edited alpha: %v", err)
	}

	defaultRun, err := ClassifyImport(ClassifyRequest{StorePath: storePath, DataPath: dataRoot})
	if err != nil {
		t.Fatalf("ClassifyImport() error = %v", err)
	}
	if defaultRun.StoreWins != 1 || defaultRun.FileWins != 0 {
		t.Fatalf("default counts = store-wins %d file-wins %d, want 1/0", defaultRun.StoreWins, defaultRun.FileWins)
	}

	preferred, err := ClassifyImport(ClassifyRequest{StorePath: storePath, DataPath: dataRoot, PreferMarkdown: true})
	if err != nil {
		t.Fatalf("ClassifyImport(PreferMarkdown) error = %v", err)
	}
	if preferred.StoreWins != 0 || preferred.FileWins != 1 {
		t.Fatalf("prefer counts = store-wins %d file-wins %d, want 0/1", preferred.StoreWins, preferred.FileWins)
	}
}

func TestClassifyImportIsContentBasedNotMtimeBased(t *testing.T) {
	dataRoot, storePath := pruneFixture(t)

	// Backdate every file to long before the store rows: a mtime-based
	// classifier would call them all stale, a content-based one identical.
	old := time.Unix(0, 0)
	if err := filepath.WalkDir(dataRoot, func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		return os.Chtimes(path, old, old)
	}); err != nil {
		t.Fatalf("backdate tree: %v", err)
	}

	classification, err := ClassifyImport(ClassifyRequest{StorePath: storePath, DataPath: dataRoot})
	if err != nil {
		t.Fatalf("ClassifyImport() error = %v", err)
	}
	if classification.Identical != 5 || classification.StoreWins != 0 {
		t.Fatalf("counts = %+v, want identical 5 and no store-wins", countsOf(classification))
	}
}

func TestPruneWorkspaceDeletesVerifiedMarkdownAndInlinesAssets(t *testing.T) {
	dataRoot, storePath := pruneFixture(t)
	backupDir := filepath.Join(t.TempDir(), "backups")

	// A document-adjacent asset is inlined into the store and then deleted, so
	// `data/` can end up holding no content at all.
	assetPath := filepath.Join(dataRoot, "content", "notes", "diagram.png")
	assetBytes := []byte("fake-png-bytes")
	if err := os.WriteFile(assetPath, assetBytes, 0o644); err != nil {
		t.Fatalf("write asset: %v", err)
	}

	// An unparseable markdown file must survive.
	brokenPath := filepath.Join(dataRoot, "content", "notes", "broken.md")
	if err := os.WriteFile(brokenPath, []byte("---\ntype: note\n---\n\nno id here\n"), 0o644); err != nil {
		t.Fatalf("write broken: %v", err)
	}

	beforeDocs := documentBodies(t, storePath)

	result, err := PruneWorkspace(PruneRequest{
		StorePath: storePath,
		DataPath:  dataRoot,
		BackupDir: backupDir,
	})
	if err != nil {
		t.Fatalf("PruneWorkspace() error = %v", err)
	}
	if result.Deleted != 5 {
		t.Fatalf("Deleted = %d, want 5", result.Deleted)
	}
	if result.Imported != 0 {
		t.Fatalf("Imported = %d, want 0 (store already mirrors the tree)", result.Imported)
	}
	if result.BackupPath == "" {
		t.Fatal("expected a backup path")
	}
	if len(result.Kept) != 1 || result.Kept[0].RelativePath != "content/notes/broken.md" {
		t.Fatalf("Kept = %+v, want only content/notes/broken.md", result.Kept)
	}
	if result.Assets.Inlined != 1 || result.Assets.Deleted != 1 || len(result.Assets.Kept) != 0 {
		t.Fatalf("Assets = %+v, want the one asset inlined and deleted", result.Assets)
	}

	// The asset's bytes live in the store under their `.flow`-relative path.
	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer func() { _ = database.Close() }()
	attachment, err := database.GetAttachment("data/content/notes/diagram.png")
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if string(attachment.Content) != string(assetBytes) {
		t.Fatalf("attachment.Content = %q, want %q", string(attachment.Content), string(assetBytes))
	}
	if attachment.Size != int64(len(assetBytes)) {
		t.Fatalf("attachment.Size = %d, want %d", attachment.Size, len(assetBytes))
	}

	// Every markdown file and the inlined asset are gone; only the unparseable
	// markdown survives.
	var leftover []string
	if err := filepath.WalkDir(dataRoot, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.IsDir() {
			relative, relErr := filepath.Rel(dataRoot, path)
			if relErr != nil {
				return relErr
			}
			leftover = append(leftover, filepath.ToSlash(relative))
		}
		return nil
	}); err != nil {
		t.Fatalf("walk data root: %v", err)
	}
	wantLeftover := map[string]bool{"content/notes/broken.md": true}
	if len(leftover) != len(wantLeftover) {
		t.Fatalf("leftover files = %v, want %v", leftover, wantLeftover)
	}
	for _, path := range leftover {
		if !wantLeftover[path] {
			t.Fatalf("unexpected leftover file %s", path)
		}
	}

	// The directory holding the survivor stays; the emptied sibling is pruned.
	if _, err := os.Stat(filepath.Join(dataRoot, "content", "notes")); err != nil {
		t.Fatalf("notes dir should survive (holds the kept file): %v", err)
	}
	if _, err := os.Stat(filepath.Join(dataRoot, "content", "commands")); !os.IsNotExist(err) {
		t.Fatalf("commands dir should be pruned, stat err = %v", err)
	}
	if _, err := os.Stat(dataRoot); err != nil {
		t.Fatalf("data root must never be removed: %v", err)
	}

	// The store is untouched by a prune that imports nothing.
	afterDocs := documentBodies(t, storePath)
	if len(beforeDocs) != len(afterDocs) {
		t.Fatalf("store doc count changed: %d -> %d", len(beforeDocs), len(afterDocs))
	}
	for id, body := range beforeDocs {
		if afterDocs[id] != body {
			t.Fatalf("store body changed for %s", id)
		}
	}
}

func TestPruneWorkspaceIsIdempotent(t *testing.T) {
	dataRoot, storePath := pruneFixture(t)
	backupDir := filepath.Join(t.TempDir(), "backups")

	first, err := PruneWorkspace(PruneRequest{StorePath: storePath, DataPath: dataRoot, BackupDir: backupDir})
	if err != nil {
		t.Fatalf("first PruneWorkspace() error = %v", err)
	}
	if first.Deleted != 5 {
		t.Fatalf("first Deleted = %d, want 5", first.Deleted)
	}

	second, err := PruneWorkspace(PruneRequest{StorePath: storePath, DataPath: dataRoot, BackupDir: backupDir})
	if err != nil {
		t.Fatalf("second PruneWorkspace() error = %v", err)
	}
	if second.Deleted != 0 || second.Imported != 0 || len(second.Kept) != 0 {
		t.Fatalf("second run = %+v, want an all-zero no-op", second)
	}
	if len(second.Classification.Files) != 0 {
		t.Fatalf("second run classified %d files, want 0", len(second.Classification.Files))
	}
}

func TestPruneWorkspaceRefusesWithoutBackup(t *testing.T) {
	dataRoot, storePath := pruneFixture(t)

	result, err := PruneWorkspace(PruneRequest{StorePath: storePath, DataPath: dataRoot})
	if err == nil {
		t.Fatal("expected an error without BackupDir")
	}
	if !strings.Contains(err.Error(), "backup") {
		t.Fatalf("error = %q, want it to mention the backup", err)
	}
	if result.Deleted != 0 {
		t.Fatalf("Deleted = %d, want 0 (refusal precedes deletion)", result.Deleted)
	}
	// Nothing was deleted and no backup was written.
	if _, err := os.Stat(filepath.Join(dataRoot, "home.md")); err != nil {
		t.Fatalf("home.md must survive a refused prune: %v", err)
	}
	if _, err := os.Stat(filepath.Join(t.TempDir(), "backups")); !os.IsNotExist(err) {
		t.Fatalf("no backup dir should exist, stat err = %v", err)
	}
}

func TestPruneWorkspaceDryRunWritesNothing(t *testing.T) {
	dataRoot, storePath := pruneFixture(t)
	backupDir := filepath.Join(t.TempDir(), "backups")

	result, err := PruneWorkspace(PruneRequest{
		StorePath: storePath,
		DataPath:  dataRoot,
		BackupDir: backupDir,
		DryRun:    true,
	})
	if err != nil {
		t.Fatalf("PruneWorkspace(dry-run) error = %v", err)
	}
	if result.Deleted != 0 || result.Imported != 0 || result.BackupPath != "" {
		t.Fatalf("dry-run touched state: %+v", result)
	}
	if result.Classification.Identical != 5 {
		t.Fatalf("dry-run identical = %d, want 5 (the report still classifies)", result.Classification.Identical)
	}
	if _, err := os.Stat(filepath.Join(dataRoot, "home.md")); err != nil {
		t.Fatalf("home.md must survive a dry run: %v", err)
	}
	if _, err := os.Stat(backupDir); !os.IsNotExist(err) {
		t.Fatalf("dry run must create no backup, stat err = %v", err)
	}
}

func TestPruneWorkspaceImportsMissingDocumentsFirst(t *testing.T) {
	dataRoot, storePath := pruneFixture(t)
	backupDir := filepath.Join(t.TempDir(), "backups")

	writeMarkdown(t, dataRoot, "content/notes/20260920-002-NOTE-late.md", markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "notes/20260920-002-NOTE-late",
				Type:  markdown.NoteType,
				Graph: "notes/20260920-002-NOTE-late",
				Title: "Late",
			},
		},
		Body: "Arrived after the store was seeded.\n",
	})

	result, err := PruneWorkspace(PruneRequest{StorePath: storePath, DataPath: dataRoot, BackupDir: backupDir})
	if err != nil {
		t.Fatalf("PruneWorkspace() error = %v", err)
	}
	if result.Imported != 1 {
		t.Fatalf("Imported = %d, want 1", result.Imported)
	}
	if result.Deleted != 6 {
		t.Fatalf("Deleted = %d, want 6", result.Deleted)
	}
	if len(result.Kept) != 0 {
		t.Fatalf("Kept = %+v, want none", result.Kept)
	}

	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer func() { _ = database.Close() }()
	late, err := database.GetDocument("notes/20260920-002-NOTE-late")
	if err != nil {
		t.Fatalf("GetDocument(late) error = %v", err)
	}
	if !strings.Contains(late.BodyJSON, "Arrived after the store") {
		t.Fatalf("late body = %q, want the imported content", late.BodyJSON)
	}
}

func TestPruneWorkspacePreferMarkdownOverwritesTheRow(t *testing.T) {
	dataRoot, storePath := pruneFixture(t)
	backupDir := filepath.Join(t.TempDir(), "backups")

	stalePath := filepath.Join(dataRoot, "content", "notes", "20260919-001-NOTE-alpha.md")
	stale, err := os.ReadFile(stalePath)
	if err != nil {
		t.Fatalf("read alpha: %v", err)
	}
	edited := strings.Replace(string(stale), "Some **body** text.", "Edited file text.", 1)
	if err := os.WriteFile(stalePath, []byte(edited), 0o644); err != nil {
		t.Fatalf("write edited alpha: %v", err)
	}
	beforeDocs := documentBodies(t, storePath)

	result, err := PruneWorkspace(PruneRequest{
		StorePath:      storePath,
		DataPath:       dataRoot,
		BackupDir:      backupDir,
		PreferMarkdown: true,
	})
	if err != nil {
		t.Fatalf("PruneWorkspace() error = %v", err)
	}
	if result.Classification.FileWins != 1 {
		t.Fatalf("file-wins = %d, want 1", result.Classification.FileWins)
	}
	if result.Imported != 1 {
		t.Fatalf("Imported = %d, want 1", result.Imported)
	}

	afterDocs := documentBodies(t, storePath)
	if !strings.Contains(afterDocs["notes/20260919-001-NOTE-alpha"], "Edited file text") {
		t.Fatalf("file content did not win the row: %q", afterDocs["notes/20260919-001-NOTE-alpha"])
	}
	if afterDocs["notes/20260919-001-NOTE-alpha"] == beforeDocs["notes/20260919-001-NOTE-alpha"] {
		t.Fatal("row was not updated by --prefer markdown")
	}
	// Every verified file is still deleted afterwards.
	if _, err := os.Stat(stalePath); !os.IsNotExist(err) {
		t.Fatalf("edited file should be pruned too, stat err = %v", err)
	}
}

func TestPruneWorkspaceKeepsBothDuplicateClaimants(t *testing.T) {
	dataRoot, storePath := pruneFixture(t)
	backupDir := filepath.Join(t.TempDir(), "backups")

	first := filepath.Join(dataRoot, "content", "notes", "dup-a.md")
	second := filepath.Join(dataRoot, "content", "notes", "dup-b.md")
	duplicateBody := "---\nid: notes/dup\ntype: note\ngraph: notes/dup\ntitle: Dup\n---\n\nbody\n"
	for _, path := range []string{first, second} {
		if err := os.WriteFile(path, []byte(duplicateBody), 0o644); err != nil {
			t.Fatalf("write %s: %v", path, err)
		}
	}

	result, err := PruneWorkspace(PruneRequest{StorePath: storePath, DataPath: dataRoot, BackupDir: backupDir})
	if err != nil {
		t.Fatalf("PruneWorkspace() error = %v", err)
	}
	if result.Classification.Duplicate != 1 {
		t.Fatalf("duplicate = %d, want 1", result.Classification.Duplicate)
	}
	// The first claimant imports and prunes; the second is kept for a human.
	if result.Imported != 1 {
		t.Fatalf("Imported = %d, want 1", result.Imported)
	}
	if len(result.Kept) != 1 || result.Kept[0].RelativePath != "content/notes/dup-b.md" {
		t.Fatalf("Kept = %+v, want only dup-b", result.Kept)
	}
	if !strings.Contains(result.Kept[0].Reason, "already claimed") {
		t.Fatalf("reason = %q, want it to name the conflict", result.Kept[0].Reason)
	}
	if _, err := os.Stat(second); err != nil {
		t.Fatalf("the duplicate claimant must be kept: %v", err)
	}
	if _, err := os.Stat(first); !os.IsNotExist(err) {
		t.Fatalf("the first claimant should be pruned, stat err = %v", err)
	}
}

func TestPruneWorkspaceKeepsStoreContentOnConflict(t *testing.T) {
	dataRoot, storePath := pruneFixture(t)
	backupDir := filepath.Join(t.TempDir(), "backups")

	stalePath := filepath.Join(dataRoot, "content", "notes", "20260919-001-NOTE-alpha.md")
	stale, err := os.ReadFile(stalePath)
	if err != nil {
		t.Fatalf("read alpha: %v", err)
	}
	staleContent := strings.Replace(string(stale), "Some **body** text.", "Stale file text.", 1)
	if err := os.WriteFile(stalePath, []byte(staleContent), 0o644); err != nil {
		t.Fatalf("write stale alpha: %v", err)
	}
	beforeDocs := documentBodies(t, storePath)

	result, err := PruneWorkspace(PruneRequest{StorePath: storePath, DataPath: dataRoot, BackupDir: backupDir})
	if err != nil {
		t.Fatalf("PruneWorkspace() error = %v", err)
	}
	if result.Classification.StoreWins != 1 {
		t.Fatalf("store-wins = %d, want 1", result.Classification.StoreWins)
	}
	if result.Deleted != 5 {
		t.Fatalf("Deleted = %d, want 5 (the stale copy is still removed)", result.Deleted)
	}

	afterDocs := documentBodies(t, storePath)
	if afterDocs["notes/20260919-001-NOTE-alpha"] != beforeDocs["notes/20260919-001-NOTE-alpha"] {
		t.Fatal("store-wins must not overwrite the row with stale file content")
	}
	if strings.Contains(afterDocs["notes/20260919-001-NOTE-alpha"], "Stale file text") {
		t.Fatal("stale file content leaked into the store")
	}

	// The dropped copy survives in the backup.
	backupCopy, err := os.ReadFile(filepath.Join(result.BackupPath, "content", "notes", "20260919-001-NOTE-alpha.md"))
	if err != nil {
		t.Fatalf("read backup copy: %v", err)
	}
	if !strings.Contains(string(backupCopy), "Stale file text") {
		t.Fatal("backup must preserve the file content that was not imported")
	}
}

// TestBackfillAssetsInlinesEveryAssetAndPrunesTheTree is the backfill-prune-assets
// acceptance test: every non-markdown file gets a row with its bytes and size,
// the files are then deleted, and the emptied directories (including
// `uploads/`) go with them while the data root survives.
func TestBackfillAssetsInlinesEveryAssetAndPrunesTheTree(t *testing.T) {
	dataRoot := filepath.Join(t.TempDir(), "data")
	storePath := filepath.Join(t.TempDir(), "flow.db")

	writeAsset := func(relative string, content []byte) string {
		t.Helper()
		absolute := filepath.Join(dataRoot, filepath.FromSlash(relative))
		if err := os.MkdirAll(filepath.Dir(absolute), 0o755); err != nil {
			t.Fatalf("MkdirAll(%s): %v", relative, err)
		}
		if err := os.WriteFile(absolute, content, 0o644); err != nil {
			t.Fatalf("WriteFile(%s): %v", relative, err)
		}
		return absolute
	}
	imagePath := writeAsset("uploads/diagram.png", []byte("png-bytes"))
	photoPath := writeAsset("content/notes/photo.jpg", []byte("jpg-bytes"))

	result, err := BackfillAssets(AssetBackfillRequest{StorePath: storePath, DataPath: dataRoot})
	if err != nil {
		t.Fatalf("BackfillAssets() error = %v", err)
	}
	if result.Inlined != 2 || result.Deleted != 2 || len(result.Kept) != 0 {
		t.Fatalf("result = %+v, want both assets inlined and deleted", result)
	}

	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	defer func() { _ = database.Close() }()
	for _, spec := range []struct{ path, content string }{
		{"data/uploads/diagram.png", "png-bytes"},
		{"data/content/notes/photo.jpg", "jpg-bytes"},
	} {
		attachment, err := database.GetAttachment(spec.path)
		if err != nil {
			t.Fatalf("GetAttachment(%s) error = %v", spec.path, err)
		}
		if string(attachment.Content) != spec.content {
			t.Fatalf("attachment.Content = %q, want %q", string(attachment.Content), spec.content)
		}
		if attachment.Size != int64(len(spec.content)) {
			t.Fatalf("attachment.Size = %d, want %d", attachment.Size, len(spec.content))
		}
	}

	for _, path := range []string{imagePath, photoPath} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("inlined asset %s should be deleted, stat err = %v", path, err)
		}
	}
	if _, err := os.Stat(filepath.Join(dataRoot, "uploads")); !os.IsNotExist(err) {
		t.Fatalf("emptied uploads dir should be pruned, stat err = %v", err)
	}
	if _, err := os.Stat(filepath.Join(dataRoot, "content")); !os.IsNotExist(err) {
		t.Fatalf("emptied content dir should be pruned, stat err = %v", err)
	}
	if _, err := os.Stat(dataRoot); err != nil {
		t.Fatalf("data root must never be removed: %v", err)
	}
}

// TestBackfillAssetsKeepsAFileWhoseRowHoldsDifferentBytes pins the store-wins
// verification: a file whose row already holds different bytes is never deleted
// and is reported, so a stale on-disk copy cannot silently overwrite the store.
func TestBackfillAssetsKeepsAFileWhoseRowHoldsDifferentBytes(t *testing.T) {
	dataRoot := filepath.Join(t.TempDir(), "data")
	storePath := filepath.Join(t.TempDir(), "flow.db")

	absolute := filepath.Join(dataRoot, "content", "notes", "edited.png")
	if err := os.MkdirAll(filepath.Dir(absolute), 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}
	if err := os.WriteFile(absolute, []byte("file-bytes"), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	if _, err := database.RecordAttachment(store.Attachment{
		Path: "data/content/notes/edited.png", Mime: "image/png", Content: []byte("stored-bytes"),
	}); err != nil {
		t.Fatalf("RecordAttachment() error = %v", err)
	}

	result, err := BackfillAssets(AssetBackfillRequest{StorePath: storePath, DataPath: dataRoot})
	if err != nil {
		t.Fatalf("BackfillAssets() error = %v", err)
	}
	if result.Inlined != 0 || result.Deleted != 0 || len(result.Kept) != 1 {
		t.Fatalf("result = %+v, want the file kept", result)
	}
	if !strings.Contains(result.Kept[0].Reason, "store wins") {
		t.Fatalf("reason = %q, want it to explain the store wins", result.Kept[0].Reason)
	}
	if _, err := os.Stat(absolute); err != nil {
		t.Fatalf("the differing file must be kept: %v", err)
	}

	stored, err := database.GetAttachment("data/content/notes/edited.png")
	_ = database.Close()
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if string(stored.Content) != "stored-bytes" {
		t.Fatalf("the row must not be overwritten by the file: %q", string(stored.Content))
	}
}

// TestExportWorkspaceWritesInlinedAttachments is export-assets-from-store's
// acceptance test: an attachment that exists only in the store is written into
// the export tree at its recorded path, alongside the rendered documents.
func TestExportWorkspaceWritesInlinedAttachments(t *testing.T) {
	_, storePath := pruneFixture(t)

	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	assetBytes := []byte("png-bytes")
	if _, err := database.RecordAttachment(store.Attachment{
		Path:       "data/content/notes/diagram.png",
		DocumentID: "notes/20260919-001-NOTE-alpha",
		Mime:       "image/png",
		Content:    assetBytes,
	}); err != nil {
		t.Fatalf("RecordAttachment() error = %v", err)
	}
	_ = database.Close()

	outDir := filepath.Join(t.TempDir(), "export")
	result, err := ExportWorkspace(ExportRequest{StorePath: storePath, OutDir: outDir})
	if err != nil {
		t.Fatalf("ExportWorkspace() error = %v", err)
	}
	if result.Exported == 0 {
		t.Fatal("Exported = 0, want the rendered documents")
	}
	if result.Attachments != 1 {
		t.Fatalf("Attachments = %d, want 1", result.Attachments)
	}

	// The asset lands in the data-tree root the documents use, not under a
	// nested `data/` directory.
	exported, err := os.ReadFile(filepath.Join(outDir, "content", "notes", "diagram.png"))
	if err != nil {
		t.Fatalf("ReadFile(exported asset) error = %v", err)
	}
	if string(exported) != string(assetBytes) {
		t.Fatalf("exported asset = %q, want %q", string(exported), string(assetBytes))
	}
	if _, err := os.Stat(filepath.Join(outDir, "data")); !os.IsNotExist(err) {
		t.Fatalf("export must not nest a data/ dir, stat err = %v", err)
	}
	if _, err := os.Stat(filepath.Join(outDir, "content", "notes", "20260919-001-NOTE-alpha.md")); err != nil {
		t.Fatalf("the rendered document should sit beside the asset: %v", err)
	}
}
