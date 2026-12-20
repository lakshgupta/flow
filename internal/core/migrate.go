package core

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/lex/flow/internal/blockjson"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
)

// ImportRequest describes a markdown → store import.
type ImportRequest struct {
	// StorePath is the canonical database path (`.flow/flow.db`).
	StorePath string
	// DataPath is the markdown tree root (` `.flow/data`).
	DataPath string
	// BackupDir, when set, receives a timestamped copy of DataPath before the
	// import so the originals can be restored.
	BackupDir string
	// SkipInvalid makes the import skip documents that cannot be parsed instead
	// of failing the whole run. It is used by first-open bootstrap so one
	// malformed file cannot block an existing workspace from opening; explicit
	// `flow import` runs stay strict and leave it false.
	SkipInvalid bool
}

// ImportResult reports an import run.
type ImportResult struct {
	Imported   int
	BackupPath string
}

// ExportRequest describes a store → markdown export.
type ExportRequest struct {
	StorePath string
	// OutDir receives the markdown tree. It is replaced crash-safely: the tree is
	// written to a temporary sibling directory, the previous tree is moved aside
	// and restored if activation fails, and only deleted once the new tree is
	// live.
	OutDir string
}

// ExportResult reports an export run.
type ExportResult struct {
	Exported int
	// Attachments counts the inlined assets written alongside the documents.
	Attachments int
	OutDir      string
}

// BootstrapRequest describes the first-open migration of an existing workspace.
type BootstrapRequest struct {
	ImportRequest
}

// ImportWorkspace imports every markdown document under DataPath into the
// canonical store. Existing documents with the same id are updated.
func ImportWorkspace(request ImportRequest) (ImportResult, error) {
	if strings.TrimSpace(request.StorePath) == "" {
		return ImportResult{}, errors.New("core: store path must not be empty")
	}
	if strings.TrimSpace(request.DataPath) == "" {
		return ImportResult{}, errors.New("core: data path must not be empty")
	}

	backupPath, err := backupDataTree(request.DataPath, request.BackupDir)
	if err != nil {
		return ImportResult{}, err
	}

	// Every file is read and parsed before the store is opened, so a malformed or
	// unreadable document fails the run without having written anything. The
	// write itself is then a single store transaction (ImportDocuments), which
	// covers failures during the write phase too.
	records, err := readImportRecords(request)
	if err != nil {
		return ImportResult{}, err
	}

	database, err := store.Open(request.StorePath)
	if err != nil {
		return ImportResult{}, err
	}
	defer func() { _ = database.Close() }()

	imported, err := database.ImportDocuments(records)
	if err != nil {
		return ImportResult{}, fmt.Errorf("core: import documents: %w", err)
	}

	return ImportResult{Imported: imported, BackupPath: backupPath}, nil
}

// readImportRecords turns every markdown file under the data path into a store
// record, in a stable order, without touching the store. Strict runs abort on
// the first unreadable or malformed document; SkipInvalid runs keep what they
// can and only fail on unreadable files (an environment problem, not a
// malformed document).
func readImportRecords(request ImportRequest) ([]store.Document, error) {
	files, err := collectMarkdownFiles(request.DataPath)
	if err != nil {
		return nil, err
	}

	records := make([]store.Document, 0, len(files))
	for _, file := range files {
		relativePath, err := filepath.Rel(request.DataPath, file)
		if err != nil {
			return nil, fmt.Errorf("core: resolve relative path for %s: %w", file, err)
		}

		data, err := os.ReadFile(file)
		if err != nil {
			return nil, fmt.Errorf("core: read %s: %w", file, err)
		}

		document, err := markdown.ParseDocument(data)
		if err != nil {
			if !request.SkipInvalid {
				return nil, fmt.Errorf("core: parse %s: %w", file, err)
			}
			// A frontmatter-less `home.md` is still the canonical home document;
			// synthesize one so bringing a legacy workspace into the store does
			// not silently drop it. Any other malformed file is skipped.
			if !isHomeMarkdown(relativePath) {
				continue
			}
			document = markdown.HomeDocument{
				Metadata: markdown.CommonFields{ID: "home", Type: markdown.HomeType},
				Body:     string(data),
			}
		}

		record, err := storeDocumentFromMarkdown(filepath.ToSlash(relativePath), document)
		if err != nil {
			if request.SkipInvalid {
				continue
			}
			return nil, fmt.Errorf("core: convert %s: %w", file, err)
		}

		records = append(records, record)
	}

	return records, nil
}

// ImportBucket classifies one source markdown file against the store.
//
// Classification is content-based, never mtime-based: every file is parsed and
// converted to the store record shape, then compared with the row that carries
// the same id.
type ImportBucket string

const (
	// ImportBucketNew marks a file whose id is absent from the store: importing
	// it creates the document.
	ImportBucketNew ImportBucket = "new"
	// ImportBucketIdentical marks a file whose parsed content already matches
	// its row: importing changes nothing.
	ImportBucketIdentical ImportBucket = "identical"
	// ImportBucketStoreWins marks a file that differs from its row while the
	// store is canonical: the row stays and the file's copy is dropped into the
	// pre-import backup instead of the store.
	ImportBucketStoreWins ImportBucket = "store-wins"
	// ImportBucketFileWins marks a file that differs from its row while
	// PreferMarkdown is set: the file's content overwrites the row.
	ImportBucketFileWins ImportBucket = "file-wins"
	// ImportBucketUnparseable marks a file that cannot be proven stored — a read,
	// parse, or conversion failure. It is always kept on disk.
	ImportBucketUnparseable ImportBucket = "unparseable"
	// ImportBucketDuplicate marks a later file claiming an id an earlier source
	// file already claimed: the store holds one document per id, so both copies
	// are kept for a human to resolve.
	ImportBucketDuplicate ImportBucket = "duplicate"
)

