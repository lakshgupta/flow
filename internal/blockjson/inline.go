package blockjson

import (
	"regexp"
	"strings"
)

// inkColorPattern matches the colour value the inline text-colour tool stores:
// a flow ink palette token, never a resolved hex value (see
// docs/architecture.md, "Inline formatting (selection toolbar)"). The codec
// accepts any `--flow-ink-*` name rather than a list of tones, so retiring or
// renaming a tone cannot turn existing documents into literal text.
var inkColorPattern = regexp.MustCompile(`^var\(\s*--flow-ink-[a-z0-9-]+\s*\)$`)

// soleStyleAttributePattern matches an attributes string that is exactly one
// quoted `style` declaration.
var soleStyleAttributePattern = regexp.MustCompile(`^style\s*=\s*("([^"]*)"|'([^']*)')$`)

// colorFromStyle returns the first `color` declaration of a style attribute and
// reports whether one was found. Other declarations are ignored: the codec
// stores a colour span with nothing but its colour, so the rest is dropped at
// the boundary.
func colorFromStyle(style string) (string, bool) {
	for _, declaration := range strings.Split(style, ";") {
		name, value, found := strings.Cut(declaration, ":")
		if !found || !strings.EqualFold(strings.TrimSpace(name), "color") {
			continue
		}
		value = strings.TrimSpace(value)
		if value == "" {
			return "", false
		}
		return value, true
	}
	return "", false
}

// inkColorFromAttributes returns the flow ink colour of an attributes string
// that is exactly one `style` attribute painting a palette token.
func inkColorFromAttributes(attributes string) (string, bool) {
	match := soleStyleAttributePattern.FindStringSubmatch(strings.TrimSpace(attributes))
	if match == nil {
		return "", false
	}
	style := match[2]
	if match[3] != "" {
		style = match[3]
	}
	color, ok := colorFromStyle(style)
	if !ok || !inkColorPattern.MatchString(color) {
		return "", false
	}
	return color, true
}

// inkColorFromNode returns the flow ink colour of a parsed span element that
// carries a style attribute and no other attribute.
func inkColorFromNode(node *htmlNode) (string, bool) {
	if len(node.attrs) != 1 {
		return "", false
	}
	style, ok := node.attrs["style"]
	if !ok {
		return "", false
	}
	color, ok := colorFromStyle(style)
	if !ok || !inkColorPattern.MatchString(color) {
		return "", false
	}
	return color, true
}

// escapeHTML escapes text for safe use as an HTML fragment, matching the
// frontend converter (ampersand first).
func escapeHTML(text string) string {
	text = strings.ReplaceAll(text, "&", "&amp;")
	text = strings.ReplaceAll(text, "<", "&lt;")
	text = strings.ReplaceAll(text, ">", "&gt;")
	return text
}

// escapeHref escapes a link destination so the fragment is valid both as
// innerHTML and when re-serialized by contenteditable.
func escapeHref(href string) string {
	href = strings.ReplaceAll(href, "&", "&amp;")
	href = strings.ReplaceAll(href, `"`, "%22")
	return href
}

// unescapeHTML reverses escapeHTML; &amp; is handled last so an escaped
// ampersand is not decoded twice.
func unescapeHTML(text string) string {
	text = strings.ReplaceAll(text, "&lt;", "<")
	text = strings.ReplaceAll(text, "&gt;", ">")
	text = strings.ReplaceAll(text, "&quot;", `"`)
	text = strings.ReplaceAll(text, "&#39;", "'")
	text = strings.ReplaceAll(text, "&amp;", "&")
	return text
}

// htmlNode is a minimal parsed HTML element/text node.
type htmlNode struct {
	tag      string
	attrs    map[string]string
	text     string
	children []*htmlNode
}

var voidTags = map[string]struct{}{
	"br": {}, "hr": {}, "img": {}, "input": {},
}

// htmlInlineToMarkdown converts an Editor.js inline HTML fragment back to
// markdown spans. Only the tags the codec emits are interpreted; anything else
// is unwrapped to its content.
func htmlInlineToMarkdown(html string) string {
	if html == "" {
		return ""
	}
	return collapseRedundantSpaces(convertHTMLNodes(parseHTMLFragment(html)))
}

