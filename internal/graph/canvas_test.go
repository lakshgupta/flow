package graph

import (
	"reflect"
	"testing"

	"github.com/lex/flow/internal/markdown"
)

func TestBuildGraphCanvasViewProjectsScopedNodesEdgesAndPositions(t *testing.T) {
	t.Parallel()

	view, err := BuildGraphCanvasView([]markdown.WorkspaceDocument{
		{
			Path: "data/content/planning/foundation.md",
			Document: markdown.TaskDocument{
				Metadata: markdown.TaskMetadata{
					CommonFields: markdown.CommonFields{ID: "task-0", Type: markdown.TaskType, Graph: "planning", Title: "Foundation"},
				},
			},
		},
		{
			Path: "data/content/execution/overview.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "note-1", Type: markdown.NoteType, Graph: "execution", Title: "Overview", Description: "Execution overview"},
					Links:        []markdown.NodeLink{{Node: "cmd-1"}},
				},
				Body: "Overview body references [[execution/parser > Parser Details]] and [[release > Launch]].\n",
			},
		},
		{
			Path: "data/content/execution/build.md",
			Document: markdown.TaskDocument{
				Metadata: markdown.TaskMetadata{
					CommonFields: markdown.CommonFields{ID: "task-1", Type: markdown.TaskType, Graph: "execution", Title: "Build"},
					Links:        []markdown.NodeLink{{Node: "note-1"}},
				},
			},
		},
		{
			Path: "data/content/execution/parser/details.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "note-2", Type: markdown.NoteType, Graph: "execution/parser", Title: "Parser Details"},
				},
			},
		},
		{
			Path: "data/content/execution/parser/run.md",
			Document: markdown.CommandDocument{
				Metadata: markdown.CommandMetadata{
					CommonFields: markdown.CommonFields{ID: "cmd-1", Type: markdown.CommandType, Graph: "execution/parser", Title: "Run Parser"},
					Name:         "parser",
					Run:          "./parser.sh",
				},
			},
		},
		{
			Path: "data/content/release/launch.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "note-3", Type: markdown.NoteType, Graph: "release", Title: "Launch"},
				},
			},
		},
	}, "execution", map[string]GraphCanvasNodeLayout{"note-1": {Position: GraphCanvasPosition{X: 512, Y: 128}}})
	if err != nil {
		t.Fatalf("BuildGraphCanvasView() error = %v", err)
	}

	assertStringSlicesEqual(t, view.AvailableGraphs, []string{"execution", "execution/parser", "planning", "release"})
	if view.SelectedGraph != "execution" {
		t.Fatalf("view.SelectedGraph = %q, want execution", view.SelectedGraph)
	}
	if len(view.Nodes) != 5 {
		t.Fatalf("len(view.Nodes) = %d, want 5", len(view.Nodes))
	}
	if view.LayerGuidance.MagneticThresholdPx != 18 {
		t.Fatalf("view.LayerGuidance.MagneticThresholdPx = %v, want 18", view.LayerGuidance.MagneticThresholdPx)
	}
	assertGraphCanvasGuides(t, view.LayerGuidance.Guides, []GraphCanvasLayerGuide{{Layer: 0, X: 140}, {Layer: 1, X: 460}, {Layer: 2, X: 780}})

	note := graphCanvasNodeByID(t, view.Nodes, "note-1")
	if !note.PositionPersisted || note.Position.X != 512 || note.Position.Y != 128 {
		t.Fatalf("note position = %#v, want persisted 512/128", note)
	}

	command := graphCanvasNodeByID(t, view.Nodes, "cmd-1")
	if command.Graph != "execution/parser" {
		t.Fatalf("command.Graph = %q, want execution/parser", command.Graph)
	}
	if command.PositionPersisted {
		t.Fatal("command.PositionPersisted = true, want false")
	}
	if command.Position.X != 780 || command.Position.Y != 120 {
		t.Fatalf("command.Position = %#v, want layer-2 seeded position", command.Position)
	}

	task := graphCanvasNodeByID(t, view.Nodes, "task-1")
	if task.Position.X != 140 || task.Position.Y != 120 {
		t.Fatalf("task.Position = %#v, want layer-0 seeded position", task.Position)
	}

	parserDetails := graphCanvasNodeByID(t, view.Nodes, "note-2")
	if parserDetails.Shape != "circle" {
		t.Fatalf("parserDetails.Shape = %q, want circle", parserDetails.Shape)
	}
	if parserDetails.Position.X != 780 || parserDetails.Position.Y != 310 {
		t.Fatalf("parserDetails.Position = %#v, want layer-2 seeded position", parserDetails.Position)
	}

	releaseReference := graphCanvasNodeByID(t, view.Nodes, "note-3")
	if releaseReference.Shape != "circle" {
		t.Fatalf("releaseReference.Shape = %q, want circle", releaseReference.Shape)
	}
	if releaseReference.Position.X != 780 || releaseReference.Position.Y != 500 {
		t.Fatalf("releaseReference.Position = %#v, want layer-2 seeded position", releaseReference.Position)
	}

	assertGraphCanvasEdges(t, view.Edges, []GraphCanvasEdge{
		{ID: "link:note-1:cmd-1", Source: "note-1", Target: "cmd-1", Kind: "link"},
		{ID: "link:task-1:note-1", Source: "task-1", Target: "note-1", Kind: "link"},
		{ID: "reference:note-1:note-2", Source: "note-1", Target: "note-2", Kind: "reference", Context: "execution/parser > Parser Details"},
		{ID: "reference:note-1:note-3", Source: "note-1", Target: "note-3", Kind: "reference", Context: "release > Launch"},
	})
}