// ClassifiedFile is one source file's classification against the store.
type ClassifiedFile struct {
	// AbsolutePath is the file's location on disk.
	AbsolutePath string
	// RelativePath is the slash-separated path relative to the data root.
	RelativePath string
	// ID is the document id the file claims; empty when it could not be parsed.
	ID string
	// Bucket is the classification outcome.
	Bucket ImportBucket
	// Record is the parsed store record for every parseable file.
	Record store.Document
	// Reason explains why the file must stay on disk (unparseable or duplicate).
	Reason string
}

// ImportClassification reports how every source file relates to the store.
type ImportClassification struct {
	Files       []ClassifiedFile
	New         int
	Identical   int
	StoreWins   int
	FileWins    int
	Unparseable int
	Duplicate   int
}

// Kept lists the files that stay on disk with the reason they were kept.
func (classification ImportClassification) Kept() []ClassifiedFile {
	kept := make([]ClassifiedFile, 0)
	for _, file := range classification.Files {
		if file.Bucket == ImportBucketUnparseable || file.Bucket == ImportBucketDuplicate {
			kept = append(kept, file)
		}
	}
	return kept
}

// ClassifyRequest describes a content-based classification pass.
type ClassifyRequest struct {
	// StorePath is the canonical database path.
	StorePath string
	// DataPath is the markdown tree root to classify.
	DataPath string
	// PreferMarkdown resolves a differing row in favour of the file
	// (ImportBucketFileWins) instead of the default store-wins.
	PreferMarkdown bool
}

// ClassifyImport parses every markdown file under DataPath and buckets it
// against the store without writing anything. Timestamps are excluded from the
// comparison: an import always preserves the row's CreatedAt and bumps
// UpdatedAt, so "identical" means the import would change nothing a reader can
// observe.
func ClassifyImport(request ClassifyRequest) (ImportClassification, error) {
	if strings.TrimSpace(request.StorePath) == "" {
		return ImportClassification{}, errors.New("core: store path must not be empty")
	}
	if strings.TrimSpace(request.DataPath) == "" {
		return ImportClassification{}, errors.New("core: data path must not be empty")
	}

	files, err := collectMarkdownFiles(request.DataPath)
	if err != nil {
		return ImportClassification{}, err
	}

	rows, err := loadDocumentsByID(request.StorePath)
	if err != nil {
		return ImportClassification{}, err
	}

	classification := ImportClassification{Files: make([]ClassifiedFile, 0, len(files))}
	claimed := make(map[string]string, len(files))
	for _, file := range files {
		relativePath, relErr := filepath.Rel(request.DataPath, file)
		if relErr != nil {
			return ImportClassification{}, fmt.Errorf("core: resolve relative path for %s: %w", file, relErr)
		}
		classified := ClassifiedFile{
			AbsolutePath: file,
			RelativePath: filepath.ToSlash(relativePath),
		}

		record, reason := parseImportRecord(request.DataPath, classified.RelativePath)
		if reason != "" {
			classified.Bucket = ImportBucketUnparseable
			classified.Reason = reason
			classification.Unparseable++
			classification.Files = append(classification.Files, classified)
			continue
		}
		classified.ID = record.ID
		classified.Record = record

		if first, duplicate := claimed[record.ID]; duplicate {
			classified.Bucket = ImportBucketDuplicate
			classified.Reason = fmt.Sprintf("id %q is already claimed by %s", record.ID, first)
			classification.Duplicate++
			classification.Files = append(classification.Files, classified)
			continue
		}
		claimed[record.ID] = classified.RelativePath

		row, exists := rows[record.ID]
		switch {
		case !exists:
			classified.Bucket = ImportBucketNew
			classification.New++
		case importRecordsEquivalent(row, record):
			classified.Bucket = ImportBucketIdentical
			classification.Identical++
		case request.PreferMarkdown:
			classified.Bucket = ImportBucketFileWins
			classification.FileWins++
		default:
			classified.Bucket = ImportBucketStoreWins
			classification.StoreWins++
		}
		classification.Files = append(classification.Files, classified)
	}

	return classification, nil
}

// AssetFile is one non-markdown file considered for inlining during a prune.
// Reason is set only when the file stayed on disk.
type AssetFile struct {
	// AbsolutePath is the file's location on disk.
	AbsolutePath string
	// StorePath is the `.flow`-relative path recorded for the attachment row —
	// the same form `/api/files?path=…` carries.
	StorePath string
	// Reason explains why the file was kept; empty when it was inlined.
	Reason string
}

// AssetBackfillRequest describes an on-disk asset inlining pass.
type AssetBackfillRequest struct {
	// StorePath is the canonical database path.
	StorePath string
	// DataPath is the data tree to scan for non-markdown files.
	DataPath string
	// DryRun reports what would be inlined without writing or deleting.
	DryRun bool
}

// AssetBackfillResult reports an asset inlining pass.
type AssetBackfillResult struct {
	// Inlined counts files whose bytes were proven present in the store (or, on
	// a dry run, would be).
	Inlined int
	// Deleted counts the files removed after verification.
	Deleted int
	// DirsRemoved counts directories that became empty and were pruned.
	DirsRemoved int
	// Kept lists the files that stayed on disk with the reason.
	Kept []AssetFile
}

