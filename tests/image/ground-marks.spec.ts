// The ground marks add-on must press each mark at its own place in the world on every GPU path: a
// mirrored or turned map would put a print beside the foot that made it. The page shows the map from
// above in live frames, and the spec reads the depth and the rim at places it names in meters. It
// needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	tier: string;
	pixels: string;
	width: number;
	height: number;
}

const SIZE = 256;
/** Below this a value is bare ground: the picture's rounding may lift black by a step. */
const BARE = 3;

/** Draws one case, and gives a reader of its map: the depth and the rim at a place, from 0 to 255. */
async function map(page: Page, gpu: string, name: string) {
	await page.goto(`ground-marks.html?gpu=${gpu}&case=${name}`);
	const frame = await pageResult<Frame>(page, 40_000);
	expect(frame.error).toBeUndefined();
	expect(frame.tier).toBe(gpu === 'compat' ? 'webgpu-compat' : gpu);
	expect([frame.width, frame.height]).toEqual([SIZE, SIZE]);
	const pixels = Buffer.from(frame.pixels, 'base64');
	return (x: number, z: number) => {
		const [column, row] = [x, z].map((at) => Math.floor((at / 4 + 0.5) * SIZE)) as [number, number];
		const at = (row * SIZE + column) * 4;
		return { depth: pixels[at] as number, rim: pixels[at + 1] as number };
	};
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`ground-marks: feet and wheels press where they stand on ${gpu}`, async ({ page }) => {
		test.setTimeout(180_000);
		const foot = await map(page, gpu, 'foot');
		expect(foot(1, 0.5).depth).toBeGreaterThan(240);
		// The sole points along z, so its toe is pressed and the ground beside it is not.
		expect(foot(1, 0.72).depth).toBeGreaterThan(200);
		expect(foot(1.3, 0.5).depth).toBeLessThan(BARE);
		expect(foot(1.18, 0.5).rim).toBeGreaterThan(60);
		// Nothing lies where a mirrored or a turned map would show the sole.
		for (const [x, z] of [
			[-1, 0.5],
			[1, -0.5],
			[-1, -0.5],
			[0.5, 1],
		] as const)
			expect(Math.max(foot(x, z).depth, foot(x, z).rim)).toBeLessThan(BARE);

		const wheel = await map(page, gpu, 'wheel');
		// The track runs unbroken from the first place to the last. Its ribs vary its depth.
		const along = Array.from({ length: 91 }, (_, k) => wheel(-0.7 + k / 64, -1).depth);
		expect(Math.min(...along)).toBeGreaterThan(120);
		expect(Math.max(...along) - Math.min(...along)).toBeGreaterThan(20);
		// No rim of an earlier step is left standing across the track.
		for (let k = 0; k <= 90; k++) expect(wheel(-0.7 + k / 64, -1).rim).toBeLessThan(12);
		expect(wheel(0, -1.18).rim).toBeGreaterThan(60);
		expect(wheel(0, 1).depth).toBeLessThan(BARE);

		const start = await map(page, gpu, 'start');
		expect(start(-1, 1).depth).toBeGreaterThan(240);
		expect(start(1, -1).depth).toBeLessThan(BARE);

		const heal = await map(page, gpu, 'heal');
		expect(heal(1, 0.5).depth).toBeLessThan(foot(1, 0.5).depth - 40);
	});
