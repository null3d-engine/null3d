// The baked-light regression fixture, on each GPU path (tests/pages/lightmap-regression.ts). One
// light map holds the faults that a venue's bake can carry, and the scene has no environment and no
// direct light, so the map alone lights the frames. The map loads without padding, and its loaded
// direction keeps every zero texel of the file. In the file's 8-bit encoding and in a half-float
// copy, where a zero direction reaches the shader as exactly 0:
// - a direction exactly against the surface's normal, and one 150 degrees from it, keep the plain
//   map's light: the shader mirrors them into the surface's hemisphere, where a weight without the
//   mirror takes their light to 0 and to about a quarter;
// - a block of zero-length directions keeps the plain map's light: it leans to the mesh's normal,
//   where a plain normalize gives NaN for the half-float copy's exact zero;
// - a block of zero-length directions inside the opposite ones keeps it too, along the edges where
//   the filter blends the two, which a lean before the mirror cancels to zero;
// - a block of zero radiance draws black, with the direction and without it, and a block a few
//   sRGB steps above zero draws black too.
// Each load warns of the faults by code, with their counts: W1440 for the zero radiance block,
// which lit texels enclose, and W1441 for the zero-length directions under lit radiance. A
// material's `lightMapMinRadiance` lifts the zero and near-black blocks to one level, given at
// creation, with `set` and with `setUniform`, and through a map of another scale and its
// half-float copy. A small negative texel in the half-float map draws as it does without the
// option, which must leave it alone, and the floor above 0 lifts it.
// The map with its direction must draw every pixel of the quad as the plain map does, since the
// quad has no normal map: a mean over a block would hide a line one pixel wide.
// Under a normal map tilted 45 degrees, the weight differs from 1, and the relief quads show the
// mirror at work: each half of the second band draws every pixel as the first band's half beside
// it. The exact opposite draws as the normal, and the 150-degree direction as its mirror image, the
// 30-degree direction, which draws brighter or darker than the normal by its tilt. A guard that
// gave every faulted texel the normal would draw the 150-degree half as the normal. The relief
// checks read the frames without the probe grid, under which the two halves draw only about 4
// apart.
// A light map gives a metal nothing, so a light-mapped metal draws black until a room's reflection
// probe and an environment strength of 1 give it the room's reflection, and black again at 0. A
// metal draws the same with `environmentDiffuse: false`, which keeps every reflection. Under the
// same probe, a light-mapped matte surface with the option keeps its plain map's light plus a faint
// reflection, while the default adds the probe's diffuse light on top of the map's. Under a light
// probe grid, which draws through the grid's own shader builds, the same holds in both encodings,
// and the option drops the grid's diffuse light too. Every probe of the grid holds the same light,
// so the grid adds the same light everywhere: over each relief quad and the map quad, the light it
// adds in squares of 16 pixels differs by at most half a per cent of their light. The grid's light
// must also differ from the room probe's, so a grid that lights nothing fails. Every path draws
// 16-bit floats of scene color. WebGPU's default small-float scene color, which some GPUs write by
// rounding toward zero, would band a smooth light by one of its steps. The page builds the map in
// code, so the test keeps no reference image.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** The mean color of a block of a frame, and its largest channel. */
interface Block {
	rgb: [number, number, number];
	max: number;
}

/** A half of a relief quad's first band: its mean, and its largest step from the second band's. */
interface ReliefHalf {
	mean: number;
	step: number;
}

/** What the page publishes. */
interface LightmapRegressionResult {
	tier: string;
	ready: {
		formats: string[];
		zeroDirections: number[];
		warnings: { code: string; message: string }[][];
	};
	frames: Record<string, Record<string, Block>>;
	steps: Record<string, number>;
	reliefs: Record<string, { top: ReliefHalf; bottom: ReliefHalf }>;
	gridLights: Record<string, { spread: number; change: number }>;
	floors: Record<string, Record<string, Block>>;
	/** The half-float map's small negative block without the option and with it. */
	negatives: Record<string, Block>;
	failures: string[];
	error?: string;
}

/** The zero texels of the fixture's direction: a block of 6 by 6 and one of 12 by 12. */
const ZERO_DIRECTIONS = 6 * 6 + 12 * 12;
/** The zero texels of the fixture's radiance: one block of 24 by 24, which lit texels enclose. */
const ZERO_RADIANCE = 24 * 24;
/** The texels of the radiance and of its direction level. */
const RADIANCE_TEXELS = 128 * 64;
const DIRECTION_TEXELS = 64 * 32;
/** The most that a block's channel may differ from the plain map's in the same place: rounding. */
const SAME = 1.5;
/**
 * The largest step of one pixel between the map with its direction and the plain map. The weight
 * is 1 on a quad without a normal map, so the two draw alike, and a GPU's division may round one
 * pixel by a step.
 */
