package core

import (
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/lex/flow/internal/store"
)

// ErrPinnedBlockNotFound reports a pin request for a block the document does
// not contain (or a legacy block with no identity yet).
var ErrPinnedBlockNotFound = errors.New("block not found")

// PinnedBlock is one row on the Pinned page. Metadata is resolved from the
// block's stored JSON at read time, so edits to a pinned block are reflected
// without rewriting pins.
type PinnedBlock struct {
	DocumentID     string `json:"documentId"`
	DocumentTitle  string `json:"documentTitle"`
	DocumentPath   string `json:"documentPath"`
	Graph          string `json:"graph"`
	BlockID        string `json:"blockId"`
	BlockType      string `json:"blockType"`
	BlockMarker    string `json:"blockMarker,omitempty"`
	Snippet        string `json:"snippet"`
	BlockCreatedAt string `json:"blockCreatedAt"`
	PinnedAt       string `json:"pinnedAt"`
}

// PinnedPage is one page of pinned blocks, newest block first.
type PinnedPage struct {
	Items  []PinnedBlock `json:"items"`
	Total  int           `json:"total"`
	Offset int           `json:"offset"`
	Limit  int           `json:"limit"`
}

const (
	defaultPinnedPageSize = 20
	maxPinnedPageSize     = 100
)

// ListPinnedBlocks resolves every pin against its document and returns one
// page ordered by block creation time (newest first, pinned time breaking
// ties). Pins whose block no longer exists are removed and omitted.
func ListPinnedBlocks(storePath string, offset int, limit int) (PinnedPage, error) {
	if offset < 0 {
		offset = 0
	}
	if limit <= 0 {
		limit = defaultPinnedPageSize
	}
	if limit > maxPinnedPageSize {
		limit = maxPinnedPageSize
	}

	database, err := store.Open(storePath)
	if err != nil {
		return PinnedPage{}, err
	}
	defer func() { _ = database.Close() }()

	pins, err := database.ListPins()
	if err != nil {
		return PinnedPage{}, err
	}

	resolved := make([]PinnedBlock, 0, len(pins))
	for _, pin := range pins {
		block, ok := findBlock(pin.BodyJSON, pin.BlockID)
		if !ok {
			// The block was deleted while pinned: prune the pin so it cannot
			// linger invisibly.
			_, _ = database.UnpinBlock(pin.DocumentID, pin.BlockID)
			continue
		}
		metadata, _ := blockMetadata(block)
		resolved = append(resolved, PinnedBlock{
			DocumentID:     pin.DocumentID,
			DocumentTitle:  pin.Title,
			DocumentPath:   pin.Path,
			Graph:          pin.Graph,
			BlockID:        pin.BlockID,
			BlockType:      stringValue(block["type"]),
			BlockMarker:    blockMarker(block),
			Snippet:        blockSnippet(block),
			BlockCreatedAt: metadata.CreatedAt,
			PinnedAt:       pin.PinnedAt.UTC().Format(time.RFC3339Nano),
		})
	}

	sort.SliceStable(resolved, func(i, j int) bool {
		left := parseBlockTime(resolved[i].BlockCreatedAt)
		right := parseBlockTime(resolved[j].BlockCreatedAt)
		if !left.Equal(right) {
			return left.After(right)
		}
		leftPin := parseBlockTime(resolved[i].PinnedAt)
		rightPin := parseBlockTime(resolved[j].PinnedAt)
		if !leftPin.Equal(rightPin) {
			return leftPin.After(rightPin)
		}
		return resolved[i].BlockID < resolved[j].BlockID
	})

	total := len(resolved)
	if offset > total {
		offset = total
	}
	end := offset + limit
	if end > total {
		end = total
	}
	items := resolved[offset:end]
	if items == nil {
		items = []PinnedBlock{}
	}

	return PinnedPage{Items: items, Total: total, Offset: offset, Limit: limit}, nil
}

