package blockjson

import (
	"net/url"
	"regexp"
	"strings"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	east "github.com/yuin/goldmark/extension/ast"
	"github.com/yuin/goldmark/text"
)

// TaskList is intentionally NOT enabled: task markers are detected textually so
// the codec controls checkbox nesting rather than goldmark's flat checkbox
// node. Tables and strikethrough match the frontend remark-gfm behavior.
var markdownParser = goldmark.New(
	goldmark.WithExtensions(extension.Table, extension.Strikethrough),
)

var checkboxPattern = regexp.MustCompile(`^\[([ xX])\]\s*`)

func parseMarkdown(markdown string) []Block {
	if strings.TrimSpace(markdown) == "" {
		return []Block{paragraphBlock("")}
	}

	source := []byte(markdown)
	document := markdownParser.Parser().Parse(text.NewReader(source))

	blocks := make([]Block, 0)
	pendingIndent := 0
	pendingImageWidth := 0
	pendingImageAlign := ""
	var pendingPdf map[string]any
	for child := document.FirstChild(); child != nil; child = child.NextSibling() {
		// Marker comments belong to the block after them, not to a block.
		if level, ok := indentMarkerForNode(child, source); ok {
			pendingIndent = level
			continue
		}
		if width, ok := imageWidthMarkerForNode(child, source); ok {
			pendingImageWidth = width
			continue
		}
		if align, ok := imageAlignMarkerForNode(child, source); ok {
			pendingImageAlign = align
			continue
		}
		if annotations, ok := pdfAnnotationsMarkerForNode(child, source); ok {
			pendingPdf = annotations
			continue
		}
		produced := blocksForNode(child, source)
		if len(produced) > 0 {
			if pendingPdf != nil {
				applyPdfAnnotations(&produced[0], pendingPdf)
				pendingPdf = nil
			}
			if pendingIndent > 0 {
				applyIndentTune(&produced[0], pendingIndent)
				pendingIndent = 0
			}
			if pendingImageWidth > 0 {
				applyImageWidthTune(&produced[0], pendingImageWidth)
				pendingImageWidth = 0
			}
			if pendingImageAlign != "" {
				applyImageAlignTune(&produced[0], pendingImageAlign)
				pendingImageAlign = ""
			}
		}
		blocks = append(blocks, produced...)
	}
	if len(blocks) == 0 {
		blocks = append(blocks, paragraphBlock(""))
	}
	return blocks
}

func blocksForNode(node ast.Node, source []byte) []Block {
	switch node.Kind() {
	case ast.KindParagraph, ast.KindTextBlock:
		return []Block{paragraphFromNode(node, source)}
	case ast.KindHeading:
		return []Block{headingFromNode(node.(*ast.Heading), source)}
	case ast.KindList:
		return listItemBlocksFromList(node.(*ast.List), source)
	case ast.KindBlockquote:
		return []Block{quoteFromNode(node, source)}
	case ast.KindFencedCodeBlock:
		return []Block{fencedCodeFromNode(node.(*ast.FencedCodeBlock), source)}
	case ast.KindCodeBlock:
		return []Block{{
			Type: "code",
			Data: map[string]any{"code": linesValue(node, source), "lang": ""},
		}}
	case east.KindTable:
		return []Block{tableFromNode(node, source)}
	case ast.KindThematicBreak:
		return []Block{{Type: "delimiter", Data: map[string]any{}}}
	default:
		return []Block{rawBlock(node, source)}
	}
}

func paragraphFromNode(node ast.Node, source []byte) Block {
	if node.ChildCount() == 1 {
		switch child := node.FirstChild(); child.Kind() {
		case ast.KindImage:
			// Editor.js's image tool renders only from `file.url` (its data setter
			// reads `file` and ignores a top-level `url`) and takes the alt text
			// from `caption`, so the parser emits the tool's own shape: a paragraph
			// parsed out of Markdown must show its picture, not an empty uploader.
			image := child.(*ast.Image)
			return Block{
				Type: "image",
				Data: map[string]any{
					"file":    map[string]any{"url": string(image.Destination)},
					"caption": plainText(image, source),
				},
			}
		case ast.KindLink:
			// A paragraph that is nothing but a simple asset link becomes an
			// embed block (PDF reader or attachment); anything else stays a
			// paragraph so no surrounding text is lost.
			if asset, ok := assetLinkFromLink(child.(*ast.Link), source); ok {
				return assetBlockFor(asset)
			}
		}
	}
	return paragraphBlock(renderInlineChildren(node, source))
}

