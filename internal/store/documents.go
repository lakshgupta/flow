package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// ErrNotFound is returned when a requested document does not exist.
var ErrNotFound = errors.New("store: document not found")

// DefaultContentFormat is the content encoding used when a document does not
// carry one. Document bodies are Editor.js block JSON.
const DefaultContentFormat = "editorjs"

// Document is one canonical workspace document.
type Document struct {
	ID            string
	Type          string
	FeatureSlug   string
	Graph         string
	Title         string
	Description   string
	BodyJSON      string
	ContentFormat string
	Tags          []string
	CreatedAt     time.Time
	UpdatedAt     time.Time
	TaskStatus    string
	CommandName   string
	CommandRun    string
	// Path is the document's original location relative to `.flow/data`
	// (for example "home.md" or "content/design/…/design.md"). It is kept so
	// markdown export reproduces the same tree.
	Path string
	// FrontmatterJSON preserves frontmatter fields the schema does not model
	// explicitly (links, command env, color, session) so export is lossless.
	FrontmatterJSON string
}

// Revision is one append-on-save snapshot of a document body.
type Revision struct {
	ID            int64
	DocumentID    string
	BodyJSON      string
	ContentFormat string
	CreatedAt     time.Time
}

// DocumentFilter narrows ListDocuments results. Empty fields match everything.
type DocumentFilter struct {
	Type        string
	Graph       string
	FeatureSlug string
	TaskStatus  string
}

const selectDocumentColumns = `
SELECT id, type, feature_slug, graph, title, description_text, body_json,
       content_format, tags_json, created_at, updated_at, task_status,
       command_name, command_run, path, frontmatter_json
FROM documents`

// CreateDocument inserts a document and records its initial revision in one
// transaction.
//
// Writers are serialized per database path inside this process and retried on
// transient SQLite lock contention, so an overlapping save waits instead of
// failing with SQLITE_BUSY.
func (s *Store) CreateDocument(doc Document) (Document, error) {
	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWrite(func() (Document, error) { return s.createDocument(doc) })
}

func (s *Store) createDocument(doc Document) (Document, error) {
	transaction, err := s.db.Begin()
	if err != nil {
		return Document{}, fmt.Errorf("store: begin create: %w", err)
	}
	defer func() { _ = transaction.Rollback() }()

	created, err := createDocumentTx(transaction, doc)
	if err != nil {
		return Document{}, err
	}

	if err := transaction.Commit(); err != nil {
		return Document{}, fmt.Errorf("store: commit create: %w", err)
	}

	return created, nil
}

