package index

import (
	"database/sql"
	"fmt"
	"os"
	"slices"
	"strings"

	"github.com/lex/flow/internal/markdown"
)

// RefreshDocumentRequest describes one document whose derived-index rows may be
// updated in place instead of rebuilding the whole projection.
type RefreshDocumentRequest struct {
	IndexPath string
	FlowPath  string
	// Path is the document's `.flow`-relative path, the same value the rebuild
	// records in the `path` column.
	Path string
	// Document is the document decoded from the canonical store row, so the
	// projection is still derived from the store rather than from in-memory
	// mutation state.
	Document markdown.Document
}

// RefreshDocument updates the derived index in place for a document that already
// has rows there, and reports whether it handled the change.
//
// It is the fast path for the common save: one document's body, description,
// tags, status, command text, or inline references changed while its identity and
// declared links stayed the same. Everything else — a new document, a delete, an
// id/type/graph/path/title change, a link change, a document that previously
// failed to parse — returns false, and the caller rebuilds the whole projection
// exactly as before.
//
// Only the rows a single document owns are touched:
//
//   - `documents`, `command_lookup`, `command_env`, `soft_references`, and
//     `parse_failures` are per-document, so replacing this document's rows cannot
//     affect another document's.
//   - `note_links` rows are shared by a pair of notes and `edges` rows are keyed
//     by (source, target), so both are only written when the document's declared
//     links are unchanged; then the rows written here are byte-identical to the
//     ones already present.
//   - `graph_nodes` and `graph_edge_violations` are aggregates over graph paths,
//     types, and declared links. Those inputs are checked before any write, so a
//     handled refresh cannot change them — which is why they are left alone.
//
// A title change is deliberately not handled: inline references in *other*
// documents resolve against this document's title, so renaming one document can
// change another's resolved references. That case rebuilds.
//
// The whole refresh is one transaction on the existing index file. When it
// declines, nothing is written.
func RefreshDocument(request RefreshDocumentRequest) (bool, error) {
	if strings.TrimSpace(request.IndexPath) == "" {
		return false, fmt.Errorf("index: index path must not be empty")
	}
	if strings.TrimSpace(request.Path) == "" {
		return false, fmt.Errorf("index: document path must not be empty")
	}
	// The rebuild normalizes every document before projecting it, and that is not
	// cosmetic: normalization takes a graph-backed document's graph from its path,
	// so the stored metadata graph is not what the projection records. Refreshing
	// without it would write a different `graph` column than a rebuild would.
	normalized, err := markdown.NormalizeWorkspaceDocument(markdown.WorkspaceDocument{
		Path:     request.Path,
		Document: request.Document,
	})
	if err != nil {
		return false, fmt.Errorf("normalize document: %w", err)
	}
	request.Document = normalized.Document

	documentID := strings.TrimSpace(request.Document.ID())
	if documentID == "" {
		return false, nil
	}

	// In-place writes share rebuildMu with the rebuilding paths: a rebuild swaps a
	// brand-new index file into place by rename, so a refresh committing to the old
	// file at the same time would write to an unlinked inode and silently lose its
	// change. Serializing every index mutation in-process is what keeps "the index
	// reflects the store" true under concurrent saves.
	rebuildMu.Lock()
	defer rebuildMu.Unlock()

	// Opening a missing index would create an empty database and read nothing
	// from it; decline so the caller rebuilds it from the store instead.
	if _, err := os.Stat(request.IndexPath); err != nil {
		if os.IsNotExist(err) {
			return false, nil
		}
		return false, fmt.Errorf("stat index file: %w", err)
	}

	database, release, err := acquireIndexDB(request.IndexPath)
	if err != nil {
		return false, fmt.Errorf("open index database: %w", err)
	}
	defer release()

	transaction, err := database.Begin()
	if err != nil {
		return false, fmt.Errorf("begin index refresh: %w", err)
	}
	defer transaction.Rollback()

	handled, err := refreshDocumentTx(transaction, request, documentID)
	if err != nil {
		// A failed refresh must never leave a half-written projection: decline so
		// the caller rebuilds from the store instead.
		return false, err
	}
	if !handled {
		return false, nil
	}

	if err := transaction.Commit(); err != nil {
		return false, fmt.Errorf("commit index refresh: %w", err)
	}

	// The refresh rewrote the index file in place, so the pooled handle's stamp
	// is stale even though the file is the same one. Record the new version
	// instead of dropping the handle, otherwise the next read after every save
	// would reopen the index.
	refreshIndexDBStamp(request.IndexPath)
	return true, nil
}

