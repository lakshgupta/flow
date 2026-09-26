---
id: design/20260919-002-FEAT-db-source-of-truth/design-review
type: task
graph: design/20260919-002-FEAT-db-source-of-truth
title: Approve database source of truth design
description: 'Design review and user approval of the DB-canonical storage design — status: Done (approved 2026-09-19)'
tags:
    - design
status: Done
---

# Approve database source of truth design

Design review for `design/20260919-002-FEAT-db-source-of-truth/design`.

**Acceptance Criteria**
- Design proposal reviewed by the user and the three open questions resolved.
- Approval recorded in the design note status.

**Evidence**
- User decisions (2026-09-19): new `.flow/config/flow.db` canonical DB; content stored as Editor.js block JSON with CLI/TUI adapted; markdown export-only; automatic export before version upgrades/risky migrations for rollback.
- Design note description set to "Design proposal — status: Approved".