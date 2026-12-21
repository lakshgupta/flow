package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	goruntime "runtime"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	flow "github.com/lex/flow"
	"github.com/lex/flow/internal/buildinfo"
	"github.com/lex/flow/internal/config"
	"github.com/lex/flow/internal/core"
	"github.com/lex/flow/internal/execution"
	"github.com/lex/flow/internal/graph"
	"github.com/lex/flow/internal/httpapi"
	"github.com/lex/flow/internal/index"
	"github.com/lex/flow/internal/logging"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/workspace"
)

var version = buildinfo.ProjectVersion()

const defaultGUIPort = 4317
const guiLogRetentionWindow = 15 * 24 * time.Hour

type commandEnv struct {
	stdout               io.Writer
	stderr               io.Writer
	stdin                io.Reader
	stdinIsTerminal      bool
	getwd                func() (string, error)
	environ              func() []string
	userConfigDir        func() (string, error)
	userHomeDir          func() (string, error)
	guiRuntime           *execution.GUIRuntime
	openBrowser          func(string) error
	startCommand         func(execution.CommandExecution, io.Writer, io.Writer) error
	launchGUIProcess     func(bool, workspace.Root) error
	launchDesktopProcess func(bool, workspace.Root) error
	signalProcess        func(int, syscall.Signal) error
	waitForGUI           func(string) error
	waitForGUIState      func(string, bool) error
	waitForShutdown      func(string) error
}

var processGUIRuntime = execution.NewGUIRuntime()

type subcommandRunner func(bool, []string, commandEnv) error
type nodeSubcommandRunner func(bool, []string, commandEnv) error

// subcommandRunners maps CLI subcommands to their execution handlers.
// Keeping this centralized avoids repetitive switch-case dispatch code.
var subcommandRunners = map[string]subcommandRunner{
	"commands":  runCommands,
	"home":      runHome,
	"pin":       runPin,
	"init":      runInit,
	"workspace": runWorkspace,
	"configure": runConfigure,
	"skill":     runSkill,
	"skills":    runSkill,
	"run":       runRun,
	"search":    runSearch,
	"service":   runService,
	"desktop":   runDesktopCommand,
	"create":    runCreate,
	"update":    runUpdate,
	"delete":    runDelete,
	"node":      runNode,
	"graph":     runGraph,
	"roadmap":   runRoadmap,
	"sync":      runSync,
	"import":    runImport,
	"export":    runExport,
	"upload":    runUpload,
}

// nodeSubcommandRunners maps `flow node` subcommands to handlers.
var nodeSubcommandRunners = map[string]nodeSubcommandRunner{
	"create":     runNodeCreate,
	"delete":     runNodeDelete,
	"move":       runNodeMove,
	"merge":      runNodeMerge,
	"read":       runNodeRead,
	"content":    runNodeContent,
	"list":       runNodeList,
	"edges":      runNodeEdges,
	"neighbors":  runNodeNeighbors,
	"update":     runNodeUpdate,
	"connect":    runNodeConnect,
	"disconnect": runNodeDisconnect,
}

func main() {
	exitCode := run(os.Args[1:], commandEnv{
		stdout:        os.Stdout,
		stderr:        os.Stderr,
		getwd:         os.Getwd,
		environ:       os.Environ,
		userConfigDir: os.UserConfigDir,
		userHomeDir:   os.UserHomeDir,
	})

	os.Exit(exitCode)
}

func run(args []string, env commandEnv) int {
	env = withDefaultCommandEnv(env)

	if err := runCommand(args, env); err != nil {
		fmt.Fprintf(env.stderr, "error: %v\n", err)
		return 1
	}

	return 0
}

func runCommand(args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writeRootHelp) {
		return nil
	}

	if len(args) > 0 && args[0] == "version" {
		fmt.Fprintf(env.stdout, "flow %s\n", version)
		return nil
	}

	global, args := parseGlobalFlag(args)
	if global && writeHelpIfRequested(args, env.stdout, writeRootHelp) {
		return nil
	}

	if len(args) == 0 {
		if _, err := httpapi.NewMux(httpapi.Options{}); err != nil {
			return fmt.Errorf("failed to prepare embedded assets: %w", err)
		}

		fmt.Fprintln(env.stdout, "Flow workspace is ready. Use Flow graph feature sub-directories and task/note nodes for planning and execution records.")
		return nil
	}

	runner, found := subcommandRunners[args[0]]
	if !found {
		return fmt.Errorf("unknown command %q; use `flow --help`", args[0])
	}

	return runner(global, args[1:], env)
}

func withDefaultCommandEnv(env commandEnv) commandEnv {
	if env.stdin == nil {
		env.stdin = os.Stdin
		env.stdinIsTerminal = stdinIsTerminal(os.Stdin)
	}
	if env.guiRuntime == nil {
		env.guiRuntime = processGUIRuntime
	}

	if env.openBrowser == nil {
		env.openBrowser = openBrowser
	}

	if env.environ == nil {
		env.environ = os.Environ
	}

	if env.startCommand == nil {
		env.startCommand = runExternalCommand
	}

	if env.launchGUIProcess == nil {
		env.launchGUIProcess = launchGUIProcess
	}

	if env.signalProcess == nil {
		env.signalProcess = signalProcess
	}
	if env.launchDesktopProcess == nil {
		env.launchDesktopProcess = launchDesktopProcessImpl
	}

	if env.waitForGUI == nil {
		env.waitForGUI = waitForGUI
	}

	if env.waitForGUIState == nil {
		env.waitForGUIState = waitForGUIState
	}

	if env.waitForShutdown == nil {
		env.waitForShutdown = waitForShutdownSignal
	}

	return env
}

func runSkill(_ bool, args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writeSkillHelp) {
		return nil
	}

	if len(args) == 0 {
		return fmt.Errorf("flow skill requires subcommand; use `flow skill --help`")
	}

	switch args[0] {
	case "list":
		return runSkillList(args[1:], env)
	case "content":
		return runSkillContent(args[1:], env)
	case "init":
		return runSkillInit(args[1:], env)
	default:
		return fmt.Errorf("unknown skill subcommand %q; use `flow skill --help`", args[0])
	}
}

func runSkillContent(args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("skill content", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeSkillContentHelp(env.stdout)
	}

	skill := flagSet.String("skill", "flow", "skill to print (default: flow; alias record-keeping)")
	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeSkillContentHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	markdown, ok := flow.SkillMarkdownByName(*skill)
	if !ok {
		return fmt.Errorf("unknown skill %q; use `flow skill content --help` to list available skills", *skill)
	}

	if _, err := io.WriteString(env.stdout, markdown); err != nil {
		return fmt.Errorf("write embedded skill content: %w", err)
	}

	return nil
}

func runSkillList(args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writeSkillListHelp) {
		return nil
	}

	for _, name := range flow.SkillNames() {
		fmt.Fprintln(env.stdout, name)
	}
	fmt.Fprintln(env.stdout, "modes:", strings.Join(flow.SkillModes(), ", "))

	return nil
}

func runSkillInit(args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("skill init", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeSkillInitHelp(env.stdout)
	}

	var skills stringListFlag
	var modes stringListFlag
	project := flagSet.Bool("project", false, "write to .agents/skills in the current workspace instead of ~/.agents/skills")
	local := flagSet.Bool("local", false, "alias for --project")
	force := flagSet.Bool("force", false, "overwrite existing skill files")
	quiet := flagSet.Bool("quiet", false, "suppress per-file output")
	flagSet.Var(&skills, "skill", "only initialize this skill (repeatable)")
	flagSet.Var(&modes, "mode", "workspace mode(s) composing the skill content (repeatable; default: dev)")

	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeSkillInitHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}
	useProjectTarget := *project || *local

	targets := []string(skills)
	if len(targets) == 0 {
		targets = flow.SkillNames()
	}

	selectedModes := []string(modes)
	if len(selectedModes) == 0 {
		selectedModes = []string{"dev"}
	}

	markdowns := make(map[string]string, len(targets))
	for _, name := range targets {
		markdown, ok := flow.SkillMarkdownByName(name)
		if !ok {
			return fmt.Errorf("unknown skill %q; use `flow skill list` to list available skills", name)
		}
		if name == "flow" {
			composed, composedOK := flow.SkillMarkdownForModes(selectedModes)
			if !composedOK {
				return fmt.Errorf("unknown mode in %q; available modes: %s", strings.Join(selectedModes, ","), strings.Join(flow.SkillModes(), ", "))
			}
			markdown = composed
		}
		markdowns[name] = markdown
	}

	targetDir, err := resolveSkillInitTargetDir(useProjectTarget, env)
	if err != nil {
		return err
	}

	if useProjectTarget {
		agentsPath, err := syncProjectAgentsGuide(targetDir, selectedModes, *force, env)
		if err != nil {
			return err
		}
		if !*quiet && agentsPath != "" {
			fmt.Fprintf(env.stdout, "updated %s\n", agentsPath)
		}
	}

	written := 0
	skipped := 0
	for _, name := range targets {
		markdown := markdowns[name]

		skillDir := filepath.Join(targetDir, name)
		if err := os.MkdirAll(skillDir, 0o755); err != nil {
			return fmt.Errorf("create skill directory: %w", err)
		}

		targetPath := filepath.Join(skillDir, "SKILL.md")
		existing, readErr := os.ReadFile(targetPath)
		if readErr == nil && !*force && string(existing) == markdown {
			skipped++
			continue
		}
		if readErr == nil && !*force {
			if !*quiet {
				fmt.Fprintf(env.stdout, "skip %s (exists; use --force to overwrite)\n", targetPath)
			}
			skipped++
			continue
		}

		if err := os.WriteFile(targetPath, []byte(markdown), 0o644); err != nil {
			return fmt.Errorf("write skill file: %w", err)
		}
		written++
		if !*quiet {
			fmt.Fprintf(env.stdout, "wrote %s\n", targetPath)
		}
	}

	fmt.Fprintf(env.stdout, "Initialized %d skill file(s), %d skipped in %s\n", written, skipped, targetDir)

	if !useProjectTarget && !*quiet {
		// Global install: still offer workspace-local guidance when the
		// current directory looks like a Flow workspace or agent project.
		if workingDirectory, wdErr := env.getwd(); wdErr == nil && workspaceAgentSetupMarkerPresent(workingDirectory) {
			return offerWorkspaceAgentSetup(env, selectedModes)
		}
	}
	return nil
}

// resolveSkillInitTargetDir returns the directory skills are installed into:
// the global agent skills dir (~/.agents/skills) by default, or the current
// workspace's .agents/skills directory with --project.
func resolveSkillInitTargetDir(project bool, env commandEnv) (string, error) {
	if !project {
		homeDir, err := env.userHomeDir()
		if err != nil {
			return "", fmt.Errorf("resolve user home directory: %w", err)
		}
		if strings.TrimSpace(homeDir) == "" {
			return "", fmt.Errorf("resolve user home directory: empty home path")
		}
		return filepath.Join(homeDir, ".agents", "skills"), nil
	}

	workingDirectory, err := env.getwd()
	if err != nil {
		return "", fmt.Errorf("resolve working directory: %w", err)
	}
	return filepath.Join(workingDirectory, ".agents", "skills"), nil
}

