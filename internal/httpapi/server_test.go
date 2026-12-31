package httpapi

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/lex/flow/internal/config"
	"github.com/lex/flow/internal/core"
	"github.com/lex/flow/internal/graph"
	"github.com/lex/flow/internal/index"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
	"github.com/lex/flow/internal/workspace"
)

type repeatingReader struct{}

func (repeatingReader) Read(p []byte) (int, error) {
	for index := range p {
		p[index] = ' '
	}
	return len(p), nil
}

func (repeatingReader) Close() error { return nil }

func TestDecodeJSONRequestRejectsOversizedBody(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/api/documents", nil)
	request.Body = repeatingReader{}
	var payload createDocumentRequest
	err := decodeJSONRequest(request, &payload)
	if err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("decodeJSONRequest() error = %v, want request body too large", err)
	}
}

func TestNewMuxServesWorkspaceAndReadQueryAPIs(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	stopCalled := false
	handler, err := NewMux(Options{
		Root: root,
		Stop: func() error {
			stopCalled = true
			return nil
		},
	})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	workspaceResponse := performJSONRequest[workspaceResponse](t, handler, http.MethodGet, "/api/workspace")
	if workspaceResponse.WorkspacePath != root.WorkspacePath {
		t.Fatalf("workspaceResponse.WorkspacePath = %q, want %q", workspaceResponse.WorkspacePath, root.WorkspacePath)
	}
	if workspaceResponse.GUIPort != 4812 {
		t.Fatalf("workspaceResponse.GUIPort = %d, want 4812", workspaceResponse.GUIPort)
	}
	if workspaceResponse.HomePath != "data/home.md" {
		t.Fatalf("workspaceResponse.HomePath = %q, want data/home.md", workspaceResponse.HomePath)
	}
	if workspaceResponse.AppVersion == "" {
		t.Fatal("workspaceResponse.AppVersion = empty, want non-empty")
	}
	if workspaceResponse.LicenseText != "Apache License 2.0" {
		t.Fatalf("workspaceResponse.LicenseText = %q, want Apache License 2.0", workspaceResponse.LicenseText)
	}
	if workspaceResponse.CopyrightText == "" {
		t.Fatal("workspaceResponse.CopyrightText = empty, want non-empty")
	}

	graphCanvas := performJSONRequest[graph.GraphCanvasView](t, handler, http.MethodGet, "/api/graph-canvas?graph=release")
	if graphCanvas.SelectedGraph != "release" {
		t.Fatalf("graphCanvas.SelectedGraph = %q, want release", graphCanvas.SelectedGraph)
	}
	if len(graphCanvas.Nodes) != 1 || graphCanvas.Nodes[0].ID != "cmd-1" {
		t.Fatalf("graphCanvas.Nodes = %#v, want release command node", graphCanvas.Nodes)
	}

	layoutUpdate := performJSONRequestWithBody[graphLayoutResponse](t, handler, http.MethodPut, "/api/graph-layout", map[string]any{
		"graph": "release",
		"positions": []map[string]any{{
			"documentId": "cmd-1",
			"x":          512,
			"y":          224,
			"width":      420,
			"height":     260,
			"zIndex":     5,
		}},
	})
	if layoutUpdate.Graph != "release" || len(layoutUpdate.Positions) != 1 {
		t.Fatalf("layoutUpdate = %#v, want release update payload", layoutUpdate)
	}
	if layoutUpdate.Positions[0].Width == nil || *layoutUpdate.Positions[0].Width != 420 {
		t.Fatalf("layoutUpdate.Positions[0].Width = %#v, want 420", layoutUpdate.Positions[0].Width)
	}
	if layoutUpdate.Positions[0].Height == nil || *layoutUpdate.Positions[0].Height != 260 {
		t.Fatalf("layoutUpdate.Positions[0].Height = %#v, want 260", layoutUpdate.Positions[0].Height)
	}
	if layoutUpdate.Positions[0].ZIndex == nil || *layoutUpdate.Positions[0].ZIndex != 5 {
		t.Fatalf("layoutUpdate.Positions[0].ZIndex = %#v, want 5", layoutUpdate.Positions[0].ZIndex)
	}
	graphCanvas = performJSONRequest[graph.GraphCanvasView](t, handler, http.MethodGet, "/api/graph-canvas?graph=release")
	if !graphCanvas.Nodes[0].PositionPersisted || graphCanvas.Nodes[0].Position.X != 512 || graphCanvas.Nodes[0].Position.Y != 224 {
		t.Fatalf("graphCanvas.Nodes[0] = %#v, want persisted release layout", graphCanvas.Nodes[0])
	}
	if graphCanvas.Nodes[0].Width != 420 || graphCanvas.Nodes[0].Height != 260 || graphCanvas.Nodes[0].ZIndex != 5 {
		t.Fatalf("graphCanvas.Nodes[0] layout = %#v, want width=420 height=260 zIndex=5", graphCanvas.Nodes[0])
	}

	document := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/note-1")
	if document.ID != "note-1" {
		t.Fatalf("document.ID = %q, want note-1", document.ID)
	}
	if len(document.RelatedNoteIDs) != 1 || document.RelatedNoteIDs[0] != "note-2" {
		t.Fatalf("document.RelatedNoteIDs = %#v, want [note-2]", document.RelatedNoteIDs)
	}
	if len(document.InlineReferences) != 1 || document.InlineReferences[0].TargetID != "task-1" || document.InlineReferences[0].TargetTitle != "Parser" {
		t.Fatalf("document.InlineReferences = %#v, want parser inline reference", document.InlineReferences)
	}

	results := performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?q=parser")
	if len(results) != 1 || results[0].ID != "task-1" {
		t.Fatalf("search results = %#v, want task-1 match", results)
	}

	referenceTargets := performJSONRequest[[]referenceTargetResponse](t, handler, http.MethodGet, "/api/reference-targets?q=parser&graph=notes")
	if len(referenceTargets) != 1 || referenceTargets[0].ID != "task-1" || referenceTargets[0].Breadcrumb != "execution > Parser" {
		t.Fatalf("referenceTargets = %#v, want parser lookup result", referenceTargets)
	}

	stopResponse := performJSONRequest[map[string]bool](t, handler, http.MethodPost, "/api/gui/stop")
	if !stopCalled {
		t.Fatal("stop callback was not called")
	}
	if !stopResponse["stopping"] {
		t.Fatalf("stopResponse = %#v, want stopping=true", stopResponse)
	}
}

func TestNewMuxServesHomeAndGraphTreeAPIs(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	workspaceResponse := performJSONRequest[workspaceResponse](t, handler, http.MethodGet, "/api/workspace")
	if workspaceResponse.PanelWidths.LeftRatio != 0.31 || workspaceResponse.PanelWidths.RightRatio != 0.22 {
		t.Fatalf("workspaceResponse.PanelWidths = %#v, want 0.31/0.22", workspaceResponse.PanelWidths)
	}

	home := performJSONRequest[HomeResponse](t, handler, http.MethodGet, "/api/home")
	if home.ID != "home" || home.Type != "home" || home.Path != "data/home.md" {
		t.Fatalf("home = %#v", home)
	}
	if home.Body != "# Home\n" {
		t.Fatalf("home.Body = %q, want default home body", home.Body)
	}
	if home.Description != "" {
		t.Fatalf("home.Description = %q, want empty", home.Description)
	}

	graphTree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	if graphTree.Home.Path != "data/home.md" {
		t.Fatalf("graphTree.Home = %#v", graphTree.Home)
	}
	if len(graphTree.Graphs) != 2 {
		t.Fatalf("len(graphTree.Graphs) = %d, want 2", len(graphTree.Graphs))
	}

	if graphTree.Graphs[0].GraphPath != "execution" || graphTree.Graphs[0].DirectCount != 1 || graphTree.Graphs[0].TotalCount != 2 || !graphTree.Graphs[0].HasChildren {
		t.Fatalf("graphTree.Graphs[0] = %#v", graphTree.Graphs[0])
	}
	if graphTree.Graphs[0].CountLabel != "1 direct / 2 total" {
		t.Fatalf("graphTree.Graphs[0].CountLabel = %q", graphTree.Graphs[0].CountLabel)
	}
	if len(graphTree.Graphs[0].Files) != 1 || graphTree.Graphs[0].Files[0].ID != "task-1" || graphTree.Graphs[0].Files[0].FileName != "build.md" {
		t.Fatalf("graphTree.Graphs[0].Files = %#v, want execution/build.md task", graphTree.Graphs[0].Files)
	}

	if graphTree.Graphs[1].GraphPath != "execution/parser" || graphTree.Graphs[1].DirectCount != 1 || graphTree.Graphs[1].TotalCount != 1 || graphTree.Graphs[1].HasChildren {
		t.Fatalf("graphTree.Graphs[1] = %#v", graphTree.Graphs[1])
	}
	if len(graphTree.Graphs[1].Files) != 1 || graphTree.Graphs[1].Files[0].ID != "cmd-1" || graphTree.Graphs[1].Files[0].FileName != "parse.md" {
		t.Fatalf("graphTree.Graphs[1].Files = %#v, want execution/parser/parse.md command", graphTree.Graphs[1].Files)
	}

	results := performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?q=home")
	if len(results) != 1 {
		t.Fatalf("len(results) = %d, want 1", len(results))
	}
	if results[0].ID != "home" || results[0].Type != "home" {
		t.Fatalf("results[0] = %#v, want home search result", results[0])
	}
	if results[0].Description != "" {
		t.Fatalf("results[0].Description = %q, want empty", results[0].Description)
	}

	document := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/task-1")
	if document.Description != "Build graph task" {
		t.Fatalf("document.Description = %q, want Build graph task", document.Description)
	}
}

func TestNewMuxKeepsMalformedDocumentInTreeAndReturnsOpenError(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	// Import the fixture documents into the store, then add a document whose
	// body cannot be decoded so the tree must keep it as a parse failure.
	if _, err := workspace.LoadDocuments(root.FlowPath); err != nil {
		t.Fatalf("LoadDocuments() error = %v", err)
	}
	database, err := store.Open(root.DatabasePath)
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	if _, err := database.CreateDocument(store.Document{
		ID:       "broken-task",
		Type:     string(markdown.TaskType),
		Graph:    "execution",
		Title:    "Broken task",
		BodyJSON: "{not valid json",
		Path:     "content/execution/broken.md",
	}); err != nil {
		t.Fatalf("CreateDocument(broken) error = %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	graphTree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	var executionNode *graphTreeNodeResponse
	for index := range graphTree.Graphs {
		if graphTree.Graphs[index].GraphPath == "execution" {
			executionNode = &graphTree.Graphs[index]
			break
		}
	}
	if executionNode == nil {
		t.Fatalf("graphTree.Graphs = %#v, want execution node", graphTree.Graphs)
	}
	if !slices.ContainsFunc(executionNode.Files, func(file graphTreeFileResponse) bool {
		return file.ID == "broken-task" && file.FileName == "broken.md"
	}) {
		t.Fatalf("executionNode.Files = %#v, want malformed file entry", executionNode.Files)
	}

	valid := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/task-1")
	if valid.ID != "task-1" {
		t.Fatalf("valid.ID = %q, want task-1", valid.ID)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/documents/broken-task", nil)
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusUnprocessableEntity {
		body, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want %d, body = %s", recorder.Code, http.StatusUnprocessableEntity, string(body))
	}

	var payload errorResponse
	if err := json.NewDecoder(recorder.Body).Decode(&payload); err != nil {
		t.Fatalf("Decode() error = %v", err)
	}
	if !strings.Contains(payload.Error, "data/content/execution/broken.md") || !strings.Contains(payload.Error, "invalid format") {
		t.Fatalf("payload.Error = %q, want malformed file message", payload.Error)
	}
}

func TestNewMuxServesHomeInlineReferencesWithoutFrontmatter(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	writeStoredHomeBodyForTest(t, root, "# Home\n\nSee [[task-1]].\n")

	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	home := performJSONRequest[HomeResponse](t, handler, http.MethodGet, "/api/home")
	if len(home.InlineReferences) != 1 {
		t.Fatalf("len(home.InlineReferences) = %d, want 1", len(home.InlineReferences))
	}
	if home.InlineReferences[0].TargetID != "task-1" || home.InlineReferences[0].TargetTitle != "Parser" {
		t.Fatalf("home.InlineReferences[0] = %#v, want task-1 Parser target", home.InlineReferences[0])
	}
}

// TestNewMuxUpdatesHomeThroughDocumentAPI covers durability finding M6 at the
// transport edge: the generic document endpoint must also be able to write the
// home singleton, which previously returned "unsupported document type".
func TestNewMuxUpdatesHomeThroughDocumentAPI(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	updated := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPut, "/api/documents/home", map[string]any{
		"title": "Workspace manual",
		"body":  "# Workspace manual\n\nEdited through the document API.\n",
	})
	if updated.ID != "home" || updated.Type != "home" {
		t.Fatalf("updated = %#v, want the home document", updated)
	}
	if updated.Path != "data/home.md" {
		t.Fatalf("updated.Path = %q, want data/home.md", updated.Path)
	}
	if updated.Title != "Workspace manual" || !strings.Contains(updated.Body, "Edited through the document API") {
		t.Fatalf("updated home = %#v, want the patched title and body", updated)
	}

	// Both the dedicated home endpoint and the generic document read see the
	// same canonical row.
	home := performJSONRequest[HomeResponse](t, handler, http.MethodGet, "/api/home")
	if home.Title != "Workspace manual" || !strings.Contains(home.Body, "Edited through the document API") {
		t.Fatalf("home = %#v, want the document API update", home)
	}
	fetched := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/home")
	if fetched.Title != "Workspace manual" {
		t.Fatalf("fetched.Title = %q, want Workspace manual", fetched.Title)
	}

	storedHome, found := loadStoredDocumentForTest(t, root, "data/home.md")
	if !found {
		t.Fatal("stored home document missing")
	}
	if storedHome.Title() != "Workspace manual" {
		t.Fatalf("stored home title = %q, want Workspace manual", storedHome.Title())
	}

	// Home has no graph, so a move or rename is rejected instead of silently
	// ignored.
	assertStatusWithBody(t, handler, http.MethodPut, "/api/documents/home", map[string]any{"graph": "notes/home"}, http.StatusBadRequest)
}

func TestNewMuxUpdatesHomeAndReindexes(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	updated := performJSONRequestWithBody[HomeResponse](t, handler, http.MethodPut, "/api/home", map[string]any{
		"title":       "Workspace Home",
		"description": "Workspace overview",
		"body":        "# Workspace Home\n\nStart here.\n",
	})
	if updated.Title != "Workspace Home" {
		t.Fatalf("updated.Title = %q, want Workspace Home", updated.Title)
	}
	if updated.Description != "Workspace overview" {
		t.Fatalf("updated.Description = %q, want Workspace overview", updated.Description)
	}
	if updated.Body != "# Workspace Home\n\nStart here.\n" {
		t.Fatalf("updated.Body = %q, want updated body", updated.Body)
	}

	storedHome, found := loadStoredDocumentForTest(t, root, "data/home.md")
	if !found {
		t.Fatal("stored home document missing")
	}
	if storedHome.Description() != "Workspace overview" {
		t.Fatalf("stored home description = %q, want Workspace overview", storedHome.Description())
	}

	results := performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?q=overview")
	if len(results) != 1 || results[0].ID != "home" {
		t.Fatalf("results = %#v, want reindexed home match", results)
	}
	if results[0].Description != "Workspace overview" {
		t.Fatalf("results[0].Description = %q, want Workspace overview", results[0].Description)
	}
}

func TestNewMuxServesCalendarDocumentsAcrossWorkspace(t *testing.T) {
	t.Parallel()

	root := createCalendarHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	documents := performJSONRequest[[]calendarDocumentResponse](t, handler, http.MethodGet, "/api/calendar-documents")
	if len(documents) != 3 {
		t.Fatalf("len(documents) = %d, want 3", len(documents))
	}

	byID := map[string]calendarDocumentResponse{}
	for _, document := range documents {
		byID[document.ID] = document
	}

	// Bodies round-trip through block JSON, which separates a heading from the
	// following paragraph with a blank line.
	if byID["home"].Body != "## 2026-04-19\n\nHome planning\n" {
		t.Fatalf("home body = %q, want dated home content", byID["home"].Body)
	}
	if byID["home"].Graph != "" {
		t.Fatalf("home graph = %q, want empty graph", byID["home"].Graph)
	}
	if byID["note-1"].Graph != "execution" || byID["note-1"].Body != "## 2026-04-19\n\nExecution note\n" {
		t.Fatalf("note-1 = %#v, want execution dated note", byID["note-1"])
	}
	if byID["task-1"].Graph != "planning" || byID["task-1"].Body != "## 2026-04-20\n\nPlanning task\n" {
		t.Fatalf("task-1 = %#v, want planning dated task", byID["task-1"])
	}
}

func TestNewMuxUpdatesWorkspacePanelWidths(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	updated := performJSONRequestWithBody[workspaceResponse](t, handler, http.MethodPut, "/api/workspace", map[string]any{
		"appearance": "dark",
		"panelWidths": map[string]any{
			"leftRatio":  0.27,
			"rightRatio": 0.21,
		},
	})
	if updated.PanelWidths.LeftRatio != 0.27 || updated.PanelWidths.RightRatio != 0.21 {
		t.Fatalf("updated.PanelWidths = %#v, want 0.27/0.21", updated.PanelWidths)
	}
	if updated.Appearance != "dark" {
		t.Fatalf("updated.Appearance = %q, want dark", updated.Appearance)
	}

	storedConfig, err := workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("config.Read() error = %v", err)
	}
	if storedConfig.GUI.PanelWidths.LeftRatio != 0.27 || storedConfig.GUI.PanelWidths.RightRatio != 0.21 {
		t.Fatalf("storedConfig.GUI.PanelWidths = %#v, want 0.27/0.21", storedConfig.GUI.PanelWidths)
	}
	if storedConfig.GUI.Appearance != "dark" {
		t.Fatalf("storedConfig.GUI.Appearance = %q, want dark", storedConfig.GUI.Appearance)
	}

	// The store is the source of truth for appearance and panel widths; the
	// derived index no longer holds user state.
	storeConfig, err := workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("workspace.WorkspaceConfig() error = %v", err)
	}
	if storeConfig.GUI.Appearance != "dark" || storeConfig.GUI.PanelWidths.LeftRatio != 0.27 || storeConfig.GUI.PanelWidths.RightRatio != 0.21 {
		t.Fatalf("storeConfig.GUI = %#v, want dark + 0.27/0.21", storeConfig.GUI)
	}
}

