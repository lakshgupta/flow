---
id: development/20260908-004-FIX-command-run-ux/fix-2-single-run
type: task
graph: development/20260908-004-FIX-command-run-ux
title: Allow one active run per command node
description: '''AC: while a run is active all run buttons are disabled and a second POST /run for the same command returns 409; covered by component + httpapi tests'' (commit: 7e3f6be)'
tags:
    - fix
status: Done
links:
    - node: development/20260908-004-FIX-command-run-ux/fix-3-cancel
      context: Cancel interacts with the single-active-run state machine
      relationships:
        - depends-on
---

Acceptance criteria: while a run is active all run buttons are disabled and a second POST /api/commands/{id}/run for the same command returns 409. Covered by component tests (disable-while-running) and the httpapi concurrency-guard test.