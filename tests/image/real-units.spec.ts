// A scene in real units on every tier: a sun of 100,000 lux, a lamp of 1,000,000 lumens and a
// camera at EV100 15, with bloom (tests/pages/sketches/real-units-sketch.ts). The engine multiplies
// the exposure into each light, so the scene color holds values near 1. With the exposure at the end
// of the frame instead, the sun's highlight on the metal floor and the glowing sphere passed the
// largest 16-bit float: the color limit held them at 65,472, which the exposure then turned into a
// gray of about 1.7, with a faint glow. The image comparison catches a change of the picture. This
// spec checks the pixels that the fault changes, and the light that the units give a rough surface,
// so it fails even before a test has references.
import { expect, type Page, test } from '@playwright/test';
import { linearToSrgb } from '../../packages/engine/src/math/color.ts';
import { pageResult } from '../lib/page-result.ts';
import { agx } from '../pages/lib/shader-library-cases.ts';
import { IMAGE_RUNS } from './manifest.ts';

test.describe.configure({ mode: 'parallel' });

type Point = readonly [number, number];

/** Where the center of the sun's highlight on the floor draws, in pixels from the top-left corner. */
const HIGHLIGHT: Point = [160, 90];
/** Where the glowing sphere's center draws. */
const SPHERE: Point = [102, 47];
/** A pixel on the sunlit top of the rough white box. */
const BOX_TOP: Point = [230, 76];
/** The lowest value of each channel that counts as white, out of 255. */
const WHITE = 250;
/** How far from the highlight's center bloom's glow must reach, in pixels. */
const GLOW_RADIUS = 15;
/**
 * The darkest channel that a pixel within the glow's radius may have, out of 255. The black floor
 * around the highlight shows only the glow there, which the default curve draws at about 40. With
 * the exposure at the end, the glow came from the highlight held at 65,472 before the exposure,
 * about 39,000 times too faint to show.
 */
const GLOW_FLOOR = 20;
/** The box's top center, the camera, the sun's direction of travel and the lamp's place. */
const BOX_TOP_POINT = [1.2, 0.6, 0.6] as const;
const CAMERA_POSITION = [0, 2, 4] as const;
const SUN_DIRECTION = [0, -1, 2] as const;
const LAMP_POSITION = [-0.9, 1.2, 1] as const;
/** The facet tilt that the engine gives a surface of roughness 1 (D-516), and its energy terms. */
const FACET_TILT = 0.6155;
const LOST_POWER = 0.41;
const LOST_SLOPE = 1.41;
const BOUNCE_TERM = 0.3847;
const ENERGY_TERM = 0.2878;

type Vec3 = readonly [number, number, number];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (a: Vec3): Vec3 => {
	const length = Math.hypot(...a);
	return [a[0] / length, a[1] / length, a[2] / length];
};

/**
 * The share of a Lambert surface's direct light that a rough surface sends out, in the direction
 * `toView` from `toLight` (D-516). It is Fujii's Oren-Nayar form with the energy term that returns
 * light bounced between facets, and the shader's `rough_diffuse` computes it.
 */
function roughDiffuse(roughness: number, nDotL: number, nDotV: number, lDotV: number): number {
	const tilt = FACET_TILT * roughness * roughness;
	const aligned = lDotV - nDotL * nDotV;
	const toward = aligned > 0 ? aligned / Math.max(nDotL, nDotV, 1e-3) : aligned;
	const lostLight = nDotL * (LOST_SLOPE - LOST_POWER * nDotL);
	const lostView = nDotV * (LOST_SLOPE - LOST_POWER * nDotV);
	const shape =
		(1 + tilt * (toward + BOUNCE_TERM * lostLight * lostView)) / (1 + ENERGY_TERM * tilt);
	return shape;
}

/**
 * The box's top in linear color before the tone curve: its luminance from the sun and the lamp,
 * each scaled by the rough surface's share of direct light (D-516), times the exposure of EV100 15,
 * 1 / (1.2 × 2^15). The top is white paper at roughness 1 under 100,000 lux at 63.4° from the
 * vertical and under the 1,000,000 lumen lamp.
 */