func TestNewMuxDeregistersLocalWorkspaceAndFallsBackToGlobal(t *testing.T) {
	t.Parallel()

	globalRoot := createGraphTreeHTTPAPITestWorkspace(t)
	globalRoot.Scope = workspace.GlobalScope
	localRoot := createGraphTreeHTTPAPITestWorkspace(t)

	locatorPath := filepath.Join(t.TempDir(), "config", workspace.GlobalLocatorFileName)
	if err := workspace.WriteGlobalLocator(locatorPath, workspace.GlobalLocator{
		WorkspacePath:   globalRoot.WorkspacePath,
		LocalWorkspaces: []string{localRoot.WorkspacePath},
	}); err != nil {
		t.Fatalf("WriteGlobalLocator() error = %v", err)
	}

	handler, err := NewMux(Options{
		Root:              globalRoot,
		LaunchScope:       workspace.GlobalScope,
		GlobalLocatorPath: locatorPath,
	})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	selected := performJSONRequestWithBody[workspaceResponse](t, handler, http.MethodPut, "/api/workspace/select", map[string]any{
		"workspacePath": localRoot.WorkspacePath,
	})
	if selected.Scope != workspace.LocalScope {
		t.Fatalf("selected.Scope = %q, want local", selected.Scope)
	}

	updated := performJSONRequest[workspaceResponse](t, handler, http.MethodDelete, "/api/workspace/local?workspacePath="+url.QueryEscape(localRoot.WorkspacePath))
	if updated.Scope != workspace.GlobalScope {
		t.Fatalf("updated.Scope = %q, want global", updated.Scope)
	}

	for _, choice := range updated.Workspaces {
		if choice.WorkspacePath == localRoot.WorkspacePath {
			t.Fatalf("updated.Workspaces = %#v, local workspace should be de-registered", updated.Workspaces)
		}
	}

	locator, err := workspace.ReadGlobalLocator(locatorPath)
	if err != nil {
		t.Fatalf("ReadGlobalLocator() error = %v", err)
	}
	if len(locator.LocalWorkspaces) != 0 {
		t.Fatalf("locator.LocalWorkspaces = %#v, want []", locator.LocalWorkspaces)
	}
}

func TestNewMuxOnRootChangedFiresOnWorkspaceSwitch(t *testing.T) {
	t.Parallel()

	globalRoot := createGraphTreeHTTPAPITestWorkspace(t)
	globalRoot.Scope = workspace.GlobalScope
	localRoot := createGraphTreeHTTPAPITestWorkspace(t)

	locatorPath := filepath.Join(t.TempDir(), "config", workspace.GlobalLocatorFileName)
	if err := workspace.WriteGlobalLocator(locatorPath, workspace.GlobalLocator{
		WorkspacePath:   globalRoot.WorkspacePath,
		LocalWorkspaces: []string{localRoot.WorkspacePath},
	}); err != nil {
		t.Fatalf("WriteGlobalLocator() error = %v", err)
	}

	var switchedRoots []workspace.Root
	handler, err := NewMux(Options{
		Root:              globalRoot,
		LaunchScope:       workspace.GlobalScope,
		GlobalLocatorPath: locatorPath,
		OnRootChanged: func(root workspace.Root) {
			switchedRoots = append(switchedRoots, root)
		},
	})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	// Selecting the tracked local workspace must notify with the new root.
	performJSONRequestWithBody[workspaceResponse](t, handler, http.MethodPut, "/api/workspace/select", map[string]any{
		"workspacePath": localRoot.WorkspacePath,
	})
	if len(switchedRoots) != 1 || switchedRoots[0].WorkspacePath != localRoot.WorkspacePath {
		t.Fatalf("OnRootChanged after select = %#v, want localRoot switch", switchedRoots)
	}

	// Deregistering the active local workspace falls back to global and must
	// notify again so desktop bindings follow the fallback.
	performJSONRequest[workspaceResponse](t, handler, http.MethodDelete, "/api/workspace/local?workspacePath="+url.QueryEscape(localRoot.WorkspacePath))
	if len(switchedRoots) != 2 || switchedRoots[1].WorkspacePath != globalRoot.WorkspacePath {
		t.Fatalf("OnRootChanged after deregister = %#v, want globalRoot fallback", switchedRoots)
	}
}

func TestNewMuxSelectWorkspaceRebuildsIndexForExternalChanges(t *testing.T) {
	t.Parallel()

	globalRoot := createGraphTreeHTTPAPITestWorkspace(t)
	globalRoot.Scope = workspace.GlobalScope
	localRoot := createGraphTreeHTTPAPITestWorkspace(t)

	// Simulate an external file-system change that has not yet been indexed.
	writeWorkspaceDocument(t, filepath.Join(localRoot.FlowPath, "data", "content", "operations", "local.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-local", Type: markdown.NoteType, Graph: "operations", Title: "Local note"},
		},
		Body: "Local workspace body\n",
	})

	locatorsDir := filepath.Join(t.TempDir(), "config")
	locatorPath := filepath.Join(locatorsDir, workspace.GlobalLocatorFileName)
	if err := workspace.WriteGlobalLocator(locatorPath, workspace.GlobalLocator{
		WorkspacePath:   globalRoot.WorkspacePath,
		LocalWorkspaces: []string{localRoot.WorkspacePath},
	}); err != nil {
		t.Fatalf("WriteGlobalLocator() error = %v", err)
	}

	handler, err := NewMux(Options{
		Root:              globalRoot,
		LaunchScope:       workspace.GlobalScope,
		GlobalLocatorPath: locatorPath,
	})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	performJSONRequestWithBody[workspaceResponse](t, handler, http.MethodPut, "/api/workspace/select", map[string]any{
		"workspacePath": localRoot.WorkspacePath,
	})

	graphTree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	if !slices.ContainsFunc(graphTree.Graphs, func(node graphTreeNodeResponse) bool {
		if node.GraphPath != "operations" {
			return false
		}
		return slices.ContainsFunc(node.Files, func(file graphTreeFileResponse) bool {
			return file.ID == "note-local"
		})
	}) {
		t.Fatalf("graphTree.Graphs = %#v, want operations graph with note-local after workspace switch", graphTree.Graphs)
	}
}

func TestNewMuxServesGraphValidationResults(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	// Introduce a real edge-type violation: a task that depends-on a note.
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "release", "optimize.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "task-violation", Type: markdown.TaskType, Graph: "release", Title: "Optimize"},
			Links:        []markdown.NodeLink{{Node: "note-1", Relationships: []string{"depends-on"}}},
		},
		Body: "Optimize body\n",
	})

	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	// Unscoped query returns all violations across the workspace.
	all := performJSONRequest[graphValidationResponse](t, handler, http.MethodGet, "/api/graph-validation")
	if all.Graph != "" {
		t.Fatalf("all.Graph = %q, want empty", all.Graph)
	}
	if all.ErrorCount != 0 || all.WarningCount != 1 || len(all.Violations) != 1 {
		t.Fatalf("all = %#v, want 1 warning", all)
	}
	if all.Violations[0].Relationship != "depends-on" || all.Violations[0].Severity != markdown.EdgeTypeSeverityWarning {
		t.Fatalf("all.Violations[0] = %#v", all.Violations[0])
	}

	// Graph-scoped query returns only that graph's violations.
	scoped := performJSONRequest[graphValidationResponse](t, handler, http.MethodGet, "/api/graph-validation?graph=release")
	if scoped.Graph != "release" || scoped.ErrorCount != 0 || scoped.WarningCount != 1 {
		t.Fatalf("scoped = %#v, want 1 release warning", scoped)
	}

	// A graph with no violations returns empty results.
	clean := performJSONRequest[graphValidationResponse](t, handler, http.MethodGet, "/api/graph-validation?graph=notes")
	if clean.ErrorCount != 0 || clean.WarningCount != 0 || len(clean.Violations) != 0 {
		t.Fatalf("clean = %#v, want no violations", clean)
	}

	// The endpoint serves the persisted per-graph list from the derived index:
	// the same rows written during the NewMux pre-warm rebuild.
	persisted, err := index.ReadGraphEdgeViolationsWorkspace(root.IndexPath, root.FlowPath)
	if err != nil {
		t.Fatalf("index.ReadGraphEdgeViolationsWorkspace() error = %v", err)
	}
	if len(persisted) != 1 || persisted[0].FromID != "task-violation" {
		t.Fatalf("persisted = %#v, want task-violation row", persisted)
	}
	if persisted[0].Relationship != "depends-on" || persisted[0].Severity != markdown.EdgeTypeSeverityWarning {
		t.Fatalf("persisted[0] = %#v, want depends-on warning", persisted[0])
	}
}

func TestNewMuxGraphValidationRefreshesAfterLinkMutation(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "release", "optimize.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "task-violation", Type: markdown.TaskType, Graph: "release", Title: "Optimize"},
			Links:        []markdown.NodeLink{{Node: "note-1", Relationships: []string{"depends-on"}}},
		},
		Body: "Optimize body\n",
	})

	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	before := performJSONRequest[graphValidationResponse](t, handler, http.MethodGet, "/api/graph-validation?graph=release")
	if before.WarningCount != 1 || len(before.Violations) != 1 {
		t.Fatalf("before = %#v, want 1 warning", before)
	}

	// Quick-fix the edge through the mutation endpoint. The write rebuilds the
	// derived index, so the persisted violation list must refresh: the next
	// validation query reports no violations.
	updated := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPatch, "/api/links", map[string]any{
		"fromId":        "task-violation",
		"toId":          "note-1",
		"relationships": []string{"relates-to"},
	})
	if updated.ID != "task-violation" {
		t.Fatalf("updated.ID = %q, want task-violation", updated.ID)
	}

	after := performJSONRequest[graphValidationResponse](t, handler, http.MethodGet, "/api/graph-validation?graph=release")
	if after.ErrorCount != 0 || after.WarningCount != 0 || len(after.Violations) != 0 {
		t.Fatalf("after = %#v, want no violations after fix", after)
	}
}

func TestNewMuxGraphTreeReportsViolationCounts(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	root, err := workspace.ResolveLocal(rootDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	if err := workspace.SaveWorkspaceConfig(root, config.Workspace{GUI: config.GUI{Port: 4812, PanelWidths: config.PanelWidths{LeftRatio: 0.31, RightRatio: 0.22}}}); err != nil {
		t.Fatalf("workspace.SaveWorkspaceConfig() error = %v", err)
	}

	// A clean graph with no links.
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "manual", "note.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-manual", Type: markdown.NoteType, Graph: "manual", Title: "Manual"},
		},
		Body: "Manual body\n",
	})
	// A task in the parent graph and a violating note in its sub-graph: the
	// note declares depends-on against the parent's task.
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "task.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "task-1", Type: markdown.TaskType, Graph: "execution", Title: "Build"},
		},
		Body: "Task body\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "parser", "note.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-1", Type: markdown.NoteType, Graph: "execution/parser", Title: "Parser notes"},
			Links:        []markdown.NodeLink{{Node: "task-1", Relationships: []string{"depends-on"}}},
		},
		Body: "Note body\n",
	})
	// A warning-only graph: a task that depends-on a note (tolerated but
	// non-canonical) exercises the amber WarningCount path.
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "release", "note.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-2", Type: markdown.NoteType, Graph: "release", Title: "Release notes"},
		},
		Body: "Note body\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "release", "task.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "task-2", Type: markdown.TaskType, Graph: "release", Title: "Ship"},
			Links:        []markdown.NodeLink{{Node: "note-2", Relationships: []string{"depends-on"}}},
		},
		Body: "Task body\n",
	})

	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	tree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")

	// The sub-graph violation is reported directly on its row...
	parserNode := graphTreeNodeByPath(t, tree.Graphs, "execution/parser")
	if parserNode.ErrorCount != 1 || parserNode.WarningCount != 0 {
		t.Fatalf("execution/parser = %#v, want 1 error", parserNode)
	}
	// ...and scoped up into the parent, matching the validation endpoint.
	executionNode := graphTreeNodeByPath(t, tree.Graphs, "execution")
	if executionNode.ErrorCount != 1 || executionNode.WarningCount != 0 {
		t.Fatalf("execution = %#v, want 1 error scoped from sub-graph", executionNode)
	}
	// A clean graph reports zero counts.
	manualNode := graphTreeNodeByPath(t, tree.Graphs, "manual")
	if manualNode.ErrorCount != 0 || manualNode.WarningCount != 0 {
		t.Fatalf("manual = %#v, want no violations", manualNode)
	}

	// A warning-only graph reports the warning count (amber pill path).
	releaseNode := graphTreeNodeByPath(t, tree.Graphs, "release")
	if releaseNode.ErrorCount != 0 || releaseNode.WarningCount != 1 {
		t.Fatalf("release = %#v, want 1 warning", releaseNode)
	}
}

func TestNewMuxGraphValidationPrefixScopesSubgraphs(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	// Violation lives in a sub-graph of "release".
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "release", "tools", "lint.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-sub", Type: markdown.NoteType, Graph: "release/tools", Title: "Lint notes"},
			Links:        []markdown.NodeLink{{Node: "note-2", Relationships: []string{"depends-on"}}},
		},
		Body: "Lint body\n",
	})

	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	// Parent graph includes the sub-graph violation (mirrors canvas scoping).
	parent := performJSONRequest[graphValidationResponse](t, handler, http.MethodGet, "/api/graph-validation?graph=release")
	if parent.ErrorCount != 1 || len(parent.Violations) != 1 {
		t.Fatalf("parent = %#v, want 1 error scoped into release", parent)
	}
	if parent.Violations[0].Graph != "release/tools" {
		t.Fatalf("parent.Violations[0].Graph = %q, want release/tools", parent.Violations[0].Graph)
	}

	// The sub-graph itself reports it directly.
	sub := performJSONRequest[graphValidationResponse](t, handler, http.MethodGet, "/api/graph-validation?graph=release/tools")
	if sub.ErrorCount != 1 || len(sub.Violations) != 1 {
		t.Fatalf("sub = %#v, want 1 error in release/tools", sub)
	}

	// An unrelated graph stays clean.
	unrelated := performJSONRequest[graphValidationResponse](t, handler, http.MethodGet, "/api/graph-validation?graph=execution")
	if unrelated.ErrorCount != 0 || unrelated.WarningCount != 0 || len(unrelated.Violations) != 0 {
		t.Fatalf("unrelated = %#v, want no violations", unrelated)
	}
}

func TestNewMuxSelectWorkspaceRefreshesGraphCanvasNodes(t *testing.T) {
	t.Parallel()

	globalRoot := createGraphTreeHTTPAPITestWorkspace(t)
	globalRoot.Scope = workspace.GlobalScope
	localRoot := createGraphTreeHTTPAPITestWorkspace(t)

	writeWorkspaceDocument(t, filepath.Join(localRoot.FlowPath, "data", "content", "operations", "local.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-local", Type: markdown.NoteType, Graph: "operations", Title: "Local note"},
		},
		Body: "Local workspace body\n",
	})

	locatorPath := filepath.Join(t.TempDir(), "config", workspace.GlobalLocatorFileName)
	if err := workspace.WriteGlobalLocator(locatorPath, workspace.GlobalLocator{
		WorkspacePath:   globalRoot.WorkspacePath,
		LocalWorkspaces: []string{localRoot.WorkspacePath},
	}); err != nil {
		t.Fatalf("WriteGlobalLocator() error = %v", err)
	}

	handler, err := NewMux(Options{
		Root:              globalRoot,
		LaunchScope:       workspace.GlobalScope,
		GlobalLocatorPath: locatorPath,
	})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	performJSONRequestWithBody[workspaceResponse](t, handler, http.MethodPut, "/api/workspace/select", map[string]any{
		"workspacePath": localRoot.WorkspacePath,
	})

	canvas := performJSONRequest[graph.GraphCanvasView](t, handler, http.MethodGet, "/api/graph-canvas?graph=operations")
	if canvas.SelectedGraph != "operations" {
		t.Fatalf("canvas.SelectedGraph = %q, want operations", canvas.SelectedGraph)
	}
	if !slices.ContainsFunc(canvas.Nodes, func(node graph.GraphCanvasNode) bool {
		return node.ID == "note-local"
	}) {
		t.Fatalf("canvas.Nodes = %#v, want note-local after workspace switch", canvas.Nodes)
	}
}

func TestNewMuxDeregisterLocalWorkspaceRejectsGlobalWorkspace(t *testing.T) {
	t.Parallel()

	globalRoot := createGraphTreeHTTPAPITestWorkspace(t)
	globalRoot.Scope = workspace.GlobalScope

	locatorPath := filepath.Join(t.TempDir(), "config", workspace.GlobalLocatorFileName)
	if err := workspace.WriteGlobalLocator(locatorPath, workspace.GlobalLocator{WorkspacePath: globalRoot.WorkspacePath}); err != nil {
		t.Fatalf("WriteGlobalLocator() error = %v", err)
	}

	handler, err := NewMux(Options{
		Root:              globalRoot,
		LaunchScope:       workspace.GlobalScope,
		GlobalLocatorPath: locatorPath,
	})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodDelete, "/api/workspace/local?workspacePath="+url.QueryEscape(globalRoot.WorkspacePath), nil)
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusBadRequest {
		responseBody, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want 400, body = %s", recorder.Code, string(responseBody))
	}
}

