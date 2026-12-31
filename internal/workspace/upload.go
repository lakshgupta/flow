package workspace

import (
	"errors"
	"fmt"
	"io"
	"mime"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/lex/flow/internal/store"
)

// ErrInvalidAssetPath reports a documentPath that is not a valid asset location.
// Transports map it to a client error instead of a server error.
var ErrInvalidAssetPath = errors.New("documentPath is invalid")

// ErrAssetNotFound reports that an asset could be found neither inlined in the
// store nor on disk.
var ErrAssetNotFound = errors.New("asset not found")

// MaxUploadedAssetBytes bounds one uploaded file so a request can never make
// the server hold an unbounded byte slice in memory.
const MaxUploadedAssetBytes = 64 << 20

// ErrAssetTooLarge reports an upload above MaxUploadedAssetBytes.
var ErrAssetTooLarge = fmt.Errorf("uploaded file is too large; maximum size is %d MiB", MaxUploadedAssetBytes>>20)

// ResolveAssetDir returns the absolute directory and the relative-to-flow
// directory for storing an uploaded asset. When documentPath is non-empty the
// asset is placed alongside the referenced document; otherwise it lands in
// data/uploads/. An error is returned when documentPath fails validation.
func ResolveAssetDir(flowPath string, documentPath string) (absDir string, relDir string, err error) {
	if documentPath != "" {
		cleaned := filepath.Clean(filepath.FromSlash(documentPath))
		if cleaned == "." || strings.HasPrefix(cleaned, "..") {
			return "", "", ErrInvalidAssetPath
		}
		absoluteDocPath := filepath.Join(flowPath, cleaned)
		relativeToFlow, relErr := filepath.Rel(flowPath, absoluteDocPath)
		if relErr != nil || strings.HasPrefix(relativeToFlow, "..") {
			return "", "", ErrInvalidAssetPath
		}
		return filepath.Dir(absoluteDocPath), filepath.ToSlash(filepath.Dir(cleaned)), nil
	}

	absDir = filepath.Join(flowPath, DataDirName, "uploads")
	relDir = filepath.ToSlash(filepath.Join(DataDirName, "uploads"))
	return absDir, relDir, nil
}

// BuildAssetURL returns the public API URL for an asset stored at the given
// relative-to-flow path.
func BuildAssetURL(relativePath string) string {
	return "/api/files?path=" + url.QueryEscape(filepath.ToSlash(relativePath))
}

// SanitizeAssetFileName normalises a file name to lowercase alphanumeric
// characters with dashes, keeping the extension lowercase.
func SanitizeAssetFileName(name string) string {
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return "file.bin"
	}

	base := filepath.Base(trimmed)
	extension := strings.ToLower(filepath.Ext(base))
	stem := strings.TrimSuffix(base, filepath.Ext(base))
	stem = strings.ToLower(stem)
	builder := strings.Builder{}
	for _, r := range stem {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'):
			builder.WriteRune(r)
		case r == '-' || r == '_':
			builder.WriteRune(r)
		case r == ' ' || r == '.':
			builder.WriteRune('-')
		}
	}

	cleanStem := strings.Trim(builder.String(), "-_")
	if cleanStem == "" {
		cleanStem = "file"
	}

	if extension == "" {
		extension = ".bin"
	}
	return cleanStem + extension
}

// MakeUniqueFileName appends a numeric suffix (-2, -3, …) when a file with the
// candidate name already exists in uploadsDir.
func MakeUniqueFileName(uploadsDir string, candidate string) string {
	base := strings.TrimSuffix(candidate, filepath.Ext(candidate))
	ext := strings.ToLower(filepath.Ext(candidate))
	if base == "" {
		base = "file"
	}
	if ext == "" {
		ext = ".bin"
	}

	for index := 0; ; index++ {
		name := base + ext
		if index > 0 {
			name = fmt.Sprintf("%s-%d%s", base, index+1, ext)
		}

		absolutePath := filepath.Join(uploadsDir, name)
		if _, err := os.Stat(absolutePath); errors.Is(err, os.ErrNotExist) {
			return name
		}
	}
}

// ValidateFileName returns an error when the file name is empty or invalid
// (e.g. "." or ".." after cleaning).
func ValidateFileName(name string) error {
	cleaned := filepath.Base(strings.TrimSpace(name))
	if cleaned == "" || cleaned == "." {
		return fmt.Errorf("invalid file name")
	}
	return nil
}

// UploadedAsset describes an asset written to the workspace.
type UploadedAsset struct {
	// RelativePath is the asset's `.flow`-relative location.
	RelativePath string
	// URL is the public `/api/files?path=…` URL a body should reference.
	URL string
	// DocumentID is the owning document's id, or empty when the upload had no
	// document context (or the document does not exist).
	DocumentID string
}

