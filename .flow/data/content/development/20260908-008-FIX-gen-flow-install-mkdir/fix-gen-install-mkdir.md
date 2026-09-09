---
id: development/20260908-008-FIX-gen-flow-install-mkdir/fix-gen-install-mkdir
type: task
graph: development/20260908-008-FIX-gen-flow-install-mkdir
title: Fix gen-flow-install.sh failing when output parent directory is missing
description: 'install(1) branch lacked mkdir -p on the output path, breaking CI job validate-installer-unsupported-target (status: Done, commit: 2850e44)'
tags:
    - fix
status: Done
---

## Acceptance Criteria

- CI job validate-installer-unsupported-target can generate dist/flow-install.sh without a pre-existing dist/ directory: MET (generator now runs mkdir -p on the output parent before install/cp)
- Generated installer unchanged in content and permissions when parent exists: MET (regenerated locally; bash -n passes; rewritten messages verified; 0755 preserved)
- No workflow workaround needed; fix at the generator level: MET (single-line change in scripts/gen-flow-install.sh)

## Evidence

- Repro before fix: bash scripts/gen-flow-install.sh /tmp/repro-nonexistent-dir/flow-install.sh -> exit 1, "install: cannot create regular file ... No such file or directory" (matches CI log)
- After fix: generation into three-level missing parent succeeds; bash -n passes; both rewritten messages present; dry-run linux/amd64 passes; linux/arm64 still rejected with exit 1
- bash -n scripts/gen-flow-install.sh passes

## Root Cause And Fix

- scripts/gen-flow-install.sh wrote its output via install -m 0755 in the install(1) branch without ensuring the parent directory exists; the cp fallback branch already had mkdir -p. The workflow job validate-installer-unsupported-target runs the generator before any mkdir -p dist step, so install(1) failed.
- Fix: run mkdir -p "$(dirname "$OUTPUT_PATH")" unconditionally before branching to install(1)/cp.