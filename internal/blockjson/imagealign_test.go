package blockjson

import (
	"strings"
	"testing"
)

func TestImageAlignMarkerRoundTrip(t *testing.T) {
	markdown := "<!-- flow-image-align: center -->\n\n![alt](https://example.com/a.png)"

	blocks := roundTrip(t, markdown)
	if len(blocks) != 1 || blocks[0].Type != "image" {
		t.Fatalf("blocks = %#v, want one image", blocks)
	}
	if got := imageAlignLevel(blocks[0]); got != ImageAlignCenter {
		t.Fatalf("align = %q, want center (tunes %#v)", got, blocks[0].Tunes)
	}

	serialized := BlocksToMarkdown(blocks)
	if !strings.HasPrefix(serialized, "<!-- flow-image-align: center -->\n") {
		t.Fatalf("serialized = %q, want the marker line first", serialized)
	}
}

func TestImageAlignMarkerOnlyAppliesToImages(t *testing.T) {
	blocks := MarkdownToBlocks("<!-- flow-image-align: full -->\n\ntext")
	if len(blocks) != 1 || blocks[0].Type != "paragraph" {
		t.Fatalf("blocks = %#v, want one paragraph", blocks)
	}
	if _, ok := blocks[0].Tunes[ImageWidthTuneName]; ok {
		t.Fatalf("tunes = %#v, want no image tune on a paragraph", blocks[0].Tunes)
	}
}

func TestLeftAlignedImageWritesNoMarker(t *testing.T) {
	blocks := []Block{{
		Type: "image",
		Data: map[string]any{"file": map[string]any{"url": "/x.png"}, "caption": "x"},
		Tunes: map[string]any{
			ImageWidthTuneName: map[string]any{"align": "left"},
		},
	}}

	if serialized := BlocksToMarkdown(blocks); strings.Contains(serialized, "flow-image-align") {
		t.Fatalf("serialized = %q, want no marker for left alignment", serialized)
	}
}

func TestImageKeepsIndentWidthAndAlignMarkers(t *testing.T) {
	markdown := "<!-- flow-indent: 2 -->\n<!-- flow-image-width: 40 -->\n<!-- flow-image-align: center -->\n\n![alt](https://example.com/a.png)"

	blocks := roundTrip(t, markdown)
	if got := blockIndentLevel(blocks[0]); got != 2 {
		t.Fatalf("indent = %d, want 2", got)
	}
	if got := imageWidthLevel(blocks[0]); got != 40 {
		t.Fatalf("width = %d, want 40", got)
	}
	if got := imageAlignLevel(blocks[0]); got != ImageAlignCenter {
		t.Fatalf("align = %q, want center", got)
	}

	serialized := BlocksToMarkdown(blocks)
	want := "<!-- flow-indent: 2 -->\n<!-- flow-image-width: 40 -->\n<!-- flow-image-align: center -->\n"
	if !strings.HasPrefix(serialized, want) {
		t.Fatalf("serialized = %q, want %q", serialized, want)
	}
}

func TestParseImageAlignMarker(t *testing.T) {
	cases := []struct {
		text   string
		align  string
		marker bool
	}{
		{"<!-- flow-image-align: left -->", ImageAlignLeft, true},
		{"<!-- flow-image-align: center -->", ImageAlignCenter, true},
		{"  <!--  flow-image-align:  full  -->  ", ImageAlignFull, true},
		{"<!-- flow-image-align: sideways -->", "", false},
		{"<!-- some other comment -->", "", false},
		{"", "", false},
	}

	for _, testCase := range cases {
		align, marker := parseImageAlignMarker(testCase.text)
		if marker != testCase.marker {
			t.Fatalf("parseImageAlignMarker(%q) marker = %v, want %v", testCase.text, marker, testCase.marker)
		}
		if marker && align != testCase.align {
			t.Fatalf("parseImageAlignMarker(%q) align = %q, want %q", testCase.text, align, testCase.align)
		}
	}
}
