package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"path/filepath"
	"sort"
	"strings"

	"github.com/lex/flow/internal/core"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/workspace"
)

// writeJSONLine writes one JSON value followed by a newline. HTML escaping is
// off so Markdown bodies stay readable for agents and tools.
func writeJSONLine(w io.Writer, value any) error {
	encoder := json.NewEncoder(w)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return fmt.Errorf("write json: %w", err)
	}
	return nil
}

// writeDocumentResult writes one document mutation result as JSON.
func writeDocumentResult(w io.Writer, document markdown.WorkspaceDocument, action string) error {
	payload := map[string]any{
		"action":      strings.ToLower(action),
		"id":          document.Document.ID(),
		"type":        string(document.Document.Kind()),
		"graph":       document.Document.Graph(),
		"title":       document.Document.Title(),
		"description": document.Document.Description(),
		"path":        document.Path,
		"body":        document.Document.BodyContent(),
		"tags":        document.Document.Tags(),
	}
	switch task := document.Document.(type) {
	case markdown.TaskDocument:
		payload["status"] = task.Metadata.Status
		if task.Metadata.Start != "" {
			payload["start"] = task.Metadata.Start
		}
		if task.Metadata.Due != "" {
			payload["due"] = task.Metadata.Due
		}
	case markdown.CommandDocument:
		payload["name"] = task.Metadata.Name
		payload["run"] = task.Metadata.Run
	}
	return writeJSONLine(w, payload)
}

func documentSelectorLabel(id, pathValue string) string {
	if id != "" {
		return id
	}
	return pathValue
}

// findDocumentByID loads every document and returns the one with the given id.
func findDocumentByID(root workspace.Root, id string) (markdown.WorkspaceDocument, error) {
	documents, err := workspace.LoadDocuments(root.FlowPath)
	if err != nil {
		return markdown.WorkspaceDocument{}, err
	}
	for _, item := range documents {
		if item.Document.ID() == id {
			return item, nil
		}
	}
	return markdown.WorkspaceDocument{}, fmt.Errorf("document not found: %s", id)
}

// deleteDocumentCommand deletes one document by id or path, optionally as a dry
// run, and prints a JSON or human result.
func deleteDocumentCommand(global bool, env commandEnv, id, pathValue string, force, dryRun, asJSON bool) error {
	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	targetPath := pathValue
	var targetID string
	if id != "" {
		document, err := findDocumentByID(root, id)
		if err != nil {
			return err
		}
		targetID = document.Document.ID()
		targetPath = document.Path
	} else {
		documents, err := workspace.LoadDocuments(root.FlowPath)
		if err != nil {
			return err
		}
		found := false
		for _, item := range documents {
			if item.Path == pathValue {
				targetID = item.Document.ID()
				found = true
				break
			}
		}
		if !found {
			return fmt.Errorf("document not found at path: %s", pathValue)
		}
	}

	if dryRun {
		payload := map[string]any{
			"action": "delete",
			"dryRun": true,
			"id":     targetID,
			"path":   targetPath,
			"force":  force,
		}
		if asJSON {
			return writeJSONLine(env.stdout, payload)
		}
		fmt.Fprintf(env.stdout, "Would delete document %s at %s\n", targetID, targetPath)
		return nil
	}

	var relativePath string
	var strippedReferences []string
	if id != "" {
		if force {
			relativePath, strippedReferences, err = workspace.ForceDeleteDocumentByID(root, id)
		} else {
			relativePath, err = workspace.DeleteDocumentByID(root, id)
		}
	} else {
		if force {
			relativePath, strippedReferences, err = workspace.ForceDeleteDocumentByPath(root, pathValue)
		} else {
			relativePath, err = workspace.DeleteDocumentByPath(root, pathValue)
		}
	}
	if err != nil {
		return err
	}
	if strippedReferences == nil {
		strippedReferences = []string{}
	}

	if asJSON {
		return writeJSONLine(env.stdout, map[string]any{
			"action":             "delete",
			"deleted":            true,
			"id":                 targetID,
			"path":               relativePath,
			"force":              force,
			"strippedReferences": strippedReferences,
		})
	}
	if force {
		if len(strippedReferences) > 0 {
			fmt.Fprintf(env.stdout, "Force deleted document at %s (stripped dangling references from %s)\n", relativePath, strings.Join(strippedReferences, ", "))
		} else {
			fmt.Fprintf(env.stdout, "Force deleted document at %s\n", relativePath)
		}
	} else {
		fmt.Fprintf(env.stdout, "Deleted document at %s\n", relativePath)
	}
	return nil
}

