package workspace

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"

	"github.com/lex/flow/internal/core"
	"github.com/lex/flow/internal/markdown"
)

// InvalidMutationError reports user-facing mutation input or validation failures.
type InvalidMutationError struct {
	Err error
}

func (errorValue InvalidMutationError) Error() string {
	return errorValue.Err.Error()
}

func (errorValue InvalidMutationError) Unwrap() error {
	return errorValue.Err
}

// DocumentNotFoundError reports a missing document selected by path or id.
type DocumentNotFoundError struct {
	Selector string
}

func (errorValue DocumentNotFoundError) Error() string {
	return fmt.Sprintf("document %q not found", errorValue.Selector)
}

// CreateDocumentInput describes one create operation against canonical Markdown files.
type CreateDocumentInput struct {
	Type        markdown.DocumentType
	FeatureSlug string
	FileName    string
	ID          string
	Graph       string
	Title       string
	Description string
	Tags        []string
	CreatedAt   string
	UpdatedAt   string
	Body        string
	// Blocks, when non-empty, is Editor.js block JSON stored verbatim as the
	// body; Body is then derived from it for validation only.
	Blocks string
	Status string
	Start  string
	Due    string
	Links  []markdown.NodeLink
	Name   string
	Env    map[string]string
	Run    string
}

// DocumentPatch describes field updates for one existing Markdown document.
type DocumentPatch struct {
	ID          *string
	Graph       *string
	FileName    *string
	Title       *string
	Description *string
	Tags        *[]string
	CreatedAt   *string
	UpdatedAt   *string
	// BaseUpdatedAt is the updatedAt the caller read before making this change.
	// When set, the save is rejected with store.ErrStaleDocument if another
	// writer has updated the document since, so a client holding a stale copy
	// cannot silently revert a newer commit. Nil (or empty) declares no
	// precondition and the write always wins, which creates, imports, migrations,
	// and repairs rely on.
	BaseUpdatedAt *string
	// BaseRevision is the exact revision the caller read before making this
	// change. When set, a mismatch with the live revision rejects the save.
	BaseRevision *int64
	Body         *string
	// Blocks, when set, is Editor.js block JSON stored verbatim as the body
	// instead of round-tripping through markdown.
	Blocks *string
	Status *string
	Start  *string
	Due    *string
	// Session and SessionAt manage roadmap task claims; nil leaves unchanged,
	// non-nil pointers set (or clear, with empty strings) the claim.
	Session   *string
	SessionAt *string
	Links     *[]markdown.NodeLink
	Name      *string
	Env       *map[string]string
	Run       *string
	// Color is a pointer so that nil means "leave unchanged" and a non-nil pointer to an
	// empty string explicitly clears the per-node color override.
	Color *string
}

// CreateGraphInput describes the inputs for creating a new graph directory.
type CreateGraphInput struct {
	// Name is the graph path relative to the content directory (e.g. "arch" or "projects/backend").
	Name string
}

// CreateGraph creates a new graph directory under the workspace content path.
func CreateGraph(root Root, input CreateGraphInput) error {
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return InvalidMutationError{Err: errors.New("graph name is required")}
	}
	// Guard against path traversal
	cleaned := filepath.Clean(name)
	if strings.HasPrefix(cleaned, "..") {
		return InvalidMutationError{Err: errors.New("graph name is invalid")}
	}
	graphDir := filepath.Join(root.GraphsPath, filepath.FromSlash(cleaned))
	if err := os.MkdirAll(graphDir, 0o755); err != nil {
		return fmt.Errorf("create graph directory: %w", err)
	}
	return nil
}

// RenameGraph renames one graph, updating the graph and path of every document
// in it (including nested graphs) and rewriting inline-reference breadcrumbs.
// Document content lives in the store, so no markdown file is written; an
// on-disk graph directory is renamed only so image assets stay co-located with
// their documents.
func RenameGraph(root Root, currentName string, nextName string) error {
	currentName = strings.TrimSpace(currentName)
	nextName = strings.TrimSpace(nextName)
	if currentName == "" || nextName == "" {
		return InvalidMutationError{Err: errors.New("current and next graph names are required")}
	}

	currentClean := filepath.Clean(currentName)
	nextClean := filepath.Clean(nextName)
	if strings.HasPrefix(currentClean, "..") || strings.HasPrefix(nextClean, "..") {
		return InvalidMutationError{Err: errors.New("graph name is invalid")}
	}
	if currentClean == nextClean {
		return InvalidMutationError{Err: errors.New("graph name must change")}
	}

	currentDir := filepath.Join(root.GraphsPath, filepath.FromSlash(currentClean))
	nextDir := filepath.Join(root.GraphsPath, filepath.FromSlash(nextClean))

	documents, err := LoadDocuments(root.FlowPath)
	if err != nil {
		return err
	}

	breadcrumbRewrites := map[string]string{}
	pathRenames := map[string]string{}
	for _, item := range documents {
		graphPath, ok, err := markdown.GraphPathFromWorkspacePath(item.Path)
		if err != nil {
			return InvalidMutationError{Err: err}
		}
		if !ok {
			continue
		}
		renamedGraph, applies := renameGraphPath(graphPath, currentClean, nextClean)
		if !applies {
			continue
		}
		renamedPath, err := renameWorkspaceDocumentPath(item.Path, currentClean, nextClean)
		if err != nil {
			return err
		}
		pathRenames[item.Path] = renamedPath

		oldBreadcrumb, ok, err := referenceBreadcrumbForDocument(item.Path, item.Document)
		if err != nil {
			return err
		}
		if !ok {
			continue
		}
		newBreadcrumb := markdown.ReferenceBreadcrumb(renamedGraph, referenceTitleForDocument(item.Document))
		if oldBreadcrumb != newBreadcrumb {
			breadcrumbRewrites[oldBreadcrumb] = newBreadcrumb
		}
	}

	if len(pathRenames) == 0 {
		if err := verifyGraphDirectoryRename(currentDir, nextDir, nextName); err != nil {
			return err
		}
		return applyGraphDirectoryRename(currentDir, nextDir)
	}

	writesByPath := map[string]markdown.Document{}
	writeOrder := []string{}
	addWrite := func(pathValue string, document markdown.Document) {
		if _, exists := writesByPath[pathValue]; !exists {
			writeOrder = append(writeOrder, pathValue)
		}
		writesByPath[pathValue] = document
	}

	mutated := make([]markdown.WorkspaceDocument, 0, len(documents))
	for _, item := range documents {
		targetPath := item.Path
		targetDocument := item.Document
		if renamedPath, renamed := pathRenames[item.Path]; renamed {
			targetPath = renamedPath
			targetDocument = normalizeDocumentGraphForPath(targetPath, targetDocument)
		}
		rewritten, changed := rewriteWorkspaceDocumentInlineReferences(
			markdown.WorkspaceDocument{Path: targetPath, Document: targetDocument},
			breadcrumbRewrites,
		)
		if _, renamed := pathRenames[item.Path]; renamed || changed {
			addWrite(rewritten.Path, rewritten.Document)
		}
		mutated = append(mutated, rewritten)
	}

	if err := markdown.ValidateWorkspaceDocuments(mutated); err != nil {
		return InvalidMutationError{Err: fmt.Errorf("validate workspace content: %w", err)}
	}

	// The rename is only attempted when it can succeed on disk, so a taken name
	// is rejected before anything changes.
	if err := verifyGraphDirectoryRename(currentDir, nextDir, nextName); err != nil {
		return err
	}

	// Store rows are committed before the disk directory moves: the store is
	// canonical, so a crash between the two steps leaves the export tree stale
	// (which the next export rewrites) instead of leaving store rows that point at
	// a directory that already moved. Reachability of the content never depends on
	// the on-disk layout.
	for _, pathValue := range writeOrder {
		// A graph rename always writes rows (paths change), so the result is
		// deliberately ignored rather than threaded into a skip.
		if _, err := persistDocument(root.FlowPath, pathValue, "", writesByPath[pathValue], "", false); err != nil {
			return err
		}
	}

	if err := applyGraphDirectoryRename(currentDir, nextDir); err != nil {
		return fmt.Errorf("rename graph directory (store rows are already updated; the export tree still uses %q): %w", currentName, err)
	}

	// Assets stored inside the graph directory moved with it, so their recorded
	// locations have to move too or a later document delete would look for them
	// at paths that no longer exist. This follows the successful on-disk move, so
	// a failed rename leaves the rows pointing at the files that are still there.
	attachmentMoves, err := graphRenameAttachmentMoves(root.FlowPath, currentClean, nextClean)
	if err != nil {
		return err
	}
	if err := repathDocumentAttachments(root.FlowPath, attachmentMoves); err != nil {
		return err
	}

	return rebuildIndex(root)
}

// verifyGraphDirectoryRename checks that an on-disk graph rename can proceed,
// rejecting a name that is already taken. It runs before any store write so a
// rename that cannot happen on disk does not change the store.
func verifyGraphDirectoryRename(currentDir string, nextDir string, nextName string) error {
	if _, err := os.Stat(currentDir); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			if _, nextErr := os.Stat(nextDir); nextErr == nil {
				return InvalidMutationError{Err: fmt.Errorf("graph %q already exists", nextName)}
			} else if !errors.Is(nextErr, os.ErrNotExist) {
				return fmt.Errorf("stat renamed graph directory: %w", nextErr)
			}
			return nil
		}
		return fmt.Errorf("stat graph directory: %w", err)
	}
	if _, err := os.Stat(nextDir); err == nil {
		return InvalidMutationError{Err: fmt.Errorf("graph %q already exists", nextName)}
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("stat renamed graph directory: %w", err)
	}
	return nil
}

