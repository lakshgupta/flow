package index

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"

	"github.com/lex/flow/internal/markdown"

	_ "modernc.org/sqlite"
)

func TestRebuildCreatesSchemaDatabase(t *testing.T) {
	t.Parallel()

	indexPath := filepath.Join(t.TempDir(), ".flow", "config", "flow.index")

	if err := rebuildFromMarkdownFixture(indexPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	database, err := sql.Open("sqlite", indexPath)
	if err != nil {
		t.Fatalf("sql.Open() error = %v", err)
	}
	defer database.Close()

	var count int
	if err := database.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'documents'`).Scan(&count); err != nil {
		t.Fatalf("QueryRow() error = %v", err)
	}

	if count != 1 {
		t.Fatalf("documents table count = %d, want 1", count)
	}

	// Configuration and layout are store state, not derived state: the index
	// projection must not carry user-state tables of its own.
	for _, table := range []string{"graph_layout_positions", "graph_layout_viewports", "workspace_gui_settings", "workspace_graph_directory_colors"} {
		if err := database.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&count); err != nil {
			t.Fatalf("QueryRow(%s) error = %v", table, err)
		}

		if count != 0 {
			t.Fatalf("%s table count = %d, want 0 (user state lives in the store)", table, count)
		}
	}
}

func TestRebuildIndexesMarkdownDocuments(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "home.md"), "# Home\n\nWorkspace landing page.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "knowledge", "architecture.md"), "---\nid: note-1\ntype: note\ngraph: wrong\ntitle: Architecture\nlinks:\n  - task-1\n---\n\nNote body\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "planning", "foundation.md"), "---\nid: task-0\ntype: task\ngraph: wrong\ntitle: Foundation\nstatus: Ready\n---\n\nFoundation body\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "execution", "parser.md"), "---\nid: task-1\ntype: task\ngraph: stale\ntitle: Build parser\nstatus: Ready\nlinks:\n  - note-1\n---\n\nTask body\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "release", "prepare.md"), "---\nid: cmd-0\ntype: command\ngraph: old\ntitle: Prepare\nname: prepare\nrun: ./prepare.sh\n---\n\nPrepare body\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "release", "build.md"), "---\nid: cmd-1\ntype: command\ngraph: release\ntitle: Build\nname: build\nlinks:\n  - note-1\nenv:\n  GOOS: linux\n  GOARCH: amd64\nrun: go build ./cmd/flow\n---\n\nCommand body\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	database, err := sql.Open("sqlite", indexPath)
	if err != nil {
		t.Fatalf("sql.Open() error = %v", err)
	}
	defer database.Close()

	assertQueryCount(t, database, `SELECT COUNT(*) FROM documents`, 6)
	assertQueryCount(t, database, `SELECT COUNT(*) FROM hard_dependencies`, 0)
	assertQueryCount(t, database, `SELECT COUNT(*) FROM soft_references`, 3)
	assertQueryCount(t, database, `SELECT COUNT(*) FROM note_links`, 0)
	assertQueryCount(t, database, `SELECT COUNT(*) FROM command_env`, 2)
	assertQueryCount(t, database, `SELECT COUNT(*) FROM command_lookup`, 2)

	var featureSlug string
	var graph string
	var body string
	if err := database.QueryRow(`SELECT feature_slug, graph, body_text FROM documents WHERE id = 'task-1'`).Scan(&featureSlug, &graph, &body); err != nil {
		t.Fatalf("QueryRow(task document) error = %v", err)
	}

	if featureSlug != "demo" {
		t.Fatalf("featureSlug = %q, want demo", featureSlug)
	}

	if graph != "demo/execution" {
		t.Fatalf("graph = %q, want demo/execution", graph)
	}

	if body != "Task body\n" {
		t.Fatalf("body = %q, want Task body\\n", body)
	}

	var shortName string
	var run string
	if err := database.QueryRow(`SELECT short_name, run FROM command_lookup WHERE document_id = 'cmd-1'`).Scan(&shortName, &run); err != nil {
		t.Fatalf("QueryRow(command lookup) error = %v", err)
	}

	if shortName != "build" || run != "go build ./cmd/flow" {
		t.Fatalf("command lookup = %q %q", shortName, run)
	}

	var homeType string
	var homeTitle string
	var homeDescription string
	var homeBody string
	if err := database.QueryRow(`SELECT type, title, description_text, body_text FROM documents WHERE id = 'home'`).Scan(&homeType, &homeTitle, &homeDescription, &homeBody); err != nil {
		t.Fatalf("QueryRow(home document) error = %v", err)
	}

	if homeType != "home" {
		t.Fatalf("homeType = %q, want home", homeType)
	}

	if homeTitle != "Home" {
		t.Fatalf("homeTitle = %q, want Home", homeTitle)
	}

	if homeDescription != "" {
		t.Fatalf("homeDescription = %q, want empty", homeDescription)
	}

	if homeBody != "# Home\n\nWorkspace landing page.\n" {
		t.Fatalf("homeBody = %q, want home markdown body", homeBody)
	}
}

func TestRebuildIndexesHomeFrontmatterDescription(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "home.md"), "---\nid: \ntype: home\ntitle: \ndescription: Workspace overview\n---\n\n# Home\n\nOverview body.\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	database, err := sql.Open("sqlite", indexPath)
	if err != nil {
		t.Fatalf("sql.Open() error = %v", err)
	}
	defer database.Close()

	var id string
	var title string
	var description string
	if err := database.QueryRow(`SELECT id, title, description_text FROM documents WHERE type = 'home'`).Scan(&id, &title, &description); err != nil {
		t.Fatalf("QueryRow(home frontmatter) error = %v", err)
	}

	if id != "home" {
		t.Fatalf("id = %q, want home", id)
	}

	if title != "Home" {
		t.Fatalf("title = %q, want Home", title)
	}

	if description != "Workspace overview" {
		t.Fatalf("description = %q, want Workspace overview", description)
	}
}

func TestRebuildBuildsGraphProjectionWithDirectAndTotalCounts(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "execution", "build.md"), "---\nid: task-1\ntype: task\ngraph: bad\ntitle: Build\nstatus: Ready\n---\n\nBuild\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "execution", "parser", "parse.md"), "---\nid: task-2\ntype: task\ngraph: bad\ntitle: Parse\nstatus: Ready\n---\n\nParse\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "execution", "parser", "release.md"), "---\nid: cmd-1\ntype: command\ngraph: bad\ntitle: Release\nname: release\nrun: ./release.sh\n---\n\nRelease\n")
	if err := os.MkdirAll(filepath.Join(flowPath, "data", "content", "empty", "nested"), 0o755); err != nil {
		t.Fatalf("MkdirAll(empty nested) error = %v", err)
	}

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	nodes, err := ReadGraphNodes(indexPath)
	if err != nil {
		t.Fatalf("ReadGraphNodes() error = %v", err)
	}

	if len(nodes) != 4 {
		t.Fatalf("len(nodes) = %d, want 4", len(nodes))
	}

	if nodes[0].GraphPath != "empty" || nodes[0].DirectCount != 0 || nodes[0].TotalCount != 0 || !nodes[0].HasChildren {
		t.Fatalf("nodes[0] (empty) = %#v", nodes[0])
	}

	if nodes[1].GraphPath != "empty/nested" || nodes[1].DirectCount != 0 || nodes[1].TotalCount != 0 || nodes[1].HasChildren {
		t.Fatalf("nodes[1] (empty/nested) = %#v", nodes[1])
	}

	if nodes[2].GraphPath != "execution" || nodes[2].DirectCount != 1 || nodes[2].TotalCount != 3 || !nodes[2].HasChildren {
		t.Fatalf("nodes[2] = %#v", nodes[2])
	}

	if nodes[3].GraphPath != "execution/parser" || nodes[3].DirectCount != 2 || nodes[3].TotalCount != 2 || nodes[3].HasChildren {
		t.Fatalf("nodes[3] = %#v", nodes[3])
	}
	if nodes[3].DisplayName != "parser" {
		t.Fatalf("nodes[3].DisplayName = %q, want parser", nodes[3].DisplayName)
	}
}

func TestRebuildAllowsCrossTypeTaskReference(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "release", "build.md"), "---\nid: cmd-1\ntype: command\ngraph: release\ntitle: Build\nname: build\nrun: go build ./cmd/flow\n---\n\nBuild\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "parser.md"), "---\nid: task-1\ntype: task\ngraph: execution\ntitle: Build parser\nstatus: Ready\nlinks:\n  - cmd-1\n---\n\nTask body\n")

	err := rebuildFromMarkdownFixture(indexPath, flowPath)
	if err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}
}

func TestRebuildRejectsDuplicateCommandShortName(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "release", "build.md"), "---\nid: cmd-1\ntype: command\ngraph: release\ntitle: Build\nname: build\nrun: go build ./cmd/flow\n---\n\nBuild\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "build.md"), "---\nid: cmd-2\ntype: command\ngraph: demo\ntitle: Build again\nname: build\nrun: go test ./...\n---\n\nBuild\n")

	err := rebuildFromMarkdownFixture(indexPath, flowPath)
	if err == nil {
		t.Fatal("rebuildFromMarkdownFixture() error = nil, want duplicate command short name validation error")
	}
}

func TestRebuildStoresBidirectionalNoteLinksOnce(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "alpha.md"), "---\nid: note-1\ntype: note\ngraph: notes\ntitle: Alpha\nlinks:\n  - note-2\n  - task-1\n---\n\nAlpha\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "beta.md"), "---\nid: note-2\ntype: note\ngraph: notes\ntitle: Beta\nlinks:\n  - note-1\n---\n\nBeta\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "task.md"), "---\nid: task-1\ntype: task\ngraph: execution\ntitle: Task\nstatus: Ready\n---\n\nTask\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	database, err := sql.Open("sqlite", indexPath)
	if err != nil {
		t.Fatalf("sql.Open() error = %v", err)
	}
	defer database.Close()

	assertQueryCount(t, database, `SELECT COUNT(*) FROM note_links`, 1)
	assertQueryCount(t, database, `SELECT COUNT(*) FROM soft_references`, 1)

	var leftNoteID string
	var rightNoteID string
	if err := database.QueryRow(`SELECT left_note_id, right_note_id FROM note_links`).Scan(&leftNoteID, &rightNoteID); err != nil {
		t.Fatalf("QueryRow(note link) error = %v", err)
	}

	if leftNoteID != "note-1" || rightNoteID != "note-2" {
		t.Fatalf("note link = %q %q, want note-1 note-2", leftNoteID, rightNoteID)
	}

	var documentID string
	var referenceID string
	if err := database.QueryRow(`SELECT document_id, reference_id FROM soft_references`).Scan(&documentID, &referenceID); err != nil {
		t.Fatalf("QueryRow(soft reference) error = %v", err)
	}

	if documentID != "note-1" || referenceID != "task-1" {
		t.Fatalf("soft reference = %q %q, want note-1 task-1", documentID, referenceID)
	}
}

// TestRebuildDropsIndexUserState pins the invariant that the derived index
// holds no user state: a rebuild replaces the file from the store projection and
// leaves no configuration, color, or layout tables behind (they live in
// flow.db).
func TestRebuildDropsIndexUserState(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "alpha.md"), "---\nid: note-1\ntype: note\ngraph: demo\ntitle: Alpha\n---\n\nAlpha\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	// Simulate an older index that still carried the user-state tables, then
	// rebuild and confirm the projection drops them rather than preserving them.
	database, err := sql.Open("sqlite", indexPath)
	if err != nil {
		t.Fatalf("sql.Open() error = %v", err)
	}
	if _, err := database.Exec(`CREATE TABLE workspace_gui_settings (
		singleton_key INTEGER NOT NULL PRIMARY KEY,
		appearance TEXT NOT NULL,
		panel_left_ratio REAL NOT NULL,
		panel_right_ratio REAL NOT NULL,
		updated_at TEXT NOT NULL
	);
	INSERT INTO workspace_gui_settings VALUES (1, 'dark', 0.3, 0.2, '2026-01-01T00:00:00Z');`); err != nil {
		_ = database.Close()
		t.Fatalf("seed legacy GUI table error = %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() after seeding error = %v", err)
	}

	projected, err := sql.Open("sqlite", indexPath)
	if err != nil {
		t.Fatalf("sql.Open() after rebuild error = %v", err)
	}
	defer func() { _ = projected.Close() }()

	var count int
	for _, table := range []string{"workspace_gui_settings", "workspace_graph_directory_colors", "graph_layout_positions", "graph_layout_viewports"} {
		if err := projected.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&count); err != nil {
			t.Fatalf("QueryRow(%s) error = %v", table, err)
		}
		if count != 0 {
			t.Fatalf("%s survives a rebuild (count = %d), want dropped", table, count)
		}
	}

	// The projection itself is still built.
	if err := projected.QueryRow(`SELECT COUNT(*) FROM documents`).Scan(&count); err != nil {
		t.Fatalf("QueryRow(documents) error = %v", err)
	}
	if count == 0 {
		t.Fatal("documents projection is empty after rebuild, want the indexed document")
	}
}

func writeMarkdownDocument(t *testing.T, path string, content string) {
	t.Helper()

	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}

	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}
}

func assertQueryCount(t *testing.T, database *sql.DB, query string, want int) {
	t.Helper()

	var got int
	if err := database.QueryRow(query).Scan(&got); err != nil {
		t.Fatalf("QueryRow(%q) error = %v", query, err)
	}

	if got != want {
		t.Fatalf("QueryRow(%q) = %d, want %d", query, got, want)
	}
}

func TestRebuildToleratesEdgeTypeCompatibilityViolations(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	// A note declaring depends-on is an edge-type error; the rebuild must still
	// succeed because the check is advisory (violations are logged, not fatal).
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "note.md"),
		"---\nid: note-a\ntype: note\ngraph: demo\ntitle: Alpha\nlinks:\n  - node: task-a\n    relationships:\n      - depends-on\n---\n\nAlpha body\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "demo", "task.md"),
		"---\nid: task-a\ntype: task\ngraph: demo\ntitle: Task\nstatus: Ready\n---\n\nTask body\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v, want edge-type violations to be non-fatal", err)
	}

	database, err := sql.Open("sqlite", indexPath)
	if err != nil {
		t.Fatalf("sql.Open() error = %v", err)
	}
	defer database.Close()

	assertQueryCount(t, database, `SELECT COUNT(*) FROM documents WHERE type != 'home'`, 2)
}

func TestRebuildSkipsLegacyEdgeFiles(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "proj", "note-a.md"),
		"---\nid: note-a\ntype: note\ngraph: proj\ntitle: Alpha\n---\n\nAlpha body\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "proj", "note-b.md"),
		"---\nid: note-b\ntype: note\ngraph: proj\ntitle: Beta\n---\n\nBeta body\n")
	// Legacy edge file: should be silently skipped.
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "proj", "note-a--note-b.md"),
		"---\nid: edge-1\ntype: edge\ngraph: proj\nfrom: note-a\nto: note-b\nlabel: enables\n---\n\nEdge description.\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	database, err := sql.Open("sqlite", indexPath)
	if err != nil {
		t.Fatalf("sql.Open() error = %v", err)
	}
	defer database.Close()

	// Only the two notes should be indexed; the legacy edge file is skipped.
	assertQueryCount(t, database, `SELECT COUNT(*) FROM documents WHERE type != 'home'`, 2)
	assertQueryCount(t, database, `SELECT COUNT(*) FROM edges`, 0)

	nodes, err := ReadGraphNodes(indexPath)
	if err != nil {
		t.Fatalf("ReadGraphNodes() error = %v", err)
	}
	if len(nodes) != 1 {
		t.Fatalf("len(nodes) = %d, want 1", len(nodes))
	}
	if nodes[0].DirectCount != 2 {
		t.Fatalf("nodes[0].DirectCount = %d, want 2", nodes[0].DirectCount)
	}
}

// Declared frontmatter links are projected into the derived edges table: one row
// per (document, target) with the source graph, the relationship list in
// `label`, and the link context in `body`. The projection is a pure function of
// the documents, so a second rebuild must leave identical rows.
func TestRebuildProjectsDeclaredLinksAsEdges(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "proj", "task-a.md"),
		"---\nid: task-a\ntype: task\ngraph: proj\ntitle: Task A\nstatus: Ready\nlinks:\n  - {node: task-b, context: needs the parser, relationships: [depends-on]}\n  - {node: note-c, context: records the decision, relationships: [relates-to, maps-to]}\n---\n\nA body.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "proj", "task-b.md"),
		"---\nid: task-b\ntype: task\ngraph: proj\ntitle: Task B\nstatus: Ready\n---\n\nB body.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "proj", "note-c.md"),
		"---\nid: note-c\ntype: note\ngraph: proj\ntitle: Note C\n---\n\nC body.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "proj", "note-d.md"),
		"---\nid: note-d\ntype: note\ngraph: proj\ntitle: Note D\n---\n\nD body.\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	edges, err := ReadEdgesByEndpoint(indexPath, "task-a")
	if err != nil {
		t.Fatalf("ReadEdgesByEndpoint() error = %v", err)
	}
	want := []EdgeRow{
		{
			ID:     "link:task-a:note-c",
			Graph:  "proj",
			FromID: "task-a",
			ToID:   "note-c",
			Label:  "relates-to, maps-to",
			Body:   "records the decision",
			Path:   "data/content/proj/task-a.md#note-c",
		},
		{
			ID:     "link:task-a:task-b",
			Graph:  "proj",
			FromID: "task-a",
			ToID:   "task-b",
			Label:  "depends-on",
			Body:   "needs the parser",
			Path:   "data/content/proj/task-a.md#task-b",
		},
	}
	if len(edges) != len(want) {
		t.Fatalf("len(edges) = %d, want %d (%#v)", len(edges), len(want), edges)
	}
	for index, expected := range want {
		if edges[index] != expected {
			t.Errorf("edges[%d] = %#v, want %#v", index, edges[index], expected)
		}
	}

	// A document that neither declares nor receives links contributes no rows,
	// so the table stays a projection of declared links rather than of every
	// document.
	if none, err := ReadEdgesByEndpoint(indexPath, "note-d"); err != nil {
		t.Fatalf("ReadEdgesByEndpoint(note-d) error = %v", err)
	} else if len(none) != 0 {
		t.Errorf("note-d edges = %#v, want none", none)
	}

	// Idempotency: rebuilding from the same documents must not duplicate rows.
	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("second rebuildFromMarkdownFixture() error = %v", err)
	}
	again, err := ReadEdgesByEndpoint(indexPath, "task-a")
	if err != nil {
		t.Fatalf("ReadEdgesByEndpoint() after rebuild error = %v", err)
	}
	if len(again) != len(want) {
		t.Fatalf("len(edges) after second rebuild = %d, want %d", len(again), len(want))
	}
	for index, expected := range want {
		if again[index] != expected {
			t.Errorf("edges[%d] after second rebuild = %#v, want %#v", index, again[index], expected)
		}
	}
}

// A deliberately incompatible relationship must surface in the persisted
// violation projection, so `flow graph validate` cannot pass vacuously just
// because no edges exist.
func TestRebuildReportsEdgeTypeViolationForIncompatibleRelationship(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	// A note cannot declare an execution dependency on a task.
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "proj", "note-a.md"),
		"---\nid: note-a\ntype: note\ngraph: proj\ntitle: Note A\nlinks:\n  - {node: task-a, relationships: [depends-on]}\n---\n\nA body.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "proj", "task-a.md"),
		"---\nid: task-a\ntype: task\ngraph: proj\ntitle: Task A\nstatus: Ready\n---\n\nTask body.\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	violations, err := ReadGraphEdgeViolations(indexPath)
	if err != nil {
		t.Fatalf("ReadGraphEdgeViolations() error = %v", err)
	}
	if len(violations) != 1 {
		t.Fatalf("len(violations) = %d, want 1 (%#v)", len(violations), violations)
	}
	violation := violations[0]
	if violation.FromID != "note-a" || violation.ToID != "task-a" {
		t.Errorf("violation endpoints = %s -> %s, want note-a -> task-a", violation.FromID, violation.ToID)
	}
	if violation.Relationship != "depends-on" {
		t.Errorf("violation.Relationship = %q, want depends-on", violation.Relationship)
	}
	if violation.Severity != markdown.EdgeTypeSeverityError {
		t.Errorf("violation.Severity = %q, want %q", violation.Severity, markdown.EdgeTypeSeverityError)
	}
}

func TestRebuildIndexesInlineReferences(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "proj", "note-a.md"),
		"---\nid: note-a\ntype: note\ngraph: proj\ntitle: Alpha\n---\n\nAlpha body references [[proj > Beta]] for follow-up.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "proj", "note-b.md"),
		"---\nid: note-b\ntype: note\ngraph: proj\ntitle: Beta\n---\n\nBeta body\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	database, err := sql.Open("sqlite", indexPath)
	if err != nil {
		t.Fatalf("sql.Open() error = %v", err)
	}
	defer database.Close()

	assertQueryCount(t, database, `SELECT COUNT(*) FROM note_links`, 0)
	assertQueryCount(t, database, `SELECT COUNT(*) FROM soft_references`, 1)
}

func TestRebuildIndexesMalformedDocumentAsParseFailure(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "proj", "valid.md"),
		"---\nid: task-1\ntype: task\ngraph: proj\ntitle: Valid\nstatus: Ready\n---\n\nValid body\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "proj", "broken.md"),
		"---\nid: task-2\ntype: task\ngraph: proj\ntitle: Broken\nlinks:\n  - node: task-1\n    context: broken: yaml\n---\n\nBroken body\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	database, err := sql.Open("sqlite", indexPath)
	if err != nil {
		t.Fatalf("sql.Open() error = %v", err)
	}
	defer database.Close()

	assertQueryCount(t, database, `SELECT COUNT(*) FROM documents WHERE type != 'home'`, 1)
	assertQueryCount(t, database, `SELECT COUNT(*) FROM parse_failures`, 1)

	nodes, err := ReadGraphNodes(indexPath)
	if err != nil {
		t.Fatalf("ReadGraphNodes() error = %v", err)
	}
	if len(nodes) != 1 {
		t.Fatalf("len(nodes) = %d, want 1", len(nodes))
	}
	if nodes[0].DirectCount != 2 || nodes[0].TotalCount != 2 {
		t.Fatalf("nodes[0] = %#v, want malformed file included in projection counts", nodes[0])
	}

	parseFailure, found, err := ReadDocumentParseFailure(indexPath, "task-2")
	if err != nil {
		t.Fatalf("ReadDocumentParseFailure() error = %v", err)
	}
	if !found {
		t.Fatal("ReadDocumentParseFailure() found = false, want true")
	}
	if parseFailure.Path != "data/content/proj/broken.md" {
		t.Fatalf("parseFailure.Path = %q, want malformed document path", parseFailure.Path)
	}
}
