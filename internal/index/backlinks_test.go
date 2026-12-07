package index

import (
	"path/filepath"
	"slices"
	"testing"
)

func TestReadBacklinksReturnsDeclaredAndInlineSources(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	flowPath := filepath.Join(rootDir, ".flow")
	indexPath := filepath.Join(flowPath, "config", "flow.index")

	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "arch", "target.md"),
		"---\nid: note-target\ntype: note\ngraph: arch\ntitle: Target\n---\n\nTarget body.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "arch", "mention.md"),
		"---\nid: note-mention\ntype: note\ngraph: arch\ntitle: Mentioning Note\n---\n\nSee [[note-target]] for context.\n")
	// Note-to-note declared links live in note_links rather than soft_references;
	// the document response's directional incomingLinks covers those. A task
	// declared link is in soft_references, so the reverse lookup includes it.
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "arch", "linked.md"),
		"---\nid: note-linked\ntype: note\ngraph: arch\ntitle: Linked Note\nlinks:\n  - note-target\n---\n\nLinked body.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "arch", "task.md"),
		"---\nid: task-linked\ntype: task\ngraph: arch\ntitle: Linked Task\nstatus: Ready\nlinks:\n  - note-target\n---\n\nTask body.\n")
	writeMarkdownDocument(t, filepath.Join(flowPath, "data", "content", "arch", "unrelated.md"),
		"---\nid: note-unrelated\ntype: note\ngraph: arch\ntitle: Unrelated\n---\n\nNothing here.\n")

	if err := rebuildFromMarkdownFixture(indexPath, flowPath); err != nil {
		t.Fatalf("rebuildFromMarkdownFixture() error = %v", err)
	}

	backlinks, err := ReadBacklinks(indexPath, "note-target")
	if err != nil {
		t.Fatalf("ReadBacklinks() error = %v", err)
	}

	ids := make([]string, 0, len(backlinks))
	for _, backlink := range backlinks {
		ids = append(ids, backlink.ID)
	}
	slices.Sort(ids)
	if !slices.Equal(ids, []string{"note-mention", "task-linked"}) {
		t.Fatalf("backlink ids = %v, want [note-mention task-linked]", ids)
	}

	byID := make(map[string]Backlink, len(backlinks))
	for _, backlink := range backlinks {
		byID[backlink.ID] = backlink
	}
	if byID["note-mention"].Title != "Mentioning Note" || byID["note-mention"].Graph != "arch" {
		t.Fatalf("mention backlink = %#v, want title and graph", byID["note-mention"])
	}
}

func TestReadBacklinksRejectsEmptyTarget(t *testing.T) {
	t.Parallel()

	if _, err := ReadBacklinks(filepath.Join(t.TempDir(), "flow.index"), "   "); err == nil {
		t.Fatal("ReadBacklinks() error = nil, want empty-id error")
	}
}
