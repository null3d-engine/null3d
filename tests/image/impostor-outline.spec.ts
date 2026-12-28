// A card blends the outlines of the three baked views nearest the camera. The blend must be clean:
// one edge about the tree, with no dots from a view of another shape, and light with no seam that
// falls on the side where it falls on the mesh. It must be smooth too: a small move of the camera
// changes a few pixels, and never swaps one view's shape for the next one's. The page draws one tree
// as its card and as its mesh, or the shadow of each. A small far card must not sparkle against the
// sun either. The spec needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

// Each page draws one card or its mesh, which takes several seconds on a software GPU. The cases
// split across tests so no test opens many pages, and the tests run in parallel so the shard split
// can spread them.
test.describe.configure({ mode: 'parallel' });

interface Frame {
	error?: string;
	width: number;
	height: number;
	pixels: string;
}

/** The longest that one page may take to draw its image, for a slow software GPU. */
const PAGE_WAIT_MS = 120_000;
/** The most lone pixels that a card may show, as a share of the pixels that it covers. */
const MOST_DOTS = 0.01;
/** The most of the shadow that may differ from the mesh's own, as a share of it. */
const MOST_SHADOW = 0.035;
/** The highest view, in degrees, that shows the foot of every trunk under its crown. */
const STANDS = 44;
/**
 * The most pixels that a card's foot may stand above its mesh's, about a tenth of the tree. The thin
 * trunk under a flat crown sets it: neighbouring views show that trunk at different places. The
 * worst path measures about a twelfth of the tree. The limit adds two pixels to that, so another
 * GPU's rounding at the edge does not fail the test.
 */
const MOST_SHORT = 17;
/** The same limit for that tree with the grid of more views that such a trunk needs. */
const MOST_SHORT_MORE_VIEWS = 6;
/** The most pixels of a smooth tree that may stand out from their neighbours, as a share of it. */
const MOST_SEAM = 0.001;
/** The most that the card's light may differ from its mesh's, in steps of a color channel. */
const MOST_LIGHT = 12;
/**
 * The same limit for a flat crown between the baked views. Its rim falls at a different place in
 * each picture there, so the blend mixes the light of its top with that of its side.
 */
const MOST_LIGHT_FLAT = 25;
/** The most that a leafy card's cover may differ from its mesh's, as a share of it. */
const MOST_COVER = 0.1;
/** The highest level that the page's noise gives a pixel of the black background. */
const NOISE = 2;
/** How much brighter than the pixels around it a pixel is that stands out as a dot, in levels. */
const DOT = 25;
/**
 * The most dots that a small card against the sun may show in all the test's pictures together. The
 * card shows 3 or 4, and 32 to 39 where its atlases have no mipmaps.
 */
const MOST_SPARKLE = 15;
/**
 * The most that the cover of a card 20 pixels tall may differ from its mesh's on each path, as a
 * share of it. Reads that shrink the views' pictures too far thin the crown by about a tenth. The
 * WebGPU limit catches that. WebGL2 thins the mesh's own leaves less at that size.
 */
const MOST_COVER_SMALL: Record<string, number> = { webgpu: 0.05, compat: 0.1, webgl2: 0.15 };
/**
 * The most that a small card's light may differ from the light of the same card with no mipmaps, as
 * a share of it. A level lights the mean of many leaves, so it loses up to a fifth with the sun at
 * the side. Levels that shrink the views' pictures too far lose about a third.
 */
const MOST_LEVEL_LIGHT = 0.25;
/**
 * The light of a folded wall with the sun 30 degrees aside, as a share of its light with the sun
 * straight ahead of it. The wall's mesh measures it on WebGPU and WebGL2. Compatibility mode smooths
 * the mesh's narrow folds after the display curve, which darkens them, so no mesh is drawn here.
 */
const FOLD_ASIDE = 0.62;
/**
 * The most that a small card of that wall may differ from this share. A pixel of the card holds folds
 * that face two ways. A card that lights their mean direction alone is a third too bright.
 */
const MOST_FOLD_LIGHT = 0.15;
/** The most of the card that may change for one degree of the camera's way. */
const MOST_CHANGE = 0.06;

