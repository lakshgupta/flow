package index

import (
	"fmt"
	"path/filepath"
	"reflect"
	"slices"
	"testing"

	"github.com/lex/flow/internal/markdown"
)

// TestRefreshDocumentMatchesFullRebuild is the guarantee the in-place refresh
// rests on: for every change it claims to handle, the index it leaves behind must
// be identical to the index a full rebuild from the same documents produces. It
// compares every table, so a table the refresh forgets (or writes differently)
// fails here rather than silently serving a stale projection.
//
// The unhandled cases are asserted too, so the fallback contract (decline and
// rebuild) is covered rather than assumed.
func TestRefreshDocumentMatchesFullRebuild(t *testing.T) {
	t.Parallel()

	flowPath := t.TempDir()
	documents := refreshFixtureDocuments()

	indexPath := filepath.Join(flowPath, "config", "flow.index")
	if err := RebuildFromWorkspaceDocuments(indexPath, flowPath, documents, nil); err != nil {
		t.Fatalf("RebuildFromWorkspaceDocuments() error = %v", err)
	}

	cases := []struct {
		name string
		id   string
		// path overrides the document's path, for cases that move it.
		path string
		// sameProjection marks a handled case whose projection legitimately does
		// not change (the edit is normalized away), which the "did anything change"
		// guard below must allow.
		sameProjection bool
		change         func(markdown.Document) markdown.Document
		wantHandled    bool
	}{
		{
			name: "body edit",
			id:   "note-alpha",
			change: func(document markdown.Document) markdown.Document {
				note := document.(markdown.NoteDocument)
				note.Body = "rewritten body\n\nwith a second paragraph\n"
				return note
			},
			wantHandled: true,
		},
		{
			name: "body edit that adds an inline reference",
			id:   "note-beta",
			change: func(document markdown.Document) markdown.Document {
				note := document.(markdown.NoteDocument)
				note.Body = "beta now points at [[Beta Two]]\n"
				return note
			},
			wantHandled: true,
		},
		{
			name: "body edit that removes an inline reference",
			id:   "note-alpha",
			change: func(document markdown.Document) markdown.Document {
				note := document.(markdown.NoteDocument)
				note.Body = "alpha body, references removed\n"
				return note
			},
			wantHandled: true,
		},
		{
			name: "description edit",
			id:   "note-alpha",
			change: func(document markdown.Document) markdown.Document {
				note := document.(markdown.NoteDocument)
				note.Metadata.Description = "a new description"
				return note
			},
			wantHandled: true,
		},
		{
			name: "tags edit",
			id:   "note-alpha",
			change: func(document markdown.Document) markdown.Document {
				note := document.(markdown.NoteDocument)
				note.Metadata.Tags = []string{"renamed", "tag"}
				return note
			},
			wantHandled: true,
		},
		{
			name: "task status edit",
			id:   "task-one",
			change: func(document markdown.Document) markdown.Document {
				task := document.(markdown.TaskDocument)
				task.Metadata.Status = "Done"
				return task
			},
			wantHandled: true,
		},
		{
			name: "command run edit",
			id:   "command-one",
			change: func(document markdown.Document) markdown.Document {
				command := document.(markdown.CommandDocument)
				command.Metadata.Run = "go test ./... -count=1"
				return command
			},
			wantHandled: true,
		},
		{
			name: "title edit is not handled (other documents resolve against it)",
			id:   "note-alpha",
			change: func(document markdown.Document) markdown.Document {
				note := document.(markdown.NoteDocument)
				note.Metadata.Title = "Alpha Renamed"
				return note
			},
			wantHandled: false,
		},
		{
			name: "declared link edit is not handled (note links are shared by a pair)",
			id:   "note-alpha",
			change: func(document markdown.Document) markdown.Document {
				note := document.(markdown.NoteDocument)
				note.Metadata.Links = []markdown.NodeLink{{Node: "task-one"}}
				return note
			},
			wantHandled: false,
		},
		{
			name:           "metadata graph edit is handled, because the path decides the graph",
			id:             "note-alpha",
			sameProjection: true,
			change: func(document markdown.Document) markdown.Document {
				note := document.(markdown.NoteDocument)
				note.Metadata.Graph = "other/project"
				return note
			},
			wantHandled: true,
		},
		{
			name:        "move to another graph is not handled",
			id:          "note-alpha",
			path:        "data/content/other/notes/alpha.md",
			change:      func(document markdown.Document) markdown.Document { return document },
			wantHandled: false,
		},
	}

	for _, testCase := range cases {
		testCase := testCase
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()

			casePath := filepath.Join(t.TempDir(), "flow.index")
			if err := RebuildFromWorkspaceDocuments(casePath, flowPath, documents, nil); err != nil {
				t.Fatalf("RebuildFromWorkspaceDocuments() error = %v", err)
			}
			before := snapshotIndex(t, casePath)

			target, ok := findFixtureDocument(documents, testCase.id)
			if !ok {
				t.Fatalf("fixture document %q not found", testCase.id)
			}
			changed := testCase.change(target.Document)
			targetPath := target.Path
			if testCase.path != "" {
				targetPath = testCase.path
			}

			handled, err := RefreshDocument(RefreshDocumentRequest{
				IndexPath: casePath,
				FlowPath:  flowPath,
				Path:      targetPath,
				Document:  changed,
			})
			if err != nil {
				t.Fatalf("RefreshDocument() error = %v", err)
			}
			if handled != testCase.wantHandled {
				t.Fatalf("RefreshDocument() handled = %v, want %v", handled, testCase.wantHandled)
			}

			var want string
			if handled {
				// What the refresh claims to be equivalent to: the same change
				// projected by a full rebuild.
				want = filepath.Join(t.TempDir(), "flow.index")
				replaced := replaceFixtureDocument(documents, target.Path, changed)
				if err := RebuildFromWorkspaceDocuments(want, flowPath, replaced, nil); err != nil {
					t.Fatalf("RebuildFromWorkspaceDocuments(replaced) error = %v", err)
				}
			} else {
				// A decline must leave the index exactly as it found it.
				want = filepath.Join(t.TempDir(), "flow.index")
				if err := RebuildFromWorkspaceDocuments(want, flowPath, documents, nil); err != nil {
					t.Fatalf("RebuildFromWorkspaceDocuments(baseline) error = %v", err)
				}
			}

			after := snapshotIndex(t, casePath)
			if handled && !testCase.sameProjection {
				if reflect.DeepEqual(after, before) {
					t.Fatal("a handled refresh changed nothing; the case does not exercise the refresh")
				}
			} else if !reflect.DeepEqual(after, before) {
				t.Fatalf("a declined refresh modified the index: %s", diffSnapshots(before, after))
			}

			expected := snapshotIndex(t, want)
			if !reflect.DeepEqual(after, expected) {
				t.Fatalf("index after refresh differs from a full rebuild: %s", diffSnapshots(expected, after))
			}
		})
	}
}