// runNodeCreate wraps `flow create` for the canonical node command family.
func runNodeCreate(global bool, args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writeNodeCreateHelp) {
		return nil
	}
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		if _, err := parseDocumentTypeArg(args[0]); err == nil {
			return runCreate(global, args, env)
		}
	}

	documentType := ""
	remaining := make([]string, 0, len(args)+1)
	for index := 0; index < len(args); index++ {
		arg := args[index]
		if arg == "--type" && index+1 < len(args) {
			documentType = args[index+1]
			index++
			continue
		}
		if strings.HasPrefix(arg, "--type=") {
			documentType = strings.TrimPrefix(arg, "--type=")
			continue
		}
		remaining = append(remaining, arg)
	}
	if documentType == "" {
		return fmt.Errorf("flow node create requires a type: note, task, or command (positional or --type)")
	}
	if _, err := parseDocumentTypeArg(documentType); err != nil {
		return err
	}
	return runCreate(global, append([]string{documentType}, remaining...), env)
}

func runNodeDelete(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("node delete", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() { writeNodeDeleteHelp(env.stdout) }
	id := flagSet.String("id", "", "node id")
	pathValue := flagSet.String("path", "", "document path relative to .flow")
	force := flagSet.Bool("force", false, "strip dangling references first")
	dryRun := flagSet.Bool("dry-run", false, "report without deleting")
	asJSON := flagSet.Bool("json", false, "print a machine-readable result")
	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeNodeDeleteHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}
	if *id == "" && *pathValue == "" {
		return fmt.Errorf("flow node delete requires --id or --path")
	}
	if *id != "" && *pathValue != "" {
		return fmt.Errorf("flow node delete takes either --id or --path, not both")
	}
	return deleteDocumentCommand(global, env, *id, *pathValue, *force, *dryRun, *asJSON)
}

func runNodeMove(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("node move", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() { writeNodeMoveHelp(env.stdout) }
	id := flagSet.String("id", "", "node id")
	toGraph := flagSet.String("to-graph", "", "target graph")
	toFile := flagSet.String("to-file", "", "target file name")
	dryRun := flagSet.Bool("dry-run", false, "report without moving")
	asJSON := flagSet.Bool("json", false, "print a machine-readable result")
	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeNodeMoveHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}
	if *id == "" {
		return fmt.Errorf("flow node move requires --id")
	}
	if *toGraph == "" {
		return fmt.Errorf("flow node move requires --to-graph")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}
	document, err := findDocumentByID(root, *id)
	if err != nil {
		return err
	}
	targetFile := filepath.Base(filepath.FromSlash(document.Path))
	if *toFile != "" {
		targetFile = ensureMarkdownFileName(*toFile)
	}
	targetGraph := strings.Trim(strings.TrimSpace(*toGraph), "/")
	newID := deriveCreateDocumentID(targetGraph, targetFile)
	newPath := "data/content/" + targetGraph + "/" + targetFile

	if *dryRun {
		payload := map[string]any{
			"action":   "move",
			"dryRun":   true,
			"fromId":   document.Document.ID(),
			"fromPath": document.Path,
			"toId":     newID,
			"toGraph":  targetGraph,
			"toPath":   newPath,
		}
		if *asJSON {
			return writeJSONLine(env.stdout, payload)
		}
		fmt.Fprintf(env.stdout, "Would move node %s to %s (%s)\n", document.Document.ID(), newID, newPath)
		return nil
	}

	moved, err := workspace.UpdateDocumentByID(root, *id, workspace.DocumentPatch{
		Graph:    &targetGraph,
		FileName: &targetFile,
		ID:       &newID,
	})
	if err != nil {
		return err
	}
	if *asJSON {
		return writeJSONLine(env.stdout, map[string]any{
			"action":   "move",
			"moved":    true,
			"fromId":   document.Document.ID(),
			"fromPath": document.Path,
			"toId":     moved.Document.ID(),
			"toGraph":  targetGraph,
			"toPath":   moved.Path,
		})
	}
	fmt.Fprintf(env.stdout, "Moved node %s to %s\n", document.Document.ID(), moved.Path)
	return nil
}

