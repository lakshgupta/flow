package index

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"

	"github.com/lex/flow/internal/markdown"
)

// maxInlineReferenceWorkers bounds the goroutines that resolve inline
// references during a rebuild. Resolution is CPU-bound and each worker builds
// its own resolved-reference slice, so oversubscribing cores (the previous
// NumCPU*2) only added scheduler churn and peak memory without shortening the
// rebuild.
const maxInlineReferenceWorkers = 4

const schemaSQL = `
CREATE TABLE documents (
	id TEXT PRIMARY KEY,
	type TEXT NOT NULL,
	feature_slug TEXT NOT NULL,
	graph TEXT NOT NULL,
	title TEXT NOT NULL,
	description_text TEXT NOT NULL,
	path TEXT NOT NULL UNIQUE,
	body_text TEXT NOT NULL,
	tags_json TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	task_status TEXT NOT NULL,
	command_name TEXT NOT NULL,
	command_run TEXT NOT NULL
);

CREATE INDEX documents_type_graph_idx ON documents(type, graph);
CREATE INDEX documents_feature_type_idx ON documents(feature_slug, type);

CREATE TABLE parse_failures (
	id TEXT NOT NULL UNIQUE,
	type TEXT NOT NULL,
	graph TEXT NOT NULL,
	title TEXT NOT NULL,
	path TEXT PRIMARY KEY,
	parse_error TEXT NOT NULL
);

CREATE INDEX parse_failures_graph_idx ON parse_failures(graph);

CREATE TABLE graph_nodes (
	graph_path TEXT PRIMARY KEY,
	display_name TEXT NOT NULL,
	direct_count INTEGER NOT NULL,
	total_count INTEGER NOT NULL,
	has_children INTEGER NOT NULL
);

CREATE INDEX graph_nodes_total_count_idx ON graph_nodes(total_count, graph_path);

CREATE TABLE hard_dependencies (
	document_id TEXT NOT NULL,
	depends_on_id TEXT NOT NULL,
	PRIMARY KEY (document_id, depends_on_id)
);

CREATE TABLE soft_references (
	document_id TEXT NOT NULL,
	reference_id TEXT NOT NULL,
	PRIMARY KEY (document_id, reference_id)
);

CREATE TABLE note_links (
	left_note_id TEXT NOT NULL,
	right_note_id TEXT NOT NULL,
	PRIMARY KEY (left_note_id, right_note_id)
);

CREATE TABLE command_lookup (
	short_name TEXT NOT NULL,
	document_id TEXT NOT NULL,
	graph TEXT NOT NULL,
	run TEXT NOT NULL,
	PRIMARY KEY (short_name, document_id)
);

CREATE INDEX command_lookup_short_name_idx ON command_lookup(short_name);

CREATE TABLE command_env (
	document_id TEXT NOT NULL,
	env_key TEXT NOT NULL,
	env_value TEXT NOT NULL,
	PRIMARY KEY (document_id, env_key)
);

CREATE TABLE edges (
	id TEXT PRIMARY KEY,
	graph TEXT NOT NULL,
	from_id TEXT NOT NULL,
	to_id TEXT NOT NULL,
	label TEXT NOT NULL,
	body TEXT NOT NULL,
	path TEXT NOT NULL UNIQUE
);

CREATE UNIQUE INDEX edges_from_to_idx ON edges(graph, from_id, to_id);

CREATE TABLE graph_edge_violations (
	path TEXT NOT NULL,
	graph TEXT NOT NULL,
	from_id TEXT NOT NULL,
	from_type TEXT NOT NULL,
	to_id TEXT NOT NULL,
	to_type TEXT NOT NULL,
	relationship TEXT NOT NULL,
	severity TEXT NOT NULL,
	message TEXT NOT NULL,
	fix_tags_json TEXT NOT NULL DEFAULT '[]',
	PRIMARY KEY (path, from_id, to_id, relationship)
);

CREATE INDEX graph_edge_violations_graph_idx ON graph_edge_violations(graph);
`

type indexedDocument struct {
	relativePath string
	featureSlug  string
	graphPath    string
	document     markdown.Document
}

type indexedParseFailure struct {
	id           string
	docType      string
	graphPath    string
	title        string
	relativePath string
	parseError   string
}

