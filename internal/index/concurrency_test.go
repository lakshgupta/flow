package index

import (
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/lex/flow/internal/markdown"
	_ "modernc.org/sqlite"
)

// TestConcurrentRebuildsLeaveACompleteIndex proves derived-index rebuilds are
// serialized. The store write path rebuilds the projection after every save, so
// two overlapping saves used to run two rebuilds that shared one temporary
// index file — one could rename a half-written database into place, leaving the
// index without tables like parse_failures.
func TestConcurrentRebuildsLeaveACompleteIndex(t *testing.T) {
	configDir := filepath.Join(t.TempDir(), ".flow", "config")
	indexPath := filepath.Join(configDir, "flow.index")

	documents := []markdown.WorkspaceDocument{{
		Path: "data/content/demo/notes/alpha.md",
		Document: markdown.NoteDocument{
			Metadata: markdown.NoteMetadata{
				CommonFields: markdown.CommonFields{
					ID:    "demo/notes/alpha",
					Type:  markdown.NoteType,
					Graph: "demo/notes",
					Title: "Alpha",
				},
			},
			Body: "Alpha body\n",
		},
	}}

	const rebuilds = 8
	start := make(chan struct{})
	errors := make([]error, rebuilds)
	var group sync.WaitGroup
	for index := range rebuilds {
		group.Add(1)
		go func(index int) {
			defer group.Done()
			<-start
			errors[index] = RebuildFromWorkspaceDocuments(indexPath, "/tmp/demo-workspace", documents, nil)
		}(index)
	}
	close(start)
	group.Wait()

	for index, err := range errors {
		if err != nil {
			t.Fatalf("concurrent rebuild %d error = %v", index, err)
		}
	}

	database, err := sql.Open("sqlite", indexPath)
	if err != nil {
		t.Fatalf("sql.Open() error = %v", err)
	}
	defer database.Close()

	for _, table := range []string{"documents", "parse_failures", "graph_nodes"} {
		assertQueryCount(t, database,
			"SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = '"+table+"'", 1)
	}
	assertQueryCount(t, database, `SELECT COUNT(*) FROM documents`, len(documents))

	entries, err := os.ReadDir(configDir)
	if err != nil {
		t.Fatalf("ReadDir() error = %v", err)
	}
	for _, entry := range entries {
		if strings.Contains(entry.Name(), ".tmp") {
			t.Fatalf("temporary index file left behind: %s", entry.Name())
		}
	}
}
