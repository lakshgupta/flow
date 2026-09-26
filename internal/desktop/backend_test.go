package desktop

import (
	"bytes"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/lex/flow/internal/config"
	"github.com/lex/flow/internal/core"
	"github.com/lex/flow/internal/httpapi"
	"github.com/lex/flow/internal/index"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
	"github.com/lex/flow/internal/workspace"
)

func TestBackendCreateDocumentRebuildsIndex(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	created, err := backend.CreateDocument(core.CreateDocumentRequest{
		Type:        markdown.NoteType,
		FeatureSlug: "release",
		FileName:    "desktop-plan",
		ID:          "note-2",
		Graph:       "release",
		Title:       "Desktop Plan",
		Body:        "Desktop plan body\n",
	})
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if created.Path != "data/content/release/desktop-plan.md" {
		t.Fatalf("CreateDocument() path = %q, want data/content/release/desktop-plan.md", created.Path)
	}

	results, err := index.Search(root.IndexPath, "desktop", 10)
	if err != nil {
		t.Fatalf("index.Search() error = %v", err)
	}
	if len(results) != 1 || results[0].ID != "note-2" {
		t.Fatalf("search results = %#v, want note-2 match", results)
	}
	stored, err := readDesktopBackendDocument(t, filepath.Join(root.FlowPath, "data", "content", "release", "desktop-plan.md"))
	if err != nil {
		t.Fatalf("stored created document error = %v", err)
	}
	if stored.ID() != "note-2" {
		t.Fatalf("stored document id = %q, want note-2", stored.ID())
	}
}

func TestBackendUpdateAndDeleteDocumentReuseCoreWorkflows(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)
	title := "Parser Updated"
	fileName := "parser-updated"

	updated, err := backend.UpdateDocument(core.UpdateDocumentRequest{
		DocumentID: "task-1",
		Patch: core.UpdateDocumentPatch{
			Title:    &title,
			FileName: &fileName,
		},
	})
	if err != nil {
		t.Fatalf("UpdateDocument() error = %v", err)
	}
	if updated.Path != "data/content/execution/parser-updated.md" {
		t.Fatalf("UpdateDocument() path = %q, want data/content/execution/parser-updated.md", updated.Path)
	}

	deletedPath, strippedReferences, err := backend.DeleteDocument(core.DeleteDocumentRequest{DocumentID: "task-1"})
	if err != nil {
		t.Fatalf("DeleteDocument() error = %v", err)
	}
	if deletedPath != "data/content/execution/parser-updated.md" {
		t.Fatalf("DeleteDocument() path = %q, want data/content/execution/parser-updated.md", deletedPath)
	}
	if strippedReferences != nil {
		t.Fatalf("DeleteDocument() strippedReferences = %v, want nil for plain delete", strippedReferences)
	}
	if _, err := os.Stat(filepath.Join(root.FlowPath, "data", "content", "execution", "parser-updated.md")); !os.IsNotExist(err) {
		t.Fatalf("Stat(deleted file) error = %v, want not exist", err)
	}
}

// TestBackendForceDeleteDocumentReturnsStrippedReferences verifies that a force
// delete surfaces the referencer paths modified by the strip through the
// desktop backend.
func TestBackendForceDeleteDocumentReturnsStrippedReferences(t *testing.T) {
	t.Parallel()

	root, err := workspace.ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	// note-1 references task-1 via [[task-1]], so a plain delete is blocked and
	// a force delete strips the dangling reference.
	writeDesktopBackendDocument(t, filepath.Join(root.FlowPath, "data", "content", "notes", "architecture.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-1", Type: markdown.NoteType, Graph: "notes", Title: "Architecture"},
		},
		Body: "Architecture body references [[task-1]].\n",
	})
	writeDesktopBackendDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "parser.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "task-1", Type: markdown.TaskType, Graph: "execution", Title: "Parser"},
			Status:       "Running",
		},
		Body: "Parser body\n",
	})

	if err := core.RebuildIndex(core.RebuildIndexRequest{IndexPath: root.IndexPath, FlowPath: root.FlowPath}); err != nil {
		t.Fatalf("core.RebuildIndex() error = %v", err)
	}

	backend := NewBackend(root)
	deletedPath, strippedReferences, err := backend.DeleteDocument(core.DeleteDocumentRequest{DocumentID: "task-1", Force: true})
	if err != nil {
		t.Fatalf("DeleteDocument() error = %v", err)
	}
	if deletedPath != "data/content/execution/parser.md" {
		t.Fatalf("DeleteDocument() path = %q, want data/content/execution/parser.md", deletedPath)
	}
	if len(strippedReferences) != 1 || strippedReferences[0] != "data/content/notes/architecture.md" {
		t.Fatalf("DeleteDocument() strippedReferences = %v, want data/content/notes/architecture.md", strippedReferences)
	}

	// The deleted node is gone from the store.
	assertDesktopDocumentAbsent(t, root, "data/content/execution/parser.md")

	// The referencer's body no longer contains the dangling reference.
	referencer, err := readDesktopBackendDocument(t, filepath.Join(root.FlowPath, "data", "content", "notes", "architecture.md"))
	if err != nil {
		t.Fatalf("readDesktopBackendDocument() error = %v", err)
	}
	if strings.Contains(referencer.BodyContent(), "[[task-1]]") {
		t.Fatalf("referencer body = %q, want [[task-1]] stripped", referencer.BodyContent())
	}
}