// GraphNode summarizes one graph node derived into the SQLite index.
type GraphNode struct {
	GraphPath   string
	DisplayName string
	DirectCount int
	TotalCount  int
	HasChildren bool
}

// ParseFailure describes a canonical store document whose body could not be
// decoded, so the tree can still surface it and opening it can report a clear
// error.
type ParseFailure struct {
	ID    string
	Path  string
	Type  string
	Graph string
	Title string
	Error string
}

// RebuildFromWorkspaceDocuments rebuilds the derived index from canonical store
// documents instead of scanning Markdown files. It is the store-backed
// projection path: the store is canonical and the index file is a derived cache
// rebuilt after every mutation, so adapters can keep reading the same
// projections without touching `.md` files. undecodable documents are recorded
// as parse failures rather than aborting the rebuild.
//
// Rebuilds are serialized by rebuildMu: the store write path calls this after
// every mutation, so two concurrent saves would otherwise share the temporary
// index file and could rename a half-written database into place.
func RebuildFromWorkspaceDocuments(indexPath string, flowPath string, workspaceDocuments []markdown.WorkspaceDocument, parseFailures []ParseFailure) error {
	rebuildMu.Lock()
	defer rebuildMu.Unlock()

	return rebuildFromWorkspaceDocumentsLocked(indexPath, flowPath, workspaceDocuments, parseFailures)
}

func rebuildFromWorkspaceDocumentsLocked(indexPath string, flowPath string, workspaceDocuments []markdown.WorkspaceDocument, parseFailures []ParseFailure) error {
	documents := make([]indexedDocument, 0, len(workspaceDocuments))
	for _, item := range workspaceDocuments {
		documents = append(documents, indexedDocument{relativePath: item.Path, document: item.Document})
	}

	normalized := make([]indexedDocument, 0, len(documents))
	for _, document := range documents {
		normalizedDocument, err := markdown.NormalizeWorkspaceDocument(markdown.WorkspaceDocument{
			Path:     document.relativePath,
			Document: document.document,
		})
		if err != nil {
			return fmt.Errorf("normalize markdown document: %w", err)
		}
		document.document = normalizedDocument.Document
		document.featureSlug = featureSlugFromGraphPath(graphPathForDocument(document.relativePath, normalizedDocument.Document))
		document.graphPath = graphPathForDocument(document.relativePath, normalizedDocument.Document)
		normalized = append(normalized, document)
	}

	validationTargets := make([]markdown.WorkspaceDocument, 0, len(normalized))
	for _, document := range normalized {
		validationTargets = append(validationTargets, markdown.WorkspaceDocument{
			Path:     document.relativePath,
			Document: document.document,
		})
	}
	if err := markdown.ValidateWorkspaceDocuments(validationTargets); err != nil {
		return fmt.Errorf("validate markdown documents: %w", err)
	}
	edgeViolations := markdown.ValidateEdgeTypeCompatibility(validationTargets)

	indexedFailures := make([]indexedParseFailure, 0, len(parseFailures))
	for _, failure := range parseFailures {
		indexedFailures = append(indexedFailures, indexedParseFailure{
			id:           failure.ID,
			docType:      failure.Type,
			graphPath:    failure.Graph,
			title:        failure.Title,
			relativePath: failure.Path,
			parseError:   failure.Error,
		})
	}

	return writeIndexFile(indexPath, normalized, indexedFailures, edgeViolations, flowPath)
}