// assetLink is the parsed form of a `/api/files?path=…` link.
type assetLink struct {
	href      string
	name      string
	extension string
	isPDF     bool
}

// assetLinkFromLink parses a `/api/files?path=…` link into its asset parts and
// reports false when the paragraph must stay a plain paragraph.
//
// Deliberately conservative so the promotion is lossless: only a link whose
// label is a single plain-text run is embedded. A label with inline formatting,
// or one containing `[`/`]` (which the link syntax cannot re-emit verbatim),
// stays an ordinary paragraph link.
func assetLinkFromLink(link *ast.Link, source []byte) (assetLink, bool) {
	if link.ChildCount() != 1 || link.FirstChild().Kind() != ast.KindText {
		return assetLink{}, false
	}
	label := plainText(link, source)
	if strings.TrimSpace(label) == "" || strings.ContainsAny(label, "[]") {
		return assetLink{}, false
	}

	parsed, err := url.Parse(string(link.Destination))
	if err != nil || parsed.Path != "/api/files" {
		return assetLink{}, false
	}
	rawPath := strings.TrimSpace(parsed.Query().Get("path"))
	if rawPath == "" {
		return assetLink{}, false
	}

	// The query parser decodes once; the frontend decodes the result again, so
	// an escaped path (a file name containing `%`) resolves identically here.
	path := rawPath
	if decoded, err := url.QueryUnescape(rawPath); err == nil {
		path = decoded
	}

	segments := strings.Split(path, "/")
	fileSegment := segments[len(segments)-1]
	extension := ""
	if dot := strings.LastIndex(fileSegment, "."); dot > 0 {
		extension = strings.ToLower(fileSegment[dot+1:])
	}

	href := parsed.Path
	if parsed.RawQuery != "" {
		href += "?" + parsed.RawQuery
	}

	return assetLink{
		href:      href,
		name:      label,
		extension: extension,
		isPDF:     extension == "pdf",
	}, true
}

// assetBlockFor picks the block an asset link becomes: a PDF reader, otherwise
// an attachment.
func assetBlockFor(asset assetLink) Block {
	if asset.isPDF {
		return Block{Type: "pdf", Data: map[string]any{"url": asset.href, "name": asset.name}}
	}
	return Block{
		Type: "attachment",
		Data: map[string]any{"file": map[string]any{
			"url":       asset.href,
			"name":      asset.name,
			"extension": asset.extension,
		}},
	}
}

func paragraphBlock(text string) Block {
	return Block{Type: "paragraph", Data: map[string]any{"text": text}}
}

func headingFromNode(heading *ast.Heading, source []byte) Block {
	// Setext headings (text underlined with === or ---) are kept verbatim: the
	// header tool only emits ATX (`## text`), so re-serializing a setext heading
	// would split its multi-line text into separate blocks on the next parse.
	if !strings.HasPrefix(strings.TrimLeft(nodeSource(heading, source), " \t"), "#") {
		return setextRawBlock(heading, source)
	}
	if heading.Level >= 1 && heading.Level <= MaxHeadingLevel {
		return Block{
			Type: "header",
			Data: map[string]any{
				"text":  renderInlineChildren(heading, source),
				"level": heading.Level,
			},
		}
	}
	return rawBlock(heading, source)
}

func listItemBlocksFromList(list *ast.List, source []byte) []Block {
	return listItemBlocksFromListAtDepth(list, source, 0)
}

