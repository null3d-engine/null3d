#!/usr/bin/env bash
# Produces the replay trace and the real engine shaders the Android app carries as assets. Both
# come from the iOS spike's capture tools and are generated, so they stay out of git.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ASSETS="${ROOT}/app/src/main/assets"
TRACE="${ASSETS}/h2-steady-frame.trace"
SHADERS="${ASSETS}/h2-shaders.json"
TRACE_SHA="1349657ec866cb3a96c8ec981478439e65ef750ed1d01bade129726dea890f4f"
TOOLS="${ROOT}/../dawn-spike/tools"

mkdir -p "$ASSETS"

hash_of() {
  shasum -a 256 "$1" | cut -d ' ' -f 1
}

echo "note: capturing the steady-frame trace" >&2
node "${TOOLS}/capture-trace.cjs" --out "$TRACE"
rm -f "${TRACE}.json"
actual="$(hash_of "$TRACE")"
if [[ "$actual" != "$TRACE_SHA" ]]; then
  echo "error: the trace hash changed: expected $TRACE_SHA, got $actual" >&2
  exit 1
fi

echo "note: extracting the engine shaders" >&2
node "${TOOLS}/extract-shaders.cjs" --out "$SHADERS"

echo "Trace:   $(hash_of "$TRACE")  $(wc -c < "$TRACE" | tr -d ' ') bytes"
echo "Shaders: $(hash_of "$SHADERS")  $(wc -c < "$SHADERS" | tr -d ' ') bytes"