// createDocumentTx inserts a document and its initial revision inside an
// existing transaction; the caller commits.
func createDocumentTx(transaction *sql.Tx, doc Document) (Document, error) {
	if strings.TrimSpace(doc.ID) == "" {
		return Document{}, fmt.Errorf("store: document id must not be empty")
	}
	if strings.TrimSpace(doc.Type) == "" {
		return Document{}, fmt.Errorf("store: document type must not be empty")
	}

	doc = normalizeDocument(doc)
	now := time.Now().UTC()
	if doc.CreatedAt.IsZero() {
		doc.CreatedAt = now
	}
	doc.UpdatedAt = now

	tagsJSON, err := encodeTags(doc.Tags)
	if err != nil {
		return Document{}, err
	}

	if _, err := transaction.Exec(
		`INSERT INTO documents (
			id, type, feature_slug, graph, title, description_text, body_json,
			content_format, tags_json, created_at, updated_at, task_status,
			command_name, command_run, path, frontmatter_json
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		doc.ID, doc.Type, doc.FeatureSlug, doc.Graph, doc.Title, doc.Description,
		doc.BodyJSON, doc.ContentFormat, tagsJSON, formatTime(doc.CreatedAt),
		formatTime(doc.UpdatedAt), doc.TaskStatus, doc.CommandName, doc.CommandRun,
		doc.Path, doc.FrontmatterJSON,
	); err != nil {
		return Document{}, fmt.Errorf("store: insert document: %w", err)
	}

	if err := insertRevision(transaction, doc); err != nil {
		return Document{}, err
	}

	return doc, nil
}

// GetDocument returns one document by id.
func (s *Store) GetDocument(id string) (Document, error) {
	row := s.db.QueryRow(selectDocumentColumns+` WHERE id = ?`, id)
	doc, err := scanDocument(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Document{}, ErrNotFound
	}
	if err != nil {
		return Document{}, fmt.Errorf("store: read document %s: %w", id, err)
	}
	return doc, nil
}

// GetDocumentByPath returns one document by its data-relative path (the form
// recorded in `documents.path`, for example "content/notes/a.md"). The lookup is
// an indexed query — see `documents_path_idx` — so callers never scan the table.
func (s *Store) GetDocumentByPath(path string) (Document, error) {
	row := s.db.QueryRow(selectDocumentColumns+` WHERE path = ?`, path)
	doc, err := scanDocument(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Document{}, ErrNotFound
	}
	if err != nil {
		return Document{}, fmt.Errorf("store: read document at %s: %w", path, err)
	}
	return doc, nil
}

// UpdateDocument replaces a document's fields and appends a revision only when
// the body actually changed. The original CreatedAt is preserved and UpdatedAt
// is bumped. The whole update runs in one transaction.
//
// Writers are serialized per database path inside this process and retried on
// transient SQLite lock contention, so an overlapping save waits instead of
// failing with SQLITE_BUSY.
func (s *Store) UpdateDocument(doc Document) (Document, error) {
	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWrite(func() (Document, error) { return s.updateDocument(doc) })
}

func (s *Store) updateDocument(doc Document) (Document, error) {
	transaction, err := s.db.Begin()
	if err != nil {
		return Document{}, fmt.Errorf("store: begin update: %w", err)
	}
	defer func() { _ = transaction.Rollback() }()

	updated, err := updateDocumentTx(transaction, doc)
	if err != nil {
		return Document{}, err
	}

	if err := transaction.Commit(); err != nil {
		return Document{}, fmt.Errorf("store: commit update: %w", err)
	}

	return updated, nil
}

// updateDocumentTx replaces a document's fields inside an existing transaction,
// appending a revision only when the body changed. The caller commits.
func updateDocumentTx(transaction *sql.Tx, doc Document) (Document, error) {
	if strings.TrimSpace(doc.ID) == "" {
		return Document{}, fmt.Errorf("store: document id must not be empty")
	}

	doc = normalizeDocument(doc)

	var existingBody, existingFormat, existingCreated string
	err := transaction.QueryRow(
		`SELECT body_json, content_format, created_at FROM documents WHERE id = ?`,
		doc.ID,
	).Scan(&existingBody, &existingFormat, &existingCreated)
	if errors.Is(err, sql.ErrNoRows) {
		return Document{}, ErrNotFound
	}
	if err != nil {
		return Document{}, fmt.Errorf("store: read document %s: %w", doc.ID, err)
	}

	doc.CreatedAt = parseTime(existingCreated)
	doc.UpdatedAt = time.Now().UTC()
	bodyChanged := doc.BodyJSON != existingBody || doc.ContentFormat != existingFormat

	tagsJSON, err := encodeTags(doc.Tags)
	if err != nil {
		return Document{}, err
	}

	result, err := transaction.Exec(
		`UPDATE documents SET
			type = ?, feature_slug = ?, graph = ?, title = ?, description_text = ?,
			body_json = ?, content_format = ?, tags_json = ?, updated_at = ?,
			task_status = ?, command_name = ?, command_run = ?, path = ?,
			frontmatter_json = ?
		WHERE id = ?`,
		doc.Type, doc.FeatureSlug, doc.Graph, doc.Title, doc.Description,
		doc.BodyJSON, doc.ContentFormat, tagsJSON, formatTime(doc.UpdatedAt),
		doc.TaskStatus, doc.CommandName, doc.CommandRun, doc.Path,
		doc.FrontmatterJSON, doc.ID,
	)
	if err != nil {
		return Document{}, fmt.Errorf("store: update document %s: %w", doc.ID, err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return Document{}, fmt.Errorf("store: update document %s: %w", doc.ID, err)
	}
	if affected == 0 {
		return Document{}, ErrNotFound
	}

	if bodyChanged {
		if err := insertRevision(transaction, doc); err != nil {
			return Document{}, err
		}
	}

	return doc, nil
}

// RenameDocument changes a document's id in place within a single transaction,
// carrying its revisions and attachment references to the new id. Because the
// old and new identity are the same row, an interrupted rename can never leave
// the document missing — unlike a delete-then-create pair, which has a window
// where neither row exists and the revision history has already been dropped.
//
// The original CreatedAt is preserved; UpdatedAt is bumped. A revision is
// appended only when the body actually changed.
func (s *Store) RenameDocument(previousID string, doc Document) (Document, error) {
	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWrite(func() (Document, error) { return s.renameDocument(previousID, doc) })
}

func (s *Store) renameDocument(previousID string, doc Document) (Document, error) {
	if strings.TrimSpace(previousID) == "" {
		return Document{}, fmt.Errorf("store: previous document id must not be empty")
	}
	if strings.TrimSpace(doc.ID) == "" {
		return Document{}, fmt.Errorf("store: document id must not be empty")
	}
	if previousID == doc.ID {
		return s.updateDocument(doc)
	}

	doc = normalizeDocument(doc)

	transaction, err := s.db.Begin()
	if err != nil {
		return Document{}, fmt.Errorf("store: begin rename: %w", err)
	}
	defer func() { _ = transaction.Rollback() }()

	var existingBody, existingFormat, existingCreated string
	err = transaction.QueryRow(
		`SELECT body_json, content_format, created_at FROM documents WHERE id = ?`,
		previousID,
	).Scan(&existingBody, &existingFormat, &existingCreated)
	if errors.Is(err, sql.ErrNoRows) {
		return Document{}, ErrNotFound
	}
	if err != nil {
		return Document{}, fmt.Errorf("store: read document %s: %w", previousID, err)
	}

	doc.CreatedAt = parseTime(existingCreated)
	doc.UpdatedAt = time.Now().UTC()
	bodyChanged := doc.BodyJSON != existingBody || doc.ContentFormat != existingFormat

	tagsJSON, err := encodeTags(doc.Tags)
	if err != nil {
		return Document{}, err
	}

	result, err := transaction.Exec(
		`UPDATE documents SET
			id = ?, type = ?, feature_slug = ?, graph = ?, title = ?, description_text = ?,
			body_json = ?, content_format = ?, tags_json = ?, updated_at = ?,
			task_status = ?, command_name = ?, command_run = ?, path = ?,
			frontmatter_json = ?
		WHERE id = ?`,
		doc.ID, doc.Type, doc.FeatureSlug, doc.Graph, doc.Title, doc.Description,
		doc.BodyJSON, doc.ContentFormat, tagsJSON, formatTime(doc.UpdatedAt),
		doc.TaskStatus, doc.CommandName, doc.CommandRun, doc.Path,
		doc.FrontmatterJSON, previousID,
	)
	if err != nil {
		return Document{}, fmt.Errorf("store: rename document %s: %w", previousID, err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return Document{}, fmt.Errorf("store: rename document %s: %w", previousID, err)
	}
	if affected == 0 {
		return Document{}, ErrNotFound
	}

	if _, err := transaction.Exec(
		`UPDATE document_revisions SET document_id = ? WHERE document_id = ?`,
		doc.ID, previousID,
	); err != nil {
		return Document{}, fmt.Errorf("store: move revisions for %s: %w", previousID, err)
	}
	if _, err := transaction.Exec(
		`UPDATE attachments SET document_id = ? WHERE document_id = ?`,
		doc.ID, previousID,
	); err != nil {
		return Document{}, fmt.Errorf("store: move attachments for %s: %w", previousID, err)
	}

	if bodyChanged {
		if err := insertRevision(transaction, doc); err != nil {
			return Document{}, err
		}
	}

	if err := transaction.Commit(); err != nil {
		return Document{}, fmt.Errorf("store: commit rename: %w", err)
	}

	return doc, nil
}

// DeleteDocument removes a document together with its revisions and attachment
// metadata in one transaction.
func (s *Store) DeleteDocument(id string) error {
	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWriteError(func() error { return s.deleteDocument(id) })
}

func (s *Store) deleteDocument(id string) error {
	transaction, err := s.db.Begin()
	if err != nil {
		return fmt.Errorf("store: begin delete: %w", err)
	}
	defer func() { _ = transaction.Rollback() }()

	if err := deleteDocumentTx(transaction, id); err != nil {
		return err
	}

	if err := transaction.Commit(); err != nil {
		return fmt.Errorf("store: commit delete: %w", err)
	}

	return nil
}

// ApplyUpdatesAndDelete applies document updates and then deletes documents in a
// single transaction. Deleting a document and stripping the references it
// requires are one unit of work: a failure anywhere leaves neither applied, so a
// referencer can never be left stripped while the document it pointed at
// survives (and a graph delete is all-or-nothing too).
func (s *Store) ApplyUpdatesAndDelete(documentIDs []string, updates []Document) error {
	if len(documentIDs) == 0 {
		return fmt.Errorf("store: at least one document id is required")
	}

	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWriteError(func() error { return s.applyUpdatesAndDelete(documentIDs, updates) })
}

func (s *Store) applyUpdatesAndDelete(documentIDs []string, updates []Document) error {
	transaction, err := s.db.Begin()
	if err != nil {
		return fmt.Errorf("store: begin update-and-delete: %w", err)
	}
	defer func() { _ = transaction.Rollback() }()

	for _, update := range updates {
		if _, err := updateDocumentTx(transaction, update); err != nil {
			return fmt.Errorf("store: apply document update %s: %w", update.ID, err)
		}
	}

	for _, id := range documentIDs {
		if err := deleteDocumentTx(transaction, id); err != nil {
			return err
		}
	}

	if err := transaction.Commit(); err != nil {
		return fmt.Errorf("store: commit update-and-delete: %w", err)
	}

	return nil
}

// deleteDocumentTx removes a document, its revisions, and its attachment rows
// inside an existing transaction; the caller commits.
func deleteDocumentTx(transaction *sql.Tx, id string) error {
	if _, err := transaction.Exec(`DELETE FROM document_revisions WHERE document_id = ?`, id); err != nil {
		return fmt.Errorf("store: delete revisions for %s: %w", id, err)
	}
	if _, err := transaction.Exec(`DELETE FROM attachments WHERE document_id = ?`, id); err != nil {
		return fmt.Errorf("store: delete attachments for %s: %w", id, err)
	}

	result, err := transaction.Exec(`DELETE FROM documents WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("store: delete document %s: %w", id, err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("store: delete document %s: %w", id, err)
	}
	if affected == 0 {
		return ErrNotFound
	}

	return nil
}

// ImportDocuments upserts a batch of documents in one transaction: either every
// document is written or none is. Existing ids are updated (CreatedAt
// preserved, a revision appended only when the body changed) and unknown ids are
// created. It is the write primitive behind markdown import, so a failure
// partway through a large import cannot leave a partially imported database.
func (s *Store) ImportDocuments(documents []Document) (int, error) {
	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWrite(func() (int, error) { return s.importDocuments(documents) })
}

func (s *Store) importDocuments(documents []Document) (int, error) {
	transaction, err := s.db.Begin()
	if err != nil {
		return 0, fmt.Errorf("store: begin import: %w", err)
	}
	defer func() { _ = transaction.Rollback() }()

	imported := 0
	for _, doc := range documents {
		exists, err := documentExistsTx(transaction, doc.ID)
		if err != nil {
			return 0, err
		}

		if exists {
			if _, err := updateDocumentTx(transaction, doc); err != nil {
				return 0, fmt.Errorf("store: import %s: %w", doc.ID, err)
			}
		} else {
			if _, err := createDocumentTx(transaction, doc); err != nil {
				return 0, fmt.Errorf("store: import %s: %w", doc.ID, err)
			}
		}
		imported++
	}

	if err := transaction.Commit(); err != nil {
		return 0, fmt.Errorf("store: commit import: %w", err)
	}

	return imported, nil
}

// documentExistsTx reports whether a document row already exists, so an import
// can choose create or update semantics inside its single transaction.
func documentExistsTx(transaction *sql.Tx, id string) (bool, error) {
	var found int
	err := transaction.QueryRow(`SELECT 1 FROM documents WHERE id = ?`, id).Scan(&found)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("store: look up document %s: %w", id, err)
	}
	return true, nil
}

