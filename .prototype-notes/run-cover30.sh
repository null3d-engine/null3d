#!/bin/zsh
# Draws the same black-on-white crowns at 30 m, the near crown that each far picture is measured against.
cd /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
for m in wind unlit; do
  for map in built plain cover; do
    extra="&cover=$m"; [ $map != built ] && extra="$extra&leafmap=$map"
    bun thin-sweep.ts --server https://localhost:7304 --kinds olive,stone-pine --dists 30:30:1 --extra "$extra" --label $m-$map --out /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/cover/near30-$m-$map.jsonl --png /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/thin-shots/cover > /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/cover/near30-$m-$map.log 2>&1
  done
done
echo near crowns done
