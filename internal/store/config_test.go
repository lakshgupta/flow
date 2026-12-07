package store

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestWorkspaceConfigRoundTrip(t *testing.T) {
	s, _ := openTestStore(t)

	if _, ok, err := s.GetWorkspaceConfig(); err != nil {
		t.Fatalf("GetWorkspaceConfig() error = %v", err)
	} else if ok {
		t.Fatal("GetWorkspaceConfig() ok = true on a fresh store, want false")
	}

	want := WorkspaceConfig{
		Port:                   4317,
		Appearance:             "dark",
		PanelLeftRatio:         0.3,
		PanelRightRatio:        0.2,
		CommandTimeout:         "45m",
		GraphCanvasEnabledJSON: `{"development":true}`,
		JiraJSON:               `{"default":{"host":"https://example.atlassian.net","projects":["PROJ"]}}`,
		AhaJSON:                `{}`,
	}
	if err := s.SaveWorkspaceConfig(want); err != nil {
		t.Fatalf("SaveWorkspaceConfig() error = %v", err)
	}

	got, ok, err := s.GetWorkspaceConfig()
	if err != nil {
		t.Fatalf("GetWorkspaceConfig() error = %v", err)
	}
	if !ok {
		t.Fatal("GetWorkspaceConfig() ok = false after a save")
	}

	if got.Port != want.Port || got.Appearance != want.Appearance ||
		got.PanelLeftRatio != want.PanelLeftRatio || got.PanelRightRatio != want.PanelRightRatio ||
		got.CommandTimeout != want.CommandTimeout ||
		got.GraphCanvasEnabledJSON != want.GraphCanvasEnabledJSON ||
		got.JiraJSON != want.JiraJSON || got.AhaJSON != want.AhaJSON {
		t.Fatalf("GetWorkspaceConfig() = %+v, want %+v", got, want)
	}
	if got.UpdatedAt == "" {
		t.Fatal("GetWorkspaceConfig() UpdatedAt is empty, want a recorded timestamp")
	}

	// A second save replaces the singleton rather than adding a row.
	want.Port = 5317
	want.Appearance = "light"
	if err := s.SaveWorkspaceConfig(want); err != nil {
		t.Fatalf("SaveWorkspaceConfig(second) error = %v", err)
	}
	got, _, err = s.GetWorkspaceConfig()
	if err != nil {
		t.Fatalf("GetWorkspaceConfig() error = %v", err)
	}
	if got.Port != 5317 || got.Appearance != "light" {
		t.Fatalf("GetWorkspaceConfig() after second save = %+v, want port 5317 / light", got)
	}

	var rows int
	if err := s.DB().QueryRow(`SELECT COUNT(*) FROM workspace_config`).Scan(&rows); err != nil {
		t.Fatalf("count workspace_config: %v", err)
	}
	if rows != 1 {
		t.Fatalf("workspace_config rows = %d, want 1 (singleton)", rows)
	}
}

func TestWorkspaceConfigRejectsInvalidValues(t *testing.T) {
	s, _ := openTestStore(t)

	base := WorkspaceConfig{Port: 4317, Appearance: "system", PanelLeftRatio: 0.25, PanelRightRatio: 0.24}

	for name, mutate := range map[string]func(*WorkspaceConfig){
		"zero port":       func(c *WorkspaceConfig) { c.Port = 0 },
		"huge port":       func(c *WorkspaceConfig) { c.Port = 70000 },
		"empty appearace": func(c *WorkspaceConfig) { c.Appearance = "" },
	} {
		t.Run(name, func(t *testing.T) {
			candidate := base
			mutate(&candidate)
			if err := s.SaveWorkspaceConfig(candidate); err == nil {
				t.Fatal("SaveWorkspaceConfig() error = nil, want validation failure")
			}
		})
	}
}