// ListDocuments returns documents matching the filter, ordered by graph, title,
// and id.
func (s *Store) ListDocuments(filter DocumentFilter) ([]Document, error) {
	query := selectDocumentColumns
	clauses := make([]string, 0, 4)
	args := make([]any, 0, 4)

	if filter.Type != "" {
		clauses = append(clauses, "type = ?")
		args = append(args, filter.Type)
	}
	if filter.Graph != "" {
		clauses = append(clauses, "graph = ?")
		args = append(args, filter.Graph)
	}
	if filter.FeatureSlug != "" {
		clauses = append(clauses, "feature_slug = ?")
		args = append(args, filter.FeatureSlug)
	}
	if filter.TaskStatus != "" {
		clauses = append(clauses, "task_status = ?")
		args = append(args, filter.TaskStatus)
	}

	if len(clauses) > 0 {
		query += " WHERE " + strings.Join(clauses, " AND ")
	}
	query += " ORDER BY graph, title, id"

	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, fmt.Errorf("store: list documents: %w", err)
	}
	defer rows.Close()

	documents := make([]Document, 0)
	for rows.Next() {
		doc, err := scanDocument(rows)
		if err != nil {
			return nil, fmt.Errorf("store: list documents: %w", err)
		}
		documents = append(documents, doc)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: list documents: %w", err)
	}

	return documents, nil
}