func listItemBlocksFromListAtDepth(list *ast.List, source []byte, depth int) []Block {
	// The marker is per item, not per list: Markdown lists merged by a blank line
	// can mix plain bullets, task items and toggle items at the same level.
	baseMarker := "bullet"
	if list.IsOrdered() {
		baseMarker = "ordered"
	}

	blocks := make([]Block, 0, list.ChildCount())
	for item := list.FirstChild(); item != nil; item = item.NextSibling() {
		marker := baseMarker
		if isCheckItem, _ := itemCheckState(item, source); isCheckItem {
			marker = "check"
		} else if baseMarker == "bullet" {
			content, _ := listItemContent(item, source)
			trimmed := strings.TrimLeft(content, " \t")
			if strings.HasPrefix(trimmed, "▾") || strings.HasPrefix(trimmed, "▸") {
				marker = "toggle"
			}
		}
		blocks = append(blocks, listItemBlocksFromNode(item, source, marker, depth)...)
	}
	return blocks
}

// listItemBlocksFromNode flattens one Markdown list item into a block, followed
// by the blocks of its nested lists (depth-first, so document order is kept).
func listItemBlocksFromNode(item ast.Node, source []byte, marker string, depth int) []Block {
	content, nested := listItemContent(item, source)
	data := map[string]any{
		"marker":  marker,
		"depth":   depth,
		"content": content,
	}
	switch marker {
	case "check":
		_, checked := itemCheckState(item, source)
		data["content"] = stripCheckboxMarker(content)
		data["checked"] = checked
	case "toggle":
		body, collapsed := splitToggleGlyph(content)
		data["content"] = body
		data["collapsed"] = collapsed
	}

	blocks := []Block{{Type: "list-item", Data: data}}
	for _, child := range nested {
		blocks = append(blocks, listItemBlocksFromListAtDepth(child, source, depth+1)...)
	}
	return blocks
}

// listItemContent reads an item's own text and returns its nested lists.
func listItemContent(item ast.Node, source []byte) (string, []*ast.List) {
	contentParts := make([]string, 0)
	nested := make([]*ast.List, 0)
	for child := item.FirstChild(); child != nil; child = child.NextSibling() {
		switch child.Kind() {
		case ast.KindParagraph, ast.KindTextBlock:
			contentParts = append(contentParts, renderInlineChildren(child, source))
		case ast.KindList:
			nested = append(nested, child.(*ast.List))
		default:
			if text := blockChildText(child, source); text != "" {
				contentParts = append(contentParts, escapeHTML(text))
			}
		}
	}
	return strings.Join(contentParts, "<br>"), nested
}

// splitToggleGlyph removes a leading disclosure glyph from an item and reports
// whether it was the closed form.
func splitToggleGlyph(content string) (string, bool) {
	trimmed := strings.TrimLeft(content, " \t")
	if strings.HasPrefix(trimmed, "▸") {
		return strings.TrimLeft(strings.TrimPrefix(trimmed, "▸"), " \t"), true
	}
	if strings.HasPrefix(trimmed, "▾") {
		return strings.TrimLeft(strings.TrimPrefix(trimmed, "▾"), " \t"), false
	}
	return content, false
}

// itemCheckState reports whether a list item carries a task checkbox and
// whether it is checked.
func itemCheckState(item ast.Node, source []byte) (bool, bool) {
	for child := item.FirstChild(); child != nil; child = child.NextSibling() {
		if child.Kind() != ast.KindParagraph && child.Kind() != ast.KindTextBlock {
			continue
		}
		match := checkboxPattern.FindStringSubmatch(plainText(child, source))
		if match == nil {
			return false, false
		}
		return true, match[1] != " "
	}
	return false, false
}

func stripCheckboxMarker(text string) string {
	return checkboxPattern.ReplaceAllString(text, "")
}

// blockChildText renders block content nested inside a list item (fenced code,
// indented code, quotes) as text. Code bodies live in Line segments rather than
// text nodes, so a plain text walk would drop them entirely.
func blockChildText(node ast.Node, source []byte) string {
	switch node.Kind() {
	case ast.KindFencedCodeBlock, ast.KindCodeBlock:
		return linesValue(node, source)
	case ast.KindBlockquote:
		return stripHTMLTags(blockChildrenToHTML(node, source))
	default:
		return plainText(node, source)
	}
}