// SaveAsset stores an asset's bytes in the workspace store under relativeDir
// (a `.flow`-relative directory such as `data/uploads` or `data/graphs/demo`),
// recording the attachment row and its bytes in one store write. Nothing is
// written to disk: the store is the asset's only home. This is the single
// helper every asset writer goes through, so no writer can bypass the
// `attachments` table again.
//
// The stored file name is made unique against the store's existing attachment
// paths (a second upload of the same name gets a `-2` suffix rather than
// overwriting the first). The returned URL is the unchanged
// `/api/files?path=…` form, so existing document bodies keep working.
func SaveAsset(root Root, relativeDir string, fileName string, content []byte, documentID string) (UploadedAsset, error) {
	if err := ValidateFileName(fileName); err != nil {
		return UploadedAsset{}, err
	}
	if len(content) > MaxUploadedAssetBytes {
		return UploadedAsset{}, ErrAssetTooLarge
	}

	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return UploadedAsset{}, err
	}
	defer func() { _ = database.Close() }()

	relativePath, err := uniqueStoreAssetPath(database, relativeDir, SanitizeAssetFileName(fileName))
	if err != nil {
		return UploadedAsset{}, err
	}

	if _, err := database.RecordAttachment(store.Attachment{
		Path:       relativePath,
		DocumentID: documentID,
		Mime:       mimeForAssetPath(relativePath),
		Content:    content,
		Size:       int64(len(content)),
	}); err != nil {
		return UploadedAsset{}, err
	}

	return UploadedAsset{
		RelativePath: relativePath,
		URL:          BuildAssetURL(relativePath),
		DocumentID:   documentID,
	}, nil
}

// uniqueStoreAssetPath returns the first name for candidate that no attachment
// row already claims inside relativeDir. Uniqueness is checked against the store
// rather than the filesystem, because an inlined asset has no file to stat.
func uniqueStoreAssetPath(database *store.Store, relativeDir string, candidate string) (string, error) {
	base := strings.TrimSuffix(candidate, filepath.Ext(candidate))
	ext := strings.ToLower(filepath.Ext(candidate))
	if base == "" {
		base = "file"
	}
	if ext == "" {
		ext = ".bin"
	}

	for index := 0; ; index++ {
		name := base + ext
		if index > 0 {
			name = fmt.Sprintf("%s-%d%s", base, index+1, ext)
		}

		relativePath := filepath.ToSlash(filepath.Join(relativeDir, name))
		_, err := database.GetAttachment(relativePath)
		switch {
		case errors.Is(err, store.ErrAttachmentNotFound):
			return relativePath, nil
		case err != nil:
			return "", err
		}
	}
}

// ReadAsset returns an asset's bytes and content type for the given
// `.flow`-relative path (the same form `/api/files?path=…` carries). The
// store's inlined copy is preferred; a legacy row with no bytes and an
// untracked file both fall back to disk, so a purged workspace still serves its
// assets while old on-disk files keep working.
func ReadAsset(root Root, relativePath string) ([]byte, string, error) {
	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = database.Close() }()

	attachment, err := database.GetAttachment(relativePath)
	switch {
	case err == nil && attachment.Content != nil:
		return attachment.Content, attachment.Mime, nil
	case err != nil && !errors.Is(err, store.ErrAttachmentNotFound):
		return nil, "", err
	}

	absolutePath := filepath.Join(root.FlowPath, filepath.FromSlash(relativePath))
	data, readErr := os.ReadFile(absolutePath)
	if readErr != nil {
		if errors.Is(readErr, os.ErrNotExist) {
			return nil, "", ErrAssetNotFound
		}
		return nil, "", fmt.Errorf("read asset %s: %w", relativePath, readErr)
	}

	if err == nil && strings.TrimSpace(attachment.Mime) != "" {
		return data, attachment.Mime, nil
	}
	return data, mimeForAssetPath(relativePath), nil
}

// SaveUploadedAsset stores an uploaded asset with the document that references
// it (or under `data/uploads/` when there is none) in the store, so an uploaded
// asset is never left untracked and a later document delete knows which bytes
// belong to it. No file is written to disk; a failed row write leaves nothing
// behind because there is no file to clean up.
//
// Both transports (HTTP multipart and the desktop file drops) go through here so
// they cannot drift.
func SaveUploadedAsset(root Root, fileName string, content io.Reader, documentPath string) (UploadedAsset, error) {
	if err := ValidateFileName(fileName); err != nil {
		return UploadedAsset{}, err
	}

	_, assetRelativeDir, err := ResolveAssetDir(root.FlowPath, documentPath)
	if err != nil {
		return UploadedAsset{}, err
	}

	bytes, err := io.ReadAll(io.LimitReader(content, MaxUploadedAssetBytes+1))
	if err != nil {
		return UploadedAsset{}, fmt.Errorf("read uploaded content: %w", err)
	}
	if len(bytes) > MaxUploadedAssetBytes {
		return UploadedAsset{}, ErrAssetTooLarge
	}

	return SaveAsset(root, assetRelativeDir, fileName, bytes, documentIDForAssetPath(root.FlowPath, documentPath))
}

// documentIDForAssetPath resolves the document an upload belongs to. An unknown
// or absent document path yields an unassociated asset rather than an error:
// uploading an image while creating a document is legitimate, and the file still
// belongs to the workspace.
func documentIDForAssetPath(flowPath string, documentPath string) string {
	trimmed := strings.TrimSpace(documentPath)
	if trimmed == "" {
		return ""
	}

	_, relativePath, err := resolveDocumentFilePath(flowPath, trimmed)
	if err != nil {
		return ""
	}
	document, err := readStoreDocument(flowPath, relativePath, trimmed)
	if err != nil {
		return ""
	}
	return document.ID()
}

// mimeForAssetPath reports the content type for a stored asset, defaulting to a
// binary type when the extension is unknown.
func mimeForAssetPath(relativePath string) string {
	if contentType := mime.TypeByExtension(strings.ToLower(filepath.Ext(relativePath))); contentType != "" {
		return contentType
	}
	return "application/octet-stream"
}
