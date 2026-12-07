package blockjson

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/yuin/goldmark/ast"
)

// Image alignment lives in the same `flowImageSize` tune as the width:
// `{ align: "left" | "center" | "full" }`. Markdown cannot express it, so a
// marker line travels with the image; `left` (the default) writes none.
//
//	<!-- flow-image-align: center -->
//	![alt](url)
//
// The frontend codec mirrors this convention in `blockEditor/imageWidth.ts`.
const (
	// ImageAlignLeft is the default: the image sits on the column's left edge.
	ImageAlignLeft = "left"
	// ImageAlignCenter centers the image inside the column.
	ImageAlignCenter = "center"
	// ImageAlignFull stretches the image across the column.
	ImageAlignFull = "full"

	imageAlignMarkerFormat = "<!-- flow-image-align: %s -->"
)

var imageAlignMarkerPattern = regexp.MustCompile(`^<!--\s*flow-image-align:\s*(left|center|full)\s*-->$`)

// normalizeImageAlign maps any value to a known alignment; unknown values fall
// back to the default.
func normalizeImageAlign(value string) string {
	switch value {
	case ImageAlignCenter, ImageAlignFull:
		return value
	default:
		return ImageAlignLeft
	}
}

// imageAlignLevel reads the alignment an image block's tune carries. Other
// block types never carry one.
func imageAlignLevel(block Block) string {
	if block.Type != "image" {
		return ImageAlignLeft
	}
	tune, ok := block.Tunes[ImageWidthTuneName].(map[string]any)
	if !ok {
		return ImageAlignLeft
	}
	align, _ := tune["align"].(string)
	return normalizeImageAlign(align)
}

// imageAlignMarker renders the marker line for an alignment.
func imageAlignMarker(align string) string {
	return fmt.Sprintf(imageAlignMarkerFormat, normalizeImageAlign(align))
}

// parseImageAlignMarker reports whether a line is an alignment marker, and its
// alignment.
func parseImageAlignMarker(text string) (string, bool) {
	match := imageAlignMarkerPattern.FindStringSubmatch(strings.TrimSpace(text))
	if match == nil {
		return "", false
	}
	return normalizeImageAlign(match[1]), true
}

// imageAlignMarkerForNode reports whether a parsed node is a raw HTML block
// carrying an image-alignment marker.
func imageAlignMarkerForNode(node ast.Node, source []byte) (string, bool) {
	if node.Kind() != ast.KindHTMLBlock {
		return "", false
	}
	return parseImageAlignMarker(linesValue(node, source))
}

// applyImageAlignTune records an alignment on an image block's tune data,
// keeping any tune data the block already carries.
func applyImageAlignTune(block *Block, align string) {
	align = normalizeImageAlign(align)
	if align == ImageAlignLeft || block.Type != "image" {
		return
	}
	if block.Tunes == nil {
		block.Tunes = map[string]any{}
	}
	tune, ok := block.Tunes[ImageWidthTuneName].(map[string]any)
	if !ok || tune == nil {
		tune = map[string]any{}
	}
	tune["align"] = align
	block.Tunes[ImageWidthTuneName] = tune
}