func parseHTMLFragment(input string) []*htmlNode {
	root := &htmlNode{}
	stack := []*htmlNode{root}
	index := 0

	for index < len(input) {
		if input[index] != '<' {
			next := strings.IndexByte(input[index:], '<')
			if next < 0 {
				appendText(stack[len(stack)-1], input[index:])
				break
			}
			appendText(stack[len(stack)-1], input[index:index+next])
			index += next
			continue
		}

		end := strings.IndexByte(input[index:], '>')
		if end < 0 {
			appendText(stack[len(stack)-1], input[index:])
			break
		}
		raw := input[index+1 : index+end]
		index += end + 1

		if strings.HasPrefix(raw, "/") {
			if len(stack) > 1 {
				stack = stack[:len(stack)-1]
			}
			continue
		}

		selfClosing := strings.HasSuffix(raw, "/")
		if selfClosing {
			raw = strings.TrimSuffix(raw, "/")
		}
		name, attrs := parseTag(raw)
		node := &htmlNode{tag: name, attrs: attrs}
		parent := stack[len(stack)-1]
		parent.children = append(parent.children, node)

		if !selfClosing {
			if _, isVoid := voidTags[name]; !isVoid {
				stack = append(stack, node)
			}
		}
	}

	return root.children
}

// parseTag splits a tag's raw inner text into its name and attributes.
//
// The scan tracks the active quote instead of splitting on whitespace, because
// an attribute value may contain spaces — a colour span's
// `style="color: var(--flow-ink-red)"` would otherwise be cut in half and the
// colour lost on export. Valueless attributes are skipped, as before.
func parseTag(raw string) (string, map[string]string) {
	raw = strings.TrimSpace(raw)
	nameEnd := strings.IndexAny(raw, " \t\r\n")
	name := raw
	attributes := ""
	if nameEnd >= 0 {
		name = raw[:nameEnd]
		attributes = raw[nameEnd+1:]
	}

	attrs := map[string]string{}
	index := 0
	for index < len(attributes) {
		for index < len(attributes) && isHTMLSpace(attributes[index]) {
			index++
		}
		keyStart := index
		for index < len(attributes) && attributes[index] != '=' && !isHTMLSpace(attributes[index]) {
			index++
		}
		key := attributes[keyStart:index]
		for index < len(attributes) && isHTMLSpace(attributes[index]) {
			index++
		}
		if index >= len(attributes) || attributes[index] != '=' {
			continue
		}
		index++
		for index < len(attributes) && isHTMLSpace(attributes[index]) {
			index++
		}

		value := ""
		if index < len(attributes) && (attributes[index] == '"' || attributes[index] == '\'') {
			quote := attributes[index]
			index++
			valueStart := index
			for index < len(attributes) && attributes[index] != quote {
				index++
			}
			value = attributes[valueStart:index]
			if index < len(attributes) {
				index++
			}
		} else {
			valueStart := index
			for index < len(attributes) && !isHTMLSpace(attributes[index]) {
				index++
			}
			value = attributes[valueStart:index]
		}

		if key != "" {
			attrs[strings.ToLower(key)] = value
		}
	}

	if name == "" {
		return "", attrs
	}
	return strings.ToLower(name), attrs
}

func isHTMLSpace(char byte) bool {
	return char == ' ' || char == '\t' || char == '\r' || char == '\n' || char == '\f'
}

func appendText(parent *htmlNode, raw string) {
	if raw == "" {
		return
	}
	parent.children = append(parent.children, &htmlNode{text: unescapeHTML(raw)})
}

func convertHTMLNodes(nodes []*htmlNode) string {
	var builder strings.Builder
	for _, node := range nodes {
		builder.WriteString(convertHTMLNode(node))
	}
	return builder.String()
}

func convertHTMLNode(node *htmlNode) string {
	if node.tag == "" {
		return node.text
	}

	switch node.tag {
	case "br":
		return "  \n"
	case "img":
		// A picture inside a list item's text: markdown has an inline image
		// form, so the export parses back to the same picture. A resized one
		// keeps its width as raw inline HTML, which has room for it.
		if inline, ok := inlineImageFromNode(node); ok {
			return inline
		}
		return "![" + node.attrs["alt"] + "](" + node.attrs["src"] + ")"
	case "b", "strong":
		return wrapEmphasis(convertHTMLNodes(node.children), "**")
	case "i", "em":
		return wrapEmphasis(convertHTMLNodes(node.children), "*")
	case "s", "del", "strike":
		return wrapEmphasis(convertHTMLNodes(node.children), "~~")
	case "code":
		inner := rawNodeText(node)
		if inner == "" {
			return ""
		}
		return codeSpan(inner)
	case "mark":
		// Highlight travels as raw inline HTML: markdown has no mark of its own.
		return "<mark>" + convertHTMLNodes(node.children) + "</mark>"
	case "u":
		return "<u>" + convertHTMLNodes(node.children) + "</u>"
	case "span":
		// A colour span is kept only when it paints a flow ink token; any other
		// span is unwrapped like before, and every declaration but the colour is
		// dropped.
		if color, ok := inkColorFromNode(node); ok {
			return `<span style="color: ` + color + `">` + convertHTMLNodes(node.children) + `</span>`
		}
		return convertHTMLNodes(node.children)
	case "a":
		label := convertHTMLNodes(node.children)
		return "[" + label + "](" + node.attrs["href"] + ")"
	default:
		return convertHTMLNodes(node.children)
	}
}