// ListRevisions returns a document's revision history, oldest first.
func (s *Store) ListRevisions(documentID string) ([]Revision, error) {
	rows, err := s.db.Query(
		`SELECT id, document_id, body_json, content_format, created_at
		 FROM document_revisions
		 WHERE document_id = ?
		 ORDER BY id`,
		documentID,
	)
	if err != nil {
		return nil, fmt.Errorf("store: list revisions: %w", err)
	}
	defer rows.Close()

	revisions := make([]Revision, 0)
	for rows.Next() {
		var (
			revision  Revision
			createdAt string
		)
		if err := rows.Scan(
			&revision.ID, &revision.DocumentID, &revision.BodyJSON,
			&revision.ContentFormat, &createdAt,
		); err != nil {
			return nil, fmt.Errorf("store: list revisions: %w", err)
		}
		revision.CreatedAt = parseTime(createdAt)
		revisions = append(revisions, revision)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: list revisions: %w", err)
	}

	return revisions, nil
}

// rowScanner is satisfied by both *sql.Row and *sql.Rows.
type rowScanner interface {
	Scan(dest ...any) error
}

func scanDocument(row rowScanner) (Document, error) {
	var (
		doc       Document
		tagsJSON  string
		createdAt string
		updatedAt string
	)

	if err := row.Scan(
		&doc.ID, &doc.Type, &doc.FeatureSlug, &doc.Graph, &doc.Title,
		&doc.Description, &doc.BodyJSON, &doc.ContentFormat, &tagsJSON,
		&createdAt, &updatedAt, &doc.TaskStatus, &doc.CommandName, &doc.CommandRun,
		&doc.Path, &doc.FrontmatterJSON,
	); err != nil {
		return Document{}, err
	}

	tags, err := decodeTags(tagsJSON)
	if err != nil {
		return Document{}, err
	}
	doc.Tags = tags
	doc.CreatedAt = parseTime(createdAt)
	doc.UpdatedAt = parseTime(updatedAt)

	return doc, nil
}

