#!/bin/zsh
# The narrow-lens target (each plant's plain mesh at the switch distance, drawn through a lens that
# keeps its near size, so it has the far view's perspective at near detail), unlit, at four turns and
# several camera heights; then lit runs with the Island's shadow reach.
S=/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
R=$S/review-far/runs
T=stone-pine,olive,holm-oak,cypress
sw() { bun $S/review-far/sweep.ts --server http://localhost:7381 "$@" >> $LOG 2>&1; }
stage=${1:-all}
if [[ $stage == all || $stage == fov ]]; then
  # name extra tilt treeDist treeFov shrubDist shrubFov
  for cfg in 'high|&preset=high|0 8 20 40 60|260|5.473|70|13.50' 'low|&preset=low|8|150|9.470|40|23.40' 'gl|&preset=high&gpu=webgl2|8|260|5.473|70|13.50'; do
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
fi
if [[ $stage == all || $stage == shadow ]]; then
  for cfg in 'low|&preset=low|150|40|250'; do
    IFS='|' read name extra td sd reach <<< "$cfg"
    out=$R/v3-$name-litreach; LOG=$out.log
    for turn in 45 135 225 315; do
      q="&tilt=8&turn=$turn$extra&shadows=on&shadist=$reach"
      sw --kinds $T --dists 30,$td --base "$q" --variants "plain$turn@7381=mode=mesh&boost=off" --out $out-$turn-plain-t.jsonl --png $out
      sw --kinds oleander --dists 20,$sd --base "$q" --variants "plain$turn@7381=mode=mesh&boost=off" --out $out-$turn-plain-s.jsonl --png $out
      sw --kinds $T --dists $td --base "$q" --variants "card$turn@7381=mode=card" --out $out-$turn-card-t.jsonl --png $out
      sw --kinds oleander --dists $sd --base "$q" --variants "card$turn@7381=mode=card" --out $out-$turn-card-s.jsonl --png $out
    done
  done
fi
echo "exit $stage" >> $R/v3b-done.log