const ONE_STEP = 1;
/**
 * The largest channel of a black block: the final pass's dither moves a pixel by up to one 8-bit
 * step.
 */
const BLACK = 1;
/**
 * The least that the lit map draws, so a comparison is not of two black blocks. The map's light
 * lights a white matte surface at about 93 on every path, its texels' light over pi.
 */
const LEAST_LIT = 60;
/**
 * The least and the most that the probe's reflection adds to a matte surface without its diffuse
 * light. It adds about 3, and the probe's diffuse light would add over 100.
 */
const LEAST_REFLECTION = 1.5;
const MOST_REFLECTION = 12;
/** The least that the probe's or the grid's diffuse light adds to a matte surface that takes it. */
const LEAST_DIFFUSE = 40;
/** The least that the metal draws when the probe's reflection reaches it. */
const LEAST_METAL = 60;
/**
 * The least difference between a relief quad's first-band halves. Under the tilted normal map the
 * 30-degree direction and the normal draw about 9 apart, so the normal map and the direction act.
 */
const LEAST_RELIEF = 4;
/**
 * The largest step between two pixels in different places that draw the same light: each carries
 * its own step of the final pass's dither.
 */
const TWO_PLACES = 2;
/**
 * The largest gap between two squares of a quad in the light that the probe grid adds, as a share of
 * their light. What is left of the dither in the squares' means spreads them by up to about a
 * quarter of a per cent, and one step of a small-float scene color is one to three per cent.
 */
const EVEN_GRID = 0.005;
/**
 * The least change of a quad's light under the probe grid, as a share of the light under it. The
 * grid's diffuse light takes the place of the room probe's, which is brighter, so the map quad
 * darkens by about 77% of its light under the grid and each relief quad by about 22%. A grid that
 * lights nothing leaves the probe's light, a change of 0, which the spread alone reads as even.
 */
const LEAST_GRID_CHANGE = 0.1;
/**
 * The least radiance that the sketch's floored materials give the map, in the file's decoded light,
 * and the 8-bit level that a white matte surface draws under it. The map's light is divided by pi
 * and the output encodes sRGB, as the lit band's own figures show.
 */
const FLOOR = 0.05;
/**
 * The least lift that the floored relief quad draws over the plain one: its floor is above the
 * band's light, so every texel rises to it.
 */
const LEAST_ORDER_LIFT = 8;
/** The engine's sRGB encoding of linear color from 0 to 1. */
const encode = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const FLOORED = Math.round(encode(FLOOR / Math.PI) * 255);

const PATHS = [
	{ gpu: 'webgpu', tier: 'webgpu' },
	{ gpu: 'compat', tier: 'webgpu-compat' },
	{ gpu: 'webgl2', tier: 'webgl2' },
] as const;

/** Expects every channel of `block` within `most` of `reference`'s. */
function expectNear(
	block: Block | undefined,
	reference: Block | undefined,
	most: number,
	what: string,
) {
	expect(block, what).toBeDefined();
	expect(reference, what).toBeDefined();
	for (let c = 0; c < 3; c++)
		expect(
			Math.abs((block?.rgb[c] ?? 0) - (reference?.rgb[c] ?? 0)),
			`${what}, channel ${c}`,
		).toBeLessThanOrEqual(most);
}

/** A count of texels among the map's, as a warning's message gives it. */
const counted = (part: number, whole: number) =>
	`${part.toLocaleString('en-US')} of ${whole.toLocaleString('en-US')}`;

/** The mean of a block's three channels. */
const mean = (block: Block | undefined) =>
	((block?.rgb ?? [0, 0, 0]) as number[]).reduce((a, b) => a + b, 0) / 3;