func TestBuildGraphCanvasViewMarksCrossGraphTargetsIndependentOfDocumentOrder(t *testing.T) {
	t.Parallel()

	buildDocuments := func(executionFirst bool) []markdown.WorkspaceDocument {
		executionSource := markdown.WorkspaceDocument{
			Path: "data/content/execution/source.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "exec-source", Type: markdown.NoteType, Graph: "execution", Title: "Execution Source"},
				},
				Body: "References [[release > Shared]].\n",
			},
		}
		releaseSource := markdown.WorkspaceDocument{
			Path: "data/content/release/source.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "release-source", Type: markdown.NoteType, Graph: "release", Title: "Release Source"},
				},
				Body: "References [[release > Shared]].\n",
			},
		}
		target := markdown.WorkspaceDocument{
			Path: "data/content/release/shared.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "shared", Type: markdown.NoteType, Graph: "release", Title: "Shared"},
				},
			},
		}

		if executionFirst {
			return []markdown.WorkspaceDocument{executionSource, releaseSource, target}
		}
		return []markdown.WorkspaceDocument{releaseSource, executionSource, target}
	}

	for _, executionFirst := range []bool{true, false} {
		view, err := BuildGraphCanvasView(buildDocuments(executionFirst), "execution", nil)
		if err != nil {
			t.Fatalf("BuildGraphCanvasView(executionFirst=%v) error = %v", executionFirst, err)
		}

		shared := graphCanvasNodeByID(t, view.Nodes, "shared")
		if shared.Shape != "circle" {
			t.Fatalf("shared.Shape(executionFirst=%v) = %q, want circle", executionFirst, shared.Shape)
		}
	}
}

func TestBuildGraphCanvasViewUsesStablePseudoTopologicalOrderingForCycles(t *testing.T) {
	t.Parallel()

	view, err := BuildGraphCanvasView([]markdown.WorkspaceDocument{
		{
			Path: "data/content/execution/alpha.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "note-a", Type: markdown.NoteType, Graph: "execution", Title: "Alpha", CreatedAt: "2026-03-17T08:00:00Z"},
					Links:        []markdown.NodeLink{{Node: "note-b"}},
				},
			},
		},
		{
			Path: "data/content/execution/beta.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "note-b", Type: markdown.NoteType, Graph: "execution", Title: "Beta", CreatedAt: "2026-03-17T09:00:00Z"},
					Links:        []markdown.NodeLink{{Node: "note-a"}},
				},
			},
		},
	}, "execution", nil)
	if err != nil {
		t.Fatalf("BuildGraphCanvasView() error = %v", err)
	}

	alpha := graphCanvasNodeByID(t, view.Nodes, "note-a")
	beta := graphCanvasNodeByID(t, view.Nodes, "note-b")
	if alpha.Position.X != 140 || beta.Position.X != 460 {
		t.Fatalf("cycle positions = alpha:%#v beta:%#v, want stable layer order by creation time", alpha.Position, beta.Position)
	}
	assertGraphCanvasGuides(t, view.LayerGuidance.Guides, []GraphCanvasLayerGuide{{Layer: 0, X: 140}, {Layer: 1, X: 460}})
}