// readDesktopBackendDocument reads a document from the canonical store by its
// absolute data path. Desktop tests assert against the store because content
// lives there, not in markdown files.
func readDesktopBackendDocument(t *testing.T, path string) (markdown.Document, error) {
	t.Helper()

	flowPath, relativePath, err := desktopFlowPathForDataPath(path)
	if err != nil {
		return nil, err
	}
	documents, err := workspace.LoadDocuments(flowPath)
	if err != nil {
		return nil, err
	}
	for _, item := range documents {
		if item.Path == relativePath {
			return item.Document, nil
		}
	}
	return nil, fmt.Errorf("document %s not found in store", relativePath)
}

// assertDesktopDocumentAbsent fails when a document is still stored at the
// given absolute data path.
func assertDesktopDocumentAbsent(t *testing.T, root workspace.Root, relativePath string) {
	t.Helper()

	documents, err := workspace.LoadDocuments(root.FlowPath)
	if err != nil {
		t.Fatalf("LoadDocuments() error = %v", err)
	}
	for _, item := range documents {
		if item.Path == relativePath {
			t.Fatalf("document %s is still present in the store", relativePath)
		}
	}
}

// desktopFlowPathForDataPath splits an absolute path inside `.flow/data` into
// the `.flow` directory and the path relative to it.
func desktopFlowPathForDataPath(path string) (string, string, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", "", fmt.Errorf("resolve document path: %w", err)
	}
	marker := string(os.PathSeparator) + workspace.DirName + string(os.PathSeparator)
	index := strings.LastIndex(abs, marker)
	if index < 0 {
		return "", "", fmt.Errorf("document path is not inside %s: %s", workspace.DirName, path)
	}
	flowPath := abs[:index] + string(os.PathSeparator) + workspace.DirName
	relativePath, err := filepath.Rel(flowPath, abs)
	if err != nil {
		return "", "", fmt.Errorf("resolve relative document path: %w", err)
	}
	return flowPath, filepath.ToSlash(relativePath), nil
}

func TestBackendReadQueriesExposeWorkspaceState(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	workspaceConfig, err := backend.WorkspaceConfig()
	if err != nil {
		t.Fatalf("WorkspaceConfig() error = %v", err)
	}
	if workspaceConfig.GUI.Port != 4317 {
		t.Fatalf("WorkspaceConfig().GUI.Port = %d, want default 4317", workspaceConfig.GUI.Port)
	}

	documents, err := backend.Documents()
	if err != nil {
		t.Fatalf("Documents() error = %v", err)
	}
	if len(documents) != 2 {
		t.Fatalf("len(Documents()) = %d, want 2", len(documents))
	}

	results, err := backend.Search("Parser", 10)
	if err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	if len(results) != 1 || results[0].ID != "task-1" {
		t.Fatalf("Search() results = %#v, want task-1 match", results)
	}

	nodeView, err := backend.NodeView("task-1", "execution")
	if err != nil {
		t.Fatalf("NodeView() error = %v", err)
	}
	if nodeView.Title != "Parser" || nodeView.Graph != "execution" {
		t.Fatalf("NodeView() = %#v, want execution parser node", nodeView)
	}

	canvas, err := backend.GraphCanvas("execution")
	if err != nil {
		t.Fatalf("GraphCanvas() error = %v", err)
	}
	if canvas.View.SelectedGraph != "execution" {
		t.Fatalf("GraphCanvas().View.SelectedGraph = %q, want execution", canvas.View.SelectedGraph)
	}
	if len(canvas.View.Nodes) == 0 {
		t.Fatal("GraphCanvas().View.Nodes = empty, want visible nodes")
	}
}

