#!/bin/zsh
# What the GPU hold stopped: the narrow-lens targets at 40 and 60 degrees (High) and at 8 (Low), Low
# lit with the Island's shadow reach, then the camera-height set and the one-view check.
S=/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
R=$S/review-far/runs
T=stone-pine,olive,holm-oak,cypress
sw() { bun $S/review-far/sweep.ts --server http://localhost:7381 "$@" >> $LOG 2>&1; }
# The camera's height in steps of 2 degrees from 10 to 34, four turns, unlit cards at the switch on
# High for the stone pine and the olive: the size of each step in cover before the fix.
out=$R/v3-tiltstep-high; LOG=$out.log
for tilt in 10 12 14 16 18 20 22 24 26 28 30 32 34; do
  for turn in 45 135 225 315; do
    sw --kinds stone-pine,olive --dists 260 --base "&tilt=$tilt&turn=$turn&preset=high&lights=off" --variants "card$tilt-$turn@7381=mode=card" --out $out-$tilt-$turn-t.jsonl --png $out
  done
done
echo "exit tiltstep" >> $R/v3d-done.log
for cfg in 'high|&preset=high|40 60|260|5.473|70|13.50' 'low|&preset=low|8|150|9.470|40|23.40'; do
  IFS='|' read name extra tilts td tf sd sf <<< "$cfg"
  for tilt in ${=tilts}; do
    out=$R/v3t-$name-tilt$tilt; LOG=$out.log
    for turn in 45 135 225 315; do
      q="&tilt=$tilt&turn=$turn$extra&lights=off"
      sw --kinds $T --dists $td --base "$q" --variants "tgt$turn@7381=mode=mesh&boost=off&fov=$tf" --out $out-$turn-t.jsonl --png $out
      sw --kinds oleander --dists $sd --base "$q" --variants "tgt$turn@7381=mode=mesh&boost=off&fov=$sf" --out $out-$turn-s.jsonl --png $out
    done
  done
done
echo "exit targets" >> $R/v3d-done.log
$S/review-far/run-v3b.sh shadow
$S/review-far/run-v3c.sh
# One view against the blend of three, at 20 and 30 degrees: whether the blend's cut loses the cover.
for tilt in 20 30; do
  out=$R/v3-tilt$tilt-oneview; LOG=$out.log
  for turn in 45 135 225 315; do
    q="&tilt=$tilt&turn=$turn&preset=high&lights=off"
    sw --kinds $T --dists 260 --base "$q" --variants "card$turn@7381=mode=card&views=1" --out $out-$turn-t.jsonl --png $out
    sw --kinds oleander --dists 70 --base "$q" --variants "card$turn@7381=mode=card&views=1" --out $out-$turn-s.jsonl --png $out
  done
done
echo "exit all" >> $R/v3d-done.log
