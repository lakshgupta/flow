package workspace

import (
	"fmt"

	"github.com/lex/flow/internal/markdown"
)

// DocumentLoadIssue describes one stored document that could not be decoded.
type DocumentLoadIssue struct {
	Path  string
	Error string
}

// LoadDocuments reads every canonical workspace document from the store. It
// returns an error when any document cannot be decoded.
func LoadDocuments(flowPath string) ([]markdown.WorkspaceDocument, error) {
	documents, issues, err := loadStoreDocuments(flowPath)
	if err != nil {
		return nil, err
	}
	if len(issues) > 0 {
		return nil, fmt.Errorf("%s: %s", issues[0].Path, issues[0].Error)
	}
	return documents, nil
}

// LoadDocumentsBestEffort reads every canonical workspace document from the
// store, returning the documents that decoded plus the issues for those that
// did not.
func LoadDocumentsBestEffort(flowPath string) ([]markdown.WorkspaceDocument, []DocumentLoadIssue, error) {
	return loadStoreDocuments(flowPath)
}
