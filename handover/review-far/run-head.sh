#!/bin/zsh
# Sweeps the base bake (port 7380) and the new bake (port 7381) with the same near crowns.
S=/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
V='plainC=mode=mesh&boost=off&centre=on;island=mode=mesh;card=mode=card;cardHard=mode=card&a2c=off;cardC=mode=card&centre=on'
B='&tilt=8&lights=off&preset=high'
for side in b:7380 h:7381; do
  name=${side%%:*}; port=${side##*:}
  bun $S/review-far/sweep.ts --server http://localhost:$port --kinds stone-pine,olive,holm-oak,cypress --dists 30,switch,400 --variants "$V" --base "$B" --out $S/review-far/runs/head-$name-trees.jsonl --png $S/review-far/runs/head-$name
  bun $S/review-far/sweep.ts --server http://localhost:$port --kinds oleander --dists 20,switch,110 --variants "$V" --base "$B" --out $S/review-far/runs/head-$name-shrubs.jsonl --png $S/review-far/runs/head-$name
done
echo done
