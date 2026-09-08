---
id: development/20260907-002-FIX-sidebar-ux-and-taskfile-yaml/color-submenu-clipping
type: task
graph: development/20260907-002-FIX-sidebar-ux-and-taskfile-yaml
title: Fix vertically clipped graph color submenu
description: 'Portal DropdownMenuSubContent so nested menus escape sidebar scroll clipping (commit: 8c2efcc)'
tags:
    - fix
    - frontend
status: Done
---

## Acceptance Criteria
- Graph row Color submenu opens fully visible regardless of sidebar scroll/overflow.
- DropdownMenuSubContent is portaled like DropdownMenuContent; no existing dropdown tests regress.

## Evidence Strategy
Full vitest suite passes with the portal change; visual check left to GUI verification.