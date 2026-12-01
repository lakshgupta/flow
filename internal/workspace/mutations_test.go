package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lex/flow/internal/core"
	"github.com/lex/flow/internal/index"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
)

func TestCreateDocumentPersistsToStoreWithoutWritingFiles(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	workspaceDocument, err := CreateDocument(root, CreateDocumentInput{
		Type:        markdown.TaskType,
		FileName:    "publish",
		ID:          "task-1",
		Graph:       "release/publish",
		Title:       "Publish",
		Description: "Publish release task",
		Status:      "Ready",
		Body:        "Publish body\n",
	})
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	if workspaceDocument.Path != "data/content/release/publish/publish.md" {
		t.Fatalf("workspaceDocument.Path = %q, want data/content/release/publish/publish.md", workspaceDocument.Path)
	}

	if _, err := os.Stat(filepath.Join(root.FlowPath, "data", "content", "release", "publish", "publish.md")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Stat(created file) error = %v, want not exist (store is canonical)", err)
	}
	if _, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "release", "publish", "publish.md")); err != nil {
		t.Fatalf("stored created document error = %v", err)
	}

	createdTask, ok := workspaceDocument.Document.(markdown.TaskDocument)
	if !ok {
		t.Fatalf("workspaceDocument.Document = %T, want markdown.TaskDocument", workspaceDocument.Document)
	}

	if createdTask.Metadata.Description != "Publish release task" {
		t.Fatalf("createdTask.Metadata.Description = %q, want Publish release task", createdTask.Metadata.Description)
	}
}

// TestUpdateHomeDocumentThroughTheDocumentPatchPath covers durability finding M6:
// the generic document patch path — which backs `flow node update --id home`,
// `flow update --path …/home.md`, and `PUT /api/documents/home` — must be able to
// write the home singleton. Before the store became canonical this path was
// unreachable for home and failed with "unsupported document type".
func TestUpdateHomeDocumentThroughTheDocumentPatchPath(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "home.md"), markdown.HomeDocument{
		Metadata: markdown.CommonFields{ID: "home", Type: markdown.HomeType, Title: "Home"},
		Body:     "# Home\n\nold body\n",
	})
	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	updated, err := UpdateDocumentByID(root, "home", DocumentPatch{
		Title: stringPointer("Workspace manual"),
		Body:  stringPointer("# Workspace manual\n\nnew body\n"),
	})
	if err != nil {
		t.Fatalf("UpdateDocumentByID(home) error = %v", err)
	}
	if updated.Path != "data/home.md" {
		t.Fatalf("updated.Path = %q, want data/home.md", updated.Path)
	}
	updatedHome, ok := updated.Document.(markdown.HomeDocument)
	if !ok {
		t.Fatalf("updated.Document = %T, want markdown.HomeDocument", updated.Document)
	}
	if updatedHome.Metadata.Title != "Workspace manual" {
		t.Fatalf("updated title = %q, want Workspace manual", updatedHome.Metadata.Title)
	}

	stored, err := LoadHomeDocument(root)
	if err != nil {
		t.Fatalf("LoadHomeDocument() error = %v", err)
	}
	if stored.Metadata.Title != "Workspace manual" || !strings.Contains(stored.Body, "new body") {
		t.Fatalf("stored home = %#v, want the patched title and body", stored)
	}

	// The path form used by `flow update --path .flow/data/home.md` works too,
	// and a body-only patch keeps the title set above.
	byPath, err := UpdateDocumentByPath(root, "data/home.md", DocumentPatch{
		Body: stringPointer("# Workspace manual\n\npath body\n"),
	})
	if err != nil {
		t.Fatalf("UpdateDocumentByPath(home) error = %v", err)
	}
	if byPath.Path != "data/home.md" {
		t.Fatalf("byPath.Path = %q, want data/home.md", byPath.Path)
	}
	stored, err = LoadHomeDocument(root)
	if err != nil {
		t.Fatalf("LoadHomeDocument() after path update error = %v", err)
	}
	if stored.Metadata.Title != "Workspace manual" || !strings.Contains(stored.Body, "path body") {
		t.Fatalf("stored home after path update = %#v, want the patched body and kept title", stored)
	}

	// Home has no graph: a move or rename is rejected rather than silently
	// ignored.
	if _, err := UpdateDocumentByID(root, "home", DocumentPatch{Graph: stringPointer("notes/home")}); err == nil {
		t.Fatal("UpdateDocumentByID(home, graph) error = nil, want a rejection")
	} else if !strings.Contains(err.Error(), "cannot be renamed or moved") {
		t.Fatalf("graph move error = %v, want the home rejection", err)
	}
	if _, err := UpdateDocumentByID(root, "home", DocumentPatch{FileName: stringPointer("manual.md")}); err == nil {
		t.Fatal("UpdateDocumentByID(home, fileName) error = nil, want a rejection")
	}
}

func TestUpdateDocumentByIDAppliesPatchToStore(t *testing.T) {
	t.Parallel()

	root := createInlineReferenceMutationWorkspace(t)
	workspaceDocument, err := UpdateDocumentByID(root, "task-1", DocumentPatch{
		Graph:       stringPointer("release/parser"),
		Title:       stringPointer("Updated parser"),
		Description: stringPointer("Updated task description"),
		Status:      stringPointer("Done"),
		Body:        stringPointer("Updated body\n"),
	})
	if err != nil {
		t.Fatalf("UpdateDocumentByID() error = %v", err)
	}

	updatedTask, ok := workspaceDocument.Document.(markdown.TaskDocument)
	if !ok {
		t.Fatalf("workspaceDocument.Document = %T, want markdown.TaskDocument", workspaceDocument.Document)
	}

	if updatedTask.Metadata.Title != "Updated parser" || updatedTask.Metadata.Status != "Done" {
		t.Fatalf("updatedTask.Metadata = %#v", updatedTask.Metadata)
	}
	if updatedTask.Metadata.Description != "Updated task description" {
		t.Fatalf("updatedTask.Metadata.Description = %q, want Updated task description", updatedTask.Metadata.Description)
	}
	if workspaceDocument.Path != "data/content/release/parser/parser.md" {
		t.Fatalf("workspaceDocument.Path = %q, want data/content/release/parser/parser.md", workspaceDocument.Path)
	}
	if updatedTask.Metadata.Graph != "release/parser" {
		t.Fatalf("updatedTask.Metadata.Graph = %q, want release/parser", updatedTask.Metadata.Graph)
	}

	stored := mustLoadDocument(t, root, "data/content/release/parser/parser.md")
	storedTask, ok := stored.(markdown.TaskDocument)
	if !ok {
		t.Fatalf("stored document = %T, want markdown.TaskDocument", stored)
	}
	if storedTask.Metadata.Title != "Updated parser" || storedTask.Body != "Updated body\n" {
		t.Fatalf("storedTask.Metadata = %#v", storedTask.Metadata)
	}
}

