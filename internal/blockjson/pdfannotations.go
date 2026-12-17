package blockjson

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"

	"github.com/yuin/goldmark/ast"
)

// A `pdf` block stores the file it shows plus the reader's own state: the zoom
// percentage, the reader height and its highlights. Markdown has one link for a
// PDF and no room for any of that, so the state travels on a marker line before
// the link, like the image width and indent markers:
//
//	<!-- flow-pdf: {"height":520,"highlights":[…],"zoom":125} -->
//	[report.pdf](/api/files?path=report.pdf)
//
// The marker is consumed on parse and emitted on serialize, so
// `flow export` → `flow import` keeps the reader state. The frontend codec
// mirrors this in `blockEditor/pdfAnnotations.ts`; both write the same key
// order (alphabetical) so the two outputs are identical for the same block.
const (
	// PdfMinZoom is the narrowest zoom the reader offers, as a percentage of
	// the page's own size.
	PdfMinZoom = 50

	// PdfMaxZoom is the widest zoom.
	PdfMaxZoom = 400

	// PdfMinHeight and PdfMaxHeight bound the reader height in pixels.
	PdfMinHeight = 240
	PdfMaxHeight = 1200

	// PdfDefaultHeight is the reader height a block starts with.
	PdfDefaultHeight = 520

	pdfMarkerFormat = "<!-- flow-pdf: %s -->"
)

var pdfMarkerPattern = regexp.MustCompile(`^<!--\s*flow-pdf:\s*(\{[\s\S]*\})\s*-->$`)

// clampPdfZoom maps a stored zoom to the reader's range: 0 means "fit the
// column", anything else is clamped to 50–400.
func clampPdfZoom(zoom int) int {
	if zoom <= 0 {
		return 0
	}
	if zoom < PdfMinZoom {
		return PdfMinZoom
	}
	if zoom > PdfMaxZoom {
		return PdfMaxZoom
	}
	return zoom
}

// clampPdfHeight maps a stored height to the reader's range; 0 means the
// reader height is not stored at all.
func clampPdfHeight(height int) int {
	if height <= 0 {
		return 0
	}
	if height < PdfMinHeight {
		return PdfMinHeight
	}
	if height > PdfMaxHeight {
		return PdfMaxHeight
	}
	return height
}

// numberValue reads a JSON number (or a numeric string) as a float.
func numberValue(value any) (float64, bool) {
	switch typed := value.(type) {
	case float64:
		return typed, true
	case float32:
		return float64(typed), true
	case int:
		return float64(typed), true
	case int64:
		return float64(typed), true
	case json.Number:
		parsed, err := typed.Float64()
		return parsed, err == nil
	case string:
		parsed, err := strconv.ParseFloat(strings.TrimSpace(typed), 64)
		return parsed, err == nil
	default:
		return 0, false
	}
}

func clamp01(value float64) float64 {
	return math.Min(1, math.Max(0, value))
}

// normalizePdfRect clamps one rectangle to its page; ok is false when the rect
// has no area.
func normalizePdfRect(value any) (map[string]any, bool) {
	raw, ok := value.(map[string]any)
	if !ok {
		return nil, false
	}
	x, okX := numberValue(raw["x"])
	y, okY := numberValue(raw["y"])
	w, okW := numberValue(raw["w"])
	h, okH := numberValue(raw["h"])
	if !okX || !okY || !okW || !okH {
		return nil, false
	}
	x, y, w, h = clamp01(x), clamp01(y), clamp01(w), clamp01(h)
	if w <= 0 || h <= 0 {
		return nil, false
	}
	// Keys in the order the frontend writes them: h, w, x, y (alphabetical, so
	// both codecs produce the same JSON).
	return map[string]any{"h": h, "w": w, "x": x, "y": y}, true
}

func normalizePdfHighlightColor(value any) string {
	if color, ok := value.(string); ok {
		if color == "green" || color == "blue" || color == "amber" {
			return color
		}
	}
	return "amber"
}

