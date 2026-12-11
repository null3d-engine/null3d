#!/bin/zsh
# The camera-height set on High, four turns: unlit cards, plain crowns near and at the switch, and
# the narrow-lens target where missing; then lit cards and plain meshes with the Island's shadow reach.
S=/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
R=$S/review-far/runs
T=stone-pine,olive,holm-oak,cypress
sw() { bun $S/review-far/sweep.ts --server http://localhost:7381 "$@" >> $LOG 2>&1; }
pair() { # out query
  local out=$1 q=$2 turn=$3
  sw --kinds $T --dists 30,260 --base "$q" --variants "plain$turn@7381=mode=mesh&boost=off" --out $out-$turn-plain-t.jsonl --png $out
  sw --kinds oleander --dists 20,70 --base "$q" --variants "plain$turn@7381=mode=mesh&boost=off" --out $out-$turn-plain-s.jsonl --png $out
  sw --kinds $T --dists 260 --base "$q" --variants "card$turn@7381=mode=card" --out $out-$turn-card-t.jsonl --png $out
  sw --kinds oleander --dists 70 --base "$q" --variants "card$turn@7381=mode=card" --out $out-$turn-card-s.jsonl --png $out
}
for tilt in 15 30; do
  out=$R/v3-tilt$tilt-unlit; LOG=$out.log
  for turn in 45 135 225 315; do pair $out "&tilt=$tilt&turn=$turn&preset=high&lights=off" $turn; done
  out=$R/v3t-high-tilt$tilt; LOG=$out.log
  for turn in 45 135 225 315; do
    q="&tilt=$tilt&turn=$turn&preset=high&lights=off"
    sw --kinds $T --dists 260 --base "$q" --variants "tgt$turn@7381=mode=mesh&boost=off&fov=5.473" --out $out-$turn-t.jsonl --png $out
    sw --kinds oleander --dists 70 --base "$q" --variants "tgt$turn@7381=mode=mesh&boost=off&fov=13.50" --out $out-$turn-s.jsonl --png $out
  done
done
for tilt in 0 15 20 30 40 60; do
  out=$R/v3-tilt$tilt-litreach; LOG=$out.log
  for turn in 45 135 225 315; do pair $out "&tilt=$tilt&turn=$turn&preset=high&shadows=on&shadist=600" $turn; done
done
echo "exit tilts" >> $R/v3c-done.log
