// The lit channels and the pixel probe over the light-map debug page's materials
// (tests/pages/lightmap-debug.ts): a weight above and below 1 checked against the probe's own
// normals, the environment's share with and without a strong area light, a light probe grid in
// the total but not the numerator, an alpha-masked pair's cut-out, a coat, a vertex colour, a
// parallax pair, a placed light map, a map whose file scale is 2, and a paused engine's refusal.
import { expect, type Page } from '@playwright/test';
import { pageResult } from './page-result.ts';

type Vec3 = [number, number, number];

interface Channels {
	weightHigh: { byte: number; weight: number; expected: number };
	weightLow: { byte: number; weight: number; expected: number };
	share: {
		environment: number;
		environmentByte: number;
		environmentLimits: string[];
		withArea: number;
		withAreaByte: number;
		withAreaLimits: string[];
		hiddenLimits: string[];
		elsewhereLimits: string[];
		shortLimits: string[];
		cameraLayerLimits: string[];
		litEnvironment: number[];
		litArea: number[];
	};
	grid: {
		only: number;
		onlyByte: number;
		onlyLimits: string[];
		withEnvironment: number;
		withEnvironmentByte: number;
		withEnvironmentLimits: string[];
		metalLimits: string[];
	};
	mask: { litHole: number[]; hole: number[]; solid: number[]; limits: string[] };
	coat: { share: number; byte: number; limits: string[] };
	vertex: { share: number; byte: number; limits: string[] };
	sheen: { limits: string[] };
	lightThrough: { limits: string[] };
	weighted: { limits: string[] };
	rowValues: { limits: string[] };
	parallax: { weight: number | null; byte: number };
	placed: { placed: Vec3; mappedAtShifted: Vec3; mappedAtPlace: Vec3 };
	scaled: { redInPatch: number; radiance: Vec3 | null; verdict: string | null };
	paused: string;
}

interface ChannelResult {
	tier: string;
	channels: Channels;
	failures: string[];
	/** The page's whole time from its start to its result, on the page that checks materials. */
	pageMs?: number;
	error?: string;
}

interface HoldResult {
	tier: string;
	held: string;
	failures: string[];
	error?: string;
}

/** The most that a channel's 8-bit value may differ from the value the probe read. */
const CHANNEL_STEP = 3 / 255;
/** The most that the probe's weight may differ from the weight its own normals give. */
const WEIGHT_STEP = 0.03;
/** The least that a placed map's radiance may differ from the same point without its placement. */
const PLACEMENT_STEP = 0.02;
/**
 * The most that the materials page may take. Every probe reads eight frames back and each material
 * builds its pipelines, so the page costs more than the rest of its tier. A CI runner takes up to
 * about 1.55 times its usual time, so the budget sits above that and below the test's own limit: a
 * regression then names its figure rather than reaching the limit.
 */
const MATERIALS_PAGE_BUDGET_MS = 900_000;

