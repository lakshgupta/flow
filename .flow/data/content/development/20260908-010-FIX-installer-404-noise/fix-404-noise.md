---
id: development/20260908-010-FIX-installer-404-noise/fix-404-noise
type: task
graph: development/20260908-010-FIX-installer-404-noise
title: Silence interim 404 noise during tag-candidate retries in installer
description: 'Per-tag download errors are captured and only printed when every candidate fails; successful installs are clean (status: Done, commit: a93ec79)'
tags:
    - fix
status: Done
---

## Acceptance Criteria

- Bare-version install of an existing release prints no curl 404 noise: MET (real install of 0.11.2 is clean)
- All-candidates-failed still reports errors, now attributed per tag: MET (9.9.9 shows both tag lines + summary, exit 1)
- v-prefixed, latest, and dry-run paths unchanged: MET (all verified)
- Generated published installer regenerated from source: MET (gen-flow-install.sh run; bash -n clean)

## Evidence

- bash dist/flow-install.sh 0.11.2 -> "Installed flow to /home/lex/.local/bin/flow" only; flow version -> flow 0.11.2
- bash dist/flow-install.sh 9.9.9 -> per-tag error log then "Could not download Flow 9.9.9 ...", exit 1
- v0.11.2 and no-arg latest installs clean; FLOW_INSTALL_DRY_RUN unchanged

## Root Cause And Fix

- release_tag_candidates tries 0.1.2 then v0.1.2; download() lets curl stderr through, so the expected first-candidate miss surfaced as "curl: (22) The requested URL returned error: 404" on every bare-version install even when the retry succeeded.
- Fix: capture each candidate's download errors (2>&1 into attempt_error) and only print the accumulated log when every candidate fails. Failure output gains tag attribution; success output is clean.