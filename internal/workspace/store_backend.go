package workspace

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/lex/flow/internal/core"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
)

// maxBootstrappedDatabaseEntries bounds the one-time import cache so a long-lived
// process that visits many workspaces does not keep every path forever.
const maxBootstrappedDatabaseEntries = 128

// bootstrapRegistry records which flow.db paths have already been considered
// for one-time markdown import, so an empty store is not re-imported on every
// read (and so later in-process file changes are never re-absorbed).
var (
	bootstrapMutex       sync.Mutex
	bootstrappedDatabase = map[string]struct{}{}
)

func isDatabaseBootstrapped(path string) bool {
	bootstrapMutex.Lock()
	defer bootstrapMutex.Unlock()
	_, bootstrapped := bootstrappedDatabase[path]
	return bootstrapped
}

func markDatabaseBootstrapped(path string) {
	bootstrapMutex.Lock()
	defer bootstrapMutex.Unlock()
	if _, exists := bootstrappedDatabase[path]; exists {
		return
	}
	for len(bootstrappedDatabase) >= maxBootstrappedDatabaseEntries {
		for candidate := range bootstrappedDatabase {
			delete(bootstrappedDatabase, candidate)
			break
		}
	}
	bootstrappedDatabase[path] = struct{}{}
}

// FlowDatabasePath returns the canonical database path for a `.flow` directory.
// The store lives at the workspace root so its name reflects its role: it holds
// content, configuration, and state, not only configuration.
func FlowDatabasePath(flowPath string) string {
	return filepath.Join(flowPath, DatabaseFileName)
}

// LegacyDatabasePath returns the pre-relocation database path
// (`.flow/config/flow.db`). It is used only to detect a workspace that still
// keeps its database there so it can be migrated to the canonical location.
func LegacyDatabasePath(flowPath string) string {
	return filepath.Join(flowPath, ConfigDirName, DatabaseFileName)
}

// openFlowStore opens the canonical workspace database. The first open of a
// workspace imports any existing markdown tree so existing workspaces keep
// working; markdown files are only read by that one-time import and are never
// modified afterwards.
func openFlowStore(flowPath string) (*store.Store, error) {
	if err := RelocateLegacyDatabase(flowPath); err != nil {
		return nil, err
	}

	databasePath := databasePathFor(flowPath)

	if !isDatabaseBootstrapped(databasePath) {
		if err := prepareFlowStore(flowPath); err != nil {
			return nil, err
		}
		markDatabaseBootstrapped(databasePath)
	}

	return store.Open(databasePath)
}

// prepareFlowStore guards an existing database with a rollback snapshot before
// it is opened (and therefore before any pending migration runs), then performs
// the one-time markdown import for a workspace that predates the store.
func prepareFlowStore(flowPath string) error {
	if err := ensurePreUpgradeSnapshotForFlow(flowPath); err != nil {
		return err
	}
	return bootstrapFlowStore(flowPath)
}

// bootstrapFlowStore imports an existing markdown tree into an empty store. It
// is a no-op when the store already holds documents, and tolerates malformed
// files so one bad document cannot block a workspace from opening.
func bootstrapFlowStore(flowPath string) error {
	databasePath := databasePathFor(flowPath)
	database, err := store.Open(databasePath)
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
	if len(records) > 0 {
		return nil
	}

	_, _, err = core.BootstrapWorkspace(core.BootstrapRequest{
		ImportRequest: core.ImportRequest{
			StorePath:   databasePath,
			DataPath:    filepath.Join(flowPath, DataDirName),
			SkipInvalid: true,
		},
	})
	return err
}

