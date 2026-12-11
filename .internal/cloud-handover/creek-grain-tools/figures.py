# Figures of Creek's cloud grain: a picture against the reference, over the clouds' pixels.
# Usage: python3 figures.py <dir> <width> <height> <picture-label> <reference-label> <clear-label> [zoom x0,y0,x1,y1]
import sys, zlib, struct, json
import numpy as np

def load(path, w, h):
    if path.endswith('.f32'):
        return np.fromfile(path, dtype=np.float32).reshape(h, w, 4)[..., :3].astype(np.float64)
    return np.fromfile(path, dtype=np.uint8).reshape(h, w, 4)[..., :3].astype(np.float64)

def lum(img):
    return 0.2126 * img[..., 0] + 0.7152 * img[..., 1] + 0.0722 * img[..., 2]

def fine(l):
    d = np.zeros_like(l)
    s = sum(np.roll(np.roll(l, dy, 0), dx, 1) for dy in (-1, 0, 1) for dx in (-1, 0, 1)) / 9
    d[1:-1, 1:-1] = (l - s)[1:-1, 1:-1]
    return d

def dilate(mask, r):
    out = mask.copy()
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            out |= np.roll(np.roll(mask, dy, 0), dx, 1)
    return out

def png(path, rgb):
    h, w, _ = rgb.shape
    raw = b''.join(b'\x00' + np.clip(rgb[y], 0, 255).astype(np.uint8).tobytes() for y in range(h))
    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b''))

def rms(v, m):
    return float(np.sqrt(np.mean(v[m] ** 2))) if m.any() else float('nan')

def corr(v, m, dx, dy):
    a = v[: v.shape[0] - dy, : v.shape[1] - dx]
    b = v[dy:, dx:]
    ma = m[: v.shape[0] - dy, : v.shape[1] - dx] & m[dy:, dx:]
    return float(np.sum(a[ma] * b[ma]) / np.sqrt(max(np.sum(a[ma] ** 2) * np.sum(b[ma] ** 2), 1e-12)))

def main():
    d, w, h, pic, ref, clear = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4], sys.argv[5], sys.argv[6]
    P = load(f'{d}/{pic}.f32', w, h)
    R = load(f'{d}/{ref}.f32', w, h)
    C = load(f'{d}/{clear}.f32', w, h)
    import os
    moving = np.zeros((h, w), bool)
    if os.path.exists(f'{d}/{clear}-again.u8'):
        C2 = load(f'{d}/{clear}-again.u8', w, h)
        moving = dilate(np.abs(lum(C2) - lum(C)) > 1.0, 3)
    border = np.zeros((h, w), bool); border[1:-1, 1:-1] = True
    region = border & ~moving
    change = np.abs(lum(R) - lum(C))
    largest = np.percentile(change[region], 99)
    edges = region & (change > 0.05 * largest) & (change < 0.5 * largest)
    cloud = region & (change > 0.5)
    open_ = region & (change < 0.5)
    lp, lr = lum(P), lum(R)
    fp, fr = fine(lp), fine(lr)
    grain = fp - fr
    diff = float(np.sqrt(np.mean(((P - R) ** 2)[cloud])))
    out = {
        'picture': pic, 'reference': ref,
        'pixels': {'cloud': int(cloud.sum()), 'edges': int(edges.sum()), 'open': int(open_.sum()), 'moving': int(moving.sum())},
        'difference_rms_cloud': round(diff, 3),
        'difference_rms_edges': round(float(np.sqrt(np.mean(((P - R) ** 2)[edges]))), 3),
        'mean_shift_cloud': round(float(np.mean((lp - lr)[cloud])), 3),
        'fine_detail_edges': {'picture': round(rms(fp, edges), 3), 'reference': round(rms(fr, edges), 3)},
        'fine_ratio_edges': round(rms(fp, edges) / rms(fr, edges), 3),
        'fine_detail_cloud': {'picture': round(rms(fp, cloud), 3), 'reference': round(rms(fr, cloud), 3)},
        'fine_ratio_cloud': round(rms(fp, cloud) / rms(fr, cloud), 3),
        'grain_edges': round(rms(grain, edges), 3),
        'grain_cloud': round(rms(grain, cloud), 3),
        'grain_corr_down_across': [round(corr(grain, edges, 0, 2), 3), round(corr(grain, edges, 2, 0), 3)],
    }
    # Grain by rows of the picture, in eight bands, over the cloud's pixels.
    bands = []
    for k in range(8):
        m = cloud.copy(); m[: k * h // 8] = False; m[(k + 1) * h // 8 :] = False
        if m.sum() > 200:
            bands.append([k, int(m.sum()), round(rms(grain, m), 2), round(rms(fp, m), 2), round(rms(fr, m), 2), round(float(np.sqrt(np.mean(((P - R) ** 2)[m]))), 2)])
    out['bands_rows_cloud_grain_fineP_fineR_diff'] = bands
    print(json.dumps(out))
    tag = f'{pic}-vs-{ref}'
    g = np.clip(128 + grain * 16, 0, 255)
    png(f'{d}/{tag}-grain.png', np.stack([g, g, g], -1))
    m = np.zeros((h, w, 3)); m[edges] = [255, 160, 0]; m[open_ & ~edges] = [40, 40, 40]; m[moving] = [200, 0, 0]
    png(f'{d}/{tag}-masks.png', m)
    if len(sys.argv) > 7:
        x0, y0, x1, y1 = map(int, sys.argv[7].split(','))
        crop = lambda a: np.repeat(np.repeat(a[y0:y1, x0:x1], 3, 0), 3, 1)
        gap = np.full(((y1 - y0) * 3, 6, 3), 20.0)
        png(f'{d}/{tag}-zoom.png', np.concatenate([crop(P), gap, crop(R)], 1))

main()