func TestNewMuxRebuildsIndexFromStore(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	// Content lives in the store, so a new document is added there and the
	// rebuild endpoint must project it.
	if _, err := workspace.CreateDocument(root, workspace.CreateDocumentInput{
		Type:     markdown.NoteType,
		Graph:    "execution",
		FileName: "external-note",
		ID:       "note-external",
		Title:    "External Note",
		Body:     "Changed outside Flow\n",
	}); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	rebuilt := performJSONRequest[rebuildIndexResponse](t, handler, http.MethodPost, "/api/index/rebuild")
	if !rebuilt.Rebuilt {
		t.Fatalf("rebuilt = %#v, want rebuilt=true", rebuilt)
	}

	results := performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?q=external")
	if len(results) != 1 || results[0].ID != "note-external" {
		t.Fatalf("search results after rebuild = %#v, want note-external", results)
	}

	graphTree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	if !slices.ContainsFunc(graphTree.Graphs, func(node graphTreeNodeResponse) bool {
		return node.GraphPath == "execution" && slices.ContainsFunc(node.Files, func(file graphTreeFileResponse) bool {
			return file.ID == "note-external"
		})
	}) {
		t.Fatalf("graphTree.Graphs = %#v, want execution graph to include note-external", graphTree.Graphs)
	}
}

func TestNewMuxCreatesGraphsAndReindexes(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	created := performJSONRequestWithBody[createGraphResponse](t, handler, http.MethodPost, "/api/graphs", map[string]any{
		"name": "delivery/parser",
	})
	if created.Name != "delivery/parser" {
		t.Fatalf("created = %#v, want delivery/parser", created)
	}

	if info, err := os.Stat(filepath.Join(root.FlowPath, "data", "content", "delivery", "parser")); err != nil || !info.IsDir() {
		t.Fatalf("created graph dir stat error = %v, info = %#v", err, info)
	}

	tree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	if !slices.ContainsFunc(tree.Graphs, func(node graphTreeNodeResponse) bool {
		return node.GraphPath == "delivery" || node.GraphPath == "delivery/parser"
	}) {
		t.Fatalf("graphTree.Graphs = %#v, want delivery graph entries after create", tree.Graphs)
	}
}

func TestNewMuxDownloadsGraphAsZip(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/graphs/execution/download", nil)
	handler.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		responseBody, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want 200, body = %s", recorder.Code, string(responseBody))
	}
	if got := recorder.Header().Get("Content-Type"); !strings.Contains(got, "application/zip") {
		t.Fatalf("Content-Type = %q, want application/zip", got)
	}
	if got := recorder.Header().Get("Content-Disposition"); !strings.Contains(got, "attachment") || !strings.Contains(got, "execution.zip") {
		t.Fatalf("Content-Disposition = %q, want attachment filename for execution.zip", got)
	}

	zipReader, err := zip.NewReader(bytes.NewReader(recorder.Body.Bytes()), int64(recorder.Body.Len()))
	if err != nil {
		t.Fatalf("zip.NewReader() error = %v", err)
	}

	entryNames := make([]string, 0, len(zipReader.File))
	for _, file := range zipReader.File {
		entryNames = append(entryNames, file.Name)
	}
	if !slices.Contains(entryNames, "execution/build.md") {
		t.Fatalf("zip entries = %#v, want execution/build.md", entryNames)
	}
	if !slices.Contains(entryNames, "execution/parser/parse.md") {
		t.Fatalf("zip entries = %#v, want execution/parser/parse.md", entryNames)
	}
}

func TestNewMuxDownloadsWorkspaceAsZip(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/workspace/download", nil)
	handler.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		responseBody, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want 200, body = %s", recorder.Code, string(responseBody))
	}
	if got := recorder.Header().Get("Content-Type"); !strings.Contains(got, "application/zip") {
		t.Fatalf("Content-Type = %q, want application/zip", got)
	}

	zipReader, err := zip.NewReader(bytes.NewReader(recorder.Body.Bytes()), int64(recorder.Body.Len()))
	if err != nil {
		t.Fatalf("zip.NewReader() error = %v", err)
	}

	entryNames := make([]string, 0, len(zipReader.File))
	for _, file := range zipReader.File {
		entryNames = append(entryNames, file.Name)
	}
	if !slices.Contains(entryNames, ".flow/data/home.md") {
		t.Fatalf("zip entries = %#v, want .flow/data/home.md", entryNames)
	}
	if !slices.Contains(entryNames, ".flow/flow.db") {
		t.Fatalf("zip entries = %#v, want .flow/flow.db", entryNames)
	}
}

// TestNewMuxArchivesIncludeInlinedAttachments covers export-assets-from-store at
// the archive edge: the graph and workspace zips carry attachments whose bytes
// live only in the store (no file on disk), keyed like their documents, while
// on-disk markdown backups stay excluded.
func TestNewMuxArchivesIncludeInlinedAttachments(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	database := openHTTPAPIAttachmentStore(t, root)
	for _, attachment := range []store.Attachment{
		{Path: "data/content/execution/photo.png", Mime: "image/png", Content: []byte("photo-bytes")},
		{Path: "data/uploads/loose.txt", Mime: "text/plain", Content: []byte("loose-bytes")},
	} {
		if _, err := database.RecordAttachment(attachment); err != nil {
			t.Fatalf("RecordAttachment(%s) error = %v", attachment.Path, err)
		}
	}

	// A stale on-disk markdown backup must never be archived as content.
	backupPath := filepath.Join(root.FlowPath, workspace.DataDirName, workspace.GraphsDirName, "execution", "loose-backup.md")
	if err := os.MkdirAll(filepath.Dir(backupPath), 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}
	if err := os.WriteFile(backupPath, []byte("stale backup\n"), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	download := func(t *testing.T, path string) map[string][]byte {
		t.Helper()
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
		if recorder.Code != http.StatusOK {
			body, _ := io.ReadAll(recorder.Body)
			t.Fatalf("GET %s status = %d, want 200, body = %s", path, recorder.Code, string(body))
		}
		return readArchiveEntries(t, recorder.Body.Bytes())
	}

	t.Run("graph archive carries the inlined image and drops on-disk markdown", func(t *testing.T) {
		entries := download(t, "/api/graphs/execution/download")
		if got := string(entries["execution/photo.png"]); got != "photo-bytes" {
			t.Fatalf("execution/photo.png = %q, want photo-bytes", got)
		}
		if _, exists := entries["execution/loose-backup.md"]; exists {
			t.Fatal("on-disk markdown must not be archived")
		}
	})

	t.Run("workspace archive carries every inlined attachment under .flow/data", func(t *testing.T) {
		entries := download(t, "/api/workspace/download")
		if got := string(entries[".flow/data/content/execution/photo.png"]); got != "photo-bytes" {
			t.Fatalf(".flow/data/content/execution/photo.png = %q, want photo-bytes", got)
		}
		if got := string(entries[".flow/data/uploads/loose.txt"]); got != "loose-bytes" {
			t.Fatalf(".flow/data/uploads/loose.txt = %q, want loose-bytes", got)
		}
	})
}

// readArchiveEntries opens a zip body into a name→bytes map.
func readArchiveEntries(t *testing.T, body []byte) map[string][]byte {
	t.Helper()

	reader, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		t.Fatalf("zip.NewReader() error = %v", err)
	}

	entries := map[string][]byte{}
	for _, file := range reader.File {
		readCloser, err := file.Open()
		if err != nil {
			t.Fatalf("Open(%s) error = %v", file.Name, err)
		}
		data, readErr := io.ReadAll(readCloser)
		_ = readCloser.Close()
		if readErr != nil {
			t.Fatalf("ReadAll(%s) error = %v", file.Name, readErr)
		}
		entries[file.Name] = data
	}
	return entries
}

func TestNewMuxGraphTreeRebuildsMissingIndex(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	if err := os.Remove(root.IndexPath); err != nil {
		t.Fatalf("Remove(index) error = %v", err)
	}

	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	graphTree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	if len(graphTree.Graphs) != 2 {
		t.Fatalf("len(graphTree.Graphs) = %d, want 2", len(graphTree.Graphs))
	}
	if _, err := os.Stat(root.IndexPath); err != nil {
		t.Fatalf("Stat(index) error = %v", err)
	}
}

func TestNewMuxProjectionsRebuildFromStoreWithoutMarkdown(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	if err := os.Remove(root.IndexPath); err != nil {
		t.Fatalf("Remove(index) error = %v", err)
	}

	// Content lives only in the store: no Markdown file exists on disk.
	if entries, err := os.ReadDir(filepath.Join(root.FlowPath, "data", "content")); err == nil && len(entries) > 0 {
		t.Fatalf("data/content = %#v, want no markdown files in a store-only workspace", entries)
	}

	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	// Graph tree projection.
	tree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	if len(tree.Graphs) != 4 {
		t.Fatalf("len(tree.Graphs) = %d, want 4 (notes, planning, execution, release)", len(tree.Graphs))
	}

	// Search projection.
	results := performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?q=parser")
	if len(results) != 1 || results[0].ID != "task-1" {
		t.Fatalf("search results = %#v, want task-1", results)
	}

	// Node view projection.
	document := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/task-1")
	if document.ID != "task-1" || document.Graph != "execution" {
		t.Fatalf("document = %#v, want task-1 in execution", document)
	}

	// Edge-violation projection.
	validation := performJSONRequest[graphValidationResponse](t, handler, http.MethodGet, "/api/graph-validation")
	if validation.Graph != "" {
		t.Fatalf("validation.Graph = %q, want unscoped", validation.Graph)
	}
}

func TestNewMuxRejectsUnknownOrInvalidAPIRequests(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	assertStatus(t, handler, http.MethodGet, "/api/graph-canvas", http.StatusBadRequest)
	assertStatus(t, handler, http.MethodGet, "/api/graph-canvas?graph=missing", http.StatusBadRequest)
	assertStatusWithBody(t, handler, http.MethodPut, "/api/graph-layout", map[string]any{"graph": "", "positions": []map[string]any{{"documentId": "cmd-1", "x": 1, "y": 2}}}, http.StatusBadRequest)
	assertStatusWithBody(t, handler, http.MethodPut, "/api/graph-layout", map[string]any{"graph": "release", "positions": []map[string]any{}, "viewport": nil}, http.StatusBadRequest)
	assertStatusWithBody(t, handler, http.MethodPut, "/api/graph-layout", map[string]any{"graph": "release", "positions": []map[string]any{}, "viewport": map[string]any{"x": 0, "y": 0, "zoom": 0}}, http.StatusBadRequest)
	assertStatusWithBody(t, handler, http.MethodPut, "/api/graph-layout", map[string]any{"graph": "release", "positions": []map[string]any{{"documentId": "missing", "x": 1, "y": 2}}}, http.StatusBadRequest)
	assertStatus(t, handler, http.MethodGet, "/api/search", http.StatusBadRequest)
	assertStatus(t, handler, http.MethodGet, "/api/search?limit=bad", http.StatusBadRequest)
	assertStatus(t, handler, http.MethodGet, "/api/documents/missing", http.StatusNotFound)
	assertStatusWithBody(t, handler, http.MethodPost, "/api/documents", map[string]any{"type": "task"}, http.StatusBadRequest)
	assertStatusWithBody(t, handler, http.MethodPut, "/api/documents/missing", map[string]any{"title": "Updated"}, http.StatusNotFound)
	assertStatus(t, handler, http.MethodDelete, "/api/documents/missing", http.StatusNotFound)
	assertStatus(t, handler, http.MethodPost, "/api/gui/stop", http.StatusNotImplemented)
	assertStatus(t, handler, http.MethodGet, "/api/unknown", http.StatusNotFound)
}

func TestNewMuxSearchRebuildsMissingIndex(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspaceWithoutIndex(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	results := performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?q=parser")
	if len(results) != 1 || results[0].ID != "task-1" {
		t.Fatalf("search results = %#v, want task-1 match", results)
	}

	if _, err := os.Stat(root.IndexPath); err != nil {
		t.Fatalf("Stat(index) error = %v", err)
	}
}

func TestNewMuxSearchSupportsFieldFilters(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	root, err := workspace.ResolveLocal(rootDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	if err := workspace.SaveWorkspaceConfig(root, config.Workspace{GUI: config.GUI{Port: 4812, PanelWidths: config.PanelWidths{LeftRatio: 0.31, RightRatio: 0.22}}}); err != nil {
		t.Fatalf("workspace.SaveWorkspaceConfig() error = %v", err)
	}

	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "notes", "parser-architecture.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:          "note-1",
				Type:        markdown.NoteType,
				Graph:       "notes",
				Title:       "Parser Architecture",
				Description: "Backend parsing design",
				Tags:        []string{"infra", "parser"},
			},
		},
		Body: "Tokenizer internals and parsing details.\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "notes", "parser-ui.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:          "note-2",
				Type:        markdown.NoteType,
				Graph:       "notes",
				Title:       "Parser UI",
				Description: "Frontend parsing hints",
				Tags:        []string{"frontend", "parser"},
			},
		},
		Body: "Rendering details and toolbar notes.\n",
	})

	if err := core.RebuildIndex(core.RebuildIndexRequest{IndexPath: root.IndexPath, FlowPath: root.FlowPath}); err != nil {
		t.Fatalf("index.Rebuild() error = %v", err)
	}

	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	results := performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?title=parser&tag=infra&content=tokenizer")
	if len(results) != 1 || results[0].ID != "note-1" {
		t.Fatalf("results = %#v, want note-1", results)
	}

	results = performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?title=parser&tag=frontend")
	if len(results) != 1 || results[0].ID != "note-2" {
		t.Fatalf("results = %#v, want note-2", results)
	}
}

func TestNewMuxMutatesDocumentsAndReindexes(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	created := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPost, "/api/documents", map[string]any{
		"type":        "task",
		"featureSlug": "demo",
		"fileName":    "publish",
		"id":          "task-2",
		"graph":       "release",
		"title":       "Publish release",
		"status":      "Ready",
		"links":       []map[string]any{{"node": "note-1"}},
		"body":        "Publish task body\n",
	})
	if created.ID != "task-2" || created.Path != "data/content/release/publish.md" {
		t.Fatalf("created = %#v", created)
	}

	if _, found := loadStoredDocumentForTest(t, root, "data/content/release/publish.md"); !found {
		t.Fatal("created document missing from the store")
	}

	updated := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPut, "/api/documents/task-2", map[string]any{
		"title":  "Publish release build",
		"status": "Done",
		"body":   "Updated publish task body\n",
	})
	if updated.Title != "Publish release build" || updated.Status != "Done" {
		t.Fatalf("updated = %#v", updated)
	}

	renamed := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPut, "/api/documents/task-2", map[string]any{
		"fileName": "publish-release",
	})
	if renamed.Path != "data/content/release/publish-release.md" {
		t.Fatalf("renamed = %#v", renamed)
	}

	results := performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?q=publish")
	if len(results) != 1 || results[0].ID != "task-2" {
		t.Fatalf("search results = %#v, want task-2 match", results)
	}

	deleted := performJSONRequest[deleteDocumentResponse](t, handler, http.MethodDelete, "/api/documents/task-2")
	if !deleted.Deleted || deleted.ID != "task-2" {
		t.Fatalf("deleted = %#v", deleted)
	}

	assertStoredDocumentAbsentForTest(t, root, "data/content/release/publish-release.md")

	assertStatus(t, handler, http.MethodGet, "/api/documents/task-2", http.StatusNotFound)
	results = performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?q=publish")
	if len(results) != 0 {
		t.Fatalf("search results = %#v, want empty after delete", results)
	}
}

// TestNewMuxPersistsVerbatimBlockJSON verifies the editor's block-JSON save is
// accepted and echoed back exactly, with markdown kept as a derived read model.
func TestNewMuxPersistsVerbatimBlockJSON(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	updated := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPut, "/api/documents/note-1", map[string]any{
		"blocks": []map[string]any{{"type": "rawMarkdown", "data": map[string]any{"source": "# Verbatim"}}},
	})
	if len(updated.Blocks) == 0 || !strings.Contains(string(updated.Blocks), "Verbatim") {
		t.Fatalf("updated.Blocks = %s, want verbatim block JSON", updated.Blocks)
	}
	if !strings.Contains(updated.Body, "Verbatim") {
		t.Fatalf("updated.Body = %q, want markdown derived from blocks", updated.Body)
	}

	fetched := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/note-1")
	if string(fetched.Blocks) != string(updated.Blocks) {
		t.Fatalf("fetched.Blocks = %s, want %s", fetched.Blocks, updated.Blocks)
	}
}

// TestNewMuxReadsContentWithoutMarkdownTree proves the normal read path never
// touches `.flow/data`: renaming the markdown tree away leaves CLI/API content
// unchanged because every document comes from the canonical store.
func TestNewMuxReadsContentWithoutMarkdownTree(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	documentBefore := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/note-1")
	homeBefore := performJSONRequest[HomeResponse](t, handler, http.MethodGet, "/api/home")
	searchBefore := performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?q=parser")

	dataPath := filepath.Join(root.FlowPath, workspace.DataDirName)
	if err := os.MkdirAll(dataPath, 0o755); err != nil {
		t.Fatalf("create decoy data tree: %v", err)
	}
	if err := os.Rename(dataPath, dataPath+"-renamed"); err != nil {
		t.Fatalf("rename markdown tree: %v", err)
	}

	documentAfter := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/note-1")
	if documentAfter.Title != documentBefore.Title || documentAfter.Body != documentBefore.Body {
		t.Fatalf("document changed without the markdown tree: before=%#v after=%#v", documentBefore, documentAfter)
	}
	if len(documentAfter.Blocks) != len(documentBefore.Blocks) {
		t.Fatalf("blocks changed without the markdown tree: before=%s after=%s", documentBefore.Blocks, documentAfter.Blocks)
	}

	homeAfter := performJSONRequest[HomeResponse](t, handler, http.MethodGet, "/api/home")
	if homeAfter.Title != homeBefore.Title || homeAfter.Body != homeBefore.Body {
		t.Fatalf("home changed without the markdown tree: before=%#v after=%#v", homeBefore, homeAfter)
	}

	searchAfter := performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?q=parser")
	if len(searchAfter) != len(searchBefore) {
		t.Fatalf("search changed without the markdown tree: before=%d after=%d", len(searchBefore), len(searchAfter))
	}
}