// loadStoreDocuments returns every stored document as a normalized workspace
// document. Documents that cannot be decoded are reported as issues instead of
// aborting the whole read.
func loadStoreDocuments(flowPath string) ([]markdown.WorkspaceDocument, []DocumentLoadIssue, error) {
	database, err := openFlowStore(flowPath)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = database.Close() }()

	records, err := database.ListDocuments(store.DocumentFilter{})
	if err != nil {
		return nil, nil, err
	}

	type decodedRecord struct {
		item  markdown.WorkspaceDocument
		issue *DocumentLoadIssue
	}
	results := make([]decodedRecord, len(records))
	// The per-document block JSON decode dominates a full workspace read and is
	// independent across rows, so it fans out through the shared bounded pool
	// (core.ParallelFor) and each worker writes only its own slot.
	core.ParallelFor(len(records), func(i int) {
		record := records[i]
		document, err := core.MarkdownDocumentFromStore(record)
		if err != nil {
			results[i].issue = &DocumentLoadIssue{Path: record.Path, Error: fmt.Sprintf("decode document: %v", err)}
			return
		}

		item := markdown.WorkspaceDocument{Path: workspacePathFromStorePath(record.Path), Document: document}
		if record.Path != "" {
			normalized, err := markdown.NormalizeWorkspaceDocument(item)
			if err != nil {
				results[i].issue = &DocumentLoadIssue{Path: record.Path, Error: fmt.Sprintf("normalize document: %v", err)}
				return
			}
			item = normalized
		}
		// Keep the stored block JSON verbatim so readers (the editor API) hand
		// the editor exactly what the store holds instead of a markdown
		// round-trip.
		item.BlocksJSON = record.BodyJSON
		// The row's own updated_at, so the editor API can hand clients a base
		// timestamp their next save declares back to the store's stale-base guard.
		if !record.UpdatedAt.IsZero() {
			item.StoreUpdatedAt = record.UpdatedAt.UTC().Format(time.RFC3339)
		}
		item.StoreRevision = record.Revision

		results[i].item = item
	})

	documents := make([]markdown.WorkspaceDocument, 0, len(records))
	issues := []DocumentLoadIssue{}
	for i := range results {
		if results[i].issue != nil {
			issues = append(issues, *results[i].issue)
			continue
		}
		documents = append(documents, results[i].item)
	}

	sort.Slice(documents, func(i, j int) bool { return documents[i].Path < documents[j].Path })
	sort.Slice(issues, func(i, j int) bool { return issues[i].Path < issues[j].Path })

	return documents, issues, nil
}

// LoadDocumentReadModel loads one document in full and every other document as
// a metadata-only projection (identity, links, timestamps — no decoded body).
//
// A single-document read needs only the requested document's body: inline
// reference resolution and the symmetric note-graph view read identity fields
// from every other document. Decoding all bodies for one read was the dominant
// cost of opening a document (and of the save response, which reloads the
// document). The returned slice holds the fully decoded document in place of
// its metadata projection, so reference and link resolution see the same
// workspace as LoadDocumentsBestEffort. Records that cannot decode or normalize
// are skipped, matching that best-effort behavior.
func LoadDocumentReadModel(flowPath string, documentID string) (markdown.WorkspaceDocument, []markdown.WorkspaceDocument, bool, error) {
	database, err := openFlowStore(flowPath)
	if err != nil {
		return markdown.WorkspaceDocument{}, nil, false, err
	}
	defer func() { _ = database.Close() }()

	records, err := database.ListDocuments(store.DocumentFilter{})
	if err != nil {
		return markdown.WorkspaceDocument{}, nil, false, err
	}

	type decodedRecord struct {
		item markdown.WorkspaceDocument
		skip bool
	}
	results := make([]decodedRecord, len(records))
	core.ParallelFor(len(records), func(i int) {
		record := records[i]
		isTarget := record.ID == documentID
		var document markdown.Document
		var decodeErr error
		if isTarget {
			document, decodeErr = core.MarkdownDocumentFromStore(record)
		} else {
			document, decodeErr = core.MarkdownDocumentMetadataFromStore(record)
		}
		if decodeErr != nil {
			results[i].skip = true
			return
		}

		item := markdown.WorkspaceDocument{Path: workspacePathFromStorePath(record.Path), Document: document}
		if record.Path != "" {
			normalized, normalizeErr := markdown.NormalizeWorkspaceDocument(item)
			if normalizeErr != nil {
				results[i].skip = true
				return
			}
			item = normalized
		}

		if isTarget {
			item.BlocksJSON = record.BodyJSON
			if !record.UpdatedAt.IsZero() {
				item.StoreUpdatedAt = record.UpdatedAt.UTC().Format(time.RFC3339)
			}
			item.StoreRevision = record.Revision
		}
		results[i].item = item
	})

	documents := make([]markdown.WorkspaceDocument, 0, len(records))
	matched := markdown.WorkspaceDocument{}
	found := false
	for i := range results {
		if results[i].skip {
			continue
		}
		if records[i].ID == documentID {
			matched = results[i].item
			found = true
		}
		documents = append(documents, results[i].item)
	}

	sort.Slice(documents, func(i, j int) bool { return documents[i].Path < documents[j].Path })

	return matched, documents, found, nil
}