const boxTopLinear = (() => {
	const toView = unit(minus(CAMERA_POSITION, BOX_TOP_POINT));
	const toSun = unit([-SUN_DIRECTION[0], -SUN_DIRECTION[1], -SUN_DIRECTION[2]]);
	const toLampDelta = minus(LAMP_POSITION, BOX_TOP_POINT);
	const distance = Math.hypot(...toLampDelta);
	const toLamp = unit(toLampDelta);
	const sunLuminance = (100_000 * toSun[1]) / Math.PI;
	const lampLuminance = ((1_000_000 / (4 * Math.PI) / (distance * distance)) * toLamp[1]) / Math.PI;
	const sunShare = roughDiffuse(1, toSun[1], toView[1], dot(toSun, toView));
	const lampShare = roughDiffuse(1, toLamp[1], toView[1], dot(toLamp, toView));
	return (sunLuminance * sunShare + lampLuminance * lampShare) * (1 / (1.2 * 2 ** 15));
})();
/**
 * How far the box's top may stray from the value its units give, out of 255: the highlight's glow
 * adds about 5 there.
 */
const BOX_TOLERANCE = 7;

interface Frame {
	error?: string;
	width: number;
	pixels: string;
}

interface Image {
	width: number;
	pixels: Uint8Array;
}

async function imageOf(page: Page, path: string): Promise<Image> {
	await page.goto(path);
	const frame = await pageResult<Frame>(page, 60_000);
	expect(frame.error).toBeUndefined();
	return { width: frame.width, pixels: new Uint8Array(Buffer.from(frame.pixels, 'base64')) };
}

/** The darkest channel of each pixel within `radius` of `center`, as `x,y: value` for the darkest. */
function darkest(image: Image, center: Point, radius: number): { value: number; at: string } {
	let value = 255;
	let at = '';
	for (let y = center[1] - radius; y <= center[1] + radius; y++)
		for (let x = center[0] - radius; x <= center[0] + radius; x++) {
			if ((x - center[0]) ** 2 + (y - center[1]) ** 2 > radius * radius) continue;
			const i = 4 * (y * image.width + x);
			const low = Math.min(
				image.pixels[i] ?? 0,
				image.pixels[i + 1] ?? 0,
				image.pixels[i + 2] ?? 0,
			);
			if (low < value) [value, at] = [low, `${x},${y}`];
		}
	return { value, at };
}

/** The green channel of a pixel, out of 255. */
function green(image: Image, [x, y]: Point): number {
	return image.pixels[4 * (y * image.width + x) + 1] ?? 0;
}

/** Linear gray after the engine's default curve, punchy AgX, encoded as sRGB out of 255. */
function defaultCurveSrgb(linear: number): number {
	return linearToSrgb(agx([linear, linear, linear], true)[1]) * 255;
}

for (const name of ['real-units', 'real-units-exposure'])
	test(`${name}: a sun of 100,000 lux at EV100 15 keeps its highlight white and its glow`, async ({
		page,
	}) => {
		test.setTimeout(180_000);
		const runs = IMAGE_RUNS.filter((run) => run.test === name);
		expect(runs.length).toBe(3);
		for (const run of runs) {
			const image = await imageOf(page, run.path);
			const highlight = darkest(image, HIGHLIGHT, 1);
			expect
				.soft(highlight.value, `${run.id}: the highlight at ${highlight.at}`)
				.toBeGreaterThanOrEqual(WHITE);
			const sphere = darkest(image, SPHERE, 0);
			expect
				.soft(sphere.value, `${run.id}: the sphere at ${sphere.at}`)
				.toBeGreaterThanOrEqual(WHITE);
			const glow = darkest(image, HIGHLIGHT, GLOW_RADIUS);
			expect
				.soft(glow.value, `${run.id}: the glow at ${glow.at}`)
				.toBeGreaterThanOrEqual(GLOW_FLOOR);
			const top = green(image, BOX_TOP);
			const expected = defaultCurveSrgb(boxTopLinear);
			expect
				.soft(Math.abs(top - expected), `${run.id}: the box's sunlit top, ${top} for ${expected}`)
				.toBeLessThanOrEqual(BOX_TOLERANCE);
		}
	});