func TestNewMuxRenamesGraphsAndReindexes(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	renamed := performJSONRequestWithBody[createGraphResponse](t, handler, http.MethodPatch, "/api/graphs/execution", map[string]any{
		"name": "delivery/execution",
	})
	if renamed.Name != "delivery/execution" {
		t.Fatalf("renamed = %#v", renamed)
	}

	// Rename and reparent change store rows only: the document moves in the DB
	// and no Markdown file is created or moved.
	if _, found := loadStoredDocumentForTest(t, root, "data/content/delivery/execution/parser.md"); !found {
		t.Fatal("renamed graph document missing from the store")
	}
	assertStoredDocumentAbsentForTest(t, root, "data/content/execution/parser.md")
	if _, err := os.Stat(filepath.Join(root.FlowPath, "data", "content", "delivery", "execution", "parser.md")); !os.IsNotExist(err) {
		t.Fatalf("Stat(markdown after rename) error = %v, want not exist (rename must not move files)", err)
	}

	tree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	paths := make([]string, 0, len(tree.Graphs))
	for _, node := range tree.Graphs {
		paths = append(paths, node.GraphPath)
	}
	if !slices.Contains(paths, "delivery/execution") {
		t.Fatalf("graph paths = %#v, want delivery/execution", paths)
	}
}

func TestNewMuxDeletesGraphsAndReindexes(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	deleted := performJSONRequest[deleteGraphResponse](t, handler, http.MethodDelete, "/api/graphs/execution")
	if !deleted.Deleted || deleted.Name != "execution" {
		t.Fatalf("deleted = %#v, want deleted execution graph", deleted)
	}

	if _, err := os.Stat(filepath.Join(root.FlowPath, "data", "content", "execution")); !os.IsNotExist(err) {
		t.Fatalf("Stat(deleted graph dir) error = %v, want not exist", err)
	}

	tree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	if slices.ContainsFunc(tree.Graphs, func(node graphTreeNodeResponse) bool {
		return node.GraphPath == "execution" || strings.HasPrefix(node.GraphPath, "execution/")
	}) {
		t.Fatalf("graphTree.Graphs = %#v, want execution graph removed", tree.Graphs)
	}
}

func TestNewMuxUpdatesGraphDirectoryColorAndPersistsAcrossRenameAndDelete(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	updated := performJSONRequestWithBody[updateGraphColorResponse](t, handler, http.MethodPut, "/api/graphs/execution/color", map[string]any{
		"color": config.GraphDirectoryColorMint,
	})
	if updated.Name != "execution" || updated.Color != config.GraphDirectoryColorMint {
		t.Fatalf("updated = %#v, want execution + mint", updated)
	}

	graphTree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	if !slices.ContainsFunc(graphTree.Graphs, func(node graphTreeNodeResponse) bool {
		return node.GraphPath == "execution" && node.Color == config.GraphDirectoryColorMint
	}) {
		t.Fatalf("graphTree.Graphs = %#v, want execution color mint", graphTree.Graphs)
	}

	workspaceConfig, err := workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("config.Read() error = %v", err)
	}
	if workspaceConfig.GUI.GraphDirectoryColors["execution"] != config.GraphDirectoryColorMint {
		t.Fatalf("workspaceConfig.GUI.GraphDirectoryColors = %#v, want execution=mint", workspaceConfig.GUI.GraphDirectoryColors)
	}

	indexedColors, err := workspace.WorkspaceGraphDirectoryColors(root)
	if err != nil {
		t.Fatalf("index.ReadWorkspaceGraphDirectoryColorsWorkspace() error = %v", err)
	}
	if indexedColors["execution"] != config.GraphDirectoryColorMint {
		t.Fatalf("indexedColors = %#v, want execution=mint", indexedColors)
	}

	performJSONRequestWithBody[createGraphResponse](t, handler, http.MethodPatch, "/api/graphs/execution", map[string]any{
		"name": "delivery/execution",
	})

	workspaceConfig, err = workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("config.Read() after rename error = %v", err)
	}
	if workspaceConfig.GUI.GraphDirectoryColors["delivery/execution"] != config.GraphDirectoryColorMint {
		t.Fatalf("workspaceConfig.GUI.GraphDirectoryColors = %#v, want delivery/execution=mint", workspaceConfig.GUI.GraphDirectoryColors)
	}
	if _, exists := workspaceConfig.GUI.GraphDirectoryColors["execution"]; exists {
		t.Fatalf("workspaceConfig.GUI.GraphDirectoryColors = %#v, did not expect execution key", workspaceConfig.GUI.GraphDirectoryColors)
	}

	indexedColors, err = workspace.WorkspaceGraphDirectoryColors(root)
	if err != nil {
		t.Fatalf("index.ReadWorkspaceGraphDirectoryColorsWorkspace() after rename error = %v", err)
	}
	if indexedColors["delivery/execution"] != config.GraphDirectoryColorMint {
		t.Fatalf("indexedColors = %#v, want delivery/execution=mint", indexedColors)
	}
	if _, exists := indexedColors["execution"]; exists {
		t.Fatalf("indexedColors = %#v, did not expect execution key", indexedColors)
	}

	performJSONRequest[deleteGraphResponse](t, handler, http.MethodDelete, "/api/graphs/delivery%2Fexecution")
	workspaceConfig, err = workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("config.Read() after delete error = %v", err)
	}
	if len(workspaceConfig.GUI.GraphDirectoryColors) != 0 {
		t.Fatalf("workspaceConfig.GUI.GraphDirectoryColors = %#v, want empty after delete", workspaceConfig.GUI.GraphDirectoryColors)
	}

	indexedColors, err = workspace.WorkspaceGraphDirectoryColors(root)
	if err != nil {
		t.Fatalf("index.ReadWorkspaceGraphDirectoryColorsWorkspace() after delete error = %v", err)
	}
	if len(indexedColors) != 0 {
		t.Fatalf("indexedColors = %#v, want empty after delete", indexedColors)
	}
}

func TestNewMuxGraphTreePrunesStaleGraphDirectoryColorsAfterDiskSync(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	performJSONRequestWithBody[updateGraphColorResponse](t, handler, http.MethodPut, "/api/graphs/execution/color", map[string]any{
		"color": config.GraphDirectoryColorMint,
	})
	performJSONRequestWithBody[updateGraphColorResponse](t, handler, http.MethodPut, "/api/graphs/execution%2Fparser/color", map[string]any{
		"color": config.GraphDirectoryColorPeach,
	})

	if err := workspace.DeleteGraph(root, "execution/parser"); err != nil {
		t.Fatalf("DeleteGraph(execution/parser) error = %v", err)
	}

	performJSONRequest[rebuildIndexResponse](t, handler, http.MethodPost, "/api/index/rebuild")
	performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")

	workspaceConfig, err := workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("config.Read() error = %v", err)
	}
	if workspaceConfig.GUI.GraphDirectoryColors["execution"] != config.GraphDirectoryColorMint {
		t.Fatalf("workspaceConfig.GUI.GraphDirectoryColors = %#v, want execution=mint", workspaceConfig.GUI.GraphDirectoryColors)
	}
	if _, exists := workspaceConfig.GUI.GraphDirectoryColors["execution/parser"]; exists {
		t.Fatalf("workspaceConfig.GUI.GraphDirectoryColors = %#v, did not expect stale execution/parser key", workspaceConfig.GUI.GraphDirectoryColors)
	}

	indexedColors, err := workspace.WorkspaceGraphDirectoryColors(root)
	if err != nil {
		t.Fatalf("index.ReadWorkspaceGraphDirectoryColorsWorkspace() error = %v", err)
	}
	if indexedColors["execution"] != config.GraphDirectoryColorMint {
		t.Fatalf("indexedColors = %#v, want execution=mint", indexedColors)
	}
	if _, exists := indexedColors["execution/parser"]; exists {
		t.Fatalf("indexedColors = %#v, did not expect stale execution/parser key", indexedColors)
	}
}

func TestNewMuxGraphTreePreservesGraphDirectoryColorsWhenIndexUnavailable(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	performJSONRequestWithBody[updateGraphColorResponse](t, handler, http.MethodPut, "/api/graphs/execution/color", map[string]any{
		"color": config.GraphDirectoryColorMint,
	})

	if err := os.Remove(root.IndexPath); err != nil {
		t.Fatalf("Remove(index) error = %v", err)
	}

	graphTree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	if !slices.ContainsFunc(graphTree.Graphs, func(node graphTreeNodeResponse) bool {
		return node.GraphPath == "execution" && node.Color == config.GraphDirectoryColorMint
	}) {
		t.Fatalf("graphTree.Graphs = %#v, want execution color mint while index is unavailable", graphTree.Graphs)
	}

	workspaceConfig, err := workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("config.Read() error = %v", err)
	}
	if workspaceConfig.GUI.GraphDirectoryColors["execution"] != config.GraphDirectoryColorMint {
		t.Fatalf("workspaceConfig.GUI.GraphDirectoryColors = %#v, want execution=mint", workspaceConfig.GUI.GraphDirectoryColors)
	}
}

func TestNewMuxDeleteNoteCleansUpReferences(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	deleted := performJSONRequest[deleteDocumentResponse](t, handler, http.MethodDelete, "/api/documents/note-1")
	if !deleted.Deleted || deleted.ID != "note-1" {
		t.Fatalf("deleted = %#v", deleted)
	}

	followUp := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/note-2")
	if len(followUp.Links) != 0 {
		t.Fatalf("followUp.Links = %#v, want empty", followUp.Links)
	}
	if len(followUp.RelatedNoteIDs) != 0 {
		t.Fatalf("followUp.RelatedNoteIDs = %#v, want empty", followUp.RelatedNoteIDs)
	}

	task := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/task-1")
	if len(task.Links) != 1 || task.Links[0].Node != "task-0" {
		t.Fatalf("task.Links = %#v, want [task-0]", task.Links)
	}

	assertStatus(t, handler, http.MethodGet, "/api/documents/note-1", http.StatusNotFound)
	results := performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?q=architecture")
	for _, result := range results {
		if result.ID == "note-1" {
			t.Fatalf("search results still include deleted note: %#v", results)
		}
	}
}

func TestNewMuxDeleteDocumentBlockedByInlineReferences(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	// note-1 (Architecture) has an inline reference [[task-1]] in its body, so
	// deleting task-1 must be blocked with an actionable message.
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodDelete, "/api/documents/task-1", nil)
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusBadRequest {
		body, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want %d, body = %s", recorder.Code, http.StatusBadRequest, string(body))
	}

	var payload errorResponse
	if err := json.NewDecoder(recorder.Body).Decode(&payload); err != nil {
		t.Fatalf("Decode() error = %v", err)
	}
	if !strings.Contains(payload.Error, "cannot delete node \"task-1\"") || !strings.Contains(payload.Error, "referenced by") {
		t.Fatalf("payload.Error = %q, want referencing message", payload.Error)
	}
	if !strings.Contains(payload.Error, "data/content/notes/architecture.md") {
		t.Fatalf("payload.Error = %q, want referencing node path", payload.Error)
	}

	// The referenced node must still exist and be readable.
	stillThere := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/task-1")
	if stillThere.ID != "task-1" {
		t.Fatalf("stillThere.ID = %q, want task-1 after blocked delete", stillThere.ID)
	}
}

func TestNewMuxForceDeleteDocumentStripsInlineReferences(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	// note-1 (Architecture) references task-1 via [[task-1]], so a plain
	// delete is blocked; a force delete must strip the dangling reference.
	deleted := performJSONRequestWithBody[deleteDocumentResponse](t, handler, http.MethodDelete, "/api/documents/task-1", map[string]bool{"force": true})
	if !deleted.Deleted || deleted.ID != "task-1" {
		t.Fatalf("deleted = %#v, want deleted task-1", deleted)
	}
	if len(deleted.StrippedReferences) != 1 || deleted.StrippedReferences[0] != "data/content/notes/architecture.md" {
		t.Fatalf("deleted.StrippedReferences = %v, want data/content/notes/architecture.md", deleted.StrippedReferences)
	}

	// The node is gone.
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/documents/task-1", nil)
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d after force delete", recorder.Code, http.StatusNotFound)
	}

	// The referencer's body no longer contains the dangling [[task-1]].
	referencer := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/note-1")
	if strings.Contains(referencer.Body, "[[task-1]]") {
		t.Fatalf("referencer body = %q, want [[task-1]] stripped", referencer.Body)
	}
}

func TestNewMuxUpdatesGraphCanvasDisabledAndPreservesFilesInTree(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	// Initially all graphs should have canvasDisabled=true (opt-in model, nothing explicitly enabled).
	graphTree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	for _, node := range graphTree.Graphs {
		if !node.CanvasDisabled {
			t.Fatalf("graphTree node %q: CanvasDisabled = false, want true (opt-in default)", node.GraphPath)
		}
	}

	// Enable canvas for "execution".
	updated := performJSONRequestWithBody[updateGraphCanvasDisabledResponse](t, handler, http.MethodPut, "/api/graphs/execution/canvas-disabled", map[string]any{
		"disabled": false,
	})
	if updated.Name != "execution" {
		t.Fatalf("updated.Name = %q, want execution", updated.Name)
	}
	if updated.CanvasDisabled {
		t.Fatalf("updated.CanvasDisabled = true, want false after enable")
	}

	// Tree should reflect canvasDisabled=false for execution, true for execution/parser (not enabled).
	graphTree = performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	executionNode := graphTreeNodeByPath(t, graphTree.Graphs, "execution")
	if executionNode.CanvasDisabled {
		t.Fatalf("execution CanvasDisabled = true, want false after enable")
	}
	// Subdirectory not explicitly enabled should remain disabled.
	parserNode := graphTreeNodeByPath(t, graphTree.Graphs, "execution/parser")
	if !parserNode.CanvasDisabled {
		t.Fatalf("execution/parser CanvasDisabled = false, want true (not explicitly enabled)")
	}

	// Files must still be present in the tree after enabling canvas (the core regression check).
	if len(executionNode.Files) != 1 || executionNode.Files[0].ID != "task-1" {
		t.Fatalf("executionNode.Files = %#v, want execution files still present after canvas enable", executionNode.Files)
	}
	if len(parserNode.Files) != 1 || parserNode.Files[0].ID != "cmd-1" {
		t.Fatalf("parserNode.Files = %#v, want parser files still present after canvas enable", parserNode.Files)
	}

	// Canvas nodes must be reachable for the enabled graph (files + scoped subdirectory files).
	canvasView := performJSONRequest[graph.GraphCanvasView](t, handler, http.MethodGet, "/api/graph-canvas?graph=execution")
	if canvasView.SelectedGraph != "execution" {
		t.Fatalf("canvasView.SelectedGraph = %q, want execution", canvasView.SelectedGraph)
	}
	if len(canvasView.Nodes) != 2 {
		t.Fatalf("len(canvasView.Nodes) = %d, want 2 (task-1 and cmd-1 scoped to execution)", len(canvasView.Nodes))
	}

	// Disable canvas for "execution" again.
	disabled := performJSONRequestWithBody[updateGraphCanvasDisabledResponse](t, handler, http.MethodPut, "/api/graphs/execution/canvas-disabled", map[string]any{
		"disabled": true,
	})
	if !disabled.CanvasDisabled {
		t.Fatalf("disabled.CanvasDisabled = false, want true after disable")
	}

	graphTree = performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	for _, node := range graphTree.Graphs {
		if !node.CanvasDisabled {
			t.Fatalf("graphTree node %q: CanvasDisabled = false after disable, want true", node.GraphPath)
		}
	}

	// Persisted config must only track enabled graphs (opt-in storage).
	workspaceConfig, err := workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("config.Read() error = %v", err)
	}
	if len(workspaceConfig.GUI.GraphCanvasEnabled) != 0 {
		t.Fatalf("workspaceConfig.GUI.GraphCanvasEnabled = %#v, want empty after disable", workspaceConfig.GUI.GraphCanvasEnabled)
	}
}

func TestNewMuxRapidGraphCanvasTogglePreservesFilesInTree(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	for iteration := 0; iteration < 20; iteration++ {
		disableCanvas := iteration%2 == 0
		updated := performJSONRequestWithBody[updateGraphCanvasDisabledResponse](t, handler, http.MethodPut, "/api/graphs/execution/canvas-disabled", map[string]any{
			"disabled": disableCanvas,
		})

		if updated.Name != "execution" {
			t.Fatalf("iteration %d: updated.Name = %q, want execution", iteration, updated.Name)
		}
		if updated.CanvasDisabled != disableCanvas {
			t.Fatalf("iteration %d: updated.CanvasDisabled = %v, want %v", iteration, updated.CanvasDisabled, disableCanvas)
		}

		// Simulate the UI pattern: reload graph tree immediately after toggling canvas state.
		graphTree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")

		executionNode := graphTreeNodeByPath(t, graphTree.Graphs, "execution")
		if executionNode.CanvasDisabled != disableCanvas {
			t.Fatalf("iteration %d: execution CanvasDisabled = %v, want %v", iteration, executionNode.CanvasDisabled, disableCanvas)
		}
		if len(executionNode.Files) != 1 || executionNode.Files[0].ID != "task-1" {
			t.Fatalf("iteration %d: executionNode.Files = %#v, want [task-1]", iteration, executionNode.Files)
		}

		parserNode := graphTreeNodeByPath(t, graphTree.Graphs, "execution/parser")
		if len(parserNode.Files) != 1 || parserNode.Files[0].ID != "cmd-1" {
			t.Fatalf("iteration %d: parserNode.Files = %#v, want [cmd-1]", iteration, parserNode.Files)
		}
	}
}

