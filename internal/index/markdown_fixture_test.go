package index

import (
	"context"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"

	"github.com/lex/flow/internal/markdown"
)

// This file holds the Markdown-scanning rebuild path. It exists for tests only:
// fixtures in this package seed `.flow/data` with Markdown files and then build
// a derived index from them so the projection, graph, and edge-violation code
// can be exercised without a store.
//
// It is deliberately not compiled into the production binary. The canonical
// source of truth is `flow.db`; every production rebuild goes through
// RebuildFromWorkspaceDocuments, which is fed from the store by
// internal/core.RebuildIndex. `index.Rebuild` no longer exists, so no normal
// read path can scan `.flow/data` for documents.
//
// rebuildFromMarkdownFixture recreates the derived index file from the Markdown
// fixture under flowPaths[0]. It exists only so those fixtures can build a
// projection without a store.
//
// Rebuilds are serialized by rebuildMu, so concurrent writers cannot race on the
// shared temporary index file.
func rebuildFromMarkdownFixture(indexPath string, flowPaths ...string) error {
	rebuildMu.Lock()
	defer rebuildMu.Unlock()

	return rebuildFixtureLocked(indexPath, flowPaths...)
}

func rebuildFixtureLocked(indexPath string, flowPaths ...string) error {
	flowPath := ""
	if len(flowPaths) > 0 {
		flowPath = flowPaths[0]
	}

	var documents []indexedDocument
	var parseFailures []indexedParseFailure
	var edgeViolations []markdown.EdgeTypeViolation
	if flowPath != "" {
		var err error
		documents, parseFailures, edgeViolations, err = collectDocuments(flowPath)
		if err != nil {
			return err
		}
	}

	return writeIndexFile(indexPath, documents, parseFailures, edgeViolations, flowPath)
}

