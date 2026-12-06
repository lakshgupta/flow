package store

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// legacyListItem is the old nested-tree item shape used by `nested-list`,
// `checklist` and `toggle-list` blocks. Only the fields the splitter needs are
// read; everything else in a block is preserved as-is.
type legacyListItem struct {
	Content string           `json:"content"`
	Text    string           `json:"text"`
	Checked bool             `json:"checked"`
	Ordered bool             `json:"ordered"`
	Items   []legacyListItem `json:"items"`
}

// splitLegacyListBlocks rewrites a stored block array so every legacy list item
// becomes its own `list-item` block. The first item of a converted block keeps
// the original block's tunes (including `flowBlock`), so pins on the old list
// stay attached to its first item. The second call on migrated data is a no-op.
func splitLegacyListBlocks(body []byte, fallbackCreatedAt string) ([]byte, bool, error) {
	if len(body) == 0 {
		return body, false, nil
	}
	var blocks []map[string]any
	if err := json.Unmarshal(body, &blocks); err != nil {
		// Not the block-array shape this migration understands: leave it alone
		// rather than failing a workspace open.
		return body, false, nil
	}

	converted := make([]map[string]any, 0, len(blocks))
	changed := false
	for _, block := range blocks {
		blockType, _ := block["type"].(string)
		if blockType != "nested-list" && blockType != "checklist" && blockType != "toggle-list" {
			converted = append(converted, block)
			continue
		}

		items, err := legacyItems(block["data"])
		if err != nil {
			return nil, false, err
		}
		if len(items) == 0 {
			items = []legacyListItem{{}}
		}
		createdAt := legacyCreatedAt(block, fallbackCreatedAt)
		tunes, _ := block["tunes"].(map[string]any)
		first := true
		flat := make([]map[string]any, 0)
		flattenLegacyItems(items, blockType, stringValue(blockData(block), "style"), 0, createdAt, tunes, &first, &flat)
		converted = append(converted, flat...)
		changed = true
	}
	if !changed {
		return body, false, nil
	}
	encoded, err := json.Marshal(converted)
	if err != nil {
		return nil, false, fmt.Errorf("encode split list blocks: %w", err)
	}
	return encoded, true, nil
}

// flattenLegacyItems walks an item tree depth-first, emitting one list-item
// block per item. Marker styles are inherited from the list shape; a nested
// group with mixed ordered flags uses the first item's flag (the old codec kept
// that flag on each item).
func flattenLegacyItems(items []legacyListItem, blockType string, style string, depth int, createdAt string, tunes map[string]any, first *bool, out *[]map[string]any) {
	for _, item := range items {
		marker := "bullet"
		switch blockType {
		case "checklist":
			marker = "check"
		case "toggle-list":
			marker = "toggle"
		default:
			if item.Ordered || style == "ordered" {
				marker = "ordered"
			}
		}

		content := item.Content
		if blockType == "checklist" {
			content = item.Text
		}
		collapsed := false
		if blockType == "toggle-list" {
			content, collapsed = stripLegacyToggleGlyph(content)
		}
		data := map[string]any{
			"marker":  marker,
			"depth":   depth,
			"content": content,
		}
		if marker == "check" {
			data["checked"] = item.Checked
		}
		if marker == "toggle" {
			data["collapsed"] = collapsed
		}

		block := map[string]any{"type": "list-item", "data": data}
		if *first {
			block["tunes"] = cloneJSONMap(tunes)
			*first = false
		} else {
			block["tunes"] = map[string]any{"flowBlock": freshFlowBlock(createdAt)}
		}
		*out = append(*out, block)

		if len(item.Items) > 0 {
			flattenLegacyItems(item.Items, blockType, "", depth+1, createdAt, nil, new(bool), out)
		}
	}
}

func legacyItems(data any) ([]legacyListItem, error) {
	fields, ok := data.(map[string]any)
	if !ok {
		return nil, nil
	}
	raw, ok := fields["items"]
	if !ok || raw == nil {
		return nil, nil
	}
	encoded, err := json.Marshal(raw)
	if err != nil {
		return nil, fmt.Errorf("read legacy list items: %w", err)
	}
	var items []legacyListItem
	if err := json.Unmarshal(encoded, &items); err != nil {
		return nil, fmt.Errorf("decode legacy list items: %w", err)
	}
	return items, nil
}

func blockData(block map[string]any) map[string]any {
	data, _ := block["data"].(map[string]any)
	return data
}

func legacyCreatedAt(block map[string]any, fallback string) string {
	tunes, _ := block["tunes"].(map[string]any)
	flowBlock, _ := tunes["flowBlock"].(map[string]any)
	if value, ok := flowBlock["createdAt"].(string); ok && value != "" {
		return value
	}
	if fallback != "" {
		return fallback
	}
	return time.Now().UTC().Format(time.RFC3339Nano)
}

func freshFlowBlock(createdAt string) map[string]any {
	id, err := newBlockID()
	if err != nil || id == "" {
		id = fmt.Sprintf("block-%d", time.Now().UnixNano())
	}
	return map[string]any{"blockId": id, "createdAt": createdAt}
}

func cloneJSONMap(source map[string]any) map[string]any {
	if len(source) == 0 {
		return nil
	}
	encoded, err := json.Marshal(source)
	if err != nil {
		return nil
	}
	var clone map[string]any
	if err := json.Unmarshal(encoded, &clone); err != nil {
		return nil
	}
	return clone
}

func stripLegacyToggleGlyph(content string) (string, bool) {
	trimmed := content
	for len(trimmed) > 0 && (trimmed[0] == ' ' || trimmed[0] == '\t') {
		trimmed = trimmed[1:]
	}
	if len(trimmed) == 0 {
		return content, false
	}
	if strings.HasPrefix(trimmed, "▸") {
		return trimLeadingSpace(strings.TrimPrefix(trimmed, "▸")), true
	}
	if strings.HasPrefix(trimmed, "▾") {
		return trimLeadingSpace(strings.TrimPrefix(trimmed, "▾")), false
	}
	return content, false
}

func trimLeadingSpace(value string) string {
	for len(value) > 0 && (value[0] == ' ' || value[0] == '\t') {
		value = value[1:]
	}
	return value
}

func stringValue(data map[string]any, key string) string {
	if data == nil {
		return ""
	}
	value, _ := data[key].(string)
	return value
}