func quoteFromNode(node ast.Node, source []byte) Block {
	return Block{Type: "quote", Data: map[string]any{"text": blockChildrenToHTML(node, source)}}
}

func blockChildrenToHTML(node ast.Node, source []byte) string {
	parts := make([]string, 0)
	for child := node.FirstChild(); child != nil; child = child.NextSibling() {
		switch child.Kind() {
		case ast.KindParagraph, ast.KindTextBlock:
			parts = append(parts, renderInlineChildren(child, source))
		case ast.KindBlockquote:
			parts = append(parts, blockChildrenToHTML(child, source))
		case ast.KindList:
			parts = append(parts, listPlainText(child, source))
		default:
			if plain := plainText(child, source); plain != "" {
				parts = append(parts, plain)
			}
		}
	}
	return strings.Join(parts, "<br>")
}

func listPlainText(list ast.Node, source []byte) string {
	lines := make([]string, 0)
	for item := list.FirstChild(); item != nil; item = item.NextSibling() {
		parts := make([]string, 0)
		for child := item.FirstChild(); child != nil; child = child.NextSibling() {
			if child.Kind() == ast.KindParagraph || child.Kind() == ast.KindTextBlock {
				parts = append(parts, renderInlineChildren(child, source))
			}
		}
		lines = append(lines, strings.Join(parts, " "))
	}
	return strings.Join(lines, "<br>")
}

func fencedCodeFromNode(node *ast.FencedCodeBlock, source []byte) Block {
	lang := string(node.Language(source))
	code := linesValue(node, source)
	if lang == "mermaid" || lang == "excalidraw" || lang == "math" {
		return Block{Type: lang, Data: map[string]any{"code": code, "lang": lang}}
	}
	if lang == "flow-command" {
		if documentID, task, ok := commandFromFence(code); ok {
			data := map[string]any{"documentId": documentID}
			if task != "" {
				data["task"] = task
			}
			return Block{Type: "command", Data: data}
		}
		// A fence with no document id is not a usable command reference; keep it
		// as ordinary code so nothing is lost.
	}
	return Block{Type: "code", Data: map[string]any{"code": code, "lang": lang}}
}

// commandFromFence parses a `flow-command` fence body: the first non-empty line
// is the command document id, a second non-empty line the optional pinned task.
// It reports false when the fence carries no id, so the caller keeps it as code.
func commandFromFence(code string) (string, string, bool) {
	lines := make([]string, 0, 2)
	for _, line := range strings.Split(code, "\n") {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			lines = append(lines, trimmed)
		}
	}
	if len(lines) == 0 {
		return "", "", false
	}
	task := ""
	if len(lines) > 1 {
		task = lines[1]
	}
	return lines[0], task, true
}

func tableFromNode(node ast.Node, source []byte) Block {
	rows := make([][]string, 0)
	for child := node.FirstChild(); child != nil; child = child.NextSibling() {
		if child.Kind() != east.KindTableHeader && child.Kind() != east.KindTableRow {
			continue
		}
		row := make([]string, 0)
		for cell := child.FirstChild(); cell != nil; cell = cell.NextSibling() {
			if cell.Kind() != east.KindTableCell {
				continue
			}
			row = append(row, cellText(renderInlineChildren(cell, source)))
		}
		rows = append(rows, row)
	}
	return Block{Type: "table", Data: map[string]any{"content": rows}}
}

