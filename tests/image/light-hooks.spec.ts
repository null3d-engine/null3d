// The surface's light hooks on every tier, drawn by `light-hooks-sketch.ts`: a normal for the
// sky's light alone (`s.ambientNormal`), the switch that joins the surface's occlusion with
// screen-space ambient occlusion by the smaller of the two (`s.occlusionByMinimum`), and the color of
// the light that passes through the surface (`s.transmissionColor`). The shade that small cracks take
// from direct light, by the surface's own occlusion, has its test here too.
//
// Each test draws the cases it needs and compares them pixel by pixel. A material that names a
// hook and leaves it at its default draws the picture of a material that names none, down to the
// pixel. A hook that acts changes the picture only where its light reaches: the sky's normal moves
// no pixel under the sun alone, and the join moves no pixel without ambient occlusion.
import { expect, type Page, test } from '@playwright/test';
import { imageRuns, TIERS, type Tier } from '../lib/images.ts';
import { testInOwnBrowser } from '../lib/own-browser.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';

test.describe.configure({ mode: 'parallel' });

const SKETCH = 'tests/pages/sketches/light-hooks-sketch.ts';
/** The wait for one page: custom shaders compile on the software GPU for each load. */
const PAGE_MS = 40_000;
/** The wait for one page of the bounce-light comparison. */
const BOUNCE_PAGE_MS = 55_000;
/** The wait for one page of the glass transmission comparison. */
const GLASS_PAGE_MS = 65_000;

/** A picture's pixels, four bytes each. */
type Pixels = Uint8Array;

/** The fewest pixels that a hook that acts must move: far more than an edge's rounding. */
const ACTS = 500;

/** The least and the most brightness, as shares, that a crack of half openness keeps in the sun. */
const CRACK_KEEPS = [0.5, 0.9] as const;

/** The share of the light from all around that the page's shaded surfaces let in. */
const SHADE = 0.5;

/** Draws one picture of the sketch with `query`, as its pixels in order. */
async function draw(page: Page, tier: Tier, query: string, waitMs = PAGE_MS): Promise<Pixels> {
	const [run] = imageRuns([
		{
			name: `light-hooks-${query.replaceAll(/[=&]/g, '-')}`,
			sketch: `${SKETCH}?${query}`,
			hold: 0,
			tiers: [tier],
			timeoutSeconds: waitMs / 1000,
		},
	]);
	if (!run) throw new Error('a sketch test has a run on its tier');
	const result = await loadResult(page, run.path, waitMs);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return new Uint8Array(Buffer.from(String(result.pixels), 'base64'));
}

/** How many pixels of two pictures of one size differ in color. */
function differing(before: Pixels, after: Pixels): number {
	let count = 0;
	for (let at = 0; at < before.length; at += 4)
		if (
			before[at] !== after[at] ||
			before[at + 1] !== after[at + 1] ||
			before[at + 2] !== after[at + 2]
		)
			count++;
	return count;
}

/** A pixel's brightness, with the Rec. 709 weights, in steps of 255. */
const luma = (pixels: Pixels, at: number) =>
	0.2126 * (pixels[at] ?? 0) + 0.7152 * (pixels[at + 1] ?? 0) + 0.0722 * (pixels[at + 2] ?? 0);

/** The pixels that `after` draws brighter and darker than `before`, past `steps` of 255. */
function brightening(before: Pixels, after: Pixels, steps = 1.5) {
	let brighter = 0;
	let darker = 0;
	let blue = 0;
	for (let at = 0; at < before.length; at += 4) {
		const change = luma(after, at) - luma(before, at);
		if (change > steps) brighter++;
		if (change < -steps) darker++;
		blue += (after[at + 2] ?? 0) - (before[at + 2] ?? 0);
	}
	return { brighter, darker, blue: blue / (before.length / 4) };
}