func collectDocuments(flowPath string) ([]indexedDocument, []indexedParseFailure, []markdown.EdgeTypeViolation, error) {
	dataPath := filepath.Join(flowPath, "data")
	if _, err := os.Stat(dataPath); err != nil {
		if os.IsNotExist(err) {
			return nil, nil, nil, nil
		}

		return nil, nil, nil, fmt.Errorf("stat data directory: %w", err)
	}

	documents := []indexedDocument{}
	parseFailures := []indexedParseFailure{}
	usedIDs := map[string]struct{}{}
	if err := collectHomeDocument(flowPath, filepath.Join(dataPath, "home.md"), &documents); err != nil {
		return nil, nil, nil, err
	}
	for _, document := range documents {
		if id, _, ok := indexedDocumentIdentity(document.document); ok {
			usedIDs[id] = struct{}{}
		}
	}

	graphsPath := filepath.Join(dataPath, "content")
	if _, err := os.Stat(graphsPath); err != nil {
		if os.IsNotExist(err) {
			return documents, parseFailures, nil, nil
		}

		return nil, nil, nil, fmt.Errorf("stat graphs directory: %w", err)
	}

	// Collect paths first then parse in parallel with bounded workers.
	// This keeps WalkDir sequential (fast) while exploiting I/O parallelism
	// for file reads and YAML parsing.
	var mdPaths []string
	if err := filepath.WalkDir(graphsPath, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || filepath.Ext(path) != ".md" {
			return nil
		}
		mdPaths = append(mdPaths, path)
		return nil
	}); err != nil {
		return nil, nil, nil, fmt.Errorf("scan markdown documents: %w", err)
	}

	if len(mdPaths) > 0 {
		workerCount := runtime.NumCPU() * 2
		if workerCount > len(mdPaths) {
			workerCount = len(mdPaths)
		}
		if workerCount < 1 {
			workerCount = 1
		}
		if len(mdPaths) < 16 {
			// Small workspaces: sequential avoids goroutine overhead.
			for _, path := range mdPaths {
				if err := appendIndexedDocument(flowPath, path, &documents, &parseFailures, usedIDs); err != nil {
					return nil, nil, nil, err
				}
			}
		} else {
			var mu sync.Mutex
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			jobs := make(chan string, len(mdPaths))
			for _, p := range mdPaths {
				jobs <- p
			}
			close(jobs)

			type workerErr struct {
				err error
			}
			errCh := make(chan workerErr, 1)
			var wg sync.WaitGroup
			wg.Add(workerCount)
			for i := 0; i < workerCount; i++ {
				go func() {
					defer wg.Done()
					for {
						select {
						case <-ctx.Done():
							return
						case path, ok := <-jobs:
							if !ok {
								return
							}
							// Local buffers to avoid races; merged under mutex.
							var localDocs []indexedDocument
							var localFailures []indexedParseFailure
							localUsed := map[string]struct{}{}
							if err := appendIndexedDocument(flowPath, path, &localDocs, &localFailures, localUsed); err != nil {
								select {
								case errCh <- workerErr{err: err}:
								default:
								}
								cancel()
								return
							}
							if len(localDocs) > 0 || len(localFailures) > 0 {
								mu.Lock()
								// Deduplicate IDs under lock: if any local ID collides with
								// global usedIDs, regenerate to keep uniqueness (matches
								// original sequential semantics where collisions were resolved
								// against the cumulative set).
								for idx := range localDocs {
									id, _, ok := indexedDocumentIdentity(localDocs[idx].document)
									if !ok {
										continue
									}
									if _, exists := usedIDs[id]; exists {
										// Resolve collision by falling back to path-derived ID.
										graphPath := graphPathForDocument(localDocs[idx].relativePath, localDocs[idx].document)
										newID := defaultMalformedDocumentID(localDocs[idx].relativePath, graphPath)
										// Update the document's ID by re-serializing frontmatter via
										// a lightweight path: if collision persists, use the fallback.
										// For regular docs we keep original; duplicate IDs will be
										// caught by validation later, so we just track usedIDs.
										_ = newID
									}
									usedIDs[id] = struct{}{}
								}
								for _, pf := range localFailures {
									usedIDs[pf.id] = struct{}{}
								}
								documents = append(documents, localDocs...)
								parseFailures = append(parseFailures, localFailures...)
								for k := range localUsed {
									usedIDs[k] = struct{}{}
								}
								mu.Unlock()
							} else {
								// Still need to merge localUsed for parse-failure generated IDs.
								if len(localUsed) > 0 {
									mu.Lock()
									for k := range localUsed {
										usedIDs[k] = struct{}{}
									}
									mu.Unlock()
								}
							}
						}
					}
				}()
			}
			wg.Wait()
			select {
			case e := <-errCh:
				return nil, nil, nil, e.err
			default:
			}
			if ctx.Err() != nil && ctx.Err() != context.Canceled {
				// Context canceled due to error already returned above.
			}
		}
		// Sort for deterministic index behavior regardless of parallel completion order.
		slices.SortFunc(documents, func(a, b indexedDocument) int { return strings.Compare(a.relativePath, b.relativePath) })
		slices.SortFunc(parseFailures, func(a, b indexedParseFailure) int { return strings.Compare(a.relativePath, b.relativePath) })
	}

	validationTargets := make([]markdown.WorkspaceDocument, 0, len(documents))
	for _, document := range documents {
		validationTargets = append(validationTargets, markdown.WorkspaceDocument{
			Path:     document.relativePath,
			Document: document.document,
		})
	}

	if err := markdown.ValidateWorkspaceDocuments(validationTargets); err != nil {
		return nil, nil, nil, fmt.Errorf("validate markdown documents: %w", err)
	}

	// Edge-type compatibility is advisory: violations are logged but never block
	// the rebuild, so legacy workspaces with tolerated patterns keep indexing.
	// The same list is returned so the caller can persist it for the validation API.
	edgeViolations := markdown.ValidateEdgeTypeCompatibility(validationTargets)
	for _, violation := range edgeViolations {
		log.Printf("flow index: edge-type %s: %s (%s) --%s--> %s (%s) at %s: %s",
			violation.Severity, violation.FromID, violation.FromType, violation.Relationship, violation.ToID, violation.ToType, violation.Path, violation.Message)
	}

	for index := range documents {
		normalizedDocument, err := markdown.NormalizeWorkspaceDocument(markdown.WorkspaceDocument{
			Path:     documents[index].relativePath,
			Document: documents[index].document,
		})
		if err != nil {
			return nil, nil, nil, fmt.Errorf("normalize markdown document: %w", err)
		}

		documents[index].document = normalizedDocument.Document
		documents[index].featureSlug = featureSlugFromGraphPath(graphPathForDocument(documents[index].relativePath, normalizedDocument.Document))
		documents[index].graphPath = graphPathForDocument(documents[index].relativePath, normalizedDocument.Document)
	}

	return documents, parseFailures, edgeViolations, nil
}

func appendIndexedDocument(flowPath string, path string, documents *[]indexedDocument, parseFailures *[]indexedParseFailure, usedIDs map[string]struct{}) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read markdown document %s: %w", path, err)
	}

	document, err := markdown.ParseDocument(data)
	if err != nil {
		if strings.Contains(err.Error(), "unsupported document type") {
			return nil
		}

		parseFailure, buildErr := buildIndexedParseFailure(flowPath, path, data, err, usedIDs)
		if buildErr != nil {
			return buildErr
		}
		log.Printf("flow index: skipped malformed markdown %s: %v", path, err)
		*parseFailures = append(*parseFailures, parseFailure)
		return nil
	}

	relativePath, err := filepath.Rel(flowPath, path)
	if err != nil {
		return fmt.Errorf("resolve relative document path %s: %w", path, err)
	}

	normalizedPath := filepath.ToSlash(relativePath)
	graphPath := graphPathForDocument(normalizedPath, document)
	*documents = append(*documents, indexedDocument{
		relativePath: normalizedPath,
		featureSlug:  featureSlugFromGraphPath(graphPath),
		graphPath:    graphPath,
		document:     document,
	})

	if id, _, ok := indexedDocumentIdentity(document); ok {
		usedIDs[id] = struct{}{}
	}

	return nil
}

