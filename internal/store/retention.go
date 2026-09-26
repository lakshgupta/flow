package store

import (
	"database/sql"
	"fmt"
)

// DefaultRevisionRetention is how many of a document's newest revisions the
// store keeps.
//
// Revision history is a recovery aid, not an audit log: the editor autosaves on
// a 400 ms idle / 4 s max-gap cadence, so an unbounded append-on-save history
// grows `flow.db` (and every pre-upgrade snapshot of it) without bound. Keeping
// the newest revisions preserves "undo a bad save" while bounding the file.
//
// The policy is enforced on every write that appends a revision, so history can
// never grow past the limit, and `PruneRevisions` applies the same policy to a
// database that already holds more.
const DefaultRevisionRetention = 50

// pruneRevisionsTx trims a single document's history to its newest limit
// revisions. The newest revision is always kept, so the current body can never
// lose its snapshot.
func pruneRevisionsTx(transaction *sql.Tx, documentID string, limit int) error {
	limit = normalizeRetention(limit)

	if _, err := transaction.Exec(
		`DELETE FROM document_revisions
		 WHERE document_id = ?
		   AND id NOT IN (
				SELECT id FROM document_revisions
				WHERE document_id = ?
				ORDER BY id DESC
				LIMIT ?
		   )`,
		documentID, documentID, limit,
	); err != nil {
		return fmt.Errorf("store: prune revisions for %s: %w", documentID, err)
	}
	return nil
}

// PruneRevisions applies the retention policy to every document in the database
// and reports how many revisions were removed. Writes already prune as they go;
// this is the maintenance entry point for a database that accumulated history
// before the policy existed (or under a larger limit).
func (s *Store) PruneRevisions(limit int) (int, error) {
	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWrite(func() (int, error) { return s.pruneRevisions(limit) })
}

func (s *Store) pruneRevisions(limit int) (int, error) {
	limit = normalizeRetention(limit)

	result, err := s.db.Exec(
		`DELETE FROM document_revisions
		 WHERE id IN (
			SELECT id FROM (
				SELECT id,
				       ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY id DESC) AS position
				FROM document_revisions
			)
			WHERE position > ?
		 )`,
		limit,
	)
	if err != nil {
		return 0, fmt.Errorf("store: prune revisions: %w", err)
	}

	removed, err := result.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("store: prune revisions: %w", err)
	}
	return int(removed), nil
}

// normalizeRetention keeps the newest revision even for a nonsensical limit.
func normalizeRetention(limit int) int {
	if limit < 1 {
		return 1
	}
	return limit
}