// readStoreDocument loads one stored document selected by canonical relative
// path from `.flow/data`. The selector is only used for not-found errors.
func readStoreDocument(flowPath string, relativePath string, selector string) (markdown.Document, error) {
	database, err := openFlowStore(flowPath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = database.Close() }()

	record, found, err := findStoreRecordByPath(database, storePathFromWorkspacePath(relativePath))
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, DocumentNotFoundError{Selector: selector}
	}

	return core.MarkdownDocumentFromStore(record)
}

// LoadHomeDocument returns the canonical home document from the store. A
// workspace with no home row yields the default home, so callers never fall
// back to reading `.flow/data/home.md`.
func LoadHomeDocument(root Root) (markdown.HomeDocument, error) {
	relativePath := filepath.ToSlash(filepath.Join(DataDirName, HomeFileName))
	document, err := readStoreDocument(root.FlowPath, relativePath, "home")
	if err != nil {
		var notFound DocumentNotFoundError
		if errors.As(err, &notFound) {
			return markdown.HomeDocument{
				Metadata: markdown.CommonFields{ID: "home", Type: markdown.HomeType, Title: "Home"},
			}, nil
		}
		return markdown.HomeDocument{}, err
	}

	home, ok := document.(markdown.HomeDocument)
	if !ok {
		return markdown.HomeDocument{}, fmt.Errorf("home document has type %q, want %q", document.Kind(), markdown.HomeType)
	}
	if strings.TrimSpace(home.Metadata.ID) == "" {
		home.Metadata.ID = "home"
	}
	if home.Metadata.Type == "" {
		home.Metadata.Type = markdown.HomeType
	}
	if strings.TrimSpace(home.Metadata.Title) == "" {
		home.Metadata.Title = markdown.DeriveHomeTitle(home.Body)
	}

	return home, nil
}

// persistDocument writes a document to the store at relativePath. previousID is
// the document's id before the mutation (empty for creates); when it differs
// from the new id the old row is removed so identity changes do not leave a
// stale document behind. blocksJSON, when non-empty, is the verbatim Editor.js
// block JSON to persist as the document body instead of re-deriving it from
// markdown. failIfExists rejects the write when another document already
// occupies relativePath.
//
// The returned bool reports whether the store actually wrote a row: a save whose
// payload matches the stored row is a store-level no-op, and a caller that
// refreshes a projection derived from the store can skip that work entirely.
func persistDocument(flowPath string, relativePath string, previousID string, document markdown.Document, blocksJSON string, failIfExists bool) (bool, error) {
	return persistDocumentWithBase(flowPath, relativePath, previousID, document, blocksJSON, failIfExists, time.Time{}, 0)
}

