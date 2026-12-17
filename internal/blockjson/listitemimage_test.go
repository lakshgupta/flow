package blockjson

import (
	"strings"
	"testing"
)

func TestInlineImageInsideAListItemRoundTrip(t *testing.T) {
	markdown := "- Text ![pic](/a.png)"

	blocks := roundTrip(t, markdown)
	if len(blocks) != 1 || blocks[0].Type != "list-item" {
		t.Fatalf("blocks = %#v, want one list item", blocks)
	}
	if got := dataString(blocks[0].Data, "content"); got != `Text <img src="/a.png" alt="pic">` {
		t.Fatalf("content = %q, want the picture inline in the item", got)
	}

	serialized := strings.TrimRight(BlocksToMarkdown(blocks), "\n")
	if serialized != markdown {
		t.Fatalf("serialized = %q, want %q", serialized, markdown)
	}
}

func TestListItemImageSurvivesAnItemWithOnlyAPicture(t *testing.T) {
	blocks := []Block{{
		Type: "list-item",
		Data: map[string]any{"marker": "bullet", "depth": 0, "content": `<img src="/b.png" alt="b">`},
	}}

	serialized := strings.TrimRight(BlocksToMarkdown(blocks), "\n")
	if serialized != "- ![b](/b.png)" {
		t.Fatalf("serialized = %q, want the markdown image in the item", serialized)
	}

	reparsed := MarkdownToBlocks(serialized)
	if len(reparsed) != 1 || reparsed[0].Type != "list-item" {
		t.Fatalf("reparsed = %#v, want one list item", reparsed)
	}
	if got := dataString(reparsed[0].Data, "content"); got != `<img src="/b.png" alt="b">` {
		t.Fatalf("content = %q, want the picture back", got)
	}
}