func runNodeMerge(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("node merge", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() { writeNodeMergeHelp(env.stdout) }
	targetID := flagSet.String("id", "", "target node id")
	asJSON := flagSet.Bool("json", false, "print a machine-readable result")
	var fromIDs stringListFlag
	flagSet.Var(&fromIDs, "from", "repeatable source node id")
	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeNodeMergeHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}
	if *targetID == "" {
		return fmt.Errorf("flow node merge requires --id")
	}
	if len(fromIDs) == 0 {
		return fmt.Errorf("flow node merge requires at least one --from")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}
	ids := append([]string{*targetID}, []string(fromIDs)...)
	merged, err := workspace.MergeDocuments(root, workspace.MergeDocumentsInput{DocumentIDs: ids})
	if err != nil {
		return err
	}
	if *asJSON {
		return writeJSONLine(env.stdout, map[string]any{
			"action":     "merge",
			"merged":     true,
			"targetId":   merged.Document.ID(),
			"targetPath": merged.Path,
			"mergedIds":  []string(fromIDs),
		})
	}
	fmt.Fprintf(env.stdout, "Merged %d document(s) into %s at %s\n", len(fromIDs), merged.Document.ID(), merged.Path)
	return nil
}

// splitBoolFlagsAndPositionals separates boolean flags from positional
// arguments so commands accept them in any order.
func splitBoolFlagsAndPositionals(args []string) (flagArgs []string, positional []string) {
	for _, arg := range args {
		if strings.HasPrefix(arg, "-") {
			flagArgs = append(flagArgs, arg)
			continue
		}
		positional = append(positional, arg)
	}
	return flagArgs, positional
}

func runGraphCreate(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("graph create", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() { writeGraphCreateHelp(env.stdout) }
	asJSON := flagSet.Bool("json", false, "print a machine-readable result")
	flagArgs, positional := splitBoolFlagsAndPositionals(args)
	helpShown, err := parseFlagSetWithHelp(flagSet, flagArgs, env, writeGraphCreateHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}
	if len(positional) != 1 || strings.TrimSpace(positional[0]) == "" {
		return fmt.Errorf("flow graph create requires one graph name")
	}
	name := strings.Trim(strings.TrimSpace(positional[0]), "/")

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}
	if err := workspace.CreateGraph(root, workspace.CreateGraphInput{Name: name}); err != nil {
		return err
	}
	if *asJSON {
		return writeJSONLine(env.stdout, map[string]any{"action": "create", "created": true, "graph": name})
	}
	fmt.Fprintf(env.stdout, "Created graph %s\n", name)
	return nil
}

func runGraphRename(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("graph rename", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() { writeGraphRenameHelp(env.stdout) }
	asJSON := flagSet.Bool("json", false, "print a machine-readable result")
	flagArgs, positional := splitBoolFlagsAndPositionals(args)
	helpShown, err := parseFlagSetWithHelp(flagSet, flagArgs, env, writeGraphRenameHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}
	if len(positional) != 2 {
		return fmt.Errorf("flow graph rename requires <old-graph> <new-graph>")
	}
	oldName := strings.Trim(strings.TrimSpace(positional[0]), "/")
	newName := strings.Trim(strings.TrimSpace(positional[1]), "/")

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}
	if err := workspace.RenameGraph(root, oldName, newName); err != nil {
		return err
	}
	if *asJSON {
		return writeJSONLine(env.stdout, map[string]any{"action": "rename", "renamed": true, "from": oldName, "to": newName})
	}
	fmt.Fprintf(env.stdout, "Renamed graph %s to %s\n", oldName, newName)
	return nil
}