// writeIndexFile renders an already-collected document set into the derived
// index file.
func writeIndexFile(indexPath string, documents []indexedDocument, parseFailures []indexedParseFailure, edgeViolations []markdown.EdgeTypeViolation, flowPath string) error {
	if err := os.MkdirAll(filepath.Dir(indexPath), 0o755); err != nil {
		return fmt.Errorf("create index directory: %w", err)
	}

	// Reclaim temp databases orphaned by an earlier rebuild that was killed
	// before it could rename its file into place, so they cannot accumulate in
	// the config directory forever.
	sweepStaleIndexTemps(indexPath)

	// Write the new index to a temporary file first, then rename it into place.
	// This makes the swap atomic: concurrent readers always see either the old
	// complete database or the new one, never a partially-constructed file. The
	// temporary name is per-process so two processes cannot clobber each other's
	// half-written file, and it is removed when the swap does not happen.
	tmpPath := fmt.Sprintf("%s.tmp-%d", indexPath, os.Getpid())
	if err := os.Remove(tmpPath); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("remove stale temporary index: %w", err)
	}
	swapped := false
	defer func() {
		if swapped {
			return
		}
		for _, stale := range []string{tmpPath, tmpPath + "-journal", tmpPath + "-wal", tmpPath + "-shm"} {
			_ = os.Remove(stale)
		}
	}()

	database, err := openIndexDB(tmpPath)
	if err != nil {
		return fmt.Errorf("open index database: %w", err)
	}
	defer database.Close()

	transaction, err := database.Begin()
	if err != nil {
		return fmt.Errorf("begin rebuild transaction: %w", err)
	}
	defer transaction.Rollback()

	if _, err := transaction.Exec(schemaSQL); err != nil {
		return fmt.Errorf("create index schema: %w", err)
	}

	if flowPath != "" {
		documentKindsByID := make(map[string]markdown.DocumentType, len(documents))
		for _, document := range documents {
			if id, documentType, ok := indexedDocumentIdentity(document.document); ok {
				documentKindsByID[id] = documentType
			}
		}

		inlineReferenceIDsByDocument := make(map[string][]string, len(documents))
		workspaceDocuments := make([]markdown.WorkspaceDocument, 0, len(documents))
		for _, document := range documents {
			workspaceDocuments = append(workspaceDocuments, markdown.WorkspaceDocument{
				Path:     document.relativePath,
				Document: document.document,
			})
		}
		referenceIndex, err := markdown.BuildReferenceIndex(workspaceDocuments)
		if err != nil {
			return fmt.Errorf("build reference index: %w", err)
		}
		if len(workspaceDocuments) < 16 {
			for _, item := range workspaceDocuments {
				resolved, err := referenceIndex.ResolveInlineReferences(item)
				if err != nil {
					return fmt.Errorf("resolve inline references: %w", err)
				}
				documentID, _, ok := indexedDocumentIdentity(item.Document)
				if !ok {
					continue
				}
				ids := make([]string, 0, len(resolved))
				for _, reference := range resolved {
					ids = append(ids, reference.Target.ID)
				}
				inlineReferenceIDsByDocument[documentID] = ids
			}
		} else {
			// Parallel inline-reference resolution: workspaceDocuments is read-only,
			// so workers can resolve concurrently; map writes are synchronized.
			type resolveResult struct {
				id  string
				ids []string
				err error
			}
			jobs := make(chan markdown.WorkspaceDocument, len(workspaceDocuments))
			results := make(chan resolveResult, len(workspaceDocuments))
			for _, item := range workspaceDocuments {
				jobs <- item
			}
			close(jobs)
			workerCount := runtime.NumCPU()
			if workerCount > maxInlineReferenceWorkers {
				workerCount = maxInlineReferenceWorkers
			}
			if workerCount > len(workspaceDocuments) {
				workerCount = len(workspaceDocuments)
			}
			var wg sync.WaitGroup
			wg.Add(workerCount)
			// Ensure workers do not leak if an error occurs: they check jobs closure.
			for i := 0; i < workerCount; i++ {
				go func() {
					defer wg.Done()
					for item := range jobs {
						resolved, err := referenceIndex.ResolveInlineReferences(item)
						if err != nil {
							results <- resolveResult{err: err}
							continue
						}
						documentID, _, ok := indexedDocumentIdentity(item.Document)
						if !ok {
							results <- resolveResult{}
							continue
						}
						ids := make([]string, 0, len(resolved))
						for _, reference := range resolved {
							ids = append(ids, reference.Target.ID)
						}
						results <- resolveResult{id: documentID, ids: ids}
					}
				}()
			}
			// Close results when all workers done to avoid goroutine leak.
			go func() {
				wg.Wait()
				close(results)
			}()
			for r := range results {
				if r.err != nil {
					return fmt.Errorf("resolve inline references: %w", r.err)
				}
				if r.id != "" {
					inlineReferenceIDsByDocument[r.id] = r.ids
				}
			}
		}

		for _, document := range documents {
			if err := insertDocument(transaction, document, documentKindsByID, inlineReferenceIDsByDocument); err != nil {
				return err
			}
		}

		// Project the declared frontmatter links into the flat edges table so the
		// edge-based surfaces (`flow node edges`, `flow node neighbors`, edge
		// lookups) can read one table instead of loading every document.
		if err := insertEdgeProjection(transaction, documents); err != nil {
			return err
		}

		for _, parseFailure := range parseFailures {
			if err := insertParseFailure(transaction, parseFailure); err != nil {
				return err
			}
		}

		// Persist the advisory edge-type validation results so the graph-validation
		// endpoint can serve the per-graph violation list straight from the derived
		// index (rebuilt after every mutation) instead of recomputing on demand.
		if err := insertGraphEdgeViolations(transaction, edgeViolations); err != nil {
			return err
		}

		if err := insertGraphProjection(transaction, documents, parseFailures, flowPath); err != nil {
			return err
		}
	}

	if err := transaction.Commit(); err != nil {
		return fmt.Errorf("commit rebuild transaction: %w", err)
	}

	// Close the database before the rename so SQLite flushes all journal files.
	if err := database.Close(); err != nil {
		return fmt.Errorf("close temporary index database: %w", err)
	}

	if err := os.Rename(tmpPath, indexPath); err != nil {
		return fmt.Errorf("replace index file: %w", err)
	}
	swapped = true

	// Readers that already had the index open are now holding the replaced
	// (unlinked) file, so drop the pooled handle and let the next read open the
	// new projection.
	invalidateIndexDB(indexPath)

	return nil
}

