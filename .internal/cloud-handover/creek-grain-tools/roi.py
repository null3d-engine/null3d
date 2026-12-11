# Grain figures inside boxes: python3 roi.py <w> <h> <reference.f32> <box x0,y0,x1,y1>[;box...] picture.f32...
import sys, numpy as np
args = sys.argv[1:]; sys.argv = sys.argv[:1]
exec(open('/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-wobbegong/f1edd2aa-1ac9-4b37-862d-d6c012ea1ec5/scratchpad/creek-grain/figures.py').read().split('def main')[0])
w, h, ref, boxes = int(args[0]), int(args[1]), args[2], args[3]
R = load(ref, w, h); fr = fine(lum(R))
for f in args[4:]:
    P = load(f, w, h); fp = fine(lum(P))
    row = [f.split('/')[-1]]
    for box in boxes.split(';'):
        x0, y0, x1, y1 = map(int, box.split(','))
        m = np.zeros((h, w), bool); m[y0:y1, x0:x1] = True
        d = float(np.sqrt(np.mean(((P - R) ** 2)[m])))
        row.append(f'[{box}] diff {d:.2f} shift {float(np.mean((lum(P)-lum(R))[m])):+.2f} fine {rms(fp, m):.2f}/{rms(fr, m):.2f}={rms(fp,m)/rms(fr,m):.2f} grain {rms(fp-fr, m):.2f}')
    print('  '.join(row))