/** A channel's light as a share of white, from its sRGB value out of 255. */
function linear(value = 0): number {
	const c = value / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/**
 * The share of its red, green and blue light that a sphere keeps in the shade. The pictures draw
 * without tone mapping, and the pixels that count are brighter than the background in `pale`.
 */
function keptLight(open: Pixels, shaded: Pixels, pale = open): [number, number, number] {
	const had = [0, 0, 0];
	const has = [0, 0, 0];
	for (let at = 0; at < open.length; at += 4) {
		if (luma(pale, at) < 60) continue;
		for (let c = 0; c < 3; c++) {
			had[c] = (had[c] ?? 0) + linear(open[at + c]);
			has[c] = (has[c] ?? 0) + linear(shaded[at + c]);
		}
	}
	return has.map((sum, c) => sum / (had[c] ?? 0)) as [number, number, number];
}

/**
 * The share of its brightness that `after` keeps, over the pixels of `before` in a range of
 * brightness. `from` and `to` are shares of the brightest pixel of `before`.
 */
function kept(before: Pixels, after: Pixels, from: number, to: number): number {
	let brightest = 0;
	for (let at = 0; at < before.length; at += 4) brightest = Math.max(brightest, luma(before, at));
	let [had, has] = [0, 0];
	for (let at = 0; at < before.length; at += 4) {
		const was = luma(before, at);
		if (was < from * brightest || was > to * brightest) continue;
		had += was;
		has += luma(after, at);
	}
	return has / had;
}

for (const tier of TIERS) {
	testInOwnBrowser(
		`a surface's sky normal lights the sky's light alone on ${tier}`,
		async ({ page }) => {
			test.setTimeout(6 * PAGE_MS);
			const sky = (normal: string, light: string) =>
				draw(page, tier, `normal=${normal}&sky=${light}`);
			const plain = await sky('plain', 'hemisphere');
			// Named and left at the mesh's normal, the sky's normal draws the plain picture.
			const same = differing(plain, await sky('same', 'hemisphere'));
			expect(same, `${same} pixels differ with the sky's normal at its default`).toBe(0);
			// Turned up, it lights the sphere's lower half by the blue sky instead of the brown ground.
			const up = await sky('up', 'hemisphere');
			const lifted = brightening(plain, up);
			expect(lifted.brighter, `${lifted.brighter} pixels brighten under the sky`).toBeGreaterThan(
				ACTS,
			);
			expect(lifted.darker, `${lifted.darker} pixels darken under the sky`).toBe(0);
			expect(lifted.blue, 'the sphere turns bluer').toBeGreaterThan(1);
			// The environment's light follows it too.
			const room = await sky('plain', 'environment');
			const roomUp = differing(room, await sky('up', 'environment'));
			expect(roomUp, `${roomUp} pixels change in the room's light`).toBeGreaterThan(ACTS);
			const roomSame = differing(room, await sky('same', 'environment'));
			expect(roomSame, `${roomSame} pixels differ in the room at the default`).toBe(0);
		},
	);

	testInOwnBrowser(
		`the sun keeps the surface's normal and follows a diffuse normal on ${tier}`,
		async ({ page }) => {
			test.setTimeout(4 * PAGE_MS);
			const sky = (normal: string, light: string) =>
				draw(page, tier, `normal=${normal}&sky=${light}`);
			// The sun alone keeps its own normal: turning the sky's normal moves no pixel, where turning
			// the diffuse normal moves many.
			const sun = await sky('plain', 'sun');
			const sunUp = differing(sun, await sky('up', 'sun'));
			expect(sunUp, `${sunUp} pixels differ under the sun alone`).toBe(0);
			// The sun on a diffuse normal of its own spreads as it does on a plain rough surface. The two
			// round in different precisions, so a pixel may move by one step.
			const { brighter, darker } = brightening(sun, await sky('diffuse-same', 'sun'));
			expect(brighter + darker, 'pixels that move under a diffuse normal left as it is').toBe(0);
			const sunBent = differing(sun, await sky('diffuse-up', 'sun'));
			expect(sunBent, `${sunBent} pixels change with the diffuse normal`).toBeGreaterThan(ACTS);
		},
	);

	const cracks = async (page: Page, prefix: string, plain: Pixels) => {
		const sun = (normal: string) => draw(page, tier, `normal=${normal}&sky=sun`);
		// Dark occlusion with no share in direct light, by default or by name, changes no pixel.
		for (const name of ['dark', 'dark-off']) {
			const off = differing(plain, await sun(`${prefix}${name}`));
			expect(off, `${off} pixels differ with ${prefix}${name}`).toBe(0);
		}
		// The sun is the scene's only light, so all of the change is in direct light. The shade
		// holds by the same share at each height of the sun, and some light bounces in.
		const cracked = await sun(`${prefix}cracked`);
		const shade = brightening(plain, cracked);
		expect(shade.darker, `${shade.darker} pixels darken`).toBeGreaterThan(ACTS);
		expect(shade.brighter, `${shade.brighter} pixels lighten`).toBe(0);
		for (const [from, to] of [
			[0.9, 1],
			[0.6, 0.8],
			[0.12, 0.35],
		] as const) {
			const share = kept(plain, cracked, from, to);
			expect(share, `a crack keeps some light from ${from}`).toBeGreaterThan(CRACK_KEEPS[0]);
			expect(share, `a crack loses some light from ${from}`).toBeLessThan(CRACK_KEEPS[1]);
		}
		// Half the share lies between none and all of it.
		const half = await sun(`${prefix}dark-half`);
		const [least, most] = [kept(plain, cracked, 0.12, 1), kept(plain, half, 0.12, 1)];
		expect(most, 'half the share keeps more light than all of it').toBeGreaterThan(least + 0.03);
		expect(most, 'half the share keeps less light than none').toBeLessThan(0.97);
	};

	testInOwnBrowser(
		`the shade of small cracks holds in the sun's light on ${tier}`,
		async ({ page }) => {
			// Plain surface, its four crack cases, and a surface with no gap or a shallow dip.
			test.setTimeout(7 * PAGE_MS);
			const sun = (normal: string) => draw(page, tier, `normal=${normal}&sky=sun`);
			const plain = await sun('plain');
			await cracks(page, '', plain);
			// A surface with no gap draws the plain picture at the full share, and so does a shallow dip,
			// which sees the whole sun.
			for (const name of ['open', 'dipped']) {
				const same = differing(plain, await sun(name));
				expect(same, `${same} pixels differ with ${name}`).toBe(0);
			}
		},
	);

	testInOwnBrowser(
		`the shade of small cracks holds with an occlusion map on ${tier}`,
		async ({ page }) => {
			test.setTimeout(5 * PAGE_MS);
			const sun = (normal: string) => draw(page, tier, `normal=${normal}&sky=sun`);
			await cracks(page, 'map-', await sun('map-open'));
		},
	);

	for (const [group, lamps] of [
		['point and spot', ['point', 'spot']],
		['area and fill', ['area', 'fill']],
	] as const)
		testInOwnBrowser(`small cracks shade the ${group} lamps on ${tier}`, async ({ page }) => {
			test.setTimeout(lamps.length * 2 * PAGE_MS);
			const lit = (normal: string, light: string) =>
				draw(page, tier, `normal=${normal}&sky=${light}`);
			for (const lamp of lamps) {
				const plain = await lit('dark', lamp);
				const cracked = await lit('cracked', lamp);
				let [bright, whole] = [0, 0];
				for (let at = 0; at < plain.length; at += 4) {
					// The background's own color is darker than this.
					const was = luma(plain, at);
					if (was < 60) continue;
					bright++;
					if (luma(cracked, at) > 0.95 * was) whole++;
				}
				expect(bright, `the ${lamp} light lights the sphere`).toBeGreaterThan(ACTS);
				expect(whole, `${whole} pixels keep the whole ${lamp} light`).toBe(0);
			}
		});

	testInOwnBrowser(
		`small cracks shade no other light and no clear coat on ${tier}`,
		async ({ page }) => {
			test.setTimeout(4 * PAGE_MS);
			const lit = (normal: string, light: string) =>
				draw(page, tier, `normal=${normal}&sky=${light}`);
			// The light from all around takes the occlusion alone, whatever the share in direct light.
			const around = differing(await lit('dark', 'around'), await lit('cracked', 'around'));
			expect(around, `${around} pixels change in the light from all around`).toBe(0);
			// Lacquer fills the cracks, so a clear coat's highlight keeps its light.
			const coated = differing(await lit('coated', 'sun'), await lit('coated-cracked', 'sun'));
			expect(coated, `${coated} pixels of a clear coat change`).toBe(0);
		},
	);

	for (const sky of ['ambient', 'room'] as const)
		testInOwnBrowser(
			`the shade of a pale corner turns warm in the ${sky} light on ${tier}`,
			async ({ page }) => {
				test.setTimeout(4 * PAGE_MS);
				// Light bounces between the walls of a cream corner, and each bounce takes their color. The
				// even light and the light of a room around the sphere must both do so.
				const paint = (color: string, normal: string) =>
					draw(page, tier, `paint=${color}&normal=${normal}&sky=${sky}&gloss=off&tone=none`);
				const open = await paint('cream', 'open');
				const [red, , blue] = keptLight(open, await paint('cream', 'dark'));
				console.log(`WARM ${tier} ${sky}: keeps ${red.toFixed(3)} red, ${blue.toFixed(3)} blue`);
				expect(red, `a cream corner keeps more than its share of the ${sky} light`).toBeGreaterThan(
					SHADE + 0.15,
				);
				expect(
					red / blue,
					`the shade of a cream corner is warmer in the ${sky} light`,
				).toBeGreaterThan(1.2);
				// A dark wall gives little of its light back, so its corner keeps its share alone.
				const [soot] = keptLight(await paint('soot', 'open'), await paint('soot', 'dark'), open);
				expect(Math.abs(soot - SHADE), `a dark corner's share of the ${sky} light`).toBeLessThan(
					0.03,
				);
			},
		);

	testInOwnBrowser(
		`the warm shade lights no reflection and no leaf from behind on ${tier}`,
		async ({ page }) => {
			test.setTimeout(4 * PAGE_MS);
			// A green surface sends back no red or blue of its own. Its red and blue are the reflection,
			// and the white light through a leaf, and a black surface shows the same.
			for (const normal of ['dark', 'leaf']) {
				const [green, black] = [
					await draw(page, tier, `paint=green&normal=${normal}&sky=around&tone=none`),
					await draw(page, tier, `paint=black&normal=${normal}&sky=around&tone=none`),
				];
				expect(brightening(black, green).brighter, 'the green surface is lit').toBeGreaterThan(
					ACTS,
				);
				let most = 0;
				for (let at = 0; at < green.length; at += 4)
					for (const c of [0, 2])
						most = Math.max(most, Math.abs((green[at + c] ?? 0) - (black[at + c] ?? 0)));
				expect(
					most,
					`steps between the red and blue of green and black, ${normal}`,
				).toBeLessThanOrEqual(1);
			}
		},
	);

	testInOwnBrowser(
		`the bounce light of the screen takes the place of the warm shade on ${tier}`,
		async ({ page }) => {
			test.setTimeout(2 * BOUNCE_PAGE_MS);
			// The screen's bounce light holds the light between two surfaces already. A black wall sends
			// none, so beside it a pale floor keeps its plain shade alone.
			const floor = (query = '') => draw(page, tier, `hook=wall&tone=none${query}`, BOUNCE_PAGE_MS);
			const beside = brightening(await floor(), await floor('&bounce'));
			console.log(`WALL ${tier}: ${beside.darker} pixels darker, ${beside.brighter} brighter`);
			// The sketch asks for bounce light, which compatibility mode draws on HDR color with FXAA (D-499).
			expect(beside.darker, 'pixels of the floor that lose the warm shade').toBeGreaterThan(ACTS);
			if (tier === 'compat')
				// FXAA rounds the wall's edges where the other paths keep them sharp.
				expect(beside.brighter, 'pixels that FXAA rounds brighter').toBeLessThan(ACTS);
			else expect(beside.brighter, 'pixels that a black wall lights').toBe(0);
		},
	);

	testInOwnBrowser(
		`a surface's occlusion joins ambient occlusion by the smaller on ${tier}`,
		async ({ page }) => {
			test.setTimeout(5 * PAGE_MS);
			const room = (occlusion: string, ao = 'on') =>
				draw(page, tier, `hook=occlusion&occlusion=${occlusion}&ao=${ao}`);
			const plain = await room('plain');
			// Ambient occlusion draws: without it, many pixels change.
			const unshaded = await room('plain', 'off');
			const drawn = differing(plain, unshaded);
			expect(drawn, `${drawn} pixels change when ambient occlusion is off`).toBeGreaterThan(ACTS);
			// Named and left false, the switch draws the plain picture, the product.
			const product = differing(plain, await room('product'));
			expect(product, `${product} pixels differ with the switch left false`).toBe(0);
			// Set, it takes the smaller of the two: never darker than the product, and lighter wherever
			// ambient occlusion shades more than the surface's own occlusion lets through.
			const minimum = brightening(plain, await room('minimum'));
			expect(minimum.brighter, `${minimum.brighter} pixels lighten`).toBeGreaterThan(ACTS);
			expect(minimum.darker, `${minimum.darker} pixels darken`).toBe(0);
			// Without ambient occlusion, both joins give the surface's own occlusion.
			const alone = differing(unshaded, await room('minimum', 'off'));
			expect(alone, `${alone} pixels differ without ambient occlusion`).toBe(0);
		},
	);

	for (const glass of ['clear', 'rough', 'thick'] as const)
		testInOwnBrowser(
			`the light that passes through ${glass} glass takes a color of its own on ${tier}`,
			async ({ page }) => {
				test.setTimeout(4 * GLASS_PAGE_MS);
				const pass = (color: string) =>
					draw(page, tier, `hook=pass&glass=${glass}&color=${color}`, GLASS_PAGE_MS);
				const plain = await pass('plain');
				// Named and given the glass's own color, the hook draws the plain picture.
				const same = differing(plain, await pass('same'));
				expect(same, `${same} pixels of ${glass} glass differ at the glass's own color`).toBe(0);
				// All the diffuse light passes, so the color of the surface shows nowhere.
				const apart = differing(plain, await pass('apart'));
				expect(apart, `${apart} pixels of ${glass} glass show the surface's color`).toBe(0);
				const white = differing(plain, await pass('white'));
				expect(white, `${white} pixels of ${glass} glass change with the color`).toBeGreaterThan(
					ACTS,
				);
			},
		);
}