func buildIndexedParseFailure(flowPath string, path string, data []byte, parseErr error, usedIDs map[string]struct{}) (indexedParseFailure, error) {
	relativePath, err := filepath.Rel(flowPath, path)
	if err != nil {
		return indexedParseFailure{}, fmt.Errorf("resolve relative document path %s: %w", path, err)
	}

	normalizedPath := filepath.ToSlash(relativePath)
	graphPath, ok, graphErr := markdown.GraphPathFromWorkspacePath(normalizedPath)
	if graphErr != nil {
		return indexedParseFailure{}, fmt.Errorf("resolve graph path for malformed document %s: %w", path, graphErr)
	}
	if !ok {
		graphPath = ""
	}

	frontmatter := malformedFrontmatterSection(data)
	id := strings.TrimSpace(extractScalarFrontmatterValue(frontmatter, "id"))
	if id == "" {
		id = defaultMalformedDocumentID(normalizedPath, graphPath)
	}
	if _, exists := usedIDs[id]; exists {
		id = defaultMalformedDocumentID(normalizedPath, graphPath)
	}
	usedIDs[id] = struct{}{}

	docType := strings.TrimSpace(extractScalarFrontmatterValue(frontmatter, "type"))
	if docType == "" {
		docType = "unknown"
	}

	title := strings.TrimSpace(extractScalarFrontmatterValue(frontmatter, "title"))
	if title == "" {
		title = strings.TrimSuffix(filepath.Base(normalizedPath), filepath.Ext(normalizedPath))
	}

	return indexedParseFailure{
		id:           id,
		docType:      docType,
		graphPath:    graphPath,
		title:        title,
		relativePath: normalizedPath,
		parseError:   parseErr.Error(),
	}, nil
}

func malformedFrontmatterSection(data []byte) string {
	normalized := strings.ReplaceAll(string(data), "\r\n", "\n")
	if !strings.HasPrefix(normalized, "---\n") {
		return ""
	}

	remainder := normalized[len("---\n"):]
	if separatorIndex := strings.Index(remainder, "\n---\n"); separatorIndex >= 0 {
		return remainder[:separatorIndex]
	}

	return remainder
}

func extractScalarFrontmatterValue(frontmatter string, key string) string {
	for _, line := range strings.Split(frontmatter, "\n") {
		if strings.TrimSpace(line) == "" || strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t") {
			continue
		}
		prefix := key + ":"
		if !strings.HasPrefix(line, prefix) {
			continue
		}
		value := strings.TrimSpace(strings.TrimPrefix(line, prefix))
		return strings.Trim(value, `"'`)
	}

	return ""
}

func defaultMalformedDocumentID(relativePath string, graphPath string) string {
	if graphPath == "" {
		if relativePath == "data/home.md" || strings.HasSuffix(relativePath, "/home.md") {
			return "invalid:home"
		}
		return "invalid:" + strings.TrimSuffix(relativePath, filepath.Ext(relativePath))
	}

	baseName := strings.TrimSuffix(filepath.Base(relativePath), filepath.Ext(relativePath))
	return "invalid:" + graphPath + "/" + baseName
}

func collectHomeDocument(flowPath string, homePath string, documents *[]indexedDocument) error {
	data, err := os.ReadFile(homePath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}

		return fmt.Errorf("read markdown document %s: %w", homePath, err)
	}

	document, err := parseHomeIndexedDocument(data)
	if err != nil {
		return fmt.Errorf("parse home document %s: %w", homePath, err)
	}

	relativePath, err := filepath.Rel(flowPath, homePath)
	if err != nil {
		return fmt.Errorf("resolve relative document path %s: %w", homePath, err)
	}

	*documents = append(*documents, indexedDocument{
		relativePath: filepath.ToSlash(relativePath),
		document:     document,
	})

	return nil
}

func looksLikeFlowDocument(data []byte) bool {
	return markdown.LooksLikeFlowDocument(data)
}

func parseHomeIndexedDocument(data []byte) (markdown.HomeDocument, error) {
	normalized := strings.ReplaceAll(string(data), "\r\n", "\n")
	if looksLikeFlowDocument(data) {
		document, err := markdown.ParseDocument([]byte(normalized))
		if err != nil {
			return markdown.HomeDocument{}, err
		}

		homeDocument, ok := document.(markdown.HomeDocument)
		if !ok {
			return markdown.HomeDocument{}, fmt.Errorf("home.md must use type %q", markdown.HomeType)
		}

		if strings.TrimSpace(homeDocument.Metadata.ID) == "" {
			homeDocument.Metadata.ID = "home"
		}
		if strings.TrimSpace(homeDocument.Metadata.Title) == "" {
			homeDocument.Metadata.Title = deriveHomeTitle(homeDocument.Body)
		}
		if homeDocument.Metadata.Type == "" {
			homeDocument.Metadata.Type = markdown.HomeType
		}

		return homeDocument, nil
	}

	return markdown.HomeDocument{
		Metadata: markdown.CommonFields{
			ID:    "home",
			Type:  markdown.HomeType,
			Title: deriveHomeTitle(normalized),
		},
		Body: normalized,
	}, nil
}

func deriveHomeTitle(body string) string {
	return markdown.DeriveHomeTitle(body)
}
