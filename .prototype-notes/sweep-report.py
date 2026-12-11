"""Reads the smoothness sweep and writes the step table (markdown) and a small-multiples SVG.

Usage: python3 sweep-report.py <sweep dir> <svg out>
"""
import json
import statistics as st
import sys
from pathlib import Path

root = Path(sys.argv[1])
svg_out = Path(sys.argv[2])
VERSIONS = [
    ('full', 'Full leaves only', '#257de0', ''),
    ('thin', 'Thinning', '#f47230', ''),
    ('groups', 'Group cards', '#00b894', '6 4'),
]
# Thinning draws widest and first, so the full leaves' line shows on top of it where the two agree.
WIDTH = {'full': 2, 'thin': 5, 'groups': 2}
ORDER = ['thin', 'groups', 'full']
KINDS = ['stone-pine', 'olive', 'holm-oak', 'cypress', 'oleander']
NAMES = {'stone-pine': 'Stone pine', 'olive': 'Olive', 'holm-oak': 'Holm oak', 'cypress': 'Cypress', 'oleander': 'Oleander'}

rows = {}
for key, *_ in VERSIONS:
    path = root / f'{key}.jsonl'
    if not path.exists():
        continue
    for line in path.read_text().splitlines():
        r = json.loads(line)
        if 'massD2' not in r:
            continue
        rows.setdefault((key, r['kind']), {})[r['dist']] = r


def series(key, kind, field):
    got = rows.get((key, kind), {})
    return [(d, got[d][field]) for d in sorted(got)]


def base(kind):
    full = [v for _, v in series('full', kind, 'massD2')]
    return st.median(full) if full else 1.0


def steps(points, relative):
    out = []
    for (d0, a), (d1, b) in zip(points, points[1:]):
        change = abs(b - a) / max((a + b) / 2, 1e-9) * 100 if relative else abs(b - a)
        out.append((change, d0, d1))
    return out


def against_full(key, kind, field):
    """The version's figure less (luminance) or over (mass) the full leaves' at each shared distance."""
    full = dict(series('full', kind, field))
    own = series(key, kind, field)
    if field == 'massD2':
        return [(d, v / full[d] * 100) for d, v in own if d in full]
    return [(d, v - full[d]) for d, v in own if d in full]


def cell(points, relative, unit):
    got = steps(points, relative)
    if not got:
        return '-', '-'
    top = max(got)
    return f'{top[0]:.1f}{unit}', f'{top[1]}-{top[2]} m'


print('| Plant | Version | Mass x d²: largest step | at | Luminance: largest step | at | Against full leaves: largest mass step | Against full leaves: largest luminance step |')
print('|---|---|---|---|---|---|---|---|')
for kind in KINDS:
    for key, label, *_ in VERSIONS:
        if not series(key, kind, 'massD2'):
            continue
        m, m_at = cell(series(key, kind, 'massD2'), True, '%')
        l, l_at = cell(series(key, kind, 'lum'), False, '')
        if key == 'full':
            dm, dl = '-', '-'
        else:
            dm_, dm_at = cell(against_full(key, kind, 'massD2'), False, ' pts')
            dl_, dl_at = cell(against_full(key, kind, 'lum'), False, '')
            dm, dl = f'{dm_} ({dm_at})', f'{dl_} ({dl_at})'
        print(f'| {NAMES[kind]} | {label} | {m} | {m_at} | {l} | {l_at} | {dm} | {dl} |')

# Small multiples: one row per plant, mass x d² (as a share of the full leaves' median) on the
# left and the leaves' mean luminance on the right, each panel on its own axis.
W, H = 1280, 1180
left, top, gap_x, gap_y = 70, 70, 90, 34
cols, rows_n = 2, len(KINDS)
pw = (W - left - 30 - gap_x) / cols
ph = (H - top - 50 - gap_y * (rows_n - 1)) / rows_n
D0, D1 = 20, 300
out = [
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" '
    'font-family="-apple-system, Helvetica, Arial, sans-serif" font-size="12">',
    f'<rect width="{W}" height="{H}" fill="#ffffff"/>',
    f'<text x="{left}" y="24" font-size="16" fill="#1a1a1a">One plant alone, 20 to 300 m, shadows on, High preset</text>',
]
lx = left
for key, label, color, dash in VERSIONS:
    out.append(
        f'<line x1="{lx}" y1="44" x2="{lx + 26}" y2="44" stroke="{color}" stroke-width="{WIDTH[key]}" '
        f'stroke-dasharray="{dash}"/><text x="{lx + 32}" y="48" fill="#3d3d3d">{label}</text>'
    )
    lx += 60 + len(label) * 7
for r, kind in enumerate(KINDS):
    b = base(kind)
    for c, (field, title) in enumerate([('massD2', 'mass x distance², % of full leaves'), ('lum', 'mean luminance')]):
        x0 = left + c * (pw + gap_x)
        y0 = top + r * (ph + gap_y)
        values = []
        for key, *_ in VERSIONS:
            values += [v / b * 100 if field == 'massD2' else v for _, v in series(key, kind, field)]
        if not values:
            continue
        lo, hi = min(values), max(values)
        pad = (hi - lo) * 0.08 or 1
        lo, hi = lo - pad, hi + pad
        sx = lambda d: x0 + (d - D0) / (D1 - D0) * pw
        sy = lambda v: y0 + ph - (v - lo) / (hi - lo) * ph
        out.append(f'<text x="{x0}" y="{y0 - 6}" fill="#1a1a1a">{NAMES[kind]}: {title}</text>')
        for i in range(3):
            v = lo + (hi - lo) * (i + 0.5) / 3
            out.append(f'<line x1="{x0}" y1="{sy(v):.1f}" x2="{x0 + pw}" y2="{sy(v):.1f}" stroke="#ececec"/>')
            out.append(f'<text x="{x0 - 6}" y="{sy(v) + 4:.1f}" text-anchor="end" fill="#6b6b6b">{v:.0f}</text>')
        out.append(f'<line x1="{x0}" y1="{y0 + ph}" x2="{x0 + pw}" y2="{y0 + ph}" stroke="#bdbdbd"/>')
        if r == rows_n - 1:
            for d in range(50, 301, 50):
                out.append(f'<text x="{sx(d):.1f}" y="{y0 + ph + 16}" text-anchor="middle" fill="#6b6b6b">{d} m</text>')
        for key, label, color, dash in sorted(VERSIONS, key=lambda v: ORDER.index(v[0])):
            pts = [(sx(d), sy(v / b * 100 if field == 'massD2' else v)) for d, v in series(key, kind, field)]
            if pts:
                path = ' '.join(f'{x:.1f},{y:.1f}' for x, y in pts)
                out.append(
                    f'<polyline points="{path}" fill="none" stroke="{color}" stroke-width="{WIDTH[key]}" '
                    f'stroke-dasharray="{dash}" stroke-linejoin="round"/>'
                )
out.append('</svg>')
svg_out.write_text('\n'.join(out))
