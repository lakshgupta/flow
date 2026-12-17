package blockjson

import (
	"fmt"
	"strings"
)

func serializeBlocks(blocks []Block) string {
	parts := make([]string, 0, len(blocks))
	// Consecutive list-item blocks form one Markdown list: lines are joined
	// with a single newline, while every other block keeps a blank line around
	// it. Ordered numbers are derived from position at serialization time.
	listLines := make([]string, 0)
	numbers := map[int]int{}
	childIndents := map[int]string{}
	topMarker := ""
	flushList := func() {
		if len(listLines) == 0 {
			return
		}
		parts = append(parts, strings.Join(listLines, "\n"))
		listLines = listLines[:0]
		numbers = map[int]int{}
		childIndents = map[int]string{}
		topMarker = ""
	}
	for _, block := range blocks {
		if block.Type == "list-item" {
			// A different marker at the top level starts a new Markdown list;
			// keep the blank line so separate lists stay readable and the
			// export matches the source.
			if depth := dataInt(block.Data, "depth"); depth == 0 {
				marker := dataString(block.Data, "marker")
				if len(listLines) > 0 && topMarker != "" && marker != topMarker {
					flushList()
				}
				if topMarker == "" {
					topMarker = marker
				}
			}
			if line := listItemMarkdown(block, numbers, childIndents); line != "" {
				listLines = append(listLines, line)
			}
			continue
		}
		flushList()
		if rendered := blockToMarkdown(block); rendered != "" {
			// Indentation and image width travel on their own marker lines:
			// indenting a block in markdown itself would change what the block
			// is, and `![…](…)` has no width.
			if align := imageAlignLevel(block); align != ImageAlignLeft {
				rendered = imageAlignMarker(align) + "\n" + rendered
			}
			if width := imageWidthLevel(block); width > 0 {
				rendered = imageWidthMarker(width) + "\n" + rendered
			}
			if annotations, ok := pdfAnnotationsMarker(block.Data); ok {
				rendered = annotations + "\n" + rendered
			}
			if level := blockIndentLevel(block); level > 0 {
				rendered = indentMarker(level) + "\n" + rendered
			}
			parts = append(parts, rendered)
		}
	}
	flushList()
	return strings.Join(parts, "\n\n")
}

func blockToMarkdown(block Block) string {
	switch block.Type {
	case "paragraph":
		return htmlInlineToMarkdown(dataString(block.Data, "text"))

	case "header":
		level := dataInt(block.Data, "level")
		if level < 1 {
			level = 1
		}
		if level > 6 {
			level = 6
		}
		line := strings.Repeat("#", level) + " " + htmlInlineToMarkdown(dataString(block.Data, "text"))
		return strings.TrimRight(line, " ")

	case "list-item":
		return listItemMarkdown(block, map[int]int{}, map[int]string{})

	case "quote":
		text := htmlInlineToMarkdown(dataString(block.Data, "text"))
		lines := strings.Split(text, "\n")
		for index, line := range lines {
			lines[index] = strings.TrimRight("> "+line, " ")
		}
		return strings.Join(lines, "\n")

	case "code":
		return codeFence(dataString(block.Data, "lang"), dataString(block.Data, "code"))

	case "mermaid", "excalidraw", "math":
		return codeFence(block.Type, dataString(block.Data, "code"))

	case "table":
		return tableToMarkdown(dataTableRows(block.Data))

	case "image":
		// `@editorjs/image` stores the file under `file` and the alt text as
		// `caption`; the flat `{ url, alt }` shape is still read because blocks
		// written before the editor used this tool carry it, and dropping the url
		// would export an image as an empty link.
		//
		// The alt text is emitted verbatim (including empty) so an image without
		// alt text round-trips; the frontend's `alt || 'image'` default would
		// change the body on every import/export cycle.
		url := dataString(dataMap(block.Data, "file"), "url")
		if url == "" {
			url = dataString(block.Data, "url")
		}
		caption := dataString(block.Data, "caption")
		if caption == "" {
			caption = dataString(block.Data, "alt")
		}
		return "![" + caption + "](" + url + ")"

	case "attachment":
		// `@editorjs/attaches` stores the file under `file`; only url and name
		// are expressible in a markdown link, so size/extension are dropped here
		// (and the file is re-read on the parse direction without them).
		file := dataMap(block.Data, "file")
		url := dataString(file, "url")
		if url == "" {
			return ""
		}
		return assetLinkMarkdown(dataString(file, "name"), url)

	case "pdf":
		url := dataString(block.Data, "url")
		if url == "" {
			return ""
		}
		return assetLinkMarkdown(dataString(block.Data, "name"), url)

	case "command":
		documentID := dataString(block.Data, "documentId")
		if documentID == "" {
			return ""
		}
		code := documentID
		if task := dataString(block.Data, "task"); task != "" {
			code = documentID + "\n" + task
		}
		return codeFence("flow-command", code)

	case "delimiter":
		return "---"

	case "rawMarkdown":
		return dataString(block.Data, "source")

	default:
		// Unknown block types are dropped rather than emitted as garbage; the
		// codec only ever produces types it can read back.
		return ""
	}
}