func insertDocument(transaction *sql.Tx, indexed indexedDocument, documentKindsByID map[string]markdown.DocumentType, inlineReferenceIDsByDocument map[string][]string) error {
	switch document := indexed.document.(type) {
	case markdown.HomeDocument:
		return insertHomeDocument(transaction, indexed.relativePath, indexed.featureSlug, document)
	case markdown.NoteDocument:
		return insertNoteDocument(transaction, indexed.relativePath, indexed.featureSlug, document, documentKindsByID, inlineReferenceIDsByDocument[document.Metadata.ID])
	case markdown.TaskDocument:
		return insertTaskDocument(transaction, indexed.relativePath, indexed.featureSlug, document, inlineReferenceIDsByDocument[document.Metadata.ID])
	case markdown.CommandDocument:
		return insertCommandDocument(transaction, indexed.relativePath, indexed.featureSlug, document, inlineReferenceIDsByDocument[document.Metadata.ID])
	default:
		return fmt.Errorf("unsupported parsed document type %T", indexed.document)
	}
}

func insertParseFailure(transaction *sql.Tx, parseFailure indexedParseFailure) error {
	if _, err := transaction.Exec(
		`INSERT INTO parse_failures (id, type, graph, title, path, parse_error) VALUES (?, ?, ?, ?, ?, ?)`,
		parseFailure.id,
		parseFailure.docType,
		parseFailure.graphPath,
		parseFailure.title,
		parseFailure.relativePath,
		parseFailure.parseError,
	); err != nil {
		return fmt.Errorf("insert parse failure for %q: %w", parseFailure.relativePath, err)
	}

	return nil
}

func insertHomeDocument(transaction *sql.Tx, relativePath string, featureSlug string, document markdown.HomeDocument) error {
	return insertDocumentRow(transaction, document.Metadata, featureSlug, relativePath, document.Body, "", "", "")
}

func insertNoteDocument(transaction *sql.Tx, relativePath string, featureSlug string, document markdown.NoteDocument, documentKindsByID map[string]markdown.DocumentType, inlineReferenceIDs []string) error {
	if err := insertDocumentRow(transaction, document.Metadata.CommonFields, featureSlug, relativePath, document.Body, "", "", ""); err != nil {
		return err
	}

	for _, ref := range document.Metadata.Links {
		if documentKindsByID[ref.Node] == markdown.NoteType {
			if err := insertNoteLink(transaction, document.Metadata.ID, ref.Node); err != nil {
				return err
			}

			continue
		}

		if err := insertReference(transaction, document.Metadata.ID, ref.Node); err != nil {
			return err
		}
	}

	if err := insertReferences(transaction, document.Metadata.ID, inlineReferenceIDs); err != nil {
		return err
	}

	return nil
}