export async function channelsShareChecks(
	page: Page,
	gpu: string,
	tier: string,
	project: string,
): Promise<void> {
	// The channels compare light-map views, which the preset does not change, and a software
	// GPU draws the high preset's shadows slowly.
	const software = project === 'chromium-swiftshader';
	const preset = software ? 'low' : 'high';
	await page.setViewportSize({ width: 800, height: 600 });
	await page.goto(
		`lightmap-debug.html?gpu=${gpu}&preset=${preset}&settle=${software ? 1 : 3}&prepass=on&channels=1`,
	);
	const result = await pageResult<ChannelResult>(page, 900_000);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	expect(result.tier).toBe(tier);
	const channels = result.channels;

	// The weight channel shows the guard's weight: the ridge slopes give a weight above 1 and a
	// weight below 1, and each matches the probe's own normals.
	expect(channels.weightHigh.byte, 'the weight above one').toBeGreaterThan(128);
	expect(channels.weightHigh.weight, 'the probe weight above one').not.toBeNull();
	expect(
		Math.abs(channels.weightHigh.weight - channels.weightHigh.expected),
		'the probe weight above one',
	).toBeLessThanOrEqual(WEIGHT_STEP);
	expect(
		Math.abs((channels.weightHigh.byte / 255) * 2 - channels.weightHigh.expected),
		'the channel byte above one',
	).toBeLessThanOrEqual(WEIGHT_STEP);
	expect(channels.weightLow.byte, 'the weight below one').toBeLessThan(128);
	expect(channels.weightLow.weight, 'the probe weight below one').not.toBeNull();
	expect(
		Math.abs(channels.weightLow.weight - channels.weightLow.expected),
		'the probe weight below one',
	).toBeLessThanOrEqual(WEIGHT_STEP);
	expect(
		Math.abs((channels.weightLow.byte / 255) * 2 - channels.weightLow.expected),
		'the channel byte below one',
	).toBeLessThanOrEqual(WEIGHT_STEP);
	expect(channels.weightHigh.expected, 'the high weight').toBeGreaterThan(1.02);
	expect(channels.weightLow.expected, 'the low weight').toBeLessThan(0.98);

	// The environment alone fills the share and the channel shows what the probe read. An area
	// light is not in the channel's build: the lit frame brightens, and the share stays as it
	// was. The docs state that limit.
	expect(channels.share.environment, 'the environment share').toBeGreaterThan(0.8);
	expect(
		Math.abs(channels.share.environment - channels.share.environmentByte / 255),
		'the share byte',
	).toBeLessThanOrEqual(CHANNEL_STEP);
	expect(Math.max(...channels.share.litArea), 'the lit frame under the area light').toBeGreaterThan(
		Math.max(...channels.share.litEnvironment) + 2,
	);
	expect(
		Math.abs(channels.share.withArea - channels.share.environment),
		'the share beside an area light',
	).toBeLessThanOrEqual(0.02);
	expect(
		Math.abs(channels.share.withArea - channels.share.withAreaByte / 255),
		'the area share byte',
	).toBeLessThanOrEqual(CHANNEL_STEP);
	// The probe names the omitted light, so a reader does not take the share for the frame's.
	expect(channels.share.environmentLimits, 'the share along the environment').toEqual([]);
	expect(channels.share.withAreaLimits, 'the share beside the area light').toContain(
		'an area light',
	);
	// A hidden light, a light on another layer and a light too short to reach the point give
	// the pair no light, so the probe does not name them.
	expect(channels.share.hiddenLimits, 'the hidden area light').not.toContain('an area light');
	expect(channels.share.elsewhereLimits, 'the area light elsewhere').not.toContain('an area light');
	expect(channels.share.shortLimits, 'the short area light').not.toContain('an area light');
	// The camera draws two layers, the object sits on one and the light on the other: the
	// frame takes the light, so the probe names it.
	expect(channels.share.cameraLayerLimits, 'the area light on the camera layer').toContain(
		'an area light',
	);
}

