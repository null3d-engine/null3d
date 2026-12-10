// The pixel probe over the baked-light regression fixture, on each GPU path
// (tests/pages/lightmap-regression.ts). The fixture's map quad draws the half-float map with its
// direction, and the scene has no environment and no direct light. The probe reads the zero
// radiance block, the second band's direction exactly against the surface, and a metal whose
// environment strength is 0. It names each fault, gives the light map's values at the point, and
// reads the weight and the environment's share back from the lit channels. A material that the
// sketch created with the least radiance at the map's own file scale shows the stored black radiance,
// the floor and the radiance after it, and the probe no longer names near-black radiance there. A
// floor below the black threshold still draws black, and a file at scale 0 holds no floor, so the
// probe names near-black radiance in both.
import { expect, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** What the probe reports, as the page passes it through. */
interface Probe {
	object: string | null;
	instance: number;
	triangle: number;
	point: [number, number, number];
	uv: [number, number] | null;
	radiance: [number, number, number] | null;
	leastRadiance: number | null;
	flooredRadiance: [number, number, number] | null;
	direction: [number, number, number] | null;
	meshNormal: [number, number, number] | null;
	shadingNormal: [number, number, number] | null;
	guardedDirection: [number, number, number] | null;
	weight: number | null;
	environmentShare: number | null;
	environment: {
		intensity: number;
		materialIntensity: number;
		probe: number | null;
		irradiance: [number, number, number] | null;
	};
	maps: {
		slot: number;
		map: string;
		width: number;
		height: number;
		format: string;
		uvSet: 0 | 1;
	}[];
	pixel: [number, number, number, number] | null;
	verdict: string | null;
}

/** What the page publishes. */
interface ProbeResult {
	tier: string;
	probes: Record<string, Probe | null>;
	failures: string[];
	error?: string;
}

/** The most that a channel of the zero block's radiance may hold: the black threshold's byte. */
const BLACK_RADIANCE = 0.0025;
/** The least radiance that the fixture's floored materials give, in the file's decoded light. */
const FLOOR = 0.05;
/** A floor below the black threshold, which still draws black. */
const BELOW_BLACK_FLOOR = 0.001;
/** The largest step that the final pass's dither may move a probe's pixel by. */
const DITHER = 2;
/** The most that a normal read back from the 8-bit channel may differ from the drawn one. */
const NORMAL_STEP = 0.02;
/** The most that the weight read back from the 8-bit channel may differ from one. */
const WEIGHT_STEP = 0.02;

const PATHS = [
	{ gpu: 'webgpu', tier: 'webgpu' },
	{ gpu: 'compat', tier: 'webgpu-compat' },
	{ gpu: 'webgl2', tier: 'webgl2' },
] as const;

/** Expects a vector's numbers within `most` of `wanted`. */
function expectVector(
	value: readonly number[] | null | undefined,
	wanted: readonly number[],
	most: number,
	what: string,
) {
	expect(value, what).not.toBeNull();
	for (let c = 0; c < wanted.length; c++)
		expect(
			Math.abs((value?.[c] as number) - (wanted[c] as number)),
			`${what}, axis ${c}`,
		).toBeLessThanOrEqual(most);
}

for (const { gpu, tier } of PATHS)
	test(`the pixel probe names the fixture's faults on ${tier}`, async ({ page }) => {
		test.setTimeout(180_000);
		// The probe reads points, not areas, so a small picture holds every probe's texel and costs a
		// quarter of the pixels on a software renderer.
		await page.setViewportSize({ width: 400, height: 300 });
		await page.goto(`lightmap-regression.html?gpu=${gpu}&preset=high&scene-format=rgba16f&probe`);
		const result = await pageResult<ProbeResult>(page, 170_000);
		expect(result.error).toBeUndefined();
		expect(result.failures).toEqual([]);
		expect(result.tier).toBe(tier);

		const zero = result.probes.zeroRadiance;
		const opposed = result.probes.opposed;
		const metal = result.probes.metal;
		const floored = result.probes.floored;
		const floorBelowBlack = result.probes.floorBelowBlack;
		const zeroScale = result.probes.zeroScale;
		expect(zero, 'the zero block probe').toBeDefined();
		expect(opposed, 'the underside probe').toBeDefined();
		expect(metal, 'the metal probe').toBeDefined();
		expect(floored, 'the floored block probe').toBeDefined();
		expect(floorBelowBlack, 'the floor below the black threshold probe').toBeDefined();
		expect(zeroScale, 'the scale-0 probe').toBeDefined();

		// Each probe picked a surface and sampled the map there.
		for (const [name, probe] of Object.entries(result.probes)) {
			expect(probe, `${name} answered`).not.toBeNull();
			expect(probe?.object, `${name} picked a surface`).not.toBeNull();
			expect(probe?.triangle, `${name} the triangle`).toBeGreaterThanOrEqual(0);
			expect(probe?.uv, `${name} the texture coordinates`).not.toBeNull();
			expect(probe?.pixel, `${name} the frame pixel`).not.toBeNull();
			expect(
				probe?.maps.some((map) => map.map === 'lightMap'),
				`${name} the light map`,
			).toBe(true);
		}

		// The zero radiance block: the radiance is black and the probe names it first. The weight is
		// one, since the map quad has no normal map, and the frame draws the pixel black.
		expect(zero?.verdict).toBe('near-black radiance');
		expectVector(zero?.radiance, [0, 0, 0], BLACK_RADIANCE, 'the zero block radiance');
		expect(Math.abs((zero?.weight as number) - 1), 'the zero block weight').toBeLessThanOrEqual(
			WEIGHT_STEP,
		);
		expect(zero?.environmentShare).toBeLessThanOrEqual(DITHER / 255);
		expect(Math.max(...((zero?.pixel ?? [0, 0, 0]) as number[]).slice(0, 3))).toBeLessThanOrEqual(
			DITHER,
		);
		expect(zero?.leastRadiance).toBe(0);
		expectVector(
			zero?.flooredRadiance,
			zero?.radiance ?? [0, 0, 0],
			0,
			'the zero block without a floor',
		);

		// The same texel on a material created with the least radiance at the map's file scale: the
		// probe reports the stored black radiance, the floor and the floored radiance, the verdict no
		// longer names near-black radiance, and the frame draws the floored light.
		expect(floored?.leastRadiance).toBeCloseTo(FLOOR, 6);
		expectVector(floored?.radiance, [0, 0, 0], BLACK_RADIANCE, 'the floored block stored radiance');
		expectVector(floored?.flooredRadiance, [FLOOR, FLOOR, FLOOR], 0.000001, 'the floored radiance');
		expect(floored?.verdict).toBeNull();
		expect(Math.max(...((floored?.pixel ?? [0, 0, 0]) as number[]).slice(0, 3))).toBeGreaterThan(
			10,
		);

		// A floor below the black threshold lifts the stored texel, and the frame still draws black, so
		// the probe keeps naming near-black radiance.
		expect(floorBelowBlack?.leastRadiance).toBeCloseTo(BELOW_BLACK_FLOOR, 6);
		expectVector(
			floorBelowBlack?.flooredRadiance,
			[BELOW_BLACK_FLOOR, BELOW_BLACK_FLOOR, BELOW_BLACK_FLOOR],
			0.000001,
			'the radiance below the black threshold',
		);
		expect(floorBelowBlack?.verdict).toBe('near-black radiance');
		expect(
			Math.max(...((floorBelowBlack?.pixel ?? [0, 0, 0]) as number[]).slice(0, 3)),
			'the pixel below the black threshold',
		).toBeLessThanOrEqual(DITHER);

		// A file at scale 0 draws no light, so the frame applies no floor: the probe reports none and
		// names the stored radiance.
		expect(zeroScale?.leastRadiance).toBe(0);
		expectVector(zeroScale?.flooredRadiance, [0, 0, 0], 0, 'the scale-0 radiance');
		expect(zeroScale?.verdict).toBe('near-black radiance');
		expect(
			Math.max(...((zeroScale?.pixel ?? [0, 0, 0]) as number[]).slice(0, 3)),
			'the scale-0 pixel',
		).toBeLessThanOrEqual(DITHER);

		// The second band's direction is exactly against the surface: the probe names it, reports the
		// stored direction and the guarded one, and the frame's weight stays one.
		expect(opposed?.verdict).toBe('direction opposes the normal');
		expectVector(opposed?.direction, [0, 0, -1], 0.01, 'the stored direction');
		expectVector(opposed?.meshNormal, [0, 0, 1], NORMAL_STEP, 'the mesh normal');
		expectVector(opposed?.guardedDirection, [0, 0, 1], NORMAL_STEP, 'the guarded direction');
		expectVector(opposed?.shadingNormal, [0, 0, 1], NORMAL_STEP, 'the shading normal');
		expect(Math.abs((opposed?.weight as number) - 1), 'the opposed weight').toBeLessThanOrEqual(
			WEIGHT_STEP,
		);
		expect(opposed?.environmentShare).toBeLessThanOrEqual(DITHER / 255);
		expect(Math.max(...((opposed?.radiance ?? [0, 0, 0]) as number[]))).toBeGreaterThan(0.05);

		// A metal whose environment strength is 0 takes no light around it, and its map gives it none.
		expect(metal?.verdict).toBe('metal with no environment');
		expect(metal?.environment.materialIntensity).toBe(0);
		expect(metal?.environment.probe).toBeNull();
		expect(metal?.environment.irradiance).toBeNull();
		expect(metal?.environmentShare).toBeLessThanOrEqual(DITHER / 255);
		expect(Math.max(...((metal?.pixel ?? [0, 0, 0]) as number[]).slice(0, 3))).toBeLessThanOrEqual(
			DITHER,
		);
	});