func runInit(global bool, args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writeInitHelp) {
		return nil
	}

	var root workspace.Root
	if global {
		resolvedRoot, err := resolveRoot(true, env)
		if err != nil {
			return err
		}
		root = resolvedRoot
	} else {
		locatorPath, err := globalLocatorPath(env)
		if err != nil {
			return err
		}
		if _, err := workspace.ReadGlobalLocator(locatorPath); err != nil {
			return fmt.Errorf("global workspace is not configured; run `flow -g configure --workspace /absolute/path`")
		}

		workingDirectory, err := env.getwd()
		if err != nil {
			return fmt.Errorf("resolve working directory: %w", err)
		}

		resolvedRoot, err := workspace.ResolveLocal(workingDirectory)
		if err != nil {
			return err
		}
		root = resolvedRoot
	}

	if err := initializeWorkspace(root); err != nil {
		return err
	}

	if !global {
		locatorPath, err := globalLocatorPath(env)
		if err != nil {
			return err
		}

		if err := workspace.RegisterLocalWorkspace(locatorPath, root.WorkspacePath); err != nil {
			return fmt.Errorf("register local workspace: %w", err)
		}
	}

	label := "local"
	if global {
		label = "global"
	}

	fmt.Fprintf(env.stdout, "Initialized %s workspace at %s\n", label, root.WorkspacePath)

	if !global {
		return offerWorkspaceAgentSetup(env, []string{"dev"})
	}
	return nil
}

func runWorkspace(global bool, args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writeWorkspaceHelp) {
		return nil
	}

	if len(args) == 0 {
		return fmt.Errorf("flow workspace requires a subcommand; use `flow workspace --help`")
	}

	if args[0] != "list" {
		return fmt.Errorf("unknown workspace subcommand %q; use `flow workspace --help`", args[0])
	}

	if !global {
		return fmt.Errorf("flow workspace list requires -g")
	}

	locatorPath, err := globalLocatorPath(env)
	if err != nil {
		return err
	}

	locator, err := workspace.ReadGlobalLocator(locatorPath)
	if err != nil {
		return err
	}

	fmt.Fprintf(env.stdout, "global %s\n", locator.WorkspacePath)
	for _, pathValue := range locator.LocalWorkspaces {
		fmt.Fprintf(env.stdout, "local %s\n", pathValue)
	}

	return nil
}

// configureOptions holds the values a `flow configure` invocation wants to
// apply. Zero values mean "not provided", so applying an option never clears a
// setting by accident; `--graph-color <graph>=` and `--graph-canvas <graph>=off`
// are the explicit ways to clear one.
type configureOptions struct {
	guiPort         int
	commandTimeout  string
	appearance      string
	panelLeftRatio  float64
	panelRightRatio float64
	graphColors     keyValueFlag
	graphCanvas     keyValueFlag
	jiraHost        string
	jiraProjects    []string
}

// hasSettings reports whether any setting flag was provided. It distinguishes a
// read-only `flow configure` from one that mutates the workspace.
func (options configureOptions) hasSettings() bool {
	return options.guiPort != 0 ||
		strings.TrimSpace(options.commandTimeout) != "" ||
		strings.TrimSpace(options.appearance) != "" ||
		options.panelLeftRatio != 0 ||
		options.panelRightRatio != 0 ||
		len(options.graphColors) > 0 ||
		len(options.graphCanvas) > 0 ||
		strings.TrimSpace(options.jiraHost) != "" ||
		len(options.jiraProjects) > 0
}

// applyConfigureOptions returns workspaceConfig with the requested settings
// applied. Graph-scoped flags require the graph to exist, so a typo fails
// before anything is written.
func applyConfigureOptions(root workspace.Root, workspaceConfig config.Workspace, options configureOptions) (config.Workspace, error) {
	if options.guiPort != 0 {
		workspaceConfig.GUI.Port = options.guiPort
	}
	if strings.TrimSpace(options.commandTimeout) != "" {
		workspaceConfig.Commands.Timeout = strings.TrimSpace(options.commandTimeout)
	}
	if strings.TrimSpace(options.appearance) != "" {
		workspaceConfig.GUI.Appearance = strings.TrimSpace(options.appearance)
	}
	// Ratio problems are rejected here rather than left to the config model,
	// which silently falls back to defaults for an out-of-range pair. A CLI user
	// should be told the value is wrong instead of seeing it quietly ignored.
	if options.panelLeftRatio != 0 || options.panelRightRatio != 0 {
		if options.panelLeftRatio <= 0 || options.panelLeftRatio >= 1 {
			return config.Workspace{}, fmt.Errorf("--panel-left-ratio must be between 0 and 1")
		}
		if options.panelRightRatio <= 0 || options.panelRightRatio >= 1 {
			return config.Workspace{}, fmt.Errorf("--panel-right-ratio must be between 0 and 1")
		}

		left := workspaceConfig.GUI.PanelWidths.LeftRatio
		if options.panelLeftRatio != 0 {
			left = options.panelLeftRatio
		}
		right := workspaceConfig.GUI.PanelWidths.RightRatio
		if options.panelRightRatio != 0 {
			right = options.panelRightRatio
		}
		if left+right >= 0.9 {
			return config.Workspace{}, fmt.Errorf("--panel-left-ratio and --panel-right-ratio must leave space for the middle panel (their sum must stay below 0.9)")
		}

		if options.panelLeftRatio != 0 {
			workspaceConfig.GUI.PanelWidths.LeftRatio = options.panelLeftRatio
		}
		if options.panelRightRatio != 0 {
			workspaceConfig.GUI.PanelWidths.RightRatio = options.panelRightRatio
		}
	}
	if strings.TrimSpace(options.jiraHost) != "" || len(options.jiraProjects) > 0 {
		jiraCfg, _ := workspaceConfig.Integrations.JiraConfigForAlias(config.DefaultServiceAlias)
		if strings.TrimSpace(options.jiraHost) != "" {
			jiraCfg.Host = strings.TrimSpace(options.jiraHost)
		}
		if len(options.jiraProjects) > 0 {
			jiraCfg.Projects = append([]string(nil), options.jiraProjects...)
		}
		workspaceConfig.Integrations.SetJiraConfig(config.DefaultServiceAlias, jiraCfg)
	}

	for _, graphPath := range sortedMapKeys(options.graphColors) {
		if err := requireConfiguredGraph(root, graphPath); err != nil {
			return config.Workspace{}, err
		}

		color := strings.TrimSpace(options.graphColors[graphPath])
		if color == "" {
			delete(workspaceConfig.GUI.GraphDirectoryColors, graphPath)
			continue
		}

		if workspaceConfig.GUI.GraphDirectoryColors == nil {
			workspaceConfig.GUI.GraphDirectoryColors = map[string]string{}
		}
		workspaceConfig.GUI.GraphDirectoryColors[graphPath] = color
	}

	for _, graphPath := range sortedMapKeys(options.graphCanvas) {
		if err := requireConfiguredGraph(root, graphPath); err != nil {
			return config.Workspace{}, err
		}

		switch strings.ToLower(strings.TrimSpace(options.graphCanvas[graphPath])) {
		case "on":
			if workspaceConfig.GUI.GraphCanvasEnabled == nil {
				workspaceConfig.GUI.GraphCanvasEnabled = map[string]bool{}
			}
			workspaceConfig.GUI.GraphCanvasEnabled[graphPath] = true
		case "off":
			delete(workspaceConfig.GUI.GraphCanvasEnabled, graphPath)
		default:
			return config.Workspace{}, fmt.Errorf("--graph-canvas %s must be on or off", graphPath)
		}
	}

	return workspaceConfig, nil
}

// requireConfiguredGraph rejects a graph-scoped setting for a graph that does
// not exist, so a typo is caught instead of being stored and pruned later.
func requireConfiguredGraph(root workspace.Root, graphPath string) error {
	trimmed := strings.Trim(strings.TrimSpace(graphPath), "/")
	if trimmed == "" {
		return fmt.Errorf("graph path must not be empty")
	}
	if !workspace.GraphExists(root, trimmed) {
		return fmt.Errorf("graph %q does not exist", trimmed)
	}

	return nil
}

// printWorkspaceConfig writes the effective configuration for a workspace, so
// `flow configure` with no flags is a read-only inspection.
func printWorkspaceConfig(w io.Writer, root workspace.Root, workspaceConfig config.Workspace) {
	fmt.Fprintf(w, "Workspace: %s\n", root.FlowPath)
	fmt.Fprintf(w, "gui.port: %d\n", workspaceConfig.GUI.Port)
	fmt.Fprintf(w, "gui.appearance: %s\n", workspaceConfig.GUI.Appearance)
	fmt.Fprintf(w, "gui.panelWidths: left=%v right=%v\n", workspaceConfig.GUI.PanelWidths.LeftRatio, workspaceConfig.GUI.PanelWidths.RightRatio)

	if timeout := strings.TrimSpace(workspaceConfig.Commands.Timeout); timeout != "" {
		fmt.Fprintf(w, "commands.timeout: %s\n", timeout)
	} else {
		fmt.Fprintf(w, "commands.timeout: (default %s)\n", config.DefaultCommandTimeout)
	}

	fmt.Fprintln(w, "gui.graphDirectoryColors:")
	for _, graphPath := range sortedMapKeys(workspaceConfig.GUI.GraphDirectoryColors) {
		fmt.Fprintf(w, "  %s=%s\n", graphPath, workspaceConfig.GUI.GraphDirectoryColors[graphPath])
	}

	fmt.Fprintln(w, "gui.graphCanvasEnabled:")
	for _, graphPath := range sortedMapKeys(workspaceConfig.GUI.GraphCanvasEnabled) {
		fmt.Fprintf(w, "  %s=on\n", graphPath)
	}
}

func runConfigure(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("configure", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeConfigureHelp(env.stdout)
	}

	var options configureOptions
	var jiraProjects stringListFlag

	flagSet.IntVar(&options.guiPort, "gui-port", 0, "GUI server port")
	workspacePath := flagSet.String("workspace", "", "global workspace path")
	flagSet.StringVar(&options.commandTimeout, "command-timeout", "", "command node execution timeout (duration, for example 10m or 1h)")
	flagSet.StringVar(&options.appearance, "appearance", "", "GUI appearance (system, light, or dark)")
	flagSet.Float64Var(&options.panelLeftRatio, "panel-left-ratio", 0, "left panel width ratio (between 0 and 1)")
	flagSet.Float64Var(&options.panelRightRatio, "panel-right-ratio", 0, "right panel width ratio (between 0 and 1)")
	flagSet.Var(&options.graphColors, "graph-color", "graph directory color as <graph>=<color> (repeatable; empty color clears)")
	flagSet.Var(&options.graphCanvas, "graph-canvas", "graph canvas view as <graph>=<on|off> (repeatable; off clears)")
	flagSet.StringVar(&options.jiraHost, "jira-host", "", "Jira base URL (for example https://example.atlassian.net)")
	flagSet.Var(&jiraProjects, "jira-project", "Jira project key to mirror (repeatable)")

	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeConfigureHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	options.jiraProjects = append([]string(nil), jiraProjects...)

	if !global {
		root, err := resolveRoot(false, env)
		if err != nil {
			return err
		}

		workspaceConfig, err := workspace.WorkspaceConfig(root)
		if err != nil {
			return err
		}

		if !options.hasSettings() {
			printWorkspaceConfig(env.stdout, root, workspaceConfig)
			return nil
		}

		updated, err := applyConfigureOptions(root, workspaceConfig, options)
		if err != nil {
			return err
		}
		if err := workspace.SaveWorkspaceConfig(root, updated); err != nil {
			return err
		}

		fmt.Fprintf(env.stdout, "Configured local workspace at %s\n", root.FlowPath)
		return nil
	}

	locatorPath, err := globalLocatorPath(env)
	if err != nil {
		return err
	}

	if *workspacePath != "" {
		absoluteWorkspacePath, err := filepath.Abs(*workspacePath)
		if err != nil {
			return fmt.Errorf("resolve global workspace path: %w", err)
		}

		if err := workspace.WriteGlobalLocator(locatorPath, workspace.GlobalLocator{WorkspacePath: absoluteWorkspacePath}); err != nil {
			return err
		}

		if !options.hasSettings() {
			fmt.Fprintf(env.stdout, "Configured global workspace locator at %s\n", locatorPath)
			return nil
		}
	}

	root, err := workspace.ResolveGlobal(locatorPath)
	if err != nil {
		return err
	}

	workspaceConfig, err := workspace.WorkspaceConfig(root)
	if err != nil {
		return err
	}

	if !options.hasSettings() {
		printWorkspaceConfig(env.stdout, root, workspaceConfig)
		return nil
	}

	updated, err := applyConfigureOptions(root, workspaceConfig, options)
	if err != nil {
		return err
	}
	if err := workspace.SaveWorkspaceConfig(root, updated); err != nil {
		return err
	}

	fmt.Fprintf(env.stdout, "Configured global workspace at %s\n", root.FlowPath)
	return nil
}

func runService(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("service", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeServiceHelp(env.stdout)
	}

	// --serve-internal is used by the process launcher to start the HTTP
	// server in a background child process. It is intentionally undocumented.
	serveInternal := flagSet.Bool("serve-internal", false, "internal: run the HTTP server in-process")
	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeServiceHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	if *serveInternal {
		if flagSet.NArg() != 0 {
			return fmt.Errorf("flow service --serve-internal does not accept positional arguments")
		}

		return runGUIServe(global, env)
	}

	if flagSet.NArg() > 0 {
		switch flagSet.Arg(0) {
		case "start":
			if flagSet.NArg() != 1 {
				return fmt.Errorf("flow service start does not accept extra arguments")
			}

			return runGUIStart(global, env)
		case "stop":
			if flagSet.NArg() != 1 {
				return fmt.Errorf("flow service stop does not accept extra arguments")
			}

			return runGUIStop(global, env)
		default:
			return fmt.Errorf("unknown service subcommand %q; use `flow service --help`", flagSet.Arg(0))
		}
	}

	return runGUIStart(global, env)
}

func runDesktopCommand(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("desktop", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeDesktopHelp(env.stdout)
	}

	// --app-internal runs the desktop app in-process; it is used by the
	// launcher to start the detached child process (see desktop.go).
	appInternal := flagSet.Bool("app-internal", false, "internal: run the desktop app in-process")

	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeDesktopHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	if *appInternal {
		if flagSet.NArg() != 0 {
			return fmt.Errorf("flow desktop --app-internal does not accept positional arguments")
		}

		return runDesktopServe(global, env)
	}

	if flagSet.NArg() > 0 {
		switch flagSet.Arg(0) {
		case "stop":
			if flagSet.NArg() != 1 {
				return fmt.Errorf("flow desktop stop does not accept extra arguments")
			}

			return runDesktopStop(global, env)
		default:
			return fmt.Errorf("unknown desktop subcommand %q; use `flow desktop --help`", flagSet.Arg(0))
		}
	}

	return runDesktopStart(global, env)
}

func runGUIStart(global bool, env commandEnv) error {
	context, err := resolveGUIContext(global, env)
	if err != nil {
		return err
	}
	root := context.root
	workspaceConfig := context.workspaceConfig

	url := fmt.Sprintf("http://127.0.0.1:%d", workspaceConfig.GUI.Port)
	restarted, err := stopRunningGUI(root, env)
	if err != nil && !errors.Is(err, execution.ErrGUIServerNotRunning) {
		return err
	}

	if err := env.launchGUIProcess(root.Scope == workspace.GlobalScope, root); err != nil {
		return err
	}

	if err := env.waitForGUIState(execution.GUIStatePath(root), true); err != nil {
		startupMessage, logErr := readGUIStartupLog(root)
		if logErr == nil && startupMessage != "" {
			return fmt.Errorf("wait for gui state: %s", startupMessage)
		}

		if logErr != nil {
			return fmt.Errorf("wait for gui state: %w (startup log: %v)", err, logErr)
		}

		return fmt.Errorf("wait for gui state: %w", err)
	}

	if err := env.waitForGUI(url); err != nil {
		_, stopErr := stopRunningGUI(root, env)
		if stopErr != nil && !errors.Is(stopErr, execution.ErrGUIServerNotRunning) {
			return fmt.Errorf("wait for gui startup: %w (cleanup failed: %v)", err, stopErr)
		}

		return fmt.Errorf("wait for gui startup: %w", err)
	}

	if err := env.openBrowser(url); err != nil {
		_, stopErr := stopRunningGUI(root, env)
		if stopErr != nil && !errors.Is(stopErr, execution.ErrGUIServerNotRunning) {
			return fmt.Errorf("open browser: %w (cleanup failed: %v)", err, stopErr)
		}

		return fmt.Errorf("open browser: %w", err)
	}

	action := "Started"
	if restarted {
		action = "Restarted"
	}

	scopeLabel := string(root.Scope)

	fmt.Fprintf(env.stdout, "%s %s service for %s at %s\n", action, scopeLabel, root.WorkspacePath, url)
	return nil
}

func runGUIServe(global bool, env commandEnv) error {
	context, err := resolveGUIContext(global, env)
	if err != nil {
		return err
	}
	root := context.root
	workspaceConfig := context.workspaceConfig

	// Application logs: daily-rotated files under .flow/logs with 15-day
	// retention. The launcher also redirects stdout/stderr to a startup log,
	// so stdlib log output is mirrored there for foreground debugging.
	stopLogging, logErr := logging.Setup(guiLogsPath(root))
	if logErr != nil {
		fmt.Fprintf(env.stderr, "warning: file logging unavailable: %v\n", logErr)
	} else {
		defer stopLogging()
	}

	stopRequested := make(chan struct{})
	var stopOnce sync.Once
	locatorPath, locatorErr := globalLocatorPath(env)
	if locatorErr != nil {
		locatorPath = ""
	}

	handler, err := httpapi.NewMux(httpapi.Options{
		Root:              root,
		LaunchScope:       root.Scope,
		GlobalLocatorPath: locatorPath,
		Stop: func() error {
			stopOnce.Do(func() {
				close(stopRequested)
			})
			return nil
		},
	})
	if err != nil {
		return fmt.Errorf("prepare GUI assets: %w", err)
	}

	result, err := env.guiRuntime.Start(root, workspaceConfig.GUI.Port, handler)
	if err != nil {
		return err
	}
	defer env.guiRuntime.Stop(root)

	state := execution.GUIState{PID: os.Getpid(), Port: result.Port, URL: result.URL}
	if err := execution.WriteGUIState(root, state); err != nil {
		return err
	}
	defer execution.RemoveGUIState(root)

	return waitForShutdown(stopRequested, env.waitForShutdown, result.URL)
}

func runGUIStop(global bool, env commandEnv) error {
	root, err := resolveGUIRoot(global, env)
	if err != nil {
		return err
	}

	_, err = stopRunningGUI(root, env)
	if err != nil {
		return err
	}

	scopeLabel := string(root.Scope)

	fmt.Fprintf(env.stdout, "Stopped %s service for %s\n", scopeLabel, root.WorkspacePath)
	return nil
}

// runDesktopStop stops the running desktop app for the resolved workspace.
// The desktop child records its PID in a desktop-specific state file
// (.flow/config/desktop-app.json); see desktop.go for the implementation.
func runDesktopStop(global bool, env commandEnv) error {
	return runDesktopStopImpl(global, env)
}

