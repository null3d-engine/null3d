#!/bin/zsh
# The camera's height in steps of 2 degrees from 10 to 34, four turns, unlit cards at the switch on
# High, Low and WebGL2 for all five plants, with the narrow-lens target on High: the builder's pass
# bar (no step between neighbouring heights above 5% of cover). Argument: a name for the build.
S=/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
R=$S/review-far/runs
B=${1:?build name}
sw() { bun $S/review-far/sweep.ts --server http://localhost:7381 "$@" >> $LOG 2>&1; }
for cfg in 'high|&preset=high|260|70|1' 'low|&preset=low|150|40|0' 'gl|&preset=high&gpu=webgl2|260|70|0'; do
  IFS='|' read name extra td sd tgt <<< "$cfg"
  out=$R/$B-tiltstep-$name; LOG=$out.log
  for tilt in 10 12 14 16 18 20 22 24 26 28 30 32 34; do
    for turn in 45 135 225 315; do
      q="&tilt=$tilt&turn=$turn$extra&lights=off"
      tv=""; [[ $tgt == 1 ]] && tv=";tgt$tilt-$turn@7381=mode=mesh&boost=off&fov=5.473"
      sw --kinds stone-pine,olive,holm-oak,cypress --dists $td --base "$q" --variants "card$tilt-$turn@7381=mode=card$tv" --out $out-$tilt-$turn-t.jsonl --png $out
      tv=""; [[ $tgt == 1 ]] && tv=";tgt$tilt-$turn@7381=mode=mesh&boost=off&fov=13.50"
      sw --kinds oleander --dists $sd --base "$q" --variants "card$tilt-$turn@7381=mode=card$tv" --out $out-$tilt-$turn-s.jsonl --png $out
    done
  done
done
echo "exit $B" >> $R/step-full-done.log
