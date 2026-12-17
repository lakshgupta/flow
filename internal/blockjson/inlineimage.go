package blockjson

import (
	"regexp"
	"strconv"
	"strings"
)

// A picture inside a block's own text (an image in a list item's content) has
// no block and no tune, so its width lives on the `<img>` element itself, as a
// percentage of the item's text column. Markdown's `![alt](url)` has no width,
// so a resized inline picture travels as raw inline HTML whose `style` holds
// nothing but the width:
//
//	<img src="/a.png" alt="pic" style="width: 40%">
//
// An unchanged picture keeps the markdown form. The frontend codec mirrors this
// convention in `blockEditor/imageWidth.ts`.
var inlineImageWidthPattern = regexp.MustCompile(`(?i)(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)\s*%`)

// parseInlineImageWidth returns the width percentage a style declares, or 0
// when it declares none.
func parseInlineImageWidth(style string) int {
	match := inlineImageWidthPattern.FindStringSubmatch(style)
	if match == nil {
		return 0
	}
	value, err := strconv.ParseFloat(match[1], 64)
	if err != nil {
		return 0
	}
	return clampImageWidth(int(value + 0.5))
}

// escapeAttribute escapes an attribute value for the HTML the codec writes.
func escapeAttribute(value string) string {
	value = strings.ReplaceAll(value, "&", "&amp;")
	value = strings.ReplaceAll(value, `"`, "&quot;")
	value = strings.ReplaceAll(value, "<", "&lt;")
	return strings.ReplaceAll(value, ">", "&gt;")
}

// inlineImageHTML is the inline HTML form of a picture, with its width when it
// has one. The width is always written; the markdown form covers the rest.
func inlineImageHTML(src, alt string, width int) string {
	attributes := `src="` + escapeAttribute(src) + `" alt="` + escapeAttribute(alt) + `"`
	level := clampImageWidth(width)
	return `<img ` + attributes + ` style="width: ` + strconv.Itoa(level) + `%">`
}

// inlineImageFromNode returns the inline HTML form of a parsed `img` element
// that carries a width, or false when the element is a plain picture (markdown
// form) or holds anything the codec does not own.
func inlineImageFromNode(node *htmlNode) (string, bool) {
	for key := range node.attrs {
		switch key {
		case "src", "alt", "style":
		default:
			return "", false
		}
	}
	src := unescapeHTML(node.attrs["src"])
	if src == "" {
		return "", false
	}
	width := parseInlineImageWidth(node.attrs["style"])
	if width == 0 {
		return "", false
	}
	return inlineImageHTML(src, unescapeHTML(node.attrs["alt"]), width), true
}

// inlineImageFromAttributes is inlineImageFromNode for a raw inline tag's
// attributes string. Unknown attributes, a missing source and a style without a
// width all report false, so such a tag stays literal text.
func inlineImageFromAttributes(attributes string) (string, bool) {
	name, attrs := parseTag("img " + strings.TrimSpace(attributes))
	if name != "img" {
		return "", false
	}
	return inlineImageFromNode(&htmlNode{attrs: attrs})
}
