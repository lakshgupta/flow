package blockjson

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/yuin/goldmark/ast"
)

// Resized images keep their width in the `flowImageSize` tune, because the
// image tool's data shape belongs to the package and Markdown's `![alt](url)`
// has no width. Both codecs carry it on a marker line before the image, the
// same way block indentation travels:
//
//	<!-- flow-image-width: 60 -->
//	![alt](url)
//
// The frontend codec mirrors this convention in `blockEditor/imageWidth.ts`.
const (
	// ImageWidthTuneName is the tune channel the width is stored in.
	ImageWidthTuneName = "flowImageSize"

	// MinImageWidth is the narrowest width the editor offers, as a percentage
	// of the image column.
	MinImageWidth = 15

	// MaxImageWidth is the full column width.
	MaxImageWidth = 100

	imageWidthMarkerFormat = "<!-- flow-image-width: %d -->"
)

var imageWidthMarkerPattern = regexp.MustCompile(`^<!--\s*flow-image-width:\s*(\d+)\s*-->$`)

// clampImageWidth maps a stored width to the tune's range: 0 means the image's
// natural size, anything else is clamped to 15–100.
func clampImageWidth(width int) int {
	if width <= 0 {
		return 0
	}
	if width < MinImageWidth {
		return MinImageWidth
	}
	if width > MaxImageWidth {
		return MaxImageWidth
	}
	return width
}

// imageWidthLevel reads the width an image block's tune carries. Other block
// types never carry one, even if stale tune data is present.
func imageWidthLevel(block Block) int {
	if block.Type != "image" {
		return 0
	}
	tune, ok := block.Tunes[ImageWidthTuneName].(map[string]any)
	if !ok {
		return 0
	}
	return clampImageWidth(dataInt(tune, "width"))
}

// imageWidthMarker renders the marker line for a width.
func imageWidthMarker(width int) string {
	return fmt.Sprintf(imageWidthMarkerFormat, clampImageWidth(width))
}

// parseImageWidthMarker reports whether a line is an image-width marker, and
// its width.
func parseImageWidthMarker(text string) (int, bool) {
	match := imageWidthMarkerPattern.FindStringSubmatch(strings.TrimSpace(text))
	if match == nil {
		return 0, false
	}
	width, err := strconv.Atoi(match[1])
	if err != nil {
		return 0, false
	}
	return clampImageWidth(width), true
}

// imageWidthMarkerForNode reports whether a parsed node is an image-width
// marker line. Goldmark parses a standalone HTML comment as its own raw HTML
// block, which is why the marker never reaches the raw-markdown fallback.
func imageWidthMarkerForNode(node ast.Node, source []byte) (int, bool) {
	if node.Kind() != ast.KindHTMLBlock {
		return 0, false
	}
	return parseImageWidthMarker(linesValue(node, source))
}

// applyImageWidthTune records a width on an image block's tune data, keeping
// any tune data the block already carries.
func applyImageWidthTune(block *Block, width int) {
	width = clampImageWidth(width)
	if width == 0 || block.Type != "image" {
		return
	}
	if block.Tunes == nil {
		block.Tunes = map[string]any{}
	}
	tune, ok := block.Tunes[ImageWidthTuneName].(map[string]any)
	if !ok || tune == nil {
		tune = map[string]any{}
	}
	tune["width"] = width
	block.Tunes[ImageWidthTuneName] = tune
}
