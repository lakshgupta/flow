// Package blockjson converts between Flow's Markdown storage format and the
// Editor.js block JSON that the canonical store persists.
//
// It is the Go port of the frontend codec
// (`frontend/src/blockEditor/markdownCodec.ts`) so the server and the editor
// agree on block shapes: paragraph, header, nested-list, checklist, quote,
// code, table, image, delimiter, attachment, pdf, command, and the
// raw-markdown fallback. Custom Flow content (mermaid, excalidraw, math) is
// stored as its own block type with a `{ code, lang }` payload.
//
// The codec is lossless on parse: any top-level construct it does not model
// becomes a `rawMarkdown` block holding the verbatim source slice, which is
// written back unchanged.
package blockjson

import "encoding/json"

// Block mirrors the Editor.js block envelope: a tool name plus its data.
// Tunes carries per-block tune data, including Flow's durable
// `flowBlock: { blockId, createdAt }` metadata; it is opaque to the Markdown
// codec and must round-trip unchanged.
type Block struct {
	Type  string         `json:"type"`
	Data  map[string]any `json:"data"`
	Tunes map[string]any `json:"tunes,omitempty"`
}

// ListItem is one (possibly nested) entry of a `nested-list` block. `Ordered`
// records the style of the group the item belongs to so mixed ordered and
// unordered nesting survives round-trips.
type ListItem struct {
	Content string     `json:"content"`
	Items   []ListItem `json:"items"`
	Ordered bool       `json:"ordered"`
}

// CheckItem is one (possibly nested) entry of a `checklist` block.
type CheckItem struct {
	Text    string      `json:"text"`
	Checked bool        `json:"checked"`
	Items   []CheckItem `json:"items"`
}

const (
	// MaxHeadingLevel is the deepest heading the header tool supports; deeper
	// headings fall back to a raw block.
	MaxHeadingLevel = 3
)

// MarkdownToBlocks parses a Markdown document into Editor.js block JSON.
func MarkdownToBlocks(markdown string) []Block {
	return parseMarkdown(markdown)
}

// RawBlock wraps verbatim text in a single `rawMarkdown` block. Command-node
// bodies are Taskfile YAML, not Markdown, so storing them through the Markdown
// parser would strip significant indentation; a raw block round-trips them
// byte-for-byte.
func RawBlock(source string) Block {
	return Block{Type: "rawMarkdown", Data: map[string]any{"source": source}}
}

// BlocksToMarkdown serializes Editor.js block JSON back into Markdown.
func BlocksToMarkdown(blocks []Block) string {
	return serializeBlocks(blocks)
}

// dataListItems reads a `nested-list` items array, tolerating values that were
// decoded from JSON (maps) as well as typed values built in Go.
func dataListItems(data map[string]any) []ListItem {
	switch value := data["items"].(type) {
	case []ListItem:
		return value
	case []any:
		var items []ListItem
		remarshal(value, &items)
		return items
	default:
		return nil
	}
}

// dataCheckItems reads a `checklist` items array (typed or JSON-decoded).
func dataCheckItems(data map[string]any) []CheckItem {
	switch value := data["items"].(type) {
	case []CheckItem:
		return value
	case []any:
		var items []CheckItem
		remarshal(value, &items)
		return items
	default:
		return nil
	}
}

// dataTableRows reads a `table` content matrix (typed or JSON-decoded).
func dataTableRows(data map[string]any) [][]string {
	switch value := data["content"].(type) {
	case [][]string:
		return value
	case []any:
		var rows [][]string
		remarshal(value, &rows)
		return rows
	default:
		return nil
	}
}

func dataString(data map[string]any, key string) string {
	if value, ok := data[key].(string); ok {
		return value
	}
	return ""
}

// dataMap reads a nested object (attachment `file`) as a string-keyed map,
// tolerating both JSON-decoded and typed values.
func dataMap(data map[string]any, key string) map[string]any {
	switch value := data[key].(type) {
	case map[string]any:
		return value
	case map[string]string:
		nested := make(map[string]any, len(value))
		for field, fieldValue := range value {
			nested[field] = fieldValue
		}
		return nested
	default:
		var decoded map[string]any
		remarshal(value, &decoded)
		if decoded == nil {
			return map[string]any{}
		}
		return decoded
	}
}

func dataInt(data map[string]any, key string) int {
	switch value := data[key].(type) {
	case int:
		return value
	case int64:
		return int(value)
	case float64:
		return int(value)
	case json.Number:
		parsed, err := value.Int64()
		if err != nil {
			return 0
		}
		return int(parsed)
	default:
		return 0
	}
}

func remarshal(value any, target any) {
	encoded, err := json.Marshal(value)
	if err != nil {
		return
	}
	_ = json.Unmarshal(encoded, target)
}
