// The analytic sky draws three.js's disc of the sun, and where it stands in for the physical sky, a
// disc of the physical size with the same whole light. These tests run the disc as the sky's shader
// writes it. They need no GPU.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const read = (path: string) =>
	readFileSync(new URL(`../../crates/${path}`, import.meta.url), 'utf8');
const SHADER = read('null3d-shaders/wgsl/lib/atmosphere.wgsl');

/** A number that a source gives the constant `name`. */
const constant = (source: string, name: string): number =>
	Number(new RegExp(`const ${name}: f32 = ([\\d._]+);`).exec(source)?.[1]?.replaceAll('_', ''));

const EDGE = constant(SHADER, 'SUN_ANGULAR_DIAMETER_COS');
const FOCUS = constant(read('null3d-render/src/physical_sky_light.rs'), 'STAND_IN_DISC_FOCUS');
const SUN = constant(read('null3d-render/src/physical_sky.rs'), 'SUN_COS_RADIUS');
const MOON = constant(read('null3d-render/src/physical_sky.rs'), 'MOON_COS_RADIUS');

const f32 = Math.fround;

/** The shader's `disc_share` as JavaScript, which rounds each step as a GPU's 32-bit floats do. */
const discShare = (() => {
	const text = /fn disc_share\(cos_theta: f32, focus: f32\) -> f32 \{([\s\S]*?)\n\}/.exec(
		SHADER,
	) as RegExpExecArray;
	expect((text[1] as string).replace(/\s+/g, ' ').trim()).toBe(
		'let inside = (cos_theta - 1.0) * focus + (1.0 - SUN_ANGULAR_DIAMETER_COS); ' +
			'return clamp(inside * 50000.0, 0.0, 1.0);',
	);
	return (cosTheta: number, focus: number) => {
		const inside = f32(f32(f32(cosTheta - 1) * focus) + f32(1 - f32(EDGE)));
		return Math.min(1, Math.max(0, f32(inside * 50000)));
	};
})();

/** The whole light of a disc of one unit of light, as a solid angle over 2 pi. */
function whole(focus: number): number {
	const steps = 20_000;
	const reach = 1e-4;
	let sum = 0;
	for (let k = 0; k < steps; k++) {
		const inside = -(reach * (k + 0.5) * focus) / steps + (1 - EDGE);
		sum += Math.min(1, Math.max(0, inside * 50000));
	}
	return (sum * reach) / steps;
}

describe('the disc of the analytic sky', () => {
	test('is the one of three.js to the last bit for the sky of a page', () => {
		let shown = 0;
		// Each cosine that a 32-bit float holds from the disc's middle to well past its edge.
		for (let k = 0; k < 2000; k++) {
			const cosTheta = 1 - k * 2 ** -24;
			const three = Math.min(1, Math.max(0, f32(f32(cosTheta - f32(EDGE)) * 50000)));
			expect(discShare(cosTheta, 1)).toBe(three);
			if (three > 0) shown++;
		}
		expect(shown).toBeGreaterThan(500);
		expect(discShare(0.5, 1)).toBe(0);
		expect(discShare(-1, 1)).toBe(0);
	});

	test('is as wide as the physical sky draws it where it stands in', () => {
		// The area of a cap of a sphere is 2 pi times its cosine's difference from 1.
		const width = (light: number, cosine: number) => Math.sqrt(light / (1 - cosine));
		expect(Math.abs(width(whole(FOCUS), SUN) - 1)).toBeLessThan(0.01);
		expect(Math.abs(width(whole(FOCUS), MOON) - 1)).toBeLessThan(0.04);
		expect(width(whole(1), SUN)).toBeGreaterThan(1.7);
	});

	test('keeps its whole light at each size, so bloom glows as before', () => {
		expect(Math.abs((whole(FOCUS) * FOCUS) / whole(1) - 1)).toBeLessThan(0.001);
	});
});
