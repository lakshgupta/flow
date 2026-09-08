---
id: manual/commands
type: note
graph: manual
title: Working with Commands
description: Define Taskfile command nodes in Flow and run them from the CLI or GUI.
links:
    - node: manual/cli-reference
---

# Working with Commands

Commands are executable nodes. They let you store repeatable shell operations inside your workspace, right next to the notes and tasks that describe why they exist.

A command node's body is a **Taskfile** — a YAML file in the [Task](https://taskfile.dev) format. Flow embeds the go-task engine, so there is no external binary to install: the tasks you write in the body run directly.

## Creating a command

From the CLI:

```bash
flow create command \
  --graph manual \
  --file example-command \
  --title "Example Command" \
  --name example \
  --run "echo 'Hello from Flow'"
```

A command node requires:

- `--name` — a short unique name used to run the command later.
- `--run` — an initial shell command string. Flow seeds the body with a Taskfile that runs it as the `default` task.

You can also create a command node from the GUI canvas and paste a Taskfile into its body directly.

## Command frontmatter

```yaml
---
id: manual/example-command
type: command
graph: manual
title: Example Command
description: A sample command demonstrating the command node type
name: example
links:
  - manual/tasks
env:
  GREETING: Hello
---
```

The `env` map is optional. When the command runs, those environment variables are merged on top of the current process environment.

## The Taskfile body

Everything above the reserved `## Output` heading in a command node's body is the Taskfile:

```yaml
version: '3'

tasks:
  default:
    desc: Say hello
    cmds:
      - echo "Hello from Flow"
  build:
    desc: Build the project
    deps: [test]
    cmds:
      - go build ./...
```

A few things worth knowing:

- Tasks may declare `desc:` lines — the GUI shows them next to the task name.
- A task named `default` is what runs when you execute the node without naming a task.
- `deps:` run in parallel before the task itself.
- The `## Output` heading is reserved: everything below it is managed by Flow and stores the output of the last run. Edit only the YAML above it — in the GUI the Taskfile and the output pane are kept in separate areas so you never touch the heading by accident.

## Running a command from the CLI

By short name:

```bash
flow run example
```

By full node ID:

```bash
flow run manual/example-command
```

With a specific task:

```bash
flow run example build
```

Listing the tasks defined by the Taskfile:

```bash
flow run example --list
```

Flow executes tasks from the workspace root, so relative paths in `cmds` resolve against your project directory. Output streams live to the terminal. Legacy command nodes that carry a frontmatter `run:` string instead of a Taskfile body still work — they execute their single shell step, and passing a task name or `--list` to them is an error.

## Running a command from the GUI

Every command node exposes its task list in three places:

- **Canvas context menu** — right-click a command node and use the Run section to start a task; the node shows the run status while it executes.
- **Right-rail editor pane** — with the command open in the right sidebar, the Tasks section lists each task with a play button. Click one to run it; the pane below shows a live output stream and a status badge (`running`, `success`, `failed`, `timeout`) with the exit code and duration.
- **Thread / expanded mode** — the same Tasks section and live output pane are available while editing the document full-screen or in a thread panel, alongside the Taskfile YAML editor.

When a run finishes, its output is written back under the node's `## Output` heading, so the last result is persisted with the document and visible the next time you open it.

## Run timeout

One task run is bounded by a per-workspace timeout. Set it in `.flow/config/flow.yaml`:

```yaml
commands:
  timeout: 45m
```

The value is a Go duration string (`10m`, `45m`, `1h`). When unset, runs are bounded by the default of **10 minutes**; a run that exceeds the limit is marked `timeout`.

## Linking commands to tasks

Connect a command to the task that depends on it:

```bash
flow node connect \
  --from manual/tasks \
  --to manual/commands \
  --graph manual \
  --relationship related
```

This makes the command visible on the task's graph canvas and in its neighbor list.