/** The most that a card's own cast may change its light, as a share of it. */
const MOST_OWN_SHADE = 0.02;
/** The most light that may reach a card behind a wall, as a share of the light without the wall. */
const MOST_BEHIND_WALL = 0.02;
/**
 * The most that a hand-over may leave the range between its mesh's light and its card's, as a share
 * of the brighter one. While both draw, each takes some of the other's cast, so the light dips below
 * the mesh's by about 8% under a low sun. That dip is the same for a card that shades itself, and
 * such a card dips by about 15% under a high sun. The limit lies between the two, two points above
 * the low sun's dip.
 */
const MOST_PUMP = 0.1;
/** The ways that a surface reads the sun's shadow: near and far cascades, hard and soft edges. */
const LOOKUPS: Record<string, string> = {
	hard: 'show=shade',
	soft: 'show=shade&soft=on',
	far: 'show=shade&cascades=4&reach=600',
	'far soft': 'show=shade&cascades=4&reach=600&soft=on',
};

/** The page's picture with these switches. */
async function drawn(page: Page, gpu: string, switches: string) {
	const sketch = encodeURIComponent(`/tests/pages/sketches/impostor-outline-sketch.ts?${switches}`);
	await page.goto(
		`/tests/pages/image.html?gpu=${gpu}&hold=0&preset=high&size=320x240&sketch=${sketch}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_WAIT_MS);
	expect(frame.error).toBeUndefined();
	const pixels = Buffer.from(frame.pixels, 'base64');
	return { pixels, width: frame.width, height: frame.height };
}

/**
 * The share of a lit tree's pixels that are lighter or darker than both of the pixels a little to
 * their left and right, on a tree whose light runs smoothly across it. Pixels near the outline do
 * not count.
 */
async function seams(page: Page, gpu: string, switches: string): Promise<number> {
	const { pixels, width, height } = await drawn(page, gpu, `show=light&${switches}`);
	const red = (x: number, y: number) => pixels[(y * width + x) * 4] as number;
	let covered = 0;
	let out = 0;
	for (let y = 6; y < height - 6; y++)
		for (let x = 6; x < width - 6; x++) {
			const inside = [-6, -3, 0, 3, 6].every((by) => red(x + by, y) > 20 && red(x, y + by) > 20);
			if (!inside) continue;
			covered++;
			const [left, here, right] = [red(x - 3, y), red(x, y), red(x + 3, y)];
			if (here > Math.max(left, right) + 8 || here < Math.min(left, right) - 8) out++;
		}
	expect(covered).toBeGreaterThan(300);
	return out / covered;
}

/** How far a card's light lies from its mesh's: the mean over the pixels that both cover. */
async function lightOff(page: Page, gpu: string, switches: string): Promise<number> {
	const card = await drawn(page, gpu, `show=light&${switches}`);
	const mesh = await drawn(page, gpu, `show=light&as=mesh&${switches}`);
	let covered = 0;
	let off = 0;
	for (let at = 0; at < card.pixels.length; at += 4) {
		const [a, b] = [card.pixels[at] as number, mesh.pixels[at] as number];
		if (a <= 20 || b <= 20) continue;
		covered++;
		off += Math.abs(a - b);
	}
	expect(covered).toBeGreaterThan(300);
	return off / covered;
}

/**
 * The light of an evenly lit tree on black, summed over the picture: the area that the tree covers,
 * with each pixel at the edge of a leaf weighed by the part of it that the leaf covers. The noise that
 * the page adds to the black background does not count.
 */
async function area(page: Page, gpu: string, switches: string, least = 300): Promise<number> {
	const { pixels } = await drawn(page, gpu, switches);
	let sum = 0;
	for (let at = 0; at < pixels.length; at += 4) {
		if ((pixels[at] as number) <= NOISE) continue;
		const value = (pixels[at] as number) / 255;
		sum += value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	}
	expect(sum).toBeGreaterThan(least);
	return sum;
}

/** The pixels that are brighter than the middle value of the 5 by 5 pixels around them by `DOT`. */
async function sparkles(page: Page, gpu: string, switches: string): Promise<number> {
	const { pixels, width, height } = await drawn(page, gpu, switches);
	let dots = 0;
	for (let y = 2; y < height - 2; y++)
		for (let x = 2; x < width - 2; x++) {
			const here = pixels[(y * width + x) * 4] as number;
			if (here <= DOT) continue;
			const around: number[] = [];
			for (let v = -2; v <= 2; v++)
				for (let u = -2; u <= 2; u++) around.push(pixels[((y + v) * width + x + u) * 4] as number);
			around.sort((a, b) => a - b);
			if (here - (around[12] as number) > DOT) dots++;
		}
	return dots;
}

/** The light of the page's picture with these switches, added up and in linear steps of 255. */
async function brightness(page: Page, gpu: string, switches: string): Promise<number> {
	const { pixels, width, height } = await drawn(page, gpu, switches);
	let sum = 0;
	for (let at = 0; at < pixels.length; at += 4) sum += ((pixels[at] as number) / 255) ** 2.2;
	return (255 * 100 * sum) / (width * height);
}

/** The pixels that the tree, or its shadow, covers in the page with these switches. */
async function shown(page: Page, gpu: string, switches: string) {
	const { pixels, width, height } = await drawn(page, gpu, switches);
	const shadow = switches.includes('show=shadow');
	const covers = (x: number, y: number) =>
		x >= 0 &&
		y >= 0 &&
		x < width &&
		y < height &&
		(pixels[(y * width + x) * 4] as number) > 127 !== shadow;
	let covered = 0;
	let dots = 0;
	let foot = 0;
	const mask = new Uint8Array(width * height);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const here = covers(x, y);
			if (here) {
				covered++;
				foot = y;
				mask[y * width + x] = 1;
			}
			const beside = [covers(x - 1, y), covers(x + 1, y), covers(x, y - 1), covers(x, y + 1)];
			// A pixel that at least three of its four neighbours disagree with is a dot or a hole.
			if (beside.filter((other) => other !== here).length >= 3) dots++;
		}
	expect(covered).toBeGreaterThan(300);
	return { covered, dots: dots / covered, foot, mask };
}

type Shown = Awaited<ReturnType<typeof shown>>;

/** The pixels that differ between two pictures, as a share of the pixels that the second covers. */
function differs(a: Shown, b: Shown): number {
	let count = 0;
	for (let i = 0; i < a.mask.length; i++) if (a.mask[i] !== b.mask[i]) count++;
	return count / b.covered;
}

/** Steps from `from` to `to`, both included, so a sweep shares its meeting angle between halves. */
const stepsBetween = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, k) => from + k);

/** Sets the test's limit to its count of pages times the wait for one. */
function limitToPages(pages: number) {
	test.setTimeout(PAGE_WAIT_MS * pages);
}

for (const gpu of ['webgpu', 'compat', 'webgl2']) {
	for (const shape of ['slim', 'cone', 'flat'])
		for (const [part, elevations] of [
			['low', [0, 11, 22, 33, 44]],
			['high', [55, 66, 77, 88]],
		] as const)
			test(`impostor-outline: a card has one clean edge at ${part} angles on the ${shape} shape on ${gpu}`, async ({
				page,
			}) => {
				limitToPages(elevations.length * 2);
				let most = 0;
				let short = 0;
				const said: string[] = [];
				for (const el of elevations) {
					const card = await shown(page, gpu, `shape=${shape}&el=${el}&az=33`);
					const mesh = await shown(page, gpu, `shape=${shape}&el=${el}&az=33&as=mesh`);
					most = Math.max(most, card.dots);
					if (el <= STANDS) short = Math.max(short, mesh.foot - card.foot);
					const off = differs(card, mesh);
					said.push(
						`${el}: ${(100 * card.dots).toFixed(1)}/${(100 * off).toFixed(0)}/${(card.covered / mesh.covered).toFixed(2)}`,
					);
					// A slim tree differs little between its views, so its card must be the mesh's shape.
					if (shape === 'slim') expect(off).toBeLessThan(0.12);
				}
				console.log(`OUTLINE ${gpu} ${shape} ${part}: dots %/off mesh %/cover ${said.join(', ')}`);
				expect(most).toBeLessThan(MOST_DOTS);
				if (part === 'low') {
					console.log(`OUTLINE ${gpu} ${shape} feet: ${short} pixels short`);
					expect(short).toBeLessThanOrEqual(MOST_SHORT);
				}
			});

	test(`impostor-outline: more views stand a thin trunk on the ground on ${gpu}`, async ({
		page,
	}) => {
		limitToPages(4);
		for (const el of [22, 33]) {
			const card = await shown(page, gpu, `shape=flat&views=49&el=${el}&az=33`);
			const mesh = await shown(page, gpu, `shape=flat&el=${el}&az=33&as=mesh`);
			const short = mesh.foot - card.foot;
			console.log(`OUTLINE ${gpu} feet with more views at ${el}: ${short} pixels short`);
			expect(Math.abs(short)).toBeLessThanOrEqual(MOST_SHORT_MORE_VIEWS);
		}
	});

	for (const sweep of [
		{
			name: 'climbing 10 to 20 degrees',
			steps: stepsBetween(0, 10),
			angle: (step: number) => `el=${10 + step}&az=33`,
		},
		{
			name: 'climbing 20 to 30 degrees',
			steps: stepsBetween(10, 20),
			angle: (step: number) => `el=${10 + step}&az=33`,
		},
		{
			name: 'turning 0 to 10 degrees',
			steps: stepsBetween(0, 10),
			angle: (step: number) => `el=20&az=${step}`,
		},
		{
			name: 'turning 10 to 20 degrees',
			steps: stepsBetween(10, 20),
			angle: (step: number) => `el=20&az=${step}`,
		},
	])
		test(`impostor-outline: a card's edge moves with the camera while ${sweep.name} on ${gpu}`, async ({
			page,
		}) => {
			limitToPages(sweep.steps.length);
			let most = 0;
			let before: Shown | undefined;
			for (const step of sweep.steps) {
				const card = await shown(page, gpu, `shape=flat&${sweep.angle(step)}`);
				if (before) most = Math.max(most, differs(card, before));
				before = card;
			}
			console.log(
				`OUTLINE ${gpu} ${sweep.name}: ${(100 * most).toFixed(1)}% changes in one degree`,
			);
			expect(most).toBeLessThan(MOST_CHANGE);
		});

	for (const el of [12, 40])
		test(`impostor-outline: a card's light has no seam from any side at ${el} degrees on ${gpu}`, async ({
			page,
		}) => {
			limitToPages(12 + (el === 12 ? 1 : 0));
			const said: string[] = [];
			let most = 0;
			for (let az = 0; az < 360; az += 30) {
				const share = await seams(page, gpu, `shape=slim&el=${el}&az=${az + 7}`);
				said.push((100 * share).toFixed(2));
				most = Math.max(most, share);
			}
			if (el === 12) {
				const mesh = await seams(page, gpu, 'shape=slim&el=12&az=187&as=mesh');
				console.log(`OUTLINE ${gpu} seams %: ${said.join(' ')}, mesh ${(100 * mesh).toFixed(2)}`);
			} else console.log(`OUTLINE ${gpu} seams %: ${said.join(' ')}`);
			expect(most).toBeLessThan(MOST_SEAM);
		});

	test(`impostor-outline: a card's light falls as on its mesh between views on the slim and cone shapes on ${gpu}`, async ({
		page,
	}) => {
		limitToPages(12);
		const between = [
			[12, 40],
			[12, 220],
			[40, 130],
		];
		for (const shape of ['slim', 'cone']) {
			const off: number[] = [];
			for (const [el, az] of between)
				off.push(await lightOff(page, gpu, `shape=${shape}&el=${el}&az=${az}`));
			console.log(
				`OUTLINE ${gpu} light off the mesh's: ${off.map((o) => `${shape} ${o.toFixed(1)}`).join(', ')}, limit ${MOST_LIGHT}`,
			);
			expect(Math.max(...off)).toBeLessThan(MOST_LIGHT);
		}
	});

	test(`impostor-outline: a card's light falls as on its mesh on the flat shape on ${gpu}`, async ({
		page,
	}) => {
		limitToPages(12);
		const between = [
			[12, 40],
			[12, 220],
			[40, 130],
		];
		const baked = [
			[0, 45],
			[0, 270],
			[45, 90],
		];
		for (const [angles, limit] of [
			[baked, MOST_LIGHT],
			[between, MOST_LIGHT_FLAT],
		] as const) {
			const off: number[] = [];
			for (const [el, az] of angles)
				off.push(await lightOff(page, gpu, `shape=flat&el=${el}&az=${az}`));
			console.log(
				`OUTLINE ${gpu} light off the mesh's: ${off.map((o) => `flat ${o.toFixed(1)}`).join(', ')}, limit ${limit}`,
			);
			expect(Math.max(...off)).toBeLessThan(limit);
		}
	});

	for (const el of [2, 9, 17, 25])
		test(`impostor-outline: a crown of loose leaves is as full as its mesh at ${el} degrees above on ${gpu}`, async ({
			page,
		}) => {
			limitToPages(10);
			let card = 0;
			let mesh = 0;
			for (let az = 7; az < 360; az += 72) {
				const view = `shape=leafy&small=on&el=${el}&az=${az}`;
				card += await area(page, gpu, view);
				mesh += await area(page, gpu, `${view}&as=mesh`);
			}
			console.log(`OUTLINE ${gpu} leafy at ${el}: cover ${(card / mesh).toFixed(3)}`);
			expect(Math.abs(card / mesh - 1)).toBeLessThan(MOST_COVER);
		});

	for (const tall of [20, 40, 80])
		test(`impostor-outline: a crown of loose leaves is as full as its mesh at ${tall} pixels tall on ${gpu}`, async ({
			page,
		}) => {
			limitToPages(10);
			let card = 0;
			let mesh = 0;
			for (let az = 7; az < 360; az += 72) {
				const view = `shape=leafy&tall=${tall}&el=9&az=${az}`;
				card += await area(page, gpu, view, 40);
				mesh += await area(page, gpu, `${view}&as=mesh`, 40);
			}
			console.log(`OUTLINE ${gpu} leafy ${tall} pixels tall: cover ${(card / mesh).toFixed(3)}`);
			const most = tall < 40 ? (MOST_COVER_SMALL[gpu] as number) : MOST_COVER;
			expect(Math.abs(card / mesh - 1)).toBeLessThan(most);
		});

	for (const [side, sun] of [
		['aside', 'sunel=30&sunaz=90'],
		['behind', 'sunel=49&sunaz=20'],
	] as const)
		for (const tall of [20, 40])
			test(`impostor-outline: a far card keeps its light at every size with the sun ${side} at ${tall} pixels tall on ${gpu}`, async ({
				page,
			}) => {
				limitToPages(12);
				let shrunk = 0;
				let whole = 0;
				for (let az = 7; az < 360; az += 60) {
					const view = `show=shade&shape=leafy&tall=${tall}&el=9&az=${az}&${sun}`;
					shrunk += await area(page, gpu, view, 0);
					whole += await area(page, gpu, `${view}&levels=off`, 0);
				}
				const share = shrunk / whole;
				console.log(`OUTLINE ${gpu} sun ${side} ${tall} pixels tall: light ${share.toFixed(3)}`);
				expect(Math.abs(share - 1), `${side} ${tall}`).toBeLessThan(MOST_LEVEL_LIGHT);
			});

	test(`impostor-outline: a far card of folds dims as its mesh does on ${gpu}`, async ({
		page,
	}) => {
		limitToPages(4);
		for (const tall of [20, 40]) {
			const view = `show=shade&cast=off&shape=folded&tall=${tall}&sunel=0`;
			const ahead = await area(page, gpu, `${view}&sunaz=0`, 0);
			const share = (await area(page, gpu, `${view}&sunaz=30`, 0)) / ahead / FOLD_ASIDE;
			console.log(`OUTLINE ${gpu} folds ${tall} pixels tall: light ${share.toFixed(3)}`);
			expect(Math.abs(share - 1), `${tall}`).toBeLessThan(MOST_FOLD_LIGHT);
		}
	});

	test(`impostor-outline: a small far card does not sparkle against the sun on ${gpu}`, async ({
		page,
	}) => {
		limitToPages(16);
		let dots = 0;
		for (const tall of [20, 40])
			for (let az = 7; az < 360; az += 45)
				dots += await sparkles(
					page,
					gpu,
					`show=shade&shape=leafy&tall=${tall}&el=9&az=${az}&sunel=12&sunaz=165`,
				);
		console.log(`OUTLINE ${gpu} sparkle against the sun: ${dots} dots`);
		expect(dots).toBeLessThanOrEqual(MOST_SPARKLE);
	});

	test(`impostor-outline: a card's shadow has one clean edge on ${gpu}`, async ({ page }) => {
		limitToPages(6);
		for (const shape of ['slim', 'cone', 'flat']) {
			const card = await shown(page, gpu, `show=shadow&shape=${shape}&el=52&az=33`);
			const mesh = await shown(page, gpu, `show=shadow&shape=${shape}&el=52&az=33&as=mesh`);
			console.log(
				`OUTLINE ${gpu} shadow ${shape}: dots ${(100 * card.dots).toFixed(2)}%, off the mesh's ${(100 * differs(card, mesh)).toFixed(0)}%, cover ${(card.covered / mesh.covered).toFixed(2)}`,
			);
			expect(card.dots).toBeLessThan(MOST_DOTS);
			expect(differs(card, mesh)).toBeLessThan(MOST_SHADOW);
		}
	});

	for (const [name, lookup] of Object.entries(LOOKUPS))
		test(`impostor-outline: a card does not shade itself with the ${name} shadow lookup on ${gpu}`, async ({
			page,
		}) => {
			limitToPages(12);
			const failed: string[] = [];
			for (const shape of ['cone', 'leafy'])
				for (const sun of [5, 49]) {
					const switches = `shape=${shape}&el=4&az=33&sunel=${sun}&${lookup}`;
					const lit = await brightness(page, gpu, `${switches}&cast=off`);
					const own = (await brightness(page, gpu, switches)) / lit;
					// A wall just outside the tree, between it and the sun, shades all of the card.
					const wall = (await brightness(page, gpu, `${switches}&wall=12`)) / lit;
					console.log(
						`OUTLINE ${gpu} shade ${name} ${shape} sun ${sun}: own cast ${own.toFixed(3)}, wall ${wall.toFixed(3)}`,
					);
					if (Math.abs(1 - own) > MOST_OWN_SHADE || wall > MOST_BEHIND_WALL)
						failed.push(`${name} ${shape} ${sun}`);
				}
			expect(failed).toEqual([]);
		});

	for (const sun of [5, 49])
		test(`impostor-outline: a shaded tree's light stays between its mesh's and its card's at the hand-over at a sun ${sun} degrees high on ${gpu}`, async ({
			page,
		}) => {
			limitToPages(10);
			const switches = `show=shade&shape=cone&el=4&az=33&sunel=${sun}`;
			const mesh = await brightness(page, gpu, `${switches}&as=mesh`);
			const card = await brightness(page, gpu, switches);
			const steps: number[] = [];
			// The camera stands 120 meters away, and the switch passes over that distance.
			for (const hand of [112, 115, 117, 119, 121, 123, 125, 128])
				steps.push(await brightness(page, gpu, `${switches}&hand=${hand}`));
			console.log(
				`OUTLINE ${gpu} hand-over sun ${sun}: mesh ${mesh.toFixed(1)}, card ${card.toFixed(1)}, ${steps.map((s) => s.toFixed(1)).join(' ')}`,
			);
			const slack = MOST_PUMP * Math.max(mesh, card);
			expect(Math.min(...steps)).toBeGreaterThan(Math.min(mesh, card) - slack);
			expect(Math.max(...steps)).toBeLessThan(Math.max(mesh, card) + slack);
		});
}
