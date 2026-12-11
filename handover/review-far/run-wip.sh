#!/bin/zsh
# Sweeps the builder's centred fade and spread-cover bake on every path, on port 7381.
S=/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
V='plain=mode=mesh&boost=off;island=mode=mesh;card=mode=card;cardHard=mode=card&a2c=off'
for run in high-webgpu:'&preset=high' high-webgl2:'&preset=high&gpu=webgl2' medium-webgpu:'&preset=medium' low-webgpu:'&preset=low' high-compat:'&preset=high&gpu=compat'; do
  name=${run%%:*}; q=${run#*:}
  B="&tilt=8&lights=off$q"
  bun $S/review-far/sweep.ts --server http://localhost:7381 --kinds stone-pine,olive,holm-oak,cypress --dists 30,switch,400 --variants "$V" --base "$B" --out $S/review-far/runs/wip-$name-trees.jsonl --png $S/review-far/runs/wip-$name
  bun $S/review-far/sweep.ts --server http://localhost:7381 --kinds oleander --dists 20,switch,110 --variants "$V" --base "$B" --out $S/review-far/runs/wip-$name-shrubs.jsonl --png $S/review-far/runs/wip-$name
done
echo done