// TestCreateAndUpdatePersistVerbatimBlockJSON verifies the editor save path
// stores block JSON exactly as sent instead of round-tripping it through
// markdown (the markdown body is only a derived read model).
func TestCreateAndUpdatePersistVerbatimBlockJSON(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	// rawMarkdown is deliberately a block the markdown codec would never emit
	// from parsing, so equality proves the JSON was stored verbatim.
	blocks := `[{"type":"rawMarkdown","data":{"source":"# Verbatim"}}]`
	workspaceDocument, err := CreateDocument(root, CreateDocumentInput{
		Type:     markdown.NoteType,
		FileName: "blocks",
		ID:       "note-blocks",
		Graph:    "content",
		Title:    "Blocks",
		Blocks:   blocks,
	})
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if note, ok := workspaceDocument.Document.(markdown.NoteDocument); !ok || !strings.Contains(note.Body, "Verbatim") {
		t.Fatalf("created document body = %q, want markdown derived from blocks", note.Body)
	}

	if stored := storedBodyJSON(t, root, "note-blocks"); stored != blocks {
		t.Fatalf("stored body_json = %s, want %s", stored, blocks)
	}

	nextBlocks := `[{"type":"rawMarkdown","data":{"source":"# Updated"}}]`
	if _, err := UpdateDocumentByID(root, "note-blocks", DocumentPatch{Blocks: stringPointer(nextBlocks)}); err != nil {
		t.Fatalf("UpdateDocumentByID() error = %v", err)
	}
	if stored := storedBodyJSON(t, root, "note-blocks"); stored != nextBlocks {
		t.Fatalf("stored body_json after update = %s, want %s", stored, nextBlocks)
	}
}

// storedBodyJSON returns the verbatim body_json stored for a document id.
func storedBodyJSON(t *testing.T, root Root, documentID string) string {
	t.Helper()

	database, err := store.Open(FlowDatabasePath(root.FlowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	defer func() { _ = database.Close() }()

	record, err := database.GetDocument(documentID)
	if err != nil {
		t.Fatalf("GetDocument(%s) error = %v", documentID, err)
	}
	return record.BodyJSON
}

func TestUpdateDocumentByIDRenamesStoredPath(t *testing.T) {
	t.Parallel()

	root := createMutationWorkspace(t)
	workspaceDocument, err := UpdateDocumentByID(root, "task-1", DocumentPatch{
		FileName: stringPointer("parser-renamed"),
	})
	if err != nil {
		t.Fatalf("UpdateDocumentByID() error = %v", err)
	}

	if workspaceDocument.Path != "data/content/demo/execution/parser-renamed.md" {
		t.Fatalf("workspaceDocument.Path = %q, want data/content/demo/execution/parser-renamed.md", workspaceDocument.Path)
	}

	if _, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "demo", "execution", "parser-renamed.md")); err != nil {
		t.Fatalf("stored renamed document error = %v", err)
	}
	assertDocumentAbsent(t, root, "data/content/demo/execution/parser.md")
}

// TestConcurrentSavesBothPersist proves two overlapping saves through the
// workspace write path both succeed and both append a revision, instead of one
// failing with SQLITE_BUSY and silently losing an edit.
func TestConcurrentSavesBothPersist(t *testing.T) {
	t.Parallel()

	root := createMutationWorkspace(t)
	const target = "data/content/demo/execution/parser.md"

	base, err := readStoreDocument(root.FlowPath, target, "task-1")
	if err != nil {
		t.Fatalf("readStoreDocument() error = %v", err)
	}
	task, ok := base.(markdown.TaskDocument)
	if !ok {
		t.Fatalf("document type = %T, want markdown.TaskDocument", base)
	}

	bodies := []string{"first concurrent save\n", "second concurrent save\n"}
	start := make(chan struct{})
	errs := make([]error, len(bodies))
	var group sync.WaitGroup
	for index := range bodies {
		group.Add(1)
		go func(index int) {
			defer group.Done()
			<-start
			copy := task
			copy.Body = bodies[index]
			_, errs[index] = persistDocument(root.FlowPath, target, "", copy, "", false)
		}(index)
	}
	close(start)
	group.Wait()

	for index, err := range errs {
		if err != nil {
			t.Fatalf("concurrent persistDocument(%d) error = %v, want success", index, err)
		}
	}

	database, err := store.Open(FlowDatabasePath(root.FlowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	defer func() { _ = database.Close() }()

	revisions, err := database.ListRevisions("task-1")
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}
	if len(revisions) != 3 {
		t.Fatalf("revisions = %d, want 3 (create plus both concurrent saves)", len(revisions))
	}
}

// TestUpdateDocumentIDChangeMovesRevisionsAtomically proves the identity-change
// path renames the stored row instead of deleting and recreating it: the
// document keeps its content and its full revision history under the new id.
func TestUpdateDocumentIDChangeMovesRevisionsAtomically(t *testing.T) {
	t.Parallel()

	root := createMutationWorkspace(t)

	if _, err := UpdateDocumentByID(root, "task-1", DocumentPatch{Body: stringPointer("changed parser body\n")}); err != nil {
		t.Fatalf("UpdateDocumentByID(body) error = %v", err)
	}

	database, err := store.Open(FlowDatabasePath(root.FlowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	defer func() { _ = database.Close() }()

	before, err := database.GetDocument("task-1")
	if err != nil {
		t.Fatalf("GetDocument(task-1) error = %v", err)
	}
	beforeRevisions, err := database.ListRevisions("task-1")
	if err != nil {
		t.Fatalf("ListRevisions(task-1) error = %v", err)
	}
	if len(beforeRevisions) != 2 {
		t.Fatalf("revisions before rename = %d, want 2", len(beforeRevisions))
	}

	if _, err := UpdateDocumentByID(root, "task-1", DocumentPatch{ID: stringPointer("task-renamed")}); err != nil {
		t.Fatalf("UpdateDocumentByID(id) error = %v", err)
	}

	if _, err := database.GetDocument("task-1"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("GetDocument(old id) error = %v, want ErrNotFound", err)
	}
	moved, err := database.GetDocument("task-renamed")
	if err != nil {
		t.Fatalf("GetDocument(new id) error = %v", err)
	}
	if moved.BodyJSON != before.BodyJSON {
		t.Fatalf("body after rename = %s, want %s", moved.BodyJSON, before.BodyJSON)
	}
	movedRevisions, err := database.ListRevisions("task-renamed")
	if err != nil {
		t.Fatalf("ListRevisions(new id) error = %v", err)
	}
	if len(movedRevisions) != len(beforeRevisions) {
		t.Fatalf("revisions after rename = %d, want %d", len(movedRevisions), len(beforeRevisions))
	}
}

func TestUpdateDocumentByIDMoveAcrossGraphsRejectsOutgoingLinks(t *testing.T) {
	t.Parallel()

	root := createDependencyCleanupWorkspace(t)
	_, err := UpdateDocumentByID(root, "child-task", DocumentPatch{
		Graph: stringPointer("proj/moved"),
	})
	if err == nil {
		t.Fatalf("UpdateDocumentByID() error = nil, want outgoing-link validation failure")
	}
	if !strings.Contains(err.Error(), "outgoing links") {
		t.Fatalf("UpdateDocumentByID() error = %v, want outgoing-links message", err)
	}

	if _, statErr := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "proj", "child-task.md")); statErr != nil {
		t.Fatalf("child-task missing from original store path after blocked update: %v", statErr)
	}
	assertDocumentAbsent(t, root, "data/content/proj/moved/child-task.md")
	childTaskDocument, readErr := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "proj", "child-task.md"))
	if readErr != nil {
		t.Fatalf("readDocumentFile(child-task) error = %v", readErr)
	}
	childTask, ok := childTaskDocument.(markdown.TaskDocument)
	if !ok {
		t.Fatalf("child-task document = %T, want markdown.TaskDocument", childTaskDocument)
	}
	if len(childTask.Metadata.Links) != 1 || childTask.Metadata.Links[0].Node != "parent-task" {
		t.Fatalf("child-task.links = %+v, want link to parent-task preserved", childTask.Metadata.Links)
	}
}

