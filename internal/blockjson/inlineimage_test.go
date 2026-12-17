package blockjson

import (
	"strings"
	"testing"
)

// A picture resized inside a list item carries its width as raw inline HTML:
// markdown's `![alt](url)` has no width.
func TestInlineImageWidthRoundTrip(t *testing.T) {
	markdown := "- Text <img src=\"/a.png\" alt=\"pic\" style=\"width: 40%\">"

	blocks := roundTrip(t, markdown)
	if len(blocks) != 1 || blocks[0].Type != "list-item" {
		t.Fatalf("blocks = %#v, want one list item", blocks)
	}
	want := `Text <img src="/a.png" alt="pic" style="width: 40%">`
	if content, _ := blocks[0].Data["content"].(string); content != want {
		t.Fatalf("content = %q, want %q", content, want)
	}
	if serialized := strings.TrimRight(BlocksToMarkdown(blocks), "\n"); serialized != markdown {
		t.Fatalf("serialized = %q, want %q", serialized, markdown)
	}
}

func TestInlineImageWidthClampsAndKeepsTheOwnSizeForm(t *testing.T) {
	blocks := MarkdownToBlocks("- Text <img src=\"/a.png\" alt=\"pic\" style=\"width: 250%\">")
	if content, _ := blocks[0].Data["content"].(string); !strings.Contains(content, "width: 100%") {
		t.Fatalf("content = %q, want the width clamped to 100%%", content)
	}

	// A picture that was never resized keeps the markdown form on export.
	plain := MarkdownToBlocks("- Text ![pic](/a.png)")
	if serialized := BlocksToMarkdown(plain); !strings.Contains(serialized, "![pic](/a.png)") {
		t.Fatalf("serialized = %q, want the markdown image form", serialized)
	}
}

func TestInlineImageWidthRejectsForeignTags(t *testing.T) {
	// A style without a width, or an attribute the codec does not own, stays
	// literal text so the document cannot lose it.
	for _, markdown := range []string{
		"- Text <img src=\"/a.png\" alt=\"pic\" style=\"border: 1px solid red\">",
		"- Text <img src=\"/a.png\" class=\"wide\" style=\"width: 40%\">",
		"- Text <img alt=\"pic\" style=\"width: 40%\">",
	} {
		blocks := MarkdownToBlocks(markdown)
		content, _ := blocks[0].Data["content"].(string)
		if !strings.Contains(content, "&lt;img") {
			t.Fatalf("content = %q for %q, want the tag literal", content, markdown)
		}
	}
}
