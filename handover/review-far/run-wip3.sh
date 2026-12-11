#!/bin/zsh
# The rest of the extra sweeps: Medium's shrub switch, a 2160 px frame on High, and a lit frame.
S=/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
V='plain=mode=mesh&boost=off;island=mode=mesh;card=mode=card;cardHard=mode=card&a2c=off'
sw() { bun $S/review-far/sweep.ts --server http://localhost:7381 --kinds $1 --dists $2 --variants "$V" --base "$3" --out $S/review-far/runs/wip-$4-$5.jsonl --png $S/review-far/runs/wip-$4; }
T=stone-pine,olive,holm-oak,cypress
sw oleander 20,55 '&tilt=8&lights=off&preset=medium' medium200 shrubs
sw $T 30,260,400 '&tilt=8&shadows=on&preset=high' highlit trees
sw oleander 20,70,110 '&tilt=8&shadows=on&preset=high' highlit shrubs
sw stone-pine,olive 30,260 '&tilt=8&lights=off&preset=high&side=2160' high2160 trees
echo done
