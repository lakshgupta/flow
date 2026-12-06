package index

import (
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"

	"github.com/lex/flow/internal/searchquery"
)

// withMarkdownProjector registers an index-only store projector for a test.
// Real binaries register the store-backed projector from internal/core; tests
// that exercise the implicit-rebuild path register this file-based stand-in so
// the projector seam is covered without the store package (which would import
// a cycle). Tests using it must not call t.Parallel(): the projector is global
// state, and Go runs non-parallel tests before the parallel batch.
func withMarkdownProjector(t *testing.T, flowPath string) {
	t.Helper()
	SetStoreProjector(func(indexPath string, _ string) error {
		return rebuildFromMarkdownFixture(indexPath, flowPath)
	})
	t.Cleanup(func() { SetStoreProjector(nil) })
}

func TestSearchFindsIndexedDocuments(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "home.md"), "---\ntype: home\ntitle: Home\ndescription: Build dashboard\n---\n\nWelcome home.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "architecture.md"), "---\nid: note-1\ntype: note\ngraph: notes\ntitle: Architecture\ndescription: Build pipeline overview\n---\n\nBuild pipeline design and release notes.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "release", "build.md"), "---\nid: cmd-1\ntype: command\ngraph: release\ntitle: Build release\nname: build\nrun: go build ./cmd/flow\n---\n\nBuild the release binary.\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	results, err := Search(indexPath, "build", 10)
	if err != nil {
		t.Fatalf("Search() error = %v", err)
	}

	if len(results) != 3 {
		t.Fatalf("len(results) = %d, want 3", len(results))
	}

	if results[0].ID != "cmd-1" {
		t.Fatalf("results[0].ID = %q, want cmd-1", results[0].ID)
	}

	// Relevance ranks a title match above a description match and a description
	// match above body-only matches.
	if results[1].ID != "note-1" {
		t.Fatalf("results[1].ID = %q, want note-1", results[1].ID)
	}

	if results[2].ID != "home" {
		t.Fatalf("results[2].ID = %q, want home", results[2].ID)
	}

	if results[2].Type != "home" {
		t.Fatalf("results[2].Type = %q, want home", results[2].Type)
	}

	if results[2].Description != "Build dashboard" {
		t.Fatalf("results[2].Description = %q, want Build dashboard", results[2].Description)
	}

	if results[0].Snippet == "" {
		t.Fatal("results[0].Snippet = empty, want non-empty snippet")
	}
}

func TestSearchMatchesDescriptionWithoutBodyHit(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "plan.md"), "---\nid: note-1\ntype: note\ngraph: demo\ntitle: Planning\ndescription: Parser migration checklist\n---\n\nGeneral notes only.\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	results, err := Search(indexPath, "checklist", 10)
	if err != nil {
		t.Fatalf("Search() error = %v", err)
	}

	if len(results) != 1 {
		t.Fatalf("len(results) = %d, want 1", len(results))
	}

	if results[0].ID != "note-1" {
		t.Fatalf("results[0].ID = %q, want note-1", results[0].ID)
	}

	if results[0].Description != "Parser migration checklist" {
		t.Fatalf("results[0].Description = %q, want Parser migration checklist", results[0].Description)
	}
}

func TestSearchRejectsEmptyQuery(t *testing.T) {
	t.Parallel()

	_, err := Search(filepath.Join(t.TempDir(), "flow.index"), "   ", 5)
	if err == nil {
		t.Fatal("Search() error = nil, want empty query error")
	}
}

func TestSearchWorkspaceRebuildsMissingIndex(t *testing.T) {
	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")
	withMarkdownProjector(t, flowPath)

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "architecture.md"), "---\nid: note-1\ntype: note\ngraph: notes\ntitle: Architecture\n---\n\nBuild architecture notes.\n")

	results, err := SearchWorkspace(indexPath, flowPath, "build", 10)
	if err != nil {
		t.Fatalf("SearchWorkspace() error = %v", err)
	}

	if len(results) != 1 || results[0].ID != "note-1" {
		t.Fatalf("results = %#v, want note-1", results)
	}

	if _, err := os.Stat(indexPath); err != nil {
		t.Fatalf("Stat(indexPath) error = %v", err)
	}
}