func runGraphDelete(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("graph delete", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() { writeGraphDeleteHelp(env.stdout) }
	dryRun := flagSet.Bool("dry-run", false, "report without deleting")
	asJSON := flagSet.Bool("json", false, "print a machine-readable result")
	flagArgs, positional := splitBoolFlagsAndPositionals(args)
	helpShown, err := parseFlagSetWithHelp(flagSet, flagArgs, env, writeGraphDeleteHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}
	if len(positional) != 1 || strings.TrimSpace(positional[0]) == "" {
		return fmt.Errorf("flow graph delete requires one graph name")
	}
	name := strings.Trim(strings.TrimSpace(positional[0]), "/")

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}
	if *dryRun {
		documents, err := workspace.LoadDocuments(root.FlowPath)
		if err != nil {
			return err
		}
		doomed := []string{}
		for _, item := range documents {
			graphPath, ok, err := markdown.GraphPathFromWorkspacePath(item.Path)
			if err != nil || !ok {
				continue
			}
			if graphPath == name || strings.HasPrefix(graphPath, name+"/") {
				doomed = append(doomed, item.Document.ID())
			}
		}
		sort.Strings(doomed)
		if *asJSON {
			return writeJSONLine(env.stdout, map[string]any{"action": "delete", "dryRun": true, "graph": name, "documentIds": doomed, "count": len(doomed)})
		}
		fmt.Fprintf(env.stdout, "Would delete graph %s (%d document(s))\n", name, len(doomed))
		return nil
	}
	if err := workspace.DeleteGraph(root, name); err != nil {
		return err
	}
	if *asJSON {
		return writeJSONLine(env.stdout, map[string]any{"action": "delete", "deleted": true, "graph": name})
	}
	fmt.Fprintf(env.stdout, "Deleted graph %s\n", name)
	return nil
}

func runHome(global bool, args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writeHomeHelp) {
		return nil
	}
	if len(args) == 0 {
		return fmt.Errorf("flow home requires a subcommand: get or set")
	}
	switch args[0] {
	case "get":
		flagSet := flag.NewFlagSet("home get", flag.ContinueOnError)
		flagSet.SetOutput(io.Discard)
		flagSet.Usage = func() { writeHomeHelp(env.stdout) }
		asJSON := flagSet.Bool("json", false, "print a machine-readable result")
		helpShown, err := parseFlagSetWithHelp(flagSet, args[1:], env, writeHomeHelp)
		if err != nil {
			return err
		}
		if helpShown {
			return nil
		}
		root, err := resolveRoot(global, env)
		if err != nil {
			return err
		}
		home, err := workspace.LoadHomeDocument(root)
		if err != nil {
			return err
		}
		if *asJSON {
			return writeJSONLine(env.stdout, map[string]any{
				"id":          "home",
				"type":        "home",
				"title":       home.Metadata.Title,
				"description": home.Metadata.Description,
				"body":        home.Body,
			})
		}
		fmt.Fprintf(env.stdout, "# %s\n", home.Metadata.Title)
		if home.Metadata.Description != "" {
			fmt.Fprintf(env.stdout, "Description: %s\n", home.Metadata.Description)
		}
		if home.Body != "" {
			fmt.Fprintf(env.stdout, "\n%s", home.Body)
		}
		return nil
	case "set":
		flagSet := flag.NewFlagSet("home set", flag.ContinueOnError)
		flagSet.SetOutput(io.Discard)
		flagSet.Usage = func() { writeHomeHelp(env.stdout) }
		title := flagSet.String("title", "", "home title")
		description := flagSet.String("description", "", "home description")
		body := flagSet.String("body", "", "home body markdown")
		bodyFile := flagSet.String("body-file", "", "read body from a file, or stdin with -")
		asJSON := flagSet.Bool("json", false, "print a machine-readable result")
		helpShown, err := parseFlagSetWithHelp(flagSet, args[1:], env, writeHomeHelp)
		if err != nil {
			return err
		}
		if helpShown {
			return nil
		}
		visited := map[string]bool{}
		flagSet.Visit(func(flagValue *flag.Flag) { visited[flagValue.Name] = true })
		if !visited["title"] && !visited["description"] && !visited["body"] && !visited["body-file"] {
			return fmt.Errorf("flow home set requires at least one field: --title, --description, --body, or --body-file")
		}
		bodyValue, err := resolveBodyFlag(*body, *bodyFile, env)
		if err != nil {
			return err
		}
		root, err := resolveRoot(global, env)
		if err != nil {
			return err
		}
		current, err := workspace.LoadHomeDocument(root)
		if err != nil {
			return err
		}
		input := workspace.HomeUpdateInput{
			Title:       current.Metadata.Title,
			Description: current.Metadata.Description,
			Body:        current.Body,
		}
		if visited["title"] {
			input.Title = *title
		}
		if visited["description"] {
			input.Description = *description
		}
		if visited["body"] || visited["body-file"] {
			input.Body = bodyValue
		}
		home, err := workspace.SaveHomeDocument(root, input)
		if err != nil {
			return err
		}
		if *asJSON {
			return writeJSONLine(env.stdout, map[string]any{
				"action":      "update",
				"id":          "home",
				"type":        "home",
				"title":       home.Document.Title(),
				"description": home.Document.Description(),
				"body":        home.Document.BodyContent(),
				"path":        home.Path,
			})
		}
		fmt.Fprintf(env.stdout, "Updated home document at %s\n", home.Path)
		return nil
	default:
		return fmt.Errorf("unknown home subcommand %q; use `flow home --help`", args[0])
	}
}

