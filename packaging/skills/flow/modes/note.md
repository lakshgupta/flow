## How to Use This Skill (Notes Mode)

| Work | Section |
|---|---|
| Record keeping — lightened, notes-first | [1. Record Keeping Protocol](#1-record-keeping-protocol) |
| Capture a new note | [Notes Mode: Capture](#notes-mode-capture) |
| Organize notebooks and books | [Notes Mode: Organize](#notes-mode-organize) |
| Link notes together | [Notes Mode: Link](#notes-mode-link) |
| Find notes again | [Notes Mode: Search And Retrieval](#notes-mode-search-and-retrieval) |
| Explain concepts and learn with the graph | [Notes Mode: Explain And Learn](#notes-mode-explain-and-learn) |
| Graph structure and canvas | [3. Graph Engineering](#3-graph-engineering) |

<!-- flow:modes:split -->

## Notes Mode

This mode adapts Flow for general note-taking: ad-hoc notes, books, design manuals, software architecture documentation, journals, research notebooks, and research paper notes. The development stage workflows (design/plan/implement/fix/refactor/test/review/commit) do not apply in this mode. The record-keeping protocol applies in a lightened form: notes are the primary node type; statuses, acceptance criteria, commit ids, and commit gates are not required.

The `flow` CLI remains the record-keeping interface (`flow create note`, `flow node update`, `flow node connect`). Graph engineering principles still help (explicit structure, context on edges), but nothing in this mode gates or blocks writes.

### Naming — Relaxed

The `YYYYMMDD-NNN-<type>-<title>` sub-graph convention is **not required** in this mode. Notebooks are free-form:

- Use any graph directory name that reads well: `notebooks/trip-planning`, `books/my-novel`, `manuals/team-handbook`, `architecture/payments-platform`.
- Organize by subject, not by date or type prefix. Dates belong in note titles or bodies when they matter.
- One graph per notebook, book, manual, or doc area. Chapters/sections are individual notes ordered by links or a table-of-contents note.
- Prefer sub-graphs by subject, use case, or code structure whenever a topic has distinct areas. For example, architecture notes can use `architecture/payments/api`, `architecture/payments/storage`, and `architecture/payments/ui`.
- Give sibling sub-graphs different colors whenever possible with `flow configure --graph-color <graph>=<color>` (allowed colors: `rose`, `peach`, `amber`, `lemon`, `mint`, `sage`, `sky`, `lilac`, `blush`) so areas stay visually separate.
- Be as granular as possible: one node per component, module, use case, behavior, or concept, linked with context-rich edges.

### Notes Mode: Capture

1. Create a note in the matching notebook graph: `flow create note --file <name> --graph <graph> --title "..." --body "..."`.
2. Tag freely (`--tag`) for retrieval; tags drive search and filtering.
3. Ad-hoc thoughts without a home yet go into an inbox-style notebook (for example `notebooks/inbox`) and are re-homed later.

### Notes Mode: Organize

- Group related notes under one graph; split a notebook into a new graph or sub-graph when it develops a distinct subject, use case, or code area.
- Maintain an index or table-of-contents note per book/manual, linked to each chapter note with `--relationship relates-to --context "chapter order"`.

### Notes Mode: Link

- Connect notes with explicit relationships and context: `flow node connect --from ... --to ... --relationship relates-to --context "why"`.
- Use `[[inline references]]` inside bodies for soft navigation; promote to hard links only when the connection is structural.
- Use `evolves-from` when a note revises an earlier one; keep both.

### Notes Mode: Search And Retrieval

- Prefer `flow search --title/--description/--tag` filters before reading bodies.
- `flow node neighbors` and `flow graph path` answer "how is this connected?" questions across notebooks.

### Notes Mode: Explain And Learn

Use the graph to explain and learn concepts, not only to store notes.

- Keep one main idea per note. Use tags or file names to mark roles such as `concept`, `example`, `question`, `source`, `map`, `misconception`, and `summary`.
- When explaining architecture from code, create sub-graphs by use case or code structure (for example `architecture/<system>/<area>`), add one overview note linked to each area, and create granular nodes for components, modules, hooks, services, routes, stores, and flow stages. Color sibling sub-graphs differently. Cite file paths and symbols in each node.
- Explain from the graph: find the note and its neighbors (`flow node neighbors`, `flow graph path`), then explain from the simple idea to the mechanism, an example, and the limits. Name the nodes used, and separate what the graph states from what you infer.
- Build a learning path: create one `note` per concept, example, question, and source, then create `task` nodes for read, explain, recall, and practice steps. Link prerequisites with `depends-on` and a context such as "prerequisite for".
- Write context on every edge to show how concepts connect: "example of", "part of", "causes", "contrasts with", "evidence for".
- Keep a map note as the table of contents for a topic, and link each concept note to it.
- After each learning step, add a short summary note in your own words and a few recall questions.
- Record misconceptions as notes linked to the concept they correct.
- Search for an existing note before creating a new one, and link new notes to at least one existing node.

A capture/organization session is complete when new notes exist in the right graphs, links carry context, and search finds what was written. There is no commit gate and no approval protocol in this mode.
