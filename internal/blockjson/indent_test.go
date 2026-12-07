package blockjson

import (
	"strings"
	"testing"
)

func TestIndentMarkerRoundTrip(t *testing.T) {
	markdown := "<!-- flow-indent: 2 -->\n\n| a | b |\n| --- | --- |\n| 1 | 2 |"

	blocks := roundTrip(t, markdown)
	if len(blocks) != 1 {
		t.Fatalf("blocks = %#v, want one table", blocks)
	}
	if blocks[0].Type != "table" {
		t.Fatalf("block type = %q, want table", blocks[0].Type)
	}
	if got := blockIndentLevel(blocks[0]); got != 2 {
		t.Fatalf("indent = %d, want 2 (tunes %#v)", got, blocks[0].Tunes)
	}

	serialized := BlocksToMarkdown(blocks)
	if !strings.HasPrefix(serialized, "<!-- flow-indent: 2 -->\n") {
		t.Fatalf("serialized = %q, want the marker line first", serialized)
	}
}

func TestIndentMarkerAppliesToTheNextBlockOnly(t *testing.T) {
	markdown := "<!-- flow-indent: 1 -->\n\n![alt](https://example.com/a.png)\n\nsecond paragraph"

	blocks := roundTrip(t, markdown)
	if len(blocks) != 2 {
		t.Fatalf("blocks = %#v, want an image and a paragraph", blocks)
	}
	if blocks[0].Type != "image" || blockIndentLevel(blocks[0]) != 1 {
		t.Fatalf("first block = %#v, want an indented image", blocks[0])
	}
	if blocks[1].Type != "paragraph" || blockIndentLevel(blocks[1]) != 0 {
		t.Fatalf("second block = %#v, want an unindented paragraph", blocks[1])
	}
}

func TestIndentMarkerClampsAndKeepsNoBlock(t *testing.T) {
	blocks := MarkdownToBlocks("<!-- flow-indent: 99 -->\n\ntext")
	if len(blocks) != 1 {
		t.Fatalf("blocks = %#v, want only the paragraph", blocks)
	}
	if got := blockIndentLevel(blocks[0]); got != MaxBlockIndent {
		t.Fatalf("indent = %d, want the clamp to %d", got, MaxBlockIndent)
	}

	// A marker with nothing after it is not a block of its own.
	empty := MarkdownToBlocks("<!-- flow-indent: 2 -->")
	if len(empty) != 1 || empty[0].Type != "paragraph" {
		t.Fatalf("blocks = %#v, want the empty-document paragraph", empty)
	}
}

func TestIndentTuneOnAListItemIsNotWrittenToMarkdown(t *testing.T) {
	blocks := []Block{{
		Type: "list-item",
		Data: map[string]any{"marker": "bullet", "depth": 0, "content": "item"},
		Tunes: map[string]any{
			IndentTuneName: map[string]any{"indent": 3},
		},
	}}

	serialized := BlocksToMarkdown(blocks)
	if strings.Contains(serialized, "flow-indent") {
		t.Fatalf("serialized = %q, want no marker for a list item", serialized)
	}
}

func TestParseIndentMarker(t *testing.T) {
	cases := []struct {
		text   string
		level  int
		marker bool
	}{
		{"<!-- flow-indent: 0 -->", 0, true},
		{"<!-- flow-indent: 4 -->", 4, true},
		{"  <!--  flow-indent:  2  -->  ", 2, true},
		{"<!-- flow-indent: 20 -->", MaxBlockIndent, true},
		{"<!-- some other comment -->", 0, false},
		{"plain text", 0, false},
		{"", 0, false},
	}

	for _, testCase := range cases {
		level, marker := parseIndentMarker(testCase.text)
		if marker != testCase.marker {
			t.Fatalf("parseIndentMarker(%q) marker = %v, want %v", testCase.text, marker, testCase.marker)
		}
		if marker && level != testCase.level {
			t.Fatalf("parseIndentMarker(%q) level = %d, want %d", testCase.text, level, testCase.level)
		}
	}
}
