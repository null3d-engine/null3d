#!/bin/zsh
# The checks for the builder's dithered build (server 7381), at six camera turns, as the lead's pass
# bar asks: a mean within 5%, each turn within 10%, and no step over 5% between neighbouring heights.
#   run-dither.sh <name> <step-high|heights|step-lowgl|main>  (run in that order; stop at a stage that fails)
# step-high, step-lowgl: cards unlit at the switch every 2 degrees from 10 to 34, on High, or on Low and WebGL2, with the
#          narrow-lens target on High.
# heights: High at 0, 15, 20, 30, 40 and 60 degrees: unlit cards, plain crowns near and at the switch,
#          the narrow-lens target; lit cards and plain crowns with the Island's 600 m shadow reach.
# main:    8 degrees, High, Low and WebGL2, at the switch and twice it: unlit and lit with the
#          Island's shadow reach, and the narrow-lens target.
# Each call draws one plant group for every pose in its variants, so a browser opens once a call.
S=/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
R=$S/review-far/runs
B=${1:?build name}
stage=${2:?stage}
T=stone-pine,olive,holm-oak,cypress
TURNS=(22.5 45 67.5 135 225 315)
sw() { bun $S/review-far/sweep.ts --server http://localhost:7381 "$@" >> $LOG 2>&1; }
# Variants for every turn: vars <prefix> <query> -> "prefix<turn>@7381=query&turn=<turn>;..."
vars() { local out=() t; for t in $TURNS; do out+=("$1$t@7381=$2&turn=$t"); done; print -r -- ${(j:;:)out}; }
if [[ $stage == step-high || $stage == step-lowgl ]]; then
  cfgs=('high|&preset=high|260|70|1')
  [[ $stage == step-lowgl ]] && cfgs=('low|&preset=low|150|40|0' 'gl|&preset=high&gpu=webgl2|260|70|0')
  for cfg in $cfgs; do
    IFS='|' read name extra td sd tgt <<< "$cfg"
    out=$R/$B-tiltstep-$name; LOG=$out.log
    vt=() vs=()
    for tilt in 10 12 14 16 18 20 22 24 26 28 30 32 34; do
      for t in $TURNS; do
        vt+=("card$tilt-$t@7381=mode=card&tilt=$tilt&turn=$t"); vs+=("card$tilt-$t@7381=mode=card&tilt=$tilt&turn=$t")
        if [[ $tgt == 1 ]]; then
          vt+=("tgt$tilt-$t@7381=mode=mesh&boost=off&fov=5.473&tilt=$tilt&turn=$t"); vs+=("tgt$tilt-$t@7381=mode=mesh&boost=off&fov=13.50&tilt=$tilt&turn=$t")
        fi
      done
    done
    sw --kinds $T --dists $td --base "$extra&lights=off" --variants "${(j:;:)vt}" --out $out-t.jsonl --png $out
    sw --kinds oleander --dists $sd --base "$extra&lights=off" --variants "${(j:;:)vs}" --out $out-s.jsonl --png $out
  done
  echo "exit $B $stage" >> $R/dither-done.log
fi
if [[ $stage == heights ]]; then
  for tilt in 0 15 20 30 40 60; do
    for light in 'unlit|&lights=off' 'litreach|&shadows=on&shadist=600'; do
      out=$R/$B-h$tilt-${light%%|*}; LOG=$out.log; q="&preset=high&tilt=$tilt${light#*|}"
      sw --kinds $T --dists 30,260 --base "$q" --variants "$(vars plain 'mode=mesh&boost=off')" --out $out-plain-t.jsonl --png $out
      sw --kinds oleander --dists 20,70 --base "$q" --variants "$(vars plain 'mode=mesh&boost=off')" --out $out-plain-s.jsonl --png $out
      sw --kinds $T --dists 260 --base "$q" --variants "$(vars card 'mode=card')" --out $out-card-t.jsonl --png $out
      sw --kinds oleander --dists 70 --base "$q" --variants "$(vars card 'mode=card')" --out $out-card-s.jsonl --png $out
    done
    out=$R/$B-t$tilt; LOG=$out.log; q="&preset=high&tilt=$tilt&lights=off"
    sw --kinds $T --dists 260 --base "$q" --variants "$(vars tgt 'mode=mesh&boost=off&fov=5.473')" --out $out-t.jsonl --png $out
    sw --kinds oleander --dists 70 --base "$q" --variants "$(vars tgt 'mode=mesh&boost=off&fov=13.50')" --out $out-s.jsonl --png $out
  done
  echo "exit $B heights" >> $R/dither-done.log
fi
if [[ $stage == main ]]; then
  for cfg in 'high|&preset=high|260,520|70,140|600|260|5.473|13.50' 'low|&preset=low|150|40|250|150|9.470|23.40' 'gl|&preset=high&gpu=webgl2|260,520|70,140|600|260|5.473|13.50'; do
    IFS='|' read name extra td sd reach tsw tf sf <<< "$cfg"
    for light in 'unlit|&lights=off' "litreach|&shadows=on&shadist=$reach"; do
      out=$R/$B-$name-${light%%|*}; LOG=$out.log; q="&tilt=8$extra${light#*|}"
      sw --kinds $T --dists 30,$td --base "$q" --variants "$(vars plain 'mode=mesh&boost=off')" --out $out-plain-t.jsonl --png $out
      sw --kinds oleander --dists 20,$sd --base "$q" --variants "$(vars plain 'mode=mesh&boost=off')" --out $out-plain-s.jsonl --png $out
      sw --kinds $T --dists $td --base "$q" --variants "$(vars card 'mode=card')" --out $out-card-t.jsonl --png $out
      sw --kinds oleander --dists $sd --base "$q" --variants "$(vars card 'mode=card')" --out $out-card-s.jsonl --png $out
    done
    out=$R/$B-t8-$name; LOG=$out.log; q="&tilt=8$extra&lights=off"
    sw --kinds $T --dists $tsw --base "$q" --variants "$(vars tgt "mode=mesh&boost=off&fov=$tf")" --out $out-t.jsonl --png $out
    sw --kinds oleander --dists ${sd%%,*} --base "$q" --variants "$(vars tgt "mode=mesh&boost=off&fov=$sf")" --out $out-s.jsonl --png $out
  done
  echo "exit $B main" >> $R/dither-done.log
fi