func runCreate(global bool, args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writeCreateHelp) {
		return nil
	}

	if len(args) == 0 {
		return fmt.Errorf("flow create requires a document type: note, task, or command")
	}

	documentType, err := parseDocumentTypeArg(args[0])
	if err != nil {
		return err
	}

	flagSet := flag.NewFlagSet("create", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeCreateHelp(env.stdout)
	}

	featureSlug := flagSet.String("feature", "", "feature slug (first graph path segment; derived from --graph when omitted)")
	fileName := flagSet.String("file", "", "document file name")
	graph := flagSet.String("graph", "", "document graph")
	title := flagSet.String("title", "", "document title")
	description := flagSet.String("description", "", "document description")
	createdAt := flagSet.String("created-at", "", "created timestamp")
	updatedAt := flagSet.String("updated-at", "", "updated timestamp")
	body := flagSet.String("body", "", "document body")
	bodyFile := flagSet.String("body-file", "", "read the document body from this file, or stdin with `-`")
	status := flagSet.String("status", "", "task status")
	startDate := flagSet.String("start", "", "task start date (YYYY-MM-DD)")
	dueDate := flagSet.String("due", "", "task due date (YYYY-MM-DD)")
	name := flagSet.String("name", "", "command short name")
	runValue := flagSet.String("run", "", "command run string")
	asJSON := flagSet.Bool("json", false, "print a machine-readable result")

	var tags stringListFlag
	var references stringListFlag
	var envValues stringMapFlag
	flagSet.Var(&tags, "tag", "repeatable tag")
	flagSet.Var(&references, "reference", "repeatable reference id")
	flagSet.Var(&envValues, "env", "repeatable KEY=VALUE pair")

	helpShown, err := parseFlagSetWithHelp(flagSet, args[1:], env, writeCreateHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	bodyValue, err := resolveBodyFlag(*body, *bodyFile, env)
	if err != nil {
		return err
	}

	if *fileName == "" || *graph == "" {
		return fmt.Errorf("flow create requires --file and --graph")
	}

	if documentType == markdown.CommandType && (*name == "" || *runValue == "") {
		return fmt.Errorf("flow create command requires --name and --run")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	if err := initializeWorkspace(root); err != nil {
		return err
	}

	fileNameValue := ensureMarkdownFileName(*fileName)
	idValue := deriveCreateDocumentID(*graph, fileNameValue)
	workspaceDocument, err := workspace.CreateDocumentFromCoreRequest(root, core.CreateDocumentRequest{
		Type:        documentType,
		FeatureSlug: *featureSlug,
		FileName:    fileNameValue,
		ID:          idValue,
		Graph:       *graph,
		Title:       *title,
		Description: *description,
		Tags:        []string(tags),
		CreatedAt:   *createdAt,
		UpdatedAt:   *updatedAt,
		Body:        bodyValue,
		Status:      *status,
		Start:       *startDate,
		Due:         *dueDate,
		Links:       stringsToNodeLinks([]string(references)),
		Name:        *name,
		Env:         map[string]string(envValues),
		Run:         *runValue,
	})
	if err != nil {
		return err
	}

	if *asJSON {
		return writeDocumentResult(env.stdout, workspaceDocument, "Created")
	}
	fmt.Fprintf(env.stdout, "Created %s document at %s\n", documentType, workspaceDocument.Path)
	return nil
}

func runUpdate(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("update", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeUpdateHelp(env.stdout)
	}

	pathValue := flagSet.String("path", "", "document path relative to .flow")
	id := flagSet.String("id", "", "document id")
	graph := flagSet.String("graph", "", "document graph")
	title := flagSet.String("title", "", "document title")
	description := flagSet.String("description", "", "document description")
	createdAt := flagSet.String("created-at", "", "created timestamp")
	updatedAt := flagSet.String("updated-at", "", "updated timestamp")
	body := flagSet.String("body", "", "document body")
	bodyFile := flagSet.String("body-file", "", "read the document body from this file, or stdin with `-`")
	status := flagSet.String("status", "", "task status")
	startDate := flagSet.String("start", "", "task start date (YYYY-MM-DD)")
	dueDate := flagSet.String("due", "", "task due date (YYYY-MM-DD)")
	name := flagSet.String("name", "", "command short name")
	runValue := flagSet.String("run", "", "command run string")
	asJSON := flagSet.Bool("json", false, "print a machine-readable result")

	var tags stringListFlag
	var references stringListFlag
	var envValues stringMapFlag
	flagSet.Var(&tags, "tag", "repeatable tag")
	flagSet.Var(&references, "reference", "repeatable reference id")
	flagSet.Var(&envValues, "env", "repeatable KEY=VALUE pair")

	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeUpdateHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	bodyValue, err := resolveBodyFlag(*body, *bodyFile, env)
	if err != nil {
		return err
	}

	if *pathValue == "" {
		return fmt.Errorf("flow update requires --path")
	}

	visited := map[string]bool{}
	flagSet.Visit(func(flagValue *flag.Flag) {
		visited[flagValue.Name] = true
	})
	delete(visited, "path")
	delete(visited, "json")
	// A body read from a file replaces --body, so the patch must send it
	// even though the --body flag itself was not set.
	delete(visited, "body-file")
	if *bodyFile != "" {
		visited["body"] = true
	}

	if len(visited) == 0 {
		return fmt.Errorf("flow update requires at least one field to change")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	workspaceDocument, err := workspace.UpdateDocumentByPathFromCorePatch(root, *pathValue, documentPatchFromFlags(visited, documentPatchValues{
		id:          *id,
		graph:       *graph,
		title:       *title,
		description: *description,
		createdAt:   *createdAt,
		updatedAt:   *updatedAt,
		body:        bodyValue,
		tags:        []string(tags),
		status:      *status,
		start:       *startDate,
		due:         *dueDate,
		references:  []string(references),
		name:        *name,
		env:         map[string]string(envValues),
		run:         *runValue,
	}))
	if err != nil {
		return err
	}

	if *asJSON {
		return writeDocumentResult(env.stdout, workspaceDocument, "Updated")
	}
	fmt.Fprintf(env.stdout, "Updated document at %s\n", workspaceDocument.Path)
	return nil
}

func runDelete(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("delete", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeDeleteHelp(env.stdout)
	}

	pathValue := flagSet.String("path", "", "document path relative to .flow")
	id := flagSet.String("id", "", "document node id (instead of --path)")
	force := flagSet.Bool("force", false, "strip dangling [[...]] references from referencers and delete anyway")
	dryRun := flagSet.Bool("dry-run", false, "report what would be deleted without changing anything")
	asJSON := flagSet.Bool("json", false, "print a machine-readable result")
	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeDeleteHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	if *pathValue == "" && *id == "" {
		return fmt.Errorf("flow delete requires --path or --id")
	}
	if *pathValue != "" && *id != "" {
		return fmt.Errorf("flow delete takes either --path or --id, not both")
	}

	return deleteDocumentCommand(global, env, *id, *pathValue, *force, *dryRun, *asJSON)
}

func runNode(global bool, args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writeNodeHelp) {
		return nil
	}

	if len(args) == 0 {
		return fmt.Errorf("flow node requires a subcommand: create, read, list, edges, neighbors, update, delete, move, merge, connect, or disconnect; use `flow node --help`")
	}

	runner, found := nodeSubcommandRunners[args[0]]
	if !found {
		return fmt.Errorf("unknown node subcommand %q; use `flow node --help`", args[0])
	}

	return runner(global, args[1:], env)
}

func runGraph(global bool, args []string, env commandEnv) error {
	if writeHelpIfRequested(args, env.stdout, writeGraphHelp) {
		return nil
	}

	if len(args) == 0 {
		return fmt.Errorf("flow graph requires a subcommand: path, validate; use `flow graph --help`")
	}

	switch args[0] {
	case "create":
		return runGraphCreate(global, args[1:], env)
	case "rename":
		return runGraphRename(global, args[1:], env)
	case "delete":
		return runGraphDelete(global, args[1:], env)
	case "path":
		return runGraphPath(global, args[1:], env)
	case "validate":
		return runGraphValidate(global, args[1:], env)
	default:
		return fmt.Errorf("unknown graph subcommand %q; use `flow graph --help`", args[0])
	}
}

func runGraphValidate(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("graph validate", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeGraphValidateHelp(env.stdout)
	}

	format := flagSet.String("format", "markdown", "output format: json or markdown")
	graphFilter := flagSet.String("graph", "", "only report violations in this graph (e.g. development/20260501-001-FEAT-parser-retry-budget)")

	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeGraphValidateHelp)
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

	documents, err := workspace.LoadDocuments(root.FlowPath)
	if err != nil {
		return err
	}

	violations := markdown.ValidateEdgeTypeCompatibility(documents)
	if strings.TrimSpace(*graphFilter) != "" {
		filtered := violations[:0]
		for _, violation := range violations {
			if violation.Graph == *graphFilter {
				filtered = append(filtered, violation)
			}
		}
		violations = filtered
	}

	errorCount := 0
	for _, violation := range violations {
		if violation.Severity == markdown.EdgeTypeSeverityError {
			errorCount++
		}
	}

	if *format == "json" {
		data, err := json.Marshal(violations)
		if err != nil {
			return fmt.Errorf("marshal edge-type violations: %w", err)
		}
		fmt.Fprintln(env.stdout, string(data))
		if errorCount > 0 {
			return fmt.Errorf("edge-type validation found %d error(s), %d warning(s)", errorCount, len(violations)-errorCount)
		}
		return nil
	}

	if len(violations) == 0 {
		fmt.Fprintln(env.stdout, "No edge-type compatibility violations")
		return nil
	}

	for _, violation := range violations {
		fmt.Fprintf(env.stdout, "- [%s] %s (%s) --%s--> %s (%s): %s\n",
			violation.Severity, violation.FromID, violation.FromType, violation.Relationship, violation.ToID, violation.ToType, violation.Message)
	}

	if errorCount > 0 {
		return fmt.Errorf("edge-type validation found %d error(s), %d warning(s)", errorCount, len(violations)-errorCount)
	}

	return nil
}

