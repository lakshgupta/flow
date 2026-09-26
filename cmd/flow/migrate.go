package main

import (
	"flag"
	"fmt"
	"io"
	"path/filepath"
	"strings"

	"github.com/lex/flow/internal/core"
	"github.com/lex/flow/internal/workspace"
)

func runImport(global bool, args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writeImportHelp) {
		return nil
	}

	flagSet := flag.NewFlagSet("import", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	dataPath := flagSet.String("in", "", "markdown tree to import (default: workspace .flow/data)")
	storePath := flagSet.String("store", "", "canonical database path (default: workspace .flow/config/flow.db)")
	noBackup := flagSet.Bool("no-backup", false, "skip the timestamped backup of the source tree")
	prune := flagSet.Bool("prune", false, "verify every file is stored, then delete the source markdown")
	dryRun := flagSet.Bool("dry-run", false, "with --prune: classify and report without writing anything")
	prefer := flagSet.String("prefer", "", "with --prune: conflict policy, store (default) or markdown")
	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeImportHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	preferMarkdown, err := parsePruneOptions(*prune, *dryRun, *prefer, *noBackup)
	if err != nil {
		return err
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	source := strings.TrimSpace(*dataPath)
	if source == "" {
		source = root.DataPath
	}
	store := strings.TrimSpace(*storePath)
	if store == "" {
		store = root.DatabasePath
	}

	// Import opens (and therefore migrates) the target database, so an explicit
	// --store is guarded exactly like the canonical one. This runs for --dry-run
	// too: classification reads the store, and a read must not migrate it blind.
	if err := workspace.GuardStoreUpgrade(root, store); err != nil {
		return err
	}

	backupDir := ""
	if !*noBackup {
		backupDir = filepath.Join(root.ConfigDirPath, "backups")
	}

	if *prune {
		return runImportPrune(env, pruneOptions{
			store:          store,
			source:         source,
			backupDir:      backupDir,
			preferMarkdown: preferMarkdown,
			dryRun:         *dryRun,
			root:           root,
		})
	}

	result, err := core.ImportWorkspace(core.ImportRequest{
		StorePath: store,
		DataPath:  source,
		BackupDir: backupDir,
	})
	if err != nil {
		return err
	}

	// Every import run ends by refreshing the derived index, so a document
	// written by the CLI is findable by `flow search` immediately afterwards.
	if err := rebuildIndexForRoot(root); err != nil {
		return fmt.Errorf("import succeeded but rebuilding the derived index failed: %w", err)
	}

	fmt.Fprintf(env.stdout, "Imported %d document(s) from %s into %s\n", result.Imported, source, store)
	if result.BackupPath != "" {
		fmt.Fprintf(env.stdout, "Source backup: %s\n", result.BackupPath)
	}
	return nil
}

// pruneOptions carries the validated flags of a `flow import --prune` run.
type pruneOptions struct {
	store          string
	source         string
	backupDir      string
	preferMarkdown bool
	dryRun         bool
	root           workspace.Root
}

// parsePruneOptions validates the prune-only flags before any work starts and
// reports whether conflicting rows are resolved in favour of the file.
func parsePruneOptions(prune bool, dryRun bool, prefer string, noBackup bool) (bool, error) {
	prefer = strings.TrimSpace(prefer)
	if prefer != "" && !prune {
		return false, fmt.Errorf("flow import --prefer requires --prune")
	}
	if dryRun && !prune {
		return false, fmt.Errorf("flow import --dry-run requires --prune")
	}
	if prune && noBackup {
		return false, fmt.Errorf("flow import --prune cannot be combined with --no-backup: deleting the source tree requires a backup")
	}

	switch prefer {
	case "":
		return false, nil
	case "store":
		return false, nil
	case "markdown":
		return true, nil
	default:
		return false, fmt.Errorf("flow import --prefer must be \"store\" or \"markdown\", got %q", prefer)
	}
}

// runImportPrune executes the classify → backup → import → verify → delete
// pipeline and prints its report. It exits non-zero whenever a file had to be
// kept, so an operator learns about unparseable or duplicated sources from the
// exit status alone.
func runImportPrune(env commandEnv, options pruneOptions) error {
	result, err := core.PruneWorkspace(core.PruneRequest{
		StorePath:      options.store,
		DataPath:       options.source,
		BackupDir:      options.backupDir,
		PreferMarkdown: options.preferMarkdown,
		DryRun:         options.dryRun,
	})
	if err != nil {
		return err
	}

	// A dry run imports nothing, so the index has nothing new to project.
	if !options.dryRun {
		if err := rebuildIndexForRoot(options.root); err != nil {
			return fmt.Errorf("prune succeeded but rebuilding the derived index failed: %w", err)
		}
	}

	writePruneReport(env.stdout, options, result)
	kept := len(result.Kept) + len(result.Assets.Kept)
	if kept > 0 {
		return fmt.Errorf("flow import --prune kept %d file(s) in the source tree; see the report above", kept)
	}
	return nil
}

// writePruneReport prints the classification tallies, what the run actually
// did, and one line per kept file with the reason it survived.
func writePruneReport(w io.Writer, options pruneOptions, result core.PruneResult) {
	classification := result.Classification
	fmt.Fprintf(
		w,
		"Classification: %d new, %d identical, %d store-wins, %d file-wins, %d unparseable, %d duplicate\n",
		classification.New,
		classification.Identical,
		classification.StoreWins,
		classification.FileWins,
		classification.Unparseable,
		classification.Duplicate,
	)

	if options.dryRun {
		fmt.Fprintf(
			w,
			"Dry run: would import %d, delete %d, keep %d — nothing was written or removed\n",
			classification.New+classification.FileWins,
			len(classification.Files)-len(result.Kept),
			len(result.Kept),
		)
		if result.Assets.Inlined > 0 {
			fmt.Fprintf(w, "Dry run: would inline %d asset file(s) into the store and delete them\n", result.Assets.Inlined)
		}
	} else {
		fmt.Fprintf(w, "Imported %d document(s) from %s into %s\n", result.Imported, options.source, options.store)
		if result.BackupPath != "" {
			fmt.Fprintf(w, "Source backup: %s\n", result.BackupPath)
		}
		fmt.Fprintf(w, "Deleted %d markdown file(s); kept %d\n", result.Deleted, len(result.Kept))
		if result.Assets.Inlined > 0 || len(result.Assets.Kept) > 0 {
			fmt.Fprintf(
				w,
				"Inlined %d asset file(s) into the store; deleted %d; kept %d\n",
				result.Assets.Inlined,
				result.Assets.Deleted,
				len(result.Assets.Kept),
			)
		}
		if result.DirsRemoved > 0 {
			noun := "directories"
			if result.DirsRemoved == 1 {
				noun = "directory"
			}
			fmt.Fprintf(w, "Pruned %d empty %s\n", result.DirsRemoved, noun)
		}
	}

	for _, file := range result.Kept {
		fmt.Fprintf(w, "  kept %s: %s\n", file.RelativePath, file.Reason)
	}
	for _, file := range result.Assets.Kept {
		fmt.Fprintf(w, "  kept %s: %s\n", file.StorePath, file.Reason)
	}
}

// rebuildIndexForRoot refreshes the derived index from the canonical store.
func rebuildIndexForRoot(root workspace.Root) error {
	return core.RebuildIndex(core.RebuildIndexRequest{IndexPath: root.IndexPath, FlowPath: root.FlowPath})
}

func runExport(global bool, args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writeExportHelp) {
		return nil
	}

	flagSet := flag.NewFlagSet("export", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	outPath := flagSet.String("out", "", "directory to write the markdown tree to (required)")
	storePath := flagSet.String("store", "", "canonical database path (default: workspace .flow/config/flow.db)")
	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeExportHelp)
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

	destination := strings.TrimSpace(*outPath)
	if destination == "" {
		return fmt.Errorf("flow export requires --out <dir>")
	}
	store := strings.TrimSpace(*storePath)
	if store == "" {
		store = root.DatabasePath
	}

	// Export reads the target database and migrates it if the schema is behind,
	// so an explicit --store gets the same rollback point as the canonical one.
	if err := workspace.GuardStoreUpgrade(root, store); err != nil {
		return err
	}

	result, err := core.ExportWorkspace(core.ExportRequest{
		StorePath: store,
		OutDir:    destination,
	})
	if err != nil {
		return err
	}

	if result.Attachments > 0 {
		fmt.Fprintf(env.stdout, "Exported %d document(s) and %d asset file(s) to %s\n", result.Exported, result.Attachments, result.OutDir)
		return nil
	}
	fmt.Fprintf(env.stdout, "Exported %d document(s) to %s\n", result.Exported, result.OutDir)
	return nil
}
