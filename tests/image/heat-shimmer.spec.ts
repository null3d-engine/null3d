// Heat shimmer from @null3d/particles. Hot air over a far road bends what the view shows through it,
// and only that: the near road, a post in front of the air, a mirror and the picture's edge keep
// their pixels. The ripples follow the sketch's clock. The spec compares held frames of one browser,
// so it needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_MS = 180_000;
/** The rows of the picture, from the top, that show the road and the wall through the hot air. */
const HOT_ROWS = [72, 114] as const;
/** The first row of the road that ends before the hot air. */
const NEAR_ROW = 118;
/** The least share of the hot rows' pixels that a strong shimmer changes. */
const LEAST_BENT = 0.15;
/** The least change of a pixel that counts, in steps of a color channel. */
const STEP = 12;
/**
 * The most that a pixel of the picture's edge may change. The effect fades its bend to nothing at
 * the edge, while FXAA blends the changed pixels beside it into the edge.
 */
const MOST_EDGE = 32;
/** The most post-coloured pixels that anti-aliasing may add beside the post. */
const MOST_GHOSTS = 8;
/** The strength that the tests draw at, so the bend spans more than a pixel of their small picture. */
const STRONG = 'heat=3';

/** The page's picture at a sketch time, with the sketch's switches and an anti-aliasing mode. */
async function drawn(page: Page, gpu: string, switches: string, hold = 1, aa = 'none') {
	const sketch = encodeURIComponent(`/tests/pages/sketches/heat-shimmer-sketch.ts?${switches}`);
	await page.goto(
		`/tests/pages/image.html?gpu=${gpu}&hold=${hold}&preset=high&antialias=${aa}&size=320x180&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	return { ...frame, pixels: Buffer.from(frame.pixels, 'base64') };
}

type Picture = Awaited<ReturnType<typeof drawn>>;

/** The largest change of a color channel at a pixel of two pictures. */
function change(a: Picture, b: Picture, x: number, y: number): number {
	const at = (y * a.width + x) * 4;
	return Math.max(
		...[0, 1, 2].map((c) => Math.abs((a.pixels[at + c] as number) - (b.pixels[at + c] as number))),
	);
}

/** Whether a pixel shows the red post in front of the hot air. */
function isPost(picture: Picture, x: number, y: number): boolean {
	const at = (y * picture.width + x) * 4;
	const [red, , blue] = picture.pixels.subarray(at, at + 3);
	return (red as number) > 2 * (blue as number) + 40;
}

/** Whether a pixel and its eight neighbours all show the post. Anti-aliasing blends the post's rim. */
function innerPost(picture: Picture, x: number, y: number): boolean {
	for (let dy = -1; dy <= 1; dy++)
		for (let dx = -1; dx <= 1; dx++) {
			const xx = x + dx;
			const yy = y + dy;
			if (xx < 0 || yy < 0 || xx >= picture.width || yy >= picture.height) return false;
			if (!isPost(picture, xx, yy)) return false;
		}
	return true;
}

/** The share of the pixels that the hot air shows which differ between two pictures. */
function bent(a: Picture, b: Picture): number {
	let count = 0;
	for (let y = HOT_ROWS[0]; y < HOT_ROWS[1]; y++)
		for (let x = 0; x < a.width; x++) if (change(a, b, x, y) > STEP) count++;
	return count / ((HOT_ROWS[1] - HOT_ROWS[0]) * a.width);
}

for (const gpu of ['webgpu', 'compat', 'webgl2']) {
	for (const aa of ['none', 'fxaa', 'msaa', 'taa'])
		test(`heat-shimmer: hot air bends what lies behind it alone, with ${aa} on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(PAGE_MS * 2);
			const mode = aa === 'taa' ? 'none' : aa;
			const more = aa === 'taa' ? '&taa=on' : '';
			const cool = await drawn(page, gpu, `cool=on${more}`, 1, mode);
			const hot = await drawn(page, gpu, `${STRONG}${more}`, 1, mode);
			const share = bent(cool, hot);
			let near = 0;
			let post = 0;
			let ghosts = 0;
			let edge = 0;
			for (let y = 0; y < hot.height; y++)
				for (let x = 0; x < hot.width; x++) {
					const off = change(cool, hot, x, y);
					if (y >= NEAR_ROW) near = Math.max(near, off);
					if (innerPost(cool, x, y)) post = Math.max(post, off);
					if (!isPost(cool, x, y) && isPost(hot, x, y)) ghosts++;
					if (x === 0 || x === hot.width - 1) edge = Math.max(edge, off);
				}
			console.log(
				`HEAT ${gpu} ${aa}: ${(100 * share).toFixed(1)}% bent, near ${near}, post ${post}, ghosts ${ghosts}, edge ${edge}`,
			);
			expect.soft(share).toBeGreaterThan(LEAST_BENT);
			expect.soft(near).toBeLessThanOrEqual(1);
			expect.soft(post).toBeLessThanOrEqual(STEP);
			expect.soft(ghosts).toBeLessThanOrEqual(MOST_GHOSTS);
			expect.soft(edge).toBeLessThanOrEqual(MOST_EDGE);
		});

	test(`heat-shimmer: the ripples follow the sketch's clock on ${gpu}`, async ({ page }) => {
		test.setTimeout(PAGE_MS * 2);
		const first = await drawn(page, gpu, STRONG);
		const same = await drawn(page, gpu, STRONG);
		const later = await drawn(page, gpu, STRONG, 1.5);
		expect(first.pixels.equals(same.pixels)).toBe(true);
		expect(bent(first, later)).toBeGreaterThan(LEAST_BENT);
	});

	test(`heat-shimmer: no strength draws the plain picture on ${gpu}`, async ({ page }) => {
		test.setTimeout(PAGE_MS * 2);
		const cool = await drawn(page, gpu, 'cool=on');
		const off = await drawn(page, gpu, 'heat=0');
		expect(cool.pixels.equals(off.pixels)).toBe(true);
	});
}