// BackfillAssets inlines every non-markdown file under DataPath into the store's
// `attachments` table and, once a file's bytes are proven present, deletes it.
//
// Every asset byte lives in the store after this pass, so a purged workspace can
// drop `data/uploads/` and document-adjacent images without losing them: `GET
// /api/files` serves the inlined bytes. A file is only deleted after its row is
// read back and holds exactly the file's bytes; a file whose row already holds
// different bytes is kept and reported (the store is canonical), as is an
// unreadable file or a failed delete. Non-markdown files are otherwise never
// touched by the markdown prune.
func BackfillAssets(request AssetBackfillRequest) (AssetBackfillResult, error) {
	if strings.TrimSpace(request.StorePath) == "" {
		return AssetBackfillResult{}, errors.New("core: store path must not be empty")
	}
	if strings.TrimSpace(request.DataPath) == "" {
		return AssetBackfillResult{}, errors.New("core: data path must not be empty")
	}

	files, err := collectAssetFiles(request.DataPath)
	if err != nil {
		return AssetBackfillResult{}, err
	}
	result := AssetBackfillResult{Kept: make([]AssetFile, 0)}
	if len(files) == 0 {
		return result, nil
	}
	if request.DryRun {
		// A dry run reports the scope without opening (and therefore migrating)
		// the store or touching a single byte.
		result.Inlined = len(files)
		return result, nil
	}

	database, err := store.Open(request.StorePath)
	if err != nil {
		return AssetBackfillResult{}, err
	}
	defer func() { _ = database.Close() }()

	deletedFiles := make([]string, 0, len(files))
	for _, file := range files {
		relativePath, err := filepath.Rel(request.DataPath, file)
		if err != nil {
			result.Kept = append(result.Kept, AssetFile{AbsolutePath: file, Reason: fmt.Sprintf("resolve relative path: %v", err)})
			continue
		}
		asset := AssetFile{
			AbsolutePath: file,
			StorePath:    assetStorePath(filepath.ToSlash(relativePath)),
		}

		content, readErr := os.ReadFile(file)
		if readErr != nil {
			asset.Reason = fmt.Sprintf("read failed: %v", readErr)
			result.Kept = append(result.Kept, asset)
			continue
		}

		stored, getErr := database.GetAttachment(asset.StorePath)
		switch {
		case getErr == nil && stored.Content != nil:
			// Already inlined: the row must hold exactly these bytes, or the file
			// is a stale copy the store wins against.
			if !bytes.Equal(stored.Content, content) {
				asset.Reason = "the stored row already holds different bytes (store wins)"
				result.Kept = append(result.Kept, asset)
				continue
			}
		case getErr != nil && !errors.Is(getErr, store.ErrAttachmentNotFound):
			asset.Reason = fmt.Sprintf("read attachment row failed: %v", getErr)
			result.Kept = append(result.Kept, asset)
			continue
		default:
			// No row, or a legacy row without bytes: record the file's bytes,
			// preserving any document association the row already had.
			if _, err := database.RecordAttachment(store.Attachment{
				Path:       asset.StorePath,
				DocumentID: stored.DocumentID,
				Mime:       assetMime(asset.StorePath),
				Content:    content,
				Size:       int64(len(content)),
			}); err != nil {
				asset.Reason = fmt.Sprintf("record failed: %v", err)
				result.Kept = append(result.Kept, asset)
				continue
			}
		}

		// Read the bytes back before deleting anything: a file is only removed
		// once the store demonstrably holds exactly its content.
		verified, verifyErr := database.GetAttachment(asset.StorePath)
		if verifyErr != nil || verified.Content == nil || !bytes.Equal(verified.Content, content) {
			asset.Reason = "read-back verification failed"
			result.Kept = append(result.Kept, asset)
			continue
		}
		result.Inlined++

		if err := os.Remove(file); err != nil {
			asset.Reason = fmt.Sprintf("delete failed: %v", err)
			result.Kept = append(result.Kept, asset)
			continue
		}
		result.Deleted++
		deletedFiles = append(deletedFiles, file)
	}

	result.DirsRemoved = pruneEmptyDirs(request.DataPath, deletedFiles)
	return result, nil
}

// assetStorePath maps a data-relative file path to the `.flow`-relative path an
// attachment row records, which is the form `/api/files?path=…` carries (for
// example `content/notes/diagram.png` under `.flow/data` becomes
// `data/content/notes/diagram.png`). The `data` prefix is the canonical data
// directory name rather than the data path's basename, so the key does not
// depend on where a caller happens to point the import.
func assetStorePath(relativePath string) string {
	return filepath.ToSlash(filepath.Join(dataDirName, filepath.FromSlash(relativePath)))
}

// dataDirName is the canonical data directory under `.flow`; attachment rows
// record `.flow`-relative paths, so inlined assets are keyed `data/<relative>`.
const dataDirName = "data"

// assetMime reports the content type for a stored asset, defaulting to a binary
// type when the extension is unknown. It mirrors the workspace writer so an
// inlined file keeps the same `Content-Type` a served upload would have.
func assetMime(storePath string) string {
	if contentType := mime.TypeByExtension(strings.ToLower(filepath.Ext(storePath))); contentType != "" {
		return contentType
	}
	return "application/octet-stream"
}

// collectAssetFiles returns every non-markdown file under root, sorted, so an
// inlining pass is deterministic. Markdown documents are handled by the import
// path, so they are excluded here.
func collectAssetFiles(root string) ([]string, error) {
	info, err := os.Stat(root)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("core: inspect data path: %w", err)
	}
	if !info.IsDir() {
		return nil, nil
	}

	files := make([]string, 0)
	err = filepath.WalkDir(root, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			return nil
		}
		if strings.EqualFold(filepath.Ext(entry.Name()), ".md") {
			return nil
		}
		files = append(files, path)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("core: walk data path: %w", err)
	}
	sort.Strings(files)
	return files, nil
}

// PruneRequest describes a verified import-and-delete run.
type PruneRequest struct {
	// StorePath is the canonical database path.
	StorePath string
	// DataPath is the markdown tree to prune.
	DataPath string
	// BackupDir is mandatory: prune refuses to delete without a backup target.
	BackupDir string
	// PreferMarkdown forwards to classification (file-wins for conflicts).
	PreferMarkdown bool
	// DryRun classifies and reports without backing up, importing, or deleting.
	DryRun bool
}

// PruneResult reports a prune run.
type PruneResult struct {
	Classification ImportClassification
	BackupPath     string
	Imported       int
	Deleted        int
	DirsRemoved    int
	Kept           []ClassifiedFile
	// Assets reports the non-markdown inlining pass, so a purged workspace can
	// drop its `data/uploads/` and document-adjacent assets once their bytes
	// live in the store.
	Assets AssetBackfillResult
}

