// Bloom's glow must not depend on where a small light falls between the pixels, nor on the size of
// the image. A first step that skips a pixel gives a far lamp or a glint of the sea its glow at one
// place and none at the next, so the glow blinks as the camera moves. The first test draws lamps of
// one pixel at 36 places of the grid of bloom's texels, and adds up the light that each one's glow
// puts on the screen. The second draws one lamp of the same share of the view at several heights and
// render scales, and compares how far its glow spreads. The third walks that lamp's view through the
// render scales in small steps, a frame for each, as the adaptive render scale does while a scene
// runs: the glow must not jump, and no step may make a texture. It does so with the lamp in the
// middle, at the right edge and in the bottom right corner, where a level's last texels hang over the
// picture. Other tests hold the glow of the four corners to one another, the light that wide bright
// areas keep, and what a custom effect reads of the chain. None needs a reference picture.
import { expect, type Page, test } from '@playwright/test';
import {
	BRIGHT_LIGHTS,
	DISC_LIGHT,
	DISC_ROWS,
	DOTS,
	discPlaces,
	discRadius,
	dotPlaces,
	lightOf,
	PATCH_HALF,
	PATCH_LIGHTS,
	REACHES,
	type Spread,
	SUN_LIGHT,
	spreadOf,
} from '../lib/bloom-dots.ts';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

interface Frame {
	error?: string;
	pixels: string;
}

/** The views' heights in pixels: a laptop's window, and the usual screens. */
const HEIGHTS = [900, 1080, 1440, 2160];
/** The most that one lamp's glow may differ from the mean of all, as a share of the mean. */
const OFF = 0.1;
/** The most that the share of the glow within such a distance may differ from its share at 1080 rows. */
const SPREAD_OFF = 0.05;
/** The most that a step of the render scale may move such a share, and the glow's whole light. */
const STEP_SPREAD_OFF = 0.01;
const STEP_LIGHT_OFF = 0.05;
/**
 * The same for a lamp at the picture's edge, where a level's texels cross the edge as they grow.
 */
const EDGE_LIGHT_OFF = 0.08;
const EDGE_SPREAD_OFF = 0.03;
/** The most that a lamp's glow in one corner may be over its glow in another. */
const CORNER_OFF = 1.1;
/**
 * The most that the glow of a bright patch may differ from the mean of its places. The ceiling of an
 * even area limits each pixel by itself. Where a patch's texture lies on both sides of it, the glow
 * also follows how sharp the pixels draw that texture at each place.
 */
const PATCH_OFF = { 60: 0.04, 100: 0.08 } as const;
/** The longest that one page may take to draw its image. */
const PAGE_MS = 180_000;
/**
 * The longest that one scale walk may take. Its 100 scales and their captures draw the whole
 * 1080-row view on the GPU, and a loaded SwiftShader machine did not finish it in three minutes.
 */
const WALK_PAGE_MS = 300_000;

/** The light of a square view of `rows` pixels of the sketch with `query`. */
async function viewLight(page: Page, gpu: string, rows: number, query: string) {
	const sketch = `/tests/pages/sketches/bloom-steady-sketch.ts?rows=${rows}&${query}`;
	await page.goto(
		`image.html?gpu=${gpu}&hold=0&preset=high&antialias=none&size=${rows}x${rows}&sketch=${encodeURIComponent(sketch)}`,
	);
	const frame = await pageResult<Frame>(page, PAGE_MS);
	expect(frame.error).toBeUndefined();
	const pixels = Buffer.from(frame.pixels, 'base64');
	return lightOf(pixels);
}

/**
 * The light that each lamp's glow adds within its cell, without the lamp's own pixels, which lie
 * within `core` pixels of its place.
 */
