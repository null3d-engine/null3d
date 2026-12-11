#!/bin/zsh
# Four camera turns, lit and unlit, on High, Low and High WebGL2, for the view-layout commit
# (port 7381), with the camera 8 degrees up; then the camera's height swept on High, unlit.
S=/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
R=$S/review-far/runs
T=stone-pine,olive,holm-oak,cypress
one() { # name extra light tilt turn treeDists shrubDists
  local out=$R/v3-$1
  local q="&tilt=$4&turn=$5$2$3"
  bun $S/review-far/sweep.ts --server http://localhost:7381 --kinds $T --dists 30,$6 --base "$q" --variants "plain$5@7381=mode=mesh&boost=off" --out $out-$5-plain-t.jsonl --png $out >> $out.log 2>&1
  bun $S/review-far/sweep.ts --server http://localhost:7381 --kinds oleander --dists 20,$7 --base "$q" --variants "plain$5@7381=mode=mesh&boost=off" --out $out-$5-plain-s.jsonl --png $out >> $out.log 2>&1
  bun $S/review-far/sweep.ts --server http://localhost:7381 --kinds $T --dists $6 --base "$q" --variants "card$5@7381=mode=card" --out $out-$5-card-t.jsonl --png $out >> $out.log 2>&1
  bun $S/review-far/sweep.ts --server http://localhost:7381 --kinds oleander --dists $7 --base "$q" --variants "card$5@7381=mode=card" --out $out-$5-card-s.jsonl --png $out >> $out.log 2>&1
}
stage=${1:-all}
if [[ $stage == all || $stage == main ]]; then
  for cfg in 'high|&preset=high|260,520|70,140' 'low|&preset=low|150|40' 'gl|&preset=high&gpu=webgl2|260,520|70,140'; do
    name=${cfg%%|*}; rest=${cfg#*|}; extra=${rest%%|*}; rest=${rest#*|}; td=${rest%%|*}; sd=${rest#*|}
    for light in 'unlit|&lights=off' 'lit|&shadows=on'; do
      for turn in 45 135 225 315; do one $name-${light%%|*} $extra ${light#*|} 8 $turn $td $sd; done
    done
  done
fi
if [[ $stage == all || $stage == tilt ]]; then
  for tilt in 0 20 40 60; do
    for turn in 45 135 225 315; do one tilt$tilt-unlit '&preset=high' '&lights=off' $tilt $turn 260 70; done
  done
fi
if [[ $stage == all || $stage == top ]]; then
  for tilt in 75 88; do
    for turn in 0 90 180 270; do one top$tilt-unlit '&preset=high' '&lights=off' $tilt $turn 260 70; done
  done
fi
if [[ $stage == all || $stage == split ]]; then
  for turn in 45 135 225 315; do one high-noshadow '&preset=high' '' 8 $turn 260 70; done
fi
echo "exit $stage" >> $R/v3-done.log
