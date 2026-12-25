package index

import (
	"fmt"

	"github.com/lex/flow/internal/markdown"
)

// ReadGraphCanvasDocuments returns a lightweight document projection for canvas
// visibility checks. It reads the already-projected markdown body from the
// derived index instead of decoding every store row's block JSON, so layout and
// section requests do not pay a full workspace body decode.
func ReadGraphCanvasDocuments(indexPath string, flowPath string) ([]markdown.WorkspaceDocument, error) {
	if err := ensureIndexExists(indexPath, flowPath); err != nil {
		return nil, err
	}

	database, release, err := acquireIndexDB(indexPath)
	if err != nil {
		return nil, fmt.Errorf("open index database: %w", err)
	}
	defer release()

	rows, err := database.Query(
		`SELECT id, type, graph, title, path, body_text FROM documents
		 WHERE type IN ('note', 'task', 'command')
		 ORDER BY path`,
	)
	if err != nil {
		return nil, fmt.Errorf("query graph canvas documents: %w", err)
	}
	defer rows.Close()

	documents := make([]markdown.WorkspaceDocument, 0)
	for rows.Next() {
		var id, documentType, graph, title, path, body string
		if err := rows.Scan(&id, &documentType, &graph, &title, &path, &body); err != nil {
			return nil, fmt.Errorf("scan graph canvas document: %w", err)
		}

		common := markdown.CommonFields{
			ID:    id,
			Type:  markdown.DocumentType(documentType),
			Graph: graph,
			Title: title,
		}
		var document markdown.Document
		switch common.Type {
		case markdown.NoteType:
			document = markdown.NoteDocument{Metadata: markdown.NoteMetadata{CommonFields: common}, Body: body}
		case markdown.TaskType:
			document = markdown.TaskDocument{Metadata: markdown.TaskMetadata{CommonFields: common}, Body: body}
		case markdown.CommandType:
			document = markdown.CommandDocument{Metadata: markdown.CommandMetadata{CommonFields: common}, Body: body}
		default:
			continue
		}

		documents = append(documents, markdown.WorkspaceDocument{Path: path, Document: document})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate graph canvas documents: %w", err)
	}

	return documents, nil
}
