// The weighted and moment transparency layers on a device or page with no HDR scene color. Their
// sums live in 16-bit float targets wherever the device draws into such targets, so the 8-bit path
// draws them too: WebGPU's with `hdr=off`, and WebGL2's on a device whose float targets are
// complete but read nothing back (`float-readback=off` reports one). The sums hold the surfaces'
// light, and the composite tone maps their average once, as HDR color's final pass does. Where the
// layer covers the whole pixel over a black background, the 8-bit picture then matches the HDR
// picture of the same path, within the dither (D-499). Summed colors that were each tone mapped
// first give another color there.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

interface Frame {
	error?: string;
	tier: string;
	hdr: boolean;
	pixels: string;
}

const [WIDTH, HEIGHT] = [320, 180];
const SKETCH = '/tests/pages/sketches/layer-average-sketch.ts';
/** The square at the frame's middle where all three panes overlap, as a share of each side. */
const MIDDLE = 0.08;
/** The most that a channel may differ there: the two paths' dithers. */
const MOST = 3;

/** Each GPU path's HDR page and its 8-bit page. */
const PATHS = [
	{ name: 'WebGPU', tier: 'webgpu', hdr: 'gpu=webgpu', eightBit: 'gpu=webgpu&hdr=off' },
	{ name: 'WebGL2', tier: 'webgl2', hdr: 'gpu=webgl2', eightBit: 'gpu=webgl2&float-readback=off' },
] as const;

/** The pixels of the scene with the page's `query`, in the layer of `mode`. */
async function draw(page: Page, query: string, mode: string, hdr: boolean, tier: string) {
	const sketch = encodeURIComponent(`${SKETCH}?mode=${mode}`);
	const moments = mode === 'moment' ? '&moments=on' : '';
	await page.goto(
		`image.html?${query}${moments}&antialias=none&hold=0&size=${WIDTH}x${HEIGHT}&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, 60_000);
	expect(frame.error).toBeUndefined();
	expect(frame.tier).toBe(tier);
	expect(frame.hdr).toBe(hdr);
	const pixels = Buffer.from(frame.pixels, 'base64');
	expect(pixels).toHaveLength(WIDTH * HEIGHT * 4);
	return pixels;
}

for (const path of PATHS)
	for (const mode of ['weighted', 'moment'] as const)
		test(`the ${mode} layer's average draws as on HDR color on ${path.name}'s 8-bit path`, async ({
			page,
		}) => {
			test.setTimeout(150_000);
			const hdr = await draw(page, path.hdr, mode, true, path.tier);
			const eightBit = await draw(page, path.eightBit, mode, false, path.tier);
			const half = Math.round((MIDDLE * Math.min(WIDTH, HEIGHT)) / 2);
			let most = 0;
			let brightest = 0;
			for (let y = HEIGHT / 2 - half; y < HEIGHT / 2 + half; y++)
				for (let x = WIDTH / 2 - half; x < WIDTH / 2 + half; x++)
					for (let c = 0; c < 3; c++) {
						const i = (y * WIDTH + x) * 4 + c;
						most = Math.max(most, Math.abs((hdr[i] ?? 0) - (eightBit[i] ?? 0)));
						brightest = Math.max(brightest, hdr[i] ?? 0);
					}
			console.log(`LAYER ${mode} on ${path.name}: the middle differs by at most ${most} of 255`);
			// The layer drew: the middle is no black background.
			expect(brightest).toBeGreaterThan(100);
			expect(most).toBeLessThanOrEqual(MOST);
		});