func TestNewMuxGraphCanvasDisabledPrunesStaleEntriesAfterDelete(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	performJSONRequestWithBody[updateGraphCanvasDisabledResponse](t, handler, http.MethodPut, "/api/graphs/execution/canvas-disabled", map[string]any{
		"disabled": false,
	})
	performJSONRequestWithBody[updateGraphCanvasDisabledResponse](t, handler, http.MethodPut, "/api/graphs/execution%2Fparser/canvas-disabled", map[string]any{
		"disabled": false,
	})

	// Verify both are enabled.
	workspaceConfig, err := workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("config.Read() error = %v", err)
	}
	if !workspaceConfig.GUI.GraphCanvasEnabled["execution"] || !workspaceConfig.GUI.GraphCanvasEnabled["execution/parser"] {
		t.Fatalf("workspaceConfig.GUI.GraphCanvasEnabled = %#v, want both enabled", workspaceConfig.GUI.GraphCanvasEnabled)
	}

	// Delete the parser subgraph from the store and rebuild the index.
	if err := workspace.DeleteGraph(root, "execution/parser"); err != nil {
		t.Fatalf("DeleteGraph(execution/parser) error = %v", err)
	}
	performJSONRequest[rebuildIndexResponse](t, handler, http.MethodPost, "/api/index/rebuild")

	// Fetching the tree should prune the stale execution/parser entry.
	performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")

	workspaceConfig, err = workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("config.Read() after prune error = %v", err)
	}
	if !workspaceConfig.GUI.GraphCanvasEnabled["execution"] {
		t.Fatalf("workspaceConfig.GUI.GraphCanvasEnabled = %#v, want execution still enabled", workspaceConfig.GUI.GraphCanvasEnabled)
	}
	if _, exists := workspaceConfig.GUI.GraphCanvasEnabled["execution/parser"]; exists {
		t.Fatalf("workspaceConfig.GUI.GraphCanvasEnabled = %#v, did not expect stale execution/parser key", workspaceConfig.GUI.GraphCanvasEnabled)
	}
}

func TestNewMuxServesEmbeddedIndexHTML(t *testing.T) {
	t.Parallel()

	handler, err := NewMux(Options{})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	handler.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}

	if body := recorder.Body.String(); body == "" || !containsRootDiv(body) {
		t.Fatalf("body = %q, want embedded index html", body)
	}
}

func TestNewMuxUsesFrontendJSONFieldNamesForGraphViews(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	graphCanvasPayload := performRawRequest(t, handler, http.MethodGet, "/api/graph-canvas?graph=release")
	assertJSONHasPath(t, graphCanvasPayload, "selectedGraph")
	assertJSONHasPath(t, graphCanvasPayload, "layerGuidance.magneticThresholdPx")
	assertJSONHasPath(t, graphCanvasPayload, "layerGuidance.guides.0.x")
	assertJSONHasPath(t, graphCanvasPayload, "nodes.0.position.x")
	assertJSONHasPath(t, graphCanvasPayload, "nodes.0.positionPersisted")
	assertJSONHasPath(t, graphCanvasPayload, "edges")

	graphLayoutPayload := performRawRequestWithBody(t, handler, http.MethodPut, "/api/graph-layout", map[string]any{
		"graph": "release",
		"positions": []map[string]any{{
			"documentId": "cmd-1",
			"x":          440,
			"y":          180,
		}},
		"viewport": map[string]any{
			"x":    12,
			"y":    24,
			"zoom": 1.1,
		},
	})
	assertJSONHasPath(t, graphLayoutPayload, "graph")
	assertJSONHasPath(t, graphLayoutPayload, "positions.0.documentId")
	assertJSONHasPath(t, graphLayoutPayload, "positions.0.x")
	assertJSONHasPath(t, graphLayoutPayload, "viewport.zoom")

	workspacePayload := performRawRequest(t, handler, http.MethodGet, "/api/workspace")
	assertJSONHasPath(t, workspacePayload, "panelWidths.leftRatio")
	assertJSONHasPath(t, workspacePayload, "panelWidths.rightRatio")
	assertJSONMissingPath(t, workspacePayload, "panelWidths.documentTOCRatio")

	searchPayload := performRawRequestArray(t, handler, http.MethodGet, "/api/search?q=parser")
	assertJSONArrayHasPath(t, searchPayload, 0, "id")
	assertJSONArrayHasPath(t, searchPayload, 0, "type")
	assertJSONArrayHasPath(t, searchPayload, 0, "description")
	assertJSONArrayHasPath(t, searchPayload, 0, "featureSlug")
	assertJSONArrayHasPath(t, searchPayload, 0, "snippet")

	assertJSONMissingPath(t, graphCanvasPayload, "SelectedGraph")
	assertJSONMissingPath(t, workspacePayload, "PanelWidths")
	assertJSONArrayMissingPath(t, searchPayload, 0, "Type")
	assertJSONArrayMissingPath(t, searchPayload, 0, "FeatureSlug")
}

func TestNewMuxServesGraphCanvasScopeWithPersistedAndSeededPositions(t *testing.T) {
	t.Parallel()

	root := createGraphCanvasHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	view := performJSONRequest[graph.GraphCanvasView](t, handler, http.MethodGet, "/api/graph-canvas?graph=execution")
	if view.SelectedGraph != "execution" {
		t.Fatalf("view.SelectedGraph = %q, want execution", view.SelectedGraph)
	}

	if len(view.Nodes) != 5 {
		t.Fatalf("len(view.Nodes) = %d, want 5", len(view.Nodes))
	}
	if view.LayerGuidance.MagneticThresholdPx != 18 {
		t.Fatalf("view.LayerGuidance.MagneticThresholdPx = %v, want 18", view.LayerGuidance.MagneticThresholdPx)
	}

	note := graphCanvasNodeByID(t, view.Nodes, "note-1")
	if !note.PositionPersisted || note.Position.X != 640 || note.Position.Y != 180 {
		t.Fatalf("note = %#v, want persisted 640/180", note)
	}

	command := graphCanvasNodeByID(t, view.Nodes, "cmd-1")
	if command.Graph != "execution/parser" {
		t.Fatalf("command.Graph = %q, want execution/parser", command.Graph)
	}
	if command.PositionPersisted {
		t.Fatal("command.PositionPersisted = true, want false")
	}
	if command.Position.X != 780 || command.Position.Y != 120 {
		t.Fatalf("command.Position = %#v, want layer-2 seeded position", command.Position)
	}

	task := graphCanvasNodeByID(t, view.Nodes, "task-1")
	if task.Position.X != 140 || task.Position.Y != 120 {
		t.Fatalf("task.Position = %#v, want layer-0 seeded position", task.Position)
	}

	parserDetails := graphCanvasNodeByID(t, view.Nodes, "note-2")
	if parserDetails.Shape != "circle" {
		t.Fatalf("parserDetails.Shape = %q, want circle", parserDetails.Shape)
	}

	releaseReference := graphCanvasNodeByID(t, view.Nodes, "note-3")
	if releaseReference.Shape != "circle" {
		t.Fatalf("releaseReference.Shape = %q, want circle", releaseReference.Shape)
	}

	if len(view.Edges) != 4 {
		t.Fatalf("len(view.Edges) = %d, want 4", len(view.Edges))
	}
	assertGraphCanvasEdgeIDs(t, view.Edges, []string{
		"link:note-1:cmd-1",
		"link:task-1:note-1",
		"link:note-2:note-1",
		"reference:note-1:note-3",
	})
}

func TestNewMuxGraphCanvasRebuildsMissingIndex(t *testing.T) {
	t.Parallel()

	root := createGraphCanvasHTTPAPITestWorkspace(t)
	if err := os.Remove(root.IndexPath); err != nil {
		t.Fatalf("Remove(index) error = %v", err)
	}

	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	view := performJSONRequest[graph.GraphCanvasView](t, handler, http.MethodGet, "/api/graph-canvas?graph=execution")
	if len(view.Nodes) != 5 {
		t.Fatalf("len(view.Nodes) = %d, want 5", len(view.Nodes))
	}
	if _, err := os.Stat(root.IndexPath); err != nil {
		t.Fatalf("Stat(index) error = %v", err)
	}
	// Layout state lives in the store, so rebuilding the derived index keeps the
	// persisted position instead of falling back to a seeded one.
	if !graphCanvasNodeByID(t, view.Nodes, "note-1").PositionPersisted {
		t.Fatal("note position fell back to seeded layout after index rebuild, want the store-backed position")
	}
}

func TestNewMuxGraphLayoutRebuildsMissingIndexAndPersistsPositions(t *testing.T) {
	t.Parallel()

	root := createGraphCanvasHTTPAPITestWorkspace(t)
	if err := os.Remove(root.IndexPath); err != nil {
		t.Fatalf("Remove(index) error = %v", err)
	}

	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	updated := performJSONRequestWithBody[graphLayoutResponse](t, handler, http.MethodPut, "/api/graph-layout", map[string]any{
		"graph": "execution",
		"positions": []map[string]any{{
			"documentId": "note-1",
			"x":          702,
			"y":          206,
		}},
	})
	if updated.Graph != "execution" || len(updated.Positions) != 1 {
		t.Fatalf("updated = %#v, want execution graph layout response", updated)
	}
	if _, err := os.Stat(root.IndexPath); err != nil {
		t.Fatalf("Stat(index) error = %v", err)
	}

	view := performJSONRequest[graph.GraphCanvasView](t, handler, http.MethodGet, "/api/graph-canvas?graph=execution")
	note := graphCanvasNodeByID(t, view.Nodes, "note-1")
	if !note.PositionPersisted || note.Position.X != 702 || note.Position.Y != 206 {
		t.Fatalf("note = %#v, want rebuilt index plus persisted layout", note)
	}
}

func TestNewMuxGraphLayoutPersistsViewportInIndexDatabase(t *testing.T) {
	t.Parallel()

	root := createGraphCanvasHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	updated := performJSONRequestWithBody[graphLayoutResponse](t, handler, http.MethodPut, "/api/graph-layout", map[string]any{
		"graph":     "execution",
		"positions": []map[string]any{},
		"viewport": map[string]any{
			"x":    -240,
			"y":    96,
			"zoom": 1.25,
		},
	})
	if updated.Viewport == nil {
		t.Fatalf("updated.Viewport = nil, want viewport payload")
	}
	if updated.Viewport.X != -240 || updated.Viewport.Y != 96 || updated.Viewport.Zoom != 1.25 {
		t.Fatalf("updated.Viewport = %#v, want -240/96/1.25", updated.Viewport)
	}

	view := performJSONRequest[graphCanvasResponse](t, handler, http.MethodGet, "/api/graph-canvas?graph=execution")
	if view.Viewport == nil {
		t.Fatalf("view.Viewport = nil, want persisted viewport")
	}
	if view.Viewport.X != -240 || view.Viewport.Y != 96 || view.Viewport.Zoom != 1.25 {
		t.Fatalf("view.Viewport = %#v, want -240/96/1.25", view.Viewport)
	}
}

func TestNewMuxGraphTreeFilesExposeTaskStatus(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	tree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	filesByID := map[string]graphTreeFileResponse{}
	for _, graphNode := range tree.Graphs {
		for _, file := range graphNode.Files {
			filesByID[file.ID] = file
		}
	}

	if task := filesByID["task-1"]; task.Status != "Ready" {
		t.Fatalf("task-1 status = %q, want Ready", task.Status)
	}
	if command := filesByID["cmd-1"]; command.Status != "" {
		t.Fatalf("cmd-1 status = %q, want empty for a command", command.Status)
	}
}

func TestNewMuxGraphSectionsPersistAndValidateMembership(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	// A fresh canvas has no sections.
	view := performJSONRequest[graphCanvasResponse](t, handler, http.MethodGet, "/api/graph-canvas?graph=execution")
	if len(view.Sections) != 0 {
		t.Fatalf("view.Sections = %#v, want none before a write", view.Sections)
	}

	updated := performJSONRequestWithBody[graphSectionsResponse](t, handler, http.MethodPut, "/api/graph-sections", map[string]any{
		"graph": "execution",
		"sections": []map[string]any{{
			"id":      "section-1",
			"title":   "Build and parse",
			"nodeIds": []string{"task-1", "cmd-1"},
		}},
	})
	if updated.Graph != "execution" || len(updated.Sections) != 1 {
		t.Fatalf("updated = %#v, want execution section payload", updated)
	}

	view = performJSONRequest[graphCanvasResponse](t, handler, http.MethodGet, "/api/graph-canvas?graph=execution")
	if len(view.Sections) != 1 {
		t.Fatalf("view.Sections = %#v, want one persisted section", view.Sections)
	}
	if view.Sections[0].ID != "section-1" || view.Sections[0].Title != "Build and parse" {
		t.Fatalf("view.Sections[0] = %#v, want rename-safe persisted section", view.Sections[0])
	}
	if len(view.Sections[0].NodeIDs) != 2 {
		t.Fatalf("view.Sections[0].NodeIDs = %#v, want both members", view.Sections[0].NodeIDs)
	}

	// The payload is the complete set: an empty list removes every section.
	performJSONRequestWithBody[graphSectionsResponse](t, handler, http.MethodPut, "/api/graph-sections", map[string]any{
		"graph":    "execution",
		"sections": []map[string]any{},
	})
	view = performJSONRequest[graphCanvasResponse](t, handler, http.MethodGet, "/api/graph-canvas?graph=execution")
	if len(view.Sections) != 0 {
		t.Fatalf("view.Sections = %#v, want empty after replacement", view.Sections)
	}

	assertStatusWithBody(t, handler, http.MethodPut, "/api/graph-sections", map[string]any{
		"graph": "execution",
		"sections": []map[string]any{{
			"id":      "section-1",
			"title":   "Missing node",
			"nodeIds": []string{"missing"},
		}},
	}, http.StatusBadRequest)
	assertStatusWithBody(t, handler, http.MethodPut, "/api/graph-sections", map[string]any{
		"graph": "execution",
		"sections": []map[string]any{{
			"id":      "section-1",
			"title":   "No members",
			"nodeIds": []string{},
		}},
	}, http.StatusBadRequest)
}

func TestNewMuxCreateDocumentAddsCanvasNodeForNewGraph(t *testing.T) {
	t.Parallel()

	root := createGraphCanvasHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	created := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPost, "/api/documents", map[string]any{
		"type":        "note",
		"featureSlug": "execution",
		"fileName":    "first-note",
		"id":          "note-new",
		"graph":       "execution/empty",
		"title":       "First Note",
		"links":       []string{},
		"body":        "First note body\n",
	})
	if created.ID != "note-new" || created.Graph != "execution/empty" {
		t.Fatalf("created = %#v, want note-new in execution/empty", created)
	}

	view := performJSONRequest[graph.GraphCanvasView](t, handler, http.MethodGet, "/api/graph-canvas?graph=execution/empty")
	if view.SelectedGraph != "execution/empty" {
		t.Fatalf("view.SelectedGraph = %q, want execution/empty", view.SelectedGraph)
	}
	if len(view.Nodes) != 1 {
		t.Fatalf("len(view.Nodes) = %d, want 1", len(view.Nodes))
	}

	node := graphCanvasNodeByID(t, view.Nodes, "note-new")
	if node.PositionPersisted {
		t.Fatal("node.PositionPersisted = true, want false for seeded first placement")
	}
	if node.Position.X != 140 || node.Position.Y != 120 {
		t.Fatalf("node.Position = %#v, want seeded first-node position", node.Position)
	}
	if len(view.LayerGuidance.Guides) != 1 || view.LayerGuidance.Guides[0].X != 140 {
		t.Fatalf("view.LayerGuidance.Guides = %#v, want single layer-0 guide", view.LayerGuidance.Guides)
	}

	graphTree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	if !slices.ContainsFunc(graphTree.Graphs, func(node graphTreeNodeResponse) bool {
		return node.GraphPath == "execution/empty" && node.TotalCount == 1
	}) {
		t.Fatalf("graphTree.Graphs = %#v, want execution/empty with one document", graphTree.Graphs)
	}
}

