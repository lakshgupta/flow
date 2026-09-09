#!/usr/bin/env bash

set -euo pipefail

# Generate the root installer (flow-install.sh) from the single installer
# source (scripts/install.sh).
#
# scripts/install.sh is the only place installer logic is edited. This script
# produces the end-user-facing flow-install.sh by replacing the shebang line
# with the user-facing header and rewriting the maintainer-facing error
# messages, so the two files can never drift.
#
# Usage:
#   bash ./scripts/gen-flow-install.sh <output-path>
#
# Exit codes:
#   0 on success, 1 on invalid input or a failed marker replacement.

if [[ $# -ne 1 ]]; then
	echo "Usage: gen-flow-install.sh <output-path>" >&2
	exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_INSTALLER="$SCRIPT_DIR/install.sh"
OUTPUT_PATH="$1"
TMP_OUTPUT=""

cleanup() {
	if [[ -n "$TMP_OUTPUT" && -f "$TMP_OUTPUT" ]]; then
		rm -f "$TMP_OUTPUT"
	fi
}
trap cleanup EXIT

if [[ ! -f "$SOURCE_INSTALLER" ]]; then
	echo "Installer source not found: $SOURCE_INSTALLER" >&2
	exit 1
fi

# The generator owns line 1 of the source; it must stay the shebang.
SOURCE_SHEBANG="$(head -n 1 "$SOURCE_INSTALLER")"
if [[ "$SOURCE_SHEBANG" != '#!/usr/bin/env bash' ]]; then
	echo "Unexpected first line in $SOURCE_INSTALLER: '$SOURCE_SHEBANG'" >&2
	echo "gen-flow-install.sh replaces line 1 with the user-facing header." >&2
	exit 1
fi

# The rewrite only holds while scripts/install.sh keeps these exact message
# prefixes. If they ever change, update them here (and the awk rewrites) so
# drift stays impossible.
MARKER_USAGE='install.sh accepts at most one optional version argument.'
MARKER_VERSION='install.sh installs published releases and expects an optional version such as 0.1.0 or v0.1.0.'

for marker in "$MARKER_USAGE" "$MARKER_VERSION"; do
	if ! grep -qF "$marker" "$SOURCE_INSTALLER"; then
		echo "Marker not found in $SOURCE_INSTALLER: $marker" >&2
		echo "Update gen-flow-install.sh to match the new installer messages." >&2
		exit 1
	fi
done

HEADER_FILE="$(mktemp)"
TMP_OUTPUT="$(mktemp)"
printf '%s\n' \
	'#!/usr/bin/env bash' \
	'#' \
	'# flow-install.sh - Download and install the Flow binary from GitHub Releases.' \
	'#' \
	'# GENERATED FILE - do not edit.' \
	'# Source of truth: scripts/install.sh (regenerate with scripts/gen-flow-install.sh).' \
	'#' \
	'# Usage:' \
	'#   ./flow-install.sh               # install the latest release' \
	'#   ./flow-install.sh 0.6.0         # install a specific version' \
	'#   ./flow-install.sh v0.6.0        # v-prefixed version also accepted' \
	'#' \
	'# Environment overrides:' \
	'#   FLOW_INSTALL_DIR      Destination directory (default: $HOME/.local/bin)' \
	'#   FLOW_RELEASE_REPO     GitHub repository in owner/name format (default: lakshgupta/flow)' \
	'#   FLOW_RELEASE_BASE_URL Base URL for release downloads (advanced)' \
	'#   FLOW_TARGET_OS        Override detected OS (linux, darwin, or windows)' \
	'#   FLOW_TARGET_ARCH      Override detected architecture (amd64 or arm64)' \
	'#   FLOW_INSTALL_DRY_RUN  Set to 1 to print selected asset names and exit' \
	> "$HEADER_FILE"

# Drop the source shebang (line 1), then rewrite the maintainer-facing
# messages to their user-facing flow-install.sh equivalents.
{
	cat "$HEADER_FILE"
	tail -n +2 "$SOURCE_INSTALLER" | awk '
		{
			gsub("install\\.sh accepts", "flow-install.sh accepts", $0)
			gsub("install\\.sh installs published releases", "flow-install.sh installs published releases", $0)
			print
		}
	'
} > "$TMP_OUTPUT"

rm -f "$HEADER_FILE"
chmod 0755 "$TMP_OUTPUT"

if ! bash -n "$TMP_OUTPUT" 2>/dev/null; then
	echo "Generated installer failed a bash syntax check; refusing to write $OUTPUT_PATH" >&2
	exit 1
fi

# Guard against silent rewrite failures: the generated file must contain the
# rewritten messages and no leftover maintainer-facing wording. The negative
# checks exclude the "flow-" prefix so they do not match the rewritten text.
for rewritten in 'flow-install.sh accepts' 'flow-install.sh installs published releases'; do
	if ! grep -qF "$rewritten" "$TMP_OUTPUT"; then
		echo "Generated installer is missing rewritten message: $rewritten" >&2
		exit 1
	fi
done
if grep -qE '(^|[^-])install\.sh accepts' "$TMP_OUTPUT" || grep -qE '(^|[^-])install\.sh installs published releases' "$TMP_OUTPUT"; then
	echo "Generated installer still contains maintainer-facing install.sh messages" >&2
	exit 1
fi

mkdir -p "$(dirname "$OUTPUT_PATH")"

if command -v install >/dev/null 2>&1; then
	install -m 0755 "$TMP_OUTPUT" "$OUTPUT_PATH"
else
	mkdir -p "$(dirname "$OUTPUT_PATH")"
	cp "$TMP_OUTPUT" "$OUTPUT_PATH"
	chmod 0755 "$OUTPUT_PATH"
fi

echo "Generated flow installer: $OUTPUT_PATH"