// PruneWorkspace runs the verified prune pipeline: classify every source file,
// back up the tree, import the missing ids in one transaction, re-verify that
// every id reads back, and only then delete the verified `.md` files and the
// empty directories they leave behind.
//
// Deletion is conditional on the backup and on read-back: a file whose id
// cannot be proven present stays on disk and is reported, which is what makes
// the run idempotent — an interrupted prune re-classifies the survivors as
// identical on the next pass. Non-markdown files are never touched.
func PruneWorkspace(request PruneRequest) (PruneResult, error) {
	if strings.TrimSpace(request.StorePath) == "" {
		return PruneResult{}, errors.New("core: store path must not be empty")
	}
	if strings.TrimSpace(request.DataPath) == "" {
		return PruneResult{}, errors.New("core: data path must not be empty")
	}
	if !request.DryRun && strings.TrimSpace(request.BackupDir) == "" {
		return PruneResult{}, errors.New("core: prune requires a backup directory; refusing to delete source files without one")
	}

	classification, err := ClassifyImport(ClassifyRequest{
		StorePath:      request.StorePath,
		DataPath:       request.DataPath,
		PreferMarkdown: request.PreferMarkdown,
	})
	if err != nil {
		return PruneResult{}, err
	}
	result := PruneResult{Classification: classification, Kept: classification.Kept()}
	if request.DryRun {
		// A dry run classifies and reports only: no backup, no writes, no
		// deletions — including no asset inlining.
		assets, err := BackfillAssets(AssetBackfillRequest{
			StorePath: request.StorePath,
			DataPath:  request.DataPath,
			DryRun:    true,
		})
		if err != nil {
			return PruneResult{}, err
		}
		result.Assets = assets
		return result, nil
	}

	backupPath, err := backupDataTree(request.DataPath, request.BackupDir)
	if err != nil {
		return PruneResult{}, err
	}
	if backupPath == "" {
		return PruneResult{}, errors.New("core: prune backup did not run; refusing to delete source files")
	}
	result.BackupPath = backupPath

	records := make([]store.Document, 0, classification.New+classification.FileWins)
	for _, file := range classification.Files {
		if file.Bucket == ImportBucketNew || file.Bucket == ImportBucketFileWins {
			records = append(records, file.Record)
		}
	}

	database, err := store.Open(request.StorePath)
	if err != nil {
		return PruneResult{}, err
	}
	defer func() { _ = database.Close() }()

	if len(records) > 0 {
		imported, err := database.ImportDocuments(records)
		if err != nil {
			return PruneResult{}, fmt.Errorf("core: import documents: %w", err)
		}
		result.Imported = imported
	}

	// Read every id back before deleting anything: a file is only removed once
	// the store demonstrably holds its document.
	verified := make(map[string]bool, len(classification.Files))
	keptByReason := map[string]string{}
	for _, file := range classification.Files {
		if file.Bucket == ImportBucketUnparseable || file.Bucket == ImportBucketDuplicate {
			continue
		}
		stored, err := database.GetDocument(file.ID)
		if err != nil {
			keptByReason[file.RelativePath] = fmt.Sprintf("read-back failed for id %q: %v", file.ID, err)
			continue
		}
		if file.Bucket == ImportBucketNew || file.Bucket == ImportBucketFileWins {
			if !jsonContentEqual(stored.BodyJSON, file.Record.BodyJSON) {
				keptByReason[file.RelativePath] = fmt.Sprintf("read-back body mismatch for id %q", file.ID)
				continue
			}
		}
		verified[file.RelativePath] = true
	}

	deletedFiles := make([]string, 0, result.Deleted)
	for _, file := range classification.Files {
		if !verified[file.RelativePath] {
			if reason, ok := keptByReason[file.RelativePath]; ok {
				kept := file
				kept.Reason = reason
				result.Kept = append(result.Kept, kept)
			}
			continue
		}
		if err := os.Remove(file.AbsolutePath); err != nil {
			kept := file
			kept.Reason = fmt.Sprintf("delete failed: %v", err)
			result.Kept = append(result.Kept, kept)
			continue
		}
		result.Deleted++
		deletedFiles = append(deletedFiles, file.AbsolutePath)
	}

	result.DirsRemoved = pruneEmptyDirs(request.DataPath, deletedFiles)

	// Markdown is now pruned, so inline the remaining assets and drop them too —
	// their bytes live in the store, which is what lets `data/` hold no content
	// at all.
	assets, err := BackfillAssets(AssetBackfillRequest{
		StorePath: request.StorePath,
		DataPath:  request.DataPath,
	})
	if err != nil {
		return PruneResult{}, err
	}
	result.Assets = assets
	result.DirsRemoved += assets.DirsRemoved

	return result, nil
}

// parseImportRecord reads and converts one source file. It returns an empty
// reason on success and a human-readable one when the file cannot be proven to
// map onto a store document. A frontmatter-less `home.md` is still the
// canonical home document and is synthesized rather than rejected.
func parseImportRecord(dataPath string, relativePath string) (store.Document, string) {
	data, err := os.ReadFile(filepath.Join(dataPath, filepath.FromSlash(relativePath)))
	if err != nil {
		return store.Document{}, fmt.Sprintf("read failed: %v", err)
	}

	document, err := markdown.ParseDocument(data)
	if err != nil {
		if !isHomeMarkdown(relativePath) {
			return store.Document{}, fmt.Sprintf("parse failed: %v", err)
		}
		document = markdown.HomeDocument{
			Metadata: markdown.CommonFields{ID: "home", Type: markdown.HomeType},
			Body:     string(data),
		}
	}

	record, err := storeDocumentFromMarkdown(relativePath, document)
	if err != nil {
		return store.Document{}, fmt.Sprintf("convert failed: %v", err)
	}
	return record, ""
}

// loadDocumentsByID opens the store and indexes every row by id so a whole tree
// classifies against one read pass.
func loadDocumentsByID(storePath string) (map[string]store.Document, error) {
	database, err := store.Open(storePath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = database.Close() }()

	documents, err := database.ListDocuments(store.DocumentFilter{})
	if err != nil {
		return nil, err
	}
	rows := make(map[string]store.Document, len(documents))
	for _, document := range documents {
		rows[document.ID] = document
	}
	return rows, nil
}

