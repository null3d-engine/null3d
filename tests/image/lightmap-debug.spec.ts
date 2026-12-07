// The light-map debug views and switches on each GPU path. The page draws one light-mapped quad
// that fills the canvas and reads its frames back through the engine
// (tests/pages/lightmap-debug.ts). The zero view must mark the light map's block of zero texels in
// magenta, pixel for pixel, and nothing else, not even the ring of texels one step above zero
// around it. The plain view must show the radiance times the intensity, and the direction view a
// zero direction as mid-gray and a direction along x as (1, 0.5, 0.5). A material without a light
// map shows dark blue, and a mesh that fell back from the second set orange. Each switch must move
// the lit frame, and giving it back must restore the frame. A second run starts with
// `createEngine`'s `debug` option under an address switch, which wins over the option's value. The
// page builds its light map in code, so the test keeps no reference image.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';
import { LIGHT_MAP } from '../pages/lib/lightmap-debug-layout.ts';

type Color = [number, number, number];
interface Range {
	least: Color;
	most: Color;
}
interface ZeroMarks {
	inside: number;
	outside: number;
	block: number;
	grayOff: number;
}

/** What the page publishes. */
interface LightmapDebugResult {
	tier: string;
	width: number;
	height: number;
	zero: ZeroMarks;
	plainPatch: Range;
	plainZero: Color;
	directionZero: Range;
	directionX: Range;
	noMap: Color;
	fellBack: Color;
	litAgainShare: number;
	noMapsShare: number;
	noMapsLaterShare: number;
	mapsBackShare: number;
	noDirectionsShare: number;
	directionsBackShare: number;
	metalOffShare: number;
	metalOnShare: number;
	metalOnOffShare: number;
	metalBackShare: number;
	failures: string[];
	error?: string;
}

/** What the page publishes when it starts with the debug option. */
interface LightmapDebugStartResult {
	tier: string;
	width: number;
	height: number;
	started: ZeroMarks;
	restoredShare: number;
	switchedShare: number;
	failures: string[];
	error?: string;
}

/**
 * The most that a view's color may differ from the color that its shader writes, in 8-bit steps:
 * the output's step of dither and a step of rounding.
 */
const STEPS = 2;
/** The least share of the pixels that a switch must move. */
const LEAST_SWITCH_SHARE = 0.02;
/** The most share that a frame may move when it comes back: rounding alone. */
const MOST_RETURN_SHARE = 0.005;

/** The linear value of an sRGB channel from 0 to 1, and back. */
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const srgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** Expects each channel of `color` within `STEPS` of `want`'s. */
function expectNear(color: readonly number[], want: readonly number[], what: string) {
	for (let c = 0; c < 3; c++)
		expect(
			Math.abs((color[c] as number) - (want[c] as number)),
			`${what}, channel ${c}`,
		).toBeLessThanOrEqual(STEPS);
}

const PATHS = [
	{ gpu: 'webgpu', tier: 'webgpu' },
	{ gpu: 'compat', tier: 'webgpu-compat' },
	{ gpu: 'webgl2', tier: 'webgl2' },
] as const;

for (const { gpu, tier } of PATHS) {
	test(`the light-map views mark the zero texels and the switches move the lit frame on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(150_000);
		await page.setViewportSize({ width: 800, height: 600 });
		await page.goto(`lightmap-debug.html?gpu=${gpu}&preset=high&prepass=off`);
		const result = await pageResult<LightmapDebugResult>(page, 130_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(tier);
		expect([result.width, result.height]).toEqual([800, 600]);
		// Magenta covers the zero block exactly, and every other texel shows as a gray.
		expect(result.zero.inside).toBe(result.zero.block);
		expect(result.zero.outside).toBe(0);
		expect(result.zero.grayOff).toBeLessThanOrEqual(STEPS);
		// The plain view shows the radiance times the intensity, and black where the radiance is 0.
		const patch = LIGHT_MAP.patch.texel.map((byte) =>
			Math.round(srgb(linear(byte / 255) * LIGHT_MAP.intensity) * 255),
		);
		expectNear(result.plainPatch.least, patch, 'the darkest pixel of the patch');
		expectNear(result.plainPatch.most, patch, 'the brightest pixel of the patch');
		expectNear(result.plainZero, [0, 0, 0], 'the zero block in the plain view');
		// The direction view shows 0.5 + 0.5 d: mid-gray for a zero direction.
		expectNear(result.directionZero.least, [128, 128, 128], 'the zero direction, darkest');
		expectNear(result.directionZero.most, [128, 128, 128], 'the zero direction, brightest');
		expectNear(result.directionX.least, [255, 128, 128], 'the direction along x, darkest');
		expectNear(result.directionX.most, [255, 128, 128], 'the direction along x, brightest');
		expectNear(result.noMap, [13, 26, 102], 'a material without a light map');
		expectNear(result.fellBack, [255, 128, 0], 'a mesh that fell back from the second set');
		// Each switch moves the lit frame, also for a material made while it is on, and giving it
		// back restores the frame.
		expect(result.litAgainShare).toBeLessThan(MOST_RETURN_SHARE);
		expect(result.noMapsShare).toBeGreaterThan(LEAST_SWITCH_SHARE);
		expect(result.noMapsLaterShare).toBeLessThan(MOST_RETURN_SHARE);
		expect(result.mapsBackShare).toBeLessThan(MOST_RETURN_SHARE);
		expect(result.noDirectionsShare).toBeGreaterThan(LEAST_SWITCH_SHARE);
		expect(result.directionsBackShare).toBeLessThan(MOST_RETURN_SHARE);
		expect(result.metalOffShare).toBeGreaterThan(LEAST_SWITCH_SHARE);
		expect(result.metalOnShare).toBeGreaterThan(LEAST_SWITCH_SHARE);
		expect(result.metalOnOffShare).toBeGreaterThan(LEAST_SWITCH_SHARE);
		expect(result.metalBackShare).toBeLessThan(MOST_RETURN_SHARE);
		const share = (value: number) => `${(value * 100).toFixed(1)}%`;
		console.log(
			`LIGHTMAPDEBUG ${result.tier}: magenta ${result.zero.inside} of ${result.zero.block} in the block, ${result.zero.outside} outside, gray off by ${result.zero.grayOff}; patch ${result.plainPatch.least}-${result.plainPatch.most} for ${patch}; zero direction ${result.directionZero.least}-${result.directionZero.most}; x ${result.directionX.least}-${result.directionX.most}; no map ${result.noMap}; fell back ${result.fellBack}; light maps off ${share(result.noMapsShare)}, directions off ${share(result.noDirectionsShare)}, metal off ${share(result.metalOffShare)}, on ${share(result.metalOnShare)}`,
		);
	});

	test(`the debug start option draws from the first frame under the address's switch on ${tier}`, async ({
		page,
	}) => {
		test.setTimeout(120_000);
		await page.setViewportSize({ width: 800, height: 600 });
		await page.goto(
			`lightmap-debug.html?gpu=${gpu}&preset=high&prepass=off&start&lightmap-direction=off`,
		);
		const result = await pageResult<LightmapDebugStartResult>(page, 100_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(tier);
		expect([result.width, result.height]).toEqual([800, 600]);
		// The option's view draws the first frames.
		expect(result.started.inside).toBe(result.started.block);
		expect(result.started.outside).toBe(0);
		// The address's switch turns the directions off over the option's value: turning them on
		// moves the frame, and turning them off again draws the start's frame.
		expect(result.restoredShare).toBeGreaterThan(LEAST_SWITCH_SHARE);
		expect(result.switchedShare).toBeLessThan(MOST_RETURN_SHARE);
	});
}