func TestWorkspaceGraphDirectoryColorsReplace(t *testing.T) {
	s, _ := openTestStore(t)

	if err := s.ReplaceWorkspaceGraphDirectoryColors(map[string]string{
		"development": "rose",
		"design/20260506-001-FEAT-mermaid-diagrams": "sky",
	}); err != nil {
		t.Fatalf("ReplaceWorkspaceGraphDirectoryColors() error = %v", err)
	}

	colors, err := s.ReadWorkspaceGraphDirectoryColors()
	if err != nil {
		t.Fatalf("ReadWorkspaceGraphDirectoryColors() error = %v", err)
	}
	if len(colors) != 2 || colors["development"] != "rose" {
		t.Fatalf("colors = %v, want development=rose plus one more", colors)
	}

	// Replace is all-or-nothing: the second call drops the keys it omits.
	if err := s.ReplaceWorkspaceGraphDirectoryColors(map[string]string{"manual": "mint"}); err != nil {
		t.Fatalf("ReplaceWorkspaceGraphDirectoryColors(second) error = %v", err)
	}
	colors, err = s.ReadWorkspaceGraphDirectoryColors()
	if err != nil {
		t.Fatalf("ReadWorkspaceGraphDirectoryColors() error = %v", err)
	}
	if len(colors) != 1 || colors["manual"] != "mint" {
		t.Fatalf("colors after replace = %v, want only manual=mint", colors)
	}
}

func TestGraphLayoutPositionsAndViewportsRoundTrip(t *testing.T) {
	s, _ := openTestStore(t)

	width := 240.0
	height := 120.0
	zIndex := 3
	if err := s.WriteGraphLayoutPositions([]GraphLayoutPosition{
		{GraphPath: "development", DocumentID: "doc-a", X: 10, Y: 20, Width: &width, Height: &height, ZIndex: &zIndex},
		{GraphPath: "development", DocumentID: "doc-b", X: 30, Y: 40},
		{GraphPath: "design", DocumentID: "doc-c", X: 50, Y: 60},
	}); err != nil {
		t.Fatalf("WriteGraphLayoutPositions() error = %v", err)
	}

	positions, err := s.ReadGraphLayoutPositions("development")
	if err != nil {
		t.Fatalf("ReadGraphLayoutPositions() error = %v", err)
	}
	if len(positions) != 2 {
		t.Fatalf("positions for development = %d, want 2", len(positions))
	}
	if positions[0].DocumentID != "doc-a" || positions[0].Width == nil || *positions[0].Width != 240 {
		t.Fatalf("positions[0] = %+v, want doc-a with width 240", positions[0])
	}

	all, err := s.ReadAllGraphLayoutPositions()
	if err != nil {
		t.Fatalf("ReadAllGraphLayoutPositions() error = %v", err)
	}
	if len(all) != 3 {
		t.Fatalf("all positions = %d, want 3", len(all))
	}

	// Upsert moves an existing (graph_path, document_id) pair rather than duplicating it.
	if err := s.WriteGraphLayoutPositions([]GraphLayoutPosition{
		{GraphPath: "development", DocumentID: "doc-a", X: 99, Y: 99},
	}); err != nil {
		t.Fatalf("WriteGraphLayoutPositions(upsert) error = %v", err)
	}
	positions, err = s.ReadGraphLayoutPositions("development")
	if err != nil {
		t.Fatalf("ReadGraphLayoutPositions() error = %v", err)
	}
	if len(positions) != 2 || positions[0].X != 99 {
		t.Fatalf("positions after upsert = %+v, want 2 rows with doc-a X=99", positions)
	}

	if _, ok, err := s.ReadGraphLayoutViewport("development"); err != nil {
		t.Fatalf("ReadGraphLayoutViewport() error = %v", err)
	} else if ok {
		t.Fatal("ReadGraphLayoutViewport() ok = true before any write")
	}

	if err := s.WriteGraphLayoutViewport(GraphLayoutViewport{GraphPath: "development", X: 1, Y: 2, Zoom: 1.5}); err != nil {
		t.Fatalf("WriteGraphLayoutViewport() error = %v", err)
	}
	viewport, ok, err := s.ReadGraphLayoutViewport("development")
	if err != nil {
		t.Fatalf("ReadGraphLayoutViewport() error = %v", err)
	}
	if !ok || viewport.Zoom != 1.5 {
		t.Fatalf("viewport = %+v ok=%v, want zoom 1.5", viewport, ok)
	}

	if err := s.WriteGraphLayoutViewport(GraphLayoutViewport{GraphPath: "development", X: 5, Y: 6, Zoom: 2}); err != nil {
		t.Fatalf("WriteGraphLayoutViewport(second) error = %v", err)
	}
	viewports, err := s.ReadAllGraphLayoutViewports()
	if err != nil {
		t.Fatalf("ReadAllGraphLayoutViewports() error = %v", err)
	}
	if len(viewports) != 1 || viewports[0].Zoom != 2 {
		t.Fatalf("viewports = %+v, want one row with zoom 2", viewports)
	}
}

