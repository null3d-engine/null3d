// How far the grass draws and casts its shadows, which `grass-reach-sketch.ts` draws. A limit in
// meters ends each of them with a fade, and a tuft that is too small in a view's own pixels draws
// nothing there. Every GPU path keeps the same limits.
import { expect, type Page, test } from '@playwright/test';
import { imageRuns, TIERS, type Tier } from '../lib/images.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

test.describe.configure({ mode: 'parallel' });

/** The height of the camera above the field, and the limit that the pages give, in meters. */
const HEIGHT = 10;
const [WIDTH, PIXEL_HEIGHT] = [960, 540];
const LIMIT = 13;
/** The pixels that a meter of the ground takes: the lens sees as far aside as it stands high. */
const SCALE = PIXEL_HEIGHT / 2 / HEIGHT;
/** The ground's circles, in meters from the middle: whole grass, grass that fades, and none. */
const WHOLE = 2.5;
const FADING = [5, 7.5] as const;
const GONE = 9.3;
/** The longest that one picture page may take. */
const PAGE_MS = 75_000;

/** How much darker than bare ground a pixel in a blade's soft shadow is. */
const SHADE = 6;

/** A picture of the field, four bytes to a pixel, and its width. */
interface Picture {
	readonly pixels: Uint8Array;
	readonly width: number;
}

/** True where a pixel shows a blade. The ground is red alone. */
const blade = ({ pixels }: Picture, at: number) => (pixels[at * 4 + 1] ?? 0) > 24;

/** Counts the pixels that pass a test between two distances from the picture's middle, in meters. */
function count({ pixels, width }: Picture, from: number, to: number, is: (at: number) => boolean) {
	const height = pixels.length / 4 / width;
	let found = 0;
	for (let at = 0; at < pixels.length / 4; at++) {
		const away = Math.hypot((at % width) - width / 2, Math.floor(at / width) - height / 2);
		if (away >= from * SCALE && away < to * SCALE && is(at)) found++;
	}
	return found;
}

/** The pixels of blades between two distances. */
const blades = (picture: Picture, from: number, to: number) =>
	count(picture, from, to, (at) => blade(picture, at));

/** The ground's pixels in shade between two distances, against `bare`, whose grass casts none. */
const shade = (picture: Picture, bare: Picture, from: number, to: number) =>
	count(
		picture,
		from,
		to,
		(at) =>
			!blade(picture, at) &&
			!blade(bare, at) &&
			(bare.pixels[at * 4] ?? 0) - (picture.pixels[at * 4] ?? 0) > SHADE,
	);

/** Draws one picture. */
async function draw(page: Page, tier: Tier, query: string): Promise<Picture> {
	const [run] = imageRuns([
		{
			name: `grass-reach-${query.replaceAll(/[=&]/g, '-')}`,
			sketch: `tests/pages/sketches/grass-reach-sketch.ts?${query}`,
			// The view that culls the blade list is the frame before's, so some frames pass first.
			hold: 0.2,
			tiers: [tier],
			size: [WIDTH, PIXEL_HEIGHT],
			switches: ['aa=none'],
		},
	]);
	if (!run) throw new Error('a sketch test has a run on its tier');
	const result = await loadResult(page, run.path, PAGE_MS);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return {
		pixels: new Uint8Array(Buffer.from(String(result.pixels), 'base64')),
		width: Number(result.width),
	};
}

/** The ways that each GPU path fills the rows: WebGL2 has no compute pass. */
const WAYS = TIERS.flatMap((tier) =>
	(tier === 'webgl2' ? ['views'] : ['list', 'views']).map((cull) => [tier, cull] as const),
);

for (const [tier, cull] of WAYS)
	testInOwnBrowser(
		`the grass ends at its draw distance with a fade on ${tier}, ${cull}`,
		async ({ page }) => {
			test.setTimeout(2 * PAGE_MS);
			const open = await draw(page, tier, `cull=${cull}`);
			const ended = await draw(page, tier, `cull=${cull}&draw=${LIMIT}`);
			expect(blades(open, GONE, 20), 'blades past the limit without one').toBeGreaterThan(2000);
			expect(blades(ended, GONE, 20), 'blades past the limit').toBe(0);
			expect(blades(ended, 0, WHOLE), 'the near grass').toBe(blades(open, 0, WHOLE));
			const fade = blades(ended, ...FADING) / blades(open, ...FADING);
			expect(fade, 'the share that stands in the fade').toBeGreaterThan(0.1);
			expect(fade, 'the share that stands in the fade').toBeLessThan(0.8);
		},
	);

for (const [tier, cull] of WAYS)
	testInOwnBrowser(
		`the shadows end at their own distance on ${tier}, ${cull}`,
		async ({ page }) => {
			test.setTimeout(3 * PAGE_MS);
			const bare = await draw(page, tier, `cull=${cull}&shadow=0.1`);
			const open = await draw(page, tier, `cull=${cull}`);
			const ended = await draw(page, tier, `cull=${cull}&shadow=${LIMIT}`);
			expect(shade(open, bare, GONE, 20), 'the shade past the limit without one').toBeGreaterThan(
				2000,
			);
			expect(shade(ended, bare, GONE, 20), 'the shade past the limit').toBe(0);
			const near = shade(open, bare, 0, WHOLE);
			expect(near, 'the near shade').toBeGreaterThan(50);
			expect(shade(ended, bare, 0, WHOLE), 'the near shade').toBe(near);
			expect(blades(ended, 0, 20), 'the blades').toBe(blades(open, 0, 20));
		},
	);

for (const [tier, cull] of WAYS)
	testInOwnBrowser(
		`a tuft that is too small to see draws nothing on ${tier}, ${cull}`,
		async ({ page }) => {
			test.setTimeout(2 * PAGE_MS);
			const near = await draw(page, tier, `look=far&fov=10&cull=${cull}`);
			const small = await draw(page, tier, `look=far&fov=90&cull=${cull}`);
			expect(blades(near, 0, 40), 'the patch through a long lens').toBeGreaterThan(300);
			expect(blades(small, 0, 40), 'the patch at under a pixel').toBe(0);
		},
	);

for (const [tier, cull] of WAYS)
	testInOwnBrowser(`a tuft under a texel casts no shadow on ${tier}, ${cull}`, async ({ page }) => {
		test.setTimeout(2 * PAGE_MS);
		const bare = await draw(page, tier, `cull=${cull}&map=coarse&shadow=0.1`);
		const coarse = await draw(page, tier, `cull=${cull}&map=coarse`);
		expect(shade(coarse, bare, 0, 20), 'the shade in a coarse map').toBe(0);
	});

for (const [tier, cull] of WAYS)
	testInOwnBrowser(
		`a shadow map counts its own texels, not the picture's, on ${tier}, ${cull}`,
		async ({ page }) => {
			test.setTimeout(2 * PAGE_MS);
			const bare = await draw(page, tier, `cull=${cull}&map=wide&shadow=0.1`);
			const wide = await draw(page, tier, `cull=${cull}&map=wide`);
			expect(shade(wide, bare, 0, 20), 'the shade in a large map').toBeGreaterThan(20_000);
		},
	);
