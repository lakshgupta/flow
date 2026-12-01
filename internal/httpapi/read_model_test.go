package httpapi

import (
	"encoding/json"
	"testing"

	"github.com/lex/flow/internal/graph"
	"github.com/lex/flow/internal/workspace"
)

// TestDocumentReadResponseMatchesFullWorkspaceLoad guards the metadata-only
// document read (workspace.LoadDocumentReadModel): the response built from one
// full document plus metadata-only projections of the rest must be identical to
// the response a full workspace load produced, for every document — including a
// note with inline references and graph links, a task, a command, and home.
func TestDocumentReadResponseMatchesFullWorkspaceLoad(t *testing.T) {
	t.Parallel()

	roots := []workspace.Root{
		createHTTPAPITestWorkspace(t),
		createGraphTreeHTTPAPITestWorkspace(t),
	}

	for _, root := range roots {
		documents, _, err := workspace.LoadDocumentsBestEffort(root.FlowPath)
		if err != nil {
			t.Fatalf("LoadDocumentsBestEffort() error = %v", err)
		}
		if len(documents) == 0 {
			t.Fatal("fixture workspace has no documents")
		}

		noteView, err := graph.BuildNoteGraphView(documents)
		if err != nil {
			t.Fatalf("BuildNoteGraphView() error = %v", err)
		}

		for _, item := range documents {
			id := item.Document.ID()

			full, ok, err := buildDocumentResponse(item, noteView, documents)
			if err != nil {
				t.Fatalf("buildDocumentResponse(%q) error = %v", id, err)
			}
			if !ok {
				t.Fatalf("buildDocumentResponse(%q) ok = false", id)
			}

			fast, found, err := buildDocumentReadResponse(root, id)
			if err != nil {
				t.Fatalf("buildDocumentReadResponse(%q) error = %v", id, err)
			}
			if !found {
				t.Fatalf("buildDocumentReadResponse(%q) found = false", id)
			}

			fullJSON, err := json.Marshal(full)
			if err != nil {
				t.Fatalf("json.Marshal(full %q) error = %v", id, err)
			}
			fastJSON, err := json.Marshal(fast)
			if err != nil {
				t.Fatalf("json.Marshal(fast %q) error = %v", id, err)
			}
			if string(fullJSON) != string(fastJSON) {
				t.Fatalf("document %q read response differs from full load:\nfull = %s\nfast = %s", id, fullJSON, fastJSON)
			}
		}
	}
}

// TestDocumentReadModelLeavesBodiesOfUnchangedDocumentsUndecoded pins the point
// of the optimization: only the requested document carries a decoded body, so a
// read does not pay to decode the whole workspace.
func TestDocumentReadModelLeavesBodiesOfUnchangedDocumentsUndecoded(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)

	matched, documents, found, err := workspace.LoadDocumentReadModel(root.FlowPath, "note-1")
	if err != nil {
		t.Fatalf("LoadDocumentReadModel() error = %v", err)
	}
	if !found {
		t.Fatal("LoadDocumentReadModel() found = false, want note-1")
	}
	if matched.Document.BodyContent() == "" {
		t.Fatal("requested document body is empty, want its decoded body")
	}

	for _, item := range documents {
		if item.Document.ID() == "note-1" {
			continue
		}
		if body := item.Document.BodyContent(); body != "" {
			t.Fatalf("non-requested document %q body = %q, want empty (metadata-only)", item.Document.ID(), body)
		}
	}
}

// TestDocumentReadModelReportsMissingDocument keeps not-found behavior aligned
// with the full load: a missing id is found=false, not an error.
func TestDocumentReadModelReportsMissingDocument(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)

	if _, _, found, err := workspace.LoadDocumentReadModel(root.FlowPath, "does-not-exist"); err != nil {
		t.Fatalf("LoadDocumentReadModel(missing) error = %v", err)
	} else if found {
		t.Fatal("LoadDocumentReadModel(missing) found = true, want false")
	}
}