// setextRawBlock slices a setext heading including its underline line. The
// node's lines cover only the text lines, so a plain slice would drop the
// `===`/`---` underline and turn the heading into a paragraph on re-parse.
func setextRawBlock(node ast.Node, source []byte) Block {
	lines := node.Lines()
	if lines == nil || lines.Len() == 0 {
		return rawBlock(node, source)
	}

	start := lines.At(0).Start
	for start > 0 && source[start-1] != '\n' {
		start--
	}

	stop := lines.At(lines.Len() - 1).Stop
	for stop < len(source) && source[stop] != '\n' {
		stop++
	}
	if stop < len(source) {
		stop++ // consume the newline, then take the underline line
		for stop < len(source) && source[stop] != '\n' {
			stop++
		}
	}

	if start < 0 || stop > len(source) || start > stop {
		return rawBlock(node, source)
	}
	return Block{Type: "rawMarkdown", Data: map[string]any{"source": string(source[start:stop])}}
}

func rawBlock(node ast.Node, source []byte) Block {
	return Block{Type: "rawMarkdown", Data: map[string]any{"source": nodeSource(node, source)}}
}

func nodeSource(node ast.Node, source []byte) string {
	lines := node.Lines()
	if lines == nil || lines.Len() == 0 {
		return ""
	}
	start := lines.At(0).Start
	stop := lines.At(lines.Len() - 1).Stop
	if start < 0 || stop > len(source) || start > stop {
		return ""
	}
	// Expand the start back to the beginning of its line so constructs whose
	// Lines() begin after a marker (headings) keep the marker in the fallback.
	for start > 0 && source[start-1] != '\n' {
		start--
	}
	return string(source[start:stop])
}

func linesValue(node ast.Node, source []byte) string {
	lines := node.Lines()
	if lines == nil {
		return ""
	}
	parts := make([]string, 0, lines.Len())
	for index := 0; index < lines.Len(); index++ {
		segment := lines.At(index)
		// Fenced/indented code segments include their trailing line ending;
		// Editor.js code fields do not, so each line is trimmed and rejoined.
		parts = append(parts, strings.TrimSuffix(string(segment.Value(source)), "\n"))
	}
	return strings.Join(parts, "\n")
}

// renderInlineChildren converts a block's inline children into the HTML
// fragment Editor.js block tools store.
func renderInlineChildren(node ast.Node, source []byte) string {
	renderer := &inlineRenderer{source: source}
	return renderer.children(node)
}

// inlineRenderer converts a block's inline children into the HTML fragment
// Editor.js block tools store.
//
// It tracks the raw inline tags it has passed through so a closing tag is only
// passed through when its opening tag was (see rawHTML): an orphan `</span>`
// stays literal text instead of becoming a tag the browser would silently drop,
// which would lose characters on the next round-trip.
type inlineRenderer struct {
	source  []byte
	openRaw []string
}

func (r *inlineRenderer) children(node ast.Node) string {
	var builder strings.Builder
	for child := node.FirstChild(); child != nil; child = child.NextSibling() {
		builder.WriteString(r.node(child))
	}
	return builder.String()
}

func (r *inlineRenderer) node(node ast.Node) string {
	switch node.Kind() {
	case ast.KindText:
		textNode := node.(*ast.Text)
		output := escapeHTML(string(textNode.Segment.Value(r.source)))
		if textNode.HardLineBreak() {
			return output + "<br>"
		}
		if textNode.SoftLineBreak() {
			return output + "\n"
		}
		return output
	case ast.KindString:
		return escapeHTML(string(node.(*ast.String).Value))
	case ast.KindCodeSpan:
		return "<code>" + escapeHTML(plainText(node, r.source)) + "</code>"
	case ast.KindEmphasis:
		emphasis := node.(*ast.Emphasis)
		tag := "i"
		if emphasis.Level == 2 {
			tag = "b"
		}
		return "<" + tag + ">" + r.children(node) + "</" + tag + ">"
	case east.KindStrikethrough:
		return "<s>" + r.children(node) + "</s>"
	case ast.KindLink:
		link := node.(*ast.Link)
		return `<a href="` + escapeHref(string(link.Destination)) + `">` + r.children(node) + `</a>`
	case ast.KindAutoLink:
		autoLink := node.(*ast.AutoLink)
		return `<a href="` + escapeHref(string(autoLink.URL(r.source))) + `">` + escapeHTML(string(autoLink.Label(r.source))) + `</a>`
	case ast.KindImage:
		// An image inside a list item's text is inline content of that item: it
		// stays a picture, so the store keeps it in the item's own block.
		image := node.(*ast.Image)
		return `<img src="` + escapeHref(string(image.Destination)) + `" alt="` + escapeHTML(plainText(node, r.source)) + `">`
	case ast.KindRawHTML:
		return r.rawHTML(rawHTMLValue(node.(*ast.RawHTML), r.source))
	default:
		return r.children(node)
	}
}

