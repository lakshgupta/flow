---
id: development/20260911-004-FEAT-detached-desktop-lifecycle/desktop-state
type: task
graph: development/20260911-004-FEAT-detached-desktop-lifecycle
title: Add DesktopState tracking in internal/execution
description: 'Add DesktopState tracking in internal/execution (status: Done, commit: 403352e)'
status: Done
---

Add DesktopStateFileName (desktop-app.json), DesktopState{PID int, Port int, URL string}, and DesktopStatePath/ReadDesktopState/WriteDesktopState/RemoveDesktopState in internal/execution, mirroring gui_state.go. Unit tests mirroring gui_state tests. Acceptance: helpers round-trip in a temp workspace; file layout matches design.