func TestUpdateDocumentByIDMoveAcrossGraphsRemovesIncomingLinks(t *testing.T) {
	t.Parallel()

	root := createDependencyCleanupWorkspace(t)
	workspaceDocument, err := UpdateDocumentByID(root, "parent-task", DocumentPatch{
		Graph: stringPointer("proj/moved"),
	})
	if err != nil {
		t.Fatalf("UpdateDocumentByID() error = %v", err)
	}
	if workspaceDocument.Path != "data/content/proj/moved/parent-task.md" {
		t.Fatalf("workspaceDocument.Path = %q, want data/content/proj/moved/parent-task.md", workspaceDocument.Path)
	}

	movedDocument, readErr := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "proj", "moved", "parent-task.md"))
	if readErr != nil {
		t.Fatalf("readDocumentFile(moved parent-task) error = %v", readErr)
	}
	movedTask, ok := movedDocument.(markdown.TaskDocument)
	if !ok {
		t.Fatalf("moved parent-task document = %T, want markdown.TaskDocument", movedDocument)
	}
	if movedTask.Metadata.Graph != "proj/moved" {
		t.Fatalf("movedTask.Metadata.Graph = %q, want proj/moved", movedTask.Metadata.Graph)
	}
	assertDocumentAbsent(t, root, "data/content/proj/parent-task.md")

	childTaskDocument, readErr := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "proj", "child-task.md"))
	if readErr != nil {
		t.Fatalf("readDocumentFile(child-task) error = %v", readErr)
	}
	childTask, ok := childTaskDocument.(markdown.TaskDocument)
	if !ok {
		t.Fatalf("child-task document = %T, want markdown.TaskDocument", childTaskDocument)
	}
	if len(childTask.Metadata.Links) != 0 {
		t.Fatalf("child-task.links = %+v, want empty after moving parent-task", childTask.Metadata.Links)
	}

	refNoteDocument, readErr := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "proj", "ref-note.md"))
	if readErr != nil {
		t.Fatalf("readDocumentFile(ref-note) error = %v", readErr)
	}
	refNote, ok := refNoteDocument.(markdown.NoteDocument)
	if !ok {
		t.Fatalf("ref-note document = %T, want markdown.NoteDocument", refNoteDocument)
	}
	if len(refNote.Metadata.Links) != 0 {
		t.Fatalf("ref-note.links = %+v, want empty after moving parent-task", refNote.Metadata.Links)
	}
}

func TestUpdateDocumentByIDRewritesInlineReferenceBreadcrumbs(t *testing.T) {
	t.Parallel()

	root := createInlineReferenceMutationWorkspace(t)
	_, err := UpdateDocumentByID(root, "task-1", DocumentPatch{
		Title: stringPointer("Parser Renamed"),
	})
	if err != nil {
		t.Fatalf("UpdateDocumentByID() error = %v", err)
	}

	referenceDocument, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "demo", "notes", "reference.md"))
	if err != nil {
		t.Fatalf("readDocumentFile(reference) error = %v", err)
	}
	referenceNote, ok := referenceDocument.(markdown.NoteDocument)
	if !ok {
		t.Fatalf("referenceDocument = %T, want markdown.NoteDocument", referenceDocument)
	}
	if strings.TrimSpace(referenceNote.Body) != "See [[demo/execution > Parser Renamed]] for details." {
		t.Fatalf("referenceNote.Body = %q", referenceNote.Body)
	}
}

func TestRenameGraphUpdatesStoredPaths(t *testing.T) {
	t.Parallel()

	root := createMutationWorkspace(t)
	if err := RenameGraph(root, "demo", "renamed/demo"); err != nil {
		t.Fatalf("RenameGraph() error = %v", err)
	}

	if _, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "renamed", "demo", "execution", "parser.md")); err != nil {
		t.Fatalf("stored renamed document error = %v", err)
	}
	assertDocumentAbsent(t, root, "data/content/demo/execution/parser.md")
	assertDocumentAbsent(t, root, "data/content/demo/notes/architecture.md")
}

func TestRenameGraphRewritesInlineReferenceBreadcrumbs(t *testing.T) {
	t.Parallel()

	root := createInlineReferenceMutationWorkspace(t)
	if err := RenameGraph(root, "demo", "renamed/demo"); err != nil {
		t.Fatalf("RenameGraph() error = %v", err)
	}

	referenceDocument, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "external", "reference.md"))
	if err != nil {
		t.Fatalf("readDocumentFile(reference) error = %v", err)
	}
	referenceNote, ok := referenceDocument.(markdown.NoteDocument)
	if !ok {
		t.Fatalf("referenceDocument = %T, want markdown.NoteDocument", referenceDocument)
	}
	if strings.TrimSpace(referenceNote.Body) != "Track [[renamed/demo/execution > Parser]] from outside the graph." {
		t.Fatalf("referenceNote.Body = %q", referenceNote.Body)
	}
}

func TestDeleteDocumentByIDRemovesMarkdownAndReportsMissingDocument(t *testing.T) {
	t.Parallel()

	root := createMutationWorkspace(t)
	relativePath, err := DeleteDocumentByID(root, "task-1")
	if err != nil {
		t.Fatalf("DeleteDocumentByID() error = %v", err)
	}

	if relativePath != "data/content/demo/execution/parser.md" {
		t.Fatalf("relativePath = %q, want data/content/demo/execution/parser.md", relativePath)
	}

	assertDocumentAbsent(t, root, "data/content/demo/execution/parser.md")

	_, err = DeleteDocumentByID(root, "task-1")
	var notFound DocumentNotFoundError
	if !errors.As(err, &notFound) {
		t.Fatalf("DeleteDocumentByID() second error = %v, want DocumentNotFoundError", err)
	}
}