// applyGraphDirectoryRename performs the on-disk rename. It is a no-op when the
// directory does not exist (the store is the source of truth for graph
// membership). The on-disk directory carries image assets and is also where an
// imported Markdown backup lives; moving it keeps assets co-located and the
// backup path consistent with the store columns.
func applyGraphDirectoryRename(currentDir string, nextDir string) error {
	if _, err := os.Stat(currentDir); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("stat graph directory: %w", err)
	}

	if err := os.MkdirAll(filepath.Dir(nextDir), 0o755); err != nil {
		return fmt.Errorf("create renamed graph parent directory: %w", err)
	}
	if err := os.Rename(currentDir, nextDir); err != nil {
		return fmt.Errorf("rename graph directory: %w", err)
	}
	return nil
}

// ensureGraphDirectory makes sure a graph path has an on-disk directory,
// including every parent segment. Empty graphs are represented by these
// directories in the derived graph projection, so a graph stays visible when
// its last document or subgraph is removed. Document content stays in the
// canonical store; this only keeps graph membership from vanishing.
func ensureGraphDirectory(root Root, graphPath string) error {
	graphPath = strings.Trim(strings.TrimSpace(filepath.ToSlash(graphPath)), "/")
	if graphPath == "" || graphPath == "." {
		return nil
	}
	cleaned := filepath.Clean(filepath.FromSlash(graphPath))
	if cleaned == "." || strings.HasPrefix(cleaned, "..") {
		return InvalidMutationError{Err: errors.New("graph name is invalid")}
	}
	if err := os.MkdirAll(filepath.Join(root.GraphsPath, cleaned), 0o755); err != nil {
		return fmt.Errorf("create graph directory: %w", err)
	}
	return nil
}

// ensureParentGraphDirectory keeps the parent of a graph that is about to be
// removed. Deleting a subgraph must not make its parent disappear when the
// parent had no other content.
func ensureParentGraphDirectory(root Root, graphPath string) error {
	slashPath := filepath.ToSlash(graphPath)
	if index := strings.LastIndex(slashPath, "/"); index > 0 {
		return ensureGraphDirectory(root, slashPath[:index])
	}
	return nil
}

// DeleteGraph deletes every document in a graph (including nested graphs),
// stripping dangling references from survivors. On-disk graph directories are
// removed for assets and empty graphs, while the parent graph is kept.
func DeleteGraph(root Root, name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return InvalidMutationError{Err: errors.New("graph name is required")}
	}
	cleaned := filepath.Clean(name)
	if strings.HasPrefix(cleaned, "..") {
		return InvalidMutationError{Err: errors.New("graph name is invalid")}
	}
	graphDir := filepath.Join(root.GraphsPath, filepath.FromSlash(cleaned))

	documents, err := LoadDocuments(root.FlowPath)
	if err != nil {
		return err
	}

	inGraph := func(graphPath string) bool {
		return graphPath == cleaned || strings.HasPrefix(graphPath, cleaned+"/")
	}

	doomedPaths := []string{}
	doomedIDs := map[string]struct{}{}
	remaining := make([]markdown.WorkspaceDocument, 0, len(documents))
	for _, item := range documents {
		graphPath, ok, err := markdown.GraphPathFromWorkspacePath(item.Path)
		if err != nil {
			return InvalidMutationError{Err: err}
		}
		if ok && inGraph(graphPath) {
			doomedPaths = append(doomedPaths, item.Path)
			if id := documentIDForCleanup(item.Document); id != "" {
				doomedIDs[id] = struct{}{}
			}
			continue
		}
		remaining = append(remaining, item)
	}

	if len(doomedPaths) == 0 {
		if _, err := os.Stat(graphDir); err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return DocumentNotFoundError{Selector: name}
			}
			return fmt.Errorf("stat graph directory: %w", err)
		}
		if err := ensureParentGraphDirectory(root, cleaned); err != nil {
			return err
		}
		if err := os.RemoveAll(graphDir); err != nil {
			return fmt.Errorf("delete graph directory: %w", err)
		}
		return rebuildIndex(root)
	}

	normalizedRemaining := make([]markdown.WorkspaceDocument, 0, len(remaining))
	for _, item := range remaining {
		normalized, err := markdown.NormalizeWorkspaceDocument(item)
		if err != nil {
			return InvalidMutationError{Err: err}
		}
		normalizedRemaining = append(normalizedRemaining, normalized)
	}
	referenceIndex, err := markdown.BuildReferenceIndex(normalizedRemaining)
	if err != nil {
		return InvalidMutationError{Err: err}
	}

	updated := make([]markdown.WorkspaceDocument, 0, len(remaining))
	changedWrites := map[string]markdown.Document{}
	for _, item := range remaining {
		next, changed := stripDeletedReferences(item, normalizedRemaining, referenceIndex, doomedIDs)
		updated = append(updated, next)
		if changed {
			changedWrites[next.Path] = next.Document
		}
	}
	if err := markdown.ValidateWorkspaceDocuments(updated); err != nil {
		return InvalidMutationError{Err: fmt.Errorf("validate workspace content: %w", err)}
	}

	// The reference stripping and the deletions are one store transaction, so a
	// graph delete is all-or-nothing.
	if err := deleteStoreDocuments(root.FlowPath, doomedPaths, name, changedWrites); err != nil {
		return err
	}
	if err := ensureParentGraphDirectory(root, cleaned); err != nil {
		return err
	}
	// The store is canonical (with append-on-save revisions), so removing the
	// on-disk directory only drops the import backup and never the content.
	if err := os.RemoveAll(graphDir); err != nil {
		return fmt.Errorf("delete graph directory: %w", err)
	}
	return rebuildIndex(root)
}

// GraphExists reports whether a graph path exists. Graph membership is a store
// column, so the graph exists when a stored document lives in it (or in a
// nested graph), or when it is an ancestor of a stored document's graph. An
// on-disk directory also counts so an empty graph created only as a directory
// stays discoverable.
func GraphExists(root Root, graphPath string) bool {
	graphPath = strings.Trim(strings.TrimSpace(graphPath), "/")
	if graphPath == "" {
		return false
	}

	graphDir := filepath.Join(root.GraphsPath, filepath.FromSlash(graphPath))
	if info, err := os.Stat(graphDir); err == nil && info.IsDir() {
		return true
	}

	documents, err := LoadDocuments(root.FlowPath)
	if err != nil {
		return false
	}
	for _, item := range documents {
		graph := strings.Trim(item.Document.Graph(), "/")
		if graph == graphPath || strings.HasPrefix(graph, graphPath+"/") {
			return true
		}
	}

	return false
}

// rebuildIndex refreshes the derived index projections from the canonical
// store. The store is the source of truth; the index is a derived cache.
func rebuildIndex(root Root) error {
	if err := os.MkdirAll(root.FlowPath, 0o755); err != nil {
		return fmt.Errorf("create workspace metadata directory: %w", err)
	}

	return core.RebuildIndex(core.RebuildIndexRequest{IndexPath: root.IndexPath, FlowPath: root.FlowPath})
}

// rebuildIndexIfChanged refreshes the derived index only when the mutation
// actually wrote to the store.
//
// The index is derived purely from store rows, so a mutation whose every store
// write was a no-op cannot change any projection. Skipping the rebuild there is
// not an approximation: it is the same index the rebuild would have produced,
// minus a full decode of every document and a full rewrite of the index file —
// which is what made an unchanged save (an autosave that had nothing to write, a
// CLI update repeating the stored values, a retried request) as expensive as a
// real one.
//
// A missing index is still rebuilt, so a save can never be the reason the
// derived cache is absent; the skip only applies to an index that already
// matches the unchanged store.
func rebuildIndexIfChanged(root Root, changed bool) error {
	if !changed {
		if _, err := os.Stat(root.IndexPath); err == nil {
			return nil
		} else if !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("stat derived index: %w", err)
		}
	}

	return rebuildIndex(root)
}

// refreshIndexAfterUpdate refreshes the derived index after an update that wrote
// `written` to the store for the document selected by documentID, while
// sideEffectWriteCount other documents were written by the same mutation.
//
//   - Nothing written: no projection can differ, so an existing index is left
//     alone (a missing one is still built, so a save never leaves it absent).
//   - Only this document written: the in-place refresh, which replaces that
//     document's rows instead of re-decoding and rewriting the whole projection.
//     It declines — and the full rebuild runs — when the change is outside its
//     scope (a new, renamed, moved, retitled, or previously unparseable document)
//     or when it fails, so the index is never less fresh than a rebuild leaves it.
//   - Other documents written too (reference rewrites after a move or rename):
//     the full rebuild, because more than one document's rows changed.
func refreshIndexAfterUpdate(root Root, documentID string, sideEffectWriteCount int, written bool) error {
	if !written {
		return rebuildIndexIfChanged(root, false)
	}
	if sideEffectWriteCount > 0 {
		return rebuildIndex(root)
	}

	handled, refreshErr := core.RefreshIndexDocument(core.RefreshIndexDocumentRequest{
		IndexPath:  root.IndexPath,
		FlowPath:   root.FlowPath,
		DocumentID: documentID,
	})
	if handled && refreshErr == nil {
		return nil
	}

	// The rebuild is authoritative and correct for both a decline and a failed
	// refresh. A failed refresh is reported alongside a failed rebuild so it is
	// never lost, but it never fails a save on its own: the index is an optional
	// optimization here, not the thing being saved.
	if err := rebuildIndex(root); err != nil {
		if refreshErr != nil {
			return fmt.Errorf("rebuild derived index after a failed in-place refresh (%v): %w", refreshErr, err)
		}
		return err
	}
	return nil
}

