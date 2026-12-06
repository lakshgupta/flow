package blockjson

import (
	"fmt"
	"strings"
)

func serializeBlocks(blocks []Block) string {
	parts := make([]string, 0, len(blocks))
	for _, block := range blocks {
		rendered := blockToMarkdown(block)
		if rendered != "" {
			parts = append(parts, rendered)
		}
	}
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

	case "nested-list":
		return listItemsToMarkdown(dataListItems(block.Data), 0)

	case "toggle-list":
		// Toggle items carry their disclosure glyph (`▾` open / `▸` closed) in
		// the item content, so the list spelling is already the markdown form.
		return listItemsToMarkdown(dataListItems(block.Data), 0)

	case "checklist":
		return checkItemsToMarkdown(dataCheckItems(block.Data), 0)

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

// listItemsToMarkdown serializes nested list items. Nested content is indented
// by the exact width of the parent marker (`- ` → 2 spaces, `1. ` → 3, `10. ` →
// 4) so the parser re-creates the same nesting depth.
func listItemsToMarkdown(items []ListItem, depth int) string {
	lines := make([]string, 0)
	index := 0
	for _, item := range items {
		index++
		marker := "-"
		if item.Ordered {
			marker = fmt.Sprintf("%d.", index)
		}
		indent := strings.Repeat("  ", depth)
		childIndent := indent + strings.Repeat(" ", len(marker)+1)

		contentLines := strings.Split(htmlInlineToMarkdown(item.Content), "\n")
		for lineIndex, line := range contentLines {
			if lineIndex == 0 {
				lines = append(lines, indent+marker+" "+line)
				continue
			}
			lines = append(lines, childIndent+line)
		}

		nested := listItemsToMarkdown(item.Items, 0)
		if nested != "" {
			for _, nestedLine := range strings.Split(nested, "\n") {
				lines = append(lines, childIndent+nestedLine)
			}
		}
	}
	return strings.Join(lines, "\n")
}

func checkItemsToMarkdown(items []CheckItem, depth int) string {
	lines := make([]string, 0)
	for _, item := range items {
		indent := strings.Repeat("  ", depth)
		box := "[ ]"
		if item.Checked {
			box = "[x]"
		}
		lines = append(lines, indent+"- "+box+" "+htmlInlineToMarkdown(item.Text))

		nested := checkItemsToMarkdown(item.Items, depth+1)
		if nested != "" {
			for _, nestedLine := range strings.Split(nested, "\n") {
				if nestedLine != "" {
					lines = append(lines, nestedLine)
				}
			}
		}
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