func TestNewMuxUploadsGraphFilesAsNotesAndServesAssets(t *testing.T) {
	t.Parallel()

	root := createGraphCanvasHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	imagePart, err := writer.CreateFormFile("files", "Architecture Diagram.png")
	if err != nil {
		t.Fatalf("CreateFormFile(image) error = %v", err)
	}
	if _, err := imagePart.Write([]byte("fake-image-bytes")); err != nil {
		t.Fatalf("Write(image) error = %v", err)
	}

	pdfPart, err := writer.CreateFormFile("files", "Build Plan.pdf")
	if err != nil {
		t.Fatalf("CreateFormFile(pdf) error = %v", err)
	}
	if _, err := pdfPart.Write([]byte("%PDF-1.4\n1 0 obj\n")); err != nil {
		t.Fatalf("Write(pdf) error = %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("Close(multipart writer) error = %v", err)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/graphs/execution/files", &body)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	handler.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusCreated {
		responseBody, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want 201, body = %s", recorder.Code, string(responseBody))
	}

	var created createGraphFilesResponse
	if err := json.NewDecoder(recorder.Body).Decode(&created); err != nil {
		t.Fatalf("Decode() error = %v", err)
	}
	if len(created.Created) != 2 {
		t.Fatalf("len(created.Created) = %d, want 2", len(created.Created))
	}

	canvas := performJSONRequest[graphCanvasResponse](t, handler, http.MethodGet, "/api/graph-canvas?graph=execution")
	if !slices.ContainsFunc(canvas.Nodes, func(node graph.GraphCanvasNode) bool {
		return node.PreviewKind == "image" && strings.HasPrefix(node.PreviewURL, "/api/files?path=")
	}) {
		t.Fatalf("canvas.Nodes = %#v, want image preview node", canvas.Nodes)
	}
	if !slices.ContainsFunc(canvas.Nodes, func(node graph.GraphCanvasNode) bool {
		return node.PreviewKind == "pdf" && strings.HasPrefix(node.PreviewURL, "/api/files?path=")
	}) {
		t.Fatalf("canvas.Nodes = %#v, want pdf preview node", canvas.Nodes)
	}

	var imagePreviewPath string
	for _, node := range canvas.Nodes {
		if node.PreviewKind == "image" {
			parsed, parseErr := url.Parse(node.PreviewURL)
			if parseErr != nil {
				t.Fatalf("url.Parse(%q) error = %v", node.PreviewURL, parseErr)
			}
			imagePreviewPath = parsed.Query().Get("path")
			break
		}
	}
	if strings.TrimSpace(imagePreviewPath) == "" {
		t.Fatal("image preview path = empty, want workspace file path")
	}

	fileRecorder := httptest.NewRecorder()
	fileRequest := httptest.NewRequest(http.MethodGet, "/api/files?path="+url.QueryEscape(imagePreviewPath), nil)
	handler.ServeHTTP(fileRecorder, fileRequest)
	if fileRecorder.Code != http.StatusOK {
		responseBody, _ := io.ReadAll(fileRecorder.Body)
		t.Fatalf("file status = %d, want 200, body = %s", fileRecorder.Code, string(responseBody))
	}
	if fileRecorder.Body.Len() == 0 {
		t.Fatal("file body length = 0, want uploaded bytes")
	}
}

// TestNewMuxGraphFileNoteSlugAvoidsStoreDocuments is the regression test for the
// disk-based slug uniquing: documents live in the store rather than as markdown
// files, so a graph-file note must skip a slug a store document already claims
// instead of colliding on create.
func TestNewMuxGraphFileNoteSlugAvoidsStoreDocuments(t *testing.T) {
	t.Parallel()

	root := createGraphCanvasHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	// A document already claims `execution/photo`, the id the upload would pick.
	performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPost, "/api/documents", map[string]any{
		"type":     "note",
		"id":       "execution/photo",
		"graph":    "execution",
		"fileName": "photo",
		"title":    "Photo",
	})

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("files", "photo.png")
	if err != nil {
		t.Fatalf("CreateFormFile() error = %v", err)
	}
	if _, err := part.Write([]byte("photo-bytes")); err != nil {
		t.Fatalf("Write() error = %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/graphs/execution/files", &body)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	handler.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusCreated {
		responseBody, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want 201, body = %s", recorder.Code, string(responseBody))
	}
	var created createGraphFilesResponse
	if err := json.NewDecoder(recorder.Body).Decode(&created); err != nil {
		t.Fatalf("Decode() error = %v", err)
	}
	if len(created.Created) != 1 {
		t.Fatalf("len(created.Created) = %d, want 1 (the slug must not collide with a store document)", len(created.Created))
	}
	if created.Created[0].ID != "execution/photo-2" {
		t.Fatalf("created id = %q, want execution/photo-2", created.Created[0].ID)
	}
}

// TestNewMuxServesWorkspaceFilesFromStoreThenDisk covers the serve-from-store
// contract for GET /api/files: an inlined asset is served from the store (with
// the row's mime) even though no file exists, a legacy NULL-content row and an
// untracked file fall back to disk, missing row + missing file is 404, and path
// traversal is rejected before any store lookup.
func TestNewMuxServesWorkspaceFilesFromStoreThenDisk(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	getFile := func(t *testing.T, pathValue string) *httptest.ResponseRecorder {
		t.Helper()

		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodGet, "/api/files?path="+url.QueryEscape(pathValue), nil)
		handler.ServeHTTP(recorder, request)
		return recorder
	}

	t.Run("serves inlined bytes from the store with the row mime and no file on disk", func(t *testing.T) {
		uploadRecorder := postMultipartFile(t, handler, "file", "store-served.png", []byte("store-bytes"))
		if uploadRecorder.Code != http.StatusCreated {
			body, _ := io.ReadAll(uploadRecorder.Body)
			t.Fatalf("upload status = %d, want 201, body = %s", uploadRecorder.Code, string(body))
		}

		var uploaded uploadFileResponse
		if err := json.NewDecoder(uploadRecorder.Body).Decode(&uploaded); err != nil {
			t.Fatalf("Decode() error = %v", err)
		}
		parsed, err := url.Parse(uploaded.URL)
		if err != nil {
			t.Fatalf("url.Parse(%q) error = %v", uploaded.URL, err)
		}
		assetPath := parsed.Query().Get("path")

		// The upload left no file behind, so a 200 can only come from the store.
		absolutePath := filepath.Join(root.FlowPath, filepath.FromSlash(assetPath))
		if _, statErr := os.Stat(absolutePath); !errors.Is(statErr, os.ErrNotExist) {
			t.Fatalf("Stat(%s) error = %v, want no file on disk", assetPath, statErr)
		}

		recorder := getFile(t, assetPath)
		if recorder.Code != http.StatusOK {
			body, _ := io.ReadAll(recorder.Body)
			t.Fatalf("GET %s status = %d, want 200, body = %s", assetPath, recorder.Code, string(body))
		}
		if got := recorder.Body.String(); got != "store-bytes" {
			t.Fatalf("body = %q, want store-bytes", got)
		}
		if contentType := recorder.Header().Get("Content-Type"); contentType != "image/png" {
			t.Fatalf("Content-Type = %q, want image/png from the row mime", contentType)
		}
	})

	t.Run("serves store bytes after the file behind the row is gone", func(t *testing.T) {
		// Simulate a purged disk: a file is written next to a row, the row is
		// inlined, then the file is removed. The store copy must win.
		assetPath := "data/uploads/row-deleted.png"
		absolutePath := filepath.Join(root.FlowPath, filepath.FromSlash(assetPath))
		if err := os.MkdirAll(filepath.Dir(absolutePath), 0o755); err != nil {
			t.Fatalf("MkdirAll() error = %v", err)
		}
		if err := os.WriteFile(absolutePath, []byte("disk-bytes"), 0o644); err != nil {
			t.Fatalf("WriteFile() error = %v", err)
		}

		if _, err := openHTTPAPIAttachmentStore(t, root).RecordAttachment(store.Attachment{
			Path: assetPath, Mime: "image/png", Content: []byte("inlined-bytes"),
		}); err != nil {
			t.Fatalf("RecordAttachment() error = %v", err)
		}
		if err := os.Remove(absolutePath); err != nil {
			t.Fatalf("Remove(%s) error = %v", assetPath, err)
		}

		recorder := getFile(t, assetPath)
		if recorder.Code != http.StatusOK {
			body, _ := io.ReadAll(recorder.Body)
			t.Fatalf("status = %d, want 200, body = %s", recorder.Code, string(body))
		}
		if got := recorder.Body.String(); got != "inlined-bytes" {
			t.Fatalf("body = %q, want the inlined bytes, not the deleted file", got)
		}
	})

	t.Run("falls back to disk for a legacy row with no bytes", func(t *testing.T) {
		assetPath := "data/uploads/legacy.png"
		absolutePath := filepath.Join(root.FlowPath, filepath.FromSlash(assetPath))
		if err := os.MkdirAll(filepath.Dir(absolutePath), 0o755); err != nil {
			t.Fatalf("MkdirAll() error = %v", err)
		}
		if err := os.WriteFile(absolutePath, []byte("legacy-disk-bytes"), 0o644); err != nil {
			t.Fatalf("WriteFile() error = %v", err)
		}
		if _, err := openHTTPAPIAttachmentStore(t, root).RecordAttachment(store.Attachment{
			Path: assetPath, Mime: "image/x-legacy",
		}); err != nil {
			t.Fatalf("RecordAttachment() error = %v", err)
		}

		recorder := getFile(t, assetPath)
		if recorder.Code != http.StatusOK {
			body, _ := io.ReadAll(recorder.Body)
			t.Fatalf("status = %d, want 200, body = %s", recorder.Code, string(body))
		}
		if got := recorder.Body.String(); got != "legacy-disk-bytes" {
			t.Fatalf("body = %q, want legacy-disk-bytes", got)
		}
		if contentType := recorder.Header().Get("Content-Type"); contentType != "image/x-legacy" {
			t.Fatalf("Content-Type = %q, want the row's mime", contentType)
		}
	})

	t.Run("serves an untracked on-disk file", func(t *testing.T) {
		assetPath := "data/uploads/untracked.png"
		absolutePath := filepath.Join(root.FlowPath, filepath.FromSlash(assetPath))
		if err := os.MkdirAll(filepath.Dir(absolutePath), 0o755); err != nil {
			t.Fatalf("MkdirAll() error = %v", err)
		}
		if err := os.WriteFile(absolutePath, []byte("untracked-bytes"), 0o644); err != nil {
			t.Fatalf("WriteFile() error = %v", err)
		}

		recorder := getFile(t, assetPath)
		if recorder.Code != http.StatusOK {
			body, _ := io.ReadAll(recorder.Body)
			t.Fatalf("status = %d, want 200, body = %s", recorder.Code, string(body))
		}
		if got := recorder.Body.String(); got != "untracked-bytes" {
			t.Fatalf("body = %q, want untracked-bytes", got)
		}
	})

	t.Run("missing row and missing file is 404", func(t *testing.T) {
		recorder := getFile(t, "data/uploads/absent.png")
		if recorder.Code != http.StatusNotFound {
			body, _ := io.ReadAll(recorder.Body)
			t.Fatalf("status = %d, want 404, body = %s", recorder.Code, string(body))
		}
	})

	t.Run("rejects traversal before any store lookup", func(t *testing.T) {
		recorder := getFile(t, "../outside.png")
		if recorder.Code != http.StatusBadRequest {
			body, _ := io.ReadAll(recorder.Body)
			t.Fatalf("status = %d, want 400 for traversal, body = %s", recorder.Code, string(body))
		}
	})
}

// TestNewMuxUploadRecordsAttachmentInStore covers durability finding M5 at the
// transport edge: POST /api/files writes the file and records it in the store's
// attachments table, linked to the document the upload names.
func TestNewMuxUploadRecordsAttachmentInStore(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	created := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPost, "/api/documents", map[string]any{
		"type":     "note",
		"id":       "notes/upload-target",
		"graph":    "notes",
		"fileName": "upload-target",
		"title":    "Upload target",
	})

	recorder := postMultipartFileForDocument(t, handler, "diagram.png", []byte("image-bytes"), created.Path)
	if recorder.Code != http.StatusCreated {
		responseBody, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want 201, body = %s", recorder.Code, string(responseBody))
	}

	var response uploadFileResponse
	if err := json.NewDecoder(recorder.Body).Decode(&response); err != nil {
		t.Fatalf("Decode() error = %v", err)
	}
	parsed, err := url.Parse(response.URL)
	if err != nil {
		t.Fatalf("url.Parse(%q) error = %v", response.URL, err)
	}
	assetPath := parsed.Query().Get("path")
	if assetPath == "" {
		t.Fatalf("upload response URL %q carries no asset path", response.URL)
	}

	database, err := store.Open(core.StorePathForFlowPath(root.FlowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	defer func() { _ = database.Close() }()

	attachment, err := database.GetAttachment(assetPath)
	if err != nil {
		t.Fatalf("GetAttachment(%s) error = %v", assetPath, err)
	}
	if attachment.DocumentID != created.ID {
		t.Fatalf("attachment.DocumentID = %q, want %q", attachment.DocumentID, created.ID)
	}
	if !strings.HasPrefix(attachment.Mime, "image/png") {
		t.Fatalf("attachment.Mime = %q, want an image/png type", attachment.Mime)
	}
}

func TestNewMuxUploadFileCreatesUniqueNamesAndRejectsInvalidInput(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	t.Run("successful upload returns file URL and persists content", func(t *testing.T) {
		recorder := postMultipartFile(t, handler, "file", "screenshot.png", []byte("fake-image-bytes"))
		if recorder.Code != http.StatusCreated {
			responseBody, _ := io.ReadAll(recorder.Body)
			t.Fatalf("status = %d, want 201, body = %s", recorder.Code, string(responseBody))
		}

		var created uploadFileResponse
		if err := json.NewDecoder(recorder.Body).Decode(&created); err != nil {
			t.Fatalf("Decode() error = %v", err)
		}
		if !strings.HasPrefix(created.URL, "/api/files?path=") {
			t.Fatalf("created.URL = %q, want /api/files?path=...", created.URL)
		}

		parsed, parseErr := url.Parse(created.URL)
		if parseErr != nil {
			t.Fatalf("url.Parse(%q) error = %v", created.URL, parseErr)
		}
		requireInlinedAttachment(t, root, parsed.Query().Get("path"), []byte("fake-image-bytes"))

		// Verify the asset is still reachable via GET /api/files.
		fileRecorder := httptest.NewRecorder()
		fileRequest := httptest.NewRequest(http.MethodGet, created.URL, nil)
		handler.ServeHTTP(fileRecorder, fileRequest)
		if fileRecorder.Code != http.StatusOK {
			t.Fatalf("GET %s status = %d, want 200", created.URL, fileRecorder.Code)
		}
		if fileRecorder.Body.Len() == 0 {
			t.Fatal("GET file body length = 0, want uploaded bytes")
		}
	})

	t.Run("duplicate filename creates unique name without overwriting", func(t *testing.T) {
		firstRecorder := postMultipartFile(t, handler, "file", "logo.png", []byte("first-image"))
		if firstRecorder.Code != http.StatusCreated {
			responseBody, _ := io.ReadAll(firstRecorder.Body)
			t.Fatalf("first upload status = %d, want 201, body = %s", firstRecorder.Code, string(responseBody))
		}

		var first uploadFileResponse
		if err := json.NewDecoder(firstRecorder.Body).Decode(&first); err != nil {
			t.Fatalf("Decode(first) error = %v", err)
		}
		firstParsed, err := url.Parse(first.URL)
		if err != nil {
			t.Fatalf("url.Parse(first) error = %v", err)
		}

		secondRecorder := postMultipartFile(t, handler, "file", "logo.png", []byte("second-image"))
		if secondRecorder.Code != http.StatusCreated {
			responseBody, _ := io.ReadAll(secondRecorder.Body)
			t.Fatalf("second upload status = %d, want 201, body = %s", secondRecorder.Code, string(responseBody))
		}

		var second uploadFileResponse
		if err := json.NewDecoder(secondRecorder.Body).Decode(&second); err != nil {
			t.Fatalf("Decode(second) error = %v", err)
		}
		secondParsed, err := url.Parse(second.URL)
		if err != nil {
			t.Fatalf("url.Parse(second) error = %v", err)
		}

		if first.URL == second.URL {
			t.Fatalf("duplicate upload returned same URL: %q", first.URL)
		}

		requireInlinedAttachment(t, root, firstParsed.Query().Get("path"), []byte("first-image"))
		requireInlinedAttachment(t, root, secondParsed.Query().Get("path"), []byte("second-image"))
	})

	t.Run("rejects request with no file field", func(t *testing.T) {
		var body bytes.Buffer
		writer := multipart.NewWriter(&body)
		// Add a form field that is NOT named "file".
		if err := writer.WriteField("other", "value"); err != nil {
			t.Fatalf("WriteField() error = %v", err)
		}
		if err := writer.Close(); err != nil {
			t.Fatalf("Close(writer) error = %v", err)
		}

		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/api/files", &body)
		request.Header.Set("Content-Type", writer.FormDataContentType())
		handler.ServeHTTP(recorder, request)

		if recorder.Code != http.StatusBadRequest {
			responseBody, _ := io.ReadAll(recorder.Body)
			t.Fatalf("status = %d, want 400, body = %s", recorder.Code, string(responseBody))
		}

		var payload errorResponse
		if err := json.NewDecoder(recorder.Body).Decode(&payload); err != nil {
			t.Fatalf("Decode() error = %v", err)
		}
		if !strings.Contains(payload.Error, "no file") {
			t.Fatalf("payload.Error = %q, want 'no file' message", payload.Error)
		}
	})

	t.Run("rejects request with invalid filename", func(t *testing.T) {
		recorder := postMultipartFile(t, handler, "file", ".", []byte("dot-name"))
		if recorder.Code != http.StatusBadRequest {
			responseBody, _ := io.ReadAll(recorder.Body)
			t.Fatalf("status = %d, want 400, body = %s", recorder.Code, string(responseBody))
		}

		var payload errorResponse
		if err := json.NewDecoder(recorder.Body).Decode(&payload); err != nil {
			t.Fatalf("Decode() error = %v", err)
		}
		if !strings.Contains(payload.Error, "invalid file name") {
			t.Fatalf("payload.Error = %q, want 'invalid file name' message", payload.Error)
		}
	})

	t.Run("rejects non-multipart request", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/api/files", strings.NewReader("plain text body"))
		request.Header.Set("Content-Type", "text/plain")
		handler.ServeHTTP(recorder, request)

		if recorder.Code != http.StatusBadRequest {
			responseBody, _ := io.ReadAll(recorder.Body)
			t.Fatalf("status = %d, want 400, body = %s", recorder.Code, string(responseBody))
		}
	})

	t.Run("sanitizes filename with special characters", func(t *testing.T) {
		recorder := postMultipartFile(t, handler, "file", "My Document (final) v2.0.png", []byte("special-name-content"))
		if recorder.Code != http.StatusCreated {
			responseBody, _ := io.ReadAll(recorder.Body)
			t.Fatalf("status = %d, want 201, body = %s", recorder.Code, string(responseBody))
		}

		var created uploadFileResponse
		if err := json.NewDecoder(recorder.Body).Decode(&created); err != nil {
			t.Fatalf("Decode() error = %v", err)
		}

		// The sanitized filename should only contain alphanumeric, dash, underscore, and a dot for extension.
		parsed, parseErr := url.Parse(created.URL)
		if parseErr != nil {
			t.Fatalf("url.Parse(%q) error = %v", created.URL, parseErr)
		}
		uploadedFile := filepath.Base(parsed.Query().Get("path"))
		if strings.Contains(uploadedFile, "(") || strings.Contains(uploadedFile, ")") || strings.Contains(uploadedFile, " ") {
			t.Fatalf("sanitized filename %q still contains special characters", uploadedFile)
		}
		if !strings.HasPrefix(uploadedFile, "my-document-final-v2-0") || !strings.HasSuffix(uploadedFile, ".png") {
			t.Fatalf("sanitized filename = %q, want my-document-final-v2-0*.png", uploadedFile)
		}
	})

	t.Run("uploads alongside document when documentPath is provided", func(t *testing.T) {
		var body bytes.Buffer
		writer := multipart.NewWriter(&body)
		part, err := writer.CreateFormFile("file", "diagram.png")
		if err != nil {
			t.Fatalf("CreateFormFile() error = %v", err)
		}
		if _, err := part.Write([]byte("document-adjacent-image")); err != nil {
			t.Fatalf("Write() error = %v", err)
		}
		if err := writer.Close(); err != nil {
			t.Fatalf("Close(writer) error = %v", err)
		}

		recorder := httptest.NewRecorder()
		docPathQuery := url.QueryEscape("data/content/notes/architecture.md")
		request := httptest.NewRequest(http.MethodPost, "/api/files?documentPath="+docPathQuery, &body)
		request.Header.Set("Content-Type", writer.FormDataContentType())
		handler.ServeHTTP(recorder, request)

		if recorder.Code != http.StatusCreated {
			responseBody, _ := io.ReadAll(recorder.Body)
			t.Fatalf("status = %d, want 201, body = %s", recorder.Code, string(responseBody))
		}

		var created uploadFileResponse
		if err := json.NewDecoder(recorder.Body).Decode(&created); err != nil {
			t.Fatalf("Decode() error = %v", err)
		}
		if !strings.HasPrefix(created.URL, "/api/files?path=") {
			t.Fatalf("created.URL = %q, want /api/files?path=...", created.URL)
		}

		parsed, parseErr := url.Parse(created.URL)
		if parseErr != nil {
			t.Fatalf("url.Parse(%q) error = %v", created.URL, parseErr)
		}
		parsedPath := parsed.Query().Get("path")
		if strings.HasPrefix(parsedPath, "data/uploads") {
			t.Fatalf("path = %q, should NOT be in uploads/ directory when documentPath is provided", parsedPath)
		}
		if !strings.Contains(parsedPath, "content/notes") {
			t.Fatalf("path = %q, should reference content/notes directory", parsedPath)
		}

		// The bytes live in the store under the document-adjacent path.
		requireInlinedAttachment(t, root, parsedPath, []byte("document-adjacent-image"))
	})

	t.Run("rejects invalid documentPath", func(t *testing.T) {
		var body bytes.Buffer
		writer := multipart.NewWriter(&body)
		part, err := writer.CreateFormFile("file", "photo.png")
		if err != nil {
			t.Fatalf("CreateFormFile() error = %v", err)
		}
		if _, err := part.Write([]byte("content")); err != nil {
			t.Fatalf("Write() error = %v", err)
		}
		if err := writer.Close(); err != nil {
			t.Fatalf("Close(writer) error = %v", err)
		}

		// Try path traversal.
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/api/files?documentPath=../outside", &body)
		request.Header.Set("Content-Type", writer.FormDataContentType())
		handler.ServeHTTP(recorder, request)
		if recorder.Code != http.StatusBadRequest {
			responseBody, _ := io.ReadAll(recorder.Body)
			t.Fatalf("status = %d, want 400, body = %s", recorder.Code, string(responseBody))
		}

		var payload errorResponse
		if err := json.NewDecoder(recorder.Body).Decode(&payload); err != nil {
			t.Fatalf("Decode() error = %v", err)
		}
		if !strings.Contains(payload.Error, "documentPath is invalid") {
			t.Fatalf("payload.Error = %q, want 'documentPath is invalid'", payload.Error)
		}
	})

	t.Run("persists binary content with null bytes correctly", func(t *testing.T) {
		content := []byte{0x00, 0x01, 0x02, 0xFF, 0xFE, 0x7F, 'A', 'B', 'C'}
		recorder := postMultipartFile(t, handler, "file", "binary.dat", content)
		if recorder.Code != http.StatusCreated {
			responseBody, _ := io.ReadAll(recorder.Body)
			t.Fatalf("status = %d, want 201, body = %s", recorder.Code, string(responseBody))
		}

		var created uploadFileResponse
		if err := json.NewDecoder(recorder.Body).Decode(&created); err != nil {
			t.Fatalf("Decode() error = %v", err)
		}

		parsed, parseErr := url.Parse(created.URL)
		if parseErr != nil {
			t.Fatalf("url.Parse(%q) error = %v", created.URL, parseErr)
		}
		requireInlinedAttachment(t, root, parsed.Query().Get("path"), content)
	})
}

