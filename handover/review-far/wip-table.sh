#!/bin/zsh
# Prints, for each path of the sweep, both mass measures of the card and the crowns against the
# plain crown near, and the boxes at the switch.
S=/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad
cd $S/review-far
for name in "$@"; do
  for f in trees shrubs; do [ -f runs/wip-$name-$f.jsonl ] && bun lin.ts runs/wip-$name-$f.jsonl runs/wip-$name; done > runs/wip-$name-lin.jsonl
  python3 - $name <<'PY'
import json,collections,sys
name=sys.argv[1]
S='/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far/runs'
d=collections.defaultdict(dict); box=collections.defaultdict(dict)
for line in open(f'{S}/wip-{name}-lin.jsonl'):
    r=json.loads(line); d[(r['kind'],r['dist'])][r['variant']]=r
for part in ('trees','shrubs'):
    try:
        for line in open(f'{S}/wip-{name}-{part}.jsonl'):
            r=json.loads(line)
            if 'box' in r: box[(r['kind'],r['dist'])][r['variant']]=r['box']
    except FileNotFoundError: pass
print(f'== {name}: % against the plain crown near; linear (sRGB)')
for k in ['olive','stone-pine','cypress','holm-oak','oleander']:
    ds=sorted(dist for (kk,dist) in d if kk==k)
    if len(ds)<2: continue
    near,sw,far=(ds+[ds[-1]])[:3]
    t=d[(k,near)]['plain']
    def pc(v,dist,m): 
        r=d[(k,dist)].get(v); return f"{100*(r[m]/t[m]-1):+.0f}" if r else '-'
    row=lambda v,dist: f"{pc(v,dist,'linear')} ({pc(v,dist,'srgb')})"
    print(f"{k:10s} target {t['linear']:.2f} ({t['srgb']:.2f}) | card near {row('card',near)} switch {row('card',sw)} far {row('card',far)} | hard switch {row('cardHard',sw)} far {row('cardHard',far)} | plain switch {row('plain',sw)} far {row('plain',far)} | island near {row('island',near)} switch {row('island',sw)} | box switch card {box[(k,sw)].get('card')} plain {box[(k,sw)].get('plain')} island {box[(k,sw)].get('island')}")
PY
done
