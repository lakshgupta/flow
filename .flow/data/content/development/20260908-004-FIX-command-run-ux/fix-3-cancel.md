---
id: development/20260908-004-FIX-command-run-ux/fix-3-cancel
type: task
graph: development/20260908-004-FIX-command-run-ux
title: Cancel a running task
description: '''AC: Cancel button enabled only while a backend run is in flight, POST /command-runs/{id}/cancel returns terminal snapshot, cancelled badge renders; covered by registry/httpapi/component tests'' (commit: 4ec9d3a)'
tags:
    - fix
status: Done
links:
    - node: development/20260908-004-FIX-command-run-ux/validation
      context: Validation runs after all three fixes land
      relationships:
        - depends-on
    - node: development/20260908-004-FIX-command-run-ux/fix-4-editor-run-sync
      context: Run-state UX landed first; editor-to-run sync builds on the same panel
      relationships:
        - depends-on
---

Acceptance criteria: a Cancel button renders and is enabled only while a backend-identified run is in flight; POST /api/command-runs/{runId}/cancel returns the terminal snapshot (409 for unknown/finished runs); the cancelled badge renders. Covered by registry, httpapi, and component tests.