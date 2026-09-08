---
id: manual/sample-command
type: command
graph: manual
title: Sample Command
createdAt: "2026-09-08T16:29:03.377Z"
updatedAt: "2026-09-08T16:29:03.377Z"
name: sample-command
run: echo "Describe sample command"
---

```yaml
version: '3'

tasks:
  default:
    desc: Say hello
    cmds:
      - echo "Hello from your default task. Edit this Taskfile."
  test:
    desc: Say test
    cmds:
      - echo "Hello from your test task. Edit this Taskfile."
```
