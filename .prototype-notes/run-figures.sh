#!/bin/zsh
# Reads the engine's mean triangles a frame on the card page, thinning on and off.
cd /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
bun figures-check.ts https://localhost:7304 'stone-pine:100,140,180,220,260,300;olive:100,140,180,220,260,300;holm-oak:100,140,180,220,260,300;cypress:100,140,180,220,260,300;oleander:40,60,80,100' /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/sweep/figures.jsonl > /private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/sweep/figures.log 2>&1
echo figures done