// stripDeletedReferences removes hard links and inline references to any of the
// deleted ids from one surviving document, reporting whether it changed.
func stripDeletedReferences(item markdown.WorkspaceDocument, normalizedDocuments []markdown.WorkspaceDocument, referenceIndex *markdown.ReferenceIndex, deletedIDs map[string]struct{}) (markdown.WorkspaceDocument, bool) {
	current := item
	changed := false
	for id := range deletedIDs {
		if updated, ok := removeReferenceFromWorkspaceDocument(current, id); ok {
			current = updated
			changed = true
		}
	}
	for id := range deletedIDs {
		if stripped, ok := stripInlineReferencesTo(current, normalizedDocuments, referenceIndex, id); ok {
			current.Document = stripped
			changed = true
		}
	}
	return current, changed
}

// CreateDocument writes a new canonical document and rebuilds the index.
func CreateDocument(root Root, input CreateDocumentInput) (markdown.WorkspaceDocument, error) {
	if strings.TrimSpace(input.Blocks) != "" {
		body, err := core.MarkdownFromBlockJSON(input.Blocks)
		if err != nil {
			return markdown.WorkspaceDocument{}, err
		}
		input.Body = body
	}

	relativePath, document, err := buildCreateWorkspaceDocument(input)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}
	document = normalizeDocumentGraphForPath(relativePath, document)

	if err := validateWorkspaceMutation(root.FlowPath, "", relativePath, document, false); err != nil {
		return markdown.WorkspaceDocument{}, err
	}

	if graphPath, ok, err := markdown.GraphPathFromWorkspacePath(relativePath); err != nil {
		return markdown.WorkspaceDocument{}, InvalidMutationError{Err: err}
	} else if ok {
		if err := ensureGraphDirectory(root, graphPath); err != nil {
			return markdown.WorkspaceDocument{}, err
		}
	}

	if _, err := persistDocument(root.FlowPath, relativePath, "", document, input.Blocks, true); err != nil {
		return markdown.WorkspaceDocument{}, err
	}

	if err := rebuildIndex(root); err != nil {
		return markdown.WorkspaceDocument{}, err
	}

	return markdown.WorkspaceDocument{Path: relativePath, Document: document}, nil
}

// HomeUpdateInput describes a canonical home document update.
type HomeUpdateInput struct {
	Title       string
	Description string
	Body        string
	// Blocks, when non-empty, is Editor.js block JSON stored verbatim as the
	// home body; Body is then derived from it for validation only.
	Blocks string
	// BaseUpdatedAt is the updatedAt the caller read before making this change,
	// so a stale home copy (an editor left open across another writer's commit)
	// is rejected instead of silently reverting it. Empty declares no
	// precondition.
	BaseUpdatedAt string
	// BaseRevision is the exact revision the caller read before making this
	// change. Zero declares no revision precondition.
	BaseRevision int64
}

// SaveHomeDocument upserts the canonical home document in the store and
// refreshes the derived index. Home is a workspace singleton.
func SaveHomeDocument(root Root, input HomeUpdateInput) (markdown.WorkspaceDocument, error) {
	if strings.TrimSpace(input.Blocks) != "" {
		body, err := core.MarkdownFromBlockJSON(input.Blocks)
		if err != nil {
			return markdown.WorkspaceDocument{}, err
		}
		input.Body = body
	}

	relativePath := filepath.ToSlash(filepath.Join(DataDirName, HomeFileName))
	home := markdown.HomeDocument{
		Metadata: markdown.CommonFields{
			ID:          "home",
			Type:        markdown.HomeType,
			Title:       input.Title,
			Description: input.Description,
		},
		Body: input.Body,
	}

	baseUpdatedAt, err := parseDeclaredBase(input.BaseUpdatedAt)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}
	written, err := persistDocumentWithBase(root.FlowPath, relativePath, "home", home, input.Blocks, false, baseUpdatedAt, input.BaseRevision)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}
	if err := rebuildIndexIfChanged(root, written); err != nil {
		return markdown.WorkspaceDocument{}, err
	}

	return markdown.WorkspaceDocument{Path: relativePath, Document: home}, nil
}

// UpdateDocumentByPath updates an existing document selected by canonical relative path.
func UpdateDocumentByPath(root Root, pathValue string, patch DocumentPatch) (markdown.WorkspaceDocument, error) {
	_, relativePath, err := resolveDocumentFilePath(root.FlowPath, pathValue)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}

	document, err := readStoreDocument(root.FlowPath, relativePath, pathValue)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}
	previousID := document.ID()

	// A caller that declares the snapshot it edited gets its write rejected if
	// another writer has committed since, instead of reverting that commit. The
	// declaration is resolved before any work so a malformed timestamp fails
	// fast and nothing is written.
	baseUpdatedAt, err := declaredBaseUpdatedAt(patch.BaseUpdatedAt)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}
	baseRevision, err := declaredBaseRevision(patch.BaseRevision)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}

	// An editor save sends block JSON; derive the markdown body from it so
	// validation and reference rewrites still apply, then persist the blocks
	// verbatim so the content never round-trips back through markdown.
	blocksOverride := ""
	if patch.Blocks != nil {
		body, err := core.MarkdownFromBlockJSON(*patch.Blocks)
		if err != nil {
			return markdown.WorkspaceDocument{}, err
		}
		patch.Body = &body
		blocksOverride = *patch.Blocks
	}

	updatedDocument, err := applyDocumentPatch(document, patch)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}

	// Home is a workspace singleton with no graph: it keeps its canonical
	// `data/home.md` location, so the graph-path derivation (which requires a
	// `data/content/<graph>/<file>.md` path) does not apply, and a request to
	// move or rename it is rejected rather than silently ignored.
	targetRelativePath := relativePath
	if _, isHome := updatedDocument.(markdown.HomeDocument); isHome {
		if patch.Graph != nil || patch.FileName != nil {
			return markdown.WorkspaceDocument{}, InvalidMutationError{Err: errors.New("the home document cannot be renamed or moved into a graph")}
		}
	} else {
		targetRelativePath, err = targetDocumentPathWithPatch(relativePath, updatedDocument, patch)
		if err != nil {
			return markdown.WorkspaceDocument{}, err
		}
	}
	updatedDocument = normalizeDocumentGraphForPath(targetRelativePath, updatedDocument)

	movedAcrossGraphs := documentGraph(document) != documentGraph(updatedDocument)
	if movedAcrossGraphs && len(documentLinks(updatedDocument)) > 0 {
		return markdown.WorkspaceDocument{}, InvalidMutationError{Err: errors.New("cannot move a node with outgoing links to another graph")}
	}
	if movedAcrossGraphs {
		// Keep both graphs visible: the source graph must not disappear when its
		// last node moves out, and the target graph must exist before the node
		// lands in it.
		if err := ensureGraphDirectory(root, documentGraph(document)); err != nil {
			return markdown.WorkspaceDocument{}, err
		}
		if err := ensureGraphDirectory(root, documentGraph(updatedDocument)); err != nil {
			return markdown.WorkspaceDocument{}, err
		}
	}

	// When the document is moving to a different directory, move any image
	// assets referenced in the body alongside it so they stay co-located. The
	// moves are then reflected in the store's attachment reference map.
	assetMoves := map[string]string{}
	if targetRelativePath != relativePath {
		var moveErr error
		updatedDocument, assetMoves, moveErr = moveDocumentImageAssets(root.FlowPath, updatedDocument, relativePath, targetRelativePath)
		if moveErr != nil {
			return markdown.WorkspaceDocument{}, moveErr
		}
	}

	sideEffectWrites, err := planDocumentUpdateSideEffectWrites(root.FlowPath, relativePath, targetRelativePath, document, updatedDocument, movedAcrossGraphs)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}
	if len(sideEffectWrites) == 0 {
		if err := validateWorkspaceMutation(root.FlowPath, relativePath, targetRelativePath, updatedDocument, false); err != nil {
			return markdown.WorkspaceDocument{}, err
		}
	}

	failIfExists := targetRelativePath != relativePath
	written, err := persistDocumentWithBase(root.FlowPath, targetRelativePath, previousID, updatedDocument, blocksOverride, failIfExists, baseUpdatedAt, baseRevision)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}
	if err := repathDocumentAttachments(root.FlowPath, assetMoves); err != nil {
		return markdown.WorkspaceDocument{}, err
	}
	for _, pathValue := range sortedDocumentPaths(sideEffectWrites) {
		sideEffectWritten, err := persistDocument(root.FlowPath, pathValue, "", sideEffectWrites[pathValue], "", false)
		if err != nil {
			return markdown.WorkspaceDocument{}, err
		}
		written = written || sideEffectWritten
	}

	if err := refreshIndexAfterUpdate(root, updatedDocument.ID(), len(sideEffectWrites), written); err != nil {
		return markdown.WorkspaceDocument{}, err
	}

	return markdown.WorkspaceDocument{Path: targetRelativePath, Document: updatedDocument}, nil
}

// UpdateDocumentByID updates an existing document selected by document ID.
func UpdateDocumentByID(root Root, documentID string, patch DocumentPatch) (markdown.WorkspaceDocument, error) {
	relativePath, err := documentPathByID(root.FlowPath, documentID)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}

	return UpdateDocumentByPath(root, relativePath, patch)
}

// documentPathByID resolves a document id to its canonical `.flow`-relative
// path from the store row itself.
//
// The id-to-path mapping lives in the `documents` table, so resolving it is an
// indexed primary-key read. Decoding every document to find one of them was the
// cost of the id-based update path that every editor save takes, and it bought
// nothing: the path is a stored column, not a derived value.
func documentPathByID(flowPath string, documentID string) (string, error) {
	trimmedID := strings.TrimSpace(documentID)
	if trimmedID == "" {
		return "", InvalidMutationError{Err: errors.New("document id must not be empty")}
	}

	database, err := openFlowStore(flowPath)
	if err != nil {
		return "", err
	}
	defer func() { _ = database.Close() }()

	record, found, err := findStoreRecordByID(database, trimmedID)
	if err != nil {
		return "", err
	}
	if !found {
		return "", DocumentNotFoundError{Selector: trimmedID}
	}

	return workspacePathFromStorePath(record.Path), nil
}

