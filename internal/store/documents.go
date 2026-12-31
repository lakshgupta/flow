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

// ErrStaleDocument reports that an update was rejected because the snapshot it
// was based on has already been replaced by a newer commit. Callers detect it
// with errors.Is(err, ErrStaleDocument) and reload before retrying.
//
// The guard exists because every save writes a whole document body: without a
// precondition, a client holding an in-memory copy from before another writer's
// commit silently reverts that commit and is handed a success. The store cannot
// infer a writer's base on its own, so callers opt in by declaring the
// timestamp they read (Document.BaseUpdatedAt).
var ErrStaleDocument = errors.New("store: stale document snapshot")

// StaleDocumentError is the concrete ErrStaleDocument returned when a declared
// base snapshot is older than the document's live updated_at.
//
// The timestamps it carries are the values actually compared, so a caller can
// show the user how far behind their copy is.
//
// Detecting the conflict only needs the sentinel: errors.Is(err,
// ErrStaleDocument) is true for this error.
//
// Timestamps are compared at second granularity, because that is the precision
// documents expose to clients: a timestamp a client read back from the API must
// never be mistaken for a stale base.
//
//	// The declared base deliberately replaces no other check — a zero base (the
//
// default) writes unconditionally, which is what creates, imports,
// migrations, and repairs need.
type StaleDocumentError struct {
	// ID is the document the update targeted.
	ID string
	// Base is the snapshot the caller declared it was writing against.
	Base time.Time
	// Live is the document's updated_at at the moment the write was rejected.
	Live time.Time
	// BaseRevision and LiveRevision are the exact revision numbers compared
	// when the caller declared a revision precondition.
	BaseRevision int64
	LiveRevision int64
}

// Error renders the conflict. It names the document and both timestamps so a
// failed save is diagnosable from logs alone, and it opens with the stable
// "document conflict" phrase that transports carry verbatim to their clients:
// the desktop app's bindings reject with this string only, so the frontend
// detects the conflict by matching that phrase (HTTP callers use the 409 that
// accompanies it).
func (e StaleDocumentError) Error() string {
	return fmt.Sprintf(
		"document conflict: %s was updated at %s after your %s snapshot; reload and retry",
		e.ID, formatTime(e.Live), formatTime(e.Base),
	)
}