// TestBackendSetRootRedirectsWritesToNewWorkspace verifies that after an
// in-place workspace switch (SetRoot), Wails-bound mutations land in the newly
// selected workspace instead of the launch-time one — the desktop-app write
// path for the GUI workspace selector.
func TestBackendSetRootRedirectsWritesToNewWorkspace(t *testing.T) {
	t.Parallel()

	firstRoot := createDesktopBackendTestWorkspace(t)
	secondRoot := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(firstRoot)

	// A write before the switch lands in the first workspace.
	before, err := backend.CreateDocument(core.CreateDocumentRequest{
		Type:        markdown.NoteType,
		FeatureSlug: "release",
		FileName:    "before-switch",
		ID:          "note-before",
		Graph:       "release",
		Title:       "Before switch",
		Body:        "Before switch body\n",
	})
	if err != nil {
		t.Fatalf("CreateDocument(before switch) error = %v", err)
	}
	if before.Path != "data/content/release/before-switch.md" {
		t.Fatalf("CreateDocument() path = %q, want data/content/release/before-switch.md", before.Path)
	}
	if _, err := readDesktopBackendDocument(t, filepath.Join(firstRoot.FlowPath, "data", "content", "release", "before-switch.md")); err != nil {
		t.Fatalf("stored before-switch in first workspace error = %v", err)
	}

	// Switch workspaces; subsequent writes must follow the new root.
	backend.SetRoot(secondRoot)

	after, err := backend.CreateDocument(core.CreateDocumentRequest{
		Type:        markdown.NoteType,
		FeatureSlug: "release",
		FileName:    "after-switch",
		ID:          "note-after",
		Graph:       "release",
		Title:       "After switch",
		Body:        "After switch body\n",
	})
	if err != nil {
		t.Fatalf("CreateDocument(after switch) error = %v", err)
	}
	if after.Path != "data/content/release/after-switch.md" {
		t.Fatalf("CreateDocument() path = %q, want data/content/release/after-switch.md", after.Path)
	}
	if _, err := readDesktopBackendDocument(t, filepath.Join(secondRoot.FlowPath, "data", "content", "release", "after-switch.md")); err != nil {
		t.Fatalf("stored after-switch in second workspace error = %v", err)
	}
	assertDesktopDocumentAbsent(t, firstRoot, "data/content/release/after-switch.md")

	// The home write path must follow the switched root too.
	homeBody := "Switched home body\n"
	home, err := backend.UpdateHome(httpapi.HomeUpdateRequest{Body: &homeBody})
	if err != nil {
		t.Fatalf("UpdateHome(after switch) error = %v", err)
	}
	if home.ID != "home" {
		t.Fatalf("UpdateHome() id = %q, want home", home.ID)
	}
	storedHome, err := readDesktopBackendDocument(t, filepath.Join(secondRoot.FlowPath, "data", "home.md"))
	if err != nil {
		t.Fatalf("stored second home error = %v", err)
	}
	if !strings.Contains(storedHome.BodyContent(), "Switched home body") {
		t.Fatalf("second stored home = %q, want switched body", storedHome.BodyContent())
	}

	// Switching back to the first workspace must redirect the home write there
	// again, proving the root follows in both directions.
	backend.SetRoot(firstRoot)
	backBody := "Back home body\n"
	if _, err := backend.UpdateHome(httpapi.HomeUpdateRequest{Body: &backBody}); err != nil {
		t.Fatalf("UpdateHome(switch back) error = %v", err)
	}
	firstHome, err := readDesktopBackendDocument(t, filepath.Join(firstRoot.FlowPath, "data", "home.md"))
	if err != nil {
		t.Fatalf("stored first home error = %v", err)
	}
	if !strings.Contains(firstHome.BodyContent(), "Back home body") {
		t.Fatalf("first stored home = %q, want switched-back body", firstHome.BodyContent())
	}
	secondHome, err := readDesktopBackendDocument(t, filepath.Join(secondRoot.FlowPath, "data", "home.md"))
	if err != nil {
		t.Fatalf("stored second home error = %v", err)
	}
	if strings.Contains(secondHome.BodyContent(), "Back home body") {
		t.Fatalf("second stored home = %q, must not contain switched-back body", secondHome.BodyContent())
	}
}

func createDesktopBackendTestWorkspace(t *testing.T) workspace.Root {
	t.Helper()

	root, err := workspace.ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	writeDesktopBackendDocument(t, filepath.Join(root.FlowPath, "data", "content", "notes", "architecture.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-1", Type: markdown.NoteType, Graph: "notes", Title: "Architecture"},
		},
		Body: "Architecture body\n",
	})
	writeDesktopBackendDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "parser.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "task-1", Type: markdown.TaskType, Graph: "execution", Title: "Parser"},
			Status:       "Running",
		},
		Body: "Parser body\n",
	})

	if err := core.RebuildIndex(core.RebuildIndexRequest{IndexPath: root.IndexPath, FlowPath: root.FlowPath}); err != nil {
		t.Fatalf("core.RebuildIndex() error = %v", err)
	}

	return root
}