func TestBuildGraphCanvasViewCollapsesMultipleRelationshipsBetweenSameNodes(t *testing.T) {
	t.Parallel()

	view, err := BuildGraphCanvasView([]markdown.WorkspaceDocument{
		{
			Path: "data/content/execution/alpha.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "note-a", Type: markdown.NoteType, Graph: "execution", Title: "Alpha"},
					Links:        []markdown.NodeLink{{Node: "note-b"}},
				},
				Body: "Alpha references [[execution > Beta]].\n",
			},
		},
		{
			Path: "data/content/execution/beta.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "note-b", Type: markdown.NoteType, Graph: "execution", Title: "Beta"},
					Links:        []markdown.NodeLink{{Node: "note-a"}},
				},
				Body: "Beta references [[execution > Alpha]].\n",
			},
		},
		{
			Path: "data/content/execution/gamma.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "note-c", Type: markdown.NoteType, Graph: "execution", Title: "Gamma"},
				},
				Body: "Gamma references [[execution > Zeta]].\n",
			},
		},
		{
			Path: "data/content/execution/zeta.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "note-d", Type: markdown.NoteType, Graph: "execution", Title: "Zeta"},
				},
				Body: "Zeta references [[execution > Gamma]].\n",
			},
		},
	}, "execution", nil)
	if err != nil {
		t.Fatalf("BuildGraphCanvasView() error = %v", err)
	}

	assertGraphCanvasEdges(t, view.Edges, []GraphCanvasEdge{
		{ID: "link:note-a:note-b", Source: "note-a", Target: "note-b", Kind: "link"},
		{ID: "reference:note-c:note-d", Source: "note-c", Target: "note-d", Kind: "reference", Context: "execution > Zeta"},
	})
}

func TestBuildGraphCanvasViewRejectsUnknownGraph(t *testing.T) {
	t.Parallel()

	_, err := BuildGraphCanvasView([]markdown.WorkspaceDocument{
		{
			Path: "data/content/execution/overview.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "note-1", Type: markdown.NoteType, Graph: "execution", Title: "Overview"},
				},
			},
		},
	}, "missing", nil)
	if err == nil {
		t.Fatal("BuildGraphCanvasView() error = nil, want unknown graph error")
	}
}

func graphCanvasNodeByID(t *testing.T, nodes []GraphCanvasNode, id string) GraphCanvasNode {
	t.Helper()

	for _, node := range nodes {
		if node.ID == id {
			return node
		}
	}

	t.Fatalf("graph canvas nodes missing %q in %#v", id, nodes)
	return GraphCanvasNode{}
}

func assertGraphCanvasEdges(t *testing.T, got []GraphCanvasEdge, want []GraphCanvasEdge) {
	t.Helper()

	if len(got) != len(want) {
		t.Fatalf("len(edges) = %d, want %d", len(got), len(want))
	}

	for index := range want {
		if !reflect.DeepEqual(got[index], want[index]) {
			t.Fatalf("edges[%d] = %#v, want %#v", index, got[index], want[index])
		}
	}
}

func assertGraphCanvasGuides(t *testing.T, got []GraphCanvasLayerGuide, want []GraphCanvasLayerGuide) {
	t.Helper()

	if len(got) != len(want) {
		t.Fatalf("len(guides) = %d, want %d", len(got), len(want))
	}

	for index := range want {
		if got[index] != want[index] {
			t.Fatalf("guides[%d] = %#v, want %#v", index, got[index], want[index])
		}
	}
}