// PinBlock records a pin for a block that currently exists in the document.
func PinBlock(storePath string, documentID string, blockID string) error {
	database, err := store.Open(storePath)
	if err != nil {
		return err
	}
	defer func() { _ = database.Close() }()

	document, err := database.GetDocument(documentID)
	if err != nil {
		return err
	}
	if _, ok := findBlock(document.BodyJSON, blockID); !ok {
		return ErrPinnedBlockNotFound
	}

	return database.PinBlock(documentID, blockID, time.Now())
}

// UnpinBlock removes a pin. Removing an already absent pin succeeds.
func UnpinBlock(storePath string, documentID string, blockID string) error {
	database, err := store.Open(storePath)
	if err != nil {
		return err
	}
	defer func() { _ = database.Close() }()

	_, err = database.UnpinBlock(documentID, blockID)
	return err
}

// PinnedBlockIDs returns the pinned block ids of one document, for the
// editor's Pin/Unpin menu state.
func PinnedBlockIDs(storePath string, documentID string) ([]string, error) {
	database, err := store.Open(storePath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = database.Close() }()

	return database.PinnedBlockIDs(documentID)
}

// findBlock locates a block by its durable flowBlock tune id.
func findBlock(body string, blockID string) (map[string]any, bool) {
	if strings.TrimSpace(blockID) == "" {
		return nil, false
	}
	var blocks []map[string]any
	if err := json.Unmarshal([]byte(body), &blocks); err != nil {
		return nil, false
	}
	for _, block := range blocks {
		metadata, ok := blockMetadata(block)
		if ok && metadata.BlockID == blockID {
			return block, true
		}
	}
	return nil, false
}

// blockMetadata reads `tunes.flowBlock` from a stored block.
func blockMetadata(block map[string]any) (store.BlockMetadata, bool) {
	tunes, ok := block["tunes"].(map[string]any)
	if !ok {
		return store.BlockMetadata{}, false
	}
	raw, ok := tunes["flowBlock"]
	if !ok {
		return store.BlockMetadata{}, false
	}
	encoded, err := json.Marshal(raw)
	if err != nil {
		return store.BlockMetadata{}, false
	}
	var metadata store.BlockMetadata
	if err := json.Unmarshal(encoded, &metadata); err != nil {
		return store.BlockMetadata{}, false
	}
	if strings.TrimSpace(metadata.BlockID) == "" {
		return store.BlockMetadata{}, false
	}
	return metadata, true
}

// blockMarker reports a list item's marker so the Pinned page can label a row
// as a list item, checklist or toggle item.
func blockMarker(block map[string]any) string {
	if stringValue(block["type"]) != "list-item" {
		return ""
	}
	data, _ := block["data"].(map[string]any)
	return stringValue(data["marker"])
}

// blockSnippet flattens a block's text-bearing fields into one preview line.
func blockSnippet(block map[string]any) string {
	parts := []string{}
	collectBlockText(block["data"], &parts)
	text := normalizeSnippet(strings.Join(parts, " "))
	if text == "" {
		return "(" + stringValue(block["type"]) + ")"
	}
	return truncateRunes(text, 180)
}

func collectBlockText(value any, parts *[]string) {
	switch typed := value.(type) {
	case string:
		*parts = append(*parts, typed)
	case []any:
		for _, item := range typed {
			collectBlockText(item, parts)
		}
	case map[string]any:
		// Only fields that carry human text; urls, paths, styles and ids are
		// not part of the preview.
		for _, key := range []string{"text", "content", "caption", "code"} {
			if field, ok := typed[key]; ok {
				collectBlockText(field, parts)
			}
		}
	}
}

func normalizeSnippet(text string) string {
	replacer := strings.NewReplacer("▾", " ", "▸", " ", "☑", " ", "☐", " ", "\u00a0", " ")
	text = replacer.Replace(text)
	return strings.Join(strings.Fields(text), " ")
}

func truncateRunes(text string, limit int) string {
	if utf8.RuneCountInString(text) <= limit {
		return text
	}
	runes := []rune(text)
	return strings.TrimSpace(string(runes[:limit])) + "…"
}

func parseBlockTime(value string) time.Time {
	parsed, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		return time.Time{}
	}
	return parsed
}

func stringValue(value any) string {
	text, _ := value.(string)
	return text
}