// TestRefreshDocumentDeclinesUnknownDocument covers the other reason the caller
// must rebuild: a document the index has never seen, which is how a create looks.
func TestRefreshDocumentDeclinesUnknownDocument(t *testing.T) {
	t.Parallel()

	flowPath := t.TempDir()
	documents := refreshFixtureDocuments()

	indexPath := filepath.Join(flowPath, "config", "flow.index")
	if err := RebuildFromWorkspaceDocuments(indexPath, flowPath, documents, nil); err != nil {
		t.Fatalf("RebuildFromWorkspaceDocuments() error = %v", err)
	}
	before := snapshotIndex(t, indexPath)

	handled, err := RefreshDocument(RefreshDocumentRequest{
		IndexPath: indexPath,
		FlowPath:  flowPath,
		Path:      "data/content/demo/notes/new-note.md",
		Document: markdown.NoteDocument{
			Metadata: markdown.NoteMetadata{CommonFields: markdown.CommonFields{ID: "note-new", Type: markdown.NoteType, Graph: "demo/notes", Title: "New"}},
			Body:     "new body\n",
		},
	})
	if err != nil {
		t.Fatalf("RefreshDocument(unknown document) error = %v", err)
	}
	if handled {
		t.Fatal("RefreshDocument(unknown document) handled = true, want false so the caller rebuilds")
	}
	if after := snapshotIndex(t, indexPath); !reflect.DeepEqual(after, before) {
		t.Fatalf("a declined refresh modified the index: %s", diffSnapshots(before, after))
	}
}