// postMultipartFile creates a multipart POST request to /api/files and returns the recorder.
func TestSanitizeAssetFileNameHTTP(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name     string
		input    string
		expected string
	}{
		{name: "normal", input: "Screenshot.png", expected: "screenshot.png"},
		{name: "spaces", input: "My Photo.png", expected: "my-photo.png"},
		{name: "special chars", input: "hello@world!.jpg", expected: "helloworld.jpg"},
		{name: "empty", input: "", expected: "file.bin"},
		{name: "dots", input: "file.name.with.dots.png", expected: "file-name-with-dots.png"},
		{name: "mixed case", input: "MIXED_CASE-File.PNG", expected: "mixed_case-file.png"},
		{name: "leading/trailing spaces", input: "  spaced.png  ", expected: "spaced.png"},
		{name: "no extension", input: "README", expected: "readme.bin"},
		{name: "only special chars", input: "!!!@@@", expected: "file.bin"},
		{name: "all numbers", input: "12345.jpg", expected: "12345.jpg"},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			result := workspace.SanitizeAssetFileName(tt.input)
			if result != tt.expected {
				t.Fatalf("SanitizeAssetFileName(%q) = %q, want %q", tt.input, result, tt.expected)
			}
		})
	}
}

func TestMakeUniqueUploadFileNameHTTP(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()

	name1 := workspace.MakeUniqueFileName(dir, "photo.png")
	if name1 != "photo.png" {
		t.Fatalf("first call = %q, want photo.png", name1)
	}
	os.WriteFile(filepath.Join(dir, name1), []byte("first"), 0o644)

	name2 := workspace.MakeUniqueFileName(dir, "photo.png")
	if name2 != "photo-2.png" {
		t.Fatalf("second call = %q, want photo-2.png", name2)
	}
	os.WriteFile(filepath.Join(dir, name2), []byte("second"), 0o644)

	name3 := workspace.MakeUniqueFileName(dir, "photo.png")
	if name3 != "photo-3.png" {
		t.Fatalf("third call = %q, want photo-3.png", name3)
	}

	name4 := workspace.MakeUniqueFileName(dir, "other.png")
	if name4 != "other.png" {
		t.Fatalf("different name call = %q, want other.png", name4)
	}
}

func TestMakeUniqueUploadFileNameNoExtensionHTTP(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()

	name := workspace.MakeUniqueFileName(dir, "readme")
	if name != "readme.bin" {
		t.Fatalf("first call = %q, want readme.bin", name)
	}
	os.WriteFile(filepath.Join(dir, name), []byte("first"), 0o644)

	name = workspace.MakeUniqueFileName(dir, "readme")
	if name != "readme-2.bin" {
		t.Fatalf("second call = %q, want readme-2.bin", name)
	}
}

func postMultipartFile(t *testing.T, handler http.Handler, fieldName string, fileName string, content []byte) *httptest.ResponseRecorder {
	t.Helper()

	return postMultipartContent(t, handler, fieldName, fileName, content, "")
}

// postMultipartFileForDocument posts a file upload naming the document it belongs
// to, the way the editor does when inserting an asset beside a note.
func postMultipartFileForDocument(t *testing.T, handler http.Handler, fileName string, content []byte, documentPath string) *httptest.ResponseRecorder {
	t.Helper()

	return postMultipartContent(t, handler, "file", fileName, content, documentPath)
}

func postMultipartContent(t *testing.T, handler http.Handler, fieldName string, fileName string, content []byte, documentPath string) *httptest.ResponseRecorder {
	t.Helper()

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile(fieldName, fileName)
	if err != nil {
		t.Fatalf("CreateFormFile(%q, %q) error = %v", fieldName, fileName, err)
	}
	if _, err := part.Write(content); err != nil {
		t.Fatalf("Write(content) error = %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("Close(multipart writer) error = %v", err)
	}

	target := "/api/files"
	if documentPath != "" {
		target += "?documentPath=" + url.QueryEscape(documentPath)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, target, &body)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	handler.ServeHTTP(recorder, request)

	return recorder
}

func TestNewMuxGraphTreeDegradesGracefullyWhenIndexIsUnavailable(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	if err := os.Remove(root.IndexPath); err != nil {
		t.Fatalf("Remove(index) error = %v", err)
	}

	seedMalformedStoredDocumentForTest(t, root, "content/execution/broken.md", "broken", string(markdown.NoteType), "execution", "Broken")

	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	graphTree := performJSONRequest[graphTreeResponse](t, handler, http.MethodGet, "/api/graphs")
	if graphTree.Home.ID != "home" {
		t.Fatalf("graphTree.Home = %#v, want fallback home response", graphTree.Home)
	}
	// The index is missing, so the handler rebuilds it from the canonical store.
	// The undecodable record surfaces as a parse failure; valid graphs are still returned.
	if len(graphTree.Graphs) != 2 {
		t.Fatalf("len(graphTree.Graphs) = %d, want 2 graphs rebuilt from the store (execution, execution/parser)", len(graphTree.Graphs))
	}
}

// openHTTPAPIAttachmentStore opens a test workspace's canonical store.
func openHTTPAPIAttachmentStore(t *testing.T, root workspace.Root) *store.Store {
	t.Helper()

	database, err := store.Open(core.StorePathForFlowPath(root.FlowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })
	return database
}

// requireInlinedAttachment asserts an asset's bytes live in the store and that no
// file backs them on disk.
func requireInlinedAttachment(t *testing.T, root workspace.Root, relativePath string, want []byte) {
	t.Helper()

	attachment, err := openHTTPAPIAttachmentStore(t, root).GetAttachment(relativePath)
	if err != nil {
		t.Fatalf("GetAttachment(%s) error = %v", relativePath, err)
	}
	if !bytes.Equal(attachment.Content, want) {
		t.Fatalf("attachment.Content = %q, want %q", string(attachment.Content), string(want))
	}
	if _, statErr := os.Stat(filepath.Join(root.FlowPath, filepath.FromSlash(relativePath))); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("Stat(%s) error = %v, want no file on disk", relativePath, statErr)
	}
}

func createHTTPAPITestWorkspace(t *testing.T) workspace.Root {
	t.Helper()

	rootDir := t.TempDir()
	root, err := workspace.ResolveLocal(rootDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	if err := workspace.SaveWorkspaceConfig(root, config.Workspace{GUI: config.GUI{Port: 4812, PanelWidths: config.PanelWidths{LeftRatio: 0.31, RightRatio: 0.22}}}); err != nil {
		t.Fatalf("workspace.SaveWorkspaceConfig() error = %v", err)
	}

	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "notes", "architecture.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-1", Type: markdown.NoteType, Graph: "notes", Title: "Architecture"},
			Links:        []markdown.NodeLink{{Node: "note-2"}, {Node: "task-1"}},
		},
		Body: "Architecture body references [[task-1]].\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "notes", "follow-up.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-2", Type: markdown.NoteType, Graph: "notes", Title: "Follow Up"},
			Links:        []markdown.NodeLink{{Node: "note-1"}},
		},
		Body: "Follow up body\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "planning", "foundation.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "task-0", Type: markdown.TaskType, Graph: "planning", Title: "Foundation"},
			Status:       "Ready",
		},
		Body: "Foundation body\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "parser.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "task-1", Type: markdown.TaskType, Graph: "execution", Title: "Parser"},
			Status:       "Running",
			Links:        []markdown.NodeLink{{Node: "task-0"}, {Node: "note-1"}},
		},
		Body: "Parser body\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "release", "build.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-1", Type: markdown.CommandType, Graph: "release", Title: "Build"},
			Name:         "build",
			Links:        []markdown.NodeLink{{Node: "note-1"}},
			Run:          "go build ./cmd/flow",
		},
		Body: "Build release binary\n",
	})

	if err := core.RebuildIndex(core.RebuildIndexRequest{IndexPath: root.IndexPath, FlowPath: root.FlowPath}); err != nil {
		t.Fatalf("index.Rebuild() error = %v", err)
	}

	return root
}

func TestSearchAPISupportsQuerySyntaxAndReportsSyntaxErrors(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	results := performJSONRequest[[]index.SearchResult](t, handler, http.MethodGet, "/api/search?q=type:task%20AND%20title:Build")
	if len(results) != 1 || results[0].ID != "task-1" {
		t.Fatalf("search results = %#v, want task-1", results)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/search?q=title:(parser", nil)
	handler.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusBadRequest {
		body, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want 400, body = %s", recorder.Code, string(body))
	}

	var payload struct {
		Error    string `json:"error"`
		Position int    `json:"position"`
	}
	if err := json.NewDecoder(recorder.Body).Decode(&payload); err != nil {
		t.Fatalf("Decode() error = %v", err)
	}
	if !strings.Contains(payload.Error, "missing closing parenthesis") || payload.Position == 0 {
		t.Fatalf("payload = %#v, want a positioned missing-parenthesis error", payload)
	}
}

func TestNewMuxServesBacklinksFromDeclaredAndInlineReferences(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	backlinks := performJSONRequest[[]backlinkResponse](t, handler, http.MethodGet, "/api/backlinks?id=task-1")
	if len(backlinks) != 1 || backlinks[0].ID != "note-1" {
		t.Fatalf("backlinks = %#v, want note-1", backlinks)
	}
	if backlinks[0].Title != "Architecture" || backlinks[0].Graph != "notes" || backlinks[0].Type != "note" {
		t.Fatalf("backlink = %#v, want note title/graph/type", backlinks[0])
	}

	assertStatus(t, handler, http.MethodGet, "/api/backlinks", http.StatusBadRequest)
}

func createGraphTreeHTTPAPITestWorkspace(t *testing.T) workspace.Root {
	t.Helper()

	rootDir := t.TempDir()
	root, err := workspace.ResolveLocal(rootDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	if err := workspace.SaveWorkspaceConfig(root, config.Workspace{GUI: config.GUI{Port: 4812, PanelWidths: config.PanelWidths{LeftRatio: 0.31, RightRatio: 0.22}}}); err != nil {
		t.Fatalf("workspace.SaveWorkspaceConfig() error = %v", err)
	}
	writeStoredHomeBodyForTest(t, root, "# Home\n")

	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "build.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "task-1", Type: markdown.TaskType, Graph: "wrong", Title: "Build", Description: "Build graph task"},
			Status:       "Ready",
		},
		Body: "Build body\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "parser", "parse.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-1", Type: markdown.CommandType, Graph: "wrong", Title: "Parse", Description: "Parse command"},
			Name:         "parse",
			Run:          "./parse.sh",
		},
		Body: "Parse body\n",
	})

	if err := core.RebuildIndex(core.RebuildIndexRequest{IndexPath: root.IndexPath, FlowPath: root.FlowPath}); err != nil {
		t.Fatalf("index.Rebuild() error = %v", err)
	}

	return root
}

func createHTTPAPITestWorkspaceWithoutIndex(t *testing.T) workspace.Root {
	t.Helper()

	root := createHTTPAPITestWorkspace(t)
	if err := os.Remove(root.IndexPath); err != nil {
		t.Fatalf("Remove(index) error = %v", err)
	}

	return root
}

func createCalendarHTTPAPITestWorkspace(t *testing.T) workspace.Root {
	t.Helper()

	rootDir := t.TempDir()
	root, err := workspace.ResolveLocal(rootDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	if err := workspace.SaveWorkspaceConfig(root, config.Workspace{GUI: config.GUI{Port: 4812, PanelWidths: config.PanelWidths{LeftRatio: 0.31, RightRatio: 0.22}}}); err != nil {
		t.Fatalf("workspace.SaveWorkspaceConfig() error = %v", err)
	}
	writeStoredHomeTitleAndBodyForTest(t, root, "Home", "\n## 2026-04-19\nHome planning\n")

	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "overview.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-1", Type: markdown.NoteType, Graph: "execution", Title: "Overview"},
		},
		Body: "## 2026-04-19\nExecution note\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "planning", "task.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "task-1", Type: markdown.TaskType, Graph: "planning", Title: "Task"},
			Status:       "Ready",
		},
		Body: "## 2026-04-20\nPlanning task\n",
	})

	if err := core.RebuildIndex(core.RebuildIndexRequest{IndexPath: root.IndexPath, FlowPath: root.FlowPath}); err != nil {
		t.Fatalf("index.Rebuild() error = %v", err)
	}

	return root
}

func createGraphCanvasHTTPAPITestWorkspace(t *testing.T) workspace.Root {
	t.Helper()

	rootDir := t.TempDir()
	root, err := workspace.ResolveLocal(rootDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	if err := workspace.SaveWorkspaceConfig(root, config.Workspace{GUI: config.GUI{Port: 4812, PanelWidths: config.PanelWidths{LeftRatio: 0.31, RightRatio: 0.22}}}); err != nil {
		t.Fatalf("workspace.SaveWorkspaceConfig() error = %v", err)
	}

	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "planning", "foundation.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "task-0", Type: markdown.TaskType, Graph: "planning", Title: "Foundation"},
		},
		Body: "Foundation body\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "overview.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-1", Type: markdown.NoteType, Graph: "execution", Title: "Overview", Description: "Execution overview"},
			Links:        []markdown.NodeLink{{Node: "cmd-1"}},
		},
		Body: "Overview body with [[execution/parser > Parser Details]] and [[release > Launch]].\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "build.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "task-1", Type: markdown.TaskType, Graph: "execution", Title: "Build"},
			Links:        []markdown.NodeLink{{Node: "note-1"}},
		},
		Body: "Build body\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "parser", "details.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-2", Type: markdown.NoteType, Graph: "execution/parser", Title: "Parser Details"},
			Links:        []markdown.NodeLink{{Node: "note-1"}},
		},
		Body: "Parser details\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "parser", "run.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-1", Type: markdown.CommandType, Graph: "execution/parser", Title: "Run Parser"},
			Name:         "parser",
			Run:          "./parser.sh",
		},
		Body: "Run parser\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "release", "launch.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-3", Type: markdown.NoteType, Graph: "release", Title: "Launch"},
		},
		Body: "Launch body\n",
	})

	if err := core.RebuildIndex(core.RebuildIndexRequest{IndexPath: root.IndexPath, FlowPath: root.FlowPath}); err != nil {
		t.Fatalf("index.Rebuild() error = %v", err)
	}

	if err := workspace.WriteGraphLayoutPositions(root, []store.GraphLayoutPosition{{
		GraphPath:  "execution",
		DocumentID: "note-1",
		X:          640,
		Y:          180,
	}}); err != nil {
		t.Fatalf("WriteGraphLayoutPositions() error = %v", err)
	}

	return root
}

