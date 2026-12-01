package index

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// rebuildMu serializes every mutation of the derived index: the store-backed
// RebuildFromWorkspaceDocuments, the lazy rebuild behind ensureIndexExists, and the
// in-place RefreshDocument.
//
// Two rebuilds arriving at the same time — a startup request and a save, or two
// concurrent saves — must not race on the shared temporary index file, which could
// otherwise be renamed into place half written. An in-place refresh has to hold it
// for a different reason: a rebuild replaces the index file by rename, so a refresh
// writing the previous file at the same moment would commit to an unlinked inode and
// lose its change.
var rebuildMu sync.Mutex

// storeProjector, when registered, rebuilds the derived index from canonical
// store documents instead of scanning Markdown files. internal/core owns store
// access and registers it at init, so every adapter read path is store-sourced
// without the index package importing the store (which would be a cycle).
var (
	storeProjectorMu sync.RWMutex
	storeProjector   func(indexPath string, flowPath string) error
)

// SetStoreProjector registers the store-backed projection rebuild. It is called
// from internal/core so that `ensureIndexExists` never reads `.md` files when
// the canonical store is available.
func SetStoreProjector(project func(indexPath string, flowPath string) error) {
	storeProjectorMu.Lock()
	defer storeProjectorMu.Unlock()
	storeProjector = project
}

// rebuildProjection rebuilds the missing derived index from the canonical store.
// The store-backed projector is registered by internal/core, which every real
// binary imports; when it is absent (an index-only unit test) the projection is
// refused rather than falling back to scanning Markdown files, so the normal
// operating path can never read `.flow/data`.
func rebuildProjection(indexPath string, flowPath string) error {
	storeProjectorMu.RLock()
	project := storeProjector
	storeProjectorMu.RUnlock()
	if project == nil {
		return fmt.Errorf("index: no store projector registered; refusing to rebuild the derived index from markdown files")
	}

	return project(indexPath, flowPath)
}

// SearchResult holds one indexed document match.
type SearchResult struct {
	ID          string `json:"id"`
	Type        string `json:"type"`
	Description string `json:"description"`
	// FeatureSlug is the graph's first path segment, used for feature-level filtering.
	FeatureSlug string `json:"featureSlug"`
	Graph       string `json:"graph"`
	Title       string `json:"title"`
	Path        string `json:"path"`
	Snippet     string `json:"snippet"`
}

type GraphTreeFile struct {
	ID         string
	Type       string
	Graph      string
	Title      string
	Path       string
	FileName   string
	ParseError string
}

type DocumentParseFailure struct {
	ID         string
	Type       string
	Graph      string
	Title      string
	Path       string
	ParseError string
}

// SearchFilters constrains search matches to one or more fields.
// Non-empty fields are combined with logical AND.
type SearchFilters struct {
	Any         string
	Tag         string
	Title       string
	Description string
	Content     string
}

func (filters SearchFilters) normalized() SearchFilters {
	return SearchFilters{
		Any:         strings.TrimSpace(filters.Any),
		Tag:         strings.TrimSpace(filters.Tag),
		Title:       strings.TrimSpace(filters.Title),
		Description: strings.TrimSpace(filters.Description),
		Content:     strings.TrimSpace(filters.Content),
	}
}

func (filters SearchFilters) hasAny() bool {
	normalized := filters.normalized()
	return normalized.Any != "" || normalized.Tag != "" || normalized.Title != "" || normalized.Description != "" || normalized.Content != ""
}

// SearchWorkspace queries the workspace index and rebuilds it first when the derived
// index file is missing.
func SearchWorkspace(indexPath string, flowPath string, query string, limit int) ([]SearchResult, error) {
	return SearchWorkspaceWithFilters(indexPath, flowPath, SearchFilters{Any: query}, limit)
}

// SearchWorkspaceWithFilters queries the workspace index with field-specific filters,
// rebuilding the index first when the derived index file is missing.
func SearchWorkspaceWithFilters(indexPath string, flowPath string, filters SearchFilters, limit int) ([]SearchResult, error) {
	if !filters.hasAny() {
		return SearchWithFilters(indexPath, filters, limit)
	}

	if err := ensureIndexExists(indexPath, flowPath); err != nil {
		return nil, err
	}

	return SearchWithFilters(indexPath, filters, limit)
}

// ReadGraphNodesWorkspace returns graph projection nodes, rebuilding the index first when needed.
func ReadGraphNodesWorkspace(indexPath string, flowPath string) ([]GraphNode, error) {
	if err := ensureIndexExists(indexPath, flowPath); err != nil {
		return nil, err
	}

	return ReadGraphNodes(indexPath)
}