// importRecordsEquivalent reports whether importing parsed into stored would
// change anything a reader can observe. Timestamps are excluded (see
// ClassifyImport); body and frontmatter compare by JSON value because the
// editor writes block JSON with insertion order while the Go codec writes
// sorted keys.
func importRecordsEquivalent(stored store.Document, parsed store.Document) bool {
	return stored.Type == parsed.Type &&
		stored.FeatureSlug == parsed.FeatureSlug &&
		stored.Graph == parsed.Graph &&
		stored.Title == parsed.Title &&
		stored.Description == parsed.Description &&
		stored.ContentFormat == parsed.ContentFormat &&
		stored.TaskStatus == parsed.TaskStatus &&
		stored.CommandName == parsed.CommandName &&
		stored.CommandRun == parsed.CommandRun &&
		stored.Path == parsed.Path &&
		slices.Equal(stored.Tags, parsed.Tags) &&
		jsonContentEqual(stored.BodyJSON, parsed.BodyJSON) &&
		jsonContentEqual(stored.FrontmatterJSON, parsed.FrontmatterJSON)
}

// jsonContentEqual compares two JSON documents by value rather than bytes.
func jsonContentEqual(left string, right string) bool {
	if left == right {
		return true
	}
	var leftValue, rightValue any
	if err := json.Unmarshal([]byte(left), &leftValue); err != nil {
		return false
	}
	if err := json.Unmarshal([]byte(right), &rightValue); err != nil {
		return false
	}
	return reflect.DeepEqual(leftValue, rightValue)
}

// pruneEmptyDirs removes the directories that held a deleted file and then
// their now-empty ancestors, deepest first, stopping at the data root. A
// directory that still holds an asset, an unparseable file, or anything else
// survives untouched, because os.Remove only succeeds on an empty directory.
func pruneEmptyDirs(dataPath string, deletedFiles []string) int {
	candidates := map[string]bool{}
	for _, file := range deletedFiles {
		for dir := filepath.Dir(file); dir != dataPath && strings.HasPrefix(dir, dataPath+string(filepath.Separator)); dir = filepath.Dir(dir) {
			candidates[dir] = true
		}
	}

	ordered := make([]string, 0, len(candidates))
	for dir := range candidates {
		ordered = append(ordered, dir)
	}
	sort.Slice(ordered, func(i, j int) bool {
		if len(ordered[i]) != len(ordered[j]) {
			return len(ordered[i]) > len(ordered[j])
		}
		return ordered[i] < ordered[j]
	})

	removed := 0
	for _, dir := range ordered {
		if err := os.Remove(dir); err == nil {
			removed++
		}
	}
	return removed
}

// ExportWorkspace writes every stored document to a markdown tree at OutDir.
//
// Replacing a directory is not a single atomic step, so the new tree is rendered
// into a temporary sibling, the previous tree is moved aside (never deleted),
// the new tree is activated, and only then is the parked copy removed. A failure
// before activation leaves the previous tree untouched; a failure *at*
// activation restores it. Either way the destination is never left missing and
// the previous content is never destroyed.
func ExportWorkspace(request ExportRequest) (ExportResult, error) {
	if strings.TrimSpace(request.StorePath) == "" {
		return ExportResult{}, errors.New("core: store path must not be empty")
	}
	if strings.TrimSpace(request.OutDir) == "" {
		return ExportResult{}, errors.New("core: output directory must not be empty")
	}

	database, err := store.Open(request.StorePath)
	if err != nil {
		return ExportResult{}, err
	}
	defer func() { _ = database.Close() }()

	documents, err := database.ListDocuments(store.DocumentFilter{})
	if err != nil {
		return ExportResult{}, err
	}

	parent := filepath.Dir(request.OutDir)
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return ExportResult{}, fmt.Errorf("core: create export parent: %w", err)
	}

	tempDir, err := os.MkdirTemp(parent, ".flow-export-*")
	if err != nil {
		return ExportResult{}, fmt.Errorf("core: create export temp dir: %w", err)
	}
	// Any early return discards the partial tree.
	committed := false
	defer func() {
		if !committed {
			_ = os.RemoveAll(tempDir)
		}
	}()

	exported := 0
	for _, document := range documents {
		typed, err := markdownDocumentFromStore(document)
		if err != nil {
			return ExportResult{}, fmt.Errorf("core: render %s: %w", document.ID, err)
		}
		rendered, err := markdown.SerializeDocument(typed)
		if err != nil {
			return ExportResult{}, fmt.Errorf("core: render %s: %w", document.ID, err)
		}

		destination := filepath.Join(tempDir, filepath.FromSlash(exportRelativePath(document)))
		if err := os.MkdirAll(filepath.Dir(destination), 0o755); err != nil {
			return ExportResult{}, fmt.Errorf("core: create export directory: %w", err)
		}
		if err := os.WriteFile(destination, rendered, 0o644); err != nil {
			return ExportResult{}, fmt.Errorf("core: write %s: %w", destination, err)
		}
		exported++
	}

	// Assets are content too: an inlined attachment has no file on disk, so its
	// bytes are written from the store to keep a purged workspace's export tree
	// complete. A legacy row whose bytes are still on disk is left to that file.
	attachments, err := database.ListAttachmentContents()
	if err != nil {
		return ExportResult{}, fmt.Errorf("core: list attachment contents: %w", err)
	}
	for _, attachment := range attachments {
		relativePath := exportAttachmentPath(attachment.Path)
		if relativePath == "" {
			return ExportResult{}, fmt.Errorf("core: attachment %q has an unusable path", attachment.Path)
		}

		destination := filepath.Join(tempDir, filepath.FromSlash(relativePath))
		if err := os.MkdirAll(filepath.Dir(destination), 0o755); err != nil {
			return ExportResult{}, fmt.Errorf("core: create export directory: %w", err)
		}
		if err := os.WriteFile(destination, attachment.Content, 0o644); err != nil {
			return ExportResult{}, fmt.Errorf("core: write %s: %w", destination, err)
		}
	}

	// A directory cannot be replaced in a single atomic step, so the previous
	// tree is moved aside rather than deleted. From here on a crash leaves the
	// previous tree on disk — at OutDir or at the parked path — and never
	// destroys it: the parked copy is only removed once the new tree is live.
	parkedDir := ""
	if _, err := os.Stat(request.OutDir); err == nil {
		parkedDir = fmt.Sprintf("%s.previous-%d", request.OutDir, time.Now().UnixNano())
		if err := parkExportTree(request.OutDir, parkedDir); err != nil {
			return ExportResult{}, fmt.Errorf("core: move previous export directory aside: %w", err)
		}
	} else if !os.IsNotExist(err) {
		return ExportResult{}, fmt.Errorf("core: inspect export directory: %w", err)
	}

	if err := activateExportTree(tempDir, request.OutDir); err != nil {
		// Put the previous tree back so the destination is never left missing.
		if parkedDir == "" {
			return ExportResult{}, fmt.Errorf("core: activate export directory: %w", err)
		}
		if restoreErr := parkExportTree(parkedDir, request.OutDir); restoreErr != nil {
			return ExportResult{}, fmt.Errorf(
				"core: activate export directory: %w (previous tree left at %s: %v)",
				err, parkedDir, restoreErr,
			)
		}
		return ExportResult{}, fmt.Errorf("core: activate export directory: %w", err)
	}
	committed = true

	// The export has already succeeded and the new tree is live, so a leftover
	// parked copy is inert: never fail the run for it.
	if parkedDir != "" {
		_ = os.RemoveAll(parkedDir)
	}

	return ExportResult{Exported: exported, Attachments: len(attachments), OutDir: request.OutDir}, nil
}

