package store

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

// ErrAttachmentNotFound is returned when a requested attachment has no row.
var ErrAttachmentNotFound = errors.New("store: attachment not found")

// Attachment is one uploaded asset (image, PDF, …) recorded against the document
// that references it. The row is the reference map — a document delete knows
// which assets belong to it — and, since schema v6, also the asset's storage:
// Content holds the bytes and Size their length. A nil Content means the file
// still lives on disk (a row written before v6, or one whose bytes have not
// been inlined yet), so readers fall back to the filesystem.
type Attachment struct {
	// Path is the asset's `.flow`-relative location, for example
	// "data/content/notes/diagram.png" — the same form the
	// `/api/files?path=…` URL uses. It is the table's primary key.
	Path string
	// DocumentID is the owning document's id, or empty for an unassociated
	// upload (a file dropped into `data/uploads/` with no document context).
	DocumentID string
	// Mime is the asset's content type, derived from its extension.
	Mime string
	// CreatedAt is when the upload was recorded.
	CreatedAt time.Time
	// Content is the asset's bytes, or nil when they are not inlined.
	Content []byte
	// Size is the byte length of the asset (0 for a legacy row with no bytes).
	Size int64
}

// RecordAttachment records an uploaded asset for a document, including its
// bytes. Recording the same path again updates its owner, mime, and content
// (the file was re-uploaded or restored) without changing when it was first
// recorded. A nil Content means "no bytes supplied" rather than "empty file":
// the stored bytes and size are kept, so a metadata-only re-record cannot
// silently erase an asset that is already inlined.
func (s *Store) RecordAttachment(attachment Attachment) (Attachment, error) {
	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWrite(func() (Attachment, error) { return s.recordAttachment(attachment) })
}

func (s *Store) recordAttachment(attachment Attachment) (Attachment, error) {
	if strings.TrimSpace(attachment.Path) == "" {
		return Attachment{}, fmt.Errorf("store: attachment path must not be empty")
	}

	if attachment.CreatedAt.IsZero() {
		attachment.CreatedAt = time.Now().UTC()
	} else {
		attachment.CreatedAt = attachment.CreatedAt.UTC()
	}
	if attachment.Size == 0 && attachment.Content != nil {
		attachment.Size = int64(len(attachment.Content))
	}

	if _, err := s.db.Exec(
		`INSERT INTO attachments (path, document_id, mime, created_at, content, size)
		 VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT(path) DO UPDATE SET
			document_id = excluded.document_id,
			mime = excluded.mime,
			content = COALESCE(excluded.content, attachments.content),
			size = CASE WHEN excluded.content IS NULL THEN attachments.size ELSE excluded.size END`,
		attachment.Path, attachment.DocumentID, attachment.Mime, formatTime(attachment.CreatedAt),
		attachment.Content, attachment.Size,
	); err != nil {
		return Attachment{}, fmt.Errorf("store: record attachment %s: %w", attachment.Path, err)
	}

	// Re-record keeps the original created_at, so report what is stored rather
	// than the timestamp this call generated.
	stored, err := s.getAttachment(attachment.Path)
	if err != nil {
		return Attachment{}, err
	}
	return stored, nil
}

// GetAttachment returns one attachment by its `.flow`-relative path.
func (s *Store) GetAttachment(path string) (Attachment, error) {
	return s.getAttachment(path)
}

func (s *Store) getAttachment(path string) (Attachment, error) {
	row := s.db.QueryRow(
		`SELECT path, document_id, mime, created_at, size, content FROM attachments WHERE path = ?`,
		path,
	)
	attachment, err := scanAttachmentWithContent(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Attachment{}, ErrAttachmentNotFound
	}
	if err != nil {
		return Attachment{}, fmt.Errorf("store: read attachment %s: %w", path, err)
	}
	return attachment, nil
}

// ListAttachments returns the attachments recorded for a document id, oldest
// first. An empty document id returns the unassociated uploads. Listings carry
// metadata only — Content is nil — so a delete cascade or a graph rename never
// pulls asset blobs into memory; call GetAttachment when bytes are needed.
func (s *Store) ListAttachments(documentID string) ([]Attachment, error) {
	return s.listAttachments(`WHERE document_id = ?`, documentID)
}

// ListAllAttachments returns every recorded attachment, oldest first. It is used
// by operations that move whole directories of assets (a graph rename).
func (s *Store) ListAllAttachments() ([]Attachment, error) {
	return s.listAttachments(``)
}