function glows(light: Float32Array, rows: number, core = 2): number[] {
	const half = Math.floor(rows / DOTS / 2) - 8;
	return dotPlaces(rows).map(([x, y]) => {
		let sum = 0;
		let beside = 0;
		for (let down = -half; down <= half; down++)
			for (let across = -half; across <= half; across++) {
				const away = Math.max(Math.abs(across), Math.abs(down));
				const at = light[(y + down) * rows + x + across]!;
				if (away > core) sum += at;
				if (away === core + 1) beside += at;
			}
		// The lamp covers its own glow, so the ring around it stands for the glow there.
		return sum + ((2 * core + 1) ** 2 * beside) / (8 * (core + 1));
	});
}

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const [name, size, heights] of [
		['the largest base', '', HEIGHTS],
		["Low's base", '&size=64', [540, 1080]],
	] as const)
		test(`a lamp of one pixel glows the same at every place with ${name} on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(PAGE_MS * heights.length + 60_000);
			for (const rows of heights) {
				const found = glows(await viewLight(page, gpu, rows, `dots${size}`), rows);
				const mean = found.reduce((sum, glow) => sum + glow, 0) / found.length;
				const [least, most] = [Math.min(...found) / mean, Math.max(...found) / mean];
				console.log(
					`BLOOMSTEADY ${gpu} ${rows}${size}: mean ${mean.toFixed(1)}, from ${least.toFixed(3)} to ${most.toFixed(3)} of it`,
				);
				expect.soft(mean, `${rows} rows: the lamps glow`).toBeGreaterThan(5);
				expect.soft(least, `${rows} rows: the weakest glow`).toBeGreaterThan(1 - OFF);
				expect.soft(most, `${rows} rows: the strongest glow`).toBeLessThan(1 + OFF);
			}
		});

// The first step holds back very bright light, so such a lamp's glow follows the count of pixels it
// lights rather than their light. With one sample per pixel, a lamp a few pixels wide lights a few
// pixels more or fewer as it moves by parts of a pixel, and a GPU's rasterizer may include or leave
// out an edge pixel that lies about 0.02 pixels from the sphere's outline (SwiftShader does, where
// an analytic circle does not). The sketch keeps the glow below white, so the picture itself shows
// the lit pixels: each clips white, while the glow stays well below it. Count those, rather than a
// circle's count, and the glow of each lit pixel is the same on every GPU.
const LIT_LEVEL = 0.8;
for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const [radius, light] of [2.4, 1.2].flatMap((r) =>
		BRIGHT_LIGHTS.map((l) => [r, l] as const),
	))
		test(`a lamp of ${radius} pixels and ${light} times white glows by the pixels it lights on ${gpu}`, async ({
			page,
		}) => {
			test.setTimeout(PAGE_MS + 60_000);
			const picture = await viewLight(page, gpu, 1080, `bright=${radius}&light=${light}`);
			const core = Math.ceil(radius) + 2;
			const found = glows(picture, 1080, core);
			const lit = dotPlaces(1080).map(([x, y]) => {
				let count = 0;
				for (let down = -core; down <= core; down++)
					for (let across = -core; across <= core; across++)
						if (picture[(y + down) * 1080 + x + across]! > LIT_LEVEL) count++;
				return count;
			});
			expect(
				lit.every((count) => count > 0),
				'every lamp lights a pixel',
			).toBe(true);
			const range = (values: number[]) => {
				const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
				return { mean, least: Math.min(...values) / mean, most: Math.max(...values) / mean };
			};
			const glow = range(found);
			const each = range(found.map((sum, k) => sum / (lit[k] as number)));
			console.log(
				`BLOOMSTEADY ${gpu} bright ${radius} at ${light}: mean ${glow.mean.toFixed(1)}, from ${glow.least.toFixed(3)} to ${glow.most.toFixed(3)} of it, for each lit pixel from ${each.least.toFixed(3)} to ${each.most.toFixed(3)} (${Math.min(...lit)} to ${Math.max(...lit)} lit pixels)`,
			);
			expect.soft(glow.mean, 'the lamps glow').toBeGreaterThan(5);
			expect.soft(each.least, 'the weakest glow of a lit pixel').toBeGreaterThan(1 - OFF);
			expect.soft(each.most, 'the strongest glow of a lit pixel').toBeLessThan(1 + OFF);
		});

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`the glow spreads over the same share of the view at every size on ${gpu}`, async ({
		page,
	}) => {
		const views = [
			...HEIGHTS.map((rows) => ({ rows, scale: 1 })),
			{ rows: 1080, scale: 0.75 },
			{ rows: 2160, scale: 0.75 },
		];
		test.setTimeout(PAGE_MS * views.length + 60_000);
		const found = [];
		for (const { rows, scale } of views) {
			const spread = spreadOf(await viewLight(page, gpu, rows, `scale=${scale}`), rows);
			console.log(
				`BLOOMSPREAD ${gpu} ${rows} at ${scale}: light ${(1e4 * spread.whole).toFixed(2)}, shares ${spread.shares.map((s) => s.toFixed(3)).join(' ')}`,
			);
			found.push({ rows, scale, ...spread });
		}
		const usual = found.find(({ rows }) => rows === 1080)!;
		for (const { rows, scale, shares, whole } of found) {
			expect
				.soft(whole / usual.whole, `the glow's light at ${rows} rows and a scale of ${scale}`)
				.toBeCloseTo(1, 1);
			shares.forEach((share, k) => {
				expect
					.soft(
						Math.abs(share - usual.shares[k]!),
						`the share within ${REACHES[k]} at ${rows} rows and a scale of ${scale}`,
					)
					.toBeLessThan(SPREAD_OFF);
			});
		}
	});