// TestSearchWorkspaceRefusesMarkdownRebuildWithoutProjector pins the normal-path
// guarantee: with no store projector registered, a missing derived index is an
// error rather than a Markdown file scan.
func TestSearchWorkspaceRefusesMarkdownRebuildWithoutProjector(t *testing.T) {
	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "architecture.md"), "---\nid: note-1\ntype: note\ngraph: notes\ntitle: Architecture\n---\n\nBuild architecture notes.\n")

	_, err := SearchWorkspace(indexPath, flowPath, "build", 10)
	if err == nil || !strings.Contains(err.Error(), "no store projector") {
		t.Fatalf("SearchWorkspace() error = %v, want refusal to rebuild from markdown", err)
	}
	if _, statErr := os.Stat(indexPath); !os.IsNotExist(statErr) {
		t.Fatalf("Stat(indexPath) error = %v, want the index to be left unbuilt from files", statErr)
	}
}

func TestSearchWithFiltersMatchesCombinedFields(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "notes", "parser-architecture.md"), "---\nid: note-1\ntype: note\ngraph: notes\ntitle: Parser Architecture\ndescription: Backend parsing design\ntags:\n  - infra\n  - parser\n---\n\nTokenizer internals and parsing details.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "notes", "ui-notes.md"), "---\nid: note-2\ntype: note\ngraph: notes\ntitle: UI Notes\ndescription: Frontend rendering details\ntags:\n  - frontend\n---\n\nLayout and spacing notes.\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	results, err := SearchWithFilters(indexPath, SearchFilters{Tag: "infra", Title: "parser"}, 10)
	if err != nil {
		t.Fatalf("SearchWithFilters() error = %v", err)
	}

	if len(results) != 1 || results[0].ID != "note-1" {
		t.Fatalf("results = %#v, want note-1", results)
	}

	contentResults, err := SearchWithFilters(indexPath, SearchFilters{Content: "tokenizer"}, 10)
	if err != nil {
		t.Fatalf("SearchWithFilters(content) error = %v", err)
	}

	if len(contentResults) != 1 || contentResults[0].ID != "note-1" {
		t.Fatalf("contentResults = %#v, want note-1", contentResults)
	}
}

// TestEnsureIndexExistsConcurrentRebuildIsSerialised verifies that multiple goroutines
// calling ensureIndexExists simultaneously (as happens when the frontend fires
// /api/workspace and /api/graphs in parallel on startup) do not race on writing
// the temporary index file and always produce a fully-populated result.
func TestEnsureIndexExistsConcurrentRebuildIsSerialised(t *testing.T) {
	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")
	withMarkdownProjector(t, flowPath)

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "notes", "node.md"),
		"---\nid: note-1\ntype: note\ngraph: notes\ntitle: Architecture\n---\n\nContent.\n")

	const goroutines = 8
	errs := make([]error, goroutines)
	var wg sync.WaitGroup
	wg.Add(goroutines)
	for i := range goroutines {
		go func(idx int) {
			defer wg.Done()
			errs[idx] = ensureIndexExists(indexPath, flowPath)
		}(i)
	}
	wg.Wait()

	for i, err := range errs {
		if err != nil {
			t.Fatalf("goroutine %d: ensureIndexExists() error = %v", i, err)
		}
	}

	// The index must be present and fully populated after concurrent rebuilds.
	nodes, err := ReadGraphNodes(indexPath)
	if err != nil {
		t.Fatalf("ReadGraphNodes() error = %v", err)
	}
	if len(nodes) == 0 {
		t.Fatal("ReadGraphNodes() = empty, want at least one node after concurrent ensureIndexExists")
	}

	files, err := ReadGraphTreeFiles(indexPath)
	if err != nil {
		t.Fatalf("ReadGraphTreeFiles() error = %v", err)
	}
	if len(files) == 0 {
		t.Fatal("ReadGraphTreeFiles() = empty, want at least one file after concurrent ensureIndexExists")
	}
}

