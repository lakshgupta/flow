package blockjson

import (
	"strings"
	"testing"
)

func TestImageWidthMarkerRoundTrip(t *testing.T) {
	markdown := "<!-- flow-image-width: 60 -->\n\n![alt](https://example.com/a.png)"

	blocks := roundTrip(t, markdown)
	if len(blocks) != 1 {
		t.Fatalf("blocks = %#v, want one image", blocks)
	}
	if blocks[0].Type != "image" {
		t.Fatalf("block type = %q, want image", blocks[0].Type)
	}
	if got := imageWidthLevel(blocks[0]); got != 60 {
		t.Fatalf("width = %d, want 60 (tunes %#v)", got, blocks[0].Tunes)
	}

	serialized := BlocksToMarkdown(blocks)
	if !strings.HasPrefix(serialized, "<!-- flow-image-width: 60 -->\n") {
		t.Fatalf("serialized = %q, want the marker line first", serialized)
	}
}

func TestImageWidthMarkerClampsAndAppliesOnlyToImages(t *testing.T) {
	image := MarkdownToBlocks("<!-- flow-image-width: 250 -->\n\n![alt](https://example.com/a.png)")
	if got := imageWidthLevel(image[0]); got != MaxImageWidth {
		t.Fatalf("width = %d, want the clamp to %d", got, MaxImageWidth)
	}

	// A width marker before a non-image block is consumed but not applied.
	paragraph := MarkdownToBlocks("<!-- flow-image-width: 60 -->\n\ntext")
	if len(paragraph) != 1 || paragraph[0].Type != "paragraph" {
		t.Fatalf("blocks = %#v, want one paragraph", paragraph)
	}
	if _, ok := paragraph[0].Tunes[ImageWidthTuneName]; ok {
		t.Fatalf("tunes = %#v, want no image width on a paragraph", paragraph[0].Tunes)
	}
}

func TestImageKeepsIndentAndWidthMarkers(t *testing.T) {
	markdown := "<!-- flow-indent: 2 -->\n<!-- flow-image-width: 40 -->\n\n![alt](https://example.com/a.png)"

	blocks := roundTrip(t, markdown)
	if got := blockIndentLevel(blocks[0]); got != 2 {
		t.Fatalf("indent = %d, want 2", got)
	}
	if got := imageWidthLevel(blocks[0]); got != 40 {
		t.Fatalf("width = %d, want 40", got)
	}

	serialized := BlocksToMarkdown(blocks)
	if !strings.HasPrefix(serialized, "<!-- flow-indent: 2 -->\n<!-- flow-image-width: 40 -->\n") {
		t.Fatalf("serialized = %q, want indent then width markers", serialized)
	}
}

func TestImageWidthTuneIsNotWrittenForOtherBlocks(t *testing.T) {
	blocks := []Block{{
		Type: "table",
		Data: map[string]any{"content": [][]string{{"a"}}},
		Tunes: map[string]any{
			ImageWidthTuneName: map[string]any{"width": 50},
		},
	}}

	serialized := BlocksToMarkdown(blocks)
	if strings.Contains(serialized, "flow-image-width") {
		t.Fatalf("serialized = %q, want no width marker for a table", serialized)
	}
}

func TestParseImageWidthMarker(t *testing.T) {
	cases := []struct {
		text   string
		width  int
		marker bool
	}{
		{"<!-- flow-image-width: 15 -->", MinImageWidth, true},
		{"<!-- flow-image-width: 80 -->", 80, true},
		{"  <!--  flow-image-width:  40  -->  ", 40, true},
		{"<!-- flow-image-width: 0 -->", 0, true},
		{"<!-- flow-image-width: 500 -->", MaxImageWidth, true},
		{"<!-- some other comment -->", 0, false},
		{"plain text", 0, false},
		{"", 0, false},
	}

	for _, testCase := range cases {
		width, marker := parseImageWidthMarker(testCase.text)
		if marker != testCase.marker {
			t.Fatalf("parseImageWidthMarker(%q) marker = %v, want %v", testCase.text, marker, testCase.marker)
		}
		if marker && width != testCase.width {
			t.Fatalf("parseImageWidthMarker(%q) width = %d, want %d", testCase.text, width, testCase.width)
		}
	}
}