func TestGraphCanvasSectionsReplaceRoundTrip(t *testing.T) {
	s, _ := openTestStore(t)

	if sections, err := s.ReadGraphCanvasSections("development"); err != nil {
		t.Fatalf("ReadGraphCanvasSections() error = %v", err)
	} else if len(sections) != 0 {
		t.Fatalf("sections = %v, want none before a write", sections)
	}

	if err := s.ReplaceGraphCanvasSections("development", []GraphCanvasSection{
		{SectionID: "section-a", Title: "Alpha", NodeIDs: []string{"doc-a", "doc-b"}},
		{SectionID: "section-b", Title: "Beta", NodeIDs: []string{"doc-c"}},
	}); err != nil {
		t.Fatalf("ReplaceGraphCanvasSections() error = %v", err)
	}
	if err := s.ReplaceGraphCanvasSections("design", []GraphCanvasSection{
		{SectionID: "section-c", Title: "Gamma", NodeIDs: []string{"doc-d"}},
	}); err != nil {
		t.Fatalf("ReplaceGraphCanvasSections(design) error = %v", err)
	}

	sections, err := s.ReadGraphCanvasSections("development")
	if err != nil {
		t.Fatalf("ReadGraphCanvasSections() error = %v", err)
	}
	if len(sections) != 2 || sections[0].SectionID != "section-a" || sections[1].SectionID != "section-b" {
		t.Fatalf("sections = %+v, want section-a then section-b in insertion order", sections)
	}
	if len(sections[0].NodeIDs) != 2 || sections[0].NodeIDs[1] != "doc-b" {
		t.Fatalf("sections[0].NodeIDs = %#v, want doc-a and doc-b", sections[0].NodeIDs)
	}

	// Replacing is a full-set write: omitted sections disappear.
	if err := s.ReplaceGraphCanvasSections("development", []GraphCanvasSection{
		{SectionID: "section-b", Title: "Beta renamed", NodeIDs: []string{"doc-c", "doc-c"}},
	}); err != nil {
		t.Fatalf("ReplaceGraphCanvasSections(replace) error = %v", err)
	}
	sections, err = s.ReadGraphCanvasSections("development")
	if err != nil {
		t.Fatalf("ReadGraphCanvasSections() error = %v", err)
	}
	if len(sections) != 1 || sections[0].SectionID != "section-b" || sections[0].Title != "Beta renamed" {
		t.Fatalf("sections after replace = %+v, want only section-b renamed", sections)
	}
	if len(sections[0].NodeIDs) != 1 {
		t.Fatalf("sections[0].NodeIDs = %#v, want duplicate members collapsed", sections[0].NodeIDs)
	}

	// Other graphs keep their sections.
	designSections, err := s.ReadGraphCanvasSections("design")
	if err != nil {
		t.Fatalf("ReadGraphCanvasSections(design) error = %v", err)
	}
	if len(designSections) != 1 || designSections[0].SectionID != "section-c" {
		t.Fatalf("design sections = %+v, want section-c preserved", designSections)
	}
}

func TestGraphCanvasSectionsValidation(t *testing.T) {
	s, _ := openTestStore(t)

	if err := s.ReplaceGraphCanvasSections("", nil); err == nil {
		t.Fatal("ReplaceGraphCanvasSections(empty graph) error = nil, want validation failure")
	}
	if err := s.ReplaceGraphCanvasSections("development", []GraphCanvasSection{{SectionID: "", Title: "No id", NodeIDs: []string{"doc-a"}}}); err == nil {
		t.Fatal("ReplaceGraphCanvasSections(empty id) error = nil, want validation failure")
	}
	if err := s.ReplaceGraphCanvasSections("development", []GraphCanvasSection{{SectionID: "section-a", Title: "", NodeIDs: []string{"doc-a"}}}); err == nil {
		t.Fatal("ReplaceGraphCanvasSections(empty title) error = nil, want validation failure")
	}
	if err := s.ReplaceGraphCanvasSections("development", []GraphCanvasSection{{SectionID: "section-a", Title: "Alpha", NodeIDs: nil}}); err == nil {
		t.Fatal("ReplaceGraphCanvasSections(no members) error = nil, want validation failure")
	}
}