// DeleteDocumentByPath deletes an existing document selected by canonical relative path.
// Deletion is blocked when another document references it inline; use
// ForceDeleteDocumentByPath to strip those references and delete anyway.
func DeleteDocumentByPath(root Root, pathValue string) (string, error) {
	relativePath, _, err := deleteDocumentByPath(root, pathValue, false)
	return relativePath, err
}

// ForceDeleteDocumentByPath deletes the document at pathValue even when other
// documents reference it inline, stripping the dangling [[...]] references
// from referencers first. It returns the deleted path and the workspace-relative
// paths of every document whose body was modified by the strip.
func ForceDeleteDocumentByPath(root Root, pathValue string) (string, []string, error) {
	return deleteDocumentByPath(root, pathValue, true)
}

func deleteDocumentByPath(root Root, pathValue string, force bool) (string, []string, error) {
	_, relativePath, err := resolveDocumentFilePath(root.FlowPath, pathValue)
	if err != nil {
		return "", nil, err
	}

	workspaceDocuments, err := LoadDocuments(root.FlowPath)
	if err != nil {
		return "", nil, err
	}

	targetDocument, ok := findWorkspaceDocumentByPath(workspaceDocuments, relativePath)
	if !ok {
		return "", nil, DocumentNotFoundError{Selector: pathValue}
	}

	cleanupWrites := map[string]markdown.Document{}
	deletionTargets, strippedReferencers, err := prepareDeletionDocuments(relativePath, targetDocument.Document, workspaceDocuments, force)
	if err != nil {
		return "", nil, err
	}
	for _, item := range deletionTargets {
		if item.Path == relativePath {
			continue
		}

		cleanupWrites[item.Path] = item.Document
	}

	// Keep the document's graph directory so deleting its last node leaves the
	// graph (and every parent graph) in place.
	if graphPath, graphOK, graphErr := markdown.GraphPathFromWorkspacePath(relativePath); graphErr != nil {
		return "", nil, InvalidMutationError{Err: graphErr}
	} else if graphOK {
		if ensureErr := ensureGraphDirectory(root, graphPath); ensureErr != nil {
			return "", nil, ensureErr
		}
	}

	// Stripping the referencers and deleting the document are one store
	// transaction, so a failure cannot leave a referencer stripped while the
	// document it pointed at survives.
	if err := deleteStoreDocuments(root.FlowPath, []string{relativePath}, pathValue, cleanupWrites); err != nil {
		return "", nil, err
	}

	if err := rebuildIndex(root); err != nil {
		return "", nil, err
	}

	return relativePath, strippedReferencers, nil
}

// DeleteDocumentByID deletes an existing document selected by document ID.
// Deletion is blocked when another document references it inline; use
// ForceDeleteDocumentByID to strip those references and delete anyway.
func DeleteDocumentByID(root Root, documentID string) (string, error) {
	relativePath, _, err := deleteDocumentByID(root, documentID, false)
	return relativePath, err
}

// ForceDeleteDocumentByID deletes the document with the given ID even when
// other documents reference it inline, stripping the dangling [[...]]
// references from referencers first. It returns the deleted path and the
// workspace-relative paths of every document whose body was modified.
func ForceDeleteDocumentByID(root Root, documentID string) (string, []string, error) {
	return deleteDocumentByID(root, documentID, true)
}

func deleteDocumentByID(root Root, documentID string, force bool) (string, []string, error) {
	workspaceDocument, err := findDocumentByID(root.FlowPath, documentID)
	if err != nil {
		return "", nil, err
	}

	return deleteDocumentByPath(root, workspaceDocument.Path, force)
}

func documentBody(doc markdown.Document) string {
	return doc.BodyContent()
}

// MergeDocumentsInput describes a merge of multiple documents into the first.
type MergeDocumentsInput struct {
	// DocumentIDs is the ordered list of document IDs to merge.
	// The first ID is the merge target; remaining documents are appended then deleted.
	DocumentIDs []string
}

// MergeDocuments merges the body of each document (in order) into the first document, then deletes the rest.
func MergeDocuments(root Root, input MergeDocumentsInput) (markdown.WorkspaceDocument, error) {
	if len(input.DocumentIDs) < 2 {
		return markdown.WorkspaceDocument{}, InvalidMutationError{Err: errors.New("merge requires at least 2 document IDs")}
	}

	// Resolve each document by ID with a single scan to avoid O(n) filesystem walks.
	allDocuments, err := LoadDocuments(root.FlowPath)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}
	docsByID := make(map[string]markdown.WorkspaceDocument, len(allDocuments))
	for _, item := range allDocuments {
		docsByID[documentID(item.Document)] = item
	}
	docs := make([]markdown.WorkspaceDocument, 0, len(input.DocumentIDs))
	for _, id := range input.DocumentIDs {
		trimmed := strings.TrimSpace(id)
		if trimmed == "" {
			return markdown.WorkspaceDocument{}, InvalidMutationError{Err: fmt.Errorf("document id must not be empty")}
		}
		doc, ok := docsByID[trimmed]
		if !ok {
			return markdown.WorkspaceDocument{}, DocumentNotFoundError{Selector: trimmed}
		}
		docs = append(docs, doc)
	}

	targetID := documentID(docs[0].Document)
	if strings.TrimSpace(targetID) == "" {
		return markdown.WorkspaceDocument{}, InvalidMutationError{Err: errors.New("merge target document id is required")}
	}

	mergedAwayIDs := make(map[string]struct{}, len(docs)-1)
	for _, doc := range docs[1:] {
		docID := documentID(doc.Document)
		if strings.TrimSpace(docID) == "" {
			return markdown.WorkspaceDocument{}, InvalidMutationError{Err: errors.New("merged document id is required")}
		}
		mergedAwayIDs[docID] = struct{}{}
	}

	// Build merged body: target body + separator + bodies of the rest.
	targetBody := documentBody(docs[0].Document)
	for _, doc := range docs[1:] {
		appendBody := documentBody(doc.Document)
		if appendBody == "" {
			continue
		}
		if targetBody != "" {
			targetBody += "\n\n---\n\n"
		}
		targetBody += appendBody
	}

	// Preserve and merge outgoing links from all merged documents into the target.
	mergedTargetLinks := make([]markdown.NodeLink, 0, len(documentLinks(docs[0].Document)))
	seenTargetLinks := make(map[string]int)
	for _, link := range documentLinks(docs[0].Document) {
		if strings.TrimSpace(link.Node) == "" || link.Node == targetID {
			continue
		}
		if _, mergedAway := mergedAwayIDs[link.Node]; mergedAway {
			continue
		}
		if _, exists := seenTargetLinks[link.Node]; exists {
			continue
		}
		seenTargetLinks[link.Node] = len(mergedTargetLinks)
		mergedTargetLinks = append(mergedTargetLinks, markdown.NodeLink{
			Node:          link.Node,
			Context:       link.Context,
			Relationships: slices.Clone(link.Relationships),
		})
	}

	for _, doc := range docs[1:] {
		for _, link := range documentLinks(doc.Document) {
			if strings.TrimSpace(link.Node) == "" || link.Node == targetID {
				continue
			}
			if _, mergedAway := mergedAwayIDs[link.Node]; mergedAway {
				continue
			}
			if existingIndex, exists := seenTargetLinks[link.Node]; exists {
				existing := mergedTargetLinks[existingIndex]
				if strings.TrimSpace(existing.Context) == "" && strings.TrimSpace(link.Context) != "" {
					existing.Context = link.Context
				}
				if len(existing.Relationships) == 0 && len(link.Relationships) > 0 {
					existing.Relationships = slices.Clone(link.Relationships)
				}
				mergedTargetLinks[existingIndex] = existing
				continue
			}

			seenTargetLinks[link.Node] = len(mergedTargetLinks)
			mergedTargetLinks = append(mergedTargetLinks, markdown.NodeLink{
				Node:          link.Node,
				Context:       link.Context,
				Relationships: slices.Clone(link.Relationships),
			})
		}
	}

	// Update the first document with the merged body.
	merged, err := UpdateDocumentByPath(root, docs[0].Path, DocumentPatch{Body: &targetBody, Links: &mergedTargetLinks})
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}

	// Retarget incoming links that pointed at removed documents so they now point to the target.
	allDocuments, err = LoadDocuments(root.FlowPath)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}

	for _, workspaceDocument := range allDocuments {
		docID := documentID(workspaceDocument.Document)
		if strings.TrimSpace(docID) == "" || docID == targetID {
			continue
		}
		if _, removed := mergedAwayIDs[docID]; removed {
			continue
		}

		currentLinks := documentLinks(workspaceDocument.Document)
		if len(currentLinks) == 0 {
			continue
		}

		nextLinks := make([]markdown.NodeLink, 0, len(currentLinks))
		seenNodes := make(map[string]int)
		changed := false

		for _, link := range currentLinks {
			if strings.TrimSpace(link.Node) == "" || link.Node == docID {
				changed = true
				continue
			}

			nextNode := link.Node
			if _, removed := mergedAwayIDs[link.Node]; removed {
				nextNode = targetID
				changed = true
			}

			if existingIndex, exists := seenNodes[nextNode]; exists {
				existing := nextLinks[existingIndex]
				if strings.TrimSpace(existing.Context) == "" && strings.TrimSpace(link.Context) != "" {
					existing.Context = link.Context
					nextLinks[existingIndex] = existing
					changed = true
				}
				if len(existing.Relationships) == 0 && len(link.Relationships) > 0 {
					existing.Relationships = slices.Clone(link.Relationships)
					nextLinks[existingIndex] = existing
					changed = true
				}
				continue
			}

			seenNodes[nextNode] = len(nextLinks)
			nextLinks = append(nextLinks, markdown.NodeLink{
				Node:          nextNode,
				Context:       link.Context,
				Relationships: slices.Clone(link.Relationships),
			})
		}

		if !changed {
			continue
		}

		if _, err := UpdateDocumentByPath(root, workspaceDocument.Path, DocumentPatch{Links: &nextLinks}); err != nil {
			return markdown.WorkspaceDocument{}, err
		}
	}

	// Delete the rest. The merged body still links the images of the documents
	// being merged away, so their attachment references move to the target
	// instead of the files being deleted with their former owner.
	for _, doc := range docs[1:] {
		if err := reassignDocumentAttachments(root.FlowPath, documentID(doc.Document), targetID); err != nil {
			return markdown.WorkspaceDocument{}, fmt.Errorf("reassign merged document attachments: %w", err)
		}
		if err := deleteStoreDocumentByPath(root.FlowPath, doc.Path, doc.Path); err != nil {
			return markdown.WorkspaceDocument{}, fmt.Errorf("delete merged document: %w", err)
		}
	}

	if err := rebuildIndex(root); err != nil {
		return markdown.WorkspaceDocument{}, err
	}

	return merged, nil
}

