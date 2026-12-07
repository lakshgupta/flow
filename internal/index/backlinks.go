package index

import (
	"database/sql"
	"fmt"
	"strings"
)

// Backlink identifies one document that references a target document through a
// resolved `[[...]]` mention or a declared non-note link. Note-to-note declared
// links are stored in note_links (undirected) and are exposed separately as the
// document response's directional incomingLinks.
type Backlink struct {
	ID    string `json:"id"`
	Type  string `json:"type"`
	Graph string `json:"graph"`
	Title string `json:"title"`
	Path  string `json:"path"`
}

// ReadBacklinksWorkspace reads backlinks for a node, rebuilding a missing index
// first like the other read paths do.
func ReadBacklinksWorkspace(indexPath, flowPath, targetID string) ([]Backlink, error) {
	trimmedID := strings.TrimSpace(targetID)
	if trimmedID == "" {
		return nil, fmt.Errorf("node id must not be empty")
	}
	if err := ensureIndexExists(indexPath, flowPath); err != nil {
		return nil, err
	}
	return ReadBacklinks(indexPath, trimmedID)
}

// ReadBacklinks returns the documents that point at targetID through
// soft_references, newest-updated first. A source appears once even when it
// both links and mentions the target.
func ReadBacklinks(indexPath, targetID string) ([]Backlink, error) {
	trimmedID := strings.TrimSpace(targetID)
	if trimmedID == "" {
		return nil, fmt.Errorf("node id must not be empty")
	}

	database, release, err := acquireIndexDB(indexPath)
	if err != nil {
		return nil, fmt.Errorf("open index database: %w", err)
	}
	defer release()

	return queryBacklinks(database, trimmedID)
}

func queryBacklinks(db *sql.DB, targetID string) ([]Backlink, error) {
	rows, err := db.Query(
		`SELECT d.id, d.type, d.graph, d.title, d.path
		 FROM soft_references s
		 JOIN documents d ON d.id = s.document_id
		 WHERE s.reference_id = ?
		 ORDER BY d.updated_at DESC, d.title, d.id`,
		targetID,
	)
	if err != nil {
		return nil, fmt.Errorf("query backlinks: %w", err)
	}
	defer rows.Close()

	backlinks := []Backlink{}
	for rows.Next() {
		var backlink Backlink
		if err := rows.Scan(&backlink.ID, &backlink.Type, &backlink.Graph, &backlink.Title, &backlink.Path); err != nil {
			return nil, fmt.Errorf("scan backlink: %w", err)
		}
		backlinks = append(backlinks, backlink)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate backlinks: %w", err)
	}
	return backlinks, nil
}