// A tent of the picture's own size has the same light at every place. The mirror at the picture's
// edges keeps the light that would leave it, but a coarse level's texels still lie at other parts of
// the edge as the scale moves, so a lamp there may move a little more.
//
// Over the whole walk the half-float levels lose a little light as they get coarser: on a Mac 4.5%
// in the middle and 5.6% in the corner, and on SwiftShader 5.4% in the middle, whose filtering
// rounds the levels a little differently. The middle allows 6% and the edges 10%.
for (const gpu of ['webgpu', 'compat', 'webgl2'])
	for (const [place, across, down, lightOff, spreadOff, drift] of [
		['in the middle', 0.5, 0.5, STEP_LIGHT_OFF, STEP_SPREAD_OFF, 0.06],
		['at the right edge', 0.97, 0.5, EDGE_LIGHT_OFF, EDGE_SPREAD_OFF, 0.1],
		['in the bottom right corner', 0.97, 0.97, EDGE_LIGHT_OFF, EDGE_SPREAD_OFF, 0.1],
	] as const)
		test(`the glow of a lamp ${place} does not jump as the render scale moves on ${gpu}`, async ({
			page,
		}) => {
			test.skip(
				test.info().project.name.includes('swiftshader'),
				'a software GPU draws 100 captures of a 1080-row view for hours',
			);
			test.setTimeout(WALK_PAGE_MS + 60_000);
			// One thread draws everything on the page, where the page counts the textures.
			await page.goto(
				`bloom-walk.html?gpu=${gpu}&preset=high&antialias=none&threads=off&render=main&rows=1080&across=${across}&down=${down}`,
			);
			const walk = await pageResult<{
				error?: string;
				before: number;
				walked: number;
				captured: number;
				made: { scale: number; texture: string }[];
				steps: (Spread & { scale: number })[];
			}>(page, WALK_PAGE_MS);
			expect(walk.error).toBeUndefined();
			expect(walk.steps.length).toBeGreaterThan(90);
			let [light, spread, at] = [0, 0, 1];
			walk.steps.slice(1).forEach((step, k) => {
				const last = walk.steps[k]!;
				const moved = Math.abs(step.whole / last.whole - 1);
				if (moved > light) [light, at] = [moved, step.scale];
				step.shares.forEach((share, i) => {
					spread = Math.max(spread, Math.abs(share - last.shares[i]!));
				});
			});
			const wholes = walk.steps.map(({ whole }) => whole / walk.steps[0]!.whole);
			const [least, most] = [Math.min(...wholes), Math.max(...wholes)];
			console.log(
				`BLOOMWALK ${gpu} ${place}: ${walk.steps.length} scales, a step moves the light by ${(100 * light).toFixed(1)}% (to the scale ${at}) and a share by ${spread.toFixed(4)} at most, the light stays from ${least.toFixed(3)} to ${most.toFixed(3)} of its start, ${walk.walked} textures made by the walk, and ${walk.captured} by its captures`,
			);
			console.log(
				`BLOOMWALK ${gpu} ${place}: light by scale ${walk.steps.flatMap(({ scale }, k) => (k % 5 ? [] : [`${scale} ${wholes[k]!.toFixed(3)}`])).join(', ')}`,
			);
			if (walk.walked > 0)
				console.log(
					`BLOOMWALK ${gpu} ${place}: textures ${walk.made.map(({ scale, texture }) => `${scale} ${texture}`).join('; ')}`,
				);
			expect.soft(light, "a step's change of the glow's light").toBeLessThan(lightOff);
			expect.soft(spread, "a step's change of the glow's shares").toBeLessThan(spreadOff);
			expect.soft(least, "the glow's least light").toBeGreaterThan(1 - drift);
			expect.soft(most, "the glow's most light").toBeLessThan(1 + drift);
			expect(walk.before).toBeGreaterThan(0);
			expect(walk.walked, 'the walk makes no engine texture').toBe(0);
		});

