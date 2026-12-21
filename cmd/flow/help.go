package main

import (
	"fmt"
	"io"
	"strings"

	flow "github.com/lex/flow"
)

func writeRootHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow [-g] <command> [options]")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Commands:")
	fmt.Fprintln(w, "  version        Print Flow version")
	fmt.Fprintln(w, "  commands       List every command and its flags (--json for machines)")
	fmt.Fprintln(w, "  init           Initialize workspace files")
	fmt.Fprintln(w, "  configure      Configure workspace settings")
	fmt.Fprintln(w, "  service        Start/stop the web service (browser UI)")
	fmt.Fprintln(w, "  desktop        Open/close the desktop app window")
	fmt.Fprintln(w, "  create         Create note/task/command documents")
	fmt.Fprintln(w, "  update         Update a document by path")
	fmt.Fprintln(w, "  delete         Delete a document by path")
	fmt.Fprintln(w, "  search         Search indexed content")
	fmt.Fprintln(w, "  run            Execute a command document")
	fmt.Fprintln(w, "  skill, skills  Print, list, or initialize Flow skills")
	fmt.Fprintln(w, "  node           Node-oriented create/read/update/delete/move/connect operations")
	fmt.Fprintln(w, "  home           Read or update the Home document")
	fmt.Fprintln(w, "  pin            List, add, or remove pinned blocks")
	fmt.Fprintln(w, "  graph          Graph traversal operations (e.g. shortest path)")
	fmt.Fprintln(w, "  sync           Sync external trackers (jira, aha) — see `flow sync --help`")
	fmt.Fprintln(w, "  roadmap        Roadmap summary and next-ready task")
	fmt.Fprintln(w, "  workspace      Workspace management commands")
	fmt.Fprintln(w, "  import         Import a markdown tree into the canonical database")
	fmt.Fprintln(w, "  export         Export the canonical database to a markdown tree")
	fmt.Fprintln(w, "  upload         Upload a local file for an editor image, attachment, or PDF block")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Global option:")
	fmt.Fprintln(w, "  -g             Use globally configured workspace")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Use `flow <command> --help` for command-specific help.")
}

func writeInitHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow [-g] init")
	fmt.Fprintln(w, "Initialize local or global workspace files.")
	fmt.Fprintln(w, "A local init creates .flow/ in the current directory and registers it with the global workspace.")
	fmt.Fprintln(w, "In a terminal, it then asks once whether to install the Flow agent skill into")
	fmt.Fprintln(w, ".agents/skills and add the AGENTS.md guide (default: yes, full workflow skill).")
	fmt.Fprintln(w, "Use `flow skill init --local --mode <name>` to install a note or pm variant instead.")
	fmt.Fprintln(w, "With -g, initializes the configured global workspace and skips the agent prompt.")
}

func writeConfigureHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow configure --gui-port <port> [options]")
	fmt.Fprintln(w, "       flow -g configure --workspace <absolute-path> [options]")
	fmt.Fprintln(w, "       flow configure                # print the current configuration")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Settings are stored in the workspace database (flow.db).")
	fmt.Fprintln(w, "Options:")
	fmt.Fprintln(w, "  --gui-port <port>               GUI server port")
	fmt.Fprintln(w, "  --appearance <system|light|dark> GUI appearance")
	fmt.Fprintln(w, "  --panel-left-ratio <0..1>       Left panel width ratio")
	fmt.Fprintln(w, "  --panel-right-ratio <0..1>      Right panel width ratio")
	fmt.Fprintln(w, "  --command-timeout <duration>    Bounds command-node task execution (Go duration, for example 10m or 1h; default 10m)")
	fmt.Fprintln(w, "  --graph-color <graph>=<color>   Graph directory color (repeatable; an empty color clears it)")
	fmt.Fprintln(w, "  --graph-canvas <graph>=<on|off> Show a graph as a canvas (repeatable; off clears it)")
	fmt.Fprintln(w, "  --jira-host <url>               Jira base URL (for example https://example.atlassian.net)")
	fmt.Fprintln(w, "  --jira-project <key>            Jira project key to mirror (repeatable)")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Graph colors must be one of: rose, peach, amber, lemon, mint, sage, sky, lilac, blush.")
	fmt.Fprintln(w, "Jira credentials are read from the FLOW_JIRA_API_TOKEN environment variable at sync time; they are never stored in config.")
}

func writeSkillHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow skill <subcommand> [options]")
	fmt.Fprintln(w, "       flow skills <subcommand> [options]")
	fmt.Fprintln(w, "Subcommands:")
	fmt.Fprintln(w, "  list           List embedded Flow skills")
	fmt.Fprintln(w, "  content        Print embedded Flow skill content")
	fmt.Fprintln(w, "  init           Install Flow skills for an agent")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Use `flow skill <subcommand> --help` for options.")
}

func writeSkillContentHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow skill content [--skill <name>]")
	fmt.Fprintln(w, "Options:")
	fmt.Fprintln(w, "  --skill <name>    Skill to print (default: flow; alias record-keeping)")
	fmt.Fprintf(w, "  Available skills: %s\n", strings.Join(flow.SkillNames(), ", "))
	fmt.Fprintf(w, "  Workspace modes (use with `flow skill init --mode`): %s\n", strings.Join(flow.SkillModes(), ", "))
}

func writeSkillInitHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow skill init [options]")
	fmt.Fprintln(w, "       flow skills init [options]")
	fmt.Fprintln(w, "Initialize the embedded Flow skill for any agent and any domain: software development, management, research paper understanding, and general note taking.")
	fmt.Fprintln(w, "With --project or --local, also add or update the Flow guide in AGENTS.md.")
	fmt.Fprintln(w, "Options:")
	fmt.Fprintln(w, "  --mode <name>     Workspace mode(s) composing the skill content (repeatable; default: dev). Modes can be combined, for example --mode note --mode pm:")
	for _, line := range flow.SkillModeDescriptions() {
		fmt.Fprintf(w, "        %s\n", line)
	}
	fmt.Fprintln(w, "  --skill <name>    Only initialize this skill (repeatable)")
	fmt.Fprintln(w, "  --project         Write to .agents/skills in the current workspace instead of ~/.agents/skills")
	fmt.Fprintln(w, "  --local           Alias for --project")
	fmt.Fprintln(w, "  --force           Overwrite existing skill files")
	fmt.Fprintln(w, "  --quiet           Suppress per-file output")
}

func writeServiceHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow [-g] service [start|stop]")
	fmt.Fprintln(w, "Start or stop the web service that serves the browser UI.")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "  flow service          Start the service and open it in the browser")
	fmt.Fprintln(w, "  flow service start    Start the service and open it in the browser")
	fmt.Fprintln(w, "  flow service stop     Stop the running service")
}

func writeDesktopHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow [-g] desktop [stop]")
	fmt.Fprintln(w, "Open or close the desktop app window.")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "  flow desktop          Start the desktop app in the background and return immediately")
	fmt.Fprintln(w, "  flow desktop stop     Stop the running desktop app")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "The app keeps running when the terminal is closed. Re-running `flow desktop`")
	fmt.Fprintln(w, "restarts it. The desktop app and `flow service` run independently.")
}

func writeCreateHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow create <note|task|command> --file <name> --graph <graph> [options]")
	fmt.Fprintln(w, "For command documents, also require: --name <short-name> --run <command>")
	fmt.Fprintln(w, "Options:")
	fmt.Fprintln(w, "  --file <name>              document file name (required)")
	fmt.Fprintln(w, "  --graph <graph>            document graph (required)")
	fmt.Fprintln(w, "  --title <text>             document title")
	fmt.Fprintln(w, "  --description <text>       document description")
	fmt.Fprintln(w, "  --body <markdown>          document body")
	fmt.Fprintln(w, "  --body-file <path|->       read the body from a file, or from stdin with `-`")
	fmt.Fprintln(w, "  --tag <tag>                repeatable tag")
	fmt.Fprintln(w, "  --reference <id>           repeatable reference id")
	fmt.Fprintln(w, "  --status <status>          task status")
	fmt.Fprintln(w, "  --start <YYYY-MM-DD>       task start date")
	fmt.Fprintln(w, "  --due <YYYY-MM-DD>         task due date")
	fmt.Fprintln(w, "  --name <short-name>        command short name")
	fmt.Fprintln(w, "  --env <KEY=VALUE>          repeatable command environment pair")
	fmt.Fprintln(w, "  --run <command>            command run string")
	fmt.Fprintln(w, "  --feature <slug>           feature slug (default: derived from --graph)")
	fmt.Fprintln(w, "  --created-at <time>        creation timestamp")
	fmt.Fprintln(w, "  --updated-at <time>        update timestamp")
	fmt.Fprintln(w, "  --json                     print a machine-readable result")
	fmt.Fprintln(w)
	writeBlockAuthoringHelp(w)
}

func writeUpdateHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow update --path <relative-path> [field options]")
	fmt.Fprintln(w, "Updates one existing document by workspace-relative path.")
	fmt.Fprintln(w, "Options:")
	fmt.Fprintln(w, "  --path <relative-path>     document path relative to .flow (required)")
	fmt.Fprintln(w, "  --id <new-id>              new document id (moves the document)")
	fmt.Fprintln(w, "  --graph <graph>            move the document to another graph")
	fmt.Fprintln(w, "  --title <text>             document title")
	fmt.Fprintln(w, "  --description <text>       document description")
	fmt.Fprintln(w, "  --created-at <time>        creation timestamp")
	fmt.Fprintln(w, "  --updated-at <time>        update timestamp")
	fmt.Fprintln(w, "  --body <markdown>          document body")
	fmt.Fprintln(w, "  --body-file <path|->       read the body from a file, or from stdin with `-`")
	fmt.Fprintln(w, "  --tag <tag>                repeatable tag (replaces the list)")
	fmt.Fprintln(w, "  --reference <id>           repeatable reference id (replaces the list)")
	fmt.Fprintln(w, "  --status <status>          task status")
	fmt.Fprintln(w, "  --start <YYYY-MM-DD>       task start date (empty clears it)")
	fmt.Fprintln(w, "  --due <YYYY-MM-DD>         task due date (empty clears it)")
	fmt.Fprintln(w, "  --name <short-name>        command short name")
	fmt.Fprintln(w, "  --env <KEY=VALUE>          repeatable command environment pair")
	fmt.Fprintln(w, "  --run <command>            command run string")
	fmt.Fprintln(w, "  --json                     print a machine-readable result")
	fmt.Fprintln(w)
	writeBlockAuthoringHelp(w)
}