// writeDesktopBackendDocument upserts a document into the canonical store at
// the given absolute data path. Desktop tests seed the store because content
// lives there, not in markdown files.
func writeDesktopBackendDocument(t *testing.T, path string, document markdown.Document) {
	t.Helper()

	flowPath, relativePath, err := desktopFlowPathForDataPath(path)
	if err != nil {
		t.Fatalf("desktopFlowPathForDataPath() error = %v", err)
	}

	record, err := core.StoreDocumentFromMarkdown(strings.TrimPrefix(relativePath, workspace.DataDirName+"/"), document)
	if err != nil {
		t.Fatalf("StoreDocumentFromMarkdown() error = %v", err)
	}

	database, err := store.Open(core.StorePathForFlowPath(flowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	defer func() { _ = database.Close() }()

	if _, err := database.GetDocument(record.ID); err == nil {
		if _, err := database.UpdateDocument(record); err != nil {
			t.Fatalf("UpdateDocument(%s) error = %v", record.ID, err)
		}
		return
	} else if !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("GetDocument(%s) error = %v", record.ID, err)
	}

	if _, err := database.CreateDocument(record); err != nil {
		t.Fatalf("CreateDocument(%s) error = %v", record.ID, err)
	}
}

// openDesktopAttachmentStore opens a test workspace's canonical store.
func openDesktopAttachmentStore(t *testing.T, root workspace.Root) *store.Store {
	t.Helper()

	database, err := store.Open(core.StorePathForFlowPath(root.FlowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })
	return database
}

// requireDesktopInlinedAttachment asserts an asset's bytes live in the store and
// that no file backs them on disk.
func requireDesktopInlinedAttachment(t *testing.T, root workspace.Root, relativePath string, want []byte) {
	t.Helper()

	attachment, err := openDesktopAttachmentStore(t, root).GetAttachment(relativePath)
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

func TestBackendUploadFileSavesContentAndReturnsURL(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	content := []byte("fake-image-bytes")
	uploadedURL, err := backend.UploadFile("screenshot.png", content, "")
	if err != nil {
		t.Fatalf("UploadFile() error = %v", err)
	}
	if !strings.HasPrefix(uploadedURL, "/api/files?path=") {
		t.Fatalf("UploadFile() url = %q, want /api/files?path=...", uploadedURL)
	}

	// The desktop path records the asset in the store (durability finding M5)
	// with its bytes inlined; the upload has no document, so the row is
	// unassociated and nothing lands on disk.
	parsed, parseErr := url.Parse(uploadedURL)
	if parseErr != nil {
		t.Fatalf("url.Parse(%q) error = %v", uploadedURL, parseErr)
	}
	requireDesktopInlinedAttachment(t, root, parsed.Query().Get("path"), content)

	attachment, err := openDesktopAttachmentStore(t, root).GetAttachment(parsed.Query().Get("path"))
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if attachment.DocumentID != "" {
		t.Fatalf("attachment.DocumentID = %q, want an unassociated upload", attachment.DocumentID)
	}
	if !strings.HasPrefix(attachment.Mime, "image/png") {
		t.Fatalf("attachment.Mime = %q, want an image/png type", attachment.Mime)
	}
}

func TestBackendUploadFileWithDocumentPath(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	docPath := "data/content/notes/architecture.md"
	content := []byte("document-adjacent-image")
	uploadedURL, err := backend.UploadFile("diagram.png", content, docPath)
	if err != nil {
		t.Fatalf("UploadFile() error = %v", err)
	}
	if !strings.HasPrefix(uploadedURL, "/api/files?path=") {
		t.Fatalf("UploadFile() uploadedURL = %q, want /api/files?path=...", uploadedURL)
	}

	// URL path should reference the document-adjacent location.
	parsedURL, parseErr := url.Parse(uploadedURL)
	if parseErr != nil {
		t.Fatalf("url.Parse(%q) error = %v", uploadedURL, parseErr)
	}
	parsedPath := parsedURL.Query().Get("path")
	if strings.Contains(parsedPath, "uploads") {
		t.Fatalf("url path = %q, should NOT reference uploads/ directory", parsedPath)
	}
	if !strings.Contains(parsedPath, "content/notes") {
		t.Fatalf("url path = %q, should reference content/notes directory", parsedPath)
	}

	// The bytes are inlined under the document-adjacent path, and the store links
	// the asset to the document it was uploaded beside.
	requireDesktopInlinedAttachment(t, root, parsedPath, content)

	attachment, err := openDesktopAttachmentStore(t, root).GetAttachment(parsedPath)
	if err != nil {
		t.Fatalf("GetAttachment(%s) error = %v", parsedPath, err)
	}
	if attachment.DocumentID != "note-1" {
		t.Fatalf("attachment.DocumentID = %q, want note-1", attachment.DocumentID)
	}
}

func TestBackendUploadFileCreatesUniqueNameOnCollision(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	firstURL, err := backend.UploadFile("logo.png", []byte("first-image"), "")
	if err != nil {
		t.Fatalf("first UploadFile() error = %v", err)
	}

	secondURL, err := backend.UploadFile("logo.png", []byte("second-image"), "")
	if err != nil {
		t.Fatalf("second UploadFile() error = %v", err)
	}

	if firstURL == secondURL {
		t.Fatalf("duplicate upload returned same URL: %q", firstURL)
	}

	// Both uploads are inlined under distinct names, so the first is intact.
	firstParsed, err := url.Parse(firstURL)
	if err != nil {
		t.Fatalf("url.Parse(first) error = %v", err)
	}
	secondParsed, err := url.Parse(secondURL)
	if err != nil {
		t.Fatalf("url.Parse(second) error = %v", err)
	}
	requireDesktopInlinedAttachment(t, root, firstParsed.Query().Get("path"), []byte("first-image"))
	requireDesktopInlinedAttachment(t, root, secondParsed.Query().Get("path"), []byte("second-image"))
}

func TestBackendUploadFileRejectsInvalidFileName(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	_, err := backend.UploadFile(".", []byte("content"), "")
	if err == nil {
		t.Fatal("UploadFile('.') error = nil, want non-nil")
	}
	if !strings.Contains(err.Error(), "invalid file name") {
		t.Fatalf("UploadFile('.') error = %q, want 'invalid file name'", err.Error())
	}

	_, err = backend.UploadFile("", []byte("content"), "")
	if err == nil {
		t.Fatal("UploadFile('') error = nil, want non-nil")
	}
	if !strings.Contains(err.Error(), "invalid file name") {
		t.Fatalf("UploadFile('') error = %q, want 'invalid file name'", err.Error())
	}
}

func TestBackendUploadFileRejectsInvalidDocumentPath(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	_, err := backend.UploadFile("photo.png", []byte("content"), ".")
	if err == nil {
		t.Fatal("UploadFile with documentPath '.' error = nil, want non-nil")
	}

	_, err = backend.UploadFile("photo.png", []byte("content"), "../outside")
	if err == nil {
		t.Fatal("UploadFile with documentPath '../outside' error = nil, want non-nil")
	}
}

func TestBackendUploadFilePersistsContentCorrectly(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	// Binary content with null bytes and special chars to test fidelity.
	content := []byte{0x00, 0x01, 0x02, 0xFF, 0xFE, 0x7F, 'A', 'B', 'C'}
	uploadedURL, err := backend.UploadFile("binary.dat", content, "")
	if err != nil {
		t.Fatalf("UploadFile() error = %v", err)
	}

	if !strings.HasPrefix(uploadedURL, "/api/files?path=") {
		t.Fatalf("url = %q, want /api/files?path=...", uploadedURL)
	}

	parsed, parseErr := url.Parse(uploadedURL)
	if parseErr != nil {
		t.Fatalf("url.Parse(%q) error = %v", uploadedURL, parseErr)
	}
	requireDesktopInlinedAttachment(t, root, parsed.Query().Get("path"), content)
}

func TestSanitizeAssetFileName(t *testing.T) {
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

func TestMakeUniqueUploadFileName(t *testing.T) {
	t.Parallel()

	// Use a real temp directory so os.Stat reflects real files.
	dir := t.TempDir()

	// First call returns the candidate as-is.
	name1 := workspace.MakeUniqueFileName(dir, "photo.png")
	if name1 != "photo.png" {
		t.Fatalf("first call = %q, want photo.png", name1)
	}
	os.WriteFile(filepath.Join(dir, name1), []byte("first"), 0o644)

	// Second call with same candidate returns suffixed name.
	name2 := workspace.MakeUniqueFileName(dir, "photo.png")
	if name2 != "photo-2.png" {
		t.Fatalf("second call = %q, want photo-2.png", name2)
	}
	os.WriteFile(filepath.Join(dir, name2), []byte("second"), 0o644)

	// Third call with same candidate returns next suffix.
	name3 := workspace.MakeUniqueFileName(dir, "photo.png")
	if name3 != "photo-3.png" {
		t.Fatalf("third call = %q, want photo-3.png", name3)
	}

	// Calling with a different name returns as-is.
	name4 := workspace.MakeUniqueFileName(dir, "other.png")
	if name4 != "other.png" {
		t.Fatalf("different name call = %q, want other.png", name4)
	}
}

func TestMakeUniqueUploadFileNameNoExtension(t *testing.T) {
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

func TestBackendUploadFileFromLocalPath(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	// Create a real file on disk to reference via file:// URI.
	sourceDir := t.TempDir()
	sourcePath := filepath.Join(sourceDir, "source-image.png")
	if err := os.WriteFile(sourcePath, []byte("local-image-content"), 0o644); err != nil {
		t.Fatalf("WriteFile(source) error = %v", err)
	}

	uri := "file://" + sourcePath
	uploadedURL, err := backend.UploadFileFromLocalPath(uri, "")
	if err != nil {
		t.Fatalf("UploadFileFromLocalPath() error = %v", err)
	}
	if !strings.HasPrefix(uploadedURL, "/api/files?path=") {
		t.Fatalf("UploadFileFromLocalPath() url = %q, want /api/files?path=...", uploadedURL)
	}

	parsed, parseErr := url.Parse(uploadedURL)
	if parseErr != nil {
		t.Fatalf("url.Parse(%q) error = %v", uploadedURL, parseErr)
	}
	requireDesktopInlinedAttachment(t, root, parsed.Query().Get("path"), []byte("local-image-content"))
}

func TestBackendUploadFileFromLocalPathWithEncodedSpaces(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	// Create a file with spaces in the name.
	sourceDir := t.TempDir()
	sourcePath := filepath.Join(sourceDir, "my photo.png")
	if err := os.WriteFile(sourcePath, []byte("spaced-image"), 0o644); err != nil {
		t.Fatalf("WriteFile(source) error = %v", err)
	}

	// Encode the path so spaces become %20.
	encodedPath := filepath.Join(sourceDir, "my%20photo.png")
	uri := "file://" + encodedPath
	uploadedURL, err := backend.UploadFileFromLocalPath(uri, "")
	if err != nil {
		t.Fatalf("UploadFileFromLocalPath() error = %v", err)
	}
	if !strings.HasPrefix(uploadedURL, "/api/files?path=") {
		t.Fatalf("UploadFileFromLocalPath() url = %q, want /api/files?path=...", uploadedURL)
	}

	parsed, parseErr := url.Parse(uploadedURL)
	if parseErr != nil {
		t.Fatalf("url.Parse(%q) error = %v", uploadedURL, parseErr)
	}
	requireDesktopInlinedAttachment(t, root, parsed.Query().Get("path"), []byte("spaced-image"))
}

func TestBackendUploadFileFromLocalPathRejectsEmptyURI(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	_, err := backend.UploadFileFromLocalPath("", "")
	if err == nil {
		t.Fatal("UploadFileFromLocalPath('') error = nil, want non-nil")
	}
	if !strings.Contains(err.Error(), "empty local URI") {
		t.Fatalf("UploadFileFromLocalPath('') error = %q, want 'empty local URI'", err.Error())
	}
}

func TestBackendUploadFileFromLocalPathRejectsNonFileScheme(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	_, err := backend.UploadFileFromLocalPath("http://example.com/image.png", "")
	if err == nil {
		t.Fatal("UploadFileFromLocalPath('http://...') error = nil, want non-nil")
	}
	if !strings.Contains(err.Error(), "unsupported URI scheme") {
		t.Fatalf("UploadFileFromLocalPath('http://...') error = %q, want 'unsupported URI scheme'", err.Error())
	}
}

func TestBackendUploadFileFromLocalPathRejectsMissingFile(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	uri := "file:///nonexistent/path/image.png"
	_, err := backend.UploadFileFromLocalPath(uri, "")
	if err == nil {
		t.Fatal("UploadFileFromLocalPath('file:///nonexistent/...') error = nil, want non-nil")
	}
	if !strings.Contains(err.Error(), "read local file") {
		t.Fatalf("UploadFileFromLocalPath('file:///nonexistent/...') error = %q, want 'read local file'", err.Error())
	}
}

func TestBackendUploadFileFromLocalPathWithDocumentPath(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	sourceDir := t.TempDir()
	sourcePath := filepath.Join(sourceDir, "diagram.png")
	if err := os.WriteFile(sourcePath, []byte("doc-adjacent-local"), 0o644); err != nil {
		t.Fatalf("WriteFile(source) error = %v", err)
	}

	uri := "file://" + sourcePath
	docPath := "data/content/notes/architecture.md"
	uploadedURL, err := backend.UploadFileFromLocalPath(uri, docPath)
	if err != nil {
		t.Fatalf("UploadFileFromLocalPath() error = %v", err)
	}
	if !strings.HasPrefix(uploadedURL, "/api/files?path=") {
		t.Fatalf("UploadFileFromLocalPath() uploadedURL = %q, want /api/files?path=...", uploadedURL)
	}

	requireDesktopInlinedAttachment(t, root, "data/content/notes/diagram.png", []byte("doc-adjacent-local"))
}

func TestBackendCreateGraphFileNoteFromPath(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	// Create a real file on disk to reference via file:// URI.
	sourceDir := t.TempDir()
	sourcePath := filepath.Join(sourceDir, "photo.png")
	if err := os.WriteFile(sourcePath, []byte("canvas-image-content"), 0o644); err != nil {
		t.Fatalf("WriteFile(source) error = %v", err)
	}

	uri := "file://" + sourcePath
	graphPath := "execution"
	result, err := backend.CreateGraphFileNoteFromPath(uri, graphPath)
	if err != nil {
		t.Fatalf("CreateGraphFileNoteFromPath() error = %v", err)
	}

	if result.Type != "note" {
		t.Fatalf("result.Type = %q, want note", result.Type)
	}
	if result.Graph != graphPath {
		t.Fatalf("result.Graph = %q, want %q", result.Graph, graphPath)
	}
	if result.Title != "Photo" {
		t.Fatalf("result.Title = %q, want Photo", result.Title)
	}
	if result.Path == "" {
		t.Fatal("result.Path is empty")
	}

	// The bytes are inlined under the graph directory's addressing scheme.
	requireDesktopInlinedAttachment(t, root, "data/content/execution/photo.png", []byte("canvas-image-content"))

	// Verify the note document was created in the store.
	notePath := result.Path
	storedNote, err := readDesktopBackendDocument(t, filepath.Join(root.FlowPath, notePath))
	if err != nil {
		t.Fatalf("stored note error = %v", err)
	}
	if storedNote == nil {
		t.Fatal("stored note is nil")
	}
}

func TestBackendCreateGraphFileNoteFromPathRejectsInvalidURI(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	_, err := backend.CreateGraphFileNoteFromPath("", "execution")
	if err == nil {
		t.Fatal("CreateGraphFileNoteFromPath('') error = nil, want non-nil")
	}

	_, err = backend.CreateGraphFileNoteFromPath("http://example.com/file.png", "execution")
	if err == nil {
		t.Fatal("CreateGraphFileNoteFromPath('http://...') error = nil, want non-nil")
	}
}

func TestBackendCreateGraphFileNoteFromPathRejectsMissingGraph(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	sourceDir := t.TempDir()
	sourcePath := filepath.Join(sourceDir, "file.png")
	if err := os.WriteFile(sourcePath, []byte("content"), 0o644); err != nil {
		t.Fatalf("WriteFile(source) error = %v", err)
	}

	_, err := backend.CreateGraphFileNoteFromPath("file://"+sourcePath, "nonexistent-graph")
	if err == nil {
		t.Fatal("CreateGraphFileNoteFromPath(nonexistent) error = nil, want non-nil")
	}
}

func TestBackendMergeDocumentsReturnsLoadedResponse(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	createNote := func(fileName string, id string, title string, body string) {
		t.Helper()
		_, err := backend.CreateDocument(core.CreateDocumentRequest{
			Type:        markdown.NoteType,
			FeatureSlug: "release",
			FileName:    fileName,
			ID:          id,
			Graph:       "release",
			Title:       title,
			Body:        body,
		})
		if err != nil {
			t.Fatalf("CreateDocument(%s) error = %v", fileName, err)
		}
	}
	createNote("alpha", "release/alpha", "Alpha", "Alpha body\n")
	createNote("beta", "release/beta", "Beta", "Beta body\n")

	merged, err := backend.MergeDocuments(MergeDocumentsRequest{
		DocumentIDs: []string{"release/alpha", "release/beta"},
	})
	if err != nil {
		t.Fatalf("MergeDocuments() error = %v", err)
	}
	if merged.ID != "release/alpha" {
		t.Fatalf("MergeDocuments() id = %q, want release/alpha", merged.ID)
	}
	if merged.Path != "data/content/release/alpha.md" {
		t.Fatalf("MergeDocuments() path = %q, want data/content/release/alpha.md", merged.Path)
	}
	if !strings.Contains(merged.Body, "Alpha body") || !strings.Contains(merged.Body, "Beta body") {
		t.Fatalf("MergeDocuments() body = %q, want both Alpha and Beta content", merged.Body)
	}
	if _, err := os.Stat(filepath.Join(root.FlowPath, "data", "content", "release", "beta.md")); !os.IsNotExist(err) {
		t.Fatalf("MergeDocuments() beta.md still exists (stat err = %v), want deleted", err)
	}
}

func TestBackendRenameGraphRemapsDirectoryColors(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	if err := config.Write(root.ConfigPath, config.Workspace{
		GUI: config.GUI{
			GraphDirectoryColors: map[string]string{
				"execution":        "amber",
				"execution/parser": "sky",
			},
		},
	}); err != nil {
		t.Fatalf("config.Write() error = %v", err)
	}

	if err := backend.RenameGraph(RenameGraphRequest{
		CurrentName: "execution",
		NextName:    "execution-2026",
	}); err != nil {
		t.Fatalf("RenameGraph() error = %v", err)
	}

	// Rename and reparent change store rows only: the document moves in the DB
	// and no Markdown file is created or moved.
	if _, err := readDesktopBackendDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution-2026", "parser.md")); err != nil {
		t.Fatalf("RenameGraph() new store path missing: %v", err)
	}
	if _, err := readDesktopBackendDocument(t, filepath.Join(root.FlowPath, "data", "content", "execution", "parser.md")); err == nil {
		t.Fatal("RenameGraph() old store path still present, want moved")
	}
	if _, err := os.Stat(filepath.Join(root.FlowPath, "data", "content", "execution-2026", "parser.md")); !os.IsNotExist(err) {
		t.Fatalf("RenameGraph() wrote a markdown file (stat err = %v), want store-only rename", err)
	}

	updated, err := workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("workspace.WorkspaceConfig() error = %v", err)
	}
	wantColors := map[string]string{
		"execution-2026":        "amber",
		"execution-2026/parser": "sky",
	}
	for graphPath, color := range wantColors {
		if updated.GUI.GraphDirectoryColors[graphPath] != color {
			t.Fatalf("RenameGraph() color[%q] = %q, want %q", graphPath, updated.GUI.GraphDirectoryColors[graphPath], color)
		}
	}
}

func TestBackendUpdateHomeWritesAndReloads(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	title := "My Home"
	description := "Home description"
	body := "Welcome to my workspace.\n"
	updated, err := backend.UpdateHome(httpapi.HomeUpdateRequest{
		Title:       &title,
		Description: &description,
		Body:        &body,
	})
	if err != nil {
		t.Fatalf("UpdateHome() error = %v", err)
	}
	if updated.ID != "home" {
		t.Fatalf("UpdateHome() id = %q, want home", updated.ID)
	}
	if updated.Title != "My Home" {
		t.Fatalf("UpdateHome() title = %q, want My Home", updated.Title)
	}
	if !strings.Contains(updated.Body, "Welcome to my workspace.") {
		t.Fatalf("UpdateHome() body = %q, want welcome text", updated.Body)
	}

	storedHome, err := readDesktopBackendDocument(t, filepath.Join(root.FlowPath, "data", "home.md"))
	if err != nil {
		t.Fatalf("stored home error = %v", err)
	}
	if !strings.Contains(storedHome.BodyContent(), "Welcome to my workspace.") {
		t.Fatalf("stored home does not contain the written body")
	}
}

func TestBackendCreateGraphCreatesDirectory(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	created, err := backend.CreateGraph(CreateGraphRequest{Name: "notes-2026"})
	if err != nil {
		t.Fatalf("CreateGraph() error = %v", err)
	}
	if created.Name != "notes-2026" {
		t.Fatalf("CreateGraph() name = %q, want notes-2026", created.Name)
	}
	if _, err := os.Stat(filepath.Join(root.GraphsPath, "notes-2026")); err != nil {
		t.Fatalf("CreateGraph() graph directory missing: %v", err)
	}
}

func TestBackendDeleteGraphRemovesDirectoryAndColors(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	if err := config.Write(root.ConfigPath, config.Workspace{
		GUI: config.GUI{
			GraphDirectoryColors: map[string]string{
				"execution":        "amber",
				"execution/parser": "sky",
			},
		},
	}); err != nil {
		t.Fatalf("config.Write() error = %v", err)
	}

	deleted, err := backend.DeleteGraph(DeleteGraphRequest{Name: "execution"})
	if err != nil {
		t.Fatalf("DeleteGraph() error = %v", err)
	}
	if !deleted.Deleted || deleted.Name != "execution" {
		t.Fatalf("DeleteGraph() = %+v, want deleted execution", deleted)
	}
	if _, err := os.Stat(filepath.Join(root.GraphsPath, "execution")); !os.IsNotExist(err) {
		t.Fatalf("DeleteGraph() graph directory still exists (stat err = %v)", err)
	}

	updated, err := workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("workspace.WorkspaceConfig() error = %v", err)
	}
	if len(updated.GUI.GraphDirectoryColors) != 0 {
		t.Fatalf("DeleteGraph() colors = %v, want cleared", updated.GUI.GraphDirectoryColors)
	}
}

func TestBackendUpdateGraphColorPersistsConfig(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	updated, err := backend.UpdateGraphColor(UpdateGraphColorRequest{GraphPath: "execution", Color: "rose"})
	if err != nil {
		t.Fatalf("UpdateGraphColor() error = %v", err)
	}
	if updated.Name != "execution" || updated.Color != "rose" {
		t.Fatalf("UpdateGraphColor() = %+v, want execution/rose", updated)
	}

	cfg, err := workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("workspace.WorkspaceConfig() error = %v", err)
	}
	if cfg.GUI.GraphDirectoryColors["execution"] != "rose" {
		t.Fatalf("UpdateGraphColor() persisted color = %q, want rose", cfg.GUI.GraphDirectoryColors["execution"])
	}

	// Clearing with an empty color removes the entry.
	cleared, err := backend.UpdateGraphColor(UpdateGraphColorRequest{GraphPath: "execution", Color: ""})
	if err != nil {
		t.Fatalf("UpdateGraphColor(clear) error = %v", err)
	}
	if cleared.Color != "" {
		t.Fatalf("UpdateGraphColor(clear) color = %q, want empty", cleared.Color)
	}
	cfg, err = workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("workspace.WorkspaceConfig() error = %v", err)
	}
	if _, exists := cfg.GUI.GraphDirectoryColors["execution"]; exists {
		t.Fatalf("UpdateGraphColor(clear) entry still present: %v", cfg.GUI.GraphDirectoryColors)
	}
}