func (s *Store) listAttachments(whereClause string, args ...any) ([]Attachment, error) {
	rows, err := s.db.Query(
		`SELECT path, document_id, mime, created_at, size FROM attachments `+whereClause+` ORDER BY created_at, path`,
		args...,
	)
	if err != nil {
		return nil, fmt.Errorf("store: list attachments: %w", err)
	}
	defer rows.Close()

	attachments := make([]Attachment, 0)
	for rows.Next() {
		attachment, err := scanAttachment(rows)
		if err != nil {
			return nil, fmt.Errorf("store: list attachments: %w", err)
		}
		attachments = append(attachments, attachment)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: list attachments: %w", err)
	}

	return attachments, nil
}

// ListAttachmentContents returns every attachment whose bytes are inlined in the
// store, with Content populated and ordered by path. Rows whose bytes still live
// on disk (NULL content) are skipped, so an export or archive writes the store's
// own copy and leaves a legacy file to the caller's disk fallback. Unlike
// ListAllAttachments it is allowed to pull blobs, because its callers are about
// to write them out.
func (s *Store) ListAttachmentContents() ([]Attachment, error) {
	rows, err := s.db.Query(
		`SELECT path, document_id, mime, created_at, size, content FROM attachments WHERE content IS NOT NULL ORDER BY path`,
	)
	if err != nil {
		return nil, fmt.Errorf("store: list attachment contents: %w", err)
	}
	defer rows.Close()

	attachments := make([]Attachment, 0)
	for rows.Next() {
		attachment, err := scanAttachmentWithContent(rows)
		if err != nil {
			return nil, fmt.Errorf("store: list attachment contents: %w", err)
		}
		attachments = append(attachments, attachment)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: list attachment contents: %w", err)
	}

	return attachments, nil
}

// RepathAttachments records that a batch of assets moved (a document rename moves
// the images stored beside it). Recording the new path creates the row when the
// asset was never tracked and drops the old one, so a later document delete
// removes the files that actually belong to it. The asset's bytes travel with
// the row — a rename must not silently un-inline an asset.
func (s *Store) RepathAttachments(moves map[string]string) error {
	if len(moves) == 0 {
		return nil
	}

	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWriteError(func() error { return s.repathAttachments(moves) })
}

func (s *Store) repathAttachments(moves map[string]string) error {
	for previousPath, nextPath := range moves {
		transaction, err := s.db.Begin()
		if err != nil {
			return fmt.Errorf("store: begin attachment repath: %w", err)
		}

		var documentID, mime, createdAt string
		var size int64
		var content []byte
		err = transaction.QueryRow(
			`SELECT document_id, mime, created_at, size, content FROM attachments WHERE path = ?`,
			previousPath,
		).Scan(&documentID, &mime, &createdAt, &size, &content)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			// The asset was never tracked; nothing to move.
			_ = transaction.Rollback()
			continue
		case err != nil:
			_ = transaction.Rollback()
			return fmt.Errorf("store: read attachment %s: %w", previousPath, err)
		}

		if _, err := transaction.Exec(`DELETE FROM attachments WHERE path = ?`, previousPath); err != nil {
			_ = transaction.Rollback()
			return fmt.Errorf("store: drop attachment %s: %w", previousPath, err)
		}
		if _, err := transaction.Exec(
			`INSERT INTO attachments (path, document_id, mime, created_at, content, size) VALUES (?, ?, ?, ?, ?, ?)`,
			nextPath, documentID, mime, createdAt, content, size,
		); err != nil {
			_ = transaction.Rollback()
			return fmt.Errorf("store: record attachment %s: %w", nextPath, err)
		}

		if err := transaction.Commit(); err != nil {
			return fmt.Errorf("store: commit attachment repath: %w", err)
		}
	}

	return nil
}

// scanAttachment reads a metadata-only row: size yes, content no. Listings use
// it so list-shaped queries never load blobs.
func scanAttachment(row rowScanner) (Attachment, error) {
	var (
		attachment Attachment
		createdAt  string
	)
	if err := row.Scan(&attachment.Path, &attachment.DocumentID, &attachment.Mime, &createdAt, &attachment.Size); err != nil {
		return Attachment{}, err
	}
	attachment.CreatedAt = parseTime(createdAt)
	return attachment, nil
}

// scanAttachmentWithContent reads a full row including the inlined bytes.
func scanAttachmentWithContent(row rowScanner) (Attachment, error) {
	var (
		attachment Attachment
		createdAt  string
	)
	if err := row.Scan(
		&attachment.Path, &attachment.DocumentID, &attachment.Mime, &createdAt,
		&attachment.Size, &attachment.Content,
	); err != nil {
		return Attachment{}, err
	}
	attachment.CreatedAt = parseTime(createdAt)
	return attachment, nil
}