for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`a lamp glows the same in each corner of the picture on ${gpu}`, async ({ page }) => {
		const heights = [720, 800, 900];
		test.setTimeout(PAGE_MS * heights.length + 60_000);
		for (const rows of heights) {
			const light = await viewLight(page, gpu, rows, 'corners');
			const corners = [0, 0, 0, 0];
			const lamp = 0.016 * rows;
			for (let y = 0; y < rows; y++)
				for (let x = 0; x < rows; x++) {
					const [right, low] = [x >= rows / 2 ? 1 : 0, y >= rows / 2 ? 1 : 0];
					const middle = (side: number) => (side ? 0.97 : 0.03) * rows;
					if (Math.hypot(x + 0.5 - middle(right), y + 0.5 - middle(low)) > lamp)
						corners[2 * low + right]! += light[y * rows + x]!;
				}
			const off = Math.max(...corners) / Math.min(...corners);
			console.log(
				`BLOOMCORNER ${gpu} ${rows}: the strongest corner glows ${off.toFixed(3)} times the weakest (${corners.map((sum) => (sum / corners[0]!).toFixed(3)).join(' ')})`,
			);
			expect
				.soft(off, `the strongest corner over the weakest at ${rows} rows`)
				.toBeLessThan(CORNER_OFF);
		}
	});

// A small bright light is held back, and a wide bright area is not. Discs at white, which nothing holds
// back, show what each size of a brighter one would glow at its whole light.
for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`a growing bright disc keeps more of its light, up to all of it, on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(3 * PAGE_MS + 60_000);
		const halo = async (light: number) => {
			const picture = await viewLight(page, gpu, DISC_ROWS, `discs=${light}`);
			const half = Math.floor(DISC_ROWS / DOTS / 2) - 8;
			// The light beside a disc and outside the next, larger one, so that both show as much of it.
			return discPlaces().map(([x, y], k) =>
				[k, k + 1].map((outside) => {
					let sum = 0;
					for (let down = -half; down <= half; down++)
						for (let across = -half; across <= half; across++)
							if (Math.hypot(across, down) > discRadius(outside) + 1.5)
								sum += picture[(y + down) * DISC_ROWS + x + across]!;
					return sum;
				}),
			);
		};
		const [bright, sun] = [await halo(DISC_LIGHT), await halo(SUN_LIGHT)];
		const white = await halo(1);
		const kept = bright.map(([sum], k) => sum! / white[k]![0]!);
		const rises = kept.slice(1).map((share, k) => share - kept[k]!);
		const glows = bright.slice(1).map(([sum], k) => sum! / bright[k]![1]!);
		console.log(
			`BLOOMDISC ${gpu}: keeps ${kept.map((share) => share.toFixed(2)).join(' ')}; a step adds ${Math.min(...rises).toFixed(3)} to ${Math.max(...rises).toFixed(3)}, and its glow grows by ${Math.min(...glows).toFixed(3)} at least`,
		);
		const suns = sun.slice(1).map(([sum], k) => sum! / sun[k]![1]!);
		const [first, ...rest] = sun.map(([sum], k) => sum! / white[k]![0]!);
		console.log(
			`BLOOMDISC ${gpu} like the sun: gives ${rest.map((light) => (light / first!).toFixed(2)).join(' ')} times the smallest one's light for its size, and its glow grows by ${Math.min(...suns).toFixed(3)} at least`,
		);
		expect.soft(Math.min(...glows), 'the glow of a larger disc').toBeGreaterThan(0.99);
		expect.soft(Math.min(...suns), 'the glow of a larger sun').toBeGreaterThan(0.99);
		expect.soft(Math.min(...rises), 'the kept share does not fall').toBeGreaterThan(-0.03);
		expect.soft(Math.max(...rises), 'the kept share does not jump').toBeLessThan(0.1);
		expect.soft(kept.at(-1), 'the widest disc keeps its light').toBeGreaterThan(0.9);
		expect.soft(kept.at(-1), 'the widest disc adds no light').toBeLessThan(1.05);
	});