func runPin(global bool, args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writePinHelp) {
		return nil
	}
	if len(args) == 0 {
		return fmt.Errorf("flow pin requires a subcommand: list, add, or remove")
	}
	subcommand := args[0]
	flagSet := flag.NewFlagSet("pin "+subcommand, flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() { writePinHelp(env.stdout) }
	asJSON := flagSet.Bool("json", false, "print a machine-readable result")
	var documentID, blockID *string
	var offset, limit *int
	if subcommand == "list" {
		offset = flagSet.Int("offset", 0, "page offset")
		limit = flagSet.Int("limit", 20, "page size (1-100)")
	} else {
		documentID = flagSet.String("document", "", "document id")
		blockID = flagSet.String("block", "", "block id")
	}
	helpShown, err := parseFlagSetWithHelp(flagSet, args[1:], env, writePinHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}
	if subcommand != "list" && subcommand != "add" && subcommand != "remove" {
		return fmt.Errorf("unknown pin subcommand %q; use `flow pin --help`", subcommand)
	}
	if subcommand != "list" {
		if *documentID == "" || *blockID == "" {
			return fmt.Errorf("flow pin %s requires --document and --block", subcommand)
		}
	}
	if subcommand == "list" && (*offset < 0 || *limit <= 0) {
		return fmt.Errorf("flow pin list requires --offset >= 0 and --limit > 0")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}
	storePath := workspace.FlowDatabasePath(root.FlowPath)

	switch subcommand {
	case "list":
		page, err := core.ListPinnedBlocks(storePath, *offset, *limit)
		if err != nil {
			return err
		}
		if *asJSON {
			return writeJSONLine(env.stdout, page)
		}
		if len(page.Items) == 0 {
			fmt.Fprintln(env.stdout, "No pinned blocks")
			return nil
		}
		for _, item := range page.Items {
			fmt.Fprintf(env.stdout, "- %s / %s :: %s\n", item.DocumentID, item.BlockID, strings.TrimSpace(item.Snippet))
		}
		return nil
	case "add":
		if err := core.PinBlock(storePath, *documentID, *blockID); err != nil {
			return err
		}
		if *asJSON {
			return writeJSONLine(env.stdout, map[string]any{"action": "pin", "pinned": true, "documentId": *documentID, "blockId": *blockID})
		}
		fmt.Fprintf(env.stdout, "Pinned block %s in %s\n", *blockID, *documentID)
		return nil
	default:
		if err := core.UnpinBlock(storePath, *documentID, *blockID); err != nil {
			return err
		}
		if *asJSON {
			return writeJSONLine(env.stdout, map[string]any{"action": "unpin", "unpinned": true, "documentId": *documentID, "blockId": *blockID})
		}
		fmt.Fprintf(env.stdout, "Unpinned block %s in %s\n", *blockID, *documentID)
		return nil
	}
}

type commandFlagInfo struct {
	Name        string `json:"name"`
	Type        string `json:"type"`
	Description string `json:"description"`
}

type commandInfo struct {
	Name        string            `json:"name"`
	Summary     string            `json:"summary"`
	Usage       string            `json:"usage"`
	Flags       []commandFlagInfo `json:"flags,omitempty"`
	Subcommands []commandInfo     `json:"subcommands,omitempty"`
}