// anyList accepts both the JSON form of a list (`[]any`) and the typed form a
// parsed block carries (`[]map[string]any`), so a block that was parsed once and
// serialized again keeps its highlights.
func anyList(value any) ([]any, bool) {
	switch typed := value.(type) {
	case []any:
		return typed, true
	case []map[string]any:
		list := make([]any, len(typed))
		for index, entry := range typed {
			list[index] = entry
		}
		return list, true
	default:
		return nil, false
	}
}

// normalizePdfHighlights clamps a stored highlight list, dropping entries with
// no page or no usable rectangle.
func normalizePdfHighlights(value any) []map[string]any {
	list, ok := anyList(value)
	if !ok {
		return nil
	}
	highlights := make([]map[string]any, 0, len(list))
	seen := map[string]bool{}
	for _, entry := range list {
		raw, ok := entry.(map[string]any)
		if !ok {
			continue
		}
		page, ok := numberValue(raw["page"])
		if !ok || page < 1 {
			continue
		}
		id, _ := raw["id"].(string)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		highlight := map[string]any{
			"color": normalizePdfHighlightColor(raw["color"]),
			"id":    id,
			"page":  int(math.Round(page)),
		}
		if text, ok := raw["text"].(string); ok {
			highlight["text"] = text
		}
		if note, ok := raw["note"].(string); ok && strings.TrimSpace(note) != "" {
			highlight["note"] = note
		}
		rects := make([]map[string]any, 0)
		if rawRects, ok := anyList(raw["rects"]); ok {
			for _, rect := range rawRects {
				if normalized, ok := normalizePdfRect(rect); ok {
					rects = append(rects, normalized)
				}
			}
		}
		if len(rects) == 0 {
			continue
		}
		highlight["rects"] = rects
		highlights = append(highlights, highlight)
	}
	return highlights
}

// pdfAnnotationsFromData reads the reader state a block carries.
func pdfAnnotationsFromData(data map[string]any) map[string]any {
	annotations := map[string]any{}
	if zoom, ok := numberValue(data["zoom"]); ok {
		if clamped := clampPdfZoom(int(math.Round(zoom))); clamped > 0 {
			annotations["zoom"] = clamped
		}
	}
	if height, ok := numberValue(data["height"]); ok {
		if clamped := clampPdfHeight(int(math.Round(height))); clamped > 0 {
			annotations["height"] = clamped
		}
	}
	if highlights := normalizePdfHighlights(data["highlights"]); len(highlights) > 0 {
		annotations["highlights"] = highlights
	}
	return annotations
}

// pdfAnnotationsMarker renders the marker line for a block, or reports false
// when the block carries only the defaults.
func pdfAnnotationsMarker(data map[string]any) (string, bool) {
	annotations := pdfAnnotationsFromData(data)
	if len(annotations) == 0 {
		return "", false
	}
	encoded, err := json.Marshal(annotations)
	if err != nil {
		return "", false
	}
	return fmt.Sprintf(pdfMarkerFormat, encoded), true
}

// parsePdfAnnotationsMarker reports whether a line is a PDF annotation marker,
// and the reader state it declares.
func parsePdfAnnotationsMarker(text string) (map[string]any, bool) {
	match := pdfMarkerPattern.FindStringSubmatch(strings.TrimSpace(text))
	if match == nil {
		return nil, false
	}
	var raw map[string]any
	if err := json.Unmarshal([]byte(match[1]), &raw); err != nil {
		return nil, true
	}
	return pdfAnnotationsFromData(raw), true
}

// pdfAnnotationsMarkerForNode reports whether a parsed node is a raw HTML block
// carrying a PDF annotation marker.
func pdfAnnotationsMarkerForNode(node ast.Node, source []byte) (map[string]any, bool) {
	if node.Kind() != ast.KindHTMLBlock {
		return nil, false
	}
	return parsePdfAnnotationsMarker(linesValue(node, source))
}

// applyPdfAnnotations records the reader state on a PDF block's data, keeping
// everything else the block carries.
func applyPdfAnnotations(block *Block, annotations map[string]any) {
	if block.Type != "pdf" || len(annotations) == 0 {
		return
	}
	if block.Data == nil {
		block.Data = map[string]any{}
	}
	for key, value := range annotations {
		block.Data[key] = value
	}
}
