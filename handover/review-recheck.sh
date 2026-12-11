#!/bin/zsh
# Reruns the reviewer's browser rechecks against the dev server on port 7390, tagged by $1.
S=/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
TAG=${1:-recheck}
cd /Users/ram/orca/workspaces/null3d/encantado
run() {
	local log=$S/review-$TAG-$1.log
	SHOTS=$S/shots TAG=$TAG-$1 EXTRA="$2" bun $S/review-cards-run.ts $S/review-leaf-thin-engine http://localhost:7390 ${=3} > $log 2>&1
	grep -o '^\(webgpu\|webgl2\) [0-9]*\|"afterPlan":[0-9]*,"afterMove":[0-9]*,"brights":\[[0-9,]*\]\|\["tris",{[^}]*}\]' $log | awk -v t=$1 '/^(webgpu|webgl2) /{if(l)print l; l=t" "$0; next}{l=l" "$0} END{if(l)print l}'
	grep -i "page error\|Timeout" $log | cut -c1-200 | head -2
}
# A crown made in code: green pixels after its plan, then after its positions are written back.
run vanish '' '60 15'
run vanish-plain '&plain=1' '60 15'
run inst '&inst=40' 20
run inst-plain '&inst=40&plain=1' 20
run few '&cards=8' 15
# A spot light's shadow after the camera walks from 150 m to 15 m, against a fresh start at 15 m.
run spotwalk-cards '&spot=1&walk=15&shot=1' 150
run spotfresh-cards '&spot=1&shot=1' 15
run spotwalk-plain '&spot=1&walk=15&plain=1' 150
run sunwalk-cards '&sun=1&walk=15' 150
run sunfresh-cards '&sun=1' 15
# Triangles per frame of 25 crowns under a moving lamp, with and without the lamp's shadow.
run grove-cards-lamp '&grove=5&cards=3000' '150 40'
run grove-cards-nolamp '&grove=5&cards=3000&lampshadows=0' '150 40'
run grove-plain-lamp '&grove=5&cards=3000&plain=1' '150 40'
run grove-plain-nolamp '&grove=5&cards=3000&plain=1&lampshadows=0' '150 40'
# A custom material with its own vertex code on a crown of cards: cut-out, then opaque, against the
# standard material and the crown without cards.
run custom-mask '&custom=mask&uvs=1' '20 80 160'
run custom-opaque '&custom=opaque&uvs=1' '20 80 160'
run standard-cards '&uvs=1' '20 80 160'
run custom-mask-plain '&custom=mask&plain=1&uvs=1' '20 80 160'