func TestBackendUpdateGraphColorRejectsMissingGraph(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	_, err := backend.UpdateGraphColor(UpdateGraphColorRequest{GraphPath: "nonexistent", Color: "rose"})
	if err == nil || !strings.Contains(err.Error(), "not found") {
		t.Fatalf("UpdateGraphColor(nonexistent) error = %v, want not-found", err)
	}
}

func TestBackendUpdateGraphCanvasDisabledPersistsConfig(t *testing.T) {
	t.Parallel()

	root := createDesktopBackendTestWorkspace(t)
	backend := NewBackend(root)

	disabled, err := backend.UpdateGraphCanvasDisabled(UpdateGraphCanvasDisabledRequest{GraphPath: "execution", Disabled: true})
	if err != nil {
		t.Fatalf("UpdateGraphCanvasDisabled() error = %v", err)
	}
	if !disabled.CanvasDisabled || disabled.Name != "execution" {
		t.Fatalf("UpdateGraphCanvasDisabled() = %+v, want disabled execution", disabled)
	}

	cfg, err := workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("workspace.WorkspaceConfig() error = %v", err)
	}
	if _, enabled := cfg.GUI.GraphCanvasEnabled["execution"]; enabled {
		t.Fatalf("UpdateGraphCanvasDisabled() execution still enabled: %v", cfg.GUI.GraphCanvasEnabled)
	}

	// Re-enabling sets the flag to true.
	enabled, err := backend.UpdateGraphCanvasDisabled(UpdateGraphCanvasDisabledRequest{GraphPath: "execution", Disabled: false})
	if err != nil {
		t.Fatalf("UpdateGraphCanvasDisabled(enable) error = %v", err)
	}
	if enabled.CanvasDisabled {
		t.Fatalf("UpdateGraphCanvasDisabled(enable) canvasDisabled = true, want false")
	}
	cfg, err = workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("workspace.WorkspaceConfig() error = %v", err)
	}
	if cfg.GUI.GraphCanvasEnabled["execution"] != true {
		t.Fatalf("UpdateGraphCanvasDisabled(enable) execution not enabled: %v", cfg.GUI.GraphCanvasEnabled)
	}
}
