// A near card moves its corners to the depth that its atlas stores, so it stands in the scene as its
// mesh does: crowns that grow into each other cut along their shapes, and an object shows in front
// of a crown and hides inside it where it does with the mesh. The card's outline stays where the
// flat picture puts it, from above and at the picture's edge too, and the depth pass and the color
// pass keep the same pixels. A mirror shows the crowns as it shows their meshes. A lamp's shadows see
// the flat card. The page draws two round crowns as cards and as meshes. The spec needs no reference
// picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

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

/** The views that show the crowns in a mirror below them. */
const MIRROR_VIEWS: Record<string, string> = {
	level: 'el=8&az=20',
	climbing: 'el=25&az=70',
	near: 'el=20&az=200&far=16',
};

type Counts = Record<'red' | 'green' | 'blue', number> & { mask: Uint8Array };

/** The page's picture with these switches. */
async function drawn(
	page: Page,
	gpu: string,
	switches: string,
	pageSwitches = '',
	waitMs = PAGE_MS,
) {
	const sketch = encodeURIComponent(`/tests/pages/sketches/impostor-depth-sketch.ts?${switches}`);
	await page.goto(
		`/tests/pages/image.html?gpu=${gpu}&hold=0&preset=high&size=320x240${pageSwitches}&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, waitMs);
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

/** The same picture's lower half, where a mirror shows the crowns. */
function lowerHalf(counts: Counts): Counts {
	return { ...counts, mask: counts.mask.subarray(counts.mask.length / 2) };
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

/** The light of the page's picture with these switches, added up in linear steps. */
async function light(page: Page, gpu: string, switches: string): Promise<number> {
	const pixels = await drawn(page, gpu, switches);
	let sum = 0;
	for (let i = 0; i < pixels.length; i++)
		if (i % 4 < 3) sum += ((pixels[i] as number) / 255) ** 2.2;
	return sum;
}

for (const gpu of ['webgpu', 'compat', 'webgl2']) {
	test(`impostor-depth: crowns that meet cut each other as their meshes do on ${gpu}`, async ({
		page,
	}) => {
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

	test(`impostor-depth: a mirror shows the crowns as it shows their meshes on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS * 3);
		for (const [name, view] of Object.entries(MIRROR_VIEWS)) {
			const card = lowerHalf(await owners(page, gpu, `${view}&mirror=on`));
			const mesh = lowerHalf(await owners(page, gpu, `${view}&mirror=on&as=mesh`));
			const cut = swapped(card, mesh);
			const off = outline(card, mesh);
			console.log(
				`DEPTH ${gpu} ${name} in a mirror: other crown ${(100 * cut).toFixed(1)}%, outline off ${(100 * off).toFixed(1)}%`,
			);
			expect.soft(cut, `${name} cut`).toBeLessThan(0.05);
			expect.soft(off, `${name} outline`).toBeLessThan(0.1);
		}
	});

	test(`impostor-depth: a block shows in front of a crown and hides inside it on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS * 3);
		for (const [name, view] of Object.entries(VIEWS)) {
			const seen = async (block: number, as: string) =>
				(await owners(page, gpu, `${view}&alone=on&block=${block}${as}`)).blue;
			const front = [await seen(3.8, ''), await seen(3.8, '&as=mesh')] as const;
			const inside = [await seen(1.6, ''), await seen(1.6, '&as=mesh')] as const;
			console.log(`DEPTH ${gpu} ${name} block: in front ${front}, inside ${inside}`);
			expect.soft(front[1], name).toBeGreaterThan(50);
			expect.soft(Math.abs(front[0] / front[1] - 1), `${name} front`).toBeLessThan(0.03);
			expect.soft(inside[1], name).toBe(0);
			expect.soft(inside[0], `${name} inside`).toBe(0);
		}
	});

	test(`impostor-depth: the depth pass and the color pass keep the same pixels on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS * 3);
		for (const [name, view] of Object.entries(VIEWS)) {
			const plain = await owners(page, gpu, view);
			const shaded = await owners(page, gpu, `${view}&ao=on`);
			const lost = outline(shaded, plain) + swapped(shaded, plain);
			console.log(
				`DEPTH ${gpu} ${name} with ambient occlusion: ${(100 * lost).toFixed(2)}% differ`,
			);
			expect.soft(lost, name).toBeLessThan(0.01);
		}
	});

	test(`impostor-depth: a lamp shades cards as it shades their meshes on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS * 3);
		for (const lamp of ['spot', 'point'])
			for (const view of ['level', 'climbing', 'high']) {
				const at = `${VIEWS[view]}&lamp=${lamp}`;
				const card = (await light(page, gpu, at)) / (await light(page, gpu, `${at}&cast=off`));
				const mesh =
					(await light(page, gpu, `${at}&as=mesh`)) /
					(await light(page, gpu, `${at}&as=mesh&cast=off`));
				console.log(
					`DEPTH ${gpu} ${lamp} ${view}: light with casts, card ${card.toFixed(3)}, mesh ${mesh.toFixed(3)}`,
				);
				expect.soft(Math.abs(card - mesh), `${lamp} ${view}`).toBeLessThan(0.05);
			}
	});
}

/** The longest that one flat-path page may take to draw, for a slow software GPU. */
const FLAT_PAGE_MS = 60_000;

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`impostor-depth: ?vertex-textures=off draws the flat card path on ${gpu}`, async ({
		page,
	}) => {
		// Two page loads, each waiting at most FLAT_PAGE_MS.
		test.setTimeout(FLAT_PAGE_MS * 2);
		const near = 'el=20&az=20&far=16';
		// Nearby crowns that grow into each other: the relief moves their corners to the stored depth.
		const relief = await drawn(page, gpu, near, '', FLAT_PAGE_MS);
		// The switch forces the flat card shader and quad; ?flat=on throws if the capability is true.
		const flat = await drawn(page, gpu, `${near}&flat=on`, '&vertex-textures=off', FLAT_PAGE_MS);
		let changed = 0;
		for (let i = 0; i < relief.length; i += 4) {
			const diff = Math.max(
				Math.abs((relief[i] as number) - (flat[i] as number)),
				Math.abs((relief[i + 1] as number) - (flat[i + 1] as number)),
				Math.abs((relief[i + 2] as number) - (flat[i + 2] as number)),
			);
			if (diff > 8) changed++;
		}
		console.log(`FLAT ${gpu}: ${changed} pixels differ between relief and the flat path`);
		// The flat quad and shader leave out the relief, so they draw a different picture here.
		expect(changed, `${gpu} pixels changed by the flat path`).toBeGreaterThan(4);
	});
