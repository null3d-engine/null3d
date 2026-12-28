// The light-map debug views and switches on each GPU path. The page draws one light-mapped quad
// that fills the canvas and reads its frames back through the engine
// (tests/pages/lightmap-debug.ts). The zero view must mark the light map's block of zero texels in
// magenta, pixel for pixel, and nothing else, not even the ring of texels one step above zero
// around it. The plain view must show the radiance times the intensity, and the direction view a
// zero direction as mid-gray and a direction along x as (1, 0.5, 0.5). A material without a light
// map shows dark blue, and a mesh that fell back from the second set orange. Each switch must move
// the lit frame, and giving it back must restore the frame. The same marks must hold for a light
// map of half floats, for a radiance and a direction in textures of the sketch's own, for a
// material with parallax, for the second set over a quad that has one, and for RGBM bytes, whose
// zero block is zero only once decoded. A material's least radiance shows in the plain view in its
// zero block. The views and the switches each draw on a page of their own, with the depth
// prepass. A third run starts with `createEngine`'s `debug` option under an address switch, which
// wins over the option's value, with the sketch on a worker and on the page's thread. The page
// builds its light map in code, so the test keeps no reference image.
import { expect, test } from '@playwright/test';
import { SOFTWARE_GPU } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';
import { LIGHT_MAP, type OtherMaterial } from '../pages/lib/lightmap-debug-layout.ts';

type Color = [number, number, number];
interface Range {
	least: Color;
	most: Color;
}
interface ZeroMarks {
	inside: number;
	outside: number;
	block: number;
	nearBlackInside: number;
	nearBlackOutside: number;
	ring: number;
	grayOff: number;
}

/** What the page publishes for the views. */
interface LightmapViewsResult {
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
	others: Record<OtherMaterial, OtherMarks>;
	failures: string[];
	error?: string;
}

