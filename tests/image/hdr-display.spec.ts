// Light brighter than white on an HDR screen. The page draws panels from a quarter of white to 64
// times white, with `?hdr-display=on` for an HDR screen and without it. Panels up to white must
// keep every pixel within a step of 8 bits, so an HDR screen changes no more of the picture than
// its bright light. Panels past white must show brighter than the screen's white, and the brightest
// at the engine's default of four times white. The held frame's facts hold the brightest channel
// that the canvas got, since the picture's 8 bits end at white. WebGL2 has no such canvas, so there
// the switch changes nothing.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';
import { LIGHTS, PANELS, SIZE } from '../pages/lib/hdr-display.ts';

test.describe.configure({ mode: 'parallel' });

/** Four times white, encoded as sRGB, which is the brightest value without a page's own. */
const FOUR_TIMES_WHITE = 1.055 * 4 ** (1 / 2.4) - 0.055;

interface Frame {
	error?: string;
	hdrDisplay: boolean;
	width: number;
	pixels: string;
	brightest?: number;
}

async function draw(page: Page, gpu: string, query: string, sketchQuery = '') {
	const sketch = encodeURIComponent(`/tests/pages/sketches/hdr-display-sketch.ts${sketchQuery}`);
	await page.goto(
		`image.html?gpu=${gpu}&size=${SIZE.join('x')}&hold=0&digest=on&sketch=${sketch}${query}`,
	);
	const frame = await pageResult<Frame>(page, 120_000);
	expect(frame.error).toBeUndefined();
	return { ...frame, pixels: new Uint8Array(Buffer.from(frame.pixels, 'base64')) };
}

/** The pixels of the inside of a panel, well away from its edges. */
function panel(frame: { width: number; pixels: Uint8Array }, row: number, column: number) {
	const out: number[] = [];
	const [cx, cy] = [column * 48 + 24, row * 48 + 24];
	for (let y = cy - 8; y < cy + 8; y++)
		for (let x = cx - 8; x < cx + 8; x++) {
			const at = 4 * (y * frame.width + x);
			out.push(...frame.pixels.subarray(at, at + 3));
		}
	return out;
}

const mean = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length;

/** The page's own switches, and what each adds to the test's name. */
const PAGES = [
	{ sketch: '', name: '' },
	{ sketch: '?steps=on', name: ', after every step of the picture' },
	{ sketch: '?preset=low', name: ', after a change of the preset' },
] as const;

/** The brightest channel of each pixel. */
const brightestOf = (values: readonly number[]) =>
	Array.from({ length: values.length / 3 }, (_, k) => Math.max(...values.slice(3 * k, 3 * k + 3)));

for (const { sketch, name: also } of PAGES)
	test(`an HDR screen shows light past white brighter, and all other light as before${also}`, async ({
		page,
	}) => {
		test.setTimeout(300_000);
		const steps = sketch === '?steps=on';
		const plain = await draw(page, 'webgpu', '', sketch);
		const bright = await draw(page, 'webgpu', '&hdr-display=on', sketch);
		expect(plain.hdrDisplay).toBe(false);
		expect(plain.brightest).toBeUndefined();
		expect(bright.hdrDisplay).toBe(true);
		expect(bright.brightest).toBeGreaterThan(FOUR_TIMES_WHITE - 0.05);
		expect(bright.brightest).toBeLessThanOrEqual(FOUR_TIMES_WHITE + 0.01);
		for (const row of PANELS.hues.keys())
			for (const [column, light] of LIGHTS.entries()) {
				const [before, after] = [panel(plain, row, column), panel(bright, row, column)];
				const name = `row ${row}, ${light} times white`;
				// Bloom lifts a panel's light a little past its own, so there the panel at white may move.
				if (light < 1 || (light === 1 && !steps)) {
					// The canvas in floats keeps what 8 bits round away, so a value on the edge between two
					// steps may read as the other one.
					const most = Math.max(...after.map((value, k) => Math.abs(value - (before[k] ?? 0))));
					expect(most, name).toBeLessThanOrEqual(1);
					expect(Math.abs(mean(after) - mean(before)), name).toBeLessThan(0.5);
				} else if (light > 1) {
					// A capture dims light past white to white, so its brightest channel is full there.
					expect(mean(brightestOf(after)), name).toBeGreaterThan(254.5);
					if (light === 2 && !steps) expect(mean(brightestOf(before)), name).toBeLessThan(254.5);
				}
			}
	});

test('a WebGL2 canvas keeps its picture, and says that it shows no light past white', async ({
	page,
}) => {
	test.setTimeout(180_000);
	const plain = await draw(page, 'webgl2', '');
	const asked = await draw(page, 'webgl2', '&hdr-display=on');
	expect(asked.hdrDisplay).toBe(false);
	expect(asked.brightest).toBeUndefined();
	expect(Buffer.from(asked.pixels).equals(Buffer.from(plain.pixels))).toBe(true);
});