func commandCatalog() []commandInfo {
	flagInfo := func(name, flagType, description string) commandFlagInfo {
		return commandFlagInfo{Name: name, Type: flagType, Description: description}
	}
	return []commandInfo{
		{Name: "commands", Summary: "List every command, subcommand, and flag", Usage: "flow commands [--json]", Flags: []commandFlagInfo{flagInfo("--json", "bool", "print the full command catalog as JSON")}},
		{Name: "init", Summary: "Initialize local or global workspace files", Usage: "flow [-g] init"},
		{Name: "version", Summary: "Print Flow version", Usage: "flow version"},
		{Name: "configure", Summary: "Configure workspace settings or print them", Usage: "flow [-g] configure [options]", Flags: []commandFlagInfo{
			flagInfo("--gui-port", "int", "GUI server port"), flagInfo("--appearance", "string", "system, light, or dark"),
			flagInfo("--panel-left-ratio", "float", "left panel width ratio"), flagInfo("--panel-right-ratio", "float", "right panel width ratio"),
			flagInfo("--command-timeout", "duration", "command node timeout"), flagInfo("--graph-color", "string", "repeatable <graph>=<color>"),
			flagInfo("--graph-canvas", "string", "repeatable <graph>=on|off"), flagInfo("--jira-host", "string", "Jira base URL"),
			flagInfo("--jira-project", "string", "repeatable Jira project key"), flagInfo("--workspace", "string", "global workspace path (with -g)"),
		}},
		{Name: "create", Summary: "Create a note, task, or command document", Usage: "flow create <note|task|command> --file <name> --graph <graph> [options]", Flags: createFlagInfos()},
		{Name: "update", Summary: "Update a document by path", Usage: "flow update --path <relative-path> [options]", Flags: []commandFlagInfo{
			flagInfo("--path", "string", "document path relative to .flow (required)"), flagInfo("--id", "string", "new document id"),
			flagInfo("--graph", "string", "move to another graph"), flagInfo("--title", "string", "document title"),
			flagInfo("--description", "string", "document description"), flagInfo("--created-at", "string", "creation timestamp"),
			flagInfo("--updated-at", "string", "update timestamp"), flagInfo("--body", "string", "markdown body"),
			flagInfo("--body-file", "string", "read body from file or -"), flagInfo("--tag", "string", "repeatable tag"),
			flagInfo("--reference", "string", "repeatable reference id"), flagInfo("--status", "string", "task status"),
			flagInfo("--start", "string", "task start date YYYY-MM-DD"), flagInfo("--due", "string", "task due date YYYY-MM-DD"),
			flagInfo("--name", "string", "command short name"), flagInfo("--env", "string", "repeatable KEY=VALUE"),
			flagInfo("--run", "string", "command run string"), flagInfo("--json", "bool", "machine-readable output"),
		}},
		{Name: "delete", Summary: "Delete a document by path or id", Usage: "flow delete --path <relative-path> | --id <node-id> [options]", Flags: []commandFlagInfo{
			flagInfo("--path", "string", "document path relative to .flow"), flagInfo("--id", "string", "document node id"),
			flagInfo("--force", "bool", "strip dangling references first"), flagInfo("--dry-run", "bool", "report without deleting"),
			flagInfo("--json", "bool", "machine-readable output"),
		}},
		{Name: "node", Summary: "Node create, read, update, delete, move, merge, and link operations", Usage: "flow node <subcommand> [options]", Subcommands: []commandInfo{
			{Name: "create", Summary: "Create a note, task, or command node", Usage: "flow node create <note|task|command> --file <name> --graph <graph> [options]", Flags: createFlagInfos()},
			{Name: "read", Summary: "Read one node view", Usage: "flow node read --id <node-id> [--graph <graph>] [--format <json|markdown>]", Flags: []commandFlagInfo{
				flagInfo("--id", "string", "node id"), flagInfo("--graph", "string", "optional graph filter"), flagInfo("--format", "string", "json or markdown"),
			}},
			{Name: "content", Summary: "Read node body content", Usage: "flow node content --id <node-id> [--line-start <n>] [--line-end <n>] [--format <text|json>]", Flags: []commandFlagInfo{
				flagInfo("--id", "string", "node id"), flagInfo("--graph", "string", "optional graph filter"),
				flagInfo("--line-start", "int", "1-based line start"), flagInfo("--line-end", "int", "1-based line end"), flagInfo("--format", "string", "text or json"),
			}},
			{Name: "list", Summary: "List nodes by filters", Usage: "flow node list [filters] [--limit <n>] [--compact] [--format <json|markdown>]", Flags: []commandFlagInfo{
				flagInfo("--graph", "string", "graph path"), flagInfo("--feature", "string", "feature slug"),
				flagInfo("--status", "string", "task status"), flagInfo("--tag", "string", "repeatable tag"),
				flagInfo("--start-before", "string", "tasks with start <= date"), flagInfo("--start-after", "string", "tasks with start >= date"),
				flagInfo("--due-before", "string", "tasks with due <= date"), flagInfo("--due-after", "string", "tasks with due >= date"),
				flagInfo("--limit", "int", "maximum nodes (default 100)"), flagInfo("--compact", "bool", "print ids only"),
				flagInfo("--format", "string", "json or markdown"),
			}},
			{Name: "edges", Summary: "List edges touching a node", Usage: "flow node edges --id <node-id> [--graph <graph>] [--format <json|markdown>]"},
			{Name: "neighbors", Summary: "List neighbor nodes around a node", Usage: "flow node neighbors --id <node-id> [--graph <graph>] [--format <json|markdown>]"},
			{Name: "update", Summary: "Update one node by id or path", Usage: "flow node update --id <node-id> | --path <relative-path> [options]", Flags: []commandFlagInfo{
				flagInfo("--id", "string", "node id"), flagInfo("--path", "string", "document path relative to .flow"),
				flagInfo("--title", "string", "document title"), flagInfo("--description", "string", "document description"),
				flagInfo("--created-at", "string", "creation timestamp"), flagInfo("--updated-at", "string", "update timestamp"),
				flagInfo("--body", "string", "markdown body"), flagInfo("--body-file", "string", "read body from file or -"),
				flagInfo("--tag", "string", "repeatable tag"), flagInfo("--reference", "string", "repeatable reference id"),
				flagInfo("--status", "string", "task status"), flagInfo("--start", "string", "task start date"),
				flagInfo("--due", "string", "task due date"), flagInfo("--session", "string", "claim session token"),
				flagInfo("--session-at", "string", "claim timestamp RFC3339"), flagInfo("--name", "string", "command short name"),
				flagInfo("--env", "string", "repeatable KEY=VALUE"), flagInfo("--run", "string", "command run string"),
				flagInfo("--json", "bool", "machine-readable output"),
			}},
			{Name: "delete", Summary: "Delete a node by id or path", Usage: "flow node delete --id <node-id> | --path <relative-path> [--force] [--dry-run] [--json]"},
			{Name: "move", Summary: "Move a node to another graph", Usage: "flow node move --id <node-id> --to-graph <graph> [--to-file <name>] [--dry-run] [--json]", Flags: []commandFlagInfo{
				flagInfo("--id", "string", "node id"), flagInfo("--to-graph", "string", "target graph"), flagInfo("--to-file", "string", "target file name"),
				flagInfo("--dry-run", "bool", "report without moving"), flagInfo("--json", "bool", "machine-readable output"),
			}},
			{Name: "merge", Summary: "Merge other nodes into one node", Usage: "flow node merge --id <target-id> --from <other-id> [--from <other-id>]... [--json]", Flags: []commandFlagInfo{
				flagInfo("--id", "string", "target node id"), flagInfo("--from", "string", "repeatable source node id"), flagInfo("--json", "bool", "machine-readable output"),
			}},
			{Name: "connect", Summary: "Connect two nodes", Usage: "flow node connect --from <node-id> --to <node-id> --graph <graph> [--context <text>] [--relationship <tag>]... [--json]"},
			{Name: "disconnect", Summary: "Disconnect two nodes", Usage: "flow node disconnect --from <node-id> --to <node-id> --graph <graph> [--json]"},
		}},
		{Name: "graph", Summary: "Graph create, rename, delete, path, and validate", Usage: "flow graph <subcommand> [options]", Subcommands: []commandInfo{
			{Name: "create", Summary: "Create a graph directory", Usage: "flow graph create <graph> [--json]"},
			{Name: "rename", Summary: "Rename a graph and update its documents", Usage: "flow graph rename <old-graph> <new-graph> [--json]"},
			{Name: "delete", Summary: "Delete a graph and its documents", Usage: "flow graph delete <graph> [--dry-run] [--json]"},
			{Name: "path", Summary: "Find the shortest path between two nodes", Usage: "flow graph path --from <node-id> --to <node-id> [--directed] [--format <json|markdown>]"},
			{Name: "validate", Summary: "Check edge-type compatibility", Usage: "flow graph validate [--graph <graph>] [--format <json|markdown>]"},
		}},
		{Name: "home", Summary: "Read or update the Home document", Usage: "flow home <get|set> [options]", Subcommands: []commandInfo{
			{Name: "get", Summary: "Read Home", Usage: "flow home get [--json]"},
			{Name: "set", Summary: "Update Home", Usage: "flow home set [--title <text>] [--description <text>] [--body <markdown>] [--body-file <path|->] [--json]"},
		}},
		{Name: "pin", Summary: "List, add, or remove pinned blocks", Usage: "flow pin <list|add|remove> [options]", Subcommands: []commandInfo{
			{Name: "list", Summary: "List pinned blocks", Usage: "flow pin list [--offset <n>] [--limit <n>] [--json]"},
			{Name: "add", Summary: "Pin a block", Usage: "flow pin add --document <id> --block <block-id> [--json]"},
			{Name: "remove", Summary: "Unpin a block", Usage: "flow pin remove --document <id> --block <block-id> [--json]"},
		}},
		{Name: "search", Summary: "Search indexed content", Usage: "flow search [query] [filters] [--compact]"},
		{Name: "run", Summary: "Run a command node", Usage: "flow run <command-id-or-short-name> [task] [--list]"},
		{Name: "roadmap", Summary: "Roadmap summary and next-ready task", Usage: "flow roadmap [--graph <slug>] [--next] [--claim] [--json] [--session <token>] [--stale-hours <n>]"},
		{Name: "sync", Summary: "Sync external trackers (jira, aha)", Usage: "flow sync [--service <service>] [--alias <alias>] [--project <key>]... [--json]"},
		{Name: "upload", Summary: "Upload a local file for an editor block", Usage: "flow upload --file <path> [--document <id|path>] [--name <name>] [--format <url|markdown|json>]"},
		{Name: "import", Summary: "Import a markdown tree into the database", Usage: "flow import [--in <dir>] [--store <path>] [--no-backup] [--prune] [--dry-run] [--prefer store|markdown]"},
		{Name: "export", Summary: "Export the database to a markdown tree", Usage: "flow export --out <dir> [--store <path>]"},
		{Name: "skill", Summary: "Print, list, or initialize Flow skills", Usage: "flow skill <list|content|init> [options]"},
		{Name: "workspace", Summary: "List tracked workspaces", Usage: "flow -g workspace list"},
		{Name: "service", Summary: "Start or stop the web service", Usage: "flow [-g] service [start|stop]"},
		{Name: "desktop", Summary: "Start or stop the desktop app", Usage: "flow [-g] desktop [stop]"},
	}
}