// exportAttachmentPath converts an attachment's `.flow`-relative path into the
// data-tree-relative path `flow export` writes under OutDir — the same root the
// rendered documents use — so `data/content/notes/x.png` becomes
// `content/notes/x.png`. It returns an empty string for a path that would escape
// the export tree.
func exportAttachmentPath(storePath string) string {
	relative := strings.TrimPrefix(filepath.ToSlash(storePath), dataDirName+"/")
	cleaned := filepath.Clean(filepath.FromSlash(relative))
	if cleaned == "." || strings.HasPrefix(cleaned, "..") {
		return ""
	}
	return filepath.ToSlash(cleaned)
}

// parkExportTree and activateExportTree are indirections over os.Rename so the
// crash-safety tests can inject a failure at the exact step where the previous
// tree has been moved aside but the new one is not yet in place. Production
// behavior is plain os.Rename (a same-filesystem, atomic directory move).
var (
	parkExportTree     = os.Rename
	activateExportTree = os.Rename
)

// BootstrapWorkspace imports an existing markdown workspace into an empty store
// on first canonical use. It returns false when the store already holds
// documents or there is nothing to import.
func BootstrapWorkspace(request BootstrapRequest) (ImportResult, bool, error) {
	database, err := store.Open(request.StorePath)
	if err != nil {
		return ImportResult{}, false, err
	}
	existing, err := database.ListDocuments(store.DocumentFilter{})
	if err != nil {
		_ = database.Close()
		return ImportResult{}, false, err
	}
	if err := database.Close(); err != nil {
		return ImportResult{}, false, err
	}

	if len(existing) > 0 {
		return ImportResult{}, false, nil
	}

	files, err := collectMarkdownFiles(request.DataPath)
	if err != nil {
		return ImportResult{}, false, err
	}
	if len(files) == 0 {
		return ImportResult{}, false, nil
	}

	importRequest := request.ImportRequest
	// Bootstrap is best-effort: a single malformed document must not block an
	// existing workspace from opening against the store.
	importRequest.SkipInvalid = true
	result, err := ImportWorkspace(importRequest)
	if err != nil {
		return ImportResult{}, false, err
	}
	return result, true, nil
}

func collectMarkdownFiles(root string) ([]string, error) {
	info, err := os.Stat(root)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("core: inspect data path: %w", err)
	}
	if !info.IsDir() {
		return nil, nil
	}

	files := make([]string, 0)
	err = filepath.WalkDir(root, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			return nil
		}
		if strings.EqualFold(filepath.Ext(entry.Name()), ".md") {
			files = append(files, path)
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("core: walk data path: %w", err)
	}
	sort.Strings(files)
	return files, nil
}

// storeDocumentFromMarkdown converts a parsed markdown document into a store
// record: the body becomes block JSON and the frontmatter is preserved.
func storeDocumentFromMarkdown(relativePath string, document markdown.Document) (store.Document, error) {
	blocks := markdownBodyToBlocks(document)
	bodyJSON, err := json.Marshal(blocks)
	if err != nil {
		return store.Document{}, fmt.Errorf("core: encode block json: %w", err)
	}

	frontmatter, err := encodeFrontmatter(document)
	if err != nil {
		return store.Document{}, err
	}

	record := store.Document{
		ID:              document.ID(),
		Type:            string(document.Kind()),
		FeatureSlug:     featureSlugFromGraph(document.Graph()),
		Graph:           document.Graph(),
		Title:           document.Title(),
		Description:     document.Description(),
		BodyJSON:        string(bodyJSON),
		ContentFormat:   store.DefaultContentFormat,
		Tags:            document.Tags(),
		CreatedAt:       parseFrontmatterTime(document.CreatedAt()),
		UpdatedAt:       parseFrontmatterTime(document.UpdatedAt()),
		Path:            relativePath,
		FrontmatterJSON: frontmatter,
	}

	switch typed := document.(type) {
	case markdown.TaskDocument:
		record.TaskStatus = typed.Metadata.Status
	case markdown.CommandDocument:
		record.CommandName = typed.Metadata.Name
		record.CommandRun = typed.Metadata.Run
	}

	if record.ID == "" {
		if document.Kind() == markdown.HomeType {
			// Home is a workspace singleton; a legacy home file may omit its id.
			record.ID = "home"
		} else {
			return store.Document{}, errors.New("core: markdown document is missing an id")
		}
	}

	return record, nil
}