func documentID(doc markdown.Document) string {
	return doc.ID()
}

// documentLinks returns a copy of the links list for any document type.
func documentLinks(doc markdown.Document) []markdown.NodeLink {
	return cloneLinks(doc.Links())
}

// AddLink appends a NodeLink{Node: toID, Context: context, Relationships: relationships} to the source
// document's links list. It is a no-op when the link already exists.
func AddLink(root Root, fromID, toID, context string, relationships []string) error {
	fromID = strings.TrimSpace(fromID)
	toID = strings.TrimSpace(toID)
	if fromID == "" || toID == "" {
		return InvalidMutationError{Err: errors.New("link source and target IDs are required")}
	}
	if fromID == toID {
		return InvalidMutationError{Err: errors.New("link source and target must be different documents")}
	}

	// Single scan to validate both endpoints and locate the source document.
	allDocuments, err := LoadDocuments(root.FlowPath)
	if err != nil {
		return err
	}
	docsByID := make(map[string]markdown.WorkspaceDocument, len(allDocuments))
	for _, item := range allDocuments {
		docsByID[documentID(item.Document)] = item
	}
	if _, ok := docsByID[toID]; !ok {
		return DocumentNotFoundError{Selector: toID}
	}
	sourceDoc, ok := docsByID[fromID]
	if !ok {
		return DocumentNotFoundError{Selector: fromID}
	}

	currentLinks := documentLinks(sourceDoc.Document)
	for _, link := range currentLinks {
		if link.Node == toID {
			return nil // already exists
		}
	}

	newLinks := append(currentLinks, markdown.NodeLink{
		Node:          toID,
		Context:       strings.TrimSpace(context),
		Relationships: slices.Clone(relationships),
	})
	_, err = UpdateDocumentByPath(root, sourceDoc.Path, DocumentPatch{Links: &newLinks})
	return err
}

// RemoveLink removes the link to toID from the source document's links
// list. It is a no-op when the link does not exist.
func RemoveLink(root Root, fromID, toID string) error {
	fromID = strings.TrimSpace(fromID)
	toID = strings.TrimSpace(toID)
	if fromID == "" || toID == "" {
		return InvalidMutationError{Err: errors.New("link source and target IDs are required")}
	}

	sourceDoc, err := findDocumentByID(root.FlowPath, fromID)
	if err != nil {
		return err
	}

	currentLinks := documentLinks(sourceDoc.Document)
	newLinks := removeNodeLink(currentLinks, toID)
	if len(newLinks) == len(currentLinks) {
		return nil // nothing to remove
	}

	_, err = UpdateDocumentByPath(root, sourceDoc.Path, DocumentPatch{Links: &newLinks})
	return err
}

// UpdateLinkContext sets the context and relationship tags on an existing link
// from fromID to toID. An error is returned when the link does not exist.
func UpdateLinkContext(root Root, fromID, toID, context string, relationships []string) error {
	fromID = strings.TrimSpace(fromID)
	toID = strings.TrimSpace(toID)
	if fromID == "" || toID == "" {
		return InvalidMutationError{Err: errors.New("link source and target IDs are required")}
	}

	sourceDoc, err := findDocumentByID(root.FlowPath, fromID)
	if err != nil {
		return err
	}

	currentLinks := documentLinks(sourceDoc.Document)
	found := false
	newLinks := make([]markdown.NodeLink, len(currentLinks))
	for i, link := range currentLinks {
		if link.Node == toID {
			newLinks[i] = markdown.NodeLink{
				Node:          link.Node,
				Context:       strings.TrimSpace(context),
				Relationships: slices.Clone(relationships),
			}
			found = true
		} else {
			newLinks[i] = link
		}
	}
	if !found {
		return InvalidMutationError{Err: fmt.Errorf("link from %q to %q not found", fromID, toID)}
	}

	_, err = UpdateDocumentByPath(root, sourceDoc.Path, DocumentPatch{Links: &newLinks})
	return err
}

func buildCreateWorkspaceDocument(input CreateDocumentInput) (string, markdown.Document, error) {
	if input.Type != markdown.NoteType && input.Type != markdown.TaskType && input.Type != markdown.CommandType {
		return "", nil, InvalidMutationError{Err: fmt.Errorf("unsupported document type %q", input.Type)}
	}

	if input.FileName == "" || input.ID == "" || input.Graph == "" {
		return "", nil, InvalidMutationError{Err: fmt.Errorf("document create requires fileName, id, and graph")}
	}

	if input.Type == markdown.CommandType && (input.Name == "" || input.Run == "") {
		return "", nil, InvalidMutationError{Err: fmt.Errorf("command document create requires name and run")}
	}

	relativePath, err := markdown.RelativeGraphDocumentPath(input.Graph, ensureMarkdownFileName(input.FileName))
	if err != nil {
		return "", nil, InvalidMutationError{Err: err}
	}

	document := buildCreateDocument(input)
	return filepath.ToSlash(relativePath), document, nil
}

func buildCreateDocument(input CreateDocumentInput) markdown.Document {
	common := markdown.CommonFields{
		ID:          input.ID,
		Type:        input.Type,
		Graph:       input.Graph,
		Title:       input.Title,
		Description: input.Description,
		Tags:        slices.Clone(input.Tags),
		CreatedAt:   input.CreatedAt,
		UpdatedAt:   input.UpdatedAt,
	}

	switch input.Type {
	case markdown.NoteType:
		return markdown.NoteDocument{
			Metadata: markdown.NoteMetadata{
				CommonFields: common,
				Links:        cloneLinks(input.Links),
			},
			Body: input.Body,
		}
	case markdown.TaskType:
		return markdown.TaskDocument{
			Metadata: markdown.TaskMetadata{
				CommonFields: common,
				Status:       markdown.NormalizeTaskStatus(input.Status),
				Start:        strings.TrimSpace(input.Start),
				Due:          strings.TrimSpace(input.Due),
				Links:        cloneLinks(input.Links),
			},
			Body: input.Body,
		}
	default:
		return markdown.CommandDocument{
			Metadata: markdown.CommandMetadata{
				CommonFields: common,
				Name:         input.Name,
				Links:        cloneLinks(input.Links),
				Env:          markdown.CloneMap(input.Env),
				Run:          input.Run,
			},
			Body: input.Body,
		}
	}
}

func applyDocumentPatch(document markdown.Document, patch DocumentPatch) (markdown.Document, error) {
	if patch.isEmpty() {
		return nil, InvalidMutationError{Err: fmt.Errorf("document update requires at least one field to change")}
	}

	switch value := document.(type) {
	case markdown.NoteDocument:
		patchCommonFields(&value.Metadata.CommonFields, patch)
		if patch.Links != nil {
			value.Metadata.Links = cloneLinks(*patch.Links)
		}
		if patch.Body != nil {
			value.Body = *patch.Body
		}
		return value, nil
	case markdown.TaskDocument:
		patchCommonFields(&value.Metadata.CommonFields, patch)
		if patch.Status != nil {
			value.Metadata.Status = markdown.NormalizeTaskStatus(*patch.Status)
		}
		if patch.Start != nil {
			value.Metadata.Start = strings.TrimSpace(*patch.Start)
		}
		if patch.Due != nil {
			value.Metadata.Due = strings.TrimSpace(*patch.Due)
		}
		if patch.Session != nil {
			value.Metadata.Session = *patch.Session
		}
		if patch.SessionAt != nil {
			value.Metadata.SessionAt = *patch.SessionAt
		}
		if patch.Links != nil {
			value.Metadata.Links = cloneLinks(*patch.Links)
		}
		if patch.Body != nil {
			value.Body = *patch.Body
		}
		return value, nil
	case markdown.CommandDocument:
		patchCommonFields(&value.Metadata.CommonFields, patch)
		if patch.Name != nil {
			value.Metadata.Name = *patch.Name
		}
		if patch.Links != nil {
			value.Metadata.Links = cloneLinks(*patch.Links)
		}
		if patch.Env != nil {
			value.Metadata.Env = markdown.CloneMap(*patch.Env)
		}
		if patch.Run != nil {
			value.Metadata.Run = *patch.Run
		}
		if patch.Body != nil {
			value.Body = *patch.Body
		}
		return value, nil
	case markdown.HomeDocument:
		// Home is a workspace singleton, so it only takes the common fields and
		// the body — never a graph, links, or type-specific metadata. Before the
		// store became canonical home was a plain file edited directly, so this
		// case was unreachable and the CLI could not maintain the workspace
		// manual at all.
		patchCommonFields(&value.Metadata, patch)
		if patch.Body != nil {
			value.Body = *patch.Body
		}
		return value, nil
	default:
		if document == nil {
			return nil, InvalidMutationError{Err: errors.New("unsupported document type")}
		}
		return nil, InvalidMutationError{Err: fmt.Errorf("unsupported document type %q", document.Kind())}
	}
}