// rawInlineTagPattern is the shape of a tag the codec may pass through: an
// optional closing slash, a name, attributes, and an optional self-closing slash.
var rawInlineTagPattern = regexp.MustCompile(`^<(/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^>]*)?)\s*(/?)>$`)

// rawHTML passes through the two raw inline forms the codec owns — `<mark>` and a
// colour `<span>` — and escapes every other tag. Attributes are validated per
// tag, so `<mark class="x">` and a span without an ink colour stay literal text.
func (r *inlineRenderer) rawHTML(raw string) string {
	match := rawInlineTagPattern.FindStringSubmatch(strings.TrimSpace(raw))
	if match == nil {
		return escapeHTML(raw)
	}
	name := strings.ToLower(match[2])
	attributes := strings.TrimSpace(match[3])

	if match[1] == "/" {
		index := lastOpenIndex(r.openRaw, name)
		if index < 0 {
			return escapeHTML(raw)
		}
		r.openRaw = append(r.openRaw[:index], r.openRaw[index+1:]...)
		return "</" + name + ">"
	}

	if name == "mark" {
		// Highlight is a boolean mark: attributes are not part of the codec's
		// vocabulary, so they are dropped rather than making the tag literal text.
		r.openRaw = append(r.openRaw, name)
		return "<mark>"
	}
	if name == "u" {
		r.openRaw = append(r.openRaw, name)
		return "<u>"
	}
	if name == "img" {
		// A picture resized inside a block's text: a void tag, so it never opens
		// a raw run and there is no closing tag to match.
		inline, ok := inlineImageFromAttributes(attributes)
		if !ok {
			return escapeHTML(raw)
		}
		return inline
	}
	if name == "span" {
		color, ok := inkColorFromAttributes(attributes)
		if !ok {
			return escapeHTML(raw)
		}
		r.openRaw = append(r.openRaw, name)
		return `<span style="color: ` + color + `">`
	}
	return escapeHTML(raw)
}

// lastOpenIndex returns the position of the most recent occurrence of name.
func lastOpenIndex(open []string, name string) int {
	for index := len(open) - 1; index >= 0; index-- {
		if open[index] == name {
			return index
		}
	}
	return -1
}

func rawHTMLValue(node *ast.RawHTML, source []byte) string {
	var builder strings.Builder
	for index := 0; index < node.Segments.Len(); index++ {
		segment := node.Segments.At(index)
		builder.Write(segment.Value(source))
	}
	return builder.String()
}

// plainText collects the raw text of a node subtree.
func plainText(node ast.Node, source []byte) string {
	var builder strings.Builder
	_ = ast.Walk(node, func(current ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch typed := current.(type) {
		case *ast.Text:
			builder.Write(typed.Segment.Value(source))
		case *ast.String:
			builder.Write(typed.Value)
		}
		return ast.WalkContinue, nil
	})
	return builder.String()
}

var breakTagPattern = regexp.MustCompile(`(?i)<br\s*/?>`)

// cellText flattens inline HTML to plain text for table cells.
func cellText(html string) string {
	withSpacedBreaks := breakTagPattern.ReplaceAllString(html, " ")
	return strings.TrimSpace(unescapeHTML(stripHTMLTags(withSpacedBreaks)))
}

func stripHTMLTags(html string) string {
	var builder strings.Builder
	inTag := false
	for _, r := range html {
		switch {
		case r == '<':
			inTag = true
		case r == '>':
			inTag = false
		case !inTag:
			builder.WriteRune(r)
		}
	}
	return builder.String()
}