func TestDeleteDocumentByIDCleansUpNoteRelationshipsAndSoftReferences(t *testing.T) {
	t.Parallel()

	root := createMutationWorkspace(t)
	relativePath, err := DeleteDocumentByID(root, "note-1")
	if err != nil {
		t.Fatalf("DeleteDocumentByID() error = %v", err)
	}

	if relativePath != "data/content/demo/notes/architecture.md" {
		t.Fatalf("relativePath = %q, want data/content/demo/notes/architecture.md", relativePath)
	}

	assertDocumentAbsent(t, root, "data/content/demo/notes/architecture.md")

	followUpDocument, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "demo", "notes", "follow-up.md"))
	if err != nil {
		t.Fatalf("readDocumentFile(follow-up) error = %v", err)
	}
	followUpNote, ok := followUpDocument.(markdown.NoteDocument)
	if !ok {
		t.Fatalf("followUpDocument = %T, want markdown.NoteDocument", followUpDocument)
	}
	if len(followUpNote.Metadata.Links) != 0 {
		t.Fatalf("followUpNote.Metadata.Links = %#v, want empty", followUpNote.Metadata.Links)
	}

	taskDocument, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "demo", "execution", "parser.md"))
	if err != nil {
		t.Fatalf("readDocumentFile(task) error = %v", err)
	}
	task, ok := taskDocument.(markdown.TaskDocument)
	if !ok {
		t.Fatalf("taskDocument = %T, want markdown.TaskDocument", taskDocument)
	}
	if len(task.Metadata.Links) != 0 {
		t.Fatalf("task.Metadata.Links = %#v, want empty", task.Metadata.Links)
	}

	commandDocument, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "release", "build.md"))
	if err != nil {
		t.Fatalf("readDocumentFile(command) error = %v", err)
	}
	command, ok := commandDocument.(markdown.CommandDocument)
	if !ok {
		t.Fatalf("commandDocument = %T, want markdown.CommandDocument", commandDocument)
	}
	if len(command.Metadata.Links) != 0 {
		t.Fatalf("command.Metadata.Links = %#v, want empty", command.Metadata.Links)
	}
}

func createMutationWorkspace(t *testing.T) Root {
	t.Helper()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "demo", "notes", "architecture.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-1", Type: markdown.NoteType, Graph: "wrong", Title: "Architecture", Description: "Architecture description"},
			Links:        []markdown.NodeLink{{Node: "note-2"}},
		},
		Body: "Architecture body\n",
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "demo", "notes", "follow-up.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-2", Type: markdown.NoteType, Graph: "wrong", Title: "Follow Up", Description: "Follow up description"},
			Links:        []markdown.NodeLink{{Node: "note-1"}},
		},
		Body: "Follow up body\n",
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "demo", "execution", "parser.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			// Keep graph metadata aligned with file-system graph so rename-file
			// tests exercise rename behavior rather than cross-graph move guards.
			CommonFields: markdown.CommonFields{ID: "task-1", Type: markdown.TaskType, Graph: "demo/execution", Title: "Parser", Description: "Parser description"},
			Status:       "Running",
			Links:        []markdown.NodeLink{{Node: "note-1"}},
		},
		Body: "Parser body\n",
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "release", "build.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-1", Type: markdown.CommandType, Graph: "wrong", Title: "Build", Description: "Build description"},
			Name:         "build",
			Links:        []markdown.NodeLink{{Node: "note-1"}},
			Run:          "go build ./cmd/flow",
		},
		Body: "Build body\n",
	})

	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	return root
}

func createInlineReferenceMutationWorkspace(t *testing.T) Root {
	t.Helper()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "demo", "execution", "parser.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "task-1", Type: markdown.TaskType, Graph: "wrong", Title: "Parser"},
			Status:       "Running",
		},
		Body: "Parser body\n",
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "demo", "notes", "reference.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-1", Type: markdown.NoteType, Graph: "wrong", Title: "Reference"},
		},
		Body: "See [[demo/execution > Parser]] for details.\n",
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "external", "reference.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-2", Type: markdown.NoteType, Graph: "wrong", Title: "External Reference"},
		},
		Body: "Track [[demo/execution > Parser]] from outside the graph.\n",
	})

	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	return root
}

// writeMutationDocument upserts a document into the canonical store at the given
// absolute data path. Mutation tests seed the store because content lives there,
// not in markdown files.
func writeMutationDocument(t *testing.T, path string, document markdown.Document) {
	t.Helper()

	flowPath, dataRelativePath, err := flowPathForDataPath(path)
	if err != nil {
		t.Fatalf("flowPathForDataPath() error = %v", err)
	}

	record, err := core.StoreDocumentFromMarkdown(storePathFromWorkspacePath(dataRelativePath), document)
	if err != nil {
		t.Fatalf("StoreDocumentFromMarkdown() error = %v", err)
	}

	database, err := store.Open(FlowDatabasePath(flowPath))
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

// TestDeleteDocumentByIDCleansUpReferencesInChildTasks verifies that when a parent task
// is deleted, every task that referenced it has the deleted ID removed.
func TestDeleteDocumentByIDCleansUpReferencesInChildTasks(t *testing.T) {
	t.Parallel()

	root := createDependencyCleanupWorkspace(t)

	_, err := DeleteDocumentByID(root, "parent-task")
	if err != nil {
		t.Fatalf("DeleteDocumentByID() error = %v", err)
	}

	// child-task had references: ["parent-task"] — must now be empty.
	childTaskDoc, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "proj", "child-task.md"))
	if err != nil {
		t.Fatalf("readDocumentFile(child-task) error = %v", err)
	}
	childTask, ok := childTaskDoc.(markdown.TaskDocument)
	if !ok {
		t.Fatalf("childTaskDoc = %T, want markdown.TaskDocument", childTaskDoc)
	}
	if len(childTask.Metadata.Links) != 0 {
		t.Fatalf("childTask.Metadata.Links = %v, want empty after parent deletion", childTask.Metadata.Links)
	}
}

// TestDeleteDocumentByIDCleansUpReferencesInChildCommands verifies that when a parent
// command is deleted, every command that referenced it has the deleted ID removed.
func TestDeleteDocumentByIDCleansUpReferencesInChildCommands(t *testing.T) {
	t.Parallel()

	root := createDependencyCleanupWorkspace(t)

	_, err := DeleteDocumentByID(root, "parent-cmd")
	if err != nil {
		t.Fatalf("DeleteDocumentByID() error = %v", err)
	}

	// child-cmd had references: ["parent-cmd"] — must now be empty.
	childCmdDoc, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "proj", "child-cmd.md"))
	if err != nil {
		t.Fatalf("readDocumentFile(child-cmd) error = %v", err)
	}
	childCmd, ok := childCmdDoc.(markdown.CommandDocument)
	if !ok {
		t.Fatalf("childCmdDoc = %T, want markdown.CommandDocument", childCmdDoc)
	}
	if len(childCmd.Metadata.Links) != 0 {
		t.Fatalf("childCmd.Metadata.Links = %v, want empty after parent deletion", childCmd.Metadata.Links)
	}
}