func (patch DocumentPatch) isEmpty() bool {
	return patch.ID == nil && patch.Graph == nil && patch.FileName == nil && patch.Title == nil && patch.Description == nil && patch.Tags == nil && patch.CreatedAt == nil && patch.UpdatedAt == nil && patch.BaseRevision == nil && patch.Body == nil && patch.Blocks == nil && patch.Status == nil && patch.Start == nil && patch.Due == nil && patch.Session == nil && patch.SessionAt == nil && patch.Links == nil && patch.Name == nil && patch.Env == nil && patch.Run == nil && patch.Color == nil
}

func patchCommonFields(fields *markdown.CommonFields, patch DocumentPatch) {
	if patch.ID != nil {
		fields.ID = *patch.ID
	}
	if patch.Graph != nil {
		fields.Graph = *patch.Graph
	}
	if patch.Title != nil {
		fields.Title = *patch.Title
	}
	if patch.Description != nil {
		fields.Description = *patch.Description
	}
	if patch.CreatedAt != nil {
		fields.CreatedAt = *patch.CreatedAt
	}
	if patch.UpdatedAt != nil {
		fields.UpdatedAt = *patch.UpdatedAt
	}
	if patch.Tags != nil {
		fields.Tags = slices.Clone(*patch.Tags)
	}
	if patch.Color != nil {
		fields.Color = *patch.Color
	}
}

func resolveDocumentFilePath(flowPath string, pathValue string) (string, string, error) {
	cleaned := filepath.Clean(pathValue)
	flowPrefix := DirName + string(os.PathSeparator)
	if cleaned == DirName {
		return "", "", InvalidMutationError{Err: fmt.Errorf("document path must point to a Markdown file inside %s", DirName)}
	}
	cleaned = strings.TrimPrefix(cleaned, flowPrefix)

	absolutePath := cleaned
	if !filepath.IsAbs(absolutePath) {
		absolutePath = filepath.Join(flowPath, cleaned)
	}

	absolutePath, err := filepath.Abs(absolutePath)
	if err != nil {
		return "", "", fmt.Errorf("resolve document path: %w", err)
	}

	flowRoot, err := filepath.Abs(flowPath)
	if err != nil {
		return "", "", fmt.Errorf("resolve workspace flow path: %w", err)
	}

	relativePath, err := filepath.Rel(flowRoot, absolutePath)
	if err != nil {
		return "", "", fmt.Errorf("resolve relative document path: %w", err)
	}

	if relativePath == "." || relativePath == ".." || strings.HasPrefix(relativePath, ".."+string(os.PathSeparator)) {
		return "", "", InvalidMutationError{Err: fmt.Errorf("document path must stay inside %s", DirName)}
	}

	return absolutePath, filepath.ToSlash(relativePath), nil
}

func validateWorkspaceMutation(flowPath string, currentRelativePath string, targetRelativePath string, document markdown.Document, deleting bool) error {
	workspaceDocuments, err := LoadDocuments(flowPath)
	if err != nil {
		return err
	}

	return validateWorkspaceMutationDocuments(currentRelativePath, targetRelativePath, document, deleting, workspaceDocuments)
}

func validateWorkspaceMutationDocuments(currentRelativePath string, targetRelativePath string, document markdown.Document, deleting bool, workspaceDocuments []markdown.WorkspaceDocument) error {

	targets := make([]markdown.WorkspaceDocument, 0, len(workspaceDocuments)+1)
	replaced := false
	for _, item := range workspaceDocuments {
		if item.Path != currentRelativePath {
			targets = append(targets, item)
			continue
		}

		replaced = true
		if !deleting {
			targets = append(targets, markdown.WorkspaceDocument{Path: targetRelativePath, Document: document})
		}
	}

	if !deleting && !replaced {
		targets = append(targets, markdown.WorkspaceDocument{Path: targetRelativePath, Document: document})
	}

	if err := markdown.ValidateWorkspaceDocuments(targets); err != nil {
		return InvalidMutationError{Err: fmt.Errorf("validate workspace content: %w", err)}
	}

	return nil
}

// documentIDForCleanup extracts the canonical ID from any supported document type.
// Returns an empty string for unsupported types so callers can skip cleanup safely.
func documentIDForCleanup(document markdown.Document) string {
	return document.ID()
}

func prepareDeletionDocuments(relativePath string, document markdown.Document, workspaceDocuments []markdown.WorkspaceDocument, force bool) ([]markdown.WorkspaceDocument, []string, error) {
	targets := make([]markdown.WorkspaceDocument, 0, len(workspaceDocuments))

	deletedID := documentIDForCleanup(document)

	if deletedID != "" && !force {
		if referencers, err := findInlineReferenceSources(workspaceDocuments, relativePath, deletedID); err != nil {
			return nil, nil, InvalidMutationError{Err: err}
		} else if len(referencers) > 0 {
			return nil, nil, InvalidMutationError{Err: fmt.Errorf("cannot delete node %q: it is referenced by %s; remove or update the inline reference before deleting", deletedID, strings.Join(referencers, ", "))}
		}
	}

	// In force mode, normalize the document set once so reference resolution
	// uses path-derived graphs, exactly matching findInlineReferenceSources.
	// This keeps the set of flagged references and the set of stripped
	// references identical even when frontmatter graphs are stale.
	var normalizedDocuments []markdown.WorkspaceDocument
	var referenceIndex *markdown.ReferenceIndex
	if force && deletedID != "" {
		normalizedDocuments = make([]markdown.WorkspaceDocument, 0, len(workspaceDocuments))
		for _, item := range workspaceDocuments {
			normalizedItem, err := markdown.NormalizeWorkspaceDocument(item)
			if err != nil {
				return nil, nil, InvalidMutationError{Err: err}
			}
			normalizedDocuments = append(normalizedDocuments, normalizedItem)
		}
		var err error
		referenceIndex, err = markdown.BuildReferenceIndex(normalizedDocuments)
		if err != nil {
			return nil, nil, InvalidMutationError{Err: err}
		}
	}

	var strippedReferencers []string
	for _, item := range workspaceDocuments {
		if item.Path == relativePath {
			continue
		}
		if deletedID != "" {
			item, _ = removeReferenceFromWorkspaceDocument(item, deletedID)
			if force {
				var changed bool
				item.Document, changed = stripInlineReferencesTo(item, normalizedDocuments, referenceIndex, deletedID)
				if changed {
					strippedReferencers = append(strippedReferencers, item.Path)
				}
			}
		}
		targets = append(targets, item)
	}

	if err := markdown.ValidateWorkspaceDocuments(targets); err != nil {
		return nil, nil, InvalidMutationError{Err: fmt.Errorf("validate workspace content: %w", err)}
	}

	return targets, strippedReferencers, nil
}

// stripInlineReferencesTo removes inline references in item's body that resolve
// to deletedID, reporting whether the body changed. Only note/task/command
// documents carry references that validation checks (mirroring
// findInlineReferenceSources), so other kinds are left untouched.
// normalizedDocuments must be the normalized workspace set (the same one the
// blocker uses) so the stripped token set matches exactly.
func stripInlineReferencesTo(item markdown.WorkspaceDocument, normalizedDocuments []markdown.WorkspaceDocument, referenceIndex *markdown.ReferenceIndex, deletedID string) (markdown.Document, bool) {
	switch item.Document.(type) {
	case markdown.NoteDocument, markdown.TaskDocument, markdown.CommandDocument:
	default:
		return item.Document, false
	}

	// Use the normalized source graph (path-derived) for resolution, mirroring
	// findInlineReferenceSources.
	sourceGraph := ""
	for _, normalizedItem := range normalizedDocuments {
		if normalizedItem.Path == item.Path {
			sourceGraph = documentGraph(normalizedItem.Document)
			break
		}
	}

	body := documentBody(item.Document)
	stripped := referenceIndex.RemoveInlineReferencesTo(body, sourceGraph, deletedID)
	if stripped == body {
		return item.Document, false
	}
	return setDocumentBody(item.Document, stripped), true
}

// findInlineReferenceSources returns human-readable labels of documents whose
// body contains an inline reference ([[...]]) that resolves to targetID. Hard
// links are not considered here: they are removed automatically by the deletion
// cleanup, so they never block a delete. Inline references are prose inside a
// body and cannot be rewritten safely, so they must be reported so the caller
// can block the deletion with an actionable message.
func findInlineReferenceSources(workspaceDocuments []markdown.WorkspaceDocument, deletedPath string, targetID string) ([]string, error) {
	// Normalize once so reference resolution uses path-derived graphs, matching
	// ValidateWorkspaceDocuments behavior.
	normalizedDocuments := make([]markdown.WorkspaceDocument, 0, len(workspaceDocuments))
	for _, item := range workspaceDocuments {
		normalizedItem, err := markdown.NormalizeWorkspaceDocument(item)
		if err != nil {
			return nil, err
		}
		normalizedDocuments = append(normalizedDocuments, normalizedItem)
	}

	referenceIndex, err := markdown.BuildReferenceIndex(normalizedDocuments)
	if err != nil {
		return nil, err
	}

	var referencers []string
	for _, item := range normalizedDocuments {
		if item.Path == deletedPath {
			continue
		}

		// Only note/task/command documents carry references that validation
		// checks (mirror linkTargets). HomeDocument and other kinds are never
		// validated for references, so they must not block a delete.
		switch item.Document.(type) {
		case markdown.NoteDocument, markdown.TaskDocument, markdown.CommandDocument:
		default:
			continue
		}

		body := documentBody(item.Document)
		rawTargets := markdown.InlineReferenceIDs(body)
		if len(rawTargets) == 0 {
			continue
		}

		sourceGraph := documentGraph(item.Document)
		for _, rawTarget := range rawTargets {
			resolved, ok := referenceIndex.ResolveTarget(rawTarget, sourceGraph)
			if ok && resolved.ID == targetID {
				referencers = append(referencers, describeReferencer(item))
				break
			}
		}
	}

	return referencers, nil
}

