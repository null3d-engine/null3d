// Fog in the sky's colour: with a physical sky, the fog's colour in each direction is the clear
// sky's colour in that direction, not one constant colour. A sky with its whole share of fog is
// compared with the same sky unfogged, near the horizon at several sun directions and under the
// moon; a far unlit wall that takes the fog as a surface does is compared with the fogged sky above
// it. Where the fog has no sky colour to take (the Low preset's stand-in sky, aerial perspective
// off, the analytic sky), the fog keeps its own one colour in every direction. Needs no reference
// picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	tier: string;
	width: number;
	height: number;
	pixels: string;
}

const PAGE_MS = 180_000;
/** The rows above the horizon that hold clear sky, with no ground or sun disc: 0.3 to 1.1 degrees. */
const SKY_ROWS = [170, 178] as const;
/** The columns of three blocks across the view. */
const BLOCKS = [
	[40, 200],
	[240, 400],
	[440, 600],
] as const;
/** The rows of the far wall, and the block of the fogged sky in the same direction. */
const WALL_ROWS = [148, 158] as const;
const CENTER = [240, 400] as const;
/** The sun directions, as azimuth from +X toward +Z and height in degrees. */
const SUNS = [
	{ sun: 270, elev: 8, moon: false },
	{ sun: 120, elev: 8, moon: false },
	{ sun: 30, elev: 35, moon: false },
	{ sun: 250, elev: 30, moon: true },
] as const;
/** Skies that draw no physical sky, where the fog keeps its own constant colour. */
const FALLBACKS = [
	{ name: 'Low preset', query: 'preset=low&sun=270&elev=8' },
	{ name: 'aerial perspective off', query: 'sun=270&elev=8&aerial=0' },
	{ name: 'analytic sky', query: 'sun=270&elev=8&sky=analytic' },
] as const;
/** The encoded fog colour that the fog's grey `#808080` takes. */
const FOG_GREY = [128, 128, 128] as const;

/** The mean encoded color of the pixels in `rows` by `columns`. */
function block(
	{ width, height, pixels }: Frame,
	rows: readonly [number, number],
	columns: readonly [number, number],
): number[] {
	const bytes = Buffer.from(pixels, 'base64');
	const sum = [0, 0, 0];
	let count = 0;
	for (let y = rows[0]; y < rows[1] && y < height; y++)
		for (let x = columns[0]; x < columns[1] && x < width; x++) {
			const at = (y * width + x) * 4;
			for (let c = 0; c < 3; c++) sum[c] = (sum[c] as number) + (bytes[at + c] as number);
			count++;
		}
	return sum.map((v) => v / Math.max(count, 1));
}

/** The mean absolute difference of two colors' channels, in levels of 255. */
function apart(a: readonly number[], b: readonly number[]): number {
	return (
		(Math.abs((a[0] as number) - (b[0] as number)) +
			Math.abs((a[1] as number) - (b[1] as number)) +
			Math.abs((a[2] as number) - (b[2] as number))) /
		3
	);
}

async function draw(page: Page, gpu: string, query: string): Promise<Frame> {
	await page.goto(`fog-sky.html?gpu=${gpu}&${query}`);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	return frame;
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const { sun, elev, moon } of SUNS)
		test(`the fog matches the sky near the horizon under the ${moon ? 'moon' : 'sun'} at ${sun} degrees on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(4 * PAGE_MS);
			const light = `sun=${sun}&elev=${elev}${moon ? '&moon=1' : ''}`;
			const off = await draw(page, gpu, light);
			const on = await draw(page, gpu, `${light}&fog=on`);
			const clear = [
				block(off, SKY_ROWS, BLOCKS[0]),
				block(off, SKY_ROWS, BLOCKS[1]),
				block(off, SKY_ROWS, BLOCKS[2]),
			] as const;
			const fogged = [
				block(on, SKY_ROWS, BLOCKS[0]),
				block(on, SKY_ROWS, BLOCKS[1]),
				block(on, SKY_ROWS, BLOCKS[2]),
			] as const;
			console.log(
				`FOGSKY ${gpu} ${moon ? 'moon' : 'sun'} ${sun} elev ${elev}: off ${clear[0].map((v) => v.toFixed(1))} | ${clear[1].map((v) => v.toFixed(1))} | ${clear[2].map((v) => v.toFixed(1))}; fogged ${fogged[0].map((v) => v.toFixed(1))} | ${fogged[1].map((v) => v.toFixed(1))} | ${fogged[2].map((v) => v.toFixed(1))}`,
			);
			expect(
				apart(fogged[0], clear[0]),
				'fog colour at block 0 matches the clear sky',
			).toBeLessThan(8);
			expect(
				apart(fogged[1], clear[1]),
				'fog colour at block 1 matches the clear sky',
			).toBeLessThan(8);
			expect(
				apart(fogged[2], clear[2]),
				'fog colour at block 2 matches the clear sky',
			).toBeLessThan(8);
			// One constant fog colour would give the same block everywhere; the sky varies across
			// the view as the light moves.
			const spread = Math.max(apart(fogged[0], fogged[2]), apart(fogged[0], fogged[1]));
			console.log(`FOGSKY ${gpu} ${moon ? 'moon' : 'sun'} ${sun} spread ${spread.toFixed(2)}`);
			expect(spread, 'the fogged sky keeps the sky’s direction').toBeGreaterThan(1.5);
			// The far wall takes the surface fog, which is the sky's colour in its direction too.
			const wall = await draw(page, gpu, `${light}&fog=on&wall=1`);
			const wallColor = block(wall, WALL_ROWS, CENTER);
			const skyColor = block(on, WALL_ROWS, CENTER);
			console.log(
				`FOGSKY ${gpu} ${moon ? 'moon' : 'sun'} ${sun} wall ${wallColor.map((v) => v.toFixed(1))} sky ${skyColor.map((v) => v.toFixed(1))}`,
			);
			expect(apart(wallColor, skyColor), 'the far wall takes the sky’s colour').toBeLessThan(6);
		});

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const { name, query } of FALLBACKS)
		test(`the fog keeps its own colour with ${name} on ${gpu}`, async ({ page }) => {
			test.setTimeout(3 * PAGE_MS);
			const clear = await draw(page, gpu, query);
			const on = await draw(page, gpu, `${query}&fog=on`);
			const fogged = [
				block(on, SKY_ROWS, BLOCKS[0]),
				block(on, SKY_ROWS, BLOCKS[1]),
				block(on, SKY_ROWS, BLOCKS[2]),
			] as const;
			const changed = Math.max(
				apart(fogged[0], block(clear, SKY_ROWS, BLOCKS[0])),
				apart(fogged[1], block(clear, SKY_ROWS, BLOCKS[1])),
				apart(fogged[2], block(clear, SKY_ROWS, BLOCKS[2])),
			);
			console.log(
				`FOGSKY ${gpu} ${name}: fogged ${fogged[0].map((v) => v.toFixed(1))} | ${fogged[1].map((v) => v.toFixed(1))} | ${fogged[2].map((v) => v.toFixed(1))}, changed ${changed.toFixed(1)}`,
			);
			// The fog takes no sky colour, so its whole background share is its own grey.
			for (const color of fogged)
				expect(apart(color, FOG_GREY), 'fog keeps its own colour').toBeLessThan(4);
			expect(
				Math.max(apart(fogged[0], fogged[1]), apart(fogged[0], fogged[2])),
				'the fallback fog is one colour in every direction',
			).toBeLessThan(1.5);
			expect(changed, 'the fog still draws over the sky').toBeGreaterThan(10);
		});