func ReadGraphTreeFilesWorkspace(indexPath string, flowPath string) ([]GraphTreeFile, error) {
	if err := ensureIndexExists(indexPath, flowPath); err != nil {
		return nil, err
	}

	return ReadGraphTreeFiles(indexPath)
}

func ReadGraphTreeFiles(indexPath string) ([]GraphTreeFile, error) {
	database, release, err := acquireIndexDB(indexPath)
	if err != nil {
		return nil, fmt.Errorf("open index database: %w", err)
	}
	defer release()

	rows, err := database.Query(
		`SELECT id, type, graph, title, path, '' AS parse_error FROM documents WHERE graph != ''
		 UNION ALL
		 SELECT id, type, graph, title, path, parse_error FROM parse_failures WHERE graph != ''
		 ORDER BY graph, path`,
	)
	if err != nil {
		return nil, fmt.Errorf("query graph tree files: %w", err)
	}
	defer rows.Close()

	files := []GraphTreeFile{}
	for rows.Next() {
		var file GraphTreeFile
		if err := rows.Scan(&file.ID, &file.Type, &file.Graph, &file.Title, &file.Path, &file.ParseError); err != nil {
			return nil, fmt.Errorf("scan graph tree file: %w", err)
		}
		file.FileName = filepath.Base(file.Path)
		files = append(files, file)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate graph tree files: %w", err)
	}

	return files, nil
}

func ReadDocumentParseFailureWorkspace(indexPath string, flowPath string, id string) (DocumentParseFailure, bool, error) {
	if err := ensureIndexExists(indexPath, flowPath); err != nil {
		return DocumentParseFailure{}, false, err
	}

	return ReadDocumentParseFailure(indexPath, id)
}

func ReadDocumentParseFailure(indexPath string, id string) (DocumentParseFailure, bool, error) {
	trimmedID := strings.TrimSpace(id)
	if trimmedID == "" {
		return DocumentParseFailure{}, false, fmt.Errorf("document id must not be empty")
	}

	database, release, err := acquireIndexDB(indexPath)
	if err != nil {
		return DocumentParseFailure{}, false, fmt.Errorf("open index database: %w", err)
	}
	defer release()

	var failure DocumentParseFailure
	err = database.QueryRow(
		`SELECT id, type, graph, title, path, parse_error FROM parse_failures WHERE id = ?`,
		trimmedID,
	).Scan(&failure.ID, &failure.Type, &failure.Graph, &failure.Title, &failure.Path, &failure.ParseError)
	if err == sql.ErrNoRows {
		return DocumentParseFailure{}, false, nil
	}
	if err != nil {
		return DocumentParseFailure{}, false, fmt.Errorf("query document parse failure: %w", err)
	}

	return failure, true, nil
}

// Search queries the derived SQLite index for document metadata and body text matches.
func Search(indexPath string, query string, limit int) ([]SearchResult, error) {
	return SearchWithFilters(indexPath, SearchFilters{Any: query}, limit)
}

