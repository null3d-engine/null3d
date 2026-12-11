#!/bin/bash
# Runs captures one per browser launch: batch.sh <out-dir> <label>=<gpu>:<query> ...
out=$1; shift
for run in "$@"; do
  until [ ! -d /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-wobbegong/f1edd2aa-1ac9-4b37-862d-d6c012ea1ec5/scratchpad/timing/gpu.lock ]; do sleep 15; done
  timeout 400 bun capture.ts 6573 "$out" "$run" 2>&1 | grep -o '^[^:]*: \|FAILED.*\|^error.*\| in [0-9]* s' | paste -s -d' ' - | cut -c1-120
done