func refreshFixtureDocuments() []markdown.WorkspaceDocument {
	return []markdown.WorkspaceDocument{
		{
			Path: "data/home.md",
			Document: markdown.HomeDocument{
				Metadata: markdown.CommonFields{ID: "home", Type: markdown.HomeType, Title: "Home"},
				Body:     "# Home\n",
			},
		},
		{
			Path: "data/content/demo/notes/alpha.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "note-alpha", Type: markdown.NoteType, Graph: "demo/notes", Title: "Alpha", Description: "alpha description", Tags: []string{"design"}},
					Links:        []markdown.NodeLink{{Node: "note-beta", Context: "context", Relationships: []string{"relates-to"}}},
				},
				Body: "alpha points at [[Beta Two]]\n",
			},
		},
		{
			Path: "data/content/demo/notes/beta.md",
			Document: markdown.NoteDocument{
				Metadata: markdown.NoteMetadata{
					CommonFields: markdown.CommonFields{ID: "note-beta", Type: markdown.NoteType, Graph: "demo/notes", Title: "Beta Two"},
				},
				Body: "beta body\n",
			},
		},
		{
			Path: "data/content/demo/execution/task.md",
			Document: markdown.TaskDocument{
				Metadata: markdown.TaskMetadata{
					CommonFields: markdown.CommonFields{ID: "task-one", Type: markdown.TaskType, Graph: "demo/execution", Title: "Task One"},
					Status:       "Ready",
					Links:        []markdown.NodeLink{{Node: "note-alpha", Relationships: []string{"depends-on"}}},
				},
				Body: "task body\n",
			},
		},
		{
			Path: "data/content/demo/execution/command.md",
			Document: markdown.CommandDocument{
				Metadata: markdown.CommandMetadata{
					CommonFields: markdown.CommonFields{ID: "command-one", Type: markdown.CommandType, Graph: "demo/execution", Title: "Command One"},
					Name:         "build",
					Run:          "make build",
					Env:          map[string]string{"MODE": "dev"},
				},
				Body: "command body\n",
			},
		},
	}
}

func findFixtureDocument(documents []markdown.WorkspaceDocument, id string) (markdown.WorkspaceDocument, bool) {
	for _, item := range documents {
		if item.Document.ID() == id {
			return item, true
		}
	}
	return markdown.WorkspaceDocument{}, false
}

func replaceFixtureDocument(documents []markdown.WorkspaceDocument, path string, document markdown.Document) []markdown.WorkspaceDocument {
	replaced := make([]markdown.WorkspaceDocument, 0, len(documents))
	for _, item := range documents {
		if item.Path == path {
			replaced = append(replaced, markdown.WorkspaceDocument{Path: path, Document: document})
			continue
		}
		replaced = append(replaced, item)
	}
	return replaced
}

// indexTables lists every table the projection writes, so a snapshot cannot
// silently miss one.
var indexTables = []string{
	"documents",
	"parse_failures",
	"graph_nodes",
	"hard_dependencies",
	"soft_references",
	"note_links",
	"command_lookup",
	"command_env",
	"edges",
	"graph_edge_violations",
}

// snapshotIndex reads every row of every projection table, so two indexes can be
// compared as data rather than as bytes.
func snapshotIndex(t *testing.T, indexPath string) map[string][]string {
	t.Helper()

	database, err := openIndexDB(indexPath)
	if err != nil {
		t.Fatalf("openIndexDB(%s) error = %v", indexPath, err)
	}
	defer database.Close()

	snapshot := make(map[string][]string, len(indexTables))
	for _, table := range indexTables {
		rows, err := database.Query(`SELECT * FROM ` + table)
		if err != nil {
			t.Fatalf("query %s: %v", table, err)
		}
		columns, err := rows.Columns()
		if err != nil {
			rows.Close()
			t.Fatalf("columns of %s: %v", table, err)
		}

		entries := make([]string, 0)
		for rows.Next() {
			values := make([]any, len(columns))
			pointers := make([]any, len(columns))
			for i := range values {
				pointers[i] = &values[i]
			}
			if err := rows.Scan(pointers...); err != nil {
				rows.Close()
				t.Fatalf("scan %s: %v", table, err)
			}
			entry := ""
			for i, column := range columns {
				entry += fmt.Sprintf("%s=%v;", column, formatSnapshotValue(values[i]))
			}
			entries = append(entries, entry)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			t.Fatalf("read %s: %v", table, err)
		}
		rows.Close()

		slices.Sort(entries)
		snapshot[table] = entries
	}

	return snapshot
}

func formatSnapshotValue(value any) string {
	switch typed := value.(type) {
	case nil:
		return "<null>"
	case []byte:
		return string(typed)
	default:
		return fmt.Sprint(value)
	}
}

// diffSnapshots reports the first table that differs, with the rows involved, so
// a failure names the projection instead of dumping both indexes.
func diffSnapshots(want map[string][]string, got map[string][]string) string {
	for _, table := range indexTables {
		if reflect.DeepEqual(want[table], got[table]) {
			continue
		}
		return fmt.Sprintf("table %s:\n  want %v\n   got %v", table, want[table], got[table])
	}
	return "snapshots differ in no known table"
}