func insertTaskDocument(transaction *sql.Tx, relativePath string, featureSlug string, document markdown.TaskDocument, inlineReferenceIDs []string) error {
	if err := insertDocumentRow(transaction, document.Metadata.CommonFields, featureSlug, relativePath, document.Body, document.Metadata.Status, "", ""); err != nil {
		return err
	}

	if err := insertReferences(transaction, document.Metadata.ID, markdown.NodeLinkIDs(document.Metadata.Links)); err != nil {
		return err
	}

	return insertReferences(transaction, document.Metadata.ID, inlineReferenceIDs)
}

func insertCommandDocument(transaction *sql.Tx, relativePath string, featureSlug string, document markdown.CommandDocument, inlineReferenceIDs []string) error {
	if err := insertDocumentRow(transaction, document.Metadata.CommonFields, featureSlug, relativePath, document.Body, "", document.Metadata.Name, document.Metadata.Run); err != nil {
		return err
	}

	if err := insertReferences(transaction, document.Metadata.ID, markdown.NodeLinkIDs(document.Metadata.Links)); err != nil {
		return err
	}

	if err := insertReferences(transaction, document.Metadata.ID, inlineReferenceIDs); err != nil {
		return err
	}

	if document.Metadata.Name != "" {
		if _, err := transaction.Exec(
			`INSERT INTO command_lookup (short_name, document_id, graph, run) VALUES (?, ?, ?, ?)`,
			document.Metadata.Name,
			document.Metadata.ID,
			document.Metadata.Graph,
			document.Metadata.Run,
		); err != nil {
			return fmt.Errorf("insert command lookup for %q: %w", document.Metadata.ID, err)
		}
	}

	if len(document.Metadata.Env) == 0 {
		return nil
	}

	keys := make([]string, 0, len(document.Metadata.Env))
	for key := range document.Metadata.Env {
		keys = append(keys, key)
	}
	slices.Sort(keys)

	for _, key := range keys {
		if _, err := transaction.Exec(
			`INSERT INTO command_env (document_id, env_key, env_value) VALUES (?, ?, ?)`,
			document.Metadata.ID,
			key,
			document.Metadata.Env[key],
		); err != nil {
			return fmt.Errorf("insert command env for %q: %w", document.Metadata.ID, err)
		}
	}

	return nil
}