// describeReferencer renders a human-friendly label for a document that blocks
// a delete: "Title" (path) when a title is available, otherwise just the path.
func describeReferencer(item markdown.WorkspaceDocument) string {
	title := strings.TrimSpace(item.Document.Title())
	if title == "" {
		return item.Path
	}
	return fmt.Sprintf("%q (%s)", title, item.Path)
}
func removeReferenceFromWorkspaceDocument(item markdown.WorkspaceDocument, referenceID string) (markdown.WorkspaceDocument, bool) {
	d := item.Document
	origLinks := d.Links()
	nextLinks := removeNodeLink(origLinks, referenceID)
	if len(nextLinks) == len(origLinks) {
		return item, false
	}
	updated := setDocumentLinks(d, nextLinks)
	return markdown.WorkspaceDocument{Path: item.Path, Document: updated}, true
}

func removeString(values []string, target string) []string {
	if len(values) == 0 {
		return nil
	}

	filtered := make([]string, 0, len(values))
	for _, value := range values {
		if value != target {
			filtered = append(filtered, value)
		}
	}

	if len(filtered) == 0 {
		return nil
	}

	return filtered
}

func findWorkspaceDocumentByPath(documents []markdown.WorkspaceDocument, relativePath string) (markdown.WorkspaceDocument, bool) {
	for _, item := range documents {
		if item.Path == relativePath {
			return item, true
		}
	}

	return markdown.WorkspaceDocument{}, false
}

func findDocumentByID(flowPath string, documentID string) (markdown.WorkspaceDocument, error) {
	trimmedID := strings.TrimSpace(documentID)
	if trimmedID == "" {
		return markdown.WorkspaceDocument{}, InvalidMutationError{Err: fmt.Errorf("document id must not be empty")}
	}

	workspaceDocuments, err := LoadDocuments(flowPath)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}

	for _, item := range workspaceDocuments {
		if documentIDFor(item.Document) == trimmedID {
			return item, nil
		}
	}

	return markdown.WorkspaceDocument{}, DocumentNotFoundError{Selector: trimmedID}
}

func documentIDFor(document markdown.Document) string {
	return document.ID()
}

func ensureMarkdownFileName(value string) string {
	if strings.HasSuffix(value, ".md") {
		return value
	}

	return value + ".md"
}

func targetDocumentPath(currentRelativePath string, document markdown.Document) (string, error) {
	graphPath := documentGraph(document)
	fileName := filepath.Base(filepath.FromSlash(currentRelativePath))
	if fileName == "." || fileName == string(filepath.Separator) || fileName == "" {
		return "", InvalidMutationError{Err: fmt.Errorf("document path must point to a Markdown file inside %s", DirName)}
	}

	relativePath, err := markdown.RelativeGraphDocumentPath(graphPath, fileName)
	if err != nil {
		return "", InvalidMutationError{Err: err}
	}

	return filepath.ToSlash(relativePath), nil
}

func targetDocumentPathWithPatch(currentRelativePath string, document markdown.Document, patch DocumentPatch) (string, error) {
	graphPath, ok, err := markdown.GraphPathFromWorkspacePath(currentRelativePath)
	if err != nil {
		return "", InvalidMutationError{Err: err}
	}
	if !ok {
		return "", InvalidMutationError{Err: fmt.Errorf("document path must point to a graph-backed Markdown file")}
	}
	if patch.Graph != nil {
		graphPath = strings.TrimSpace(*patch.Graph)
	}
	fileName := filepath.Base(filepath.FromSlash(currentRelativePath))
	if patch.FileName != nil {
		trimmed := strings.TrimSpace(*patch.FileName)
		if trimmed == "" {
			return "", InvalidMutationError{Err: fmt.Errorf("file name must not be empty")}
		}
		fileName = ensureMarkdownFileName(trimmed)
	}
	if fileName == "." || fileName == string(filepath.Separator) || fileName == "" {
		return "", InvalidMutationError{Err: fmt.Errorf("document path must point to a Markdown file inside %s", DirName)}
	}

	relativePath, err := markdown.RelativeGraphDocumentPath(graphPath, fileName)
	if err != nil {
		return "", InvalidMutationError{Err: err}
	}

	return filepath.ToSlash(relativePath), nil
}

func normalizeDocumentGraphForPath(relativePath string, document markdown.Document) markdown.Document {
	normalized, err := markdown.NormalizeWorkspaceDocument(markdown.WorkspaceDocument{Path: relativePath, Document: document})
	if err != nil {
		return document
	}

	return normalized.Document
}

func documentGraph(doc markdown.Document) string {
	return doc.Graph()
}

func planDocumentReferenceRewriteWrites(flowPath string, currentRelativePath string, targetRelativePath string, currentDocument markdown.Document, targetDocument markdown.Document) (map[string]markdown.Document, error) {
	oldBreadcrumb, newBreadcrumb, shouldRewrite, err := documentBreadcrumbRewrite(currentRelativePath, currentDocument, targetRelativePath, targetDocument)
	if err != nil || !shouldRewrite {
		return nil, err
	}

	workspaceDocuments, err := LoadDocuments(flowPath)
	if err != nil {
		return nil, err
	}

	rewriteMap := map[string]string{oldBreadcrumb: newBreadcrumb}
	mutatedDocuments := make([]markdown.WorkspaceDocument, 0, len(workspaceDocuments))
	writes := map[string]markdown.Document{}
	for _, item := range workspaceDocuments {
		if item.Path == currentRelativePath {
			mutatedDocuments = append(mutatedDocuments, markdown.WorkspaceDocument{Path: targetRelativePath, Document: targetDocument})
			continue
		}

		rewrittenItem, changed := rewriteWorkspaceDocumentInlineReferences(item, rewriteMap)
		mutatedDocuments = append(mutatedDocuments, rewrittenItem)
		if changed {
			writes[rewrittenItem.Path] = rewrittenItem.Document
		}
	}

	if err := markdown.ValidateWorkspaceDocuments(mutatedDocuments); err != nil {
		return nil, InvalidMutationError{Err: fmt.Errorf("validate workspace content: %w", err)}
	}

	return writes, nil
}

func planDocumentUpdateSideEffectWrites(flowPath string, currentRelativePath string, targetRelativePath string, currentDocument markdown.Document, targetDocument markdown.Document, removeIncomingLinks bool) (map[string]markdown.Document, error) {
	oldBreadcrumb, newBreadcrumb, shouldRewriteBreadcrumbs, err := documentBreadcrumbRewrite(currentRelativePath, currentDocument, targetRelativePath, targetDocument)
	if err != nil {
		return nil, err
	}
	if !shouldRewriteBreadcrumbs && !removeIncomingLinks {
		return nil, nil
	}

	workspaceDocuments, err := LoadDocuments(flowPath)
	if err != nil {
		return nil, err
	}

	rewriteMap := map[string]string{}
	if shouldRewriteBreadcrumbs {
		rewriteMap[oldBreadcrumb] = newBreadcrumb
	}
	movedDocumentID := ""
	if removeIncomingLinks {
		movedDocumentID = documentIDForCleanup(currentDocument)
	}

	mutatedDocuments := make([]markdown.WorkspaceDocument, 0, len(workspaceDocuments))
	writes := map[string]markdown.Document{}
	for _, item := range workspaceDocuments {
		if item.Path == currentRelativePath {
			mutatedDocuments = append(mutatedDocuments, markdown.WorkspaceDocument{Path: targetRelativePath, Document: targetDocument})
			continue
		}

		changed := false
		if movedDocumentID != "" {
			var cleaned bool
			item, cleaned = removeReferenceFromWorkspaceDocument(item, movedDocumentID)
			changed = changed || cleaned
		}
		if len(rewriteMap) > 0 {
			var rewritten bool
			item, rewritten = rewriteWorkspaceDocumentInlineReferences(item, rewriteMap)
			changed = changed || rewritten
		}

		mutatedDocuments = append(mutatedDocuments, item)
		if changed {
			writes[item.Path] = item.Document
		}
	}

	if err := markdown.ValidateWorkspaceDocuments(mutatedDocuments); err != nil {
		return nil, InvalidMutationError{Err: fmt.Errorf("validate workspace content: %w", err)}
	}
	if len(writes) == 0 {
		return nil, nil
	}

	return writes, nil
}

