package core

import (
	"errors"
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
	records, err := listStoreRecords(storePath)
	if err != nil {
		return err
	}

	// Import an existing markdown workspace on first use so the projections
	// reflect the workspace even when the caller never opened the store. The
	// import can only matter for an empty store, and checking that from the list
	// we already have avoids a second full table read on every mutation (this
	// path runs after each one).
	if len(records) == 0 {
		if _, _, err := BootstrapWorkspace(BootstrapRequest{ImportRequest: ImportRequest{
			StorePath:   storePath,
			DataPath:    filepath.Join(flowPath, "data"),
			SkipInvalid: true,
		}}); err != nil {
			return err
		}
		records, err = listStoreRecords(storePath)
		if err != nil {
			return err
		}
	}

	// Decoding every record dominates the projection, and each record decodes
	// independently into its own slot, so the fan-out keeps a large workspace's
	// rebuild off the save path's critical section without reordering the output.
	type decodedRecord struct {
		document     markdown.WorkspaceDocument
		parseFailure *index.ParseFailure
	}
	decoded := make([]decodedRecord, len(records))
	ParallelFor(len(records), func(i int) {
		record := records[i]
		document, err := MarkdownDocumentFromStore(record)
		if err != nil {
			// Surface undecodable documents as parse failures instead of failing
			// the whole projection: the tree keeps them visible and opening one
			// reports a clear error.
			decoded[i].parseFailure = &index.ParseFailure{
				ID:    record.ID,
				Path:  indexPathForStoreRecord(record),
				Type:  record.Type,
				Graph: record.Graph,
				Title: record.Title,
				Error: fmt.Sprintf("invalid format: %v", err),
			}
			return
		}
		decoded[i].document = markdown.WorkspaceDocument{
			Path:     indexPathForStoreRecord(record),
			Document: document,
		}
	})

	documents := make([]markdown.WorkspaceDocument, 0, len(records))
	parseFailures := make([]index.ParseFailure, 0)
	for i := range decoded {
		if decoded[i].parseFailure != nil {
			parseFailures = append(parseFailures, *decoded[i].parseFailure)
			continue
		}
		documents = append(documents, decoded[i].document)
	}

	return index.RebuildFromWorkspaceDocuments(indexPath, flowPath, documents, parseFailures)
}

// listStoreRecords returns every stored document row, leaving the database
// closed. It is the one place RebuildIndex reads the store, so an empty and a
// populated workspace cost the same single table read.
func listStoreRecords(storePath string) ([]store.Document, error) {
	database, err := store.Open(storePath)
	if err != nil {
		return nil, err
	}
	records, listErr := database.ListDocuments(store.DocumentFilter{})
	closeErr := database.Close()
	if listErr != nil {
		return nil, listErr
	}
	if closeErr != nil {
		return nil, closeErr
	}
	return records, nil
}

// RefreshIndexDocumentRequest selects one document whose derived-index rows may be
// updated in place.
//
// DocumentID is the store id; the refresh reads that row back from the store so
// the projection it writes is still derived from the canonical database rather
// than from the caller's in-memory copy.
type RefreshIndexDocumentRequest struct {
	IndexPath  string
	FlowPath   string
	DocumentID string
}

// RefreshIndexDocument updates the derived index in place for one document and
// reports whether it did.
//
// false means the change is outside the in-place path (a new document, a delete,
// an identity or link change, a document that previously failed to parse) and the
// caller must fall back to RebuildIndex, which is always correct. An error means
// nothing was written and the caller should fall back as well.
func RefreshIndexDocument(request RefreshIndexDocumentRequest) (bool, error) {
	documentID := strings.TrimSpace(request.DocumentID)
	if documentID == "" {
		return false, nil
	}

	database, err := store.Open(StorePathForFlowPath(request.FlowPath))
	if err != nil {
		return false, err
	}
	record, getErr := database.GetDocument(documentID)
	closeErr := database.Close()
	if errors.Is(getErr, store.ErrNotFound) {
		return false, nil
	}
	if getErr != nil {
		return false, getErr
	}
	if closeErr != nil {
		return false, closeErr
	}

	document, err := MarkdownDocumentFromStore(record)
	if err != nil {
		// An undecodable document is recorded as a parse failure by the rebuild,
		// which also has to drop the document's other rows.
		return false, nil
	}

	return index.RefreshDocument(index.RefreshDocumentRequest{
		IndexPath: request.IndexPath,
		FlowPath:  request.FlowPath,
		Path:      indexPathForStoreRecord(record),
		Document:  document,
	})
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
	return filepath.Join(flowPath, "flow.db")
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
