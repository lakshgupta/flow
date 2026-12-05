package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/lex/flow/internal/workspace"
)

// imageBlockExtensions lists the extensions the block editor renders as an image
// block. The editor's own image tool claims every `image/*` file, so the upload
// command mirrors that split: these become pictures, `.pdf` a reader, and
// everything else an attachment card.
var imageBlockExtensions = map[string]struct{}{
	"avif": {}, "bmp": {}, "gif": {}, "heic": {}, "ico": {},
	"jpeg": {}, "jpg": {}, "png": {}, "svg": {}, "tif": {},
	"tiff": {}, "webp": {},
}

// runUpload stores a local file in the workspace and prints what a body needs to
// embed it. The editor's image, attachment, and PDF blocks all live on an
// uploaded asset's `/api/files?path=…` URL, so without this command an agent
// could write such a block only by inventing a URL that serves nothing.
func runUpload(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("upload", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeUploadHelp(env.stdout)
	}

	filePath := flagSet.String("file", "", "local file to upload")
	document := flagSet.String("document", "", "document id or .flow-relative path the asset belongs to (default: data/uploads)")
	name := flagSet.String("name", "", "stored file name (default: the file's own name)")
	format := flagSet.String("format", "url", "output format: url, markdown, or json")

	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeUploadHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	if *filePath == "" {
		return fmt.Errorf("flow upload requires --file")
	}

	switch *format {
	case "url", "markdown", "json":
	default:
		return fmt.Errorf("--format must be url, markdown, or json")
	}

	source, err := os.Open(*filePath)
	if err != nil {
		return fmt.Errorf("open upload file: %w", err)
	}
	defer func() { _ = source.Close() }()

	storedName := strings.TrimSpace(*name)
	if storedName == "" {
		storedName = filepath.Base(*filePath)
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	documentPath, err := resolveUploadDocument(root, *document)
	if err != nil {
		return err
	}

	// The workspace layer stores the bytes beside the document and records the
	// owning document in one step, so an upload is never left untracked.
	asset, err := workspace.SaveUploadedAsset(root, storedName, source, documentPath)
	if err != nil {
		return err
	}

	blockKind := editorBlockKind(asset.RelativePath)
	snippet := editorBlockMarkdown(asset.RelativePath)

	if *format == "json" {
		data, err := json.Marshal(map[string]string{
			"path":     asset.RelativePath,
			"url":      asset.URL,
			"block":    blockKind,
			"markdown": snippet,
		})
		if err != nil {
			return fmt.Errorf("marshal upload: %w", err)
		}
		fmt.Fprintln(env.stdout, string(data))
		return nil
	}

	if *format == "markdown" {
		fmt.Fprintln(env.stdout, snippet)
		return nil
	}

	fmt.Fprintln(env.stdout, asset.URL)
	return nil
}

// resolveUploadDocument resolves the --document value to the `.flow`-relative
// path of the document an upload belongs to, or "" for the shared
// `data/uploads` directory.
//
// An id is resolved through the store and a value that already names a Markdown
// path is used as-is; a value that resolves to neither is an error, because a
// typo would otherwise scatter the asset into a directory no document owns.
func resolveUploadDocument(root workspace.Root, value string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "", nil
	}

	document, _, found, err := workspace.LoadDocumentReadModel(root.FlowPath, trimmed)
	if err != nil {
		return "", err
	}
	if found {
		return document.Path, nil
	}

	pathValue := strings.TrimPrefix(strings.Trim(filepath.ToSlash(trimmed), "/"), workspace.DirName+"/")
	if strings.HasSuffix(pathValue, ".md") {
		return pathValue, nil
	}

	return "", fmt.Errorf("document %q not found; pass a document id or its .flow-relative path", trimmed)
}

// editorBlockKind reports which block the editor renders for an asset: an image,
// a PDF reader, or an attachment card.
func editorBlockKind(relativePath string) string {
	extension := strings.ToLower(strings.TrimPrefix(filepath.Ext(relativePath), "."))
	if extension == "pdf" {
		return "pdf"
	}
	if _, ok := imageBlockExtensions[extension]; ok {
		return "image"
	}

	return "attachment"
}

// editorBlockMarkdown returns the markdown a body needs for an uploaded asset:
// the same block the editor's `/` menu inserts, so pasting this line into
// --body (or --body-file) produces an image, PDF, or attachment block.
func editorBlockMarkdown(relativePath string) string {
	url := workspace.BuildAssetURL(relativePath)
	name := filepath.Base(relativePath)
	if editorBlockKind(relativePath) == "image" {
		stem := strings.TrimSuffix(name, filepath.Ext(name))
		return "![" + stem + "](" + url + ")"
	}

	return "[" + name + "](" + url + ")"
}
