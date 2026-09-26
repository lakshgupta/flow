package core

import (
	"fmt"
	"path/filepath"
	"strings"

	"github.com/lex/flow/internal/index"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
)

// RebuildIndexRequest contains the paths required to rebuild the derived index
// projection from the canonical store.
type RebuildIndexRequest struct {
	IndexPath string
	FlowPath  string
}

// init registers the store-backed projection with the index package so that any
// missing-index read from an adapter (graph tree, search, node view, violations,
// canvas) is rebuilt from `flow.db` rather than from `.md` files.
func init() {
	index.SetStoreProjector(func(indexPath string, flowPath string) error {
		return RebuildIndex(RebuildIndexRequest{IndexPath: indexPath, FlowPath: flowPath})
	})
}

// RebuildIndex rebuilds the derived index (graph tree, search, node view, and
// edge-violation projections) from the canonical store documents. The store is
// the source of truth; the index is a derived cache and is never built from
// Markdown files.
func RebuildIndex(request RebuildIndexRequest) error {
	indexPath := strings.TrimSpace(request.IndexPath)
	flowPath := strings.TrimSpace(request.FlowPath)
	if indexPath == "" {
		return fmt.Errorf("index path must not be empty")
	}
	if flowPath == "" {
		return fmt.Errorf("flow path must not be empty")
	}

	storePath := StorePathForFlowPath(flowPath)
	// Import an existing markdown workspace on first use so the projections
	// reflect the workspace even when the caller never opened the store.
	if _, _, err := BootstrapWorkspace(BootstrapRequest{ImportRequest: ImportRequest{
		StorePath:   storePath,
		DataPath:    filepath.Join(flowPath, "data"),
		SkipInvalid: true,
	}}); err != nil {
		return err
	}

	database, err := store.Open(storePath)
	if err != nil {
		return err
	}
	records, listErr := database.ListDocuments(store.DocumentFilter{})
	closeErr := database.Close()
	if listErr != nil {
		return listErr
	}
	if closeErr != nil {
		return closeErr
	}

	documents := make([]markdown.WorkspaceDocument, 0, len(records))
	parseFailures := make([]index.ParseFailure, 0)
	for _, record := range records {
		document, err := MarkdownDocumentFromStore(record)
		if err != nil {
			// Surface undecodable documents as parse failures instead of failing
			// the whole projection: the tree keeps them visible and opening one
			// reports a clear error.
			parseFailures = append(parseFailures, index.ParseFailure{
				ID:    record.ID,
				Path:  indexPathForStoreRecord(record),
				Type:  record.Type,
				Graph: record.Graph,
				Title: record.Title,
				Error: fmt.Sprintf("invalid format: %v", err),
			})
			continue
		}
		documents = append(documents, markdown.WorkspaceDocument{
			Path:     indexPathForStoreRecord(record),
			Document: document,
		})
	}

	return index.RebuildFromWorkspaceDocuments(indexPath, flowPath, documents, parseFailures)
}

// EnsureIndexExists rebuilds the derived index from the store so the index file
// always reflects the canonical documents, including a workspace whose markdown
// was just imported into an empty store.
func EnsureIndexExists(request RebuildIndexRequest) error {
	return RebuildIndex(request)
}

// StorePathForFlowPath returns the canonical database path for a `.flow`
// directory. It mirrors workspace.Root.DatabasePath so core can open the store
// without importing the workspace package.
func StorePathForFlowPath(flowPath string) string {
	return filepath.Join(flowPath, "config", "flow.db")
}

// indexPathForStoreRecord returns the `.flow`-relative document path the index
// projections use. Store records hold data-relative paths; documents created
// directly in the store fall back to their export path.
func indexPathForStoreRecord(record store.Document) string {
	pathValue := strings.TrimSpace(record.Path)
	if pathValue == "" {
		pathValue = exportRelativePath(record)
	}
	if pathValue == "data" || strings.HasPrefix(pathValue, "data/") {
		return pathValue
	}
	return "data/" + pathValue
}
