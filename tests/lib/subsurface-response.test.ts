// The pre-integrated diffusion response of the lookup form of light under the surface: the
// closed-form convolution in crates/null3d-shaders/wgsl/lib/subsurface.wgsl, against the blur's
// Burley profile integrated over the surface it smooths.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SHADER = readFileSync(
	join(import.meta.dir, '../../crates/null3d-shaders/wgsl/lib/subsurface.wgsl'),
	'utf8',
);
const HALF_PI = Math.PI / 2;

/** The kernel width of the shader, in radians, at scatter distance `radius` and `curvature`. */
function scatterWidth(radius: number, curvature: number): number {
	const w = Math.max(radius * curvature, 0);
	return (0.16 * w) / (1 + 0.35 * w);
}

/** The shader's closed-form response at `cosine` and kernel `width`. */
function scatterResponse(cosine: number, width: number): number {
	const lam = Math.max(width, 1e-7);
	const theta = Math.acos(Math.min(Math.max(cosine, -1), 1));
	const c = 1 / (1 + lam * lam);
	const wrap =
		0.5 *
		lam *
		c *
		(Math.exp(-Math.abs(theta - HALF_PI) / lam) + Math.exp(-(theta + HALF_PI) / lam));
	return wrap + (cosine > 0 ? c * cosine : 0);
}

/**
 * The diffuse light at a point of a surface of curvature 1, whose normal's cosine with the light
 * is `cosine`, after the blur's normalized profile `(e^(-r/s) + e^(-r/(3s))) / sqrt(r)` spreads the
 * Lambert light over the surface within scatter distance `w` (D-153's profile). The substitution
 * r = u^2 removes the profile's square-root singular peak.
 */
function integratedResponse(cosine: number, w: number): number {
	if (w <= 0) return Math.max(cosine, 0);
	const s = 0.0765 * w;
	const limit = Math.min(w, Math.PI);
	const top = Math.sqrt(limit);
	const steps = 4000;
	const du = top / steps;
	const theta = Math.acos(Math.min(Math.max(cosine, -1), 1));
	let [sum, norm] = [0, 0];
	for (let i = 0; i < steps; i++) {
		const u = (i + 0.5) * du;
		const r = u * u;
		const fade = Math.exp(-r / (3 * s));
		const kernel = 2 * (fade ** 3 + fade);
		const lit = Math.max(Math.cos(theta + r), 0) + Math.max(Math.cos(theta - r), 0);
		sum += kernel * lit * du;
		norm += kernel * 2 * du;
	}
	return sum / norm;
}

test('the shader carries the formula that these references test', () => {
	expect(SHADER).toContain('return 0.16 * w / (1.0 + 0.35 * w);');
	expect(SHADER).toContain('exp(-abs(theta - HALF_PI) / lam) + exp(-(theta + HALF_PI) / lam)');
	expect(SHADER).toContain('return wrap + select(0.0, c * cosine, cosine > 0.0);');
});

test('zero width gives the Lambert cosine', () => {
	for (const x of [-1, -0.5, 0, 0.25, 1])
		expect(scatterResponse(x, 0)).toBeCloseTo(Math.max(x, 0), 6);
	// A flat surface has zero curvature, so its width is zero.
	expect(scatterWidth(0.12, 0)).toBe(0);
});

test('the response matches the blur profile integrated over a curved surface', () => {
	for (const w of [0.05, 0.1, 0.2, 0.5, 1, 2]) {
		const width = scatterWidth(w, 1);
		let worst = 0;
		for (let x = -1; x <= 1; x += 0.05) {
			worst = Math.max(worst, Math.abs(scatterResponse(x, width) - integratedResponse(x, w)));
		}
		expect(worst, `width ${width} at w ${w}`).toBeLessThan(0.02);
	}
});

test('the response wraps past the terminator and softens the lit peak', () => {
	const lambert = (x: number) => Math.max(x, 0);
	expect(scatterResponse(0, 0.1)).toBeGreaterThan(0.04);
	expect(scatterResponse(-0.1, 0.1)).toBeGreaterThan(0);
	expect(scatterResponse(0, 0.1)).toBeGreaterThan(scatterResponse(0, 0.01));
	expect(scatterResponse(0.5, 0.1)).toBeLessThan(lambert(0.5));
	expect(scatterResponse(1, 0.2)).toBeLessThan(1);
});

test('a longer channel distance wraps further, as skin reddens past the terminator', () => {
	const curvature = 2;
	const radius = 0.12;
	const [red, green, blue] = [
		scatterWidth(radius, curvature),
		scatterWidth(radius * 0.4, curvature),
		scatterWidth(radius * 0.25, curvature),
	];
	expect(red).toBeGreaterThan(green);
	expect(green).toBeGreaterThan(blue);
	expect(scatterResponse(0, red)).toBeGreaterThan(scatterResponse(0, green));
	expect(scatterResponse(-0.1, red)).toBeGreaterThan(scatterResponse(-0.1, green));
});

test('the width saturates gently for a scatter distance large against the curvature', () => {
	const wide = scatterWidth(100, 1);
	expect(wide).toBeGreaterThan(0.3);
	expect(wide).toBeLessThan(0.16 / 0.35);
	expect(scatterWidth(1000, 1)).toBeLessThan(scatterWidth(100, 1) + 0.02);
});