// SearchWithFilters queries the derived SQLite index for document metadata and body text matches.
func SearchWithFilters(indexPath string, filters SearchFilters, limit int) ([]SearchResult, error) {
	normalizedFilters := filters.normalized()
	if !normalizedFilters.hasAny() {
		return nil, fmt.Errorf("search query must not be empty")
	}

	if limit <= 0 {
		limit = 10
	}

	database, release, err := acquireIndexDB(indexPath)
	if err != nil {
		return nil, fmt.Errorf("open index database: %w", err)
	}
	defer release()

	whereParts := make([]string, 0, 5)
	whereArgs := make([]any, 0, 16)

	if normalizedFilters.Any != "" {
		normalizedAny := strings.ToLower(normalizedFilters.Any)
		likeAny := "%" + normalizedAny + "%"

		whereParts = append(whereParts, `(lower(id) LIKE ?
			OR lower(type) LIKE ?
			OR lower(feature_slug) LIKE ?
			OR lower(graph) LIKE ?
			OR lower(title) LIKE ?
			OR lower(description_text) LIKE ?
			OR lower(path) LIKE ?
			OR lower(body_text) LIKE ?)`)
		for i := 0; i < 8; i++ {
			whereArgs = append(whereArgs, likeAny)
		}
	}

	if normalizedFilters.Tag != "" {
		tagLike := "%" + strings.ToLower(normalizedFilters.Tag) + "%"
		whereParts = append(whereParts, "lower(tags_json) LIKE ?")
		whereArgs = append(whereArgs, tagLike)
	}

	if normalizedFilters.Title != "" {
		titleLike := "%" + strings.ToLower(normalizedFilters.Title) + "%"
		whereParts = append(whereParts, "lower(title) LIKE ?")
		whereArgs = append(whereArgs, titleLike)
	}

	if normalizedFilters.Description != "" {
		descriptionLike := "%" + strings.ToLower(normalizedFilters.Description) + "%"
		whereParts = append(whereParts, "lower(description_text) LIKE ?")
		whereArgs = append(whereArgs, descriptionLike)
	}

	if normalizedFilters.Content != "" {
		contentLike := "%" + strings.ToLower(normalizedFilters.Content) + "%"
		whereParts = append(whereParts, "lower(body_text) LIKE ?")
		whereArgs = append(whereArgs, contentLike)
	}

	orderParts := []string{"title", "path"}
	orderArgs := make([]any, 0, 7)

	if normalizedFilters.Any != "" {
		normalizedAny := strings.ToLower(normalizedFilters.Any)
		likeAny := "%" + normalizedAny + "%"
		orderParts = append([]string{
			"CASE WHEN lower(title) = ? THEN 0 ELSE 1 END",
			"CASE WHEN lower(id) = ? THEN 0 ELSE 1 END",
			"CASE WHEN lower(title) LIKE ? THEN 0 ELSE 1 END",
			"CASE WHEN lower(description_text) LIKE ? THEN 0 ELSE 1 END",
			"CASE WHEN lower(id) LIKE ? THEN 0 ELSE 1 END",
			"CASE WHEN lower(path) LIKE ? THEN 0 ELSE 1 END",
			"CASE WHEN lower(body_text) LIKE ? THEN 1 ELSE 0 END",
		}, orderParts...)

		orderArgs = append(orderArgs,
			normalizedAny,
			normalizedAny,
			likeAny,
			likeAny,
			likeAny,
			likeAny,
			likeAny,
		)
	}

	statement := fmt.Sprintf(`
		SELECT id, type, feature_slug, graph, title, description_text, path, body_text
		FROM documents
		WHERE %s
		ORDER BY %s
		LIMIT ?`,
		strings.Join(whereParts, " AND\n\t\t\t"),
		strings.Join(orderParts, ",\n\t\t\t"),
	)

	queryArgs := append(whereArgs, orderArgs...)
	queryArgs = append(queryArgs, limit)

	rows, err := database.Query(statement, queryArgs...)
	if err != nil {
		return nil, fmt.Errorf("query search index: %w", err)
	}
	defer rows.Close()

	snippetQuery := snippetQueryForFilters(normalizedFilters)
	results := []SearchResult{}
	for rows.Next() {
		var result SearchResult
		var bodyText string
		if err := rows.Scan(
			&result.ID,
			&result.Type,
			&result.FeatureSlug,
			&result.Graph,
			&result.Title,
			&result.Description,
			&result.Path,
			&bodyText,
		); err != nil {
			return nil, fmt.Errorf("scan search result: %w", err)
		}

		result.Snippet = searchSnippet(bodyText, snippetQuery)
		results = append(results, result)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate search results: %w", err)
	}

	return results, nil
}

func snippetQueryForFilters(filters SearchFilters) string {
	if filters.Content != "" {
		return filters.Content
	}
	if filters.Any != "" {
		return filters.Any
	}
	if filters.Title != "" {
		return filters.Title
	}
	if filters.Description != "" {
		return filters.Description
	}
	if filters.Tag != "" {
		return filters.Tag
	}

	return ""
}

func ensureIndexExists(indexPath string, flowPath string) error {
	// Fast path: if the index already exists, no rebuild is needed.
	// This check avoids taking the rebuild lock on every read in the steady state.
	if _, err := os.Stat(indexPath); err == nil {
		return nil
	} else if !os.IsNotExist(err) {
		return fmt.Errorf("stat index file: %w", err)
	}

	// The rebuild itself takes rebuildMu, so two goroutines arriving at the same
	// time (e.g. /api/workspace and /api/graphs fired in parallel by the frontend
	// on startup) rebuild one after the other instead of corrupting the shared
	// temporary index file.
	if err := rebuildProjection(indexPath, flowPath); err != nil {
		return fmt.Errorf("rebuild missing index: %w", err)
	}

	return nil
}

// EnsureIndexExists rebuilds the index when it is missing.
func EnsureIndexExists(indexPath string, flowPath string) error {
	return ensureIndexExists(indexPath, flowPath)
}