// wrapEmphasis moves surrounding whitespace outside the emphasis markers so
// `foo<b> bar</b>` becomes `foo **bar**` rather than `foo ** bar**`.
func wrapEmphasis(inner string, marker string) string {
	leading := inner[:len(inner)-len(strings.TrimLeft(inner, " \t\r\n"))]
	trailing := inner[len(strings.TrimRight(inner, " \t\r\n")):]
	core := strings.TrimSpace(inner)
	if core == "" {
		return leading + trailing
	}
	return leading + marker + core + marker + trailing
}

// codeSpan wraps inline code content in a backtick fence longer than any run
// inside it, padding when the content begins or ends with a backtick or with a
// space. Without this a span such as `<code>```</code>` would serialize to a
// broken fence and stop round-tripping. The result is a CommonMark code span
// whose parse yields exactly `content`.
func codeSpan(content string) string {
	longest := 0
	run := 0
	for _, r := range content {
		if r == '`' {
			run++
			if run > longest {
				longest = run
			}
			continue
		}
		run = 0
	}

	fence := strings.Repeat("`", longest+1)
	padded := content
	if strings.HasPrefix(content, "`") || strings.HasSuffix(content, "`") ||
		(strings.HasPrefix(content, " ") && strings.HasSuffix(content, " ")) {
		if strings.TrimSpace(content) != "" {
			padded = " " + content + " "
		}
	}
	return fence + padded + fence
}

func rawNodeText(node *htmlNode) string {
	var builder strings.Builder
	var walk func(*htmlNode)
	walk = func(current *htmlNode) {
		if current.tag == "" {
			builder.WriteString(current.text)
			return
		}
		for _, child := range current.children {
			walk(child)
		}
	}
	for _, child := range node.children {
		walk(child)
	}
	return builder.String()
}

// collapseRedundantSpaces collapses runs of two or more spaces introduced by
// contenteditable whitespace, while leaving code spans untouched. Line-leading
// spaces (indentation) and runs before a newline (hard breaks) are preserved.
//
// Code spans are located by matching backtick runs (a span opens with N
// backticks and closes at the next run of exactly N), so multi-backtick fences
// produced by codeSpan are protected too.
func collapseRedundantSpaces(markdown string) string {
	var builder strings.Builder
	index := 0
	for index < len(markdown) {
		if markdown[index] != '`' {
			next := strings.IndexByte(markdown[index:], '`')
			if next < 0 {
				builder.WriteString(collapseSpaces(markdown[index:]))
				break
			}
			builder.WriteString(collapseSpaces(markdown[index : index+next]))
			index += next
			continue
		}

		open := backtickRun(markdown, index)
		closing := -1
		for scan := index + open; scan < len(markdown); {
			if markdown[scan] != '`' {
				scan++
				continue
			}
			runLength := backtickRun(markdown, scan)
			if runLength == open {
				closing = scan
				break
			}
			scan += runLength
		}
		if closing < 0 {
			builder.WriteString(markdown[index:])
			break
		}
		builder.WriteString(markdown[index : closing+open])
		index = closing + open
	}
	return builder.String()
}

// backtickRun returns the length of the backtick run starting at index.
func backtickRun(value string, index int) int {
	run := 0
	for index+run < len(value) && value[index+run] == '`' {
		run++
	}
	return run
}

func collapseSpaces(segment string) string {
	var builder strings.Builder
	run := 0
	runStart := 0
	flush := func(end int) {
		if run >= 2 {
			previousIsSpace := runStart == 0 || segment[runStart-1] == ' ' || segment[runStart-1] == '\n' || segment[runStart-1] == '\t'
			nextIsNewline := end < len(segment) && (segment[end] == '\n' || segment[end] == '\r')
			if !previousIsSpace && !nextIsNewline {
				builder.WriteByte(' ')
			} else {
				builder.WriteString(segment[runStart:end])
			}
			return
		}
		builder.WriteString(segment[runStart:end])
	}

	for i := 0; i < len(segment); i++ {
		if segment[i] == ' ' {
			if run == 0 {
				runStart = i
			}
			run++
			continue
		}
		if run > 0 {
			flush(i)
			run = 0
		}
		builder.WriteByte(segment[i])
	}
	if run > 0 {
		flush(len(segment))
	}
	return builder.String()
}
