export type HelpTopic = {
  id: string;
  title: string;
  summary: string;
  body: string;
};

export const HELP_TOPICS: HelpTopic[] = [
  {
    id: "getting-started",
    title: "Getting started",
    summary: "Workspaces, graphs, nodes, and the basic Flow model.",
    body: `## What it is for

Flow is a local-first workspace for notes, tasks, and commands. Everything is stored in \`.flow/flow.db\` inside your workspace. The same data appears in the editor and on the graph canvas.

## How to use it

1. Open or create a workspace from the workspace switcher or \`flow init\`.
2. A **graph** groups related nodes. Design work uses \`design/\`, development work uses \`development/\`.
3. A **node** is a note, task, or command. Each node belongs to one graph.
4. Open a node from the sidebar tree, the graph canvas, or search. Edits save automatically.
5. Use **Home** for the workspace index and the **Inbox** for quick captures.

\`\`\`mermaid
flowchart LR
  W[Workspace] --> G[Graph]
  G --> N[Note]
  G --> T[Task]
  G --> C[Command]
  N -->|context| T
  T -->|runs| C
\`\`\`
`,
  },
  {
    id: "graph-canvas",
    title: "Graph canvas",
    summary: "Visual graph view: cards, links, layers, dates, resize, inline edit, and presentation.",
    body: `## What it is for

The graph canvas shows a graph as cards connected by edges, laid out in dependency layers. Use it to scan structure, follow dependencies, and move around a graph visually.

## How to use it

- **Move and resize:** drag a card to move it. Resize from any of the four sides or corners.
- **Open and edit:** double-click a card to open its document in the right pane. Use the pencil button to edit content inline; the full editor opens from the document pane.
- **Links:** drag between nodes to connect them, or edit an edge label and context. Create links in the side panel for precise relationships.
- **Layers and dates:** nodes sit in dependency layers. Task date columns show start and due dates.
- **Frames:** group nodes into visual sections or frames and collapse them.
- **Search and navigate:** use canvas search to jump to a node.
- **Presentation:** press \`P\` to present the graph. Arrow keys drill into connected nodes and step back. \`Esc\` exits.
- **Validation:** the header badge shows edge violations. Open it to review or fix all violations (\`Alt+Shift+F\`).

\`\`\`mermaid
flowchart TB
  subgraph Canvas[Graph canvas]
    A[Card: note] -->|explains| B[Card: task]
    B -->|depends-on| C[Card: task]
    B -->|runs| D[Card: command]
  end
  B -.double-click.-> E[Inline title edit]
  B -.open.-> F[Document editor]
\`\`\`
`,
  },
  {
    id: "nodes-links",
    title: "Nodes and links",
    summary: "Node types, properties, edges, relationship tags, and validation.",
    body: `## What it is for

Nodes hold content. Edges show how nodes relate. Edge context explains why the link exists.

## How to use it

- **Note:** free-form content for designs, decisions, research, and reference.
- **Task:** a problem statement with status, dates, tags, and acceptance criteria.
- **Command:** a Taskfile-based command definition that can run from Flow.
- **Properties panel:** edit title, description, tags, status, dates, and links.
- **Relationships:** common tags include \`depends-on\`, \`related\`, \`explains\`, \`evolves-from\`, \`supersedes\`, \`runs\`, and \`optional-command\`.
- **Dependency direction:** for \`depends-on\`, the source task depends on the target task. Start with tasks whose targets are all done.
- **Validation:** invalid sources, targets, or duplicate links appear in the validation panel.

\`\`\`mermaid
flowchart LR
  T1[Task: implement] -->|depends-on| T0[Task: design]
  T1 -->|runs| CMD[Command: build]
  N[Note: design] -->|explains| T1
  CMD -.->|optional-command| T1
\`\`\`
`,
  },
  {
    id: "editor",
    title: "Editor",
    summary: "Blocks, slash menu, Mermaid, Excalidraw, PDFs, tables, math, and command blocks.",
    body: `## What it is for

The editor writes rich block content. Each node body stores structured blocks, not plain Markdown.

## How to use it

- Type \`/\` for the slash menu: headings, lists, tables, code, math, Mermaid, attachments, PDF, command block, and dates.
- **Mermaid:** insert a Mermaid block, write the diagram source, and preview it in place.
- **Excalidraw:** insert a drawing block and edit the scene in the embedded canvas.
- **PDF:** insert a PDF block to read a document inside Flow and highlight passages.
- **Images and attachments:** drag files in, paste, or use the slash menu. Resize images by dragging their edge.
- **Tables:** Enter adds a line inside a cell; Tab moves to the next cell. Drag or Shift-click cells to select a group; the selection toolbar then formats all selected cell text, and Delete or the eraser button clears the cell contents. Use the table toolbar to merge, split, move rows up or down, move columns left or right, or set a background color. Undo restores cleared cell content and table edits.
- **Inline references:** type \`[[\` to link another node in text. Read-only views resolve the reference.
- **Math:** use KaTeX blocks for formulas.
- **Command block:** embed a command node's Taskfile tasks in a note or task.
- **Formatting:** select text for bold, italic, links, inline code, and headings. Undo keeps up to 10 steps.

\`\`\`mermaid
flowchart LR
  A[Slash menu] --> B[Blocks]
  B --> C[Text and lists]
  B --> D[Tables and math]
  B --> E[Mermaid and Excalidraw]
  B --> F[PDF and attachments]
  B --> G[Command block]
  E --> H[Saved in document body]
\`\`\`
`,
  },
  {
    id: "tasks-planning",
    title: "Tasks and planning",
    summary: "Task status, dependencies, dates, acceptance criteria, and roadmaps.",
    body: `## What it is for

Tasks are executable work items. Dependency edges and statuses show what is ready and what is blocked. The roadmap groups tasks by feature graph.

## How to use it

1. Give each task a problem statement and clear acceptance criteria.
2. Set status: \`Ready\`, \`Running\`, \`Done\`, \`Success\`, \`Failed\`, or \`Interrupted\`.
3. Link dependencies with \`depends-on\` from the dependent task to the prerequisite task.
4. Set start and due dates. Date columns on the canvas show them by day.
5. Use \`flow roadmap --json\` or \`flow roadmap --next\` to list ready work, or claim work with \`--session\`.
6. Filter tasks by date with \`flow node list --due-before <date>\`.

\`\`\`mermaid
flowchart LR
  D[Design note] --> T1[Task: implement]
  T1 --> T2[Task: test]
  T2 --> T3[Task: review]
  T3 --> Done[Commit and record]
\`\`\`
`,
  },
  {
    id: "command-nodes",
    title: "Command nodes",
    summary: "Reusable commands backed by a Taskfile, run from the GUI or CLI.",
    body: `## What it is for

A command node keeps a reusable action next to the notes and tasks that need it. Commands run in the workspace directory.

## How to use it

- Create a command node and define its tasks in the command body (Taskfile YAML).
- Run a command from the command panel or the editor command block.
- From the CLI, use \`flow run <name> [task] --list\`. List command nodes with \`flow node list --type command\`.
- Link a command to a task or note with \`runs\` (expected action) or \`optional-command\` (suggested action).
- In graph-driven execution, an LLM reads linked commands and decides which make sense from the graph and the actual code state. It skips commands that do not apply and records status changes itself.

\`\`\`mermaid
flowchart TB
  T[Task or note] -->|runs / optional-command| C[Command node]
  C --> R1[Run in GUI]
  C --> R2[flow run name task]
  R1 --> Out[Output and exit status]
  R2 --> Out
\`\`\`
`,
  },
  {
    id: "home-search-pins",
    title: "Home, calendar, Inbox, search, and pins",
    summary: "Workspace overview, date agenda, quick capture, find, global search, and pinned blocks.",
    body: `## What it is for

These surfaces help you find and collect material without opening every node.

## How to use it

- **Home:** the workspace overview and editable home document. Open it from the header Home button.
- **Calendar:** the right-rail calendar and Home agenda collect date mentions from documents. Click an entry to open its document.
- **Inbox:** quick capture notes to the Inbox graph with \`Ctrl/Cmd+Shift+N\` or the command palette.
- **Pinned blocks:** pin important blocks from a block menu. View them in the Pinned panel. CLI: \`flow pin list/add/remove\`.
- **Local find:** \`Ctrl/Cmd+F\` searches the current document, thread, or Home. \`Enter\` and \`Shift+Enter\` move matches.
- **Workspace search:** \`Ctrl/Cmd+Shift+F\` opens global search. Use field filters such as \`title:\`, \`tag:\`, and \`graph:\`.

\`\`\`mermaid
flowchart LR
  A[Capture in Inbox] --> B[Search workspace]
  B --> C[Open node]
  C --> D[Pin key block]
  D --> E[Pinned panel]
  F[Calendar and Home agenda] --> C
\`\`\`
`,
  },
  {
    id: "navigation-appearance",
    title: "Navigation, palette, shortcuts, and appearance",
    summary: "Command palette, quick switcher, threads, keyboard shortcuts, and themes.",
    body: `## What it is for

Move quickly between nodes and adjust the interface to your taste.

## How to use it

- **Command palette:** \`Ctrl/Cmd+K\` runs actions like create, open settings, or open help. \`Ctrl/Cmd+O\` opens the quick switcher.
- **Threads:** open several documents as tabs and switch with \`Alt+←/→\`.
- **Sidebar:** \`Ctrl/Cmd+\\\\\` toggles the sidebar. \`Ctrl/Cmd+Shift+\\\\\` returns to the content tree.
- **Presentation mode:** press \`P\` on a graph canvas to present nodes. See the Keyboard tab in Settings for every shortcut.
- **Appearance:** choose Light, Dark, Solarized Dark, or System in Settings → Appearance.
- **Help:** open Settings → Help, or click the \`?\` button in the header. The Help index links every topic.

\`\`\`mermaid
flowchart LR
  K[Ctrl/Cmd + K] --> P[Command palette]
  P --> A[Actions]
  P --> G[Graphs]
  P --> D[Documents]
  A --> S[Settings]
  A --> H[Help]
\`\`\`
`,
  },
  {
    id: "data-sync",
    title: "Data, export, upload, and sync",
    summary: "Import, export, uploads, backups, workspace maintenance, and Jira sync.",
    body: `## What it is for

Flow keeps data in SQLite and exports Markdown on demand. Sync mirrors external tickets for planning.

## How to use it

- **Import and export:** \`flow import\` brings Markdown into the database. \`flow export --out <dir>\` writes Markdown snapshots. The database remains the source of truth.
- **Download data:** Settings → General downloads workspace data.
- **Upload:** \`flow upload --file <path> --document <id>\` attaches a file to a document. The GUI also supports drag-and-drop and paste uploads.
- **Backups and history:** saves append revisions in \`.flow/flow.db\`. Do not edit index or Markdown files by hand.
- **Rebuild index:** Settings → General rebuilds the derived search index from the database.
- **Jira sync:** \`flow sync --service jira --project <KEY>\` mirrors tickets under \`external/jira/<PROJECT>/\`. Mirrored nodes are read-only; link them into plans with edges.

\`\`\`mermaid
flowchart LR
  DB[(flow.db)] -->|export| MD[Markdown files]
  MD -->|import| DB
  DB --> IDX[Derived search index]
  J[Jira] -->|sync| DB
  File[Upload file] --> DB
\`\`\`
`,
  },
  {
    id: "cli-agents",
    title: "CLI and agent skill",
    summary: "Command discovery, JSON output, dry runs, and installing the Flow skill for LLMs.",
    body: `## What it is for

The CLI covers every common action and returns stable JSON for scripts and AI agents. The bundled skill teaches an agent the Flow workflow and how to execute task graphs.

## How to use it

- Run \`flow commands --json\` to list every command, subcommand, usage line, and flag.
- Add \`--json\` to write commands and \`--format json\` to read commands for machine-readable output. Errors go to stderr with a non-zero exit code.
- Preview changes: \`--dry-run\` on \`flow node delete\`, \`flow node move\`, and \`flow graph delete\`.
- Common commands: \`flow node create\`, \`flow node read\`, \`flow node update --status Done\`, \`flow node connect\`, \`flow node list --graph <g>\`, \`flow graph create/rename/validate\`, \`flow home get/set\`, \`flow pin list/add/remove\`.
- Install the skill and agent guide: \`flow init\` answers one prompt to install \`.agents/skills/flow/\` and add \`AGENTS.md\` guidance. Use \`flow skill init --local --mode dev|note|pm\` for explicit modes.
- Watch work: \`flow command list\` shows active and recent command runs.

\`\`\`mermaid
flowchart LR
  U[User or LLM] --> C[flow commands --json]
  C --> R[Read node or graph]
  R --> A[Act: node update, run]
  A --> J[JSON result]
  J --> U
  U --> G[graph enter and graph next guidance]
  G --> N[Follow task nodes]
\`\`\`
`,
  },
  {
    id: "settings-workspaces",
    title: "Settings and workspaces",
    summary: "Settings tabs, workspace switching, de-registering, and stopping the local server.",
    body: `## What it is for

Settings holds workspace details, remembered workspaces, appearance, keyboard shortcuts, advanced server controls, help, and build info.

## How to use it

- Open Settings from the right rail or \`Ctrl/Cmd+K\`.
- **General:** shows scope, location, config file, GUI port, and maintenance actions like rebuild index and download data. **Rebuild index** recreates the derived cache from \`flow.db\`.
- **Workspaces:** lists remembered local workspaces. De-registering one never deletes its files.
- **Appearance:** Light, Dark, Solarized Dark, or System.
- **Keyboard:** every shortcut grouped by area.
- **Help:** this guide with its topic index and filter.
- **Advanced:** stops the loopback server until you run Flow GUI again. Files stay untouched.
- **About:** version, license, and copyright.

\`\`\`mermaid
flowchart LR
  S[Settings] --> G[General]
  S --> W[Workspaces]
  S --> A[Appearance]
  S --> K[Keyboard]
  S --> H[Help]
  S --> V[Advanced]
  S --> B[About]
\`\`\`
`,
  },
];
