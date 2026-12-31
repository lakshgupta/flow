package index

import (
	"path/filepath"
	"testing"

	"github.com/lex/flow/internal/markdown"
)

func demoNote(title string, body string) markdown.WorkspaceDocument {
	return markdown.WorkspaceDocument{
		Path: "data/content/demo/notes/alpha.md",
		Document: markdown.NoteDocument{
			Metadata: markdown.NoteMetadata{
				CommonFields: markdown.CommonFields{
					ID:    "demo-notes-alpha",
					Type:  markdown.NoteType,
					Graph: "demo/notes",
					Title: title,
				},
			},
			Body: body + "\n",
		},
	}
}

func writePoolTestIndex(t *testing.T, indexPath string, flowPath string, documents []markdown.WorkspaceDocument) {
	t.Helper()

	if err := RebuildFromWorkspaceDocuments(indexPath, flowPath, documents, nil); err != nil {
		t.Fatalf("RebuildFromWorkspaceDocuments() error = %v", err)
	}
}

// TestAcquireIndexDBReusesHandleAcrossReads proves the read paths share one
// connection per index file instead of opening (and tearing down) a SQLite
// handle on every query.
func TestAcquireIndexDBReusesHandleAcrossReads(t *testing.T) {
	rootDir := t.TempDir()
	indexPath := filepath.Join(rootDir, "config", "flow.index")
	flowPath := filepath.Join(rootDir, ".flow")
	writePoolTestIndex(t, indexPath, flowPath, []markdown.WorkspaceDocument{demoNote("Alpha", "alpha body")})

	first, releaseFirst, err := acquireIndexDB(indexPath)
	if err != nil {
		t.Fatalf("acquireIndexDB() error = %v", err)
	}
	releaseFirst()

	second, releaseSecond, err := acquireIndexDB(indexPath)
	if err != nil {
		t.Fatalf("acquireIndexDB() second error = %v", err)
	}
	releaseSecond()

	if first != second {
		t.Fatal("acquireIndexDB() reopened the index; repeated reads must reuse one pooled handle")
	}

	indexPoolMu.Lock()
	_, pooled := indexPool[indexPath]
	indexPoolMu.Unlock()
	if !pooled {
		t.Fatalf("indexPool has no handle for %s after two acquisitions", indexPath)
	}
}

func TestIdleIndexHandleEvictionClosesHandle(t *testing.T) {
	rootDir := t.TempDir()
	indexPath := filepath.Join(rootDir, "config", "flow.index")
	flowPath := filepath.Join(rootDir, ".flow")
	writePoolTestIndex(t, indexPath, flowPath, []markdown.WorkspaceDocument{demoNote("Alpha", "alpha body")})

	database, release, err := acquireIndexDB(indexPath)
	if err != nil {
		t.Fatalf("acquireIndexDB() error = %v", err)
	}
	release()

	indexPoolMu.Lock()
	entry, pooled := indexPool[indexPath]
	if !pooled {
		indexPoolMu.Unlock()
		t.Fatal("indexPool lost the released handle")
	}
	generation := entry.idleGeneration
	hasTimer := entry.idleTimer != nil
	indexPoolMu.Unlock()
	if !hasTimer {
		t.Fatal("released idle handle has no eviction timer")
	}

	evictIdleIndexHandle(indexPath, entry, generation)

	indexPoolMu.Lock()
	_, pooled = indexPool[indexPath]
	indexPoolMu.Unlock()
	if pooled {
		t.Fatal("evictIdleIndexHandle() left the handle in the pool")
	}
	if err := database.Ping(); err == nil {
		t.Fatal("evictIdleIndexHandle() did not close the database handle")
	}
}

// TestRebuildInvalidatesPooledIndexHandle proves a rebuild that swaps the index
// file is never served from the connection a reader opened against the previous
// file.
func TestRebuildInvalidatesPooledIndexHandle(t *testing.T) {
	rootDir := t.TempDir()
	indexPath := filepath.Join(rootDir, "config", "flow.index")
	flowPath := filepath.Join(rootDir, ".flow")
	writePoolTestIndex(t, indexPath, flowPath, []markdown.WorkspaceDocument{demoNote("Alpha", "alpha body")})

	before, releaseBefore, err := acquireIndexDB(indexPath)
	if err != nil {
		t.Fatalf("acquireIndexDB() error = %v", err)
	}
	releaseBefore()

	if err := RebuildFromWorkspaceDocuments(indexPath, flowPath, []markdown.WorkspaceDocument{
		demoNote("Beta", "beta body"),
	}, nil); err != nil {
		t.Fatalf("RebuildFromWorkspaceDocuments() after edit error = %v", err)
	}

	after, releaseAfter, err := acquireIndexDB(indexPath)
	if err != nil {
		t.Fatalf("acquireIndexDB() after rebuild error = %v", err)
	}
	releaseAfter()

	if after == before {
		t.Fatal("acquireIndexDB() reused the handle that was open on the replaced index file")
	}

	results, err := Search(indexPath, "beta", 10)
	if err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	if len(results) != 1 || results[0].Title != "Beta" {
		t.Fatalf("Search() = %+v, want the rebuilt Beta document", results)
	}
}

// TestRefreshKeepsPooledIndexHandle proves an in-place refresh keeps the pooled
// connection (so saving does not force every later read to reopen the index)
// while still making the new text visible through it.
func TestRefreshKeepsPooledIndexHandle(t *testing.T) {
	rootDir := t.TempDir()
	indexPath := filepath.Join(rootDir, "config", "flow.index")
	flowPath := filepath.Join(rootDir, ".flow")
	original := demoNote("Alpha", "alpha body")
	writePoolTestIndex(t, indexPath, flowPath, []markdown.WorkspaceDocument{original})

	before, releaseBefore, err := acquireIndexDB(indexPath)
	if err != nil {
		t.Fatalf("acquireIndexDB() error = %v", err)
	}
	releaseBefore()

	edited := demoNote("Alpha", "alpha body rewritten")
	handled, err := RefreshDocument(RefreshDocumentRequest{
		IndexPath: indexPath,
		FlowPath:  flowPath,
		Path:      original.Path,
		Document:  edited.Document,
	})
	if err != nil {
		t.Fatalf("RefreshDocument() error = %v", err)
	}
	if !handled {
		t.Fatal("RefreshDocument() declined a body-only change, want in-place refresh")
	}

	after, releaseAfter, err := acquireIndexDB(indexPath)
	if err != nil {
		t.Fatalf("acquireIndexDB() after refresh error = %v", err)
	}
	releaseAfter()

	if after != before {
		t.Fatal("acquireIndexDB() reopened the index after an in-place refresh; the handle should stay pooled")
	}

	results, err := Search(indexPath, "rewritten", 10)
	if err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	if len(results) != 1 {
		t.Fatalf("Search() = %+v, want the refreshed body to be visible", results)
	}
}
