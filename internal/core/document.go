package core

import (
	"encoding/json"
	"errors"

	"github.com/lex/flow/internal/markdown"
)

// DocumentCreator writes one canonical Markdown document and returns the
// resulting workspace document metadata.
type DocumentCreator func(request CreateDocumentRequest) (markdown.WorkspaceDocument, error)

// DocumentUpdater updates one canonical Markdown document selected by ID and
// returns the resulting workspace document metadata.
type DocumentUpdater func(documentID string, patch UpdateDocumentPatch) (markdown.WorkspaceDocument, error)

// CreateDocumentRequest describes the canonical fields required to create one
// document in workspace storage.
// The JSON tags let the Wails Go-JS binding marshal the request object sent by
// the frontend with the same camelCase keys as the HTTP API payload.
type CreateDocumentRequest struct {
	Type        markdown.DocumentType `json:"type"`
	FeatureSlug string                `json:"featureSlug"`
	FileName    string                `json:"fileName"`
	ID          string                `json:"id"`
	Graph       string                `json:"graph"`
	Title       string                `json:"title"`
	Description string                `json:"description"`
	Tags        []string              `json:"tags"`
	CreatedAt   string                `json:"createdAt"`
	UpdatedAt   string                `json:"updatedAt"`
	Body        string                `json:"body"`
	// Blocks, when set, is Editor.js block JSON saved verbatim as the document
	// body. Body is then ignored for storage (it is derived from Blocks for
	// validation only).
	Blocks json.RawMessage     `json:"blocks"`
	Status string              `json:"status"`
	Start  string              `json:"start"`
	Due    string              `json:"due"`
	Links  []markdown.NodeLink `json:"links"`
	Name   string              `json:"name"`
	Env    map[string]string   `json:"env"`
	Run    string              `json:"run"`
}

// UpdateDocumentPatch describes the mutable document fields that can be
// applied to an existing workspace document.
// The JSON tags mirror the HTTP update payload keys so the Wails Go-JS binding
// accepts the same camelCase patch object as the REST API.
type UpdateDocumentPatch struct {
	ID          *string   `json:"id"`
	Graph       *string   `json:"graph"`
	FileName    *string   `json:"fileName"`
	Title       *string   `json:"title"`
	Description *string   `json:"description"`
	Tags        *[]string `json:"tags"`
	CreatedAt   *string   `json:"createdAt"`
	UpdatedAt   *string   `json:"updatedAt"`
	// BaseUpdatedAt is the updatedAt the client read before making this change.
	// When set, the save is rejected as a conflict if another writer has updated
	// the document since, so a client holding a stale copy cannot silently revert
	// a newer commit. Nil means the client declares no precondition and the write
	// always wins — what creates, imports, migrations, and repairs need.
	BaseUpdatedAt *string `json:"baseUpdatedAt"`
	// BaseRevision is the exact revision the client read before making this
	// change. When set, a mismatch with the live revision rejects the save.
	BaseRevision *int64  `json:"baseRevision"`
	Body         *string `json:"body"`
	// Blocks, when set, is Editor.js block JSON saved verbatim as the document
	// body instead of round-tripping through markdown.
	Blocks json.RawMessage `json:"blocks"`
	Status *string         `json:"status"`
	Start  *string         `json:"start"`
	Due    *string         `json:"due"`
	// Session and SessionAt manage roadmap task claims; nil leaves unchanged,
	// non-nil pointers set (or clear, with empty strings) the claim.
	Session   *string              `json:"session"`
	SessionAt *string              `json:"sessionAt"`
	Links     *[]markdown.NodeLink `json:"links"`
	Name      *string              `json:"name"`
	Env       *map[string]string   `json:"env"`
	Run       *string              `json:"run"`
	// Color is a pointer so that nil means "leave unchanged" and a non-nil pointer to an
	// empty string explicitly clears the per-node color override.
	Color *string `json:"color"`
}

// DocumentDeleter deletes one document selected by transport-specific identity
// and returns the canonical relative path that was removed, plus the
// workspace-relative paths of any documents modified while stripping dangling
// [[...]] references (empty for plain deletes).
type DocumentDeleter func(documentID string) (string, []string, error)

// DeleteDocumentRequest describes the input required to delete one document.
type DeleteDocumentRequest struct {
	DocumentID string `json:"documentID"`
	// Force strips dangling [[...]] inline references from referencers before
	// deleting, instead of blocking when another document references the node.
	Force bool `json:"force"`
}

// UpdateDocumentRequest describes the input required to update one document by
// ID through shared core workflows.
type UpdateDocumentRequest struct {
	DocumentID string              `json:"documentID"`
	Patch      UpdateDocumentPatch `json:"patch"`
}

// CreateDocument creates one document through an injected canonical storage
// function so CLI, HTTP, and desktop surfaces can share the same workflow.
func CreateDocument(request CreateDocumentRequest, createDocument DocumentCreator) (markdown.WorkspaceDocument, error) {
	if createDocument == nil {
		return markdown.WorkspaceDocument{}, errors.New("document creator must not be nil")
	}

	return createDocument(request)
}

// UpdateDocument updates one document through an injected canonical storage
// function so transports share the same orchestration boundary.
func UpdateDocument(request UpdateDocumentRequest, updateDocument DocumentUpdater) (markdown.WorkspaceDocument, error) {
	if updateDocument == nil {
		return markdown.WorkspaceDocument{}, errors.New("document updater must not be nil")
	}

	return updateDocument(request.DocumentID, request.Patch)
}

// DeleteDocument deletes one document through an injected canonical storage
// function so transport adapters can share the workflow without importing each
// other. It returns the deleted relative path and the paths of any documents
// modified while stripping dangling references.
func DeleteDocument(request DeleteDocumentRequest, deleteDocument DocumentDeleter) (string, []string, error) {
	if deleteDocument == nil {
		return "", nil, errors.New("document deleter must not be nil")
	}

	return deleteDocument(request.DocumentID)
}