for (const { gpu, tier } of PATHS)
	test(`a light map's faults draw as the fixture says on ${tier}`, async ({ page }) => {
		test.setTimeout(300_000);
		await page.setViewportSize({ width: 800, height: 600 });
		await page.goto(`lightmap-regression.html?gpu=${gpu}&preset=high&scene-format=rgba16f`);
		const result = await pageResult<LightmapRegressionResult>(page, 240_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(tier);
		const { frames, steps } = result;
		const report = (name: string) =>
			Object.entries(frames[name] ?? {})
				.map(([place, block]) => `${place} ${block.rgb.map((c) => c.toFixed(1)).join('/')}`)
				.join(', ');
		for (const name of Object.keys(frames))
			console.log(`LIGHTMAPREGRESSION ${tier} ${name}: ${report(name)}`);
		console.log(`LIGHTMAPREGRESSION ${tier} steps: ${JSON.stringify(steps)}`);
		console.log(`LIGHTMAPREGRESSION ${tier} reliefs: ${JSON.stringify(result.reliefs)}`);
		console.log(`LIGHTMAPREGRESSION ${tier} grid light: ${JSON.stringify(result.gridLights)}`);
		console.log(
			`LIGHTMAPREGRESSION ${tier} floors: ${Object.entries(result.floors)
				.map(
					([route, blocks]) =>
						`${route} ${blocks.nearBlack?.rgb.map((c) => c.toFixed(1)).join('/')}`,
				)
				.join(', ')}`,
		);
		console.log(
			`LIGHTMAPREGRESSION ${tier} negative: ${Object.entries(result.negatives)
				.map(([route, block]) => `${route} ${block.rgb.map((c) => c.toFixed(1)).join('/')}`)
				.join(', ')}`,
		);

		// Both maps reach the shader with every zero direction of the file.
		expect(result.ready.formats).toEqual(['rgba8unorm', 'rgba16float']);
		expect(result.ready.zeroDirections).toEqual([ZERO_DIRECTIONS, ZERO_DIRECTIONS]);
		// Each load warns of the zero radiance block and of the zero directions under lit radiance.
		expect(result.ready.warnings).toHaveLength(2);
		for (const [at, warnings] of result.ready.warnings.entries()) {
			const what = `the ${['rgb8', 'half'][at]} map's warnings`;
			expect(
				warnings.map((warning) => warning.code),
				what,
			).toEqual(['W1440', 'W1441']);
			expect(warnings[0]?.message, what).toContain(
				`${counted(ZERO_RADIANCE, RADIANCE_TEXELS)} radiance texels`,
			);
			expect(warnings[1]?.message, what).toContain(
				`${counted(ZERO_DIRECTIONS, DIRECTION_TEXELS)} texels`,
			);
		}

		for (const light of ['', 'grid '])
			for (const encoding of ['rgb8', 'half']) {
				const plain = frames[`${light}plain:${encoding}`] ?? {};
				const directional = frames[`${light}directional:${encoding}`] ?? {};
				const what = `the ${encoding} map${light ? ' under the grid' : ''}`;
				expect(mean(plain.lit), what).toBeGreaterThan(LEAST_LIT);
				// The plain map lights every band alike apart from the zero block.
				for (const place of ['opposed', 'zeroOpposed', 'below', 'zeroDirection'])
					expectNear(plain[place], plain.lit, SAME, `${place} of ${what}`);
				// The direction moves no pixel of a surface without a normal map, whatever it holds.
				expect(steps[`${light}${encoding}`], `${what} with its direction`).toBeLessThanOrEqual(
					ONE_STEP,
				);
				for (const place of ['lit', 'opposed', 'zeroOpposed', 'below', 'zeroDirection'])
					expectNear(directional[place], plain[place], SAME, `${place} of ${what}, directional`);
			}
		for (const encoding of ['rgb8', 'half']) {
			const plain = frames[`plain:${encoding}`] ?? {};
			// Under the tilted normal map, each faulted half draws as its mirror image, without the grid.
			const relief = result.reliefs[encoding];
			const what = `the ${encoding} relief quad`;
			expect(relief, what).toBeDefined();
			expect(
				Math.abs((relief?.bottom.mean ?? 0) - (relief?.top.mean ?? 0)),
				`the tilt between the halves of ${what}`,
			).toBeGreaterThan(LEAST_RELIEF);
			expect(relief?.top.step, `the opposed half of ${what}`).toBeLessThanOrEqual(TWO_PLACES);
			expect(relief?.bottom.step, `the 150-degree half of ${what}`).toBeLessThanOrEqual(TWO_PLACES);
			// Zero radiance draws black, with or without the direction.
			expect(plain.zeroRadiance?.max).toBeLessThanOrEqual(BLACK);
			// The near-black block draws black too, as a few sRGB steps can at the venue's light.
			expect(plain.nearBlack?.max).toBeLessThanOrEqual(BLACK);
			expect(frames[`directional:${encoding}`]?.zeroRadiance?.max).toBeLessThanOrEqual(BLACK);
			// A light map gives a metal nothing.
			expect(plain.metal?.max).toBeLessThanOrEqual(BLACK);
			expect(plain.metalKept?.max).toBeLessThanOrEqual(BLACK);
		}
		// The half-float copy holds the same light.
		expectNear(frames['plain:half']?.lit, frames['plain:rgb8']?.lit, SAME, 'the half-float map');
		// The floored relief quad carries the floor with the direction: the floor lifts the band's
		// light, and the weight shades the lifted light, which a floor after the weight would draw flat.
		const order = result.reliefs.order;
		const plainRelief = result.reliefs.rgb8;
		expect(order, 'the floored relief quad').toBeDefined();
		expect(
			Math.abs((order?.bottom.mean ?? 0) - (order?.top.mean ?? 0)),
			'the floored relief quad halves',
		).toBeGreaterThan(LEAST_RELIEF);
		const orderMean = ((order?.top.mean ?? 0) + (order?.bottom.mean ?? 0)) / 2;
		const plainMean = ((plainRelief?.top.mean ?? 0) + (plainRelief?.bottom.mean ?? 0)) / 2;
		expect(orderMean - plainMean, 'the floor lift over the relief').toBeGreaterThan(
			LEAST_ORDER_LIFT,
		);

		const plain = frames['plain:rgb8'] ?? {};
		const probe = frames.probe ?? {};
		// The room's probe gives the metal its reflection, and an environment strength of 0 takes all
		// of it away again. The option keeps every reflection of a metal.
		expect(mean(probe.metal)).toBeGreaterThan(LEAST_METAL);
		expectNear(probe.metalKept, probe.metal, SAME, 'the metal without diffuse light, probe');
		expect(frames['metal-off']?.metal?.max).toBeLessThanOrEqual(BLACK);
		// Without the probe, both matte surfaces draw the map's light alone.
		expectNear(plain.kept, plain.lit, SAME, 'the matte surface without diffuse light, no probe');
		expectNear(plain.doubled, plain.lit, SAME, 'the matte surface with diffuse light, no probe');
		// Under the probe, the surface without diffuse light keeps the map's light and gains a faint
		// reflection; the default adds the probe's diffuse light, counting the room's light twice.
		const reflection = mean(probe.kept) - mean(plain.kept);
		const diffuse = mean(probe.doubled) - mean(plain.doubled);
		// Under the grid, the surface without diffuse light keeps the map's light and the probe's
		// reflection, and the default takes the grid's light on top.
		const grid = frames['grid plain:rgb8'] ?? {};
		const gridReflection = mean(grid.kept) - mean(plain.kept);
		const gridDiffuse = mean(grid.doubled) - mean(grid.kept);
		console.log(
			`LIGHTMAPREGRESSION ${tier}: the probe adds ${reflection.toFixed(1)} without diffuse light and ${diffuse.toFixed(1)} with it; the metal draws ${mean(probe.metal).toFixed(1)}; under the grid ${gridReflection.toFixed(1)} without diffuse light and ${gridDiffuse.toFixed(1)} more with it`,
		);
		expect(reflection).toBeGreaterThan(LEAST_REFLECTION);
		expect(reflection).toBeLessThan(MOST_REFLECTION);
		expect(diffuse).toBeGreaterThan(LEAST_DIFFUSE);
		expect(gridReflection).toBeLessThan(MOST_REFLECTION);
		expect(gridDiffuse).toBeGreaterThan(LEAST_DIFFUSE);
		// The grid changes the light over each quad, and the same everywhere.
		expect(Object.keys(result.gridLights)).toEqual(['relief rgb8', 'relief half', 'map']);
		for (const [quad, { spread, change }] of Object.entries(result.gridLights)) {
			expect(Math.abs(change), `the grid's change over the ${quad} quad`).toBeGreaterThan(
				LEAST_GRID_CHANGE,
			);
			expect(spread, `the grid's light over the ${quad} quad`).toBeLessThanOrEqual(EVEN_GRID);
		}
		// The least radiance lifts the zero and near-black blocks to one level, given at creation,
		// with set and with setUniform, and on a map of another scale and its half-float copy.
		expect(Object.keys(result.floors)).toEqual([
			'floor:create',
			'floor:set',
			'floor:uniform',
			'floor:venue',
			'floor:scale4',
			'floor:half4',
		]);
		for (const [route, blocks] of Object.entries(result.floors))
			for (const place of ['zeroRadiance', 'nearBlack']) {
				const block = blocks[place];
				expect(block, `${route}: the ${place} block`).toBeDefined();
				for (let c = 0; c < 3; c++)
					expect(
						Math.abs((block?.rgb[c] ?? 0) - FLOORED),
						`${route}: the ${place} block, channel ${c}`,
					).toBeLessThanOrEqual(TWO_PLACES);
			}
		// A small negative texel in the half-float map draws as it does without the least radiance,
		// which must leave it alone, and the floor above 0 lifts it.
		expect(
			result.negatives['negative:plain']?.max,
			'the negative block without the option',
		).toBeLessThanOrEqual(BLACK);
		const flooredNegative = result.negatives['negative:floor'];
		expect(flooredNegative, 'the negative block under the floor').toBeDefined();
		for (let c = 0; c < 3; c++)
			expect(
				Math.abs((flooredNegative?.rgb[c] ?? 0) - FLOORED),
				`the negative block, channel ${c}`,
			).toBeLessThanOrEqual(TWO_PLACES);
	});