// TestConcurrentWriteAndReadDoNotDeadlock reproduces the startup race between a
// derived-index rebuild and a concurrent read (for example /api/graphs reading
// graph nodes via ReadGraphNodesWorkspace while another request projects the
// index).
//
// Without busy_timeout on every sql.Open call, the writer holds a SQLite lock
// and the reader receives SQLITE_BUSY immediately. handleGraphTree swallows the
// error and returns an empty tree, causing the content tree to appear empty on
// startup. With busy_timeout=5000 the reader waits and both operations succeed.
func TestConcurrentWriteAndReadDoNotDeadlock(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "notes", "node.md"),
		"---\nid: note-1\ntype: note\ngraph: notes\ntitle: Test Note\n---\n\nBody.\n")

	// Build the index first, mirroring the NewMux pre-warm.
	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	const iterations = 20
	errs := make([]error, iterations*2)
	var wg sync.WaitGroup
	wg.Add(iterations * 2)

	for i := range iterations {
		// Writer: reproject the derived index from the store.
		go func(idx int) {
			defer wg.Done()
			errs[idx] = rebuildFromMarkdownFixture(indexPath, flowPath)
		}(i)

		// Reader: simulate /api/graphs reading graph nodes.
		go func(idx int) {
			defer wg.Done()
			nodes, err := ReadGraphNodesWorkspace(indexPath, flowPath)
			if err != nil {
				errs[iterations+idx] = err
				return
			}
			if len(nodes) == 0 {
				t.Errorf("iteration %d: ReadGraphNodesWorkspace returned empty nodes under concurrent write", idx)
			}
		}(i)
	}

	wg.Wait()

	for i, err := range errs {
		if err != nil {
			t.Fatalf("operation %d: unexpected error = %v", i, err)
		}
	}
}

func TestSearchQuerySyntaxSupportsFieldsAndOperators(t *testing.T) {
	t.Parallel()

	indexPath := writeQuerySyntaxFixture(t)

	testCases := []struct {
		name  string
		query string
		want  []string
	}{
		{name: "title and exclusion", query: "title:parser AND -label:archive", want: []string{"note-1"}},
		{name: "phrase", query: `"tokenizer internals"`, want: []string{"note-1"}},
		{name: "label exact match", query: "label:infra", want: []string{"note-1"}},
		{name: "keyword field", query: "type:note AND title:ui", want: []string{"note-2"}},
		{name: "wildcard", query: "title:pars*", want: []string{"note-1", "note-3"}},
		{name: "exists", query: "_exists_:description", want: []string{"note-1", "note-2", "note-3"}},
		{name: "grouped values", query: "title:(ui OR archive)", want: []string{"note-2", "note-3"}},
		{name: "exclusion only", query: "-label:archive", want: []string{"note-1", "note-2"}},
		{name: "inclusive date range", query: "created:[2026-09-01 TO 2026-09-30]", want: []string{"note-1", "note-2"}},
		{name: "open date range", query: "created:{2026-08-15 TO *}", want: []string{"note-1", "note-2"}},
		{name: "no matches", query: "status:Ready", want: nil},
	}

	for _, testCase := range testCases {
		testCase := testCase
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()

			results, err := Search(indexPath, testCase.query, 10)
			if err != nil {
				t.Fatalf("Search(%q) error = %v", testCase.query, err)
			}
			assertResultIDs(t, results, testCase.want)
		})
	}
}

func TestSearchQueryRanksTitleAboveBody(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "notes", "title.md"),
		"---\nid: note-title\ntype: note\ngraph: notes\ntitle: Parser Notes\n---\n\nGeneral text.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "notes", "body.md"),
		"---\nid: note-body\ntype: note\ngraph: notes\ntitle: Other Notes\n---\n\nParser details inside the body.\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	results, err := Search(indexPath, "parser", 10)
	if err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	if len(results) != 2 {
		t.Fatalf("len(results) = %d, want 2", len(results))
	}
	if results[0].ID != "note-title" {
		t.Fatalf("results[0].ID = %q, want the title match first", results[0].ID)
	}
}