// TestDeleteDocumentByIDCleansUpReferencesToDeletedTaskOrCommand verifies that when a
// task or command is deleted, every document that listed it in references has the
// deleted ID removed.
func TestDeleteDocumentByIDBlockedByInlineReferences(t *testing.T) {
	t.Parallel()

	// createInlineReferenceMutationWorkspace: note-1 and note-2 both reference
	// task-1 (parser) through [[...]] inline references in their bodies.
	root := createInlineReferenceMutationWorkspace(t)

	_, err := DeleteDocumentByID(root, "task-1")
	if err == nil {
		t.Fatalf("DeleteDocumentByID() error = nil, want inline-reference block")
	}
	var invalid InvalidMutationError
	if !errors.As(err, &invalid) {
		t.Fatalf("DeleteDocumentByID() error = %v, want InvalidMutationError", err)
	}
	if !strings.Contains(err.Error(), "cannot delete node \"task-1\"") || !strings.Contains(err.Error(), "referenced by") {
		t.Fatalf("DeleteDocumentByID() error = %q, want referencing message", err.Error())
	}
	if !strings.Contains(err.Error(), "data/content/demo/notes/reference.md") || !strings.Contains(err.Error(), "data/content/external/reference.md") {
		t.Fatalf("DeleteDocumentByID() error = %q, want both referencer paths", err.Error())
	}

	// The referenced node must still exist in the store.
	if _, statErr := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "demo", "execution", "parser.md")); statErr != nil {
		t.Fatalf("parser.md error = %v, want still present after blocked delete", statErr)
	}
}

func TestDeleteDocumentByIDNotBlockedByHomeReferences(t *testing.T) {
	t.Parallel()

	root := createInlineReferenceMutationWorkspace(t)

	// home.md references are never validated by ValidateWorkspaceDocuments
	// (mirror linkTargets), so they must not block a delete either.
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "home.md"), markdown.HomeDocument{
		Metadata: markdown.CommonFields{ID: "home", Type: markdown.HomeType, Title: "Home"},
		Body:     "Manual entry referencing [[demo/execution > Parser]].\n",
	})

	_, err := DeleteDocumentByID(root, "task-1")
	if err == nil {
		t.Fatalf("DeleteDocumentByID() error = nil, want inline-reference block (notes still reference task-1)")
	}

	// The error must name only the note referencers, never home.md.
	if strings.Contains(err.Error(), "home.md") {
		t.Fatalf("DeleteDocumentByID() error = %q, must not blame home.md for the block", err.Error())
	}
}

func TestDeleteDocumentByIDCleansUpReferencesToDeletedTaskOrCommand(t *testing.T) {
	t.Parallel()

	root := createDependencyCleanupWorkspace(t)

	_, err := DeleteDocumentByID(root, "parent-task")
	if err != nil {
		t.Fatalf("DeleteDocumentByID() error = %v", err)
	}

	// ref-note had references: ["parent-task"] — must now be empty.
	refNoteDoc, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "proj", "ref-note.md"))
	if err != nil {
		t.Fatalf("readDocumentFile(ref-note) error = %v", err)
	}
	refNote, ok := refNoteDoc.(markdown.NoteDocument)
	if !ok {
		t.Fatalf("refNoteDoc = %T, want markdown.NoteDocument", refNoteDoc)
	}
	if len(refNote.Metadata.Links) != 0 {
		t.Fatalf("refNote.Metadata.Links = %v, want empty after target deletion", refNote.Metadata.Links)
	}
}

// TestDeleteDocumentByPathBlockedByCrossGraphBreadcrumbReference verifies that a
// [[other-graph > Title]] breadcrumb reference written in a different graph
// blocks deletion of the referenced node with an actionable message naming the
// referencer. The other blocking tests use DeleteDocumentByID with breadcrumb
// refs that resolve inside the same graph or plain node IDs; this exercises the
// path-based entry point against a genuinely cross-graph breadcrumb.
func TestDeleteDocumentByPathBlockedByCrossGraphBreadcrumbReference(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	// Node B lives in graph "proj".
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "node-b.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "proj/node-b", Type: markdown.NoteType, Graph: "proj", Title: "Node B"},
		},
		Body: "Node B body\n",
	})
	// Node A lives in graph "other" and references Node B through a cross-graph
	// breadcrumb ([[other-graph > Title]]) rather than a node ID.
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "other", "node-a.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "other/node-a", Type: markdown.NoteType, Graph: "other", Title: "Node A"},
		},
		Body: "References [[proj > Node B]] here.\n",
	})

	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	_, err = DeleteDocumentByPath(root, "data/content/proj/node-b.md")
	if err == nil {
		t.Fatalf("DeleteDocumentByPath() error = nil, want cross-graph breadcrumb block")
	}
	var invalid InvalidMutationError
	if !errors.As(err, &invalid) {
		t.Fatalf("DeleteDocumentByPath() error = %v, want InvalidMutationError", err)
	}
	if !strings.Contains(err.Error(), "cannot delete node \"proj/node-b\"") || !strings.Contains(err.Error(), "referenced by") {
		t.Fatalf("DeleteDocumentByPath() error = %q, want referencing message", err.Error())
	}
	if !strings.Contains(err.Error(), "\"Node A\" (data/content/other/node-a.md)") {
		t.Fatalf("DeleteDocumentByPath() error = %q, want referencer label with title and path", err.Error())
	}

	// The referenced node must still exist in the store.
	if _, statErr := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "proj", "node-b.md")); statErr != nil {
		t.Fatalf("node-b.md error = %v, want still present after blocked delete", statErr)
	}
}