// persistDocumentWithBase is persistDocument plus the optimistic-concurrency
// precondition a caller declares: when baseUpdatedAt is non-zero the write is
// rejected with store.ErrStaleDocument if the stored document has been updated
// since that snapshot, so a client holding a stale copy (the desktop app's
// in-memory home document, for example) cannot silently revert a newer commit.
//
// The zero time declares no precondition, so the write always wins — that is
// what creates, imports, migrations, and repairs need.
//
// The returned bool reports whether the store wrote a row: an update whose
// payload matches the stored row writes nothing (see
// store.UpdateDocumentReportingChange), while a rename or a create always does.
// That signal is what lets the mutation path skip rebuilding the derived index
// for a save that changed nothing.
func persistDocumentWithBase(flowPath string, relativePath string, previousID string, document markdown.Document, blocksJSON string, failIfExists bool, baseUpdatedAt time.Time, baseRevision int64) (bool, error) {
	storePath := storePathFromWorkspacePath(relativePath)
	record, err := storeRecordFromDocument(storePath, document, blocksJSON)
	if err != nil {
		return false, err
	}
	record.BaseUpdatedAt = baseUpdatedAt
	record.BaseRevision = baseRevision

	database, err := openFlowStore(flowPath)
	if err != nil {
		return false, err
	}
	defer func() { _ = database.Close() }()

	if failIfExists {
		existing, found, err := findStoreRecordByPath(database, storePath)
		if err != nil {
			return false, err
		}
		if found && existing.ID != record.ID {
			return false, InvalidMutationError{Err: fmt.Errorf("document already exists at %s", relativePath)}
		}
	}

	if previousID != "" && previousID != record.ID {
		// An identity change is one transaction: the row is renamed in place so
		// an interrupted write can never leave the document missing (and its
		// revision history is carried over instead of being dropped).
		if _, found, err := findStoreRecordByID(database, previousID); err != nil {
			return false, err
		} else if found {
			_, err := database.RenameDocument(previousID, record)
			return true, err
		}
	}

	if _, found, err := findStoreRecordByID(database, record.ID); err != nil {
		return false, err
	} else if found {
		_, changed, err := database.UpdateDocumentReportingChange(record)
		return changed, err
	}

	_, err = database.CreateDocument(record)
	return true, err
}

// parseDeclaredBase converts a caller-declared base timestamp into the store's
// precondition form. An empty value (the common "no timestamp available" case)
// declares no precondition, and a malformed value is rejected rather than
// silently ignored — a write that looks guarded but is not would be worse than
// no guard at all.
//
// Timestamps are the updatedAt strings the API hands out (RFC3339); nanosecond
// precision is accepted too so a caller that read the store directly can declare
// an exact base.
func parseDeclaredBase(value string) (time.Time, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return time.Time{}, nil
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if parsed, err := time.Parse(layout, trimmed); err == nil {
			return parsed.UTC(), nil
		}
	}
	return time.Time{}, InvalidMutationError{Err: fmt.Errorf("baseUpdatedAt %q is not an RFC3339 timestamp", value)}
}

// declaredBaseUpdatedAt is parseDeclaredBase for the pointer shape mutations
// use, where nil means "the caller declared nothing".
func declaredBaseUpdatedAt(value *string) (time.Time, error) {
	if value == nil {
		return time.Time{}, nil
	}
	return parseDeclaredBase(*value)
}

// declaredBaseRevision converts the optional revision precondition. Nil means
// no precondition; a negative value is rejected rather than silently ignored.
func declaredBaseRevision(value *int64) (int64, error) {
	if value == nil {
		return 0, nil
	}
	if *value < 0 {
		return 0, InvalidMutationError{Err: fmt.Errorf("baseRevision %d must not be negative", *value)}
	}
	return *value, nil
}

// LoadDocumentSnapshots returns lightweight revision snapshots for the given
// document ids, in request order. The store is opened and closed per call so
// polling readers share the same bootstrap and migration path as other reads.
func LoadDocumentSnapshots(flowPath string, ids []string) ([]store.DocumentSnapshot, error) {
	database, err := openFlowStore(flowPath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = database.Close() }()

	return database.DocumentSnapshots(ids)
}

// deleteStoreDocumentByPath removes the stored document at relativePath together
// with the on-disk assets recorded against it.
func deleteStoreDocumentByPath(flowPath string, relativePath string, selector string) error {
	return deleteStoreDocuments(flowPath, []string{relativePath}, selector, nil)
}