func TestSearchFiltersConstrainBeforeLimit(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "alpha", "zeta.md"),
		"---\nid: alpha-zeta\ntype: note\ngraph: alpha\ntitle: Zeta\n---\n\nShared keyword.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "beta", "first.md"),
		"---\nid: beta-first\ntype: note\ngraph: beta\ntitle: Alpha First\n---\n\nShared keyword.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "beta", "second.md"),
		"---\nid: beta-second\ntype: note\ngraph: beta\ntitle: Alpha Second\n---\n\nShared keyword.\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	results, err := SearchWithFilters(indexPath, SearchFilters{Any: "shared", Graph: "alpha"}, 1)
	if err != nil {
		t.Fatalf("SearchWithFilters() error = %v", err)
	}
	assertResultIDs(t, results, []string{"alpha-zeta"})

	graphOnly, err := SearchWithFilters(indexPath, SearchFilters{Graph: "beta"}, 10)
	if err != nil {
		t.Fatalf("SearchWithFilters(graph only) error = %v", err)
	}
	assertResultIDs(t, graphOnly, []string{"beta-first", "beta-second"})
}

func TestLegacyFiltersCombineWithQuerySyntax(t *testing.T) {
	t.Parallel()

	indexPath := writeQuerySyntaxFixture(t)

	results, err := SearchWithFilters(indexPath, SearchFilters{Any: "title:parser", Tag: "infra"}, 10)
	if err != nil {
		t.Fatalf("SearchWithFilters() error = %v", err)
	}
	assertResultIDs(t, results, []string{"note-1"})
}

func TestSearchQuerySyntaxErrorsAreReported(t *testing.T) {
	t.Parallel()

	indexPath := writeQuerySyntaxFixture(t)

	_, err := Search(indexPath, "title:(parser", 10)
	var syntaxErr *searchquery.SyntaxError
	if !errors.As(err, &syntaxErr) {
		t.Fatalf("Search() error = %v, want *searchquery.SyntaxError", err)
	}
	if syntaxErr.Position == 0 || !strings.Contains(syntaxErr.Error(), "missing closing parenthesis") {
		t.Fatalf("Search() error = %v, want a positioned missing-parenthesis error", err)
	}
}

func writeQuerySyntaxFixture(t *testing.T) string {
	t.Helper()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "notes", "parser.md"),
		"---\nid: note-1\ntype: note\ngraph: notes\ntitle: Parser Architecture\ndescription: Backend parsing design\ntags:\n  - infra\n  - parser\ncreatedAt: 2026-09-02T10:00:00Z\n---\n\nTokenizer internals and parsing details.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "notes", "ui.md"),
		"---\nid: note-2\ntype: note\ngraph: notes\ntitle: UI Notes\ndescription: Frontend rendering details\ntags:\n  - frontend\ncreatedAt: 2026-09-10T10:00:00Z\n---\n\nLayout and spacing notes.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "notes", "archive.md"),
		"---\nid: note-3\ntype: note\ngraph: notes\ntitle: Parser Archive\ndescription: Old parser notes\ntags:\n  - archive\ncreatedAt: 2026-08-01T10:00:00Z\n---\n\nLegacy tokenizer notes.\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	return indexPath
}

func assertResultIDs(t *testing.T, results []SearchResult, want []string) {
	t.Helper()

	got := make([]string, 0, len(results))
	for _, result := range results {
		got = append(got, result.ID)
	}
	sort.Strings(got)

	expected := append([]string(nil), want...)
	sort.Strings(expected)

	if strings.Join(got, ",") != strings.Join(expected, ",") {
		t.Fatalf("result IDs = %v, want %v", got, expected)
	}
}