// TestForceDeleteDocumentByPathStripsInlineReferences verifies that force
// deletion strips the dangling [[...]] reference from the referencer (leaving
// unrelated references intact), removes the node, and leaves the workspace
// valid.
func TestForceDeleteDocumentByPathStripsInlineReferences(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	// Node B lives in graph "proj".
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "node-b.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "proj/node-b", Type: markdown.NoteType, Graph: "proj", Title: "Node B"},
		},
		Body: "Node B body\n",
	})
	// Node A lives in graph "other", references Node B via a cross-graph
	// breadcrumb, and also references a surviving node that must be preserved.
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "other", "node-a.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "other/node-a", Type: markdown.NoteType, Graph: "other", Title: "Node A"},
		},
		Body: "References [[proj > Node B]] and [[other > Survivor]] here.\n",
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "other", "survivor.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "other/survivor", Type: markdown.NoteType, Graph: "other", Title: "Survivor"},
		},
		Body: "Survivor body\n",
	})

	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	relativePath, strippedReferences, err := ForceDeleteDocumentByPath(root, "data/content/proj/node-b.md")
	if err != nil {
		t.Fatalf("ForceDeleteDocumentByPath() error = %v", err)
	}
	if relativePath != "data/content/proj/node-b.md" {
		t.Fatalf("ForceDeleteDocumentByPath() path = %q, want data/content/proj/node-b.md", relativePath)
	}
	if len(strippedReferences) != 1 || strippedReferences[0] != "data/content/other/node-a.md" {
		t.Fatalf("ForceDeleteDocumentByPath() strippedReferences = %v, want data/content/other/node-a.md", strippedReferences)
	}

	// The deleted node is gone from the store.
	assertDocumentAbsent(t, root, "data/content/proj/node-b.md")

	// The referencer's dangling reference is stripped, but the unrelated
	// reference to the surviving node is preserved.
	referencer, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "other", "node-a.md"))
	if err != nil {
		t.Fatalf("readDocumentFile(node-a) error = %v", err)
	}
	if strings.Contains(referencer.BodyContent(), "[[proj > Node B]]") {
		t.Fatalf("referencer body = %q, want dangling reference stripped", referencer.BodyContent())
	}
	if !strings.Contains(referencer.BodyContent(), "[[other > Survivor]]") {
		t.Fatalf("referencer body = %q, want unrelated reference preserved", referencer.BodyContent())
	}

	// The workspace must validate: no dangling references remain.
	documents, err := LoadDocuments(root.FlowPath)
	if err != nil {
		t.Fatalf("LoadDocuments() error = %v", err)
	}
	if err := markdown.ValidateWorkspaceDocuments(documents); err != nil {
		t.Fatalf("ValidateWorkspaceDocuments() error = %v, want valid workspace after force delete", err)
	}
}

// TestForceDeleteDocumentByIDWithNoReferencers returns a nil stripped list so
// the HTTP response omits strippedReferences and the frontend falls back to the
// generic force message.
func TestForceDeleteDocumentByIDWithNoReferencers(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "node-b.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "proj/node-b", Type: markdown.NoteType, Graph: "proj", Title: "Node B"},
		},
		Body: "Node B body\n",
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "node-c.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "proj/node-c", Type: markdown.NoteType, Graph: "proj", Title: "Node C"},
		},
		Body: "Node C body\n",
	})

	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	_, strippedReferences, err := ForceDeleteDocumentByID(root, "proj/node-b")
	if err != nil {
		t.Fatalf("ForceDeleteDocumentByID() error = %v", err)
	}
	if strippedReferences != nil {
		t.Fatalf("ForceDeleteDocumentByID() strippedReferences = %v, want nil when nothing was stripped", strippedReferences)
	}
}

// TestForceDeleteDocumentByIDDoesNotReportHardLinkOnlyReferencers verifies that
// a document whose only link to the deleted node is a frontmatter hard link
// (cleaned without touching the body) is NOT reported in the stripped list.
func TestForceDeleteDocumentByIDDoesNotReportHardLinkOnlyReferencers(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "node-b.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "proj/node-b", Type: markdown.NoteType, Graph: "proj", Title: "Node B"},
		},
		Body: "Node B body\n",
	})
	// Node A links to Node B via frontmatter only; its body is untouched.
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "node-a.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "proj/node-a", Type: markdown.NoteType, Graph: "proj", Title: "Node A"},
			Links:        []markdown.NodeLink{{Node: "proj/node-b"}},
		},
		Body: "Node A body\n",
	})

	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	_, strippedReferences, err := ForceDeleteDocumentByID(root, "proj/node-b")
	if err != nil {
		t.Fatalf("ForceDeleteDocumentByID() error = %v", err)
	}
	if strippedReferences != nil {
		t.Fatalf("ForceDeleteDocumentByID() strippedReferences = %v, want nil for hard-link-only referencers", strippedReferences)
	}

	// The hard link was still cleaned up even though it is not reported.
	referencer, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "proj", "node-a.md"))
	if err != nil {
		t.Fatalf("readDocumentFile(node-a) error = %v", err)
	}
	if len(referencer.Links()) != 0 {
		t.Fatalf("referencer links = %v, want cleaned hard link", referencer.Links())
	}
}

// TestForceDeleteDocumentByIDStripsSameGraphTitleReference verifies that a
// title-only inline reference ([[Title]], no graph prefix) written in a
// document whose frontmatter graph is stale is still stripped on force delete.
// The blocker resolves references against path-derived graphs, so the stripper
// must use the same normalized context or the force delete would fail
// validation with a dangling reference.
func TestForceDeleteDocumentByIDStripsSameGraphTitleReference(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	// Node B lives in graph "proj" (path-derived), id proj/node-b.
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "node-b.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "proj/node-b", Type: markdown.NoteType, Graph: "proj", Title: "Node B"},
		},
		Body: "Node B body\n",
	})
	// Node A lives in the same graph (path-derived "proj") but its frontmatter
	// graph is stale, and it references Node B by title only.
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "node-a.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "proj/node-a", Type: markdown.NoteType, Graph: "wrong", Title: "Node A"},
		},
		Body: "Depends on [[Node B]] here.\n",
	})

	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	if _, strippedReferences, err := ForceDeleteDocumentByID(root, "proj/node-b"); err != nil {
		t.Fatalf("ForceDeleteDocumentByID() error = %v", err)
	} else if len(strippedReferences) != 1 || strippedReferences[0] != "data/content/proj/node-a.md" {
		t.Fatalf("ForceDeleteDocumentByID() strippedReferences = %v, want data/content/proj/node-a.md", strippedReferences)
	}

	referencer, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "proj", "node-a.md"))
	if err != nil {
		t.Fatalf("readDocumentFile(node-a) error = %v", err)
	}
	if strings.Contains(referencer.BodyContent(), "[[Node B]]") {
		t.Fatalf("referencer body = %q, want [[Node B]] stripped via normalized graph resolution", referencer.BodyContent())
	}
}