func planGraphReferenceRewriteWrites(flowPath string, currentGraph string, nextGraph string) (map[string]markdown.Document, error) {
	workspaceDocuments, err := LoadDocuments(flowPath)
	if err != nil {
		return nil, err
	}

	breadcrumbRewrites := map[string]string{}
	pathRenames := map[string]string{}
	for _, item := range workspaceDocuments {
		graphPath, ok, err := markdown.GraphPathFromWorkspacePath(item.Path)
		if err != nil {
			return nil, InvalidMutationError{Err: err}
		}
		if !ok {
			continue
		}

		renamedGraph, applies := renameGraphPath(graphPath, currentGraph, nextGraph)
		if !applies {
			continue
		}

		renamedPath, err := renameWorkspaceDocumentPath(item.Path, currentGraph, nextGraph)
		if err != nil {
			return nil, err
		}
		pathRenames[item.Path] = renamedPath

		oldBreadcrumb, ok, err := referenceBreadcrumbForDocument(item.Path, item.Document)
		if err != nil {
			return nil, err
		}
		if !ok {
			continue
		}

		newBreadcrumb := markdown.ReferenceBreadcrumb(renamedGraph, referenceTitleForDocument(item.Document))
		if oldBreadcrumb != newBreadcrumb {
			breadcrumbRewrites[oldBreadcrumb] = newBreadcrumb
		}
	}

	if len(pathRenames) == 0 {
		return nil, nil
	}

	mutatedDocuments := make([]markdown.WorkspaceDocument, 0, len(workspaceDocuments))
	writes := map[string]markdown.Document{}
	for _, item := range workspaceDocuments {
		targetPath := item.Path
		targetDocument := item.Document
		if renamedPath, ok := pathRenames[item.Path]; ok {
			targetPath = renamedPath
			targetDocument = normalizeDocumentGraphForPath(targetPath, targetDocument)
		}

		rewrittenItem, changed := rewriteWorkspaceDocumentInlineReferences(markdown.WorkspaceDocument{Path: targetPath, Document: targetDocument}, breadcrumbRewrites)
		mutatedDocuments = append(mutatedDocuments, rewrittenItem)
		if changed {
			writes[targetPath] = rewrittenItem.Document
		}
	}

	if err := markdown.ValidateWorkspaceDocuments(mutatedDocuments); err != nil {
		return nil, InvalidMutationError{Err: fmt.Errorf("validate workspace content: %w", err)}
	}

	return writes, nil
}

func documentBreadcrumbRewrite(currentRelativePath string, currentDocument markdown.Document, targetRelativePath string, targetDocument markdown.Document) (string, string, bool, error) {
	oldBreadcrumb, oldOK, err := referenceBreadcrumbForDocument(currentRelativePath, currentDocument)
	if err != nil {
		return "", "", false, err
	}
	newBreadcrumb, newOK, err := referenceBreadcrumbForDocument(targetRelativePath, targetDocument)
	if err != nil {
		return "", "", false, err
	}
	if !oldOK || !newOK || oldBreadcrumb == "" || newBreadcrumb == "" || oldBreadcrumb == newBreadcrumb {
		return "", "", false, nil
	}

	return oldBreadcrumb, newBreadcrumb, true, nil
}

func referenceBreadcrumbForDocument(pathValue string, document markdown.Document) (string, bool, error) {
	normalizedItem, err := markdown.NormalizeWorkspaceDocument(markdown.WorkspaceDocument{Path: pathValue, Document: document})
	if err != nil {
		return "", false, InvalidMutationError{Err: err}
	}

	graphPath := documentGraph(normalizedItem.Document)
	title := referenceTitleForDocument(normalizedItem.Document)
	if graphPath == "" || title == "" {
		return "", false, nil
	}

	return markdown.ReferenceBreadcrumb(graphPath, title), true, nil
}

func referenceTitleForDocument(document markdown.Document) string {
	if document.Kind() == markdown.HomeType {
		return ""
	}
	title := strings.TrimSpace(document.Title())
	if title != "" {
		return title
	}
	return strings.TrimSpace(document.ID())
}

func rewriteWorkspaceDocumentInlineReferences(item markdown.WorkspaceDocument, rewriteMap map[string]string) (markdown.WorkspaceDocument, bool) {
	if len(rewriteMap) == 0 {
		return item, false
	}

	origBody := documentBody(item.Document)
	rewrittenBody := markdown.RewriteInlineReferenceTargets(origBody, rewriteMap)
	if rewrittenBody == origBody {
		return item, false
	}

	item.Document = setDocumentBody(item.Document, rewrittenBody)
	return item, true
}

func renameGraphPath(graphPath string, currentGraph string, nextGraph string) (string, bool) {
	if graphPath == currentGraph {
		return nextGraph, true
	}

	prefix := currentGraph + "/"
	if strings.HasPrefix(graphPath, prefix) {
		return nextGraph + strings.TrimPrefix(graphPath, currentGraph), true
	}

	return "", false
}

func renameWorkspaceDocumentPath(pathValue string, currentGraph string, nextGraph string) (string, error) {
	graphPath, ok, err := markdown.GraphPathFromWorkspacePath(pathValue)
	if err != nil {
		return "", InvalidMutationError{Err: err}
	}
	if !ok {
		return pathValue, nil
	}

	renamedGraph, applies := renameGraphPath(graphPath, currentGraph, nextGraph)
	if !applies {
		return pathValue, nil
	}

	fileName := filepath.Base(filepath.FromSlash(pathValue))
	renamedPath, err := markdown.RelativeGraphDocumentPath(renamedGraph, fileName)
	if err != nil {
		return "", InvalidMutationError{Err: err}
	}

	return filepath.ToSlash(renamedPath), nil
}

func sortedDocumentPaths(documents map[string]markdown.Document) []string {
	paths := make([]string, 0, len(documents))
	for pathValue := range documents {
		paths = append(paths, pathValue)
	}
	sort.Strings(paths)
	return paths
}

// moveDocumentImageAssets scans a document body for image file references that
// live in the same directory as the document, moves each referenced file to the
// target directory, and returns the document with updated image URLs.
// moveDocumentImageAssets moves the image assets referenced by a document's body
// into the document's new directory. It returns the updated document and the
// old→new `.flow`-relative paths of every asset it moved, so callers can keep the
// store's attachment reference map pointing at real files.
func moveDocumentImageAssets(flowPath string, document markdown.Document, currentRelativePath string, targetRelativePath string) (markdown.Document, map[string]string, error) {
	currentRelDir := filepath.ToSlash(filepath.Dir(currentRelativePath))
	targetRelDir := filepath.ToSlash(filepath.Dir(targetRelativePath))
	if currentRelDir == targetRelDir {
		return document, nil, nil
	}

	body := documentBody(document)
	if body == "" {
		return document, nil, nil
	}

	// Asset bytes live in the store, so "moving" an asset beside a moved document
	// is purely a reference-map change: no file is touched, only the recorded
	// path (and the body URL that names it) changes.
	database, err := openFlowStore(flowPath)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = database.Close() }()

	// Collect old→new URL replacements by scanning for /api/files?path= references.
	replacements := map[string]string{}
	moves := map[string]string{}
	remaining := body
	for {
		start := strings.Index(remaining, "/api/files?path=")
		if start == -1 {
			break
		}

		// Extract until the next delimiter (space, tab, newline, double-quote,
		// single-quote, close-paren, close-bracket).
		searchStart := start + len("/api/files?path=")
		delim := strings.IndexAny(remaining[searchStart:], " \t\n\r\"')]")
		if delim == -1 {
			delim = len(remaining) - searchStart
		}

		fullMatch := remaining[start : searchStart+delim]
		encodedPath := remaining[searchStart : searchStart+delim]
		decodedPath, err := url.PathUnescape(encodedPath)
		if err != nil {
			remaining = remaining[searchStart+delim:]
			continue
		}

		assetRelPath := filepath.ToSlash(decodedPath)
		if !strings.HasPrefix(assetRelPath, currentRelDir+"/") {
			remaining = remaining[searchStart+delim:]
			continue
		}

		assetName := strings.TrimPrefix(assetRelPath, currentRelDir+"/")
		if assetName == "" || strings.Contains(assetName, "/") {
			remaining = remaining[searchStart+delim:]
			continue
		}

		newRelativePath, err := uniqueStoreAssetPath(database, targetRelDir, assetName)
		if err != nil {
			return nil, nil, err
		}

		newURL := "/api/files?path=" + url.PathEscape(newRelativePath)
		replacements[fullMatch] = newURL
		moves[assetRelPath] = newRelativePath

		remaining = remaining[searchStart+delim:]
	}

	if len(replacements) == 0 {
		return document, nil, nil
	}

	// Apply all replacements to the body.
	finalBody := body
	for oldRef, newRef := range replacements {
		finalBody = strings.Replace(finalBody, oldRef, newRef, 1)
	}

	return setDocumentBody(document, finalBody), moves, nil
}

func setDocumentBody(document markdown.Document, body string) markdown.Document {
	switch d := document.(type) {
	case markdown.NoteDocument:
		d.Body = body
		return d
	case markdown.TaskDocument:
		d.Body = body
		return d
	case markdown.CommandDocument:
		d.Body = body
		return d
	case markdown.HomeDocument:
		d.Body = body
		return d
	default:
		return document
	}
}

func setDocumentLinks(document markdown.Document, links []markdown.NodeLink) markdown.Document {
	switch d := document.(type) {
	case markdown.NoteDocument:
		d.Metadata.Links = links
		return d
	case markdown.TaskDocument:
		d.Metadata.Links = links
		return d
	case markdown.CommandDocument:
		d.Metadata.Links = links
		return d
	default:
		return document
	}
}

func cloneLinks(values []markdown.NodeLink) []markdown.NodeLink {
	if len(values) == 0 {
		return nil
	}
	cloned := make([]markdown.NodeLink, len(values))
	copy(cloned, values)
	return cloned
}

func removeNodeLink(values []markdown.NodeLink, nodeID string) []markdown.NodeLink {
	if len(values) == 0 {
		return nil
	}
	filtered := make([]markdown.NodeLink, 0, len(values))
	for _, link := range values {
		if link.Node != nodeID {
			filtered = append(filtered, link)
		}
	}
	if len(filtered) == 0 {
		return nil
	}
	return filtered
}
