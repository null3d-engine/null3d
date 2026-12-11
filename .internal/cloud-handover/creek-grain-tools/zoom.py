# Side-by-side zoom of several captures: python3 zoom.py <out.png> <w> <h> x0,y0,x1,y1 <scale> <contrast> file...
import sys, numpy as np
sys.argv, args = sys.argv[:1], sys.argv[1:]
exec(open('/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-wobbegong/f1edd2aa-1ac9-4b37-862d-d6c012ea1ec5/scratchpad/creek-grain/figures.py').read().split('def main')[0])
out, w, h, box, s, k = args[0], int(args[1]), int(args[2]), args[3], int(args[4]), float(args[5])
x0, y0, x1, y1 = map(int, box.split(','))
tiles = []
for f in args[6:]:
    a = load(f, w, h)[y0:y1, x0:x1]
    m = a.mean()
    a = m + (a - m) * k
    tiles.append(np.repeat(np.repeat(a, s, 0), s, 1))
    tiles.append(np.full(((y1 - y0) * s, 4, 3), 20.0))
png(out, np.concatenate(tiles[:-1], 1))