// insertRevision appends a snapshot of a document's body and then applies the
// revision retention policy, so every path that records history (create,
// update, rename, import) is bounded by it and no path can forget to prune.
func insertRevision(transaction *sql.Tx, doc Document) error {
	if _, err := transaction.Exec(
		`INSERT INTO document_revisions (document_id, body_json, content_format, created_at)
		 VALUES (?, ?, ?, ?)`,
		doc.ID, doc.BodyJSON, doc.ContentFormat, formatTime(doc.UpdatedAt),
	); err != nil {
		return fmt.Errorf("store: append revision for %s: %w", doc.ID, err)
	}

	return pruneRevisionsTx(transaction, doc.ID, DefaultRevisionRetention)
}

func normalizeDocument(doc Document) Document {
	if strings.TrimSpace(doc.ContentFormat) == "" {
		doc.ContentFormat = DefaultContentFormat
	}
	if doc.Tags == nil {
		doc.Tags = []string{}
	}
	if strings.TrimSpace(doc.FrontmatterJSON) == "" {
		doc.FrontmatterJSON = "{}"
	}
	return doc
}

func encodeTags(tags []string) (string, error) {
	if tags == nil {
		return "[]", nil
	}
	encoded, err := json.Marshal(tags)
	if err != nil {
		return "", fmt.Errorf("store: encode tags: %w", err)
	}
	return string(encoded), nil
}

func decodeTags(encoded string) ([]string, error) {
	if strings.TrimSpace(encoded) == "" {
		return []string{}, nil
	}
	var tags []string
	if err := json.Unmarshal([]byte(encoded), &tags); err != nil {
		return nil, fmt.Errorf("store: decode tags: %w", err)
	}
	if tags == nil {
		tags = []string{}
	}
	return tags, nil
}

func formatTime(value time.Time) string {
	return value.UTC().Format(time.RFC3339Nano)
}

func parseTime(value string) time.Time {
	if strings.TrimSpace(value) == "" {
		return time.Time{}
	}
	parsed, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		return time.Time{}
	}
	return parsed
}