func refreshDocumentTx(transaction *sql.Tx, request RefreshDocumentRequest, documentID string) (bool, error) {
	before, found, err := readDocumentRundown(transaction, documentID)
	if err != nil {
		return false, err
	}
	if !found {
		// A document with no rows yet (or one that only appears as a parse
		// failure) needs the full rebuild to place it and to recompute the
		// aggregates that count it.
		return false, nil
	}
	after := rundownForDocument(request.Path, request.Document)
	if !before.matches(after) {
		return false, nil
	}

	// Both of the workspace-wide reads below are only needed for links: the id map
	// decides whether a declared link is a note link or a soft reference, and the
	// reference targets resolve a body's `[[...]]` mentions. A document with
	// neither — the common editor save — skips both scans.
	var documentKindsByID map[string]markdown.DocumentType
	var inlineReferenceIDs []string
	if len(request.Document.Links()) > 0 {
		documentKindsByID, err = readDocumentKinds(transaction)
		if err != nil {
			return false, err
		}
	}
	if len(markdown.InlineReferenceIDs(request.Document.BodyContent())) > 0 {
		referenceTargets, err := readReferenceTargets(transaction)
		if err != nil {
			return false, err
		}
		inlineReferenceIDs, err = resolveInlineReferenceIDs(referenceTargets, request.Path, request.Document)
		if err != nil {
			return false, err
		}
	}

	indexed := indexedDocument{
		relativePath: request.Path,
		featureSlug:  featureSlugFromGraphPath(graphPathForDocument(request.Path, request.Document)),
		graphPath:    graphPathForDocument(request.Path, request.Document),
		document:     request.Document,
	}

	// Per-document rows: replaced wholesale. `documents` carries the searchable
	// text (title, description, body), the tags, and the timestamps, so an edit to
	// any of them lands here.
	if _, err := transaction.Exec(`DELETE FROM documents WHERE id = ?`, documentID); err != nil {
		return false, fmt.Errorf("clear indexed document %q: %w", documentID, err)
	}
	if _, err := transaction.Exec(`DELETE FROM soft_references WHERE document_id = ?`, documentID); err != nil {
		return false, fmt.Errorf("clear soft references for %q: %w", documentID, err)
	}
	if _, err := transaction.Exec(`DELETE FROM hard_dependencies WHERE document_id = ?`, documentID); err != nil {
		return false, fmt.Errorf("clear hard dependencies for %q: %w", documentID, err)
	}
	if _, err := transaction.Exec(`DELETE FROM command_lookup WHERE document_id = ?`, documentID); err != nil {
		return false, fmt.Errorf("clear command lookup for %q: %w", documentID, err)
	}
	if _, err := transaction.Exec(`DELETE FROM command_env WHERE document_id = ?`, documentID); err != nil {
		return false, fmt.Errorf("clear command env for %q: %w", documentID, err)
	}
	if _, err := transaction.Exec(`DELETE FROM parse_failures WHERE path = ?`, request.Path); err != nil {
		return false, fmt.Errorf("clear parse failure for %q: %w", request.Path, err)
	}

	if err := insertDocument(transaction, indexed, documentKindsByID, map[string][]string{documentID: inlineReferenceIDs}); err != nil {
		return false, err
	}
	// The declared links are unchanged, so this rewrites the document's own edge
	// rows with the values already stored.
	if err := insertEdgeProjection(transaction, []indexedDocument{indexed}); err != nil {
		return false, err
	}

	return true, nil
}

// documentRundown is the part of a document's indexed state that the aggregate
// projections are computed from. If it is equal before and after a refresh, no
// aggregate row can differ.
type documentRundown struct {
	path         string
	documentType string
	graphPath    string
	title        string
	hasParseErr  bool
	declaredLink []declaredLinkRundown
}

type declaredLinkRundown struct {
	toID  string
	label string
	body  string
}

func (before documentRundown) matches(after documentRundown) bool {
	return before.path == after.path &&
		before.documentType == after.documentType &&
		before.graphPath == after.graphPath &&
		before.title == after.title &&
		before.hasParseErr == after.hasParseErr &&
		slices.Equal(before.declaredLink, after.declaredLink)
}

func rundownForDocument(relativePath string, document markdown.Document) documentRundown {
	links := make([]declaredLinkRundown, 0)
	for _, link := range document.Links() {
		toID := strings.TrimSpace(link.Node)
		if toID == "" {
			continue
		}
		links = append(links, declaredLinkRundown{
			toID:  toID,
			label: strings.Join(link.Relationships, ", "),
			body:  link.Context,
		})
	}
	slices.SortFunc(links, func(left declaredLinkRundown, right declaredLinkRundown) int {
		if left.toID != right.toID {
			return strings.Compare(left.toID, right.toID)
		}
		return strings.Compare(left.label, right.label)
	})

	return documentRundown{
		path:         relativePath,
		documentType: string(document.Kind()),
		graphPath:    graphPathForDocument(relativePath, document),
		title:        document.Title(),
		hasParseErr:  false,
		declaredLink: links,
	}
}