func TestMergeDocumentsTransfersAndRetargetsLinks(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "graph1", "target.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "target", Type: markdown.NoteType, Graph: "graph1", Title: "Target"},
			Links:        []markdown.NodeLink{{Node: "outside-a", Context: "existing"}},
		},
		Body: "Target body\n",
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "graph1", "other.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "other", Type: markdown.NoteType, Graph: "graph1", Title: "Other"},
			Links:        []markdown.NodeLink{{Node: "outside-b", Context: "from other"}},
		},
		Body: "Other body\n",
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "graph1", "incoming.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "incoming", Type: markdown.NoteType, Graph: "graph1", Title: "Incoming"},
			Links:        []markdown.NodeLink{{Node: "other", Context: "points to merged"}},
		},
		Body: "Incoming body\n",
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "graph1", "outside-a.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{CommonFields: markdown.CommonFields{ID: "outside-a", Type: markdown.NoteType, Graph: "graph1", Title: "Outside A"}},
		Body:     "Outside A body\n",
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "graph1", "outside-b.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{CommonFields: markdown.CommonFields{ID: "outside-b", Type: markdown.NoteType, Graph: "graph1", Title: "Outside B"}},
		Body:     "Outside B body\n",
	})

	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	merged, err := MergeDocuments(root, MergeDocumentsInput{DocumentIDs: []string{"target", "other"}})
	if err != nil {
		t.Fatalf("MergeDocuments() error = %v", err)
	}

	mergedNote, ok := merged.Document.(markdown.NoteDocument)
	if !ok {
		t.Fatalf("merged.Document = %T, want markdown.NoteDocument", merged.Document)
	}

	if !strings.Contains(mergedNote.Body, "Target body") || !strings.Contains(mergedNote.Body, "Other body") {
		t.Fatalf("merged body = %q, want both source bodies", mergedNote.Body)
	}

	mergedLinkNodes := map[string]bool{}
	for _, link := range mergedNote.Metadata.Links {
		mergedLinkNodes[link.Node] = true
	}
	if !mergedLinkNodes["outside-a"] || !mergedLinkNodes["outside-b"] {
		t.Fatalf("merged links = %#v, want outgoing links from both documents", mergedNote.Metadata.Links)
	}

	assertDocumentAbsent(t, root, "data/content/graph1/other.md")

	incomingDoc, err := readDocumentFile(filepath.Join(root.FlowPath, "data", "content", "graph1", "incoming.md"))
	if err != nil {
		t.Fatalf("readDocumentFile(incoming) error = %v", err)
	}
	incomingNote, ok := incomingDoc.(markdown.NoteDocument)
	if !ok {
		t.Fatalf("incomingDoc = %T, want markdown.NoteDocument", incomingDoc)
	}
	if len(incomingNote.Metadata.Links) != 1 || incomingNote.Metadata.Links[0].Node != "target" {
		t.Fatalf("incoming links = %#v, want retargeted link to target", incomingNote.Metadata.Links)
	}
}

// createDependencyCleanupWorkspace builds a minimal workspace for testing graph
// edge cleanup on deletion.
//
//	parent-task  ←  child-task (task references)
//	parent-cmd   ←  child-cmd  (command references)
//	parent-task  ←  ref-note   (references)
func createDependencyCleanupWorkspace(t *testing.T) Root {
	t.Helper()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "parent-task.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "parent-task", Type: markdown.TaskType, Graph: "proj", Title: "Parent Task"},
			Status:       "Ready",
		},
		Body: "Parent body\n",
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "child-task.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{ID: "child-task", Type: markdown.TaskType, Graph: "proj", Title: "Child Task"},
			Status:       "Ready",
			Links:        []markdown.NodeLink{{Node: "parent-task"}},
		},
		Body: "Child task body\n",
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "parent-cmd.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "parent-cmd", Type: markdown.CommandType, Graph: "proj", Title: "Parent Command"},
			Name:         "parent-cmd",
			Run:          "echo parent",
		},
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "child-cmd.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "child-cmd", Type: markdown.CommandType, Graph: "proj", Title: "Child Command"},
			Name:         "child-cmd",
			Links:        []markdown.NodeLink{{Node: "parent-cmd"}},
			Run:          "echo child",
		},
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "ref-note.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "ref-note", Type: markdown.NoteType, Graph: "proj", Title: "Ref Note"},
			Links:        []markdown.NodeLink{{Node: "parent-task"}},
		},
		Body: "Ref note body\n",
	})

	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	return root
}

// TestAddReferenceAppendsInlineReference verifies that AddReference adds an entry
// to the source node's inline references list.
func TestAddReferenceAppendsInlineReference(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "note-a.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-a", Type: markdown.NoteType, Graph: "proj", Title: "Alpha"},
		},
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "note-b.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-b", Type: markdown.NoteType, Graph: "proj", Title: "Beta"},
		},
	})
	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	if err := AddLink(root, "note-a", "note-b", "informs", []string{"depends_on", "blocks"}); err != nil {
		t.Fatalf("AddLink() error = %v", err)
	}

	doc, err := findDocumentByID(root.FlowPath, "note-a")
	if err != nil {
		t.Fatalf("findDocumentByID(note-a) error = %v", err)
	}
	note, ok := doc.Document.(markdown.NoteDocument)
	if !ok {
		t.Fatalf("note-a document is not a NoteDocument")
	}
	if len(note.Metadata.Links) != 1 || note.Metadata.Links[0].Node != "note-b" || note.Metadata.Links[0].Context != "informs" || len(note.Metadata.Links[0].Relationships) != 2 {
		t.Fatalf("note-a.links = %+v, want relationships [depends_on blocks]", note.Metadata.Links)
	}
	if note.Metadata.Links[0].Relationships[0] != "depends_on" || note.Metadata.Links[0].Relationships[1] != "blocks" {
		t.Fatalf("note-a.links[0].Relationships = %#v, want [depends_on blocks]", note.Metadata.Links[0].Relationships)
	}
}

// TestRemoveReferenceRemovesInlineReference verifies that RemoveReference removes
// the matching entry from the source node's inline references list.
func TestRemoveReferenceRemovesInlineReference(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "note-a.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-a", Type: markdown.NoteType, Graph: "proj", Title: "Alpha"},
			Links:        []markdown.NodeLink{{Node: "note-b", Context: "informs"}},
		},
	})
	writeMutationDocument(t, filepath.Join(root.FlowPath, "data", "content", "proj", "note-b.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-b", Type: markdown.NoteType, Graph: "proj", Title: "Beta"},
		},
	})
	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	if err := RemoveLink(root, "note-a", "note-b"); err != nil {
		t.Fatalf("RemoveLink() error = %v", err)
	}

	doc, err := findDocumentByID(root.FlowPath, "note-a")
	if err != nil {
		t.Fatalf("findDocumentByID(note-a) error = %v", err)
	}
	note, ok := doc.Document.(markdown.NoteDocument)
	if !ok {
		t.Fatalf("note-a document is not a NoteDocument")
	}
	if len(note.Metadata.Links) != 0 {
		t.Fatalf("note-a.links = %+v, want empty after removal", note.Metadata.Links)
	}
}

func stringPointer(value string) *string {
	return &value
}

