// Cards draw in their tint, and crowns that meet show it as their meshes do: the page draws a red and
// a green crown that grow into each other, as cards and as meshes, from every side and from above,
// and both pictures show the same crown at almost every pixel. The spec needs no reference picture.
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
/** The views: the camera's angles, its distance, and how far off the picture's middle it looks. */
const VIEWS: Record<string, string> = {
	level: 'el=3&az=20',
	climbing: 'el=30&az=70',
	high: 'el=55&az=200',
	above: 'el=89.9&az=20',
	near: 'el=20&az=20&far=16',
	edge: 'el=20&az=20&far=16&pan=0.8',
};

type Counts = Record<'red' | 'green' | 'blue', number> & { mask: Uint8Array };

/** The page's picture with these switches. */
async function drawn(page: Page, gpu: string, switches: string) {
	const sketch = encodeURIComponent(`/tests/pages/sketches/impostor-depth-sketch.ts?${switches}`);
	await page.goto(
		`/tests/pages/image.html?gpu=${gpu}&hold=0&preset=high&size=320x240&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	return Buffer.from(frame.pixels, 'base64');
}

/** Which object each pixel shows, by its strongest color channel, and how many each one has. */
async function owners(page: Page, gpu: string, switches: string): Promise<Counts> {
	const pixels = await drawn(page, gpu, switches);
	const mask = new Uint8Array(pixels.length / 4);
	const count = [0, 0, 0, 0];
	for (let i = 0; i < mask.length; i++) {
		const channels = [0, 1, 2].map((c) => pixels[i * 4 + c] as number);
		const most = Math.max(...channels);
		const owner = most > 60 ? channels.indexOf(most) + 1 : 0;
		mask[i] = owner;
		count[owner] = (count[owner] as number) + 1;
	}
	return { red: count[1] as number, green: count[2] as number, blue: count[3] as number, mask };
}

/** The pixels that both pictures cover with a crown, but not with the same one, as a share. */
function swapped(a: Counts, b: Counts): number {
	let both = 0;
	let other = 0;
	for (let i = 0; i < a.mask.length; i++) {
		if (!a.mask[i] || !b.mask[i]) continue;
		both++;
		if (a.mask[i] !== b.mask[i]) other++;
	}
	expect(both).toBeGreaterThan(300);
	return other / both;
}

/** The pixels that one of the pictures covers and the other does not, as a share. */
function outline(a: Counts, b: Counts): number {
	let covered = 0;
	let off = 0;
	for (let i = 0; i < a.mask.length; i++) {
		if (b.mask[i]) covered++;
		if (!a.mask[i] !== !b.mask[i]) off++;
	}
	return off / covered;
}

for (const gpu of ['webgpu', 'compat', 'webgl2']) {
	test(`impostor-depth: crowns that meet draw in their own tints on ${gpu}`, async ({ page }) => {
		test.setTimeout(PAGE_MS * 3);
		for (const [name, view] of Object.entries(VIEWS)) {
			const card = await owners(page, gpu, view);
			const mesh = await owners(page, gpu, `${view}&as=mesh`);
			const cut = swapped(card, mesh);
			const off = outline(card, mesh);
			console.log(
				`DEPTH ${gpu} ${name}: other crown ${(100 * cut).toFixed(1)}%, outline off ${(100 * off).toFixed(1)}%`,
			);
			expect.soft(cut, `${name} cut`).toBeLessThan(0.05);
			expect.soft(off, `${name} outline`).toBeLessThan(0.1);
		}
	});
}