func searchSnippet(bodyText string, query string) string {
	normalizedBody := strings.Join(strings.Fields(bodyText), " ")
	if normalizedBody == "" {
		return ""
	}

	lowerBody := strings.ToLower(normalizedBody)
	lowerQuery := strings.ToLower(query)
	matchIndex := strings.Index(lowerBody, lowerQuery)
	if matchIndex < 0 {
		if len(normalizedBody) <= 120 {
			return normalizedBody
		}

		return normalizedBody[:120] + "..."
	}

	start := matchIndex - 36
	if start < 0 {
		start = 0
	}

	end := matchIndex + len(query) + 48
	if end > len(normalizedBody) {
		end = len(normalizedBody)
	}

	snippet := normalizedBody[start:end]
	if start > 0 {
		snippet = "..." + snippet
	}
	if end < len(normalizedBody) {
		snippet += "..."
	}

	return snippet
}

// EdgeRow holds one edge record from the index.
type EdgeRow struct {
	ID     string
	Graph  string
	FromID string
	ToID   string
	Label  string
	Body   string
	Path   string
}

// ReadEdgesByGraph returns all edge rows for a given graph.
func ReadEdgesByGraph(indexPath string, graph string) ([]EdgeRow, error) {
	database, release, err := acquireIndexDB(indexPath)
	if err != nil {
		return nil, fmt.Errorf("open index database: %w", err)
	}
	defer release()

	rows, err := database.Query(
		`SELECT id, graph, from_id, to_id, label, body, path FROM edges WHERE graph = ? ORDER BY id`,
		graph,
	)
	if err != nil {
		return nil, fmt.Errorf("query edges: %w", err)
	}
	defer rows.Close()

	return scanEdgeRows(rows)
}

// ReadEdgesByEndpoint returns all edge rows where from_id or to_id equals the given document ID.
func ReadEdgesByEndpoint(indexPath string, documentID string) ([]EdgeRow, error) {
	database, release, err := acquireIndexDB(indexPath)
	if err != nil {
		return nil, fmt.Errorf("open index database: %w", err)
	}
	defer release()

	rows, err := database.Query(
		`SELECT id, graph, from_id, to_id, label, body, path FROM edges WHERE from_id = ? OR to_id = ? ORDER BY id`,
		documentID,
		documentID,
	)
	if err != nil {
		return nil, fmt.Errorf("query edges by endpoint: %w", err)
	}
	defer rows.Close()

	return scanEdgeRows(rows)
}

// ReadEdgeByID returns a single edge row by ID.
func ReadEdgeByID(indexPath string, edgeID string) (EdgeRow, bool, error) {
	database, release, err := acquireIndexDB(indexPath)
	if err != nil {
		return EdgeRow{}, false, fmt.Errorf("open index database: %w", err)
	}
	defer release()

	var row EdgeRow
	err = database.QueryRow(
		`SELECT id, graph, from_id, to_id, label, body, path FROM edges WHERE id = ?`,
		edgeID,
	).Scan(&row.ID, &row.Graph, &row.FromID, &row.ToID, &row.Label, &row.Body, &row.Path)
	if err == sql.ErrNoRows {
		return EdgeRow{}, false, nil
	}
	if err != nil {
		return EdgeRow{}, false, fmt.Errorf("query edge by id: %w", err)
	}

	return row, true, nil
}

// EdgeExistsByEndpoints returns true when an edge with the given (graph, from, to) already exists.
func EdgeExistsByEndpoints(indexPath string, graph string, fromID string, toID string) (bool, error) {
	database, release, err := acquireIndexDB(indexPath)
	if err != nil {
		return false, fmt.Errorf("open index database: %w", err)
	}
	defer release()

	var count int
	err = database.QueryRow(
		`SELECT COUNT(*) FROM edges WHERE graph = ? AND from_id = ? AND to_id = ?`,
		graph,
		fromID,
		toID,
	).Scan(&count)
	if err != nil {
		return false, fmt.Errorf("check edge existence: %w", err)
	}

	return count > 0, nil
}

func scanEdgeRows(rows *sql.Rows) ([]EdgeRow, error) {
	var results []EdgeRow
	for rows.Next() {
		var row EdgeRow
		if err := rows.Scan(&row.ID, &row.Graph, &row.FromID, &row.ToID, &row.Label, &row.Body, &row.Path); err != nil {
			return nil, fmt.Errorf("scan edge row: %w", err)
		}
		results = append(results, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate edge rows: %w", err)
	}
	return results, nil
}