func runGraphPath(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("graph path", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeGraphPathHelp(env.stdout)
	}

	from := flagSet.String("from", "", "ID of the start node")
	to := flagSet.String("to", "", "ID of the target node")
	directed := flagSet.Bool("directed", false, "follow edges only in their declared direction")
	format := flagSet.String("format", "markdown", "output format: json or markdown")

	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeGraphPathHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	if strings.TrimSpace(*from) == "" || strings.TrimSpace(*to) == "" {
		return fmt.Errorf("flow graph path requires --from and --to")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	documents, err := workspace.LoadDocuments(root.FlowPath)
	if err != nil {
		return err
	}

	result, err := graph.FindShortestPath(documents, *from, *to, *directed)
	if err != nil {
		return err
	}

	if *format == "json" {
		data, err := json.Marshal(result)
		if err != nil {
			return fmt.Errorf("marshal graph path: %w", err)
		}
		fmt.Fprintln(env.stdout, string(data))
		return nil
	}

	return renderGraphPathMarkdown(env.stdout, result)
}

func renderGraphPathMarkdown(w io.Writer, result graph.ShortestPathResult) error {
	if !result.Found {
		fmt.Fprintf(w, "No path from %q to %q\n", result.From, result.To)
		return nil
	}

	mode := "any-direction"
	if result.Directed {
		mode = "directed"
	}
	fmt.Fprintf(w, "Shortest path from %s to %s (%d hop%s, %s):\n", result.From, result.To, result.Distance, pluralHops(result.Distance), mode)

	for _, node := range result.Nodes {
		line := fmt.Sprintf("- %s %s [%s/%s]", node.Type, node.ID, deriveRole(node.Type), node.Graph)
		if node.Title != "" {
			line += " :: " + node.Title
		}
		if node.Status != "" {
			line += " (" + node.Status + ")"
		}
		fmt.Fprintln(w, line)
	}

	if len(result.Edges) > 0 {
		fmt.Fprintln(w, "\nEdges:")
		for _, edge := range result.Edges {
			label := edge.Kind
			if edge.Context != "" {
				label += " · " + edge.Context
			}
			fmt.Fprintf(w, "- %s -> %s [%s]\n", edge.From, edge.To, label)
		}
	}

	return nil
}

func pluralHops(count int) string {
	if count == 1 {
		return ""
	}
	return "s"
}

type guiContext struct {
	root            workspace.Root
	workspaceConfig config.Workspace
}

// resolveGUIContext resolves GUI workspace root and config once so GUI
// command paths can share setup behavior.
func resolveGUIContext(global bool, env commandEnv) (guiContext, error) {
	root, err := resolveGUIRoot(global, env)
	if err != nil {
		return guiContext{}, err
	}

	workspaceConfig, err := workspace.WorkspaceConfig(root)
	if err != nil {
		return guiContext{}, err
	}

	return guiContext{root: root, workspaceConfig: workspaceConfig}, nil
}

func runNodeRead(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("node read", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeNodeReadHelp(env.stdout)
	}

	id := flagSet.String("id", "", "node id")
	graph := flagSet.String("graph", "", "graph path (optional filter)")
	format := flagSet.String("format", "markdown", "output format: json or markdown")

	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeNodeReadHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	if *id == "" {
		return fmt.Errorf("flow node read requires --id")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	view, err := index.ReadNodeViewWorkspace(root.IndexPath, root.FlowPath, *id, *graph)
	if err != nil {
		return err
	}

	return renderNodeView(env.stdout, view, *format)
}

func runNodeList(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("node list", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeNodeListHelp(env.stdout)
	}

	graph := flagSet.String("graph", "", "graph path")
	feature := flagSet.String("feature", "", "feature slug (first graph segment)")
	status := flagSet.String("status", "", "task status filter")
	startBefore := flagSet.String("start-before", "", "tasks with start date on or before YYYY-MM-DD")
	startAfter := flagSet.String("start-after", "", "tasks with start date on or after YYYY-MM-DD")
	dueBefore := flagSet.String("due-before", "", "tasks with due date on or before YYYY-MM-DD")
	dueAfter := flagSet.String("due-after", "", "tasks with due date on or after YYYY-MM-DD")
	limit := flagSet.Int("limit", 100, "maximum number of nodes")
	compact := flagSet.Bool("compact", false, "compact output for agent usage")
	var tags stringListFlag
	flagSet.Var(&tags, "tag", "repeatable tag filter")
	format := flagSet.String("format", "markdown", "output format: json or markdown")

	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeNodeListHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	if *limit <= 0 {
		return fmt.Errorf("flow node list requires --limit > 0")
	}

	if strings.TrimSpace(*graph) == "" && strings.TrimSpace(*feature) == "" && strings.TrimSpace(*status) == "" && len(tags) == 0 &&
		strings.TrimSpace(*startBefore) == "" && strings.TrimSpace(*startAfter) == "" && strings.TrimSpace(*dueBefore) == "" && strings.TrimSpace(*dueAfter) == "" {
		return fmt.Errorf("flow node list requires --graph or at least one filter (--feature, --status, --tag, --start-before/after, --due-before/after)")
	}
	for _, dateValue := range []string{*startBefore, *startAfter, *dueBefore, *dueAfter} {
		if strings.TrimSpace(dateValue) != "" {
			if _, err := time.Parse("2006-01-02", strings.TrimSpace(dateValue)); err != nil {
				return fmt.Errorf("invalid date %q; use YYYY-MM-DD", dateValue)
			}
		}
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	records, err := loadNodeRecords(root)
	if err != nil {
		return err
	}

	records = filterNodeRecords(records, nodeRecordFilter{
		Graph:       strings.TrimSpace(*graph),
		Feature:     strings.TrimSpace(*feature),
		Status:      strings.TrimSpace(*status),
		Tags:        []string(tags),
		StartBefore: strings.TrimSpace(*startBefore),
		StartAfter:  strings.TrimSpace(*startAfter),
		DueBefore:   strings.TrimSpace(*dueBefore),
		DueAfter:    strings.TrimSpace(*dueAfter),
	})

	if len(records) > *limit {
		records = records[:*limit]
	}

	if *format == "json" {
		data, err := json.Marshal(records)
		if err != nil {
			return fmt.Errorf("marshal node list: %w", err)
		}
		fmt.Fprintln(env.stdout, string(data))
		return nil
	}

	if len(records) == 0 {
		fmt.Fprintln(env.stdout, "No nodes match filters")
		return nil
	}

	for _, record := range records {
		if *compact {
			fmt.Fprintln(env.stdout, record.ID)
			continue
		}

		line := fmt.Sprintf("- %s %s [%s/%s]", record.ID, record.Type, deriveRole(record.Type), record.Graph)
		if record.Title != "" {
			line += " :: " + record.Title
		}
		if record.Status != "" {
			line += " (" + record.Status + ")"
		}
		if len(record.Tags) > 0 {
			line += " tags=" + strings.Join(record.Tags, ",")
		}
		fmt.Fprintln(env.stdout, line)
	}

	return nil
}

func runNodeContent(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("node content", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeNodeContentHelp(env.stdout)
	}

	id := flagSet.String("id", "", "node id")
	graph := flagSet.String("graph", "", "graph path (optional filter)")
	lineStart := flagSet.Int("line-start", 0, "1-based content line start")
	lineEnd := flagSet.Int("line-end", 0, "1-based content line end")
	format := flagSet.String("format", "text", "output format: text or json")

	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeNodeContentHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	if *id == "" {
		return fmt.Errorf("flow node content requires --id")
	}

	if (*lineStart > 0 && *lineEnd > 0 && *lineStart > *lineEnd) || *lineStart < 0 || *lineEnd < 0 {
		return fmt.Errorf("invalid line range; ensure 0 <= line-start <= line-end")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	view, err := index.ReadNodeViewWorkspace(root.IndexPath, root.FlowPath, *id, *graph)
	if err != nil {
		return err
	}

	lines := strings.Split(view.Body, "\n")
	start := 1
	end := len(lines)
	if *lineStart > 0 {
		start = *lineStart
	}
	if *lineEnd > 0 {
		end = *lineEnd
	}

	if len(lines) == 1 && lines[0] == "" {
		start = 0
		end = 0
	}

	if start > len(lines) {
		start = len(lines) + 1
	}
	if end > len(lines) {
		end = len(lines)
	}

	selected := ""
	if start > 0 && end >= start && start <= len(lines) {
		selected = strings.Join(lines[start-1:end], "\n")
	}

	if *format == "json" {
		payload := map[string]any{
			"id":          view.ID,
			"graph":       view.Graph,
			"lineStart":   start,
			"lineEnd":     end,
			"lineCount":   len(lines),
			"content":     selected,
			"fullContent": view.Body,
		}
		if *lineStart == 0 && *lineEnd == 0 {
			delete(payload, "content")
		}
		data, err := json.Marshal(payload)
		if err != nil {
			return fmt.Errorf("marshal node content: %w", err)
		}
		fmt.Fprintln(env.stdout, string(data))
		return nil
	}

	if *lineStart == 0 && *lineEnd == 0 {
		fmt.Fprint(env.stdout, view.Body)
		return nil
	}

	fmt.Fprint(env.stdout, selected)
	return nil
}

func runNodeEdges(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("node edges", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeNodeEdgesHelp(env.stdout)
	}

	id := flagSet.String("id", "", "node id")
	graph := flagSet.String("graph", "", "graph path (optional filter)")
	format := flagSet.String("format", "markdown", "output format: json or markdown")

	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeNodeEdgesHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	if *id == "" {
		return fmt.Errorf("flow node edges requires --id")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	if err := core.EnsureIndexExists(core.RebuildIndexRequest{IndexPath: root.IndexPath, FlowPath: root.FlowPath}); err != nil {
		return err
	}

	edges, err := index.ReadEdgesByEndpoint(root.IndexPath, *id)
	if err != nil {
		return err
	}

	if *graph != "" {
		filtered := edges[:0]
		for _, e := range edges {
			if e.Graph == *graph {
				filtered = append(filtered, e)
			}
		}
		edges = filtered
	}

	if *format == "json" {
		data, err := json.Marshal(edges)
		if err != nil {
			return fmt.Errorf("marshal edges: %w", err)
		}
		fmt.Fprintln(env.stdout, string(data))
		return nil
	}

	if len(edges) == 0 {
		fmt.Fprintf(env.stdout, "No edges for node %q\n", *id)
		return nil
	}

	for _, e := range edges {
		direction := "→"
		if e.ToID == *id {
			direction = "←"
		}
		label := e.Label
		if label == "" {
			label = "(unlabeled)"
		}
		fmt.Fprintf(env.stdout, "- %s %s %s %s [%s] (%s)\n", e.ID, e.FromID, direction, e.ToID, label, e.Graph)
	}

	return nil
}

func runNodeNeighbors(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("node neighbors", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeNodeNeighborsHelp(env.stdout)
	}

	id := flagSet.String("id", "", "node id")
	graph := flagSet.String("graph", "", "graph path (optional filter)")
	format := flagSet.String("format", "markdown", "output format: json or markdown")

	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeNodeNeighborsHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	if *id == "" {
		return fmt.Errorf("flow node neighbors requires --id")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	view, err := index.ReadNodeViewWorkspace(root.IndexPath, root.FlowPath, *id, *graph)
	if err != nil {
		return err
	}

	// Collect all neighbor IDs: links + outbound edge targets + inbound edge sources.
	seen := map[string]bool{}
	var neighborIDs []string
	for _, link := range view.Links {
		if !seen[link] {
			seen[link] = true
			neighborIDs = append(neighborIDs, link)
		}
	}
	for _, ev := range view.OutboundEdges {
		if !seen[ev.To] {
			seen[ev.To] = true
			neighborIDs = append(neighborIDs, ev.To)
		}
	}
	for _, ev := range view.InboundEdges {
		if !seen[ev.From] {
			seen[ev.From] = true
			neighborIDs = append(neighborIDs, ev.From)
		}
	}

	summaries, err := index.ReadNodeSummariesByIDs(root.IndexPath, neighborIDs)
	if err != nil {
		return err
	}

	if *format == "json" {
		data, err := json.Marshal(summaries)
		if err != nil {
			return fmt.Errorf("marshal neighbors: %w", err)
		}
		fmt.Fprintln(env.stdout, string(data))
		return nil
	}

	if len(summaries) == 0 {
		fmt.Fprintf(env.stdout, "No neighbors for node %q\n", *id)
		return nil
	}

	for _, s := range summaries {
		line := fmt.Sprintf("- %s %s [%s/%s]", s.ID, s.Type, s.Role, s.Graph)
		if s.Title != "" {
			line += " :: " + s.Title
		}
		fmt.Fprintln(env.stdout, line)
	}

	return nil
}

func runNodeUpdate(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("node update", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeNodeUpdateHelp(env.stdout)
	}

	id := flagSet.String("id", "", "node id")
	pathValue := flagSet.String("path", "", "document path relative to .flow (instead of --id)")
	title := flagSet.String("title", "", "document title")
	description := flagSet.String("description", "", "document description")
	createdAt := flagSet.String("created-at", "", "created timestamp")
	updatedAt := flagSet.String("updated-at", "", "updated timestamp")
	body := flagSet.String("body", "", "document body")
	bodyFile := flagSet.String("body-file", "", "read the document body from this file, or stdin with `-`")
	status := flagSet.String("status", "", "task status")
	startDate := flagSet.String("start", "", "task start date (YYYY-MM-DD)")
	dueDate := flagSet.String("due", "", "task due date (YYYY-MM-DD)")
	session := flagSet.String("session", "", "claim owner session token (task only)")
	sessionAt := flagSet.String("session-at", "", "claim timestamp RFC3339 (task only)")
	name := flagSet.String("name", "", "command short name")
	runValue := flagSet.String("run", "", "command run string")
	asJSON := flagSet.Bool("json", false, "print a machine-readable result")

	var tags stringListFlag
	var references stringListFlag
	var envValues stringMapFlag
	flagSet.Var(&tags, "tag", "repeatable tag")
	flagSet.Var(&references, "reference", "repeatable reference id")
	flagSet.Var(&envValues, "env", "repeatable KEY=VALUE pair")

	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeNodeUpdateHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	bodyValue, err := resolveBodyFlag(*body, *bodyFile, env)
	if err != nil {
		return err
	}

	if *id == "" && *pathValue == "" {
		return fmt.Errorf("flow node update requires --id or --path")
	}
	if *id != "" && *pathValue != "" {
		return fmt.Errorf("flow node update takes either --id or --path, not both")
	}

	visited := map[string]bool{}
	flagSet.Visit(func(flagValue *flag.Flag) {
		visited[flagValue.Name] = true
	})
	delete(visited, "id")
	delete(visited, "path")
	delete(visited, "json")
	// A body read from a file replaces --body, so the patch must send it
	// even though the --body flag itself was not set.
	delete(visited, "body-file")
	if *bodyFile != "" {
		visited["body"] = true
	}

	if len(visited) == 0 {
		return fmt.Errorf("flow node update requires at least one field to change")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	patch := documentPatchFromFlags(visited, documentPatchValues{
		title:       *title,
		description: *description,
		createdAt:   *createdAt,
		updatedAt:   *updatedAt,
		body:        bodyValue,
		tags:        []string(tags),
		status:      *status,
		start:       *startDate,
		due:         *dueDate,
		session:     *session,
		sessionAt:   *sessionAt,
		references:  []string(references),
		name:        *name,
		env:         map[string]string(envValues),
		run:         *runValue,
	})
	var workspaceDocument markdown.WorkspaceDocument
	if *id != "" {
		workspaceDocument, err = workspace.UpdateDocumentByIDFromCorePatch(root, *id, patch)
	} else {
		workspaceDocument, err = workspace.UpdateDocumentByPathFromCorePatch(root, *pathValue, patch)
	}
	if err != nil {
		return err
	}

	if *asJSON {
		return writeDocumentResult(env.stdout, workspaceDocument, "Updated")
	}
	fmt.Fprintf(env.stdout, "Updated node %s at %s\n", documentSelectorLabel(*id, *pathValue), workspaceDocument.Path)
	return nil
}

func runNodeConnect(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("node connect", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeNodeConnectHelp(env.stdout)
	}
	from := flagSet.String("from", "", "ID of the source node")
	to := flagSet.String("to", "", "ID of the target node")
	graph := flagSet.String("graph", "", "graph the nodes belong to")
	context := flagSet.String("context", "", "optional context describing the relationship")
	asJSON := flagSet.Bool("json", false, "print a machine-readable result")
	var relationships stringListFlag
	flagSet.Var(&relationships, "relationship", "repeatable relationship tag")
	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeNodeConnectHelp)
	if err != nil {
		return fmt.Errorf("flow node connect: %w", err)
	}
	if helpShown {
		return nil
	}
	if *from == "" {
		return fmt.Errorf("flow node connect requires --from")
	}
	if *to == "" {
		return fmt.Errorf("flow node connect requires --to")
	}
	if *graph == "" {
		return fmt.Errorf("flow node connect requires --graph")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	if err := workspace.AddLink(root, *from, *to, *context, []string(relationships)); err != nil {
		return fmt.Errorf("connect: %w", err)
	}
	if *asJSON {
		return writeJSONLine(env.stdout, map[string]any{"connected": true, "from": *from, "to": *to, "graph": *graph, "context": *context, "relationships": []string(relationships)})
	}
	fmt.Fprintf(env.stdout, "Connected %s → %s in graph %s\n", *from, *to, *graph)
	return nil
}

func runNodeDisconnect(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("node disconnect", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeNodeDisconnectHelp(env.stdout)
	}
	from := flagSet.String("from", "", "ID of the source node")
	to := flagSet.String("to", "", "ID of the target node")
	graph := flagSet.String("graph", "", "graph the edge belongs to")
	asJSON := flagSet.Bool("json", false, "print a machine-readable result")
	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeNodeDisconnectHelp)
	if err != nil {
		return fmt.Errorf("flow node disconnect: %w", err)
	}
	if helpShown {
		return nil
	}
	if *from == "" {
		return fmt.Errorf("flow node disconnect requires --from")
	}
	if *to == "" {
		return fmt.Errorf("flow node disconnect requires --to")
	}
	if *graph == "" {
		return fmt.Errorf("flow node disconnect requires --graph")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}
	if err := workspace.RemoveLink(root, *from, *to); err != nil {
		return fmt.Errorf("disconnect: %w", err)
	}
	if *asJSON {
		return writeJSONLine(env.stdout, map[string]any{"disconnected": true, "from": *from, "to": *to, "graph": *graph})
	}
	fmt.Fprintf(env.stdout, "Disconnected %s → %s\n", *from, *to)
	return nil
}

func renderNodeView(w io.Writer, view index.NodeView, format string) error {
	if format == "json" {
		data, err := json.Marshal(view)
		if err != nil {
			return fmt.Errorf("marshal node view: %w", err)
		}
		fmt.Fprintln(w, string(data))
		return nil
	}

	fmt.Fprintf(w, "# %s\n\n", view.Title)
	fmt.Fprintf(w, "ID: %s\nType: %s\nRole: %s\nGraph: %s\n", view.ID, view.Type, view.Role, view.Graph)
	if view.Status != "" {
		fmt.Fprintf(w, "Status: %s\n", view.Status)
	}
	if view.Run != "" {
		fmt.Fprintf(w, "Run: %s\n", view.Run)
	}

	if view.Body != "" {
		fmt.Fprintf(w, "\n## Body\n\n%s", view.Body)
	}

	if len(view.Links) > 0 {
		fmt.Fprintf(w, "\n## Links\n\n")
		for _, link := range view.Links {
			fmt.Fprintf(w, "- %s\n", link)
		}
	}

	if len(view.OutboundEdges) > 0 {
		fmt.Fprintf(w, "\n## Outbound Edges\n\n")
		for _, ev := range view.OutboundEdges {
			label := ev.Label
			if label == "" {
				label = "(unlabeled)"
			}
			fmt.Fprintf(w, "- %s → %s [%s]\n", ev.ID, ev.To, label)
			if ev.Body != "" {
				fmt.Fprintf(w, "  Body: %s", strings.TrimRight(ev.Body, "\n"))
				fmt.Fprintln(w)
			}
		}
	}

	if len(view.InboundEdges) > 0 {
		fmt.Fprintf(w, "\n## Inbound Edges\n\n")
		for _, ev := range view.InboundEdges {
			label := ev.Label
			if label == "" {
				label = "(unlabeled)"
			}
			fmt.Fprintf(w, "- %s ← %s [%s]\n", ev.ID, ev.From, label)
			if ev.Body != "" {
				fmt.Fprintf(w, "  Body: %s", strings.TrimRight(ev.Body, "\n"))
				fmt.Fprintln(w)
			}
		}
	}

	return nil
}

func runSearch(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("search", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeSearchHelp(env.stdout)
	}

	limit := flagSet.Int("limit", 10, "maximum indexed search results")
	graph := flagSet.String("graph", "", "graph path filter")
	feature := flagSet.String("feature", "", "feature slug filter")
	documentType := flagSet.String("type", "", "document type filter")
	tag := flagSet.String("tag", "", "tag filter")
	title := flagSet.String("title", "", "title filter")
	description := flagSet.String("description", "", "description filter")
	content := flagSet.String("content", "", "content filter")
	compact := flagSet.Bool("compact", false, "compact output for agent usage")
	helpShown, err := parseFlagSetWithHelp(flagSet, args, env, writeSearchHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	if *limit <= 0 {
		return fmt.Errorf("flow search requires --limit > 0")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	query := strings.TrimSpace(strings.Join(flagSet.Args(), " "))
	filters := index.SearchFilters{
		Any:         query,
		Tag:         strings.TrimSpace(*tag),
		Title:       strings.TrimSpace(*title),
		Description: strings.TrimSpace(*description),
		Content:     strings.TrimSpace(*content),
		Graph:       strings.TrimSpace(*graph),
		Feature:     strings.TrimSpace(*feature),
		Type:        strings.TrimSpace(*documentType),
	}

	if !filters.HasAny() {
		return fmt.Errorf("flow search requires a query or at least one filter (--graph, --feature, --type, --tag, --title, --description, --content)")
	}

	results, err := index.SearchWorkspaceWithFilters(root.IndexPath, root.FlowPath, filters, *limit)
	if err != nil {
		return err
	}

	if len(results) == 0 {
		if query != "" {
			fmt.Fprintf(env.stdout, "No indexed matches for %q\n", query)
		} else {
			fmt.Fprintln(env.stdout, "No indexed matches")
		}
		return nil
	}

	for _, result := range results {
		if *compact {
			fmt.Fprintln(env.stdout, result.ID)
			continue
		}

		line := fmt.Sprintf("- %s %s [%s] %s", result.Type, result.ID, result.Graph, result.Path)
		if result.Title != "" {
			line += " :: " + result.Title
		}
		if result.Snippet != "" {
			line += " :: " + result.Snippet
		}
		fmt.Fprintln(env.stdout, line)
	}

	return nil
}

type nodeRecord struct {
	ID          string   `json:"id"`
	Type        string   `json:"type"`
	Graph       string   `json:"graph"`
	Feature     string   `json:"feature"`
	Title       string   `json:"title"`
	Description string   `json:"description"`
	Status      string   `json:"status,omitempty"`
	Start       string   `json:"start,omitempty"`
	Due         string   `json:"due,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	Path        string   `json:"path"`
}

type nodeRecordFilter struct {
	Graph       string
	Feature     string
	Status      string
	Tags        []string
	StartBefore string
	StartAfter  string
	DueBefore   string
	DueAfter    string
}

func loadNodeRecords(root workspace.Root) ([]nodeRecord, error) {
	documents, err := workspace.LoadDocuments(root.FlowPath)
	if err != nil {
		return nil, err
	}

	records := make([]nodeRecord, 0, len(documents))
	for _, item := range documents {
		switch document := item.Document.(type) {
		case markdown.HomeDocument:
			records = append(records, nodeRecord{
				ID:          document.Metadata.ID,
				Type:        string(document.Metadata.Type),
				Graph:       "",
				Feature:     "",
				Title:       document.Metadata.Title,
				Description: document.Metadata.Description,
				Tags:        cloneStrings(document.Metadata.Tags),
				Path:        item.Path,
			})
		case markdown.NoteDocument:
			records = append(records, nodeRecord{
				ID:          document.Metadata.ID,
				Type:        string(document.Metadata.Type),
				Graph:       document.Metadata.Graph,
				Feature:     featureFromGraph(document.Metadata.Graph),
				Title:       document.Metadata.Title,
				Description: document.Metadata.Description,
				Tags:        cloneStrings(document.Metadata.Tags),
				Path:        item.Path,
			})
		case markdown.TaskDocument:
			records = append(records, nodeRecord{
				ID:          document.Metadata.ID,
				Type:        string(document.Metadata.Type),
				Graph:       document.Metadata.Graph,
				Feature:     featureFromGraph(document.Metadata.Graph),
				Title:       document.Metadata.Title,
				Description: document.Metadata.Description,
				Status:      document.Metadata.Status,
				Start:       document.Metadata.Start,
				Due:         document.Metadata.Due,
				Tags:        cloneStrings(document.Metadata.Tags),
				Path:        item.Path,
			})
		case markdown.CommandDocument:
			records = append(records, nodeRecord{
				ID:          document.Metadata.ID,
				Type:        string(document.Metadata.Type),
				Graph:       document.Metadata.Graph,
				Feature:     featureFromGraph(document.Metadata.Graph),
				Title:       document.Metadata.Title,
				Description: document.Metadata.Description,
				Tags:        cloneStrings(document.Metadata.Tags),
				Path:        item.Path,
			})
		}
	}

	sort.Slice(records, func(i, j int) bool {
		if records[i].Path == records[j].Path {
			return records[i].ID < records[j].ID
		}
		return records[i].Path < records[j].Path
	})

	return records, nil
}

// dateInRange reports whether a YYYY-MM-DD value sits inside the inclusive
// bounds. Empty bounds are ignored; an empty value never matches a filter.
func dateInRange(value, before, after string) bool {
	if before == "" && after == "" {
		return true
	}
	if strings.TrimSpace(value) == "" {
		return false
	}
	if before != "" && value > before {
		return false
	}
	if after != "" && value < after {
		return false
	}
	return true
}

func filterNodeRecords(records []nodeRecord, filter nodeRecordFilter) []nodeRecord {
	if len(records) == 0 {
		return records
	}

	tagSet := make(map[string]struct{}, len(filter.Tags))
	for _, tag := range filter.Tags {
		trimmed := strings.TrimSpace(strings.ToLower(tag))
		if trimmed == "" {
			continue
		}
		tagSet[trimmed] = struct{}{}
	}

	filtered := make([]nodeRecord, 0, len(records))
	for _, record := range records {
		if filter.Graph != "" && record.Graph != filter.Graph {
			continue
		}
		if filter.Feature != "" && record.Feature != filter.Feature {
			continue
		}
		if filter.Status != "" {
			if record.Type != string(markdown.TaskType) || record.Status != filter.Status {
				continue
			}
		}
		if len(tagSet) > 0 {
			matchesTag := false
			for _, tag := range record.Tags {
				if _, ok := tagSet[strings.ToLower(strings.TrimSpace(tag))]; ok {
					matchesTag = true
					break
				}
			}
			if !matchesTag {
				continue
			}
		}
		if filter.StartBefore != "" || filter.StartAfter != "" || filter.DueBefore != "" || filter.DueAfter != "" {
			if record.Type != string(markdown.TaskType) {
				continue
			}
			if !dateInRange(record.Start, filter.StartBefore, filter.StartAfter) || !dateInRange(record.Due, filter.DueBefore, filter.DueAfter) {
				continue
			}
		}
		filtered = append(filtered, record)
	}

	return filtered
}

func featureFromGraph(graph string) string {
	trimmed := strings.TrimSpace(graph)
	if trimmed == "" {
		return ""
	}

	parts := strings.Split(trimmed, "/")
	if len(parts) == 0 {
		return ""
	}

	return parts[0]
}

func deriveRole(documentType string) string {
	switch documentType {
	case string(markdown.TaskType):
		return "work"
	case string(markdown.CommandType):
		return "decision"
	default:
		return "context"
	}
}

func runRun(global bool, args []string, env commandEnv) error {
	flagSet := flag.NewFlagSet("run", flag.ContinueOnError)
	flagSet.SetOutput(io.Discard)
	flagSet.Usage = func() {
		writeRunHelp(env.stdout)
	}

	flagSet.Bool("list", false, "list the tasks defined by a Taskfile command node")

	// The stdlib flag parser stops at the first positional argument, so
	// extract --list manually to accept it in any position.
	rest := make([]string, 0, len(args))
	listRequested := false
	for _, arg := range args {
		if arg == "--list" {
			listRequested = true
			continue
		}
		rest = append(rest, arg)
	}

	helpShown, err := parseFlagSetWithHelp(flagSet, rest, env, writeRunHelp)
	if err != nil {
		return err
	}
	if helpShown {
		return nil
	}

	if flagSet.NArg() < 1 || flagSet.NArg() > 2 {
		return fmt.Errorf("flow run requires a command id or short name and an optional task name")
	}

	root, err := resolveRoot(global, env)
	if err != nil {
		return err
	}

	selector := flagSet.Arg(0)

	document, err := execution.ResolveCommandDocument(root, selector)
	if err != nil {
		return err
	}

	if execution.HasTaskfileBody(document) {
		return runTaskfileCommand(root, document, flagSet.Arg(1), listRequested, env)
	}

	if listRequested {
		return fmt.Errorf("command %s (%s) runs a single shell step and has no task list", document.Metadata.Name, document.Metadata.ID)
	}
	if flagSet.NArg() > 1 {
		return fmt.Errorf("command %s (%s) runs a single shell step; task names only apply to Taskfile command nodes", document.Metadata.Name, document.Metadata.ID)
	}

	commandExecution, err := execution.PrepareCommandExecution(root, selector, env.environ())
	if err != nil {
		return err
	}

	fmt.Fprintf(env.stdout, "Running command %s (%s)\n", commandExecution.Title, commandExecution.ID)
	if err := env.startCommand(commandExecution, env.stdout, env.stderr); err != nil {
		return fmt.Errorf("run command %s (%s): %w", commandExecution.Title, commandExecution.ID, err)
	}
	fmt.Fprintf(env.stdout, "Completed command %s (%s)\n", commandExecution.Title, commandExecution.ID)

	return nil
}

// runTaskfileCommand executes a Taskfile command node through the embedded
// go-task engine: --list prints the task inventory, otherwise the named task
// (or the default task) runs synchronously with live output.
func runTaskfileCommand(root workspace.Root, document markdown.CommandDocument, taskName string, listTasks bool, env commandEnv) error {
	registry := execution.NewRunRegistry()

	if listTasks {
		tasks, err := execution.ListTaskfileTasks(root, document)
		if err != nil {
			return err
		}
		if len(tasks) == 0 {
			fmt.Fprintf(env.stdout, "Command %s (%s) defines no tasks\n", document.Metadata.Title, document.Metadata.ID)
			return nil
		}
		for _, info := range tasks {
			if info.Desc != "" {
				fmt.Fprintf(env.stdout, "%-24s %s\n", info.Name, info.Desc)
			} else {
				fmt.Fprintf(env.stdout, "%s\n", info.Name)
			}
		}
		return nil
	}

	if taskName == "" {
		fmt.Fprintf(env.stdout, "Running command %s (%s)\n", document.Metadata.Title, document.Metadata.ID)
	} else {
		fmt.Fprintf(env.stdout, "Running command %s (%s) task %s\n", document.Metadata.Title, document.Metadata.ID, taskName)
	}

	started, err := registry.RunTaskfileTask(root, document, taskName, execution.TaskRunOptions{
		LiveOutput: env.stdout,
	})
	if err != nil {
		return fmt.Errorf("run command %s (%s): %w", document.Metadata.Title, document.Metadata.ID, err)
	}

	run, ok := registry.WaitForTaskRun(started.ID, 0)
	if !ok {
		return fmt.Errorf("run command %s (%s): run %s vanished from the registry", document.Metadata.Title, document.Metadata.ID, started.ID)
	}

	switch run.Status {
	case execution.TaskRunStatusSuccess:
		fmt.Fprintf(env.stdout, "Completed command %s (%s)\n", document.Metadata.Title, document.Metadata.ID)
		return nil
	case execution.TaskRunStatusTimeout:
		return fmt.Errorf("run command %s (%s) task %s: %s", document.Metadata.Title, document.Metadata.ID, run.TaskName, run.Error)
	default:
		if run.Error != "" {
			return fmt.Errorf("run command %s (%s) task %s: %s", document.Metadata.Title, document.Metadata.ID, run.TaskName, run.Error)
		}
		return fmt.Errorf("run command %s (%s) task %s: exit code %d", document.Metadata.Title, document.Metadata.ID, run.TaskName, run.ExitCode)
	}
}

// resolveRoot resolves the active workspace and guards it before any command
// reads or writes, so a version upgrade or pending schema migration always has
// a rollback snapshot first.
func resolveRoot(global bool, env commandEnv) (workspace.Root, error) {
	root, err := resolveRootPath(global, env)
	if err != nil {
		return workspace.Root{}, err
	}

	if err := workspace.GuardUpgrade(root); err != nil {
		return workspace.Root{}, err
	}

	return root, nil
}

func resolveRootPath(global bool, env commandEnv) (workspace.Root, error) {
	if global {
		locatorPath, err := globalLocatorPath(env)
		if err != nil {
			return workspace.Root{}, err
		}

		root, err := workspace.ResolveGlobal(locatorPath)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return workspace.Root{}, fmt.Errorf("global workspace is not configured; run `flow -g configure --workspace /absolute/path`")
			}

			return workspace.Root{}, err
		}

		return root, nil
	}

	workingDirectory, err := env.getwd()
	if err != nil {
		return workspace.Root{}, fmt.Errorf("resolve working directory: %w", err)
	}

	root, err := workspace.ResolveNearestLocal(workingDirectory)
	if err != nil {
		return workspace.Root{}, fmt.Errorf("no local workspace found from %s; run `flow init` or use `flow -g ...`", workingDirectory)
	}

	return root, nil
}

func resolveGUIRoot(global bool, env commandEnv) (workspace.Root, error) {
	if global {
		return resolveRoot(true, env)
	}

	workingDirectory, err := env.getwd()
	if err != nil {
		return workspace.Root{}, fmt.Errorf("resolve working directory: %w", err)
	}

	if info, statErr := os.Stat(filepath.Join(workingDirectory, workspace.DirName)); statErr == nil && info.IsDir() {
		return workspace.ResolveLocal(workingDirectory)
	}

	return resolveRoot(true, env)
}

type createDocumentOptions struct {
	id         string
	graph      string
	title      string
	tags       []string
	createdAt  string
	updatedAt  string
	body       string
	status     string
	references []string
	name       string
	env        map[string]string
	run        string
}

type documentUpdateOptions struct {
	visited    map[string]bool
	id         string
	graph      string
	title      string
	createdAt  string
	updatedAt  string
	body       string
	tags       []string
	status     string
	references []string
	name       string
	env        map[string]string
	run        string
}

type documentPatchValues struct {
	id          string
	graph       string
	title       string
	description string
	createdAt   string
	updatedAt   string
	body        string
	tags        []string
	status      string
	start       string
	due         string
	session     string
	sessionAt   string
	references  []string
	name        string
	env         map[string]string
	run         string
}

func documentPatchFromFlags(visited map[string]bool, values documentPatchValues) core.UpdateDocumentPatch {
	patch := core.UpdateDocumentPatch{}
	if visited["id"] {
		patch.ID = stringPointer(values.id)
	}
	if visited["graph"] {
		patch.Graph = stringPointer(values.graph)
	}
	if visited["title"] {
		patch.Title = stringPointer(values.title)
	}
	if visited["description"] {
		patch.Description = stringPointer(values.description)
	}
	if visited["created-at"] {
		patch.CreatedAt = stringPointer(values.createdAt)
	}
	if visited["updated-at"] {
		patch.UpdatedAt = stringPointer(values.updatedAt)
	}
	if visited["body"] {
		patch.Body = stringPointer(values.body)
	}
	if visited["tag"] {
		patch.Tags = stringSlicePointer(values.tags)
	}
	if visited["status"] {
		patch.Status = stringPointer(values.status)
	}
	if visited["start"] {
		patch.Start = stringPointer(values.start)
	}
	if visited["due"] {
		patch.Due = stringPointer(values.due)
	}
	if visited["session"] {
		patch.Session = stringPointer(values.session)
	}
	if visited["session-at"] {
		patch.SessionAt = stringPointer(values.sessionAt)
	}
	if visited["reference"] {
		patch.Links = nodeLinkSlicePointer(values.references)
	}
	if visited["name"] {
		patch.Name = stringPointer(values.name)
	}
	if visited["env"] {
		patch.Env = stringMapPointer(values.env)
	}
	if visited["run"] {
		patch.Run = stringPointer(values.run)
	}
	return patch
}

// resolveBodyFlag returns the document body a command should write.
//
// A block body is multi-line markdown (a code snippet, a mermaid diagram, a
// KaTeX expression, or an excalidraw scene envelope), so --body-file keeps the
// shell's quoting out of the way. Passing both flags is ambiguous and rejected
// rather than letting one silently win.
func resolveBodyFlag(body string, bodyFile string, env commandEnv) (string, error) {
	if body != "" && bodyFile != "" {
		return "", fmt.Errorf("--body and --body-file cannot be used together")
	}
	if bodyFile == "" {
		return body, nil
	}

	return readBodyFile(bodyFile, env)
}

// readBodyFile reads a document body from a file, or from stdin when the value
// is `-`.
func readBodyFile(pathValue string, env commandEnv) (string, error) {
	if pathValue == "-" {
		content, err := io.ReadAll(env.stdin)
		if err != nil {
			return "", fmt.Errorf("read body from stdin: %w", err)
		}
		return string(content), nil
	}

	content, err := os.ReadFile(pathValue)
	if err != nil {
		return "", fmt.Errorf("read body file: %w", err)
	}
	return string(content), nil
}

func stringPointer(value string) *string {
	return &value
}

func stringSlicePointer(values []string) *[]string {
	cloned := cloneStrings(values)
	if cloned == nil {
		cloned = []string{}
	}
	return &cloned
}

func nodeLinkSlicePointer(ids []string) *[]markdown.NodeLink {
	links := stringsToNodeLinks(ids)
	if links == nil {
		links = []markdown.NodeLink{}
	}
	return &links
}

func stringMapPointer(values map[string]string) *map[string]string {
	cloned := cloneMap(values)
	if cloned == nil {
		cloned = map[string]string{}
	}
	return &cloned
}

func parseDocumentTypeArg(value string) (markdown.DocumentType, error) {
	switch markdown.DocumentType(value) {
	case markdown.NoteType, markdown.TaskType, markdown.CommandType:
		return markdown.DocumentType(value), nil
	default:
		return "", fmt.Errorf("unsupported document type %q", value)
	}
}

func ensureMarkdownFileName(value string) string {
	if strings.HasSuffix(value, ".md") {
		return value
	}

	return value + ".md"
}

func deriveCreateDocumentID(graph string, fileName string) string {
	cleanGraph := strings.Trim(filepath.ToSlash(filepath.Clean(graph)), "/")
	cleanFile := strings.Trim(filepath.ToSlash(strings.TrimSuffix(fileName, ".md")), "/")

	if cleanGraph == "" || cleanGraph == "." {
		return cleanFile
	}

	return cleanGraph + "/" + cleanFile
}

func buildCreateDocument(documentType markdown.DocumentType, options createDocumentOptions) markdown.Document {
	common := markdown.CommonFields{
		ID:        options.id,
		Type:      documentType,
		Graph:     options.graph,
		Title:     options.title,
		Tags:      cloneStrings(options.tags),
		CreatedAt: options.createdAt,
		UpdatedAt: options.updatedAt,
	}

	switch documentType {
	case markdown.NoteType:
		return markdown.NoteDocument{
			Metadata: markdown.NoteMetadata{
				CommonFields: common,
				Links:        stringsToNodeLinks(options.references),
			},
			Body: options.body,
		}
	case markdown.TaskType:
		return markdown.TaskDocument{
			Metadata: markdown.TaskMetadata{
				CommonFields: common,
				Status:       options.status,
				Links:        stringsToNodeLinks(options.references),
			},
			Body: options.body,
		}
	case markdown.CommandType:
		return markdown.CommandDocument{
			Metadata: markdown.CommandMetadata{
				CommonFields: common,
				Name:         options.name,
				Links:        stringsToNodeLinks(options.references),
				Env:          cloneMap(options.env),
				Run:          options.run,
			},
			Body: options.body,
		}
	default:
		return nil
	}
}

func applyDocumentUpdate(document markdown.Document, options documentUpdateOptions) (markdown.Document, error) {
	switch value := document.(type) {
	case markdown.NoteDocument:
		patchCommonFields(&value.Metadata.CommonFields, options)
		if options.visited["reference"] {
			value.Metadata.Links = stringsToNodeLinks(options.references)
		}
		if options.visited["body"] {
			value.Body = options.body
		}
		return value, nil
	case markdown.TaskDocument:
		patchCommonFields(&value.Metadata.CommonFields, options)
		if options.visited["status"] {
			value.Metadata.Status = options.status
		}
		if options.visited["reference"] {
			value.Metadata.Links = stringsToNodeLinks(options.references)
		}
		if options.visited["body"] {
			value.Body = options.body
		}
		return value, nil
	case markdown.CommandDocument:
		patchCommonFields(&value.Metadata.CommonFields, options)
		if options.visited["name"] {
			value.Metadata.Name = options.name
		}
		if options.visited["reference"] {
			value.Metadata.Links = stringsToNodeLinks(options.references)
		}
		if options.visited["env"] {
			value.Metadata.Env = cloneMap(options.env)
		}
		if options.visited["run"] {
			value.Metadata.Run = options.run
		}
		if options.visited["body"] {
			value.Body = options.body
		}
		return value, nil
	default:
		return nil, fmt.Errorf("unsupported document type %T", document)
	}
}

func patchCommonFields(fields *markdown.CommonFields, options documentUpdateOptions) {
	if options.visited["id"] {
		fields.ID = options.id
	}
	if options.visited["graph"] {
		fields.Graph = options.graph
	}
	if options.visited["title"] {
		fields.Title = options.title
	}
	if options.visited["created-at"] {
		fields.CreatedAt = options.createdAt
	}
	if options.visited["updated-at"] {
		fields.UpdatedAt = options.updatedAt
	}
	if options.visited["tag"] {
		fields.Tags = cloneStrings(options.tags)
	}
}

func cloneStrings(values []string) []string {
	if len(values) == 0 {
		return nil
	}

	cloned := make([]string, len(values))
	copy(cloned, values)
	return cloned
}

func stringsToNodeLinks(ids []string) []markdown.NodeLink {
	if len(ids) == 0 {
		return nil
	}
	refs := make([]markdown.NodeLink, len(ids))
	for i, id := range ids {
		refs[i] = markdown.NodeLink{Node: id}
	}
	return refs
}

func cloneMap(values map[string]string) map[string]string {
	if len(values) == 0 {
		return nil
	}

	cloned := make(map[string]string, len(values))
	for key, value := range values {
		cloned[key] = value
	}

	return cloned
}

func globalLocatorPath(env commandEnv) (string, error) {
	configDir, err := env.userConfigDir()
	if err != nil {
		return "", fmt.Errorf("resolve user config directory: %w", err)
	}

	return workspace.DefaultGlobalLocatorPath(configDir), nil
}

func initializeWorkspace(root workspace.Root) error {
	if err := workspace.EnsureInitialized(root); err != nil {
		return err
	}

	// Reclaim Taskfile entrypoints left by a run that was killed before it could
	// remove its own. Best-effort: a workspace that cannot be cleaned must still
	// start, and the run paths sweep again before writing a new Taskfile.
	execution.SweepStaleTaskfiles(root)
	return nil
}

func runExternalCommand(commandExecution execution.CommandExecution, stdout io.Writer, stderr io.Writer) error {
	command := exec.Command(commandExecution.Shell, commandExecution.Args...)
	command.Dir = commandExecution.WorkingDir
	command.Env = commandExecution.Environment
	command.Stdout = stdout
	command.Stderr = stderr
	return command.Run()
}

func openBrowser(url string) error {
	command := "xdg-open"
	args := []string{url}

	switch goruntime.GOOS {
	case "darwin":
		command = "open"
	case "windows":
		command = "rundll32"
		args = []string{"url.dll,FileProtocolHandler", url}
	}

	if err := exec.Command(command, args...).Start(); err != nil {
		return fmt.Errorf("start browser command %q: %w", command, err)
	}

	return nil
}

func launchGUIProcess(global bool, root workspace.Root) error {
	executable, err := os.Executable()
	if err != nil {
		return fmt.Errorf("resolve executable: %w", err)
	}

	args := []string{"service", "--serve-internal"}
	if global {
		args = []string{"-g", "service", "--serve-internal"}
	}

	command := exec.Command(executable, args...)
	command.Dir = root.WorkspacePath

	logDir := guiLogsPath(root)
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		return fmt.Errorf("create gui logs directory: %w", err)
	}

	if err := logging.Prune(logDir, time.Now().Add(-guiLogRetentionWindow)); err != nil {
		return fmt.Errorf("prune gui logs: %w", err)
	}

	logPath := guiStartupLogPath(root)
	if err := os.Remove(logPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("clear gui startup log: %w", err)
	}

	logFile, err := os.Create(logPath)
	if err != nil {
		return fmt.Errorf("create gui startup log: %w", err)
	}
	if _, err := fmt.Fprintf(logFile, "%s starting GUI process in %s\n", logTimestamp(), root.WorkspacePath); err != nil {
		_ = logFile.Close()
		return fmt.Errorf("write gui startup log: %w", err)
	}

	command.Stdout = logFile
	command.Stderr = logFile

	if err := command.Start(); err != nil {
		_, _ = fmt.Fprintf(logFile, "%s error: failed to start gui server process: %v\n", logTimestamp(), err)
		_ = logFile.Close()
		return fmt.Errorf("start gui server process: %w", err)
	}
	if _, err := fmt.Fprintf(logFile, "%s started GUI child process pid=%d\n", logTimestamp(), command.Process.Pid); err != nil {
		_ = logFile.Close()
		return fmt.Errorf("write gui startup log: %w", err)
	}

	if err := logFile.Close(); err != nil {
		return fmt.Errorf("close gui startup log: %w", err)
	}

	return nil
}

func guiStartupLogPath(root workspace.Root) string {
	return filepath.Join(guiLogsPath(root), fmt.Sprintf("gui-startup-%s.log", time.Now().Format("20060102")))
}

func guiLogsPath(root workspace.Root) string {
	return filepath.Join(root.FlowPath, "logs")
}

func readGUIStartupLog(root workspace.Root) (string, error) {
	data, err := os.ReadFile(guiStartupLogPath(root))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", nil
		}

		return "", fmt.Errorf("read gui startup log: %w", err)
	}

	lines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line == "" {
			continue
		}

		if index := strings.Index(line, "error:"); index >= 0 {
			return strings.TrimSpace(line[index+len("error:"):]), nil
		}
	}

	return "", nil
}

func logTimestamp() string {
	return time.Now().Format(time.RFC3339)
}

func signalProcess(pid int, signal syscall.Signal) error {
	process, err := os.FindProcess(pid)
	if err != nil {
		return fmt.Errorf("find gui server process: %w", err)
	}

	if err := process.Signal(signal); err != nil {
		return err
	}

	return nil
}

func waitForGUI(url string) error {
	return waitForURL(url)
}

func waitForGUIState(path string, wantExists bool) error {
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		_, err := os.Stat(path)
		exists := err == nil
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("stat gui state: %w", err)
		}

		if exists == wantExists {
			return nil
		}

		time.Sleep(10 * time.Millisecond)
	}

	if wantExists {
		return fmt.Errorf("gui state file was not created")
	}

	return fmt.Errorf("gui state file was not removed")
}

func waitForShutdownSignal(_ string) error {
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signals)

	<-signals
	return nil
}

func waitForShutdown(stopRequested <-chan struct{}, wait func(string) error, url string) error {
	errCh := make(chan error, 1)
	go func() {
		errCh <- wait(url)
	}()

	select {
	case err := <-errCh:
		return err
	case <-stopRequested:
		return nil
	}
}

func waitForURL(url string) error {
	client := &http.Client{Timeout: 250 * time.Millisecond}
	deadline := time.Now().Add(2 * time.Second)
	var lastErr error

	for time.Now().Before(deadline) {
		response, err := client.Get(url)
		if err == nil {
			response.Body.Close()
			if response.StatusCode == http.StatusOK {
				return nil
			}

			lastErr = fmt.Errorf("unexpected status %d", response.StatusCode)
		} else {
			lastErr = err
		}

		time.Sleep(10 * time.Millisecond)
	}

	return fmt.Errorf("GET %s did not succeed: %w", url, lastErr)
}

func stopRunningGUI(root workspace.Root, env commandEnv) (bool, error) {
	state, err := execution.ReadGUIState(root)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, execution.ErrGUIServerNotRunning
		}

		return false, err
	}

	if err := env.signalProcess(state.PID, syscall.Signal(0)); err != nil {
		if isMissingProcessError(err) {
			if removeErr := execution.RemoveGUIState(root); removeErr != nil {
				return false, removeErr
			}

			return false, execution.ErrGUIServerNotRunning
		}

		return false, fmt.Errorf("check gui server process: %w", err)
	}

	if err := env.signalProcess(state.PID, syscall.SIGTERM); err != nil {
		if isMissingProcessError(err) {
			if removeErr := execution.RemoveGUIState(root); removeErr != nil {
				return false, removeErr
			}

			return false, execution.ErrGUIServerNotRunning
		}

		return false, fmt.Errorf("stop gui server process: %w", err)
	}

	if err := env.waitForGUIState(execution.GUIStatePath(root), false); err != nil {
		return false, fmt.Errorf("wait for gui shutdown: %w", err)
	}

	return true, nil
}

func isMissingProcessError(err error) bool {
	return errors.Is(err, os.ErrProcessDone) || errors.Is(err, syscall.ESRCH)
}
