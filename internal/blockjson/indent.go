package blockjson

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/yuin/goldmark/ast"
)

// Per-block indentation for blocks that have no nesting model of their own
// (tables, images, diagrams, code, quotes, paragraphs). The level lives in the
// `flowIndent` tune; markdown cannot express it on the block itself — indenting
// a table by four spaces turns it into a code block — so a marker line travels
// with the block and is consumed on parse:
//
//	<!-- flow-indent: 2 -->
//	| a | b |
//
// The frontend codec mirrors this convention in `blockEditor/blockIndent.ts`.
const (
	// IndentTuneName is the tune channel the level is stored in.
	IndentTuneName = "flowIndent"

	// MaxBlockIndent caps the level the editor offers (0–6).
	MaxBlockIndent = 6

	indentMarkerFormat = "<!-- flow-indent: %d -->"
)

var indentMarkerPattern = regexp.MustCompile(`^<!--\s*flow-indent:\s*(\d+)\s*-->$`)

func clampIndent(level int) int {
	if level < 0 {
		return 0
	}
	if level > MaxBlockIndent {
		return MaxBlockIndent
	}
	return level
}

// blockIndentLevel reads the level a block's tune carries (0 when unusable).
func blockIndentLevel(block Block) int {
	tune, ok := block.Tunes[IndentTuneName].(map[string]any)
	if !ok {
		return 0
	}
	return clampIndent(dataInt(tune, "indent"))
}

// indentMarker renders the marker line for a level.
func indentMarker(level int) string {
	return fmt.Sprintf(indentMarkerFormat, clampIndent(level))
}

// parseIndentMarker reports whether a line is an indent marker, and its level.
func parseIndentMarker(text string) (int, bool) {
	match := indentMarkerPattern.FindStringSubmatch(strings.TrimSpace(text))
	if match == nil {
		return 0, false
	}
	level, err := strconv.Atoi(match[1])
	if err != nil {
		return 0, false
	}
	return clampIndent(level), true
}

// indentMarkerForNode reports whether a parsed node is an indent marker line.
// Goldmark parses a standalone HTML comment as its own raw HTML block, which is
// why the marker never reaches the raw-markdown fallback.
func indentMarkerForNode(node ast.Node, source []byte) (int, bool) {
	if node.Kind() != ast.KindHTMLBlock {
		return 0, false
	}
	return parseIndentMarker(linesValue(node, source))
}

// applyIndentTune records an indent level on a block's tune data, keeping any
// tune data the block already carries.
func applyIndentTune(block *Block, level int) {
	level = clampIndent(level)
	if level == 0 {
		return
	}
	if block.Tunes == nil {
		block.Tunes = map[string]any{}
	}
	tune, ok := block.Tunes[IndentTuneName].(map[string]any)
	if !ok || tune == nil {
		tune = map[string]any{}
	}
	tune["indent"] = level
	block.Tunes[IndentTuneName] = tune
}