// deleteStoreDocuments removes stored documents together with the
// reference-stripping updates they require, in a single store transaction, and
// then removes the on-disk assets the deleted documents recorded.
//
// Atomicity matters here: stripping a referencer and deleting the document it
// pointed at are one unit of work, so a failure anywhere leaves neither applied
// — a referencer is never left stripped while the document survives, and a graph
// delete cannot half-apply.
//
// The attachment rows are read before the delete (the delete cascades them), and
// the files they name are removed afterwards so a document delete does not leave
// orphaned assets behind. Assets uploaded without a document context
// (`data/uploads/`) and files still recorded against another document are never
// touched — only the files these documents own. A file that is already gone is
// not an error.
func deleteStoreDocuments(flowPath string, relativePaths []string, selector string, cleanup map[string]markdown.Document) error {
	database, err := openFlowStore(flowPath)
	if err != nil {
		return err
	}
	defer func() { _ = database.Close() }()

	deletedIDs := make([]string, 0, len(relativePaths))
	attachments := make([]store.Attachment, 0)
	for _, relativePath := range relativePaths {
		record, found, err := findStoreRecordByPath(database, storePathFromWorkspacePath(relativePath))
		if err != nil {
			return err
		}
		if !found {
			return DocumentNotFoundError{Selector: selector}
		}

		recorded, err := database.ListAttachments(record.ID)
		if err != nil {
			return err
		}
		attachments = append(attachments, recorded...)
		deletedIDs = append(deletedIDs, record.ID)
	}

	updates := make([]store.Document, 0, len(cleanup))
	for _, pathValue := range sortedDocumentPaths(cleanup) {
		record, err := storeRecordFromDocument(storePathFromWorkspacePath(pathValue), cleanup[pathValue], "")
		if err != nil {
			return err
		}
		updates = append(updates, record)
	}

	if err := database.ApplyUpdatesAndDelete(deletedIDs, updates); err != nil {
		return err
	}

	return removeRecordedAssets(flowPath, attachments)
}

// reassignDocumentAttachments hands every attachment recorded for previousID to
// nextID, leaving the files where they are. Merge uses it so the images of a
// merged-away document stay referenced (the merged body still links them)
// instead of being deleted along with their former owner.
func reassignDocumentAttachments(flowPath string, previousID string, nextID string) error {
	if strings.TrimSpace(previousID) == "" || previousID == nextID {
		return nil
	}

	database, err := openFlowStore(flowPath)
	if err != nil {
		return err
	}
	defer func() { _ = database.Close() }()

	attachments, err := database.ListAttachments(previousID)
	if err != nil {
		return err
	}
	for _, attachment := range attachments {
		if _, err := database.RecordAttachment(store.Attachment{
			Path:       attachment.Path,
			DocumentID: nextID,
			Mime:       attachment.Mime,
			CreatedAt:  attachment.CreatedAt,
		}); err != nil {
			return err
		}
	}

	return nil
}

// repathDocumentAttachments records that assets moved to new locations, so the
// reference map keeps naming files that exist.
func repathDocumentAttachments(flowPath string, moves map[string]string) error {
	if len(moves) == 0 {
		return nil
	}

	database, err := openFlowStore(flowPath)
	if err != nil {
		return err
	}
	defer func() { _ = database.Close() }()

	return database.RepathAttachments(moves)
}

// graphRenameAttachmentMoves maps every recorded asset inside a graph directory
// to its location after the directory is renamed, matching the on-disk rename.
func graphRenameAttachmentMoves(flowPath string, currentGraph string, nextGraph string) (map[string]string, error) {
	database, err := openFlowStore(flowPath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = database.Close() }()

	attachments, err := database.ListAllAttachments()
	if err != nil {
		return nil, err
	}

	graphRoot := filepath.ToSlash(filepath.Join(DataDirName, GraphsDirName))
	currentPrefix := graphRoot + "/" + strings.Trim(filepath.ToSlash(currentGraph), "/") + "/"
	nextPrefix := graphRoot + "/" + strings.Trim(filepath.ToSlash(nextGraph), "/") + "/"

	moves := map[string]string{}
	for _, attachment := range attachments {
		if !strings.HasPrefix(attachment.Path, currentPrefix) {
			continue
		}
		moves[attachment.Path] = nextPrefix + strings.TrimPrefix(attachment.Path, currentPrefix)
	}
	return moves, nil
}

