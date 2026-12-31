---
name: flow
description: Complete Flow workspace workflow — mandatory record-keeping protocol, the stage workflows (design, plan, implement, fix, refactor, test, review, commit), note taking, explanation, learning with concept graphs, and graph engineering (nodes, edges, dependencies, layers, canvas) as a first-class persistent state. Works for software development, management, research paper understanding, and general note taking in any Flow workspace
user-invocable: true
allowed-tools: Bash, Read, Write, Edit, Glob, Grep
argument-hint: Work stage or topic (design, plan, implement, fix, refactor, test, review, commit, roadmap, domain playbook, or graph engineering)
---

# Skill: Flow — Complete Workspace Workflow

This single skill is the entire Flow agent protocol. It is a self-contained Markdown document: read the section that matches the current stage of work, and follow the mandatory record-keeping protocol (Section 1) for every action.

Everything the skill references lives in the Flow workspace itself — the `.flow/` directory, the Flow CLI, and the graph nodes recorded there. There is no separate documentation file to consult: approved designs are recorded as note nodes in the graph, and `home.md` is the evolving workspace manual.

This skill is domain-neutral. Use the same stages for software development, management work (plans, decisions, operations, stakeholder updates), and research paper understanding (reading, analysis, critique, literature notes). [2.10 Work Domains](#210-work-domains) gives a playbook for each domain. In every domain, use the graph to take notes, explain concepts, and learn them; see [2.11 Notes, Learning, And Explanation](#211-notes-learning-and-explanation). When a stage mentions code, tests, repositories, or commits, read it as the matching artifact in the current domain: the deliverable, the validation check, the source of history, and the final version record.

<!-- flow:modes:routing-start -->
## How to Use This Skill

| Work | Section |
|---|---|
| Record-keeping protocol (naming, statuses, edges, commit/version ids) — mandatory for all work | [1. Record Keeping Protocol](#1-record-keeping-protocol) |
| Design proposal recorded as a design note node | [2.1 Design](#21-design) |
| Planning execution as Flow task nodes | [2.2 Plan](#22-plan) |
| Executing a planned work item from task nodes | [2.3 Implement](#23-implement) |
| Fixing a reported issue, error, or gap | [2.4 Fix](#24-fix) |
| Meaning-preserving structural cleanup | [2.5 Refactor](#25-refactor) |
| Targeted validation and checks | [2.6 Test](#26-test) |
| Review of a deliverable, analysis, or plan | [2.7 Review](#27-review) |
| Finalization and Flow record sync | [2.8 Commit](#28-commit) |
| Roadmap planning and parallel batch execution | [2.9 Roadmap](#29-roadmap) |
| Domain playbooks: software development, management, research paper understanding | [2.10 Work Domains](#210-work-domains) |
| Note taking, explaining concepts, and learning with concept graphs | [2.11 Notes, Learning, And Explanation](#211-notes-learning-and-explanation) |
| Graph structure, node/edge engineering, dependency ordering, canvas | [3. Graph Engineering](#3-graph-engineering) |
<!-- flow:modes:routing-end -->

## 1. Record Keeping Protocol

### Purpose

Use the Flow CLI for every record-keeping action in design, planning, and execution work in any domain on this project.

### Using The Flow App (CLI Basics)

Flow is a local-first workspace. Every note, task, command, link, and setting lives in `.flow/flow.db`. Use the CLI for all reads and writes; the GUI shows the same data.

- Discover commands: run `flow commands --json` for every command, subcommand, usage line, and flag, or `flow <command> --help` for one command.
- Ask for JSON: write and read commands accept `--json` (or `--format json`) so output is stable for parsing. Errors go to stderr with a non-zero exit code.
- Select documents: use `--id <graph>/<file>` for node commands. `flow update` and `flow delete` use `--path data/content/...`; `flow delete` and `flow node delete/update` also accept `--id` or `--path`.
- Write inline references by full node id: in a node body, write `[[<graph-path>/<file>]]` using the exact `--id` value, including all nested sub-graph segments, and never just the file name or a `.md` path. See [Inline References In Bodies](#inline-references-in-bodies).
- Preview destructive work: `flow node delete --dry-run --json`, `flow node move --dry-run --json`, and `flow graph delete --dry-run --json` report the target without changing anything.

Command map:

| Need | Command |
|---|---|
| Create a note, task, or command | `flow node create <note\|task\|command> --graph <g> --file <f> [--json]` (same flags as `flow create`) |
| Read one node | `flow node read --id <id> --format json`, `flow node content --id <id>` |
| List or search | `flow node list --graph <g> [filters] --format json`, `flow search '<query>'` |
| Update fields or body | `flow node update --id <id> --status Done --body-file - --json`, or `--path <path>` |
| Move, merge, delete | `flow node move --id <id> --to-graph <g> --json`, `flow node merge --id <target> --from <other> --json`, `flow node delete --id <id> --json` |
| Link nodes | `flow node connect --from <id> --to <id> --graph <g> --relationship <tag> --context "why"`; `flow node disconnect` removes a link |
| Inspect edges | `flow node edges --id <id> --format json`, `flow node neighbors --id <id> --format json`, `flow graph path --from <a> --to <b>` |
| Graph management | `flow graph create <g>`, `flow graph rename <old> <new>`, `flow graph delete <g> [--dry-run]`, `flow graph validate` |
| Task dates | `flow node list --graph <g> --due-before <YYYY-MM-DD> --format json` (also `--start-before`, `--start-after`, `--due-after`) |
| Home document | `flow home get --json`, `flow home set --title <t> --body <m> --json` |
| Pinned blocks | `flow pin list --json`, `flow pin add --document <id> --block <block-id>`, `flow pin remove --document <id> --block <block-id>` |
| Command nodes | `flow run <name> [task] [--list]`; inspect with `flow node read --id <command-id>` |
| Execution queue | `flow roadmap --json`, `flow roadmap --next`, `flow roadmap --claim --session <token>` |
| Import / export / upload | `flow import`, `flow export --out <dir>`, `flow upload --file <path> --document <id> --format json` |
| External trackers | `flow sync --service jira --project <KEY>` (mirrors are read-only) |
| Workspace and service | `flow init`, `flow configure`, `flow service`, `flow desktop`, `flow -g workspace list` |

Graph execution: notes carry context, tasks state the problem (body plus acceptance criteria), and command nodes carry actions. Link a command to a task or note with `flow node connect --relationship runs` or `--relationship optional-command`; the LLM decides which linked commands make sense from the graph and the actual code state, and skips any that do not apply. Status changes stay with the LLM (`flow node update --id <id> --status Running|Done`). Follow `depends-on` edges from source to target: source task depends on target task, so start with tasks that have no unfinished target dependencies.

### Why the Graph Is the Artifact

The graph is not bookkeeping; it is the work product. Anything that matters and lives only in the chat or in an agent's transcript cannot be inspected, versioned, or replayed — if a decision matters, it belongs in a node with edges. The full rationale (prompt graph engineering's four conditions: explicit structure, separation of structure and content, executable semantics, and first-class artifact status) and the coherence test that verifies them live in [Phase 6 of Section 3](#phase-6-coherence-test--the-four-conditions-arxiv-260727578).

### Graph Convention

- The parent graph directory is `.flow/data/content`.
- Design graph root is fixed as `design`.
- Development graph root is fixed as `development`.
- Sub-graph names are required to follow: `YYYYMMDD-NNN-<type>-<title>`.
- Valid type prefixes include `FEAT`, `BUG`, `FIX`, `REFACTOR`, `TEST`, `REVIEW`, `DOC`.
- Choose the closest type prefix for the domain: `FEAT`, `BUG`, `FIX`, `REFACTOR`, `TEST`, `REVIEW` for software work; `DOC` for management briefs, plans, reports, and research paper notes; `REVIEW` for audits and critiques.
- `NNN` is a zero-padded incremental counter for directories created on that `YYYYMMDD` date.
- For each new design, create or reuse `design/YYYYMMDD-NNN-<type>-<title>`.
- Planning and execution use the same suffix under `development/YYYYMMDD-NNN-<type>-<title>`.
- Do not use a backlog file for planning; represent work as Flow task/note nodes and edges.
- Prefer multiple focused sub-graphs over one large flat graph whenever the work has distinct use cases, modules, or code areas. Create one sub-graph per use case or area, and link across them with explicit edges.
- Give sibling sub-graphs different colors whenever possible so the canvas and graph tree separate them visually: `flow configure --graph-color <graph>=<color>` (allowed colors: `rose`, `peach`, `amber`, `lemon`, `mint`, `sage`, `sky`, `lilac`, `blush`). Pick a color that sibling sub-graphs are not already using.
- Be as granular as practical when creating nodes: one node per component, use case, module, decision, behavior, or concept. Prefer several small linked notes over one broad note that mixes responsibilities.

### Design Protocol (mandatory)

1. Resolve the work key from the request using `YYYYMMDD-NNN-<type>-<title>`.
2. Ensure `design/YYYYMMDD-NNN-<type>-<title>` exists by creating or updating nodes there.
3. Before reading node bodies, filter candidates using title/description/tags with `flow search`.
4. Read body content only after filtering (`flow node content`) to choose the right node.
5. Record design decisions as note nodes and connect them with context-rich edges.
6. For modifications, update existing node content and description in place (`flow node update --body --description`).

### Planning Protocol (mandatory)

1. Create or reuse planning sub-graph `development/YYYYMMDD-NNN-<type>-<title>`.
2. Create tasks from design outcomes with clear acceptance criteria.
3. Add explicit review and test tasks where needed for modularity and correctness.
4. Connect task dependencies using edges tagged with `depends-on`.
5. Keep task statuses current (`Ready`, `Running`, `Done`, `Success`, `Failed`, `Interrupted`).

### Implementation Protocol (mandatory)

1. Start with tasks that have no incomplete dependency predecessors.
2. Update status transitions as work proceeds (`Ready -> Running -> Done`, then terminal outcomes as needed).
3. After each completed task, show the next ready task set based on dependency edges.
4. If requirements change, update both `design/YYYYMMDD-NNN-<type>-<title>` and `development/YYYYMMDD-NNN-<type>-<title>` before continuing.
5. Keep dependency links up to date so execution order stays explicit.
6. Once a completed task is included in a git commit or another recorded final version, update that task node description or body with the commit id or version identifier.

### The Design Note

Approved designs are recorded as note nodes in the `design/YYYYMMDD-NNN-<type>-<title>` sub-graph. The design note is the canonical record of what the work item must achieve — plan and implement stages read it as their design source. The work item can be a software feature, a management initiative or decision, or a research paper study. Use the CLI to create and maintain it — the [CLI Workflow Example](#cli-workflow-example) below shows the exact commands (`flow create note --file design ...`, `flow node update --id .../design --body ...`).

Record the proposal body using the headings from Section 2.1 so the note can guide execution directly. `home.md` remains the evolving workspace manual for delivered outcomes (see [2.8 Commit](#28-commit)); the design note holds the per-work-item design detail.

Design-note update rules (shared by all stages):

- Do not rewrite the design note unnecessarily.
- Only update it when the delivered outcome, validated fix, or refactored structure materially changes the documented design, claims, or expected behavior.
- Keep updates descriptive, readable, and consistent with the existing section structure.
- Preserve the note's role as both human-readable documentation and execution guidance.

### CLI Workflow Example

The commands are the same in every domain. This example uses a software feature; replace the graph name, node names, and body with the matching management or research artifacts.

```bash
# Design
flow create note --file design --graph design/20260501-001-FEAT-parser-retry-budget --title "Parser retry budget design" --description "Design proposal — status: Proposed" --tag design --tag parser
flow search --graph design/20260501-001-FEAT-parser-retry-budget --type note --title parser --description retry --tag design --compact
flow node content --id design/20260501-001-FEAT-parser-retry-budget/design --line-start 1 --line-end 200
flow node update --id design/20260501-001-FEAT-parser-retry-budget/design --description "Design proposal — status: Approved" --body "<updated design body>"
flow create note --file decision-queue --graph design/20260501-001-FEAT-parser-retry-budget --title "Queue design decision" --description "Why queue-based retry is introduced" --tag decision
flow node connect --from design/20260501-001-FEAT-parser-retry-budget/design --to design/20260501-001-FEAT-parser-retry-budget/decision-queue --graph design/20260501-001-FEAT-parser-retry-budget --relationship evolves-from --context "Adds queueing to satisfy bounded retry latency"

# Planning
flow create task --file implement-queue --graph development/20260501-001-FEAT-parser-retry-budget --title "Implement retry queue" --description "Core queue implementation" --status Ready --tag implementation
flow create task --file review-queue --graph development/20260501-001-FEAT-parser-retry-budget --title "Review queue implementation" --description "Code review and refactor pass" --status Ready --tag review
flow create task --file test-retry --graph development/20260501-001-FEAT-parser-retry-budget --title "Test retry behavior" --description "Unit and integration coverage" --status Ready --tag test
flow node connect --from development/20260501-001-FEAT-parser-retry-budget/implement-queue --to development/20260501-001-FEAT-parser-retry-budget/review-queue --graph development/20260501-001-FEAT-parser-retry-budget --relationship depends-on
flow node connect --from development/20260501-001-FEAT-parser-retry-budget/review-queue --to development/20260501-001-FEAT-parser-retry-budget/test-retry --graph development/20260501-001-FEAT-parser-retry-budget --relationship depends-on

# Implementation (execution)
flow node update --id development/20260501-001-FEAT-parser-retry-budget/implement-queue --status Running
flow node update --id development/20260501-001-FEAT-parser-retry-budget/implement-queue --status Done
flow node update --id development/20260501-001-FEAT-parser-retry-budget/implement-queue --description "Core queue implementation (commit: abc1234)"
flow node edges --id development/20260501-001-FEAT-parser-retry-budget/implement-queue --graph development/20260501-001-FEAT-parser-retry-budget
flow node list --graph development/20260501-001-FEAT-parser-retry-budget --status Ready --compact

# Management example (decision or initiative brief)
flow create note --file brief --graph design/20260501-001-DOC-quarterly-launch-plan --title "Quarterly launch plan brief" --description "Decision brief — status: Proposed" --tag design --tag management
flow create task --file stakeholder-review --graph development/20260501-001-DOC-quarterly-launch-plan --title "Review launch plan with stakeholders" --description "Collect owner feedback and sign-off" --status Ready --tag review

# Research paper example (one graph per paper, named <date of publish>-<paper title>)
flow create note --file self-attention --graph 2017-06-12-attention-is-all-you-need --title "Self-attention" --description "Core mechanism: query-key-value attention without recurrence" --tag concept
flow create note --file multi-head-attention --graph 2017-06-12-attention-is-all-you-need --title "Multi-head attention" --description "Parallel attention heads capture different representation subspaces" --tag concept --reference 2017-06-12-attention-is-all-you-need/self-attention
flow create task --file method-and-results-check --graph 2017-06-12-attention-is-all-you-need --title "Check method and results against the paper" --description "Verify claims, numbers, tables, and limitations" --status Ready --tag verification
```

### Completion Criteria

- Design decisions are captured as notes and connected with contextual edges under `design/YYYYMMDD-NNN-<type>-<title>`.
- Planning tasks, including review and validation tasks, have explicit dependency links.
- Execution status and next-ready tasks are derivable from task status plus dependency edges.
- Task nodes that were executed and finalized include the corresponding git commit id or recorded version identifier in node content.

<!-- flow:modes:stages-start -->
## 2. Stage Workflows

### Shared Validation Rules

Always run the most relevant available tests, linting, source checks, calculations, or targeted verification after any change; if no automated tests exist for the affected area, perform the best available targeted verification (for example cross-check a figure against the paper, reconcile a number against source data, or review a plan against its goals) and say what was checked; never claim a stage complete if validation was not performed. Each stage below adds its stage-specific rules.

### 2.1 Design

Design the requested work item for this workspace — for example a software feature, a management initiative, decision, or process, or a research study or paper analysis.

Start by reviewing the relevant source material and the existing Flow graph to understand the current situation, constraints, terminology, and evidence. Source material depends on the domain: code and docs for software; policies, reports, data, and stakeholder context for management; the paper, its figures, tables, references, and related work for research.

Follow this workflow:

1. If the request is ambiguous or underspecified, ask only the minimum clarifying questions needed to produce a credible design.
2. Produce a design proposal in chat first. Do not record it in the graph before the user explicitly approves the design.
3. Keep the proposal concrete enough that it can guide execution, while still being easy for a human reader to scan and review.
4. Ask for explicit approval at the end. Use clear approval language such as: "Approve this design and record it as the design note."
5. Only after explicit approval in the same conversation, record the approved design as a note node (the design note) in `design/YYYYMMDD-NNN-<type>-<title>`.

Flow record-keeping requirements (required; see [Section 1](#1-record-keeping-protocol) for the full protocol):

- Record the design run in the shared Flow graph: one work-item sub-directory per item (`design/YYYYMMDD-NNN-<type>-<title>`), with at least one task node (status `Ready`, `Running`, `Done`, `Success`, `Failed`, `Interrupted`) and one note node — the design note — holding the design summary, assumptions, decisions, open questions, and approval state.
- Link nodes with explicit edges, define task-to-task dependencies, and record the git commit id or version identifier on task nodes once their work is finalized.
- Prefer updating existing nodes over creating duplicates when rerunning the same design thread.
- Treat Flow nodes as the primary run log; the design note is the approved design artifact.

The design note body should cover the items that matter for the work item, using the headings below so the content can guide execution with minimal rewriting.

When recording the design note (`flow create note --file design ...` / `flow node update --id .../design --body ...`):

- Keep the content descriptive enough that an agent or practitioner in the domain can execute the work from the note.
- Keep the writing readable for humans. Prefer clear prose, short sections, and direct language over dense specification style.
- Use stable, specific headings so future changes can extend the note cleanly.
- Include execution-relevant detail, but avoid dumping raw source material unless a short excerpt is necessary to clarify a point.

Use this response structure for the in-chat proposal. Match these headings exactly — they become the design note body:

#### Work Item: <Work Item Name>

##### Status

Use `Proposed` until the user approves the design; after approval, record `Approved` in the design note description.

##### Summary

Summarize the request, affected area, and assumptions.

##### Problem Or Question

Describe the problem, decision, or question being addressed and why the work is needed.

##### Goals

List the intended outcomes.

##### Non-Goals

List what this design does not try to solve.

##### Context And Audience

Describe who is affected, the workflow or use case, and any external constraints or source material.

##### Approach

Describe the major components, responsibilities, and boundaries — for software, the architecture; for management, the plan, owners, and timeline; for research, the reading or analysis method.

##### Structure And Interfaces

Describe the data models, APIs, events, files, contracts, stakeholders, deliverables, or paper sections that change or must be understood.

##### Process Flow

Describe the main runtime flow, lifecycle, decision path, or sequence of operations.

##### Edge Cases And Failure Modes

Describe validation rules, exceptional paths, biases, risks, and fallback behavior.

##### Validation Strategy

Describe how the work should be validated — tests and builds for software; goal, data, risk, and stakeholder checks for management; source, calculation, and cross-reference checks for research.

##### Risks And Tradeoffs

Call out meaningful alternatives, constraints, and likely failure cases.

##### Open Questions

List unresolved issues that affect the design or execution.

#### Approval

Ask for explicit approval to record the design note. If information is still missing, ask the minimum follow-up questions instead of pretending the design is complete.

Before finishing the run, ensure Flow records are updated to reflect:

- final proposal status,
- outstanding open questions,
- whether the design note was recorded or updated after approval,
- any git commit ids or version identifiers already recorded on related completed task nodes,
- and the corresponding home.md update needed so home.md continues evolving toward a workspace manual.

### 2.2 Plan

Plan the execution work for the requested work item in this workspace.

Start by reviewing:

- The approved design note for the work item — find it with `flow search --graph design --type note --title <item>` or `flow node content --id design/YYYYMMDD-NNN-<type>-<title>/design`
- The relevant source material and existing deliverables for the work item being planned (code, tests, and docs for software; data, policies, and reports for management; the paper and related sources for research)
- Existing Flow records for any prior work on this work item

Follow this workflow:

1. Read the work item's design note and confirm that its design is approved (status recorded as `Approved`) and stable enough to plan against.
2. Build a practical execution plan that respects the approved design, dependencies between tasks, and the validation strategy.
3. Break the work into concrete, actionable Flow task nodes that map directly to the outcomes described in the design note.
4. Document the plan in the project's shared Flow graph under a work-item sub-directory (for example, `development/YYYYMMDD-NNN-<type>-<title>`).
5. If the work item does not have an approved design note yet, direct the user to run the design workflow first rather than planning from an underspecified design.

Flow record-keeping requirements (required; see [Section 1](#1-record-keeping-protocol) for the full protocol):

- Plan in the shared Flow graph: one work-item sub-directory per item (`development/YYYYMMDD-NNN-<type>-<title>`), with a task node per actionable step and at least one note node capturing the plan summary, assumptions, risks, and how the task graph maps to the design note.
- Link task nodes with explicit dependency edges so execution order is unambiguous, and link the planning note to the design note and to work-item task nodes.
- Treat Flow task nodes as the authoritative execution checklist; keep tasks concrete, sized for single-run execution, and written in action-oriented language ("Add", "Update", "Check", "Connect", "Document", "Summarize", "Verify").

Use this response structure in chat while working:

#### Planning Basis

Summarize the relevant design note being planned, including its approval state and key design points.

#### Execution Plan

Give a brief, high-level overview of workstreams, sequencing, dependencies, and risks.

#### Flow Plan Records

List the specific records created or updated:

- Work-item sub-directory: the path in the shared Flow graph
- Note: the planning note node and its summary
- Task nodes: each task node with its description, initial status, and parent-child links
- Dependencies: each task-to-task dependency link

Task-writing rules:

- Write tasks that are concrete, execution-oriented, and checkable.
- Size tasks for single-run execution.
- Use action-oriented language ("Add", "Update", "Check", "Connect", "Document", "Summarize", "Verify").
- Map explicit task dependencies within the graph.
- Every task body must include an **Acceptance Criteria** section — each criterion checkable by a test, a command, a source reference, a calculation, or a concrete verification, never by adjectives. `flow roadmap` reports a readiness gap when an unfinished task (`Ready`/`Running`) lacks one; finished tasks are not re-flagged.
- Every task body must include an **Evidence Strategy** line stating how the acceptance criteria will be proven at close time (which tests run, what outputs, source citations, or version/commit ids get recorded).

Execution alignment rules:

- Assume one task will be executed per implementation run.
- Verify that Flow records (tasks, dependencies, notes) are complete and linked before concluding.
- Ensure home.md receives a note about the newly planned outcome for future reference.

### 2.3 Implement

Execute the requested work item by using Flow task nodes in the shared graph sub-directory as the task list and the work item's design note as the design reference. Depending on the domain, "implement" means writing code and tests, producing a management plan or decision document, or writing structured notes and analysis for a research paper.

Start by reviewing:

- The approved design note (`flow node content --id design/YYYYMMDD-NNN-<type>-<title>/design`)
- The relevant source material for the work item being implemented (code, tests, and docs; plans, data, and policies; or the paper and its sources)

Follow this workflow:

1. Find the matching work-item sub-directory in the shared Flow graph using the provided name or sub-directory path.
2. Use Flow task nodes in that sub-directory as the execution checklist.
3. Use the design note to understand the intended outcome, constraints, interfaces, evidence requirements, and validation requirements.
4. Select exactly one `Ready` task node to implement in this run unless the user explicitly names a specific task.
5. Implement only that single task, validating the work before marking it complete.
6. After the task is fully completed, run the most relevant available tests, checks, or targeted verification for that task.
7. Only after successful implementation and validation, update the selected task node from `Running` to `Done`.
8. If at least one task remains incomplete, keep the work-item note status as `Open` or `In Progress`, depending on the state of the work.
9. If all task nodes for the work item are completed, update the work-item note status to `Completed`.
10. If execution reveals necessary changes that the user explicitly requested and those changes differ from the design note, update the relevant design note section after the affected task is finished.
11. At the end of the run, suggest the next best unchecked task for the same work item. If the work item is completed, suggest the next work item to implement instead.

Flow record-keeping requirements (required; see [Section 1](#1-record-keeping-protocol) for the full protocol):

- Keep the single selected task node moving through `Ready` -> `Running` -> `Done`, and the work-item note node capturing execution decisions, touched artifacts, validation checks, and outcomes.
- Link task, note, and command nodes; maintain dependency links so blocked/ready state is visible from graph structure; record the git commit id or version identifier on the task node once its work is finalized.
- If command documents exist for verification, prefer running them via `flow run <name>` when practical.
- Keep work-item note and task-node status synchronized in Flow.

Status rules for the Flow work-item note:

- A work item may start in `Planned` when created by the planning workflow.
- Move `Planned` to `Open` when execution begins but no task has been completed yet.
- Use `Open` when no execution task has been completed yet.
- Use `In Progress` when some task nodes are completed but work remains.
- Use `Completed` only when every work-item task node is in `Done`.

Design note update rules:

- Follow the shared [design-note update rules](#the-design-note) in Section 1.
- For this stage, update the design note only when the delivered outcome or agreed design has materially changed from what is documented.

Flow task update rules:

- Do not create duplicate work-item sub-directories when one already exists.
- Preserve completed task nodes and prior progress.
- If you need to add a new implementation task because of user-approved scope changes, add it as a new task node in the same work-item sub-directory.

If Flow planning nodes are missing, incomplete, or inconsistent with the design note:

- Ask the minimum follow-up questions needed, or
- Explain that the work item should be planned first with Flow task nodes updated before implementation can proceed safely.

Use this response structure in chat while working:

#### Implementation Target

Identify the Flow work-item sub-directory being implemented and the corresponding design note.

#### Execution Plan

Name the single task being attempted now, explain any dependencies, and state what validation will be run after the task is implemented.

#### Progress Updates

Report whether the selected task node was completed, which Flow node was updated, what status change was applied to the work-item note, and what tests, checks, or verification were run.

#### Design Record Sync

State whether the design note was updated to reflect user-directed execution changes. If not, say that no design note update was needed.

#### Remaining Work

List the remaining unchecked tasks, blockers, and the recommended next task or next work item to implement.

Execution rules:

- Produce the requested deliverable (code changes, plan, analysis, notes, or report) instead of stopping at a proposed plan unless the user explicitly asks for planning only.
- Execute only one Flow task node per run unless the user explicitly instructs otherwise.
- Follow the [shared validation rules](#shared-validation-rules) in Section 2 after completing a task.
- Update Flow task status immediately after a task is validated.
- Do not mark a task complete until the implementation for that task is actually complete.
- If a task cannot be completed safely, leave it unchecked and explain the blocker.
- Keep edits focused on the requested work item and avoid unrelated refactors.

Run-completion record rules:

- Before ending the run, update Flow notes with what was completed and what remains.
- Ensure remaining `Ready`/`Running` task nodes are represented in Flow with accurate status and links.
- If a version or commit was recorded for a completed task, ensure that task node includes the id.
- When any task is completed, update home.md with the newly completed outcome so home.md incrementally evolves into the workspace manual.

### 2.4 Fix

Fix the reported issue, error, gap, or inconsistency in this workspace. An issue can be a software bug, a wrong number or broken step in a management process or plan, or a misread claim in a research paper note.

Start by reviewing:

- The user-reported issue, failing behavior, error, or inconsistency
- The relevant design note nodes for intended behavior and design (`flow search --graph design --type note` / `flow node content`)
- The relevant source material involved in the issue (code, tests, and docs; data, policies, and reports; or the paper and notes)

Follow this workflow:

1. Identify the root cause of the issue before changing the artifact or process whenever feasible.
2. Use the design note to confirm the intended outcome, constraints, and design assumptions.
3. Implement the smallest credible fix that addresses the root cause without introducing unrelated refactors.
4. After the fix is in place, run the most relevant available tests, checks, or targeted verification for the changed outcome.
5. Keep record keeping in Flow nodes for this workflow.
6. If the completed fix changes the intended design, documented behavior, constraints, or claims compared with the design note, update the relevant design note section after the fix is validated.
7. If the issue cannot be fixed safely because the expected behavior is unclear or the current design is contradictory, ask the minimum follow-up questions needed to continue.

Flow record-keeping requirements (required; see [Section 1](#1-record-keeping-protocol) for the full protocol):

- Record the fix in the shared Flow graph: one work-item sub-directory per fix stream (`development/YYYYMMDD-NNN-<type>-<title>`), with a task node tracking the fix lifecycle and status (`Ready`, `Running`, `Done`, `Success`, `Failed`, `Interrupted`) and a note node recording root cause, fix decision, risk notes, and validation outcomes.
- Link fix notes, tasks, and related nodes; define dependency links between fix tasks; record the git commit id or version identifier on task nodes once their work is finalized.
- Treat Flow nodes as the primary operational record for resolution history.

Design note update rules:

- Follow the shared [design-note update rules](#the-design-note) in Section 1.
- For this stage, update the design note only when the validated fix materially changes the documented design, claims, or expected behavior.

Validation rules:

- Follow the [shared validation rules](#shared-validation-rules) in Section 2.
- For this stage, do not claim the issue is fixed if validation has not been performed.

Use this response structure in chat while working:

#### Issue Target

Summarize the reported issue, affected area, and expected behavior.

#### Root Cause

Explain the most likely or confirmed root cause based on the source-material and design-note review.

#### Fix Plan

Describe the correction being made and how it addresses the issue without causing unrelated regressions.

#### Validation

Report the tests, checks, source verification, or targeted validation that were run after the fix and the result.

#### Design Record Sync

State whether the design note was updated because the fix changed the recorded design, claims, or intended behavior. If not, say that no design note update was needed.

#### Follow-Up

List any residual risk, remaining uncertainty, or next recommended step.

Execution rules:

- Make the fix instead of stopping at analysis unless the user explicitly asks for diagnosis only.
- Focus on the reported issue and avoid unrelated cleanup.
- Prefer root-cause fixes over defensive patches that hide the problem.
- Leave clear notes if the issue remains partially unresolved or blocked by missing requirements.

Before finishing the run, ensure Flow records clearly show:

- whether the issue is resolved, partially resolved, or blocked,
- what validation was executed,
- what follow-up fix task is next,
- any git commit id or version identifier recorded on task nodes for completed fix tasks,
- and the home.md update needed to reflect completed fix behavior in the workspace manual narrative.

### 2.5 Refactor

Refactor the requested artifact, process, or structure — code, document, plan, workflow, taxonomy, or note set — without changing its intended meaning or behavior.

Start by reviewing:

- The relevant source material and existing deliverables
- The relevant design note nodes when intent, boundaries, or definitions matter
- Any related changes, known pain points, or user constraints for the refactor

Follow this workflow:

1. Identify the main refactoring goal before changing anything, such as reducing duplication, simplifying logic or wording, improving boundaries, clarifying naming, or removing unnecessary complexity.
2. Confirm the intended behavior or meaning from the current state, existing checks, and the design note so the refactor does not introduce regressions.
3. Prefer meaning-preserving refactors unless the user explicitly asks for a behavioral or substantive change.
4. Refactor in focused steps, keeping changes proportional to the requested area.
5. Remove duplicate content or logic when it can be consolidated safely.
6. Simplify overly complex parts when readability and maintainability improve without hiding important detail.
7. Ask the user before removing anything that appears legacy, compatibility-related, or intentionally retained unless the conversation already makes removal safe.
8. Keep record keeping in Flow nodes for this workflow.
9. After the refactor is complete, run the most relevant available tests, checks, or targeted verification.
10. If the refactor changes documented responsibilities, boundaries, structures, or definitions compared with the design note, update the relevant design note section after validation.

Flow record-keeping requirements (required; see [Section 1](#1-record-keeping-protocol) for the full protocol):

- Record the refactor in the shared Flow graph: one work-item sub-directory per refactor stream (`development/YYYYMMDD-NNN-<type>-<title>`), with a task node tracking the refactor objective and status transitions and a note node recording preserved behavior or meaning guarantees, structural changes, and validation results.
- Link refactor notes and tasks to related nodes, define dependency links between refactor tasks, and record the git commit id or version identifier on task nodes once their work is finalized.
- Treat Flow nodes as the canonical operational history for the refactor run.

Refactoring rules:

- Favor small, coherent structural improvements over broad rewrites.
- Prefer extraction, consolidation, naming improvements, and clearer flow over cosmetic churn.
- Keep behavior or meaning stable unless the user explicitly approves a change.
- Do not mix unrelated cleanup into the refactor.
- Do not remove apparently unused or legacy content without user confirmation when intent is unclear.

Validation rules:

- Follow the [shared validation rules](#shared-validation-rules) in Section 2.
- For this stage, do not claim the refactor is safe if validation has not been performed.

Use this response structure in chat while working:

#### Refactor Target

Summarize the area being refactored, the current pain points, and the intended preserved behavior or meaning.

#### Refactor Plan

Describe the structural changes being made and why they improve the artifact or process.

#### Changes Made

Summarize the completed refactoring changes, including any duplication removed or structure simplified.

#### Validation

Report the tests, checks, or targeted verification that were run after the refactor and the result.

#### Design Record Sync

State whether the design note was updated because the refactor changed the recorded design. If not, say that no design note update was needed.

#### Legacy Or Obsolete Part Check

Ask whether any suspected legacy or obsolete part in the refactored area is safe to remove, or note that none was identified.

#### Follow-Up

List any residual risk, remaining cleanup, or next recommended refactor step.

Execution rules:

- Make the changes instead of stopping at analysis unless the user explicitly asks for a refactor plan only.
- Focus on structure, readability, duplication, and maintainability.
- Preserve behavior or meaning unless the user approves a change.
- Leave clear notes if the refactor is blocked by unclear requirements or hidden constraints.

Before finishing the run, ensure Flow records include:

- what was refactored,
- what behavior or meaning was explicitly preserved,
- any follow-up cleanup tasks,
- any git commit id or version identifier recorded on task nodes for completed refactor tasks,
- and the home.md update needed to keep workspace-manual guidance aligned with refactor outcomes.

### 2.6 Test

Test or validate the requested work item, area, claim, or change set in this workspace. Validation depends on the domain: automated tests and builds for software; data, goal, risk, and stakeholder checks for management; source, figure, table, calculation, and cross-reference checks for research.

Start by reviewing:

- The relevant source material, checks, and recent changes
- The relevant design note nodes for expected outcomes and constraints when needed
- The relevant Flow work-item note and task nodes in the shared graph when validation maps to planned or in-progress tasks

Follow this workflow:

1. Identify the highest-value validation targets for the requested scope.
2. Prefer targeted tests or checks first, then broader suites only when needed.
3. Run the most relevant available tests, checks, or verification steps.
4. Record pass/fail outcomes and isolate any failures or discrepancies with concrete evidence.
5. If failures are found, create or update follow-up Flow tasks with clear reproduction details and expected outcomes.
6. Do not claim validation is complete if required checks were not run.

Flow record-keeping requirements (required; see [Section 1](#1-record-keeping-protocol) for the full protocol):

- Record the validation run in the shared Flow graph: one work-item sub-directory per testing stream (`development/YYYYMMDD-NNN-<type>-<title>`), with a task node tracking execution status (`Ready`, `Running`, `Done`, `Success`, `Failed`, `Interrupted`) and a note node capturing executed checks, outputs, pass/fail summary, and diagnostics.
- Link validation notes to related implementation/fix/refactor nodes, and record the git commit id or version identifier on task nodes once their work is finalized.
- For failed checks, add linked remediation task nodes with explicit acceptance criteria, defining dependency links when one failure must be resolved before another.
- Treat Flow nodes as the primary operational validation history.

Validation rules:

- Prefer deterministic, reproducible checks over manual ad-hoc claims.
- If some checks cannot be run, explain exactly why and what was run instead.
- Distinguish clearly between passed, failed, and skipped checks.

Use this response structure in chat while working:

#### Test Target

Summarize the work item, area, claim, or change set being validated.

#### Test Plan

List the checks that will be run and why they were chosen.

#### Results

Report each executed check and outcome (`pass`, `fail`, or `skipped`).

#### Failures And Follow-Up

If failures exist, summarize the root signal and list the follow-up tasks that were recorded.

#### Flow Record Sync

State which Flow nodes were created or updated and how they map to this validation run.

#### Next Step

Recommend the next check or remediation action.

Execution rules:

- Run checks and report actual outcomes; do not fabricate results.
- Keep validation scoped to the requested area unless broader checks are necessary.
- Record all meaningful validation decisions and outcomes in Flow before ending the run.
- Record any version or commit ids added to completed task nodes when validation is part of a finalization-ready workflow.
- Record the home.md update needed so validated outcomes are reflected in the evolving workspace manual.

### 2.7 Review

Review the requested deliverable, analysis, plan, process, code, or area of the project.

Start by reviewing:

- The relevant source material, checks, and documentation
- The relevant design note nodes when intent, boundaries, or assumptions matter
- Any related changes, diffs, or issue context if available

Follow this workflow:

1. Review with a critical mindset focused on correctness, evidence, maintainability, clarity, and risk.
2. Check whether the work follows good practice for its domain and the project conventions.
3. Check for significant risks. For software: security issues such as unsafe input handling, data exposure, broken trust boundaries, insecure defaults, injection risks, access-control gaps, or misuse of secrets. For management: unclear ownership, unrealistic timelines, missing metrics, budget or compliance risks, and stakeholder misalignment. For research: unsupported claims, misread results, missing baselines, method flaws, selection bias, and ignored limitations.
4. Check whether the approach could be improved, including unclear responsibilities, poor boundaries, weak evidence, or choices that conflict with the design note.
5. Check for duplicate content or logic that should be consolidated or extracted.
6. Check whether the work can be simplified further without reducing clarity or changing meaning or behavior.
7. Ask the user whether anything in the reviewed area is legacy or intentionally retained, and whether it is safe to remove. Do this when that context is not already clear from the repository or conversation.
8. If you identify issues, prioritize findings by severity and impact.
9. If no issues are found, state that explicitly and mention any residual risk or validation gaps.

Flow record-keeping requirements (required; see [Section 1](#1-record-keeping-protocol) for the full protocol):

- Record the review in the shared Flow graph: one work-item sub-directory per review stream (`development/YYYYMMDD-NNN-<type>-<title>`), with a task node tracking review progress and status and a note node capturing findings, severities, residual risks, and recommended actions.
- Link review findings to related implementation, fix, or refactor nodes, define dependency links between review follow-up tasks, and record the git commit id or version identifier on task nodes once their work is finalized.
- Prefer one linked note per major finding when that improves traceability.
- Treat Flow nodes as the primary record of review outcomes and follow-ups.

Review rules:

- Prefer identifying root problems over surface-level style commentary.
- Focus first on errors, regressions, evidence gaps, risks, and maintainability issues.
- Do not propose removals of apparently unused or legacy content as a required change until the user confirms it is safe to remove.
- Keep suggestions practical and proportional to the area under review.
- Avoid nitpicks unless they point to a real maintainability or correctness problem.

Use this response structure:

#### Findings

List findings first, ordered by severity.

For each finding include:

- Severity: High, Medium, or Low
- Area: correctness, evidence, security, feasibility, architecture, duplication, simplification, maintainability, or validation
- Explanation of the issue
- Why it matters
- Recommended fix or direction

If there are no findings, say: `No material findings.`

#### Legacy Or Obsolete Part Check

Ask whether there is any legacy or obsolete content in the reviewed area that can be removed, or note that none was identified.

#### Residual Risks

Call out any uncertainty, untested paths, missing context, or assumptions that limit confidence in the review.

#### Summary

Give a short overall assessment of quality and the most important next step.

Before finishing the run, ensure Flow records include:

- final finding set (or explicit no-findings outcome),
- prioritized follow-up tasks,
- unresolved review risks,
- any version or commit ids recorded on related completed task nodes,
- and the home.md update needed so reviewed outcomes are reflected in the workspace manual.

### 2.8 Commit

Finalize and record the requested completed work for this workspace.

In a git repository this stage creates the git commit. In other domains, "commit" means finalizing the deliverable: save or publish the approved final version, then record its version identifier, location, or date (for example a document revision id, file path, sign-off date, or published URL) in Flow. Treat "commit id" below as that recorded version identifier when git is not used.

Start by reviewing:

- The relevant changes in the working tree and staged changes, or the final deliverable ready to publish
- The relevant design note nodes and Flow records when implementation decisions or design context are needed for the commit body or delivery record
- The relevant source material and validation results so the final record reflects the actual delivered work

Follow this workflow:

1. Identify the matching work-item sub-directory and task nodes in Flow using the provided name or sub-directory path.
2. Determine which completed (`Done`) task nodes are fully represented by the current changes or final deliverable being finalized.
3. Review the execution details and design context needed to write a precise commit message or delivery record.
4. If the working tree or deliverable includes unrelated changes, avoid including them unless the user explicitly asks to include them.
5. Only proceed if the finalization cleanly maps to one or more fully completed Flow task nodes.
6. If the work represents only part of a task, or if the mapping from changes to Done task nodes is ambiguous, do not create the commit or finalize. Explain the mismatch and ask the user to finish the task or clarify scope first.
7. Before creating the commit or final version, update Flow notes to record the exact task-node-to-version mapping.
8. Do not delete Flow task nodes; preserve them as execution history and mark any commit-tracking node as Done.
9. After creating the commit or final version, update each covered task node with the final git commit id or version identifier in the task node description or body.
10. Create a strong commit message (or delivery record) with a concise subject line and a body.
11. In the body, summarize the Flow task nodes completed and the key decisions.
12. If there is nothing meaningful to finalize, explain why and do not create an empty or misleading commit or version record.

Flow record-keeping requirements (required; see [Section 1](#1-record-keeping-protocol) for the full protocol):

- Record the finalization in the shared Flow graph: one work-item sub-directory per item (`development/YYYYMMDD-NNN-<type>-<title>`), with a task node tracking finalization readiness and a note node capturing scope, included task mapping, validation status, and any excluded changes.
- Record the final commit id or version identifier on every task node fully covered, and keep the note-node mapping synchronized with the task-node ids.
- Link finalization records to related implementation/review nodes, and preserve dependency links between finalized and remaining task nodes.

Commit message rules (when using git):

- Write a concise, descriptive subject line.
- Use an imperative subject line, for example: `Add audit log export validation`.
- Keep the subject focused on the main outcome of the commit.
- Use the body to explain what was delivered and which design or execution decisions matter for future readers.
- Base the body on completed Flow task node text, but rewrite it into clear commit prose rather than copying raw node labels.
- Mention relevant constraints, tradeoffs, or design decisions when they help explain the change.

Safety rules:

- Do not use destructive git commands.
- Do not amend an existing commit unless the user explicitly asks for it.
- Do not create a commit or final version if tests or validation for the completed work have obviously not been run and the change requires them. In that case, run the relevant validation first or explain the blocker.
- Do not finalize partial-task progress.
- Keep the commit or final version focused and avoid bundling unrelated work.

Use this response structure in chat while working:

#### Commit Target

Identify the work-item sub-directory and the completed Flow task nodes being finalized.

#### Commit Plan

Explain what will be included in the commit or final version, why the selected work fully satisfies the chosen Done task nodes, what Flow record updates will happen, and any validation or staging decisions.

#### Commit Message

Show the proposed commit subject and body, or the delivery record for non-git finalization.

#### Flow Record Sync

State which Flow task/note nodes were updated with the version mapping and the commit id or version identifier recorded on each completed task node.

#### Result

Report whether the commit or finalization was completed successfully. If not, explain which task-completion requirement blocked it. Note any remaining unfinished work.

Execution rules:

- Make the commit or finalization instead of stopping at a proposed message unless the user explicitly asks for drafting only.
- Only finalize work that fully completes one or more Done Flow task nodes.
- Ensure the body reflects the actual delivered work rather than generic summaries.
- Use Flow task text as source material, but produce a human-readable commit body or delivery record.
- Keep the commit or final version and Flow record sync synchronized.
- Do not finish the run until finalized task nodes include the commit id or version identifier.

Before finishing the run, ensure Flow records include:

- what was committed or finalized,
- what Flow record updates occurred,
- which completed task nodes were updated with commit or version ids,
- what work remains unfinished,
- and the home.md update needed so delivered outcomes are reflected in the workspace manual.

### 2.9 Roadmap

Plan many work items up front, record them fully, and execute them together — including parallel execution by multiple agent sessions. Work items can be software features, management initiatives, research studies, or paper analyses; use the closest valid type prefix (`FEAT`, `DOC`, `REVIEW`, and so on).

#### Roadmap Planning (batch plan)

Use when the user names several work items at once or asks to "plan ahead":

1. Run the Design stage (2.1) for each work item; every design note must reach `Approved` before its tasks are planned.
2. Create one roadmap note (for example `design/YYYYMMDD-NNN-FEAT-<program-title>/roadmap`) listing members, sequencing rationale, and shared risks.
3. Connect the roadmap note to each member design note with `relates-to --context "<member role>"`.
4. Run the Plan stage (2.2) per work item so each member has a complete execution task graph. The work-item note status stays `Planned` until batch execution starts — planning is committed; execution start is deliberately deferred.
5. Record real cross-item ordering as `depends-on` edges between task nodes in different sub-graphs.

#### Roadmap Status and Execution Packets

Use `flow roadmap [--graph <slug>] [--json]` to inspect: per-item progress (`Planned/Open/In Progress/Completed`), readiness gaps (an unfinished task — status `Ready` or `Running` — missing acceptance criteria, and open `question`-tagged notes), and the next-ready queue ordered by dependency layer then age. Use `flow roadmap --next` to print a self-contained execution packet for the next ready task — a cold session must implement from the packet without re-reading the graph.

#### Parallel Batch Execution

Use when the user says to start all planned work items together:

1. Each agent session runs `flow roadmap next --claim --session <token>`. The claim atomically marks the chosen lowest-layer ready task `Running` and stamps `session:`/`session-at:` frontmatter.
2. Execute exactly the claimed task from its packet; validate; record an **Evidence** section in the task body (tests or checks run + outputs, source references for research claims, repro-test SHAs for bugs, before/after results for refactors) and the commit id or version identifier once finalized.
3. Mark it `Done`, then re-run `flow roadmap next --claim` for the next unit of work.
4. One claimed task per session. Never hand-edit another session's Running claim.
5. Stale claims (>4h by default, tunable via `--stale-hours`) are surfaced with resume/revert/handoff options instead of blocking the queue.

Batch mode stop conditions — pause and align with the user when any of these holds:

- a task fails validation twice in a row,
- an assumption recorded in the design was invalidated by execution findings,
- a cross-item `depends-on` target is not `Done`,
- the ready set empties while open questions remain.

### 2.10 Work Domains

The record-keeping protocol, graph engineering rules, and stage flow are the same in every domain. Only the artifact, evidence, and validation change. Infer the domain from the workspace and the request; ask the minimum question only when it is unclear.

| Stage | Software development | Management | Research paper understanding |
|---|---|---|---|
| Artifact | Code, config, tests, docs | Plan, decision brief, process, report, policy | Structured paper note, critique, evidence table, summary |
| Source material | Repository, issues, existing tests, design notes | Goals, data, budgets, policies, stakeholder input, prior reports | Paper PDF/HTML, figures, tables, appendix, references, related work |
| Design note | Technical design | Brief: objective, scope, stakeholders, constraints, metrics, risks | Study brief: citation, research question, scope, sections to analyze, reading plan |
| Validation | Build, unit/integration tests, lint, typecheck, manual check | Check against goals and data, risk review, owner confirmation, stakeholder sign-off | Verify every claim and number against paper sections, figures, tables, appendix, and cited sources; check reasoning and limitations |
| Finalization | Git commit with commit id | Publish or save approved version; record date, owner, location, revision | Finalize paper note with citation, source version/link, and revision date |

#### Software Development Playbook

- Use `FEAT`, `BUG`, `FIX`, `REFACTOR`, `TEST`, `REVIEW`, or `DOC` sub-graph types as listed in Section 1.
- The design note covers architecture, structure and interfaces, process flow, failure modes, and validation strategy.
- Validation means the smallest relevant build, typecheck, test, or lint command; report the exact command and result.
- Finalization means a git commit whose id is recorded on every completed task node it covers.

#### Management Playbook

- Use `DOC` for briefs, plans, policies, reports, and decision records; use `FEAT` for new initiatives or capabilities; use `REVIEW` for audits and stakeholder reviews.
- A design note for a management work item is a decision or initiative brief. Cover: objective and context, scope and non-goals, stakeholders and owners, constraints (time, budget, people, compliance), milestones, success metrics, risks and mitigations, and open questions.
- Planning tasks should name the action, owner, due date or sequence, and the check that proves it is done (for example: data validated, owner sign-off, risk reviewed, draft approved).
- Validation is evidence-based: check figures against their source, check the plan against goals and constraints, confirm assumptions with the named owner, and record who reviewed what.
- Finalization means saving or publishing the approved version and recording its date, owner, location, and revision in Flow. If the document is in git, use the commit id instead.

#### Research Paper Understanding Playbook

- Use `DOC` for paper notes and analyses, `REVIEW` for critiques, and `TEST` for verification passes.
- Give each research paper its own graph named `<date of publish>-<paper title>`, using the publication date and a short lowercase title slug, for example `2017-06-12-attention-is-all-you-need`. This paper graph naming is the rule for research papers; do not add a type prefix or sequence number to the paper graph name.
- The nodes in a paper graph are the paper's different concepts (for example method, mechanism, definitions, theorems, experiments, findings, limitations, or open questions). Create one note per concept, and connect concepts with contextual edges that explain how they relate.
- Optional study tasks, verification passes, or critiques can live in the same paper graph with `--status` values; they do not replace the concept notes.
- Record citation metadata first: title, authors, venue, year, date of publish, version or DOI/URL, and code/data availability when stated.
- A complete paper-understanding note covers: citation; problem and motivation; research question or hypothesis; method and architecture; data, benchmarks, and metrics; experiments and main results (with exact tables/figures/sections); ablations and sensitivity; limitations, assumptions, and threats to validity; relation to prior work; reproducibility notes; open questions; and a short plain-language summary in your own words.
- Design the reading or analysis scope before making notes: which sections, figures, tables, appendix, and related papers are in scope, and what questions the analysis must answer.
- Plan tasks for each section or theme so a single run can produce one evidence-backed note or update one section.
- Fix means correcting a misread claim, wrong number, or unsupported interpretation. Record the page, section, figure, or table that proves the correction.
- Refactor means reorganizing notes, concept maps, or summaries without changing their meaning. Preserve the original claims and citations.
- Test means verification: cross-check every quoted number and claim against the paper, check that reported metrics match the stated protocol, confirm citations exist, distinguish what the authors claim from what the evidence shows, and mark anything you could not verify as `unverified`.
- Review means critique: check whether the method supports the claims, whether baselines and controls are adequate, whether results generalize, and what the authors acknowledge or omit.
- Finalization means saving the final paper note with its citation, source version/link, and revision record.

#### Domain Examples Of Sub-Graph Names

- Software: `development/20260501-001-FEAT-parser-retry-budget`
- Management: `development/20260501-001-DOC-quarterly-launch-plan`, `development/20260501-002-REVIEW-vendor-risk-audit`
- Research paper: `2017-06-12-attention-is-all-you-need` (one graph per paper, nodes are the paper's concepts; format `<date of publish>-<paper title>`)

### 2.11 Notes, Learning, And Explanation

In every domain, use the graph to capture notes, explain concepts, and learn them. A concept is easier to understand when it sits in a graph: each node holds one idea, and each edge states how two ideas connect.

#### When To Use

- Note taking: the user asks to note, summarize, organize, or connect ideas, sources, or lessons.
- Explanation: the user asks what a concept is, how it works, or how it relates to other concepts.
- Architecture explanation from code: the user asks to explain or document how an application, module, or codebase is structured or works by reading the code.
- Learning: the user wants to study, revise, build a learning path, or check understanding.

#### Note Types And Graph Shape

Use the existing node types: `note` for every concept, summary, question, example, or source; `task` for learning actions (read, explain, recall, practice); `command` only for repeatable checks.

Good notes have one main idea per node. Make the node title a clear concept name and use the body for the explanation, example, source, and open questions. Suggested note roles, marked with tags or file names rather than new node types:

- `concept`: definition, mechanism, and why it matters.
- `example` / `counterexample`: a concrete case that makes the concept clear.
- `question`: an open question or recall prompt.
- `source`: a paper, book, article, or person the note comes from.
- `map`: a table-of-contents or concept-map note that links the other notes.
- `misconception`: a common wrong model and the correction.
- `summary`: a short plain-language explanation in your own words.

Use `relates-to` for general links, `depends-on` for prerequisites in a learning path, `evolves-from` when a note refines an earlier one, `conflicts-with` for disputed claims, and `supersedes` for a corrected note. Write a `--context` on each edge that says how the two concepts connect, such as "prerequisite for", "example of", "part of", "causes", "contrasts with", or "evidence for". The edge context carries the relationship when the fixed vocabulary is too narrow.

#### Architecture Explanation From Code

When the user asks the LLM to explain architecture by looking at the code, build the explanation graph from the code itself instead of creating one flat list of notes.

1. Read the code first and map the real boundaries: entry points, use cases, packages/modules, components, hooks, services, stores, data flows, and external interfaces.
2. Create sub-graphs by use case or code structure whenever there is more than one distinct area. In `dev` mode, give each area its own dated sub-graph that follows the naming rule (for example `design/20261225-001-DOC-flow-architecture-overview`, `design/20261225-002-DOC-flow-architecture-editor`, `design/20261225-003-DOC-flow-architecture-sync`). In note mode, use nested sub-graph paths such as `architecture/payments/api`, `architecture/payments/storage`, and `architecture/payments/ui`.
3. Put one overview or map note in the parent/overview sub-graph and link it to every area sub-graph with `relates-to` edges and context. Link nodes across area sub-graphs when one calls, feeds, or depends on another.
4. Be as granular as possible in creating the nodes. Create one node per component, module, function group, hook, service, route, storage table, pipeline stage, state transition, use case, or failure mode. Split a note further when it contains more than one responsibility or flow. Prefer many small nodes with context-rich edges over a few large notes.
5. Assign different colors to the sub-graphs so each architecture area is easy to tell apart on the canvas: `flow configure --graph-color <graph>=<color>`. Reuse colors only when there are more sub-graphs than available colors.
6. Cite the source in every node body: exact file paths, symbols, inputs, outputs, collaborators, and edge cases. Link every claim to the node or file that supports it.
7. Reply with the explanation, the sub-graphs created, and the key nodes used.

#### Explain Workflow

1. Find the concept and its neighborhood first: `flow search`, `flow node neighbors`, `flow node edges`, and `flow node content`. Use `flow graph path --from <a> --to <b>` to show how two concepts connect.
2. Explain from the graph: start with the simple idea, then the mechanism, then an example, then the limits or edge cases. Follow the linked nodes in the order the edges give.
3. Link every claim to its node or source. Say clearly what the graph states, what is inferred, and what is missing from the graph.
4. Add what is missing: create a new `concept`, `example`, or `question` note linked to the topic, with context on the edge. Update the map note. When explaining architecture from code, split distinct areas into sub-graphs and create granular nodes as described above.
5. Reply with the explanation, the nodes used, and the new or updated nodes.

#### Learn Workflow

1. Find the goal and the current knowledge in the graph. Use `flow search` and the map note to see what exists.
2. Build a learning path: create the concept and source notes, then create `task` nodes for read, explain, recall, and practice steps. Link prerequisites with `depends-on` so the order is clear.
3. Work one step at a time. After each step, write a short plain-language summary note and a few recall questions. Mark the task `Done` only after the user, or a validation check, confirms the explanation is correct.
4. Record misconceptions as their own notes and link them to the concept they correct.
5. Keep the map note current so the learning path can be followed again later.

#### Note Capture Workflow

1. Choose the notebook. Use `manual/<notebook>` for free-form topics, or a dated `design/` or `development/` sub-graph when the notes belong to a tracked work item. In Note mode, any readable graph name works.
2. Before creating, search for an existing note on the idea. Update and link it instead of making a duplicate.
3. Create notes with a clear title, a one-line description, and a body that explains the idea in your own words. Add examples and source links.
4. Connect each new note to at least one existing node with a context-rich edge, so the graph stays connected.
5. Add a question note for anything unresolved, and link it to the concept.

#### Response Structure For Notes, Explanation, And Learning

#### Concept

State the concept or topic and the nodes that define it.

#### Explanation Or Notes

Give the explanation or the structured notes. Separate what the graph states from what is added or inferred.

#### Graph Changes

List the nodes and edges created or updated, with the reason for each link.

#### Next Step

Suggest the next concept to learn, the next question to answer, or the note to review.

<!-- flow:modes:stages-end -->
## 3. Graph Engineering

Engineer Flow's graph as a first-class, persistent, inspectable state — not as prose or chat transcripts. Flow treats the graph as the source of truth and derives views (canvas, layers, focused snapshots) from it. This section teaches the discipline of *engineering through the graph*: every node edit and edge decision is a deliberate, validated graph mutation, and work is only finalized when the graph is coherent.

Read [Section 1](#1-record-keeping-protocol) for the mandatory record-keeping protocol (sub-graph naming, task statuses, commit-id recording). The graph model below is the design reference for how the workspace works.

### 3.1 Flow Graph Model

- **Nodes** — three canonical types, each a Markdown file under `.flow/data/content/<graph>/`:
  - `note` — free-form context, decisions, research (status-free). Approved designs live as note nodes (the design note).
  - `task` — status-driven work item (`Ready`, `Running`, `Done`, `Success`, `Failed`, `Interrupted`).
  - `command` — executable node with `name`, `run`, optional `env`.
- **Edges** — stored as `links:` entries in frontmatter: `node: <id>`, optional `context`, optional `relationships:`. Two edge kinds on the canvas:
  - `link` — a hard declared edge from a `links:` entry.
  - `reference` — a soft edge derived from `[[inline refs]]` in the body. Never conflate these: hard links are dependencies; soft refs are navigation only.
- **Graphs & sub-graphs** — directory prefixes: `design/<graph>`, `development/<graph>`, `manual/<graph>`. Sub-graph names follow `YYYYMMDD-NNN-<type>-<title>` (types: `FEAT`, `BUG`, `FIX`, `REFACTOR`, `TEST`, `REVIEW`, `DOC`). Use `DOC` for management briefs, `FEAT` for software features or new initiatives, and `REVIEW` for audits and critiques. For research paper discussions, create one paper graph named `<date of publish>-<paper title>` (for example `2017-06-12-attention-is-all-you-need`), and use its nodes for the different concepts in the paper. Prefer several focused sub-graphs over one large flat sub-graph when the work spans distinct use cases or code areas; nested sub-graph paths are allowed in note mode and for area grouping. Assign each sibling sub-graph a different color with `flow configure --graph-color <graph>=<color>` so areas stay visually separate. Keep nodes granular: one node per component, module, use case, behavior, or concept.
- **Layers** — the index topologically orders tasks/commands by their `depends-on` edges. This is your executable plan: a node with unresolved dependencies sits in a later layer.

### 3.2 CLI Toolkit

```bash
# Reconnaissance
flow search --graph <graph> --type <note|task|command> [--title ...] [--tag ...] [--compact]
flow node list --graph <graph> [--status <status>] [--tag <tag>] [--compact]
flow node read --id <node-id>
flow node edges --id <node-id>
flow node neighbors --id <node-id>
flow graph path --from <node-id> --to <node-id> [--directed]   # shortest path (any-direction unless --directed)
flow graph validate [--graph <sub-graph>] [--format json]        # static edge-type compatibility check for one sub-graph (exits non-zero on errors)
flow node content --id <node-id> [--line-start N --line-end M]

# Editing (bodies are Markdown; --body-file <path|-> reads a multi-line body)
flow create note|task|command --graph <graph> --file <file> --title <title> [--description ...] [--tag ...] [--status <status>] [--body ...] [--body-file <path|->]
flow create command --graph <graph> --file <file> --title <title> --name <name> --run "<shell cmd>" [--env KEY=VALUE]
flow configure --graph-color <graph>=<color>                # color a sub-graph: rose, peach, amber, lemon, mint, sage, sky, lilac, blush
flow node update --id <node-id> [--title ...] [--description ...] [--status ...] [--body ...] [--body-file <path|->] [--tag ...]
flow upload --file <path> [--document <id|path>] [--format url|markdown|json]   # image/attachment/PDF block assets
flow node connect --from <node-id> --to <node-id> --graph <graph> [--context <text>] [--relationship <tag>]
flow node disconnect --from <node-id> --to <node-id> --graph <graph>
flow delete --path <relative-path>

# Execution
flow run <command-name>        # run a command node
flow update --path <relative-path> --title <title>
```

Every command supports `--help`. `flow skill` prints skill content.

#### Inline References In Bodies

When a node body mentions another node, write a wiki reference with the target node's full node id: `[[<graph-path>/<file>]]`. The graph path includes every nested sub-graph segment. For example, a node in the nested sub-graph `design/20260501-001-FEAT-parser-retry-budget/parser-area` uses `[[design/20260501-001-FEAT-parser-retry-budget/parser-area/note]]`. Use the exact `id` value from `flow node list --format json` or `flow search`; this is the same value used by `flow node read --id`, without the `.md` extension. For example: `[[development/20260501-001-FEAT-parser-retry-budget/implement-queue]]`.

- Never write only the file name, such as `[[implement-queue]]`. A file name is not a node id and does not resolve reliably.
- Never shorten a nested node id to the top-level graph. Include the full sub-graph path in the body reference.
- Never write a filesystem path, a path with `.md`, or a full file path as the reference.
- Prefer the full node id even when a title lookup might work. Titles and graph breadcrumbs can be ambiguous after renames or when two nodes share a title.
- Verify the target exists before writing. Inline references are soft, navigation-only edges; use `flow node connect` for hard links or `depends-on` dependencies.

### 3.3 Relationship Vocabulary

Use explicit, consistent edge relationships so the graph encodes *why* nodes are connected, not just that they are:

| Relationship | Meaning | Use for |
|---|---|---|
| `depends-on` | B drives A; A must be complete first | task/command ordering, execution layers |
| `relates-to` / `related` | contextual connection, no ordering | notes, cross-cutting context |
| `maps-to` | one node records/commits another | commit-notes → task mapping |
| `evolves-from` | refinement of a prior node | design decision chains |
| `supersedes` | replaces an earlier node | deprecation, rewrites |
| `conflicts-with` | contradictions to resolve | unresolved weakness tracking |
| `blocks` | inverse of depends-on (visible blocker) | status dashboards |

Write a `--context` on every edge explaining the relationship ("Adds queueing to satisfy bounded retry latency"). An edge without context is a maintainability debt.

### 3.4 Workflow

Follow these phases in order. Do not edit the graph before you understand its current shape.

#### Phase 1: Reconnaissance — read before you write

The graph is a persistent shared state (EIG: the "idea graph" as the collaborative substrate). Map it before mutating it:

1. `flow node list --graph <graph> --compact` to enumerate nodes.
2. `flow search` to filter candidates by title/description/tag before reading bodies.
3. `flow node edges --id <id>` and `flow node neighbors --id <id>` to map the local neighborhood of every node you plan to touch; `flow graph path --from <id> --to <id>` to find the shortest connection when the relationship between two nodes is not obvious.
4. Identify unresolved weaknesses first: `Ready` tasks with no `depends-on`, `Failed`/`Interrupted` tasks, dangling links (links to ids that don't exist), and any `conflicts-with` edges. These are the graph's own TODO list.

#### Phase 2: Design the graph structure

Decide the shape before creating anything:

- Choose the sub-graph (`design/…` for proposals, `development/…` for planning/execution) and a valid `YYYYMMDD-NNN-<type>-<title>` name. Split the work into several focused sub-graphs whenever it has distinct use cases or code areas, and give sibling sub-graphs different colors with `flow configure --graph-color <graph>=<color>` where available.
- Decide which node type each unit of work deserves: a decision or context record → `note` (including the design note); an actionable unit → `task`; a repeatable operation → `command`. Keep nodes granular so each node has one clear responsibility.
- Plan the edge set up front: which edges are `depends-on` (ordering) vs `relates-to` (context). Keep dependency edges sparse and real — a dense dependency layer carries no signal (Grade: full-history dependency graphs collapse into run size).

#### Phase 3: Edit phase — one deliberate mutation at a time

Make discrete, validated graph edits (EIG: role-local edits on a snapshot, merged deliberately):

1. `flow create` each node with correct `id`, `type`, `graph`, `title`, and `description`. Use `description` as the one-line summary and `body` (content outside the frontmatter) as the full human-readable detail of the node. Both `description` and `body` are indexed for search (`flow search` matches title, description, and body); keep summaries concise and put substantive detail in the body.
2. `flow node connect` edges with an explicit `--relationship` and `--context`.
3. `flow node update` to adjust statuses/titles/bodies rather than rewriting files by hand.
4. After each mutation, verify the result: `flow node read --id <id>` and re-run `flow node edges` on the affected neighborhood.

#### Phase 4: Dependency-aware execution (Execution Lineage)

The graph is also an execution substrate. Honor it:

- **Selective invalidation**: when a node that others `depends-on` changes (status, description, body), re-open its downstream dependents to `Ready` — they may no longer be valid against the new upstream state. Preserve unrelated branches untouched. Flow does **not** auto-invalidate; this is a manual discipline you must apply whenever you edit an upstream node. It is what prevents stale "Done" tasks riding on outdated inputs.
- **Deterministic publication**: a task is only `Done` when every `depends-on` predecessor is `Done`. Do not mark a task complete against an unblocked graph.
- **Layers as the plan**: use `depends-on` edges to build the execution order; the topological layer view is your checklist. Start with layer-0 nodes.

#### Phase 5: Commit gate — the graph must be coherent before work ships

Before declaring a work item complete (EIG's commit head: "is this graph mature enough to synthesize?"):

1. Every task node in the work-item sub-graph is `Done` or a documented terminal state.
2. No unresolved `depends-on` edges point at non-`Done` nodes.
3. No cycles (the layer builder rejects cycles — `task link cycle detected`). If one exists, find the offending edge with `flow node edges` and fix it.
4. Every edge carries a relationship and context.
5. Commit ids or version identifiers are recorded on finalized task nodes (`flow node update --id <id> --description "… (commit: <sha>)"` or `… (version: <id>)`).
6. `home.md` reflects the delivered outcome.

#### Phase 6: Coherence test — the four conditions (arXiv 2607.27578)

Adapted from prompt graph engineering's necessary-and-sufficient conditions (Macedo, "What makes prompts a graph"), these are the membership checks that separate an explicit graph from a script or transcript:

- **Explicit structure (G1):** every piece of the work is represented as a node/edge — nothing exists only in the chat or in an agent's run transcript.
- **Separation of structure and content (G2):** structural edits (links, statuses, ids) never require rewriting node bodies, and body edits never require re-wiring the graph. Frontmatter is structure; body is content.
- **Executable semantics (G3):** the execution order is derivable from `depends-on` edges (the layer view) — the graph, not human memory, decides what runs next.
- **First-class artifact (G4):** the graph is versioned (git or another recorded revision history), inspectable (`flow node read` / `flow node edges` / `flow search`), and carries commit ids or version identifiers on completed tasks — consumable by any future run or tool, not just the one that produced it.

Fail any condition and the work has retreated into script/transcript territory: nothing to inspect, nothing to replay, nothing to optimize.

#### Phase 7: Graph maturity — membership is binary, quality is gradual

A graph that passes the four conditions is a legitimate, if modest, instance of the discipline; what separates a minimal graph from a mature one is graded (arXiv 2607.27578):

| Level | Characteristics |
|---|---|
| Minimal | nodes + edges exist, statuses tracked, no dangling links |
| Structured | every edge carries a relationship and context; node types match their role (note/task/command) |
| Executable | the layer order is a real checklist; command nodes run; no cycles; edge-type rules hold |
| Artifact-grade | versioned (git or recorded revisions), commit or version ids recorded, `home.md` reflects delivered outcomes, fully verifiable |

Aim for at least the Executable level before declaring a work item complete; Artifact-grade is the norm for delivered work.

### 3.5 Design Principles (from graph-based agent research)

- **Graph over transcript** (EIG): agents should coordinate through node/edge state, not conversation history. If a decision matters, it belongs in a node with edges — not only in the chat.
- **Weaknesses stay localized** (EIG): keep unsupported claims, missing evidence, and unmet dependencies visible as graph state (`Ready` tasks, `conflicts-with` edges) rather than absorbing them into prose. The graph is the status board.
- **Explicit dependencies** (Execution Lineage): a node must declare what it consumes. When the shape of a workflow is being decided, prefer explicit `depends-on` edges over implied ordering.
- **Local visibility** (Execution Lineage): each node should only reference what it actually depends on. Don't link a task to everything in the graph.
- **Sparse, observed edges** (Grade): hard `links:` carry the signal; `[[inline refs]]` are soft. When a soft reference becomes a real prerequisite, promote it to a hard `depends-on` edge with context — and only then.
- **Traversal for discovery** (GraphAgents): before implementing in an unfamiliar area, traverse: `flow node neighbors` from the entry point, `flow graph path` between entry and target nodes for the shortest connection, `flow search` across tags, and read the neighborhood. Exploration is a graph operation.

### 3.6 Edge Hygiene Rules

- Inline body references must use the full target node id: `[[<graph-path>/<file>]]` (the `--id` value), including all nested sub-graph segments. Never use just the file name, a shortened graph path, a `.md` path, or another file path in body content.
- Never add a `links:` entry to a node id that does not exist. The canvas does not drop unresolved targets — it renders them as synthetic reference nodes (circle shape when cross-graph), so a typo'd target pollutes the canvas with a node you never intended to create. Verify targets with `flow node list`/`flow search` before connecting.
- Do not create edges to collapse the distinction between hard links and inline refs. Promote soft refs to hard deps only when they are genuine prerequisites.
- One edge per relationship, deduplicated. Reconnecting the same pair with the same relationship is a no-op; use `flow node connect` idempotently.
- When a node is deleted, remove or re-target edges that pointed at it.
- **Type-compatible edges** (verification): the node type and relationship must agree — `depends-on` only from task/command to task/command; `maps-to` from a note to the task it records; `evolves-from`/`supersedes` between notes or between a task and its replacement. A `depends-on` pointing at a `note` is a warning that the relationship is really `relates-to`. These rules are statically checkable; run `flow graph validate` over the sub-graph before commit. Errors exit non-zero; warnings are advisory and never block indexing.

### 3.7 Common Failure Modes

| Symptom | Likely graph cause | Fix |
|---|---|---|
| `task link cycle detected` | a `depends-on` cycle among tasks/commands | inspect `flow node edges` in the loop, remove the redundant edge |
| Task stuck "Ready" forever | missing/inverted `depends-on` edges | verify the dependency direction with `flow node neighbors` |
| Stale Done tasks | upstream changed, dependents not invalidated | re-open dependents to `Ready` (selective invalidation) |
| Unexpected extra nodes on the canvas | `links:` targets that don't exist render as synthetic reference nodes | `flow search` the target, re-target or remove the link |
| Nothing shows in a graph view | nodes outside the selected graph scope | check `graph` frontmatter matches the selected scope |

### 3.8 Response Structure

While working, report progress in this shape:

#### Graph Reconnaissance

Summarize the current graph state (nodes, edges, weaknesses found).

#### Graph Design

Explain the chosen sub-graph, node types, and edge plan, and how it maps to the requested outcome.

#### Edits Made

List each `flow create` / `flow node connect` / `flow node update` performed with rationale.

#### Validation

Report layer ordering, cycle checks, and edge hygiene verification results.

#### Remaining Work

Any nodes left in `Ready`, blockers, or follow-ups for the next run.