// isHomeMarkdown reports whether a `.flow`-relative path is the home document.
func isHomeMarkdown(relativePath string) bool {
	return strings.EqualFold(filepath.Base(relativePath), "home.md")
}

// markdownBodyToBlocks converts a document body into block JSON. Command-node
// bodies are Taskfile YAML rather than Markdown, so they are preserved verbatim
// as a raw block; every other kind goes through the Markdown codec.
func markdownBodyToBlocks(document markdown.Document) []blockjson.Block {
	if document.Kind() == markdown.CommandType {
		return []blockjson.Block{blockjson.RawBlock(document.BodyContent())}
	}
	return blockjson.MarkdownToBlocks(document.BodyContent())
}

// encodeFrontmatter serializes the parts of a document's frontmatter the store
// does not model as columns, so export can restore them.
func encodeFrontmatter(document markdown.Document) (string, error) {
	common := document.MetadataCommon()

	// A document without tags encodes `[]`, the same canonical form the store's
	// own tags_json column uses (see store.encodeTags). Rendering `null` here
	// instead made the encoding depend on where the document came from: tags are
	// decoded from the tags_json column, which turns no tags into an empty slice,
	// so re-encoding a stored document produced `[]`. The two forms differ as
	// bytes, so a save that changed nothing still rewrote the row and everything
	// derived from it. Every other preserved field already round-trips: `links`
	// and `env` decode through frontmatter and keep null distinct from empty.
	tags := common.Tags
	if tags == nil {
		tags = []string{}
	}

	fields := map[string]any{
		"id":          common.ID,
		"type":        string(common.Type),
		"graph":       common.Graph,
		"title":       common.Title,
		"description": common.Description,
		"tags":        tags,
		"createdAt":   common.CreatedAt,
		"updatedAt":   common.UpdatedAt,
	}
	if common.Color != "" {
		fields["color"] = common.Color
	}

	switch typed := document.(type) {
	case markdown.NoteDocument:
		fields["links"] = typed.Metadata.Links
	case markdown.TaskDocument:
		fields["status"] = typed.Metadata.Status
		fields["session"] = typed.Metadata.Session
		fields["session-at"] = typed.Metadata.SessionAt
		if strings.TrimSpace(typed.Metadata.Start) != "" {
			fields["start"] = strings.TrimSpace(typed.Metadata.Start)
		}
		if strings.TrimSpace(typed.Metadata.Due) != "" {
			fields["due"] = strings.TrimSpace(typed.Metadata.Due)
		}
		fields["links"] = typed.Metadata.Links
	case markdown.CommandDocument:
		fields["name"] = typed.Metadata.Name
		fields["run"] = typed.Metadata.Run
		fields["env"] = typed.Metadata.Env
		fields["links"] = typed.Metadata.Links
	}

	encoded, err := json.Marshal(fields)
	if err != nil {
		return "", fmt.Errorf("core: encode frontmatter: %w", err)
	}
	return string(encoded), nil
}

// StoreDocumentFromMarkdown converts a parsed markdown document into the store
// record shape (body as block JSON, unmodeled frontmatter preserved). It is the
// single conversion the import path and the store-backed workspace layer share.
func StoreDocumentFromMarkdown(relativePath string, document markdown.Document) (store.Document, error) {
	return storeDocumentFromMarkdown(relativePath, document)
}

// MarkdownFromBlockJSON renders Editor.js block JSON as markdown. Mutation
// paths use it to derive a body for validation and reference rewrites while the
// verbatim JSON is what actually gets persisted, so saves never round-trip the
// content back through markdown.
func MarkdownFromBlockJSON(raw string) (string, error) {
	if strings.TrimSpace(raw) == "" {
		return "", nil
	}
	var blocks []blockjson.Block
	if err := json.Unmarshal([]byte(raw), &blocks); err != nil {
		return "", fmt.Errorf("core: decode block json: %w", err)
	}
	return blockjson.BlocksToMarkdown(blocks), nil
}

// MarkdownDocumentFromStore rebuilds a typed markdown document from a store
// record, so store-backed readers return the same model the file reader did.
func MarkdownDocumentFromStore(record store.Document) (markdown.Document, error) {
	return markdownDocumentFromStoreRecord(record, true)
}

// MarkdownDocumentMetadataFromStore rebuilds a typed document's identity from a
// store record without decoding its body JSON. Callers that only need id, type,
// graph, title, path and links — inline-reference resolution and the symmetric
// note-graph view — avoid the per-document block-to-markdown conversion that
// dominates a full workspace read.
func MarkdownDocumentMetadataFromStore(record store.Document) (markdown.Document, error) {
	return markdownDocumentFromStoreRecord(record, false)
}

// markdownDocumentFromStore is the full decode used by readers that need bodies.
func markdownDocumentFromStore(record store.Document) (markdown.Document, error) {
	return markdownDocumentFromStoreRecord(record, true)
}