func insertDocumentRow(transaction *sql.Tx, fields markdown.CommonFields, featureSlug string, relativePath string, body string, taskStatus string, commandName string, commandRun string) error {
	if fields.ID == "" {
		return fmt.Errorf("document at %q is missing id", relativePath)
	}

	tagsJSON, err := json.Marshal(fields.Tags)
	if err != nil {
		return fmt.Errorf("serialize tags for %q: %w", fields.ID, err)
	}

	if _, err := transaction.Exec(
		`INSERT INTO documents (id, type, feature_slug, graph, title, description_text, path, body_text, tags_json, created_at, updated_at, task_status, command_name, command_run)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		fields.ID,
		string(fields.Type),
		featureSlug,
		fields.Graph,
		fields.Title,
		fields.Description,
		relativePath,
		body,
		string(tagsJSON),
		fields.CreatedAt,
		fields.UpdatedAt,
		taskStatus,
		commandName,
		commandRun,
	); err != nil {
		return fmt.Errorf("insert document %q: %w", fields.ID, err)
	}

	return nil
}

// collectGraphDirPaths returns all subdirectory paths under graphsPath as
// slash-separated paths relative to graphsPath (e.g. "arch" or "projects/backend").
func collectGraphDirPaths(graphsPath string) []string {
	var paths []string
	if _, err := os.Stat(graphsPath); err != nil {
		return paths
	}
	_ = filepath.WalkDir(graphsPath, func(path string, entry os.DirEntry, err error) error {
		if err != nil || !entry.IsDir() || path == graphsPath {
			return nil
		}
		rel, relErr := filepath.Rel(graphsPath, path)
		if relErr != nil {
			return nil
		}
		paths = append(paths, filepath.ToSlash(rel))
		return nil
	})
	return paths
}

// insertEdgeProjection mirrors each document's declared frontmatter links into
// the derived edges table.
//
// The store owns the links (they are document metadata restored from
// `frontmatter_json`); the index only projects them. One row is written per
// (source document, link target) because the table is unique on
// (graph, from_id, to_id):
//
//   - `id` follows the canvas edge convention `link:<from>:<to>`;
//   - `graph` is the source document's graph path, matching how the canvas
//     scopes edges to the selected graph;
//   - `label` carries the declared relationships joined with ", " in declared
//     order, so `depends-on` ordering stays readable without a second table;
//   - `body` carries the link's context text;
//   - `path` is the source document path suffixed with the target, which is
//     deterministic and keeps the column's UNIQUE constraint satisfiable when
//     one document declares several links.
//
// The projection is a pure function of the document set, so rebuilding twice
// produces identical rows (insertion is idempotent by primary key).
func insertEdgeProjection(transaction *sql.Tx, documents []indexedDocument) error {
	for _, document := range documents {
		fromID := strings.TrimSpace(document.document.ID())
		if fromID == "" {
			continue
		}

		for _, link := range document.document.Links() {
			toID := strings.TrimSpace(link.Node)
			if toID == "" {
				continue
			}

			if _, err := transaction.Exec(
				`INSERT OR REPLACE INTO edges (id, graph, from_id, to_id, label, body, path) VALUES (?, ?, ?, ?, ?, ?, ?)`,
				"link:"+fromID+":"+toID,
				document.graphPath,
				fromID,
				toID,
				strings.Join(link.Relationships, ", "),
				link.Context,
				document.relativePath+"#"+toID,
			); err != nil {
				return fmt.Errorf("insert edge %s -> %s: %w", fromID, toID, err)
			}
		}
	}

	return nil
}

func insertGraphProjection(transaction *sql.Tx, documents []indexedDocument, parseFailures []indexedParseFailure, flowPath string) error {
	nodes := buildGraphProjection(documents, parseFailures)

	// Include empty directories so newly created graphs appear without needing content.
	if flowPath != "" {
		graphsPath := filepath.Join(flowPath, "data", "content")
		dirPaths := collectGraphDirPaths(graphsPath)
		existing := make(map[string]bool, len(nodes))
		for _, node := range nodes {
			existing[node.GraphPath] = true
		}
		for _, dirPath := range dirPaths {
			if existing[dirPath] {
				continue
			}
			parts := strings.Split(dirPath, "/")
			nodes = append(nodes, GraphNode{
				GraphPath:   dirPath,
				DisplayName: parts[len(parts)-1],
				DirectCount: 0,
				TotalCount:  0,
				HasChildren: false,
			})
		}
		// Recompute HasChildren now that the full set of paths is known.
		pathSet := make(map[string]bool, len(nodes))
		for _, node := range nodes {
			pathSet[node.GraphPath] = true
		}
		for i, node := range nodes {
			prefix := node.GraphPath + "/"
			for p := range pathSet {
				if strings.HasPrefix(p, prefix) {
					nodes[i].HasChildren = true
					break
				}
			}
		}
		slices.SortFunc(nodes, func(a, b GraphNode) int {
			return strings.Compare(a.GraphPath, b.GraphPath)
		})
	}

	for _, node := range nodes {
		hasChildrenValue := 0
		if node.HasChildren {
			hasChildrenValue = 1
		}

		if _, err := transaction.Exec(
			`INSERT INTO graph_nodes (graph_path, display_name, direct_count, total_count, has_children) VALUES (?, ?, ?, ?, ?)`,
			node.GraphPath,
			node.DisplayName,
			node.DirectCount,
			node.TotalCount,
			hasChildrenValue,
		); err != nil {
			return fmt.Errorf("insert graph node %q: %w", node.GraphPath, err)
		}
	}

	return nil
}

func buildGraphProjection(documents []indexedDocument, parseFailures []indexedParseFailure) []GraphNode {
	directCounts := map[string]int{}
	totalCounts := map[string]int{}
	children := map[string]map[string]bool{}

	appendGraphPath := func(graphPath string) {
		if graphPath == "" {
			return
		}

		directCounts[graphPath]++
		segments := strings.Split(graphPath, "/")
		for index := range segments {
			nodePath := strings.Join(segments[:index+1], "/")
			totalCounts[nodePath]++
			if index > 0 {
				parentPath := strings.Join(segments[:index], "/")
				if children[parentPath] == nil {
					children[parentPath] = map[string]bool{}
				}
				children[parentPath][nodePath] = true
			}
		}
	}

	for _, document := range documents {
		appendGraphPath(document.graphPath)
	}

	for _, parseFailure := range parseFailures {
		appendGraphPath(parseFailure.graphPath)
	}

	paths := make([]string, 0, len(totalCounts))
	for path := range totalCounts {
		if totalCounts[path] > 0 {
			paths = append(paths, path)
		}
	}
	slices.Sort(paths)

	nodes := make([]GraphNode, 0, len(paths))
	for _, path := range paths {
		parts := strings.Split(path, "/")
		nodes = append(nodes, GraphNode{
			GraphPath:   path,
			DisplayName: parts[len(parts)-1],
			DirectCount: directCounts[path],
			TotalCount:  totalCounts[path],
			HasChildren: len(children[path]) > 0,
		})
	}

	return nodes
}

// ReadGraphNodes returns the graph projection derived in the SQLite index.
func ReadGraphNodes(indexPath string) ([]GraphNode, error) {
	database, release, err := acquireIndexDB(indexPath)
	if err != nil {
		return nil, fmt.Errorf("open index database: %w", err)
	}
	defer release()

	rows, err := database.Query(`SELECT graph_path, display_name, direct_count, total_count, has_children FROM graph_nodes ORDER BY graph_path`)
	if err != nil {
		return nil, fmt.Errorf("query graph nodes: %w", err)
	}
	defer rows.Close()

	nodes := []GraphNode{}
	for rows.Next() {
		var node GraphNode
		var hasChildrenValue int
		if err := rows.Scan(&node.GraphPath, &node.DisplayName, &node.DirectCount, &node.TotalCount, &hasChildrenValue); err != nil {
			return nil, fmt.Errorf("scan graph node: %w", err)
		}
		node.HasChildren = hasChildrenValue != 0
		nodes = append(nodes, node)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate graph nodes: %w", err)
	}

	return nodes, nil
}

func graphPathForDocument(relativePath string, document markdown.Document) string {
	if graphPath, ok, err := markdown.GraphPathFromWorkspacePath(relativePath); err == nil && ok {
		return graphPath
	}

	if document.Kind() == markdown.HomeType {
		return ""
	}

	return document.Graph()
}

func featureSlugFromGraphPath(graphPath string) string {
	graphPath = strings.TrimSpace(graphPath)
	if graphPath == "" {
		return ""
	}

	parts := strings.Split(graphPath, "/")
	return parts[0]
}

func insertReferences(transaction *sql.Tx, documentID string, referenceIDs []string) error {
	seen := make(map[string]struct{}, len(referenceIDs))
	for _, referenceID := range referenceIDs {
		if _, ok := seen[referenceID]; ok {
			continue
		}
		seen[referenceID] = struct{}{}
		if err := insertReference(transaction, documentID, referenceID); err != nil {
			return err
		}
	}

	return nil
}

func insertReference(transaction *sql.Tx, documentID string, referenceID string) error {
	if _, err := transaction.Exec(
		`INSERT OR IGNORE INTO soft_references (document_id, reference_id) VALUES (?, ?)`,
		documentID,
		referenceID,
	); err != nil {
		return fmt.Errorf("insert reference for %q: %w", documentID, err)
	}

	return nil
}

func insertNoteLink(transaction *sql.Tx, leftNoteID string, rightNoteID string) error {
	leftNoteID, rightNoteID = canonicalNoteLink(leftNoteID, rightNoteID)

	if _, err := transaction.Exec(
		`INSERT OR IGNORE INTO note_links (left_note_id, right_note_id) VALUES (?, ?)`,
		leftNoteID,
		rightNoteID,
	); err != nil {
		return fmt.Errorf("insert note link for %q: %w", leftNoteID, err)
	}

	return nil
}

func canonicalNoteLink(leftNoteID string, rightNoteID string) (string, string) {
	if leftNoteID <= rightNoteID {
		return leftNoteID, rightNoteID
	}

	return rightNoteID, leftNoteID
}

func indexedDocumentIdentity(document markdown.Document) (string, markdown.DocumentType, bool) {
	return document.ID(), document.Kind(), true
}
