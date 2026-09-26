package index

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestProductionFilesDoNotReadMarkdown pins the invariant that the derived
// index is a projection of `flow.db` and never a scan of `.flow/data`.
//
// The Markdown-scanning rebuild used to ship in this package as `index.Rebuild`.
// It had no production caller, but it meant the binary still carried a path that
// could rebuild the index from `.md` files, which contradicts "the database is
// the source of truth". It now lives in markdown_fixture_test.go and is compiled
// only for tests.
//
// This test parses every non-test file in this package and fails if any function
// parses a document or opens a file, so the loader cannot quietly come back.
// Two narrow filesystem reads remain, and both are content-free:
//
//   - collectGraphDirPaths walks `data/content` for *directory names* only, so a
//     graph created without documents still appears in the graph projection.
//   - search.go stats the index file to decide whether to rebuild it.
//
// Directory walks are therefore allowed in collectGraphDirPaths and nowhere else.
func TestProductionFilesDoNotReadMarkdown(t *testing.T) {
	banned := map[string]string{
		"markdown.ParseDocument": "parses a Markdown document",
		"os.ReadFile":            "opens a file",
		"os.Open":                "opens a file", "os.OpenFile": "opens a file",
		"rebuildFromMarkdownFixture": "rebuilds the index from Markdown fixtures",
	}
	// Existence checks are allowed: collectGraphDirPaths stats the content
	// directory, and search.go stats the index file. Neither reads a byte of
	// Markdown, which is the thing this guard is about.
	// walkAllowed lists functions that may traverse directories. They must still
	// never read file contents, so the banned set above applies to them too.
	walkAllowed := map[string]bool{
		"collectGraphDirPaths": true,
	}
	walkBanned := map[string]string{
		"filepath.WalkDir": "walks a directory tree",
		"filepath.Walk":    "walks a directory tree",
		"fs.WalkDir":       "walks a directory tree",
	}

	fset := token.NewFileSet()
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("ReadDir(.): %v", err)
	}

	checked := 0
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}

		checked++
		path := filepath.Join(".", name)
		file, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
		if err != nil {
			t.Fatalf("parse %s: %v", path, err)
		}

		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok {
				continue
			}
			ast.Inspect(fn.Body, func(node ast.Node) bool {
				call, ok := node.(*ast.CallExpr)
				if !ok {
					return true
				}
				selector := selectorName(call.Fun)
				if selector == "" {
					return true
				}
				if reason, found := banned[selector]; found {
					t.Errorf("%s: %s %s", path, selector, reason)
					return true
				}
				if reason, found := walkBanned[selector]; found && !walkAllowed[fn.Name.Name] {
					t.Errorf("%s: %s in %s %s; the index must not traverse the Markdown tree",
						path, selector, fn.Name.Name, reason)
				}
				return true
			})
		}
	}

	if checked < 3 {
		t.Fatalf("only %d production files checked; the glob is wrong", checked)
	}
}

// selectorName renders call.Fun as "pkg.Func" for the forms this guard cares about.
func selectorName(fun ast.Expr) string {
	switch target := fun.(type) {
	case *ast.SelectorExpr:
		ident, ok := target.X.(*ast.Ident)
		if !ok {
			return ""
		}
		return ident.Name + "." + target.Sel.Name
	case *ast.Ident:
		return target.Name
	default:
		return ""
	}
}
