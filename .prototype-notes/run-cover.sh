#!/bin/zsh
# Draws the olive and the stone pine black on white at 1, 1.5, 2 and 3 times the distance where the
# crown spans 100 px, through the wind material and a plain cut-out, with the leaf map as built, as
# encoded again with ordinary mips, and with cover-keeping mips.
cd /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
mkdir -p /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/cover
for m in wind unlit; do
  for map in built plain cover; do
    extra="&cover=$m"; [ $map != built ] && extra="$extra&leafmap=$map"
    bun thin-sweep.ts --server https://localhost:7304 --kinds olive --dists 97:291:97 --extra "$extra" --label $m-$map --out /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/cover/olive-$m-$map.jsonl --png /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/thin-shots/cover > /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/cover/olive-$m-$map.log 2>&1
    bun thin-sweep.ts --server https://localhost:7304 --kinds olive --dists 146:146:1 --extra "$extra" --label $m-$map --out /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/cover/olive15-$m-$map.jsonl --png /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/thin-shots/cover > /dev/null 2>&1
    bun thin-sweep.ts --server https://localhost:7304 --kinds stone-pine --dists 156:468:156 --extra "$extra" --label $m-$map --out /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/cover/pine-$m-$map.jsonl --png /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/thin-shots/cover > /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/cover/pine-$m-$map.log 2>&1
    bun thin-sweep.ts --server https://localhost:7304 --kinds stone-pine --dists 234:234:1 --extra "$extra" --label $m-$map --out /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/cover/pine15-$m-$map.jsonl --png /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/thin-shots/cover > /dev/null 2>&1
  done
done
echo cover runs done