// markdownDocumentFromStoreRecord rebuilds a markdown document from a store
// record. decodeBody controls whether the block JSON is decoded into the body;
// metadata-only callers leave it empty, which is all identity consumers read.
func markdownDocumentFromStoreRecord(record store.Document, decodeBody bool) (markdown.Document, error) {
	body := ""
	if decodeBody {
		var blocks []blockjson.Block
		if strings.TrimSpace(record.BodyJSON) != "" {
			if err := json.Unmarshal([]byte(record.BodyJSON), &blocks); err != nil {
				return nil, fmt.Errorf("core: decode block json: %w", err)
			}
		}
		body = blockjson.BlocksToMarkdown(blocks)
		if body != "" && !strings.HasSuffix(body, "\n") {
			// Markdown files end with a newline; the block codec drops it.
			body += "\n"
		}
	}

	fields := map[string]any{}
	if strings.TrimSpace(record.FrontmatterJSON) != "" {
		if err := json.Unmarshal([]byte(record.FrontmatterJSON), &fields); err != nil {
			return nil, fmt.Errorf("core: decode frontmatter: %w", err)
		}
	}

	common := markdown.CommonFields{
		ID:          record.ID,
		Type:        markdown.DocumentType(record.Type),
		Graph:       record.Graph,
		Title:       record.Title,
		Description: record.Description,
		Tags:        record.Tags,
		CreatedAt:   preservedField(fields, "createdAt", record.CreatedAt),
		UpdatedAt:   preservedField(fields, "updatedAt", record.UpdatedAt),
		Color:       stringField(fields, "color"),
	}

	var document markdown.Document
	switch markdown.DocumentType(record.Type) {
	case markdown.HomeType:
		document = markdown.HomeDocument{Metadata: common, Body: body}
	case markdown.NoteType:
		document = markdown.NoteDocument{
			Metadata: markdown.NoteMetadata{CommonFields: common, Links: decodeLinks(fields["links"])},
			Body:     body,
		}
	case markdown.TaskType:
		document = markdown.TaskDocument{
			Metadata: markdown.TaskMetadata{
				CommonFields: common,
				Status:       record.TaskStatus,
				Session:      stringField(fields, "session"),
				SessionAt:    stringField(fields, "session-at"),
				Start:        stringField(fields, "start"),
				Due:          stringField(fields, "due"),
				Links:        decodeLinks(fields["links"]),
			},
			Body: body,
		}
	case markdown.CommandType:
		document = markdown.CommandDocument{
			Metadata: markdown.CommandMetadata{
				CommonFields: common,
				Name:         record.CommandName,
				Links:        decodeLinks(fields["links"]),
				Env:          decodeEnv(fields["env"]),
				Run:          record.CommandRun,
			},
			Body: body,
		}
	default:
		return nil, fmt.Errorf("core: unsupported document type %q", record.Type)
	}

	return document, nil
}

func exportRelativePath(record store.Document) string {
	if strings.TrimSpace(record.Path) != "" {
		return filepath.ToSlash(filepath.Clean(record.Path))
	}
	if record.Type == string(markdown.HomeType) {
		return "home.md"
	}
	name := strings.TrimSpace(record.ID)
	if name == "" {
		name = "document"
	}
	graph := strings.Trim(strings.TrimSpace(record.Graph), "/")
	if graph == "" {
		return filepath.ToSlash(filepath.Join("content", name+".md"))
	}
	return filepath.ToSlash(filepath.Join("content", graph, name+".md"))
}

func decodeLinks(value any) []markdown.NodeLink {
	if value == nil {
		return nil
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return nil
	}
	var links []markdown.NodeLink
	if err := json.Unmarshal(encoded, &links); err != nil {
		return nil
	}
	return links
}

func decodeEnv(value any) map[string]string {
	if value == nil {
		return nil
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return nil
	}
	var env map[string]string
	if err := json.Unmarshal(encoded, &env); err != nil {
		return nil
	}
	return env
}

func stringField(fields map[string]any, key string) string {
	if value, ok := fields[key].(string); ok {
		return value
	}
	return ""
}

// preservedField restores an imported frontmatter value verbatim, even when it
// was empty, so importing a document without a timestamp does not invent one.
// Only documents created directly in the store fall back to the column value.
func preservedField(fields map[string]any, key string, fallback time.Time) string {
	if value, ok := fields[key]; ok {
		if text, ok := value.(string); ok {
			return text
		}
	}
	return formatFrontmatterTime(fallback)
}

func parseFrontmatterTime(value string) time.Time {
	if strings.TrimSpace(value) == "" {
		return time.Time{}
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02"} {
		if parsed, err := time.Parse(layout, value); err == nil {
			return parsed.UTC()
		}
	}
	return time.Time{}
}

func formatFrontmatterTime(value time.Time) string {
	if value.IsZero() {
		return ""
	}
	return value.UTC().Format(time.RFC3339)
}

func featureSlugFromGraph(graph string) string {
	trimmed := strings.Trim(strings.TrimSpace(graph), "/")
	if trimmed == "" {
		return ""
	}
	if index := strings.Index(trimmed, "/"); index >= 0 {
		return trimmed[:index]
	}
	return trimmed
}

// backupDataTree copies the markdown tree to a timestamped directory. It returns
// an empty path when no backup directory is configured.
func backupDataTree(dataPath string, backupDir string) (string, error) {
	if strings.TrimSpace(backupDir) == "" {
		return "", nil
	}
	info, err := os.Stat(dataPath)
	if err != nil {
		if os.IsNotExist(err) {
			return "", nil
		}
		return "", fmt.Errorf("core: inspect data path for backup: %w", err)
	}
	if !info.IsDir() {
		return "", nil
	}

	destination := filepath.Join(backupDir, time.Now().UTC().Format("20060102T150405.000000000Z"))
	if err := os.MkdirAll(destination, 0o755); err != nil {
		return "", fmt.Errorf("core: create backup directory: %w", err)
	}
	if err := copyTree(dataPath, destination); err != nil {
		return "", err
	}
	return destination, nil
}

func copyTree(source string, destination string) error {
	return filepath.WalkDir(source, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		relative, err := filepath.Rel(source, path)
		if err != nil {
			return err
		}
		target := filepath.Join(destination, relative)

		if entry.IsDir() {
			return os.MkdirAll(target, 0o755)
		}

		sourceFile, err := os.Open(path)
		if err != nil {
			return err
		}
		defer sourceFile.Close()

		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		targetFile, err := os.Create(target)
		if err != nil {
			return err
		}
		if _, err := io.Copy(targetFile, sourceFile); err != nil {
			_ = targetFile.Close()
			return err
		}
		return targetFile.Close()
	})
}