func createFlagInfos() []commandFlagInfo {
	return []commandFlagInfo{
		{Name: "--file", Type: "string", Description: "document file name"},
		{Name: "--graph", Type: "string", Description: "document graph"},
		{Name: "--type", Type: "string", Description: "document type for node create: note, task, or command"},
		{Name: "--title", Type: "string", Description: "document title"},
		{Name: "--description", Type: "string", Description: "document description"},
		{Name: "--body", Type: "string", Description: "markdown body"},
		{Name: "--body-file", Type: "string", Description: "read body from file or -"},
		{Name: "--tag", Type: "string", Description: "repeatable tag"},
		{Name: "--reference", Type: "string", Description: "repeatable reference id"},
		{Name: "--status", Type: "string", Description: "task status"},
		{Name: "--start", Type: "string", Description: "task start date YYYY-MM-DD"},
		{Name: "--due", Type: "string", Description: "task due date YYYY-MM-DD"},
		{Name: "--name", Type: "string", Description: "command short name"},
		{Name: "--env", Type: "string", Description: "repeatable KEY=VALUE"},
		{Name: "--run", Type: "string", Description: "command run string"},
		{Name: "--feature", Type: "string", Description: "feature slug"},
		{Name: "--created-at", Type: "string", Description: "creation timestamp"},
		{Name: "--updated-at", Type: "string", Description: "update timestamp"},
		{Name: "--json", Type: "bool", Description: "machine-readable output"},
	}
}

func runCommands(_ bool, args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writeCommandsHelp) {
		return nil
	}
	flagSet := flag.NewFlagSet("commands", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() { writeCommandsHelp(env.stdout) }
	asJSON := flagSet.Bool("json", false, "print the command catalog as JSON")
	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeCommandsHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}
	catalog := commandCatalog()
	if *asJSON {
		return writeJSONLine(env.stdout, map[string]any{
			"version":  version,
			"commands": catalog,
		})
	}
	for _, command := range catalog {
		fmt.Fprintf(env.stdout, "%-10s %s\n", command.Name, command.Summary)
		for _, sub := range command.Subcommands {
			fmt.Fprintf(env.stdout, "  %-10s %s\n", sub.Name, sub.Summary)
		}
	}
	fmt.Fprintln(env.stdout, "\nRun `flow commands --json` for every command, subcommand, and flag.")
	return nil
}