// listItemMarkdown serializes one item block into a Markdown list line (plus
// continuation lines for multi-line content). `numbers` keeps the ordered
// counter per depth so indenting or reordering renumbers the visible list.
func listItemMarkdown(block Block, numbers map[int]int, childIndents map[int]string) string {
	depth := dataInt(block.Data, "depth")
	if depth < 0 {
		depth = 0
	}
	if depth > 12 {
		depth = 12
	}
	for level := range numbers {
		if level > depth {
			delete(numbers, level)
		}
	}

	marker := dataString(block.Data, "marker")
	prefix := "-"
	switch marker {
	case "ordered":
		numbers[depth]++
		prefix = fmt.Sprintf("%d.", numbers[depth])
	case "check":
		numbers[depth] = 0
		box := "[ ]"
		if dataBool(block.Data, "checked") {
			box = "[x]"
		}
		prefix = "- " + box
	case "toggle":
		numbers[depth] = 0
		glyph := "▾"
		if dataBool(block.Data, "collapsed") {
			glyph = "▸"
		}
		prefix = "- " + glyph
	default:
		numbers[depth] = 0
	}

	indent, ok := childIndents[depth-1]
	if depth == 0 || !ok {
		indent = strings.Repeat("  ", depth)
	}
	for level := range childIndents {
		if level >= depth {
			delete(childIndents, level)
		}
	}
	content := htmlInlineToMarkdown(dataString(block.Data, "content"))
	contentLines := strings.Split(content, "\n")
	// A child list starts at the parent's content column: the bullet marker is
	// two columns wide; an ordered marker adds its digits and the following
	// space. Checkboxes and toggle glyphs are content, not marker width.
	childWidth := 2
	if marker == "ordered" {
		childWidth = len(prefix) + 1
	}
	childIndent := indent + strings.Repeat(" ", childWidth)
	childIndents[depth] = childIndent
	lines := make([]string, 0, len(contentLines))
	lines = append(lines, indent+prefix+" "+contentLines[0])
	for _, line := range contentLines[1:] {
		lines = append(lines, childIndent+line)
	}
	return strings.Join(lines, "\n")
}

func codeFence(lang string, code string) string {
	fence := longestFenceIn(code)
	return fence + lang + "\n" + code + "\n" + fence
}

// assetLinkMarkdown emits an asset block as a markdown link, falling back to the
// URL when the block carries no name.
func assetLinkMarkdown(name string, url string) string {
	if name == "" {
		name = url
	}
	return "[" + name + "](" + url + ")"
}

// longestFenceIn picks a fence longer than any backtick run inside the code.
func longestFenceIn(code string) string {
	longest := 0
	run := 0
	for _, r := range code {
		if r == '`' {
			run++
			if run > longest {
				longest = run
			}
			continue
		}
		run = 0
	}
	size := longest + 1
	if size < 3 {
		size = 3
	}
	return strings.Repeat("`", size)
}

func tableToMarkdown(rows [][]string) string {
	if len(rows) == 0 {
		return ""
	}

	width := 0
	for _, row := range rows {
		if len(row) > width {
			width = len(row)
		}
	}

	cell := func(value string) string {
		value = strings.ReplaceAll(value, "|", `\|`)
		value = strings.ReplaceAll(value, "\n", " ")
		return " " + value + " "
	}

	header := rows[0]
	headerCells := make([]string, len(header))
	for index, value := range header {
		headerCells[index] = cell(value)
	}

	separator := make([]string, width)
	for index := range separator {
		separator[index] = " --- "
	}

	lines := []string{
		"|" + strings.Join(headerCells, "|") + "|",
		"|" + strings.Join(separator, "|") + "|",
	}

	for _, row := range rows[1:] {
		cells := make([]string, width)
		for index := 0; index < width; index++ {
			value := ""
			if index < len(row) {
				value = row[index]
			}
			cells[index] = cell(value)
		}
		lines = append(lines, "|"+strings.Join(cells, "|")+"|")
	}

	return strings.Join(lines, "\n")
}