// writeBlockAuthoringHelp documents the markdown spellings that map onto the
// editor's `/` block menu. An agent can author every block type through the
// body instead of hand-writing Editor.js block JSON.
func writeBlockAuthoringHelp(w io.Writer) {
	fmt.Fprintln(w, "The body is Markdown; these spellings become the blocks the editor's `/` menu inserts:")
	fmt.Fprintln(w, "  paragraph, heading 1-3   plain text; `# ` .. `### ` (deeper headings stay raw)")
	fmt.Fprintln(w, "  list items             `- `, `1. ` and `- [ ]` / `- [x]`; indentation nests; `▾ ` starts a toggle")
	fmt.Fprintln(w, "  quote                   `> ` lines")
	fmt.Fprintln(w, "  code                    a ``` fence, with the language after the backticks")
	fmt.Fprintln(w, "  table                   a pipe table with a ` --- ` header row")
	fmt.Fprintln(w, "  delimiter               `---`")
	fmt.Fprintln(w, "  mermaid                 ```mermaid fence")
	fmt.Fprintln(w, "  excalidraw              ```excalidraw fence holding the scene JSON envelope")
	fmt.Fprintln(w, "  math (KaTeX)            ```math fence")
	fmt.Fprintln(w, "  image                   ![alt](/api/files?path=...) on its own paragraph")
	fmt.Fprintln(w, "  attachment, pdf         [name](/api/files?path=...) on its own paragraph")
	fmt.Fprintln(w, "  command                 ```flow-command fence: document id, then optional task")
	fmt.Fprintln(w, "  inline formatting       **bold**, *italic*, ~~strike~~, `code`, <mark>, ")
	fmt.Fprintln(w, "                          <span style=\"color: var(--flow-ink-red)\"> (red, amber, green, teal, violet, slate)")
	fmt.Fprintln(w, "  reference               [[document-id]] inside the body")
	fmt.Fprintln(w, "Upload a file first with `flow upload --file <path>` and paste the URL it prints.")
}

func writeUploadHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow [-g] upload --file <path> [--document <id|path>] [--name <name>] [--format <url|markdown|json>]")
	fmt.Fprintln(w, "Store a local file for an editor image, attachment, or PDF block.")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Options:")
	fmt.Fprintln(w, "  --file <path>             local file to upload (required)")
	fmt.Fprintln(w, "  --document <id|path>      document the asset belongs to; beside that document's")
	fmt.Fprintln(w, "                            directory, or data/uploads when omitted")
	fmt.Fprintln(w, "  --name <name>             stored file name (default: the file's own name)")
	fmt.Fprintln(w, "  --format <fmt>            output format: url (default), markdown, or json")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "The output is what a body needs to embed the file:")
	fmt.Fprintln(w, "  --format url        the /api/files?path=... URL")
	fmt.Fprintln(w, "  --format markdown   the block markdown: ![alt](url) for an image,")
	fmt.Fprintln(w, "                      [name](url) for a PDF reader or attachment card")
	fmt.Fprintln(w, "  --format json       path, url, block kind, and markdown")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Example: flow upload --file diagram.png --document development/20260101-001-FEAT-x/design.md --format markdown")
}

func writeDeleteHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow delete --path <relative-path> | --id <node-id> [--force] [--dry-run] [--json]")
	fmt.Fprintln(w, "Options:")
	fmt.Fprintln(w, "  --path <relative-path>   document path relative to .flow")
	fmt.Fprintln(w, "  --id <node-id>           document node id (instead of --path)")
	fmt.Fprintln(w, "  --force                  strip dangling [[...]] references from referencers and delete anyway")
	fmt.Fprintln(w, "  --dry-run                report what would be deleted without changing anything")
	fmt.Fprintln(w, "  --json                   print a machine-readable result")
}

func writeNodeCreateHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow node create <note|task|command> --file <name> --graph <graph> [options]")
	fmt.Fprintln(w, "Same flags as `flow create`; --type <note|task|command> may replace the positional type.")
	fmt.Fprintln(w, "  --json                     print a machine-readable result")
}

func writeNodeDeleteHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow node delete --id <node-id> | --path <relative-path> [--force] [--dry-run] [--json]")
	fmt.Fprintln(w, "Deletes one document by id or path. --force strips dangling [[...]] references first.")
	fmt.Fprintln(w, "  --dry-run                  report what would be deleted without changing anything")
	fmt.Fprintln(w, "  --json                     print a machine-readable result")
}

func writeNodeMoveHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow node move --id <node-id> --to-graph <graph> [--to-file <name>] [--dry-run] [--json]")
	fmt.Fprintln(w, "Moves one document to another graph (and optionally renames its file).")
	fmt.Fprintln(w, "  --to-graph <graph>         target graph path (required)")
	fmt.Fprintln(w, "  --to-file <name>           target file name (default: keep the current file name)")
	fmt.Fprintln(w, "  --dry-run                  report the move without changing anything")
	fmt.Fprintln(w, "  --json                     print a machine-readable result")
}

func writeNodeMergeHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow node merge --id <target-id> --from <other-id> [--from <other-id>]... [--json]")
	fmt.Fprintln(w, "Appends the bodies of the other documents into the target, then deletes them.")
	fmt.Fprintln(w, "  --id <target-id>           document that receives the merged content")
	fmt.Fprintln(w, "  --from <other-id>          repeatable source document id")
	fmt.Fprintln(w, "  --json                     print a machine-readable result")
}

func writeGraphCreateHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow graph create <graph> [--json]")
	fmt.Fprintln(w, "Creates a graph directory (for example design or development/20260101-001-FEAT-x).")
}

func writeGraphRenameHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow graph rename <old-graph> <new-graph> [--json]")
	fmt.Fprintln(w, "Renames a graph and updates every document and reference inside it.")
}

func writeGraphDeleteHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow graph delete <graph> [--dry-run] [--json]")
	fmt.Fprintln(w, "Deletes every document in the graph (and nested graphs) and strips dangling references.")
	fmt.Fprintln(w, "  --dry-run                  report how many documents would be deleted without changing anything")
}

func writeHomeHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow home get [--json]")
	fmt.Fprintln(w, "       flow home set [--title <text>] [--description <text>] [--body <markdown>] [--body-file <path|->] [--json]")
	fmt.Fprintln(w, "Reads or updates the workspace Home document.")
}

func writePinHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow pin list [--offset <n>] [--limit <n>] [--json]")
	fmt.Fprintln(w, "       flow pin add --document <id> --block <block-id> [--json]")
	fmt.Fprintln(w, "       flow pin remove --document <id> --block <block-id> [--json]")
	fmt.Fprintln(w, "Lists, adds, and removes pinned blocks.")
}

func writeCommandsHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow commands [--json]")
	fmt.Fprintln(w, "Lists every Flow command, subcommand, and flag. --json returns the full metadata for machines.")
}

func writeNodeHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow node <subcommand> [options]")
	fmt.Fprintln(w, "Subcommands:")
	fmt.Fprintln(w, "  create       Create a note, task, or command node")
	fmt.Fprintln(w, "  read         Read one node view")
	fmt.Fprintln(w, "  content      Read node body content")
	fmt.Fprintln(w, "  list         List nodes by filters")
	fmt.Fprintln(w, "  edges        List edges for a node")
	fmt.Fprintln(w, "  neighbors    List neighboring nodes")
	fmt.Fprintln(w, "  update       Update a node by id (or path)")
	fmt.Fprintln(w, "  delete       Delete a node by id or path")
	fmt.Fprintln(w, "  move         Move a node to another graph")
	fmt.Fprintln(w, "  merge        Merge other nodes into one node")
	fmt.Fprintln(w, "  connect      Connect two nodes")
	fmt.Fprintln(w, "  disconnect   Disconnect two nodes")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Use `flow node <subcommand> --help` for options.")
}

func writeGraphHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow graph <subcommand> [options]")
	fmt.Fprintln(w, "Subcommands:")
	fmt.Fprintln(w, "  create       Create a graph directory")
	fmt.Fprintln(w, "  rename       Rename a graph and update its documents")
	fmt.Fprintln(w, "  delete       Delete a graph and its documents")
	fmt.Fprintln(w, "  path         Find the shortest path between two nodes")
	fmt.Fprintln(w, "  validate     Check edge-type compatibility (depends-on/maps-to/evolves-from)")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Use `flow graph <subcommand> --help` for options.")
}

func writeGraphValidateHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow graph validate [--format <json|markdown>] [--graph <graph>]")
	fmt.Fprintln(w, "Options:")
	fmt.Fprintln(w, "  --format <fmt>     Output format: json or markdown (default: markdown)")
	fmt.Fprintln(w, "  --graph <graph>    Only report violations in this graph (e.g. development/20260501-001-FEAT-parser-retry-budget)")
	fmt.Fprintln(w, "Checks node-type × relationship compatibility for depends-on, maps-to, evolves-from, and supersedes edges.")
	fmt.Fprintln(w, "Warnings are advisory; error-severity violations exit non-zero.")
}

func writeGraphPathHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow graph path --from <node-id> --to <node-id> [--directed] [--format <json|markdown>]")
	fmt.Fprintln(w, "Options:")
	fmt.Fprintln(w, "  --from <node-id>   Start node id")
	fmt.Fprintln(w, "  --to <node-id>     Target node id")
	fmt.Fprintln(w, "  --directed         Follow edges only in their declared direction")
	fmt.Fprintln(w, "  --format <fmt>     Output format: json or markdown (default: markdown)")
}

func writeNodeReadHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow node read --id <node-id> [--graph <graph>] [--format <json|markdown>]")
}

func writeNodeListHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow node list [--graph <graph>] [--feature <slug>] [--status <status>] [--tag <tag>] [--start-before <YYYY-MM-DD>] [--start-after <YYYY-MM-DD>] [--due-before <YYYY-MM-DD>] [--due-after <YYYY-MM-DD>] [--limit <n>] [--compact] [--format <json|markdown>]")
	fmt.Fprintln(w, "Date filters match tasks only and are inclusive. A task with no date does not match a date filter.")
}

func writeNodeContentHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow node content --id <node-id> [--graph <graph>] [--line-start <n>] [--line-end <n>] [--format <text|json>]")
}

func writeNodeEdgesHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow node edges --id <node-id> [--graph <graph>] [--format <json|markdown>]")
}

func writeNodeNeighborsHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow node neighbors --id <node-id> [--graph <graph>] [--format <json|markdown>]")
}

func writeNodeUpdateHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow node update --id <node-id> [field options]")
	fmt.Fprintln(w, "       flow node update --path <relative-path> [field options]")
	fmt.Fprintln(w, "Options:")
	fmt.Fprintln(w, "  --id <node-id> or --path <relative-path>   document selector (one is required)")
	fmt.Fprintln(w, "  --title <text>             document title")
	fmt.Fprintln(w, "  --description <text>       document description")
	fmt.Fprintln(w, "  --created-at <time>        creation timestamp")
	fmt.Fprintln(w, "  --updated-at <time>        update timestamp")
	fmt.Fprintln(w, "  --tag <tag>                repeatable tag (replaces the list)")
	fmt.Fprintln(w, "  --reference <id>           repeatable reference id (replaces the list)")
	fmt.Fprintln(w, "  --status <status>          task status")
	fmt.Fprintln(w, "  --start <YYYY-MM-DD>       task start date (empty clears it)")
	fmt.Fprintln(w, "  --due <YYYY-MM-DD>         task due date (empty clears it)")
	fmt.Fprintln(w, "  --session <token>          task claim owner (empty clears it)")
	fmt.Fprintln(w, "  --session-at <RFC3339>     task claim timestamp (empty clears it)")
	fmt.Fprintln(w, "  --name <short-name>        command short name")
	fmt.Fprintln(w, "  --env <KEY=VALUE>          repeatable command environment pair")
	fmt.Fprintln(w, "  --run <command>            command run string")
	fmt.Fprintln(w, "  --body <markdown>          document body")
	fmt.Fprintln(w, "  --body-file <path|->       read the body from a file, or from stdin with `-`")
	fmt.Fprintln(w, "  --json                     print a machine-readable result")
	fmt.Fprintln(w)
	writeBlockAuthoringHelp(w)
}

func writeRoadmapHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow roadmap [--graph <slug>] [--next] [--claim] [--json] [--session <token>] [--stale-hours <n>]")
	fmt.Fprintln(w, "Summarize planned features and their ready work across development graphs.")
	fmt.Fprintln(w, "Options:")
	fmt.Fprintln(w, "  --graph <slug>      Limit to one feature slug (first path segment)")
	fmt.Fprintln(w, "  --next              Print the full execution packet for the next ready task")
	fmt.Fprintln(w, "  --claim             Claim the next ready task (status Running + session stamp)")
	fmt.Fprintln(w, "  --session <token>   Session token for claims (default: derived from hostname)")
	fmt.Fprintln(w, "  --stale-hours <n>   Claims older than this surface as stale (default: 4)")
	fmt.Fprintln(w, "  --json              Machine-readable output")
}

func writeNodeConnectHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow node connect --from <node-id> --to <node-id> --graph <graph> [--context <text>] [--relationship <tag>]")
}

func writeNodeDisconnectHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow node disconnect --from <node-id> --to <node-id> --graph <graph>")
}

func writeImportHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow [-g] import [--in <dir>] [--store <path>] [--no-backup] [--prune] [--dry-run] [--prefer store|markdown]")
	fmt.Fprintln(w, "Import every markdown document under --in (default: the workspace .flow/data) into the canonical database.")
	fmt.Fprintln(w, "A timestamped copy of the source tree is written to .flow/config/backups first unless --no-backup is given.")
	fmt.Fprintln(w, "--prune verifies every file is stored (backup -> import missing -> read back), then deletes the source .md files and empty directories.")
	fmt.Fprintln(w, "  --dry-run classifies and reports without writing anything; --prefer picks who wins a conflicting row (store is the default).")
	fmt.Fprintln(w, "  --prune refuses --no-backup, never deletes non-markdown files, and exits non-zero when a file had to be kept.")
	fmt.Fprintln(w, "The derived index is refreshed after every import, so imported documents are searchable immediately.")
}

func writeExportHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow [-g] export --out <dir> [--store <path>]")
	fmt.Fprintln(w, "Write every stored document to a markdown tree, atomically replacing --out.")
}

func writeSearchHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow search [query] [--limit <n>] [--graph <graph>] [--feature <feature>] [--type <type>] [--tag <tag>] [--title <text>] [--description <text>] [--content <text>] [--compact]")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "The query uses Elasticsearch-style query string syntax:")
	fmt.Fprintln(w, "  fields     title, body/content, label/tag, description, type, graph, feature, path, id, status, name, run, created, updated")
	fmt.Fprintln(w, "  operators  AND, OR, NOT, &&, ||, !, +required, -excluded, parentheses")
	fmt.Fprintln(w, "  phrases    \"retry budget\"      wildcards  par*      ranges  created:[2026-09-01 TO *]")
	fmt.Fprintln(w, "  examples   flow search 'title:parser AND -label:archive'")
	fmt.Fprintln(w, "             flow search 'status:Done AND updated:[2026-09-01 TO *]'")
	fmt.Fprintln(w)
	fmt.Fprintln(w, "Bare terms match any text field and default to OR, as in Elasticsearch; use + or AND to require them.")
}

func writeRunHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow run <command-id-or-short-name> [task] [--list]")
	fmt.Fprintln(w, "Run a command node. Taskfile command nodes run the default task, a named task, or list tasks with --list.")
	fmt.Fprintln(w, "Legacy command nodes (frontmatter run) execute their single shell step.")
}

func writeWorkspaceHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow -g workspace list")
	fmt.Fprintln(w, "List global workspace and tracked local workspaces.")
}

func writeSkillListHelp(w io.Writer) {
	fmt.Fprintln(w, "Usage: flow skill list")
	fmt.Fprintln(w, "List the Flow skills embedded in this binary, plus available workspace modes.")
}