// The materials' channels: a grid, a mask, a coat, a vertex colour, a sheen, light through the
// surface, weighted blending, a batch row's values, parallax, a placed map, a scaled map and a
// paused engine. Each part runs as a page of its own, so a software GPU's long page stays within a
// shard's time.
export async function channelsMaterialChecks(
	page: Page,
	gpu: string,
	tier: string,
	project: string,
): Promise<void> {
	const software = project === 'chromium-swiftshader';
	const preset = software ? 'low' : 'high';
	// Every check reads points of the channel frames and one small patch, so a quarter of the
	// pixels holds them and each capture costs a quarter of the work.
	await page.setViewportSize({ width: 400, height: 300 });
	await page.goto(
		`lightmap-debug.html?gpu=${gpu}&preset=${preset}&settle=${software ? 1 : 3}&prepass=on&channels=2`,
	);
	const result = await pageResult<ChannelResult>(page, MATERIALS_PAGE_BUDGET_MS + 60_000);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	expect(result.tier).toBe(tier);
	expect(
		result.pageMs,
		`the materials page takes its ${MATERIALS_PAGE_BUDGET_MS / 1000}-second budget`,
	).toBeLessThanOrEqual(MATERIALS_PAGE_BUDGET_MS);
	const channels = result.channels;

	// A grid is in neither side of the channel's build: with no environment the share is 0,
	// and with one it is the environment's, as without the grid.
	expect(channels.grid.only, 'a grid-lit surface alone').toBeLessThanOrEqual(0.02);
	expect(channels.grid.onlyByte, 'the grid-lit byte').toBeLessThanOrEqual(CHANNEL_STEP * 255);
	expect(
		Math.abs(channels.grid.withEnvironment - channels.share.environment),
		'the share beside a grid',
	).toBeLessThanOrEqual(0.02);
	expect(
		Math.abs(channels.grid.withEnvironment - channels.grid.withEnvironmentByte / 255),
		'the grid share byte',
	).toBeLessThanOrEqual(CHANNEL_STEP);
	expect(channels.grid.onlyLimits, 'the grid alone').toContain('a light probe grid');
	expect(channels.grid.withEnvironmentLimits, 'the grid beside the environment').toContain(
		'a light probe grid',
	);
	expect(channels.grid.metalLimits, 'the metal beside the grid').not.toContain(
		'a light probe grid',
	);

	// The frame cuts the mask's hole; the channel's build carries no alpha test and draws the
	// surface there. The docs state that limit.
	expect(Math.max(...channels.mask.litHole), 'the lit hole').toBeLessThanOrEqual(2);
	expect(Math.max(...channels.mask.hole), 'the channel over the hole').toBeGreaterThan(100);
	expect(Math.max(...channels.mask.solid), 'the masked solid').toBeGreaterThan(100);
	expect(channels.mask.limits, 'the masked pair').toContain('an alpha test');

	// A coat and a vertex colour draw the shading the channel's build carries, and the channel
	// shows what the probe read.
	expect(channels.coat.share, 'the coat share').toBeGreaterThan(0.8);
	expect(
		Math.abs(channels.coat.share - channels.coat.byte / 255),
		'the coat share byte',
	).toBeLessThanOrEqual(CHANNEL_STEP);
	expect(channels.coat.limits, 'the coat pair').toContain('a coat');
	expect(channels.vertex.share, 'the vertex-colour share').toBeGreaterThan(0.8);
	expect(
		Math.abs(channels.vertex.share - channels.vertex.byte / 255),
		'the vertex-colour share byte',
	).toBeLessThanOrEqual(CHANNEL_STEP);
	expect(channels.vertex.limits, 'the vertex-colour pair').toContain('vertex colours');
	expect(channels.sheen.limits, 'the sheen pair').toContain('a sheen');
	expect(channels.lightThrough.limits, 'the light-through pair').toContain(
		'light through the surface',
	);
	expect(channels.weighted.limits, 'the weighted pair').toContain('weighted blending');
	expect(channels.rowValues.limits, 'the row-values pair').toContain('row values');

	// The parallax pair draws its channel and reports its weight.
	expect(channels.parallax.weight, 'the parallax weight').not.toBeNull();
	expect(
		Math.abs((channels.parallax.byte / 255) * 2 - (channels.parallax.weight as number)),
		'the parallax weight byte',
	).toBeLessThanOrEqual(WEIGHT_STEP);

	// The placed map reads the texel the frame draws: the repeat halves the coordinate and the
	// offset moves it by a quarter, so the point reads the map where the transformed point
	// reads it without the placement.
	for (let c = 0; c < 3; c++)
		expect(
			Math.abs(
				(channels.placed.placed[c] as number) - (channels.placed.mappedAtShifted[c] as number),
			),
			`the placed radiance, channel ${c}`,
		).toBeLessThanOrEqual(PLACEMENT_STEP);
	expect(
		Math.max(
			...channels.placed.placed.map((value, c) =>
				Math.abs(value - (channels.placed.mappedAtPlace[c] as number)),
			),
		),
		'the placed radiance against the unplaced point',
	).toBeGreaterThan(PLACEMENT_STEP);

	// The file's scale lifts the byte-6 patch above the threshold: the zero view does not mark
	// it, and the probe does not name it near-black.
	expect(channels.scaled.redInPatch, 'the scaled map marks').toBe(0);
	expect(channels.scaled.verdict, 'the scaled map verdict').not.toBe('near-black radiance');
	expect(Math.max(...(channels.scaled.radiance as Vec3)), 'the scaled radiance').toBeGreaterThan(
		0.0025,
	);

	// A paused engine draws no channel frame.
	expect(channels.paused, 'the paused refusal').toContain('E1213');
}

export async function holdRefusalChecks(
	page: Page,
	gpu: string,
	tier: string,
	project: string,
): Promise<void> {
	const software = project === 'chromium-swiftshader';
	const preset = software ? 'low' : 'high';
	await page.setViewportSize({ width: 800, height: 600 });
	await page.goto(
		`lightmap-debug.html?gpu=${gpu}&preset=${preset}&settle=${software ? 1 : 3}&prepass=on&hold=0.1`,
	);
	const result = await pageResult<HoldResult>(page, 300_000);
	expect(result.error).toBeUndefined();
	expect(result.failures).toEqual([]);
	expect(result.tier).toBe(tier);
	expect(result.held, 'the held refusal').toContain('E1213');
	expect(result.held, 'the held refusal').toContain('held page draws the frame it holds');
}