func graphCanvasNodeByID(t *testing.T, nodes []graph.GraphCanvasNode, id string) graph.GraphCanvasNode {
	t.Helper()

	for _, node := range nodes {
		if node.ID == id {
			return node
		}
	}

	t.Fatalf("graph canvas nodes missing %q in %#v", id, nodes)
	return graph.GraphCanvasNode{}
}

func graphTreeNodeByPath(t *testing.T, graphs []graphTreeNodeResponse, graphPath string) graphTreeNodeResponse {
	t.Helper()

	for _, node := range graphs {
		if node.GraphPath == graphPath {
			return node
		}
	}

	t.Fatalf("graph tree missing node %q in %#v", graphPath, graphs)
	return graphTreeNodeResponse{}
}

func assertGraphCanvasEdgeIDs(t *testing.T, edges []graph.GraphCanvasEdge, want []string) {
	t.Helper()

	got := make([]string, 0, len(edges))
	for _, edge := range edges {
		got = append(got, edge.ID)
	}

	if !slices.Equal(got, want) {
		t.Fatalf("edge ids = %#v, want %#v", got, want)
	}
}

// loadStoredDocumentForTest reads a document from the canonical store by its
// `.flow`-relative path, reporting whether it exists.
func loadStoredDocumentForTest(t *testing.T, root workspace.Root, relativePath string) (markdown.Document, bool) {
	t.Helper()

	documents, err := workspace.LoadDocuments(root.FlowPath)
	if err != nil {
		t.Fatalf("LoadDocuments() error = %v", err)
	}
	for _, item := range documents {
		if item.Path == relativePath {
			return item.Document, true
		}
	}
	return nil, false
}

// assertStoredDocumentAbsentForTest fails when a document is still stored at
// the given `.flow`-relative path.
func assertStoredDocumentAbsentForTest(t *testing.T, root workspace.Root, relativePath string) {
	t.Helper()

	if _, found := loadStoredDocumentForTest(t, root, relativePath); found {
		t.Fatalf("document %s is still present in the store", relativePath)
	}
}

// writeWorkspaceDocument seeds a document into the canonical store at the given
// `.flow`-relative path. Adapter tests use the store as the source of truth, so
// no Markdown file is written: reads, the graph tree, search, node views, and
// edge violations all resolve from `flow.db`.
func writeWorkspaceDocument(t *testing.T, path string, document markdown.Document) {
	t.Helper()

	flowPath, storeRelativePath := flowPathAndStoreRelativePathForTest(t, path)
	seedStoredDocumentForTest(t, flowPath, storeRelativePath, document)
}

// writeWorkspaceMarkdownFile materializes a Markdown file on disk. Only tests
// that exercise the export/archive/asset surfaces (which legitimately touch the
// filesystem) should use this; content fixtures must go through the store.
func writeWorkspaceMarkdownFile(t *testing.T, path string, document markdown.Document) {
	t.Helper()

	data, err := markdown.SerializeDocument(document)
	if err != nil {
		t.Fatalf("SerializeDocument() error = %v", err)
	}

	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}

	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}
}

// flowPathAndStoreRelativePathForTest splits a test document path of the form
// `<flowPath>/data/content/...` into the `.flow` directory and the data-relative
// store path.
func flowPathAndStoreRelativePathForTest(t *testing.T, path string) (string, string) {
	t.Helper()

	slash := filepath.ToSlash(path)
	marker := "/data/"
	index := strings.Index(slash, marker)
	if index < 0 {
		t.Fatalf("test document path %q is not inside the workspace data directory", path)
	}
	return slash[:index], slash[index+len(marker):]
}

// writeStoredHomeBodyForTest upserts the canonical home document body in the
// store. Home is store-sourced like every other document; no markdown is
// written.
func writeStoredHomeBodyForTest(t *testing.T, root workspace.Root, body string) {
	t.Helper()

	writeStoredHomeTitleAndBodyForTest(t, root, "", body)
}

// writeStoredHomeTitleAndBodyForTest upserts the canonical home document with an
// optional title.
func writeStoredHomeTitleAndBodyForTest(t *testing.T, root workspace.Root, title string, body string) {
	t.Helper()

	home := markdown.HomeDocument{
		Metadata: markdown.CommonFields{ID: "home", Type: markdown.HomeType, Title: title},
		Body:     body,
	}
	record, err := core.StoreDocumentFromMarkdown("home.md", home)
	if err != nil {
		t.Fatalf("StoreDocumentFromMarkdown(home) error = %v", err)
	}

	database, err := store.Open(core.StorePathForFlowPath(root.FlowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	defer func() { _ = database.Close() }()

	if _, err := database.GetDocument("home"); err == nil {
		if _, err := database.UpdateDocument(record); err != nil {
			t.Fatalf("UpdateDocument(home) error = %v", err)
		}
		return
	} else if !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("GetDocument(home) error = %v", err)
	}

	if _, err := database.CreateDocument(record); err != nil {
		t.Fatalf("CreateDocument(home) error = %v", err)
	}
}

// seedMalformedStoredDocumentForTest inserts a store row with an undecodable
// body so projections can be tested against a broken record.
func seedMalformedStoredDocumentForTest(t *testing.T, root workspace.Root, storeRelativePath string, id string, docType string, graph string, title string) {
	t.Helper()

	database, err := store.Open(core.StorePathForFlowPath(root.FlowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	defer func() { _ = database.Close() }()

	if _, err := database.CreateDocument(store.Document{
		ID:            id,
		Type:          docType,
		Graph:         graph,
		Title:         title,
		BodyJSON:      "{not-valid-json",
		ContentFormat: store.DefaultContentFormat,
		Path:          storeRelativePath,
	}); err != nil {
		t.Fatalf("CreateDocument(%s) error = %v", storeRelativePath, err)
	}
}

// seedStoredDocumentForTest writes one document directly into `flow.db` at the
// given `.flow` directory and data-relative path.
func seedStoredDocumentForTest(t *testing.T, flowPath string, storeRelativePath string, document markdown.Document) {
	t.Helper()

	record, err := core.StoreDocumentFromMarkdown(storeRelativePath, document)
	if err != nil {
		t.Fatalf("StoreDocumentFromMarkdown() error = %v", err)
	}

	database, err := store.Open(core.StorePathForFlowPath(flowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	defer func() { _ = database.Close() }()

	if _, err := database.CreateDocument(record); err != nil {
		t.Fatalf("CreateDocument(%s) error = %v", storeRelativePath, err)
	}
}

func performJSONRequest[T any](t *testing.T, handler http.Handler, method string, path string) T {
	t.Helper()

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(method, path, nil)
	handler.ServeHTTP(recorder, request)

	if recorder.Code < 200 || recorder.Code >= 300 {
		body, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want 2xx, body = %s", recorder.Code, string(body))
	}

	var value T
	if err := json.NewDecoder(recorder.Body).Decode(&value); err != nil {
		t.Fatalf("Decode() error = %v", err)
	}

	return value
}

func performJSONRequestWithBody[T any](t *testing.T, handler http.Handler, method string, path string, body any) T {
	t.Helper()

	data, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("json.Marshal() error = %v", err)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(method, path, bytes.NewReader(data))
	request.Header.Set("Content-Type", "application/json")
	handler.ServeHTTP(recorder, request)

	if recorder.Code < 200 || recorder.Code >= 300 {
		responseBody, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want 2xx, body = %s", recorder.Code, string(responseBody))
	}

	var value T
	if err := json.NewDecoder(recorder.Body).Decode(&value); err != nil {
		t.Fatalf("Decode() error = %v", err)
	}

	return value
}

func performRawRequest(t *testing.T, handler http.Handler, method string, path string) map[string]any {
	t.Helper()

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(method, path, nil)
	handler.ServeHTTP(recorder, request)

	if recorder.Code < 200 || recorder.Code >= 300 {
		body, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want 2xx, body = %s", recorder.Code, string(body))
	}

	var payload map[string]any
	if err := json.NewDecoder(recorder.Body).Decode(&payload); err != nil {
		t.Fatalf("Decode() error = %v", err)
	}

	return payload
}

func performRawRequestWithBody(t *testing.T, handler http.Handler, method string, path string, body any) map[string]any {
	t.Helper()

	data, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("json.Marshal() error = %v", err)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(method, path, bytes.NewReader(data))
	request.Header.Set("Content-Type", "application/json")
	handler.ServeHTTP(recorder, request)

	if recorder.Code < 200 || recorder.Code >= 300 {
		responseBody, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want 2xx, body = %s", recorder.Code, string(responseBody))
	}

	var value map[string]any
	if err := json.NewDecoder(recorder.Body).Decode(&value); err != nil {
		t.Fatalf("Decode() error = %v", err)
	}

	return value
}

func performRawRequestArray(t *testing.T, handler http.Handler, method string, path string) []any {
	t.Helper()

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(method, path, nil)
	handler.ServeHTTP(recorder, request)

	if recorder.Code < 200 || recorder.Code >= 300 {
		body, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status = %d, want 2xx, body = %s", recorder.Code, string(body))
	}

	var payload []any
	if err := json.NewDecoder(recorder.Body).Decode(&payload); err != nil {
		t.Fatalf("Decode() error = %v", err)
	}

	return payload
}

func assertStatus(t *testing.T, handler http.Handler, method string, path string, want int) {
	t.Helper()

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(method, path, nil)
	handler.ServeHTTP(recorder, request)

	if recorder.Code != want {
		body, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status(%s %s) = %d, want %d, body = %s", method, path, recorder.Code, want, string(body))
	}
}

func assertStatusWithBody(t *testing.T, handler http.Handler, method string, path string, body any, want int) {
	t.Helper()

	data, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("json.Marshal() error = %v", err)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(method, path, bytes.NewReader(data))
	request.Header.Set("Content-Type", "application/json")
	handler.ServeHTTP(recorder, request)

	if recorder.Code != want {
		responseBody, _ := io.ReadAll(recorder.Body)
		t.Fatalf("status(%s %s) = %d, want %d, body = %s", method, path, recorder.Code, want, string(responseBody))
	}
}

func containsRootDiv(body string) bool {
	return body != "" && (contains(body, `<div id="root"></div>`) || contains(body, `<div id="root"></div`))
}

func assertJSONHasPath(t *testing.T, payload map[string]any, path string) {
	t.Helper()

	if _, ok := lookupJSONPath(payload, path); !ok {
		t.Fatalf("json payload missing path %q in %#v", path, payload)
	}
}

func assertJSONMissingPath(t *testing.T, payload map[string]any, path string) {
	t.Helper()

	if value, ok := lookupJSONPath(payload, path); ok {
		t.Fatalf("json payload unexpectedly contains path %q with value %#v", path, value)
	}
}

func assertJSONArrayHasPath(t *testing.T, payload []any, index int, path string) {
	t.Helper()

	if index < 0 || index >= len(payload) {
		t.Fatalf("json array missing index %d in %#v", index, payload)
	}

	value, ok := payload[index].(map[string]any)
	if !ok {
		t.Fatalf("json array item %d is not an object: %#v", index, payload[index])
	}

	assertJSONHasPath(t, value, path)
}

func assertJSONArrayMissingPath(t *testing.T, payload []any, index int, path string) {
	t.Helper()

	if index < 0 || index >= len(payload) {
		t.Fatalf("json array missing index %d in %#v", index, payload)
	}

	value, ok := payload[index].(map[string]any)
	if !ok {
		t.Fatalf("json array item %d is not an object: %#v", index, payload[index])
	}

	assertJSONMissingPath(t, value, path)
}

func lookupJSONPath(value any, path string) (any, bool) {
	current := value
	for _, segment := range strings.Split(path, ".") {
		switch typed := current.(type) {
		case map[string]any:
			next, ok := typed[segment]
			if !ok {
				return nil, false
			}
			current = next
		case []any:
			index := -1
			for cursor := range typed {
				if fmt.Sprint(cursor) == segment {
					index = cursor
					break
				}
			}
			if index < 0 {
				return nil, false
			}
			current = typed[index]
		default:
			return nil, false
		}
	}

	return current, true
}

func contains(body string, needle string) bool {
	return len(body) >= len(needle) && (body == needle || ioContains(body, needle))
}

func ioContains(body string, needle string) bool {
	for index := 0; index+len(needle) <= len(body); index++ {
		if body[index:index+len(needle)] == needle {
			return true
		}
	}

	return false
}

// TestNewMuxLinksAPIAddsAndRemovesInlineLink tests POST /api/links and DELETE /api/links.
func TestNewMuxLinksAPIAddsAndRemovesInlineLink(t *testing.T) {
	t.Parallel()

	root := createReferencesAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	// Add a link from note-1 to note-2 with context and relationship tag metadata.
	resp := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPost, "/api/links", map[string]any{
		"fromId":        "note-1",
		"toId":          "note-2",
		"context":       "informs",
		"relationships": []string{"depends_on", "blocks"},
	})
	found := false
	for _, link := range resp.Links {
		if link.Node == "note-2" && link.Context == "informs" && len(link.Relationships) == 2 && link.Relationships[0] == "depends_on" && link.Relationships[1] == "blocks" {
			found = true
		}
	}
	if !found {
		t.Fatalf("link to note-2 with metadata not found in note-1: %#v", resp.Links)
	}

	// Update the link metadata via PATCH.
	respPatch := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPatch, "/api/links", map[string]any{
		"fromId":        "note-1",
		"toId":          "note-2",
		"context":       "runtime dependency",
		"relationships": []string{"depends_on", "references"},
	})
	found = false
	for _, link := range respPatch.Links {
		if link.Node == "note-2" && link.Context == "runtime dependency" && len(link.Relationships) == 2 && link.Relationships[0] == "depends_on" && link.Relationships[1] == "references" {
			found = true
		}
	}
	if !found {
		t.Fatalf("patched link metadata not found in note-1: %#v", respPatch.Links)
	}

	// Remove the link.
	resp2 := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodDelete, "/api/links", map[string]any{
		"fromId": "note-1",
		"toId":   "note-2",
	})
	for _, link := range resp2.Links {
		if link.Node == "note-2" {
			t.Fatalf("link to note-2 still present after removal: %#v", resp2.Links)
		}
	}

	// Add a link with empty context.
	resp3 := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPost, "/api/links", map[string]any{
		"fromId": "note-1",
		"toId":   "note-2",
	})
	found = false
	for _, link := range resp3.Links {
		if link.Node == "note-2" && link.Context == "" && len(link.Relationships) == 0 {
			found = true
		}
	}
	if !found {
		t.Fatalf("link to note-2 with empty context not found in note-1: %#v", resp3.Links)
	}
}

// TestNewMuxLinksAPIValidation tests validation for /api/links.
func TestNewMuxLinksAPIValidation(t *testing.T) {
	t.Parallel()

	root := createReferencesAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	// Missing fromId
	assertStatusWithBody(t, handler, http.MethodPost, "/api/links", map[string]any{"toId": "note-2"}, http.StatusBadRequest)
	// Missing toId
	assertStatusWithBody(t, handler, http.MethodPost, "/api/links", map[string]any{"fromId": "note-1"}, http.StatusBadRequest)
	// Remove with missing fromId
	assertStatusWithBody(t, handler, http.MethodDelete, "/api/links", map[string]any{"toId": "note-2"}, http.StatusBadRequest)
	// Remove with missing toId
	assertStatusWithBody(t, handler, http.MethodDelete, "/api/links", map[string]any{"fromId": "note-1"}, http.StatusBadRequest)
}

// createReferencesAPITestWorkspace creates a workspace with two notes for references API tests
func createReferencesAPITestWorkspace(t *testing.T) workspace.Root {
	t.Helper()

	rootDir := t.TempDir()
	root, err := workspace.ResolveLocal(rootDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "overview.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-1", Type: markdown.NoteType, Graph: "execution", Title: "Overview"},
		},
		Body: "Overview body\n",
	})
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "details.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-2", Type: markdown.NoteType, Graph: "execution", Title: "Details"},
		},
		Body: "Details body\n",
	})

	if err := core.RebuildIndex(core.RebuildIndexRequest{IndexPath: root.IndexPath, FlowPath: root.FlowPath}); err != nil {
		t.Fatalf("index.Rebuild() error = %v", err)
	}

	return root
}

func TestNewMuxNodeViewReturnsNodeForID(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	view := performJSONRequest[index.NodeView](t, handler, http.MethodGet, "/api/node-view?id=note-1")
	if view.ID != "note-1" {
		t.Fatalf("view.ID = %q, want note-1", view.ID)
	}
	if view.Title != "Architecture" {
		t.Fatalf("view.Title = %q, want Architecture", view.Title)
	}
	if view.Role != "context" {
		t.Fatalf("view.Role = %q, want context", view.Role)
	}
}

func TestNewMuxNodeViewFiltersbyGraph(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	view := performJSONRequest[index.NodeView](t, handler, http.MethodGet, "/api/node-view?id=note-1&graph=notes")
	if view.Graph != "notes" {
		t.Fatalf("view.Graph = %q, want notes", view.Graph)
	}
}

func TestNewMuxNodeViewMissingIDReturns400(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	assertStatus(t, handler, http.MethodGet, "/api/node-view", http.StatusBadRequest)
}

func TestNewMuxNodeViewUnknownIDReturns404(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	assertStatus(t, handler, http.MethodGet, "/api/node-view?id=does-not-exist", http.StatusNotFound)
}