func TestGraphLayoutValidation(t *testing.T) {
	s, _ := openTestStore(t)

	if err := s.WriteGraphLayoutPositions([]GraphLayoutPosition{{GraphPath: "", DocumentID: "doc"}}); err == nil {
		t.Fatal("WriteGraphLayoutPositions(empty graph) error = nil, want validation failure")
	}
	if err := s.WriteGraphLayoutViewport(GraphLayoutViewport{GraphPath: "development", Zoom: 0}); err == nil {
		t.Fatal("WriteGraphLayoutViewport(zero zoom) error = nil, want validation failure")
	}
}

// TestMigrateToVersion5 covers an upgrade from a v4 database carrying the legacy
// workspace_gui_settings table: the migration adds the workspace_config
// singleton, drops the legacy table, and preserves documents and revisions.
func TestMigrateToVersion5(t *testing.T) {
	flowPath := filepath.Join(t.TempDir(), ".flow")
	path := filepath.Join(flowPath, "config", "flow.db")

	s, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}

	// Rewind the database to its v4 shape on the store's own handle: restore the
	// removed table and drop the v5 table, rebuild attachments without the v6
	// byte columns, then record only migrations 1..4.
	if _, err := s.DB().Exec(`
		CREATE TABLE workspace_gui_settings (
			singleton_key INTEGER NOT NULL PRIMARY KEY CHECK(singleton_key = 1),
			appearance TEXT NOT NULL,
			panel_left_ratio REAL NOT NULL,
			panel_right_ratio REAL NOT NULL,
			updated_at TEXT NOT NULL
		);
		INSERT INTO workspace_gui_settings (singleton_key, appearance, panel_left_ratio, panel_right_ratio, updated_at)
		VALUES (1, 'dark', 0.3, 0.2, '2026-01-01T00:00:00Z');
		DROP TABLE workspace_config;
		DROP TABLE attachments;
		CREATE TABLE attachments (
			path TEXT PRIMARY KEY,
			document_id TEXT NOT NULL,
			mime TEXT NOT NULL,
			created_at TEXT NOT NULL
		);
		CREATE INDEX attachments_document_idx ON attachments(document_id);
		DELETE FROM schema_migrations;
		INSERT INTO schema_migrations (version, applied_at) VALUES
			(1, '2026-01-01T00:00:00Z'),
			(2, '2026-01-01T00:00:00Z'),
			(3, '2026-01-01T00:00:00Z'),
			(4, '2026-01-01T00:00:00Z');
		INSERT INTO documents (id, type, feature_slug, graph, title, description_text, body_json, content_format, tags_json, created_at, updated_at, task_status, command_name, command_run)
		VALUES ('doc-1', 'note', 'demo', 'demo', 'Title', '', '[]', 'editorjs', '[]', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '', '', '');
	`); err != nil {
		t.Fatalf("rewind to v4: %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	version, err := SchemaVersionAt(path)
	if err != nil {
		t.Fatalf("SchemaVersionAt() error = %v", err)
	}
	if version != 4 {
		t.Fatalf("SchemaVersionAt() = %d, want 4 before the migration", version)
	}

	migrated, err := Open(path)
	if err != nil {
		t.Fatalf("Open() after rewind error = %v", err)
	}
	defer func() { _ = migrated.Close() }()

	if got := TargetSchemaVersion(); got != schemaVersion {
		t.Fatalf("TargetSchemaVersion() = %d, want %d", got, schemaVersion)
	}

	// The v5 singleton exists and starts empty (in-sync defaults are the caller's job).
	if _, ok, err := migrated.GetWorkspaceConfig(); err != nil {
		t.Fatalf("GetWorkspaceConfig() error = %v", err)
	} else if ok {
		t.Fatal("workspace_config has a row after migration, want an empty singleton")
	}

	// The legacy table is gone.
	var name string
	err = migrated.DB().QueryRow(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'workspace_gui_settings'`).Scan(&name)
	if err != sql.ErrNoRows {
		t.Fatalf("workspace_gui_settings still present after v5 migration: %v", err)
	}

	// Content survived the migration.
	var count int
	if err := migrated.DB().QueryRow(`SELECT COUNT(*) FROM documents WHERE id = 'doc-1'`).Scan(&count); err != nil {
		t.Fatalf("count documents: %v", err)
	}
	if count != 1 {
		t.Fatalf("documents rows = %d, want 1", count)
	}
}
