package workspace

import (
	"os"
	"testing"

	"github.com/lex/flow/internal/index"
	"github.com/lex/flow/internal/markdown"
)

func graphNodePathsForTest(t *testing.T, root Root) map[string]bool {
	t.Helper()

	nodes, err := index.ReadGraphNodes(root.IndexPath)
	if err != nil {
		t.Fatalf("ReadGraphNodes() error = %v", err)
	}
	paths := make(map[string]bool, len(nodes))
	for _, node := range nodes {
		paths[node.GraphPath] = true
	}
	return paths
}

func TestDeletingLastDocumentKeepsGraphAndParentGraphs(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	workspaceDocument, err := CreateDocument(root, CreateDocumentInput{
		Type:     markdown.NoteType,
		FileName: "only-node",
		ID:       "project/sub/only-node",
		Graph:    "project/sub",
		Title:    "Only Node",
		Body:     "Body\n",
	})
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if !GraphExists(root, "project") || !GraphExists(root, "project/sub") {
		t.Fatal("CreateDocument() did not keep the graph hierarchy")
	}

	// Simulate a graph hierarchy that previously existed only through its
	// documents, with no graph directories on disk.
	if err := os.RemoveAll(root.GraphsPath); err != nil {
		t.Fatalf("RemoveAll(graphs) error = %v", err)
	}

	if _, err := DeleteDocumentByID(root, workspaceDocument.Document.ID()); err != nil {
		t.Fatalf("DeleteDocumentByID() error = %v", err)
	}

	for _, graphPath := range []string{"project", "project/sub"} {
		if !GraphExists(root, graphPath) {
			t.Fatalf("GraphExists(%q) = false, want the graph to remain after deleting its last node", graphPath)
		}
	}
	nodes := graphNodePathsForTest(t, root)
	for _, graphPath := range []string{"project", "project/sub"} {
		if !nodes[graphPath] {
			t.Fatalf("graph nodes = %v, want %q to remain", nodes, graphPath)
		}
	}
}

func TestDeletingSubgraphKeepsParentGraph(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	if _, err := CreateDocument(root, CreateDocumentInput{
		Type:     markdown.NoteType,
		FileName: "only-node",
		ID:       "project/sub/only-node",
		Graph:    "project/sub",
		Title:    "Only Node",
		Body:     "Body\n",
	}); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	// Simulate a parent graph that existed only as an ancestor of the subgraph.
	if err := os.RemoveAll(root.GraphsPath); err != nil {
		t.Fatalf("RemoveAll(graphs) error = %v", err)
	}

	if err := DeleteGraph(root, "project/sub"); err != nil {
		t.Fatalf("DeleteGraph() error = %v", err)
	}

	if !GraphExists(root, "project") {
		t.Fatal("GraphExists(project) = false, want the parent graph to remain")
	}
	if GraphExists(root, "project/sub") {
		t.Fatal("GraphExists(project/sub) = true, want the deleted subgraph to be gone")
	}
	nodes := graphNodePathsForTest(t, root)
	if !nodes["project"] {
		t.Fatalf("graph nodes = %v, want project to remain", nodes)
	}
	if nodes["project/sub"] {
		t.Fatalf("graph nodes = %v, did not want project/sub to remain", nodes)
	}
}
