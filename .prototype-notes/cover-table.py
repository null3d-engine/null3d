# Builds the cover measure's tables from the runs' rows. For each plant, distance and material: the
# summed cover with each leaf map, how far the cover-keeping map moves it, and how much of the near
# crown's cover each one keeps, as cover times distance squared against the same crown at 30 m.
import json, glob, os
S = os.path.dirname(os.path.abspath(__file__))
rows = {}
for f in glob.glob(f'{S}/cover/*.jsonl'):
    for line in open(f):
        r = json.loads(line)
        if 'error' in r: continue
        material, leafmap = r['label'].split('-')
        rows[(r['kind'], r['dist'], material, leafmap)] = r
NAMES = {'olive': 'Olive', 'stone-pine': 'Stone pine'}
BASE = {'olive': 97, 'stone-pine': 156}
MAPS = ('built', 'plain', 'cover')
out = []
for material, title in (
    ('wind', 'Through the Island wind material, whose alpha grows in the smaller mip levels'),
    ('unlit', "Through the engine's plain cut-out"),
):
    out.append(f'\n**{title}.**\n')
    out.append('| Plant | Distance | × 100 px distance | As built | Ordinary mips (control) | Cover-keeping mips | Cover-keeping against as built | Kept of the 30 m crown: as built / ordinary / cover-keeping |')
    out.append('|---|---|---|---|---|---|---|---|')
    for kind in ('olive', 'stone-pine'):
        near = {name: rows.get((kind, 30, material, name)) for name in MAPS}
        dists = sorted({d for (k, d, m, _) in rows if k == kind and m == material and d != 30})
        for d in dists:
            got = {name: rows.get((kind, d, material, name)) for name in MAPS}
            cell = lambda r: '-' if r is None else f"{r['coverLinear']:.0f} ({r['cover']:.0f})"
            b, c = got['built'], got['cover']
            change = '-' if b is None or c is None else f"{(c['coverLinear'] / b['coverLinear'] - 1) * 100:+.1f}%"
            kept = []
            for name in MAPS:
                r, n = got[name], near[name]
                kept.append('-' if r is None or n is None else f"{r['coverLinear'] * d * d / (n['coverLinear'] * 900) * 100:.0f}%")
            out.append(f"| {NAMES[kind]} | {d} m | {d / BASE[kind]:.1f} | {cell(got['built'])} | {cell(got['plain'])} | {cell(c)} | {change} | {' / '.join(kept)} |")
    near_line = []
    for kind in ('olive', 'stone-pine'):
        n = [rows.get((kind, 30, material, name)) for name in MAPS]
        near_line.append(f"{NAMES[kind]} at 30 m: " + ' / '.join('-' if r is None else f"{r['coverLinear']:.0f}" for r in n))
    out.append('\nNear crowns (as built / ordinary / cover-keeping): ' + '; '.join(near_line) + '.')
print('\n'.join(out))