for (const [gpu, patch] of ['webgpu', 'compat', 'webgl2'].flatMap((g) =>
	PATCH_LIGHTS.map((l) => [g, l] as const),
))
	test(`a patch with texture up to ${patch} times white glows the same at every place on ${gpu}`, async ({
		page,
	}) => {
		test.setTimeout(PAGE_MS + 60_000);
		const off = PATCH_OFF[patch];
		const picture = await viewLight(page, gpu, 1080, `patches=${patch}`);
		const half = 1080 / DOTS / 2 - 8;
		const found = dotPlaces(1080).map(([x, y]) => {
			let sum = 0;
			for (let down = -half; down <= half; down++)
				for (let across = -half; across <= half; across++)
					if (Math.max(Math.abs(across), Math.abs(down)) > PATCH_HALF + 2)
						sum += picture[(y + down) * 1080 + x + across]!;
			return sum;
		});
		const mean = found.reduce((sum, glow) => sum + glow, 0) / found.length;
		const [least, most] = [Math.min(...found) / mean, Math.max(...found) / mean];
		console.log(
			`BLOOMPATCH ${gpu} at ${patch}: mean ${mean.toFixed(1)}, from ${least.toFixed(4)} to ${most.toFixed(4)} of it`,
		);
		expect.soft(mean, 'the patches glow').toBeGreaterThan(5);
		expect.soft(least, 'the weakest glow').toBeGreaterThan(1 - off);
		expect.soft(most, 'the strongest glow').toBeLessThan(1 + off);
	});

// A custom effect reads a level of the chain by its width on the screen, whatever the sizes that the
// frame draws, and nothing beside the picture's drawn part.
for (const gpu of ['webgpu', 'compat', 'webgl2'])
	test(`an effect's level of the glow keeps its width on ${gpu}`, async ({ page }) => {
		const views = [1, 0.9, 0.75, 0.6, 0.5];
		test.setTimeout(2 * PAGE_MS * views.length + 60_000);
		let usual: Spread | undefined;
		for (const scale of views) {
			const spread = spreadOf(await viewLight(page, gpu, 1080, `effect=3&scale=${scale}`), 1080);
			usual ??= spread;
			const flat = await viewLight(page, gpu, 1080, `effect=3&flat&scale=${scale}`);
			let [dark, lit] = [1, 0];
			for (const light of flat) [dark, lit] = [Math.min(dark, light), Math.max(lit, light)];
			console.log(
				`BLOOMEFFECT ${gpu} at ${scale}: light ${(1e4 * spread.whole).toFixed(2)}, shares ${spread.shares.map((s) => s.toFixed(3)).join(' ')}, a white view from ${dark.toFixed(3)} to ${lit.toFixed(3)}`,
			);
			expect.soft(spread.whole / usual.whole, `the light at ${scale}`).toBeCloseTo(1, 1);
			spread.shares.forEach((share, k) => {
				expect
					.soft(Math.abs(share - usual!.shares[k]!), `the share within ${REACHES[k]} at ${scale}`)
					.toBeLessThan(SPREAD_OFF);
			});
			expect.soft(dark, `the darkest pixel of a white view at ${scale}`).toBeGreaterThan(0.97);
		}
	});