// removeRecordedAssets deletes the files named by attachment rows, tolerating
// files that are already gone.
func removeRecordedAssets(flowPath string, attachments []store.Attachment) error {
	for _, attachment := range attachments {
		if strings.TrimSpace(attachment.Path) == "" {
			continue
		}
		absolutePath := filepath.Join(flowPath, filepath.FromSlash(attachment.Path))
		if err := os.Remove(absolutePath); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("remove attachment %s: %w", attachment.Path, err)
		}
	}
	return nil
}

// storeRecordFromDocument converts a workspace document into a store record,
// normalizing the graph from its path first so graph membership is path-derived
// exactly as the file reader derived it. When blocksJSON is non-empty it is
// stored verbatim as the body, so an editor save is persisted exactly as the
// editor produced it.
func storeRecordFromDocument(relativePath string, document markdown.Document, blocksJSON string) (store.Document, error) {
	normalized, err := markdown.NormalizeWorkspaceDocument(markdown.WorkspaceDocument{Path: relativePath, Document: document})
	if err != nil {
		return store.Document{}, InvalidMutationError{Err: err}
	}
	record, err := core.StoreDocumentFromMarkdown(relativePath, normalized.Document)
	if err != nil {
		return store.Document{}, err
	}
	if strings.TrimSpace(blocksJSON) != "" {
		record.BodyJSON = blocksJSON
		record.ContentFormat = store.DefaultContentFormat
	}
	return record, nil
}

// StoredAttachments returns every attachment whose bytes are inlined in the
// canonical store, so the archive builders can emit a purged workspace's assets
// even when no file backs them.
func StoredAttachments(root Root) ([]store.Attachment, error) {
	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = database.Close() }()

	return database.ListAttachmentContents()
}

// DocumentIDExists reports whether a document with the given id is in the
// canonical store. Graph-note slug uniquing uses it because a document's
// location is a store row, not a markdown file to stat.
func DocumentIDExists(root Root, id string) bool {
	trimmed := strings.TrimSpace(id)
	if trimmed == "" {
		return false
	}

	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return false
	}
	defer func() { _ = database.Close() }()

	if _, err := database.GetDocument(trimmed); err == nil {
		return true
	}
	return false
}

// findStoreRecordByID returns a stored document by id, reporting whether it
// exists.
func findStoreRecordByID(database *store.Store, id string) (store.Document, bool, error) {
	record, err := database.GetDocument(id)
	if errors.Is(err, store.ErrNotFound) {
		return store.Document{}, false, nil
	}
	if err != nil {
		return store.Document{}, false, err
	}
	return record, true, nil
}

// storePathFromWorkspacePath converts a document path relative to `.flow`
// (for example "data/content/x/y.md") into the data-relative path the store
// records (for example "content/x/y.md"), which is what import/export use.
func storePathFromWorkspacePath(relativePath string) string {
	slash := filepath.ToSlash(relativePath)
	return strings.TrimPrefix(slash, DataDirName+"/")
}

// workspacePathFromStorePath converts a data-relative store path back into the
// `.flow`-relative path the workspace layer uses.
func workspacePathFromStorePath(storePath string) string {
	slash := filepath.ToSlash(storePath)
	if slash == "" || slash == DataDirName || strings.HasPrefix(slash, DataDirName+"/") {
		return slash
	}
	return DataDirName + "/" + slash
}

// findStoreRecordByPath returns a stored document by its data-relative path,
// reporting whether it exists. The lookup is indexed on `documents.path`, so it
// does not scan (or even load) every document.
func findStoreRecordByPath(database *store.Store, relativePath string) (store.Document, bool, error) {
	record, err := database.GetDocumentByPath(relativePath)
	if errors.Is(err, store.ErrNotFound) {
		return store.Document{}, false, nil
	}
	if err != nil {
		return store.Document{}, false, err
	}
	return record, true, nil
}