/** What the page publishes for the switches. */
interface LightmapSwitchesResult {
	tier: string;
	width: number;
	height: number;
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

/** The zero view's marks and the patches of the plain and direction views of one material. */
interface OtherMarks {
	zero: ZeroMarks;
	plainPatch: Range;
	/** The plain view's color of the zero block's middle. */
	plainZero: Color;
	directionZero: Range;
	directionX: Range;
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

/** The direction view's zero direction, its direction along x, and the views' mark of nothing. */
const MID_GRAY = [128, 128, 128];
const ALONG_X = [255, 128, 128];
const NOTHING_SHOWN = [13, 26, 102];

/** The linear value of an sRGB channel from 0 to 1, and back. */
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const srgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

/** The level that the plain view draws under the floor material's least radiance. */
const FLOORED = Math.round(srgb(LIGHT_MAP.lightMapMinRadiance * LIGHT_MAP.intensity) * 255);

/** Expects each channel of `color` within `STEPS` of `want`'s. */
function expectNear(color: readonly number[], want: readonly number[], what: string) {
	for (let c = 0; c < 3; c++)
		expect(
			Math.abs((color[c] as number) - (want[c] as number)),
			`${what}, channel ${c}`,
		).toBeLessThanOrEqual(STEPS);
}

/** Expects the zero view's magenta on the zero block alone, and gray elsewhere. */
function expectZeroMarks(zero: ZeroMarks, what: string) {
	expect(zero.inside, `${what}: magenta inside the zero block`).toBe(zero.block);
	expect(zero.outside, `${what}: magenta outside the zero block`).toBe(0);
	expect(zero.grayOff, `${what}: the other texels' gray`).toBeLessThanOrEqual(STEPS);
}

/**
 * Expects the near-black marks on the ring around the zero block alone: the ring's texels lie one
 * sRGB step above zero, which draws black, and the view marks them red.
 */
function expectNearBlackMarks(zero: ZeroMarks, what: string) {
	expect(zero.nearBlackInside, `${what}: near-black marks on the ring`).toBe(zero.ring);
	expect(zero.nearBlackOutside, `${what}: near-black marks outside the ring`).toBe(0);
}

/** Expects every pixel of `range` within `STEPS` of `want`. */
function expectRange(range: Range, want: readonly number[], what: string) {
	expectNear(range.least, want, `${what}, darkest`);
	expectNear(range.most, want, `${what}, brightest`);
}

/** A share of the pixels as a percentage, for the run's log. */
const share = (value: number) => `${(value * 100).toFixed(1)}%`;

/** The view's sRGB bytes of `bytes` read as linear values times the light map's intensity. */
const scaled = (bytes: readonly number[], decode: (c: number) => number) =>
	bytes.map((byte) => Math.round(srgb(decode(byte / 255) * LIGHT_MAP.intensity) * 255));

/**
 * The page's preset and the repeats that confirm each of its frames. The views and the switches act
 * on light-map channels, which the preset does not change, and a software GPU draws the lit frame
 * slowly, more so with the higher presets' shadows and screen effects. Each sketch message waits
 * for the scene's pipelines, so on a software GPU one repeat confirms a frame.
 */
const pace = (project: string) =>
	project === 'chromium-swiftshader' ? 'preset=low&settle=1' : 'preset=high&settle=3';

// Each test opens a page of its own, so they run in parallel, and CI's split by time can divide the
// file between shards. In order, they hold one shard for longer than any other file.
test.describe.configure({ mode: 'parallel' });

const PATHS = [
	{ gpu: 'webgpu', tier: 'webgpu' },
	{ gpu: 'compat', tier: 'webgpu-compat' },
	{ gpu: 'webgl2', tier: 'webgl2' },
] as const;

/**
 * The thread of the sketch in the start option's runs. SwiftShader draws each thread and each
 * backend once: the option reaches the engine the same way on every path.
 */
const START_THREADS: Readonly<
	Record<(typeof PATHS)[number]['gpu'], readonly ('worker' | 'main')[]>
> = SOFTWARE_GPU
	? { webgpu: ['worker'], compat: [], webgl2: ['main'] }
	: { webgpu: ['worker', 'main'], compat: ['worker', 'main'], webgl2: ['worker', 'main'] };

for (const { gpu, tier } of PATHS) {
	test(`the light-map views mark the zero texels on ${tier}`, async ({ page }, testInfo) => {
		test.setTimeout(300_000);
		await page.setViewportSize({ width: 800, height: 600 });
		await page.goto(`lightmap-debug.html?gpu=${gpu}&${pace(testInfo.project.name)}&prepass=on`);
		const result = await pageResult<LightmapViewsResult>(page, 240_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(tier);
		expect([result.width, result.height]).toEqual([800, 600]);
		// Magenta covers the zero block exactly, and every other texel shows as a gray.
		expectZeroMarks(result.zero, 'the light map');
		expectNearBlackMarks(result.zero, 'the light map');
		// The plain view shows the radiance times the intensity, and black where the radiance is 0.
		const patch = scaled(LIGHT_MAP.patch.texel, linear);
		expectRange(result.plainPatch, patch, 'the patch in the plain view');
		expectNear(result.plainZero, [0, 0, 0], 'the zero block in the plain view');
		// The direction view shows 0.5 + 0.5 d: mid-gray for a zero direction.
		expectRange(result.directionZero, MID_GRAY, 'the zero direction');
		expectRange(result.directionX, ALONG_X, 'the direction along x');
		expectNear(result.noMap, NOTHING_SHOWN, 'a material without a light map');
		expectNear(result.fellBack, [255, 128, 0], 'a mesh that fell back from the second set');
		// The other light maps show the same marks. A texture of the sketch's own holds the
		// radiance's bytes as linear values, RGBM scales them by its alpha before it decodes them as
		// sRGB, and neither the second set's light map nor the RGBM one has a direction.
		const { half, own, parallax, secondSet, rgbm, floor } = result.others;
		for (const [name, marks] of Object.entries(result.others)) expectZeroMarks(marks.zero, name);
		for (const [name, marks] of [
			['half', half],
			['parallax', parallax],
			['secondSet', secondSet],
		] as const)
			expectRange(marks.plainPatch, patch, `${name}: the patch in the plain view`);
		expectRange(
			own.plainPatch,
			scaled(LIGHT_MAP.patch.texel, (c) => c),
			'own: the patch',
		);
		const rgbmScale = (LIGHT_MAP.rgbmAlpha / 255) * 8;
		expectRange(
			rgbm.plainPatch,
			scaled(LIGHT_MAP.patch.texel, (c) => linear(c * rgbmScale)),
			'rgbm: the patch',
		);
		// The plain view shows the material's least radiance in the zero block, as the lit shader
		// draws it.
		expectNear(floor.plainZero, [FLOORED, FLOORED, FLOORED], 'floor: the zero block');
		for (const [name, marks] of [
			['half', half],
			['own', own],
			['parallax', parallax],
		] as const) {
			expectRange(marks.directionZero, MID_GRAY, `${name}: the zero direction`);
			expectRange(marks.directionX, ALONG_X, `${name}: the direction along x`);
		}
		for (const [name, marks] of [
			['secondSet', secondSet],
			['rgbm', rgbm],
		] as const)
			expectRange(marks.directionZero, NOTHING_SHOWN, `${name}: no direction`);
		// The views leave the lit frame as it was.
		expect(result.litAgainShare).toBeLessThan(MOST_RETURN_SHARE);
		console.log(
			`LIGHTMAPDEBUG ${result.tier}: magenta ${result.zero.inside} of ${result.zero.block} in the block, ${result.zero.outside} outside, gray off by ${result.zero.grayOff}; patch ${result.plainPatch.least}-${result.plainPatch.most} for ${patch}; zero direction ${result.directionZero.least}-${result.directionZero.most}; x ${result.directionX.least}-${result.directionX.most}; no map ${result.noMap}; fell back ${result.fellBack}; lit frame after the views ${share(result.litAgainShare)}`,
		);
		for (const [name, marks] of Object.entries(result.others))
			console.log(
				`LIGHTMAPDEBUG ${result.tier} ${name}: magenta ${marks.zero.inside} of ${marks.zero.block}, ${marks.zero.outside} outside, gray off by ${marks.zero.grayOff}; patch ${marks.plainPatch.least}-${marks.plainPatch.most}; zero direction ${marks.directionZero.least}-${marks.directionZero.most}; x ${marks.directionX.least}-${marks.directionX.most}`,
			);
	});

	test(`the light-map switches move the lit frame and giving them back restores it on ${tier}`, async ({
		page,
	}, testInfo) => {
		// The views above still draw in compatibility mode there. A fault of its switches alone shows on
		// a real GPU.
		test.skip(
			SOFTWARE_GPU && gpu === 'compat',
			'the software GPU takes minutes for the switches on this path',
		);
		test.setTimeout(300_000);
		await page.setViewportSize({ width: 800, height: 600 });
		await page.goto(
			`lightmap-debug.html?gpu=${gpu}&${pace(testInfo.project.name)}&prepass=on&part=switches`,
		);
		const result = await pageResult<LightmapSwitchesResult>(page, 240_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(tier);
		expect([result.width, result.height]).toEqual([800, 600]);
		// Each switch moves the lit frame, also for a material made while it is on, and giving it
		// back restores the frame.
		expect(result.noMapsShare).toBeGreaterThan(LEAST_SWITCH_SHARE);
		expect(result.noMapsLaterShare).toBeLessThan(MOST_RETURN_SHARE);
		expect(result.mapsBackShare).toBeLessThan(MOST_RETURN_SHARE);
		expect(result.noDirectionsShare).toBeGreaterThan(LEAST_SWITCH_SHARE);
		expect(result.directionsBackShare).toBeLessThan(MOST_RETURN_SHARE);
		expect(result.metalOffShare).toBeGreaterThan(LEAST_SWITCH_SHARE);
		expect(result.metalOnShare).toBeGreaterThan(LEAST_SWITCH_SHARE);
		expect(result.metalOnOffShare).toBeGreaterThan(LEAST_SWITCH_SHARE);
		expect(result.metalBackShare).toBeLessThan(MOST_RETURN_SHARE);
		console.log(
			`LIGHTMAPDEBUG ${result.tier} switches: light maps off ${share(result.noMapsShare)}, back ${share(result.mapsBackShare)}; directions off ${share(result.noDirectionsShare)}, back ${share(result.directionsBackShare)}; metal off ${share(result.metalOffShare)}, on ${share(result.metalOnShare)}, back ${share(result.metalBackShare)}`,
		);
	});

	for (const thread of START_THREADS[gpu])
		test(`the debug start option draws from the first frame under the address's switch on ${tier} with the sketch on the ${thread} thread`, async ({
			page,
		}, testInfo) => {
			test.setTimeout(300_000);
			await page.setViewportSize({ width: 800, height: 600 });
			await page.goto(
				`lightmap-debug.html?gpu=${gpu}&${pace(testInfo.project.name)}&prepass=off&sketch-thread=${thread}&start&lightmap-direction=off`,
			);
			const result = await pageResult<LightmapDebugStartResult>(page, 240_000);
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