// TestNoOpSaveLeavesTheDerivedIndexUntouched covers the cost the save path used
// to pay for nothing: the derived index is rebuilt after every mutation, and a
// mutation whose store writes all matched the rows already present changes
// nothing for the index to project. Rebuilding it there re-decoded every
// document and rewrote the whole index file, which made an unchanged save (an
// autosave with nothing to write, a retried request, a CLI update repeating the
// stored values) as expensive as a real one.
//
// The index must still be refreshed the moment a save really changes something,
// and must still be created when it is missing, so the skip can never be a
// reason for the derived cache to be stale or absent.
func TestNoOpSaveLeavesTheDerivedIndexUntouched(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	// The document is created through the production path so the stored row is
	// exactly the one a later save has to match for the no-op to hold.
	if _, err := CreateDocument(root, CreateDocumentInput{
		Type:        markdown.NoteType,
		ID:          "note-quiet",
		FileName:    "quiet",
		Graph:       "demo/notes",
		Title:       "Quiet",
		Description: "Quiet note",
		Body:        "quiet body\n",
	}); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	// The index is stamped with a known time so "was it rewritten?" is an exact
	// question rather than a race against filesystem timestamp granularity.
	backdated := time.Date(2001, time.February, 3, 4, 5, 6, 0, time.UTC)
	if err := os.Chtimes(root.IndexPath, backdated, backdated); err != nil {
		t.Fatalf("Chtimes(index) error = %v", err)
	}

	storedTitle := "Quiet"
	revisionBefore := storedUpdatedAt(t, root, "note-quiet")
	if _, err := UpdateDocumentByID(root, "note-quiet", DocumentPatch{Title: &storedTitle}); err != nil {
		t.Fatalf("UpdateDocumentByID(unchanged payload) error = %v", err)
	}

	info, err := os.Stat(root.IndexPath)
	if err != nil {
		t.Fatalf("Stat(index) error = %v", err)
	}
	if !info.ModTime().Equal(backdated) {
		t.Fatalf("an unchanged save rewrote the derived index: mtime = %s, want the untouched %s", info.ModTime(), backdated)
	}
	if after := storedUpdatedAt(t, root, "note-quiet"); !after.Equal(revisionBefore) {
		t.Fatalf("an unchanged save moved the stored updated_at: %s -> %s", revisionBefore, after)
	}

	// A save that changed nothing must never be the reason the derived cache is
	// missing, so the skip only applies to an index that is already there.
	if err := os.Remove(root.IndexPath); err != nil {
		t.Fatalf("Remove(index) error = %v", err)
	}
	if _, err := UpdateDocumentByID(root, "note-quiet", DocumentPatch{Title: &storedTitle}); err != nil {
		t.Fatalf("UpdateDocumentByID(unchanged payload, missing index) error = %v", err)
	}
	if _, err := os.Stat(root.IndexPath); err != nil {
		t.Fatalf("an unchanged save left the derived index missing: %v", err)
	}

	// Positive control: a real change refreshes the derived index immediately, so
	// the projections never lag the store behind a save.
	renamed := "Quiet renamed"
	if _, err := UpdateDocumentByID(root, "note-quiet", DocumentPatch{Title: &renamed}); err != nil {
		t.Fatalf("UpdateDocumentByID(renamed) error = %v", err)
	}
	assertIndexedTitle(t, root.IndexPath, "note-quiet", renamed)
}

// TestBodyEditIsReflectedInTheDerivedIndex covers the in-place index refresh
// through the real mutation path: after a save that rewrites a body, the derived
// index must hold the new text and must no longer hold the old text. A refresh that
// wrote the new row while leaving the old one (or that silently declined and left
// the index stale) fails here, because the assertions read the index file directly
// rather than rebuilding it.
func TestBodyEditIsReflectedInTheDerivedIndex(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	if _, err := CreateDocument(root, CreateDocumentInput{
		Type:        markdown.NoteType,
		ID:          "note-refresh",
		FileName:    "refresh",
		Graph:       "demo/notes",
		Title:       "Refresh",
		Description: "Refresh note",
		Body:        "originalcadence body\n",
	}); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	assertIndexedBodyContains(t, root.IndexPath, "note-refresh", "originalcadence", true)

	body := "replacementcadence body\n"
	if _, err := UpdateDocumentByID(root, "note-refresh", DocumentPatch{Body: &body}); err != nil {
		t.Fatalf("UpdateDocumentByID(body) error = %v", err)
	}

	assertIndexedBodyContains(t, root.IndexPath, "note-refresh", "replacementcadence", true)
	assertIndexedBodyContains(t, root.IndexPath, "note-refresh", "originalcadence", false)
}

// assertIndexedBodyContains reads the derived index file as-is (no rebuild) and
// requires the given document to be found — or not found — for a body token.
func assertIndexedBodyContains(t *testing.T, indexPath string, documentID string, token string, want bool) {
	t.Helper()

	results, err := index.Search(indexPath, token, 50)
	if err != nil {
		t.Fatalf("index.Search(%q) error = %v", token, err)
	}
	found := false
	for _, result := range results {
		if result.ID == documentID {
			found = true
		}
	}
	if found != want {
		t.Fatalf("derived index %s %q for %s, want the opposite", map[bool]string{true: "did not find", false: "still found"}[want], token, documentID)
	}
}

// TestUpdateDocumentByIDRejectsEmptyAndUnknownIDs keeps the error contract of the
// id-addressed update path, which resolves the document's path from the store row
// rather than by decoding every document.
func TestUpdateDocumentByIDRejectsEmptyAndUnknownIDs(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	title := "Anything"
	if _, err := UpdateDocumentByID(root, "   ", DocumentPatch{Title: &title}); err == nil {
		t.Fatal("UpdateDocumentByID(blank id) error = nil, want an invalid-mutation error")
	} else {
		var invalid InvalidMutationError
		if !errors.As(err, &invalid) {
			t.Fatalf("UpdateDocumentByID(blank id) error = %v, want InvalidMutationError", err)
		}
	}

	if _, err := UpdateDocumentByID(root, "note-missing", DocumentPatch{Title: &title}); err == nil {
		t.Fatal("UpdateDocumentByID(unknown id) error = nil, want a not-found error")
	} else {
		var notFound DocumentNotFoundError
		if !errors.As(err, &notFound) {
			t.Fatalf("UpdateDocumentByID(unknown id) error = %v, want DocumentNotFoundError", err)
		}
		if notFound.Selector != "note-missing" {
			t.Fatalf("not-found selector = %q, want note-missing", notFound.Selector)
		}
	}
}

// storedUpdatedAt reads one document's stored updated_at straight from the
// canonical store, so a test can prove a save did not commit.
func storedUpdatedAt(t *testing.T, root Root, documentID string) time.Time {
	t.Helper()

	database, err := store.Open(FlowDatabasePath(root.FlowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	defer func() { _ = database.Close() }()

	stored, err := database.GetDocument(documentID)
	if err != nil {
		t.Fatalf("GetDocument(%s) error = %v", documentID, err)
	}
	return stored.UpdatedAt
}

// assertIndexedTitle reads the derived index file as-is (no rebuild) and fails
// unless it already projects the given title, which is what makes "the index was
// refreshed by the save" observable.
func assertIndexedTitle(t *testing.T, indexPath string, documentID string, want string) {
	t.Helper()

	results, err := index.Search(indexPath, want, 20)
	if err != nil {
		t.Fatalf("index.Search(%q) error = %v", want, err)
	}
	for _, result := range results {
		if result.ID == documentID {
			if result.Title != want {
				t.Fatalf("indexed title for %s = %q, want %q (derived index is stale)", documentID, result.Title, want)
			}
			return
		}
	}
	t.Fatalf("derived index has no entry for %s with title %q (derived index is stale)", documentID, want)
}