// Is reports the ErrStaleDocument sentinel so errors.Is works on wrapped errors.
func (e StaleDocumentError) Is(target error) bool { return target == ErrStaleDocument }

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
	// BaseUpdatedAt, when non-zero, is the updated_at of the snapshot the caller
	// read and based this write on. The store rejects the write with
	// StaleDocumentError when the live row is newer, so a writer holding a stale
	// copy cannot silently revert another writer's commit. Zero means the call
	// declares no precondition (a create, an import, a migration, or a repair)
	// and the write always wins. The stored updated_at is always now(); this
	// field is an input, never an output, and is not persisted.
	BaseUpdatedAt time.Time
	// BaseRevision, when non-zero, is the exact revision the caller read and
	// based this write on. The store rejects the write when it differs from the
	// live row's revision, even when both writes fall in the same second.
	// Zero means the call declares no revision precondition.
	BaseRevision int64
	// Revision is the live document revision number, incremented on every real
	// write (including metadata-only updates). It starts at 1 on create.
	Revision    int64
	TaskStatus  string
	CommandName string
	CommandRun  string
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
       command_name, command_run, path, frontmatter_json, revision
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

	doc.Revision = 1
	tagsJSON, err := encodeTags(doc.Tags)
	if err != nil {
		return Document{}, err
	}

	if _, err := transaction.Exec(
		`INSERT INTO documents (
			id, type, feature_slug, graph, title, description_text, body_json,
			content_format, tags_json, created_at, updated_at, task_status,
			command_name, command_run, path, frontmatter_json, revision
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		doc.ID, doc.Type, doc.FeatureSlug, doc.Graph, doc.Title, doc.Description,
		doc.BodyJSON, doc.ContentFormat, tagsJSON, formatTime(doc.CreatedAt),
		formatTime(doc.UpdatedAt), doc.TaskStatus, doc.CommandName, doc.CommandRun,
		doc.Path, doc.FrontmatterJSON, doc.Revision,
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
// is bumped — unless every persisted column already equals the stored row, in
// which case nothing is written and the stored UpdatedAt is returned unchanged.
// The whole update runs in one transaction.
//
// Writers are serialized per database path inside this process and retried on
// transient SQLite lock contention, so an overlapping save waits instead of
// failing with SQLITE_BUSY.
func (s *Store) UpdateDocument(doc Document) (Document, error) {
	updated, _, err := s.UpdateDocumentReportingChange(doc)
	return updated, err
}

// UpdateDocumentReportingChange is UpdateDocument plus the one thing a caller
// that maintains derived state cannot infer from the result: whether the write
// actually changed the row. It reports false for the no-op case above — the row
// was not rewritten, updated_at did not move, and no revision was appended — so
// a caller refreshing a projection derived from the store can skip the work
// instead of rebuilding a projection that cannot differ. A stale-base rejection
// still fails, so the reporting caller sees the same conflict semantics.
func (s *Store) UpdateDocumentReportingChange(doc Document) (Document, bool, error) {
	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	// retryWrite carries one value, so the document and the flag travel together.
	type writeResult struct {
		document Document
		changed  bool
	}
	result, err := retryWrite(func() (writeResult, error) {
		document, changed, err := s.updateDocument(doc)
		return writeResult{document: document, changed: changed}, err
	})
	return result.document, result.changed, err
}

func (s *Store) updateDocument(doc Document) (Document, bool, error) {
	transaction, err := s.db.Begin()
	if err != nil {
		return Document{}, false, fmt.Errorf("store: begin update: %w", err)
	}
	defer func() { _ = transaction.Rollback() }()

	updated, changed, err := updateDocumentTx(transaction, doc)
	if err != nil {
		return Document{}, false, err
	}

	if err := transaction.Commit(); err != nil {
		return Document{}, false, fmt.Errorf("store: commit update: %w", err)
	}

	return updated, changed, nil
}

// updateDocumentTx replaces a document's fields inside an existing transaction,
// appending a revision only when the body changed. The caller commits.
//
// When doc.BaseUpdatedAt is set and older than the row's live updated_at the
// write is rejected with StaleDocumentError and nothing is written, so the newer
// commit survives.
//
// When every persisted column already equals the stored row the update is a
// true no-op: the row is not rewritten, updated_at does not move, and no
// revision is appended. The database is only written when there is a real
// update or addition — a redundant save must not look like a commit or
// invalidate another writer's base snapshot. The comparison is exact string
// equality over normalized values, so anything unequal still writes.
//
// The returned bool reports whether the row was written, so a caller that keeps
// a projection derived from the store can skip refreshing it for a no-op.
func updateDocumentTx(transaction *sql.Tx, doc Document) (Document, bool, error) {
	if strings.TrimSpace(doc.ID) == "" {
		return Document{}, false, fmt.Errorf("store: document id must not be empty")
	}

	doc = normalizeDocument(doc)

	var existingType, existingFeatureSlug, existingGraph, existingTitle, existingDescription string
	var existingBody, existingFormat, existingTagsJSON, existingCreated, existingUpdated string
	var existingStatus, existingCommandName, existingCommandRun, existingPath, existingFrontmatter string
	var existingRevision int64
	err := transaction.QueryRow(
		`SELECT type, feature_slug, graph, title, description_text, body_json,
		       content_format, tags_json, created_at, updated_at, task_status,
		       command_name, command_run, path, frontmatter_json, revision
		FROM documents WHERE id = ?`,
		doc.ID,
	).Scan(
		&existingType, &existingFeatureSlug, &existingGraph, &existingTitle, &existingDescription,
		&existingBody, &existingFormat, &existingTagsJSON, &existingCreated, &existingUpdated,
		&existingStatus, &existingCommandName, &existingCommandRun, &existingPath, &existingFrontmatter,
		&existingRevision,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return Document{}, false, ErrNotFound
	}
	if err != nil {
		return Document{}, false, fmt.Errorf("store: read document %s: %w", doc.ID, err)
	}

	if err := checkBaseSnapshot(doc.ID, doc.BaseUpdatedAt, doc.BaseRevision, existingUpdated, existingRevision); err != nil {
		return Document{}, false, err
	}

	tagsJSON, err := encodeTags(doc.Tags)
	if err != nil {
		return Document{}, false, err
	}

	doc.CreatedAt = parseTime(existingCreated)

	unchanged := doc.Type == existingType &&
		doc.FeatureSlug == existingFeatureSlug &&
		doc.Graph == existingGraph &&
		doc.Title == existingTitle &&
		doc.Description == existingDescription &&
		doc.BodyJSON == existingBody &&
		doc.ContentFormat == existingFormat &&
		tagsJSON == existingTagsJSON &&
		doc.TaskStatus == existingStatus &&
		doc.CommandName == existingCommandName &&
		doc.CommandRun == existingCommandRun &&
		doc.Path == existingPath &&
		doc.FrontmatterJSON == existingFrontmatter
	if unchanged {
		// Nothing differs from the stored row: leave it untouched. The base
		// snapshot check above already ran, so conflict semantics are unchanged.
		doc.UpdatedAt = parseTime(existingUpdated)
		doc.Revision = existingRevision
		return doc, false, nil
	}

	doc.UpdatedAt = time.Now().UTC()
	doc.Revision = existingRevision + 1
	bodyChanged := doc.BodyJSON != existingBody || doc.ContentFormat != existingFormat

	result, err := transaction.Exec(
		`UPDATE documents SET
			type = ?, feature_slug = ?, graph = ?, title = ?, description_text = ?,
			body_json = ?, content_format = ?, tags_json = ?, updated_at = ?,
			task_status = ?, command_name = ?, command_run = ?, path = ?,
			frontmatter_json = ?, revision = ?
		WHERE id = ?`,
		doc.Type, doc.FeatureSlug, doc.Graph, doc.Title, doc.Description,
		doc.BodyJSON, doc.ContentFormat, tagsJSON, formatTime(doc.UpdatedAt),
		doc.TaskStatus, doc.CommandName, doc.CommandRun, doc.Path,
		doc.FrontmatterJSON, doc.Revision, doc.ID,
	)
	if err != nil {
		return Document{}, false, fmt.Errorf("store: update document %s: %w", doc.ID, err)
	}

	affected, err := result.RowsAffected()
	if err != nil {
		return Document{}, false, fmt.Errorf("store: update document %s: %w", doc.ID, err)
	}
	if affected == 0 {
		return Document{}, false, ErrNotFound
	}

	if bodyChanged {
		if err := insertRevision(transaction, doc); err != nil {
			return Document{}, false, err
		}
	}

	return doc, true, nil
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
		updated, _, err := s.updateDocument(doc)
		return updated, err
	}

	doc = normalizeDocument(doc)

	transaction, err := s.db.Begin()
	if err != nil {
		return Document{}, fmt.Errorf("store: begin rename: %w", err)
	}
	defer func() { _ = transaction.Rollback() }()

	var existingBody, existingFormat, existingCreated, existingUpdated string
	var existingRevision int64
	err = transaction.QueryRow(
		`SELECT body_json, content_format, created_at, updated_at, revision FROM documents WHERE id = ?`,
		previousID,
	).Scan(&existingBody, &existingFormat, &existingCreated, &existingUpdated, &existingRevision)
	if errors.Is(err, sql.ErrNoRows) {
		return Document{}, ErrNotFound
	}
	if err != nil {
		return Document{}, fmt.Errorf("store: read document %s: %w", previousID, err)
	}

	if err := checkBaseSnapshot(previousID, doc.BaseUpdatedAt, doc.BaseRevision, existingUpdated, existingRevision); err != nil {
		return Document{}, err
	}

	doc.CreatedAt = parseTime(existingCreated)
	doc.UpdatedAt = time.Now().UTC()
	doc.Revision = existingRevision + 1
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
			frontmatter_json = ?, revision = ?
		WHERE id = ?`,
		doc.ID, doc.Type, doc.FeatureSlug, doc.Graph, doc.Title, doc.Description,
		doc.BodyJSON, doc.ContentFormat, tagsJSON, formatTime(doc.UpdatedAt),
		doc.TaskStatus, doc.CommandName, doc.CommandRun, doc.Path,
		doc.FrontmatterJSON, doc.Revision, previousID,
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
		if _, _, err := updateDocumentTx(transaction, update); err != nil {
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
	if err := deletePinsForDocumentTx(transaction, id); err != nil {
		return err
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
			if _, _, err := updateDocumentTx(transaction, doc); err != nil {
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

// DocumentSnapshot is the lightweight change-detection view of one document:
// its existence, current revision number, and updated timestamp. It lets a
// client watch open documents without loading their bodies.
type DocumentSnapshot struct {
	ID        string
	Exists    bool
	Revision  int64
	UpdatedAt time.Time
}

// DocumentSnapshots returns one snapshot per requested id, in request order.
// Missing documents are reported with Exists=false and Revision=0.
func (s *Store) DocumentSnapshots(ids []string) ([]DocumentSnapshot, error) {
	unique := make([]string, 0, len(ids))
	seen := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		unique = append(unique, id)
	}
	if len(unique) == 0 {
		return []DocumentSnapshot{}, nil
	}

	placeholders := make([]string, len(unique))
	args := make([]any, len(unique))
	for index, id := range unique {
		placeholders[index] = "?"
		args[index] = id
	}

	rows, err := s.db.Query(
		`SELECT id, revision, updated_at FROM documents WHERE id IN (`+strings.Join(placeholders, ",")+`)`,
		args...,
	)
	if err != nil {
		return nil, fmt.Errorf("store: list document snapshots: %w", err)
	}
	defer rows.Close()

	byID := make(map[string]DocumentSnapshot, len(unique))
	for rows.Next() {
		var snapshot DocumentSnapshot
		var updatedAt string
		if err := rows.Scan(&snapshot.ID, &snapshot.Revision, &updatedAt); err != nil {
			return nil, fmt.Errorf("store: scan document snapshot: %w", err)
		}
		snapshot.Exists = true
		snapshot.UpdatedAt = parseTime(updatedAt)
		byID[snapshot.ID] = snapshot
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: list document snapshots: %w", err)
	}

	snapshots := make([]DocumentSnapshot, 0, len(ids))
	for _, id := range ids {
		if snapshot, ok := byID[id]; ok {
			snapshots = append(snapshots, snapshot)
			continue
		}
		snapshots = append(snapshots, DocumentSnapshot{ID: id})
	}
	return snapshots, nil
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
		&doc.Path, &doc.FrontmatterJSON, &doc.Revision,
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

// checkBaseSnapshot enforces the optimistic-concurrency precondition of a write
// whose caller declared the snapshot it read.
//
// It returns a StaleDocumentError when base is older than the row's live
// updated_at, and nil when the caller declared no base (base is zero), when the
// stored timestamp is unreadable, or when the base is current or newer. A
// caller that mints its own timestamps must never be blocked by clock skew, so
// only a strictly older base is a conflict.
//
// When the caller declares a base revision, the exact revision number is the
// precondition and the timestamp is only reported in the error. Without a
// revision, the comparison falls back to updated_at at second granularity:
// documents expose their updated_at to clients with second precision
// (internal/core formats frontmatter timestamps as RFC3339), so a base echoed
// back from a read is at most a fraction of a second below the live value and
// must not read as stale.
func checkBaseSnapshot(id string, base time.Time, baseRevision int64, liveUpdated string, liveRevision int64) error {
	live := parseTime(liveUpdated)
	if baseRevision > 0 {
		if baseRevision == liveRevision {
			return nil
		}
		return StaleDocumentError{
			ID:           id,
			Base:         base,
			Live:         live,
			BaseRevision: baseRevision,
			LiveRevision: liveRevision,
		}
	}
	if base.IsZero() {
		return nil
	}
	if live.IsZero() {
		return nil
	}
	if !base.Truncate(time.Second).Before(live.Truncate(time.Second)) {
		return nil
	}
	return StaleDocumentError{ID: id, Base: base, Live: live, LiveRevision: liveRevision}
}
