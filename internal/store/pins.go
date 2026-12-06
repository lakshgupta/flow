package store

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"
)

// Pin is one pinned block joined with the document that owns it. Title, Path
// and Graph are read fresh from the documents table so a renamed or moved
// document is reflected on the Pinned page without rewriting pins.
type Pin struct {
	DocumentID string
	BlockID    string
	PinnedAt   time.Time
	Title      string
	Path       string
	Graph      string
	BodyJSON   string
}

// PinBlock records a block as pinned. Pinning an already pinned block refreshes
// its pin time instead of failing, so repeated clicks are harmless.
func (s *Store) PinBlock(documentID string, blockID string, pinnedAt time.Time) error {
	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWriteError(func() error {
		_, err := s.db.Exec(
			`INSERT INTO pinned_blocks(document_id, block_id, pinned_at) VALUES(?, ?, ?)
			 ON CONFLICT(document_id, block_id) DO UPDATE SET pinned_at = excluded.pinned_at`,
			documentID,
			blockID,
			pinnedAt.UTC().Format(time.RFC3339Nano),
		)
		if err != nil {
			return fmt.Errorf("store: pin block: %w", err)
		}
		return nil
	})
}

// UnpinBlock removes one pin. It reports whether a row was removed so callers
// can treat an already-absent pin as success.
func (s *Store) UnpinBlock(documentID string, blockID string) (bool, error) {
	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	var removed bool
	err := retryWriteError(func() error {
		result, err := s.db.Exec(
			`DELETE FROM pinned_blocks WHERE document_id = ? AND block_id = ?`,
			documentID,
			blockID,
		)
		if err != nil {
			return fmt.Errorf("store: unpin block: %w", err)
		}
		affected, err := result.RowsAffected()
		if err != nil {
			return fmt.Errorf("store: unpin block: %w", err)
		}
		removed = affected > 0
		return nil
	})
	if err != nil {
		return false, err
	}
	return removed, nil
}

// PinnedBlockIDs returns the ids pinned in one document.
func (s *Store) PinnedBlockIDs(documentID string) ([]string, error) {
	rows, err := s.db.Query(
		`SELECT block_id FROM pinned_blocks WHERE document_id = ? ORDER BY pinned_at DESC`,
		documentID,
	)
	if err != nil {
		return nil, fmt.Errorf("store: list document pins: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("store: scan document pin: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: iterate document pins: %w", err)
	}
	if ids == nil {
		ids = []string{}
	}
	return ids, nil
}

// ListPins returns every pin with the owning document's current title, path,
// graph and body so callers can resolve block metadata. Ordering by block
// creation date happens in core, which understands block JSON.
func (s *Store) ListPins() ([]Pin, error) {
	rows, err := s.db.Query(
		`SELECT p.document_id, p.block_id, p.pinned_at, d.title, d.path, d.graph, d.body_json
		 FROM pinned_blocks p
		 JOIN documents d ON d.id = p.document_id
		 ORDER BY p.pinned_at DESC`,
	)
	if err != nil {
		return nil, fmt.Errorf("store: list pins: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var pins []Pin
	for rows.Next() {
		var pin Pin
		var pinnedAt string
		if err := rows.Scan(
			&pin.DocumentID,
			&pin.BlockID,
			&pinnedAt,
			&pin.Title,
			&pin.Path,
			&pin.Graph,
			&pin.BodyJSON,
		); err != nil {
			return nil, fmt.Errorf("store: scan pin: %w", err)
		}
		parsed, err := time.Parse(time.RFC3339Nano, pinnedAt)
		if err != nil {
			return nil, fmt.Errorf("store: parse pin time: %w", err)
		}
		pin.PinnedAt = parsed
		pins = append(pins, pin)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: iterate pins: %w", err)
	}
	if pins == nil {
		pins = []Pin{}
	}
	return pins, nil
}

// DeletePinsForDocument removes every pin owned by a document.
func (s *Store) DeletePinsForDocument(documentID string) error {
	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWriteError(func() error {
		if _, err := s.db.Exec(`DELETE FROM pinned_blocks WHERE document_id = ?`, documentID); err != nil {
			return fmt.Errorf("store: delete pins for %s: %w", documentID, err)
		}
		return nil
	})
}

// deletePinsForDocumentTx removes a document's pins inside the caller's
// transaction, so document deletion and pin cleanup are one unit of work.
func deletePinsForDocumentTx(transaction *sql.Tx, documentID string) error {
	if _, err := transaction.Exec(`DELETE FROM pinned_blocks WHERE document_id = ?`, documentID); err != nil {
		return fmt.Errorf("store: delete pins for %s: %w", documentID, err)
	}
	return nil
}

// BlockMetadata is the durable per-block identity and creation time stored in
// Editor.js tune data under the flowBlock tune.
type BlockMetadata struct {
	BlockID   string `json:"blockId"`
	CreatedAt string `json:"createdAt"`
}

// backfillBlockMetadata adds `tunes.flowBlock` to every block that lacks it.
// The document's creation time stands in for a block creation time that was
// never recorded; blocks that already carry metadata are untouched.
func backfillBlockMetadata(body []byte, documentCreatedAt string) ([]byte, bool, error) {
	var blocks []map[string]any
	if err := json.Unmarshal(body, &blocks); err != nil {
		// Markdown-era documents keep their body as text; there is nothing to
		// annotate and no reason to fail the whole migration for them.
		return body, false, nil
	}
	if blocks == nil {
		return body, false, nil
	}

	changed := false
	for _, block := range blocks {
		tunes, ok := block["tunes"].(map[string]any)
		if !ok {
			tunes = map[string]any{}
		}
		if _, exists := tunes["flowBlock"]; exists {
			continue
		}
		blockID, err := newBlockID()
		if err != nil {
			return body, false, err
		}
		tunes["flowBlock"] = map[string]any{
			"blockId":   blockID,
			"createdAt": documentCreatedAt,
		}
		block["tunes"] = tunes
		changed = true
	}
	if !changed {
		return body, false, nil
	}

	encoded, err := json.Marshal(blocks)
	if err != nil {
		return body, false, fmt.Errorf("encode block metadata: %w", err)
	}
	return encoded, true, nil
}

// newBlockID mints a UUIDv4 for block identity without pulling in another
// dependency for one call site.
func newBlockID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("generate block id: %w", err)
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf(
		"%x-%x-%x-%x-%x",
		b[0:4],
		b[4:6],
		b[6:8],
		b[8:10],
		b[10:16],
	), nil
}