// readDocumentRundown reads the indexed state the aggregate projections depend
// on: the document's own row, its declared edge rows, and whether it is recorded
// as a parse failure.
func readDocumentRundown(transaction *sql.Tx, documentID string) (documentRundown, bool, error) {
	rundown := documentRundown{}

	var documentType, graph, title, path string
	err := transaction.QueryRow(
		`SELECT type, graph, title, path FROM documents WHERE id = ?`,
		documentID,
	).Scan(&documentType, &graph, &title, &path)
	if err == sql.ErrNoRows {
		return documentRundown{}, false, nil
	}
	if err != nil {
		return documentRundown{}, false, fmt.Errorf("read indexed document %q: %w", documentID, err)
	}
	rundown.documentType = documentType
	rundown.graphPath = graph
	rundown.title = title
	rundown.path = path

	rows, err := transaction.Query(
		`SELECT to_id, label, body FROM edges WHERE from_id = ?`,
		documentID,
	)
	if err != nil {
		return documentRundown{}, false, fmt.Errorf("read indexed edges for %q: %w", documentID, err)
	}
	defer rows.Close()

	links := make([]declaredLinkRundown, 0)
	for rows.Next() {
		var link declaredLinkRundown
		if err := rows.Scan(&link.toID, &link.label, &link.body); err != nil {
			return documentRundown{}, false, fmt.Errorf("scan indexed edge for %q: %w", documentID, err)
		}
		links = append(links, link)
	}
	if err := rows.Err(); err != nil {
		return documentRundown{}, false, fmt.Errorf("read indexed edges for %q: %w", documentID, err)
	}
	slices.SortFunc(links, func(left declaredLinkRundown, right declaredLinkRundown) int {
		if left.toID != right.toID {
			return strings.Compare(left.toID, right.toID)
		}
		return strings.Compare(left.label, right.label)
	})
	rundown.declaredLink = links

	var parseError string
	err = transaction.QueryRow(
		`SELECT parse_error FROM parse_failures WHERE id = ? OR path = ?`,
		documentID,
		path,
	).Scan(&parseError)
	if err != nil && err != sql.ErrNoRows {
		return documentRundown{}, false, fmt.Errorf("read parse failure for %q: %w", documentID, err)
	}
	rundown.hasParseErr = err == nil

	return rundown, true, nil
}

// readDocumentKinds returns every indexed document's type, which is what decides
// whether a declared link becomes a note link or a soft reference.
func readDocumentKinds(transaction *sql.Tx) (map[string]markdown.DocumentType, error) {
	rows, err := transaction.Query(`SELECT id, type FROM documents`)
	if err != nil {
		return nil, fmt.Errorf("read indexed document types: %w", err)
	}
	defer rows.Close()

	kinds := make(map[string]markdown.DocumentType)
	for rows.Next() {
		var id, documentType string
		if err := rows.Scan(&id, &documentType); err != nil {
			return nil, fmt.Errorf("scan indexed document type: %w", err)
		}
		kinds[id] = markdown.DocumentType(documentType)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read indexed document types: %w", err)
	}
	return kinds, nil
}

// readReferenceTargets rebuilds the identity each document exposes to inline
// reference resolution. Resolution matches on identity only — id, type, graph,
// title, path — never on a body, so the index's own columns are enough and the
// store does not have to be decoded again.
func readReferenceTargets(transaction *sql.Tx) ([]markdown.WorkspaceDocument, error) {
	rows, err := transaction.Query(`SELECT id, type, graph, title, path FROM documents`)
	if err != nil {
		return nil, fmt.Errorf("read indexed reference targets: %w", err)
	}
	defer rows.Close()

	documents := make([]markdown.WorkspaceDocument, 0)
	for rows.Next() {
		var id, documentType, graph, title, path string
		if err := rows.Scan(&id, &documentType, &graph, &title, &path); err != nil {
			return nil, fmt.Errorf("scan indexed reference target: %w", err)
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
			document = markdown.NoteDocument{Metadata: markdown.NoteMetadata{CommonFields: common}}
		case markdown.TaskType:
			document = markdown.TaskDocument{Metadata: markdown.TaskMetadata{CommonFields: common}}
		case markdown.CommandType:
			document = markdown.CommandDocument{Metadata: markdown.CommandMetadata{CommonFields: common}}
		case markdown.HomeType:
			document = markdown.HomeDocument{Metadata: common}
		default:
			continue
		}

		documents = append(documents, markdown.WorkspaceDocument{Path: path, Document: document})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read indexed reference targets: %w", err)
	}
	return documents, nil
}

// resolveInlineReferenceIDs resolves one document's `[[...]]` references against
// the indexed identity set, producing the same target ids the rebuild writes into
// `soft_references`.
func resolveInlineReferenceIDs(documents []markdown.WorkspaceDocument, relativePath string, document markdown.Document) ([]string, error) {
	referenceIndex, err := markdown.BuildReferenceIndex(documents)
	if err != nil {
		return nil, fmt.Errorf("build reference index: %w", err)
	}
	resolved, err := referenceIndex.ResolveInlineReferences(markdown.WorkspaceDocument{
		Path:     relativePath,
		Document: document,
	})
	if err != nil {
		return nil, fmt.Errorf("resolve inline references: %w", err)
	}

	ids := make([]string, 0, len(resolved))
	for _, reference := range resolved {
		ids = append(ids, reference.Target.ID)
	}
	return ids, nil
}
