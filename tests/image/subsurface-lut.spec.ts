// The lookup form of light under the surface: a scattering sphere beside a plain one, and a
// back-lit panel beside an opaque one, with a clustered point light and a map on the scattering
// sphere so the lookup's cluster path and maps template also draw. Low and Medium draw the lookup
// where the blur has no taps, on every GPU path; High draws the blur instead. This spec measures
// the lookup's wrap into the sphere's dark side and its red tint, the back-lit panel's glow, and
// the lookup against the blur at High on the same scene. The manifest's entry `subsurface-lookup`
// holds its picture.
import { expect, test } from '@playwright/test';
import {
	difference,
	type Image,
	imageOf,
	luma,
	meanOf,
	project,
	type Vec3,
} from '../lib/frame-pixels.ts';
import {
	CAMERA,
	PANEL_SIZE,
	PANEL_X,
	PANEL_Y,
	SPHERE_RADIUS,
	SPHERE_X,
	SPHERE_Y,
	SUN,
} from '../pages/sketches/subsurface-lut-scene.ts';

const SKETCH = '/tests/pages/sketches/subsurface-lut-sketch.ts';
const SIZE = [640, 360] as const;

/** The image page of the sketch at a GPU path and preset, with anti-aliasing off. */
function address(gpu: string, preset: string): string {
	const sketch = encodeURIComponent(`${SKETCH}?cluster=1&maps=1`).replaceAll('%2F', '/');
	return `image.html?gpu=${gpu}&hold=0&preset=${preset}&antialias=none&size=${SIZE[0]}x${SIZE[1]}&sketch=${sketch}`;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec3): Vec3 => mul(a, 1 / Math.hypot(...a));

/** The pixels of a disc around `point` in the image, `radius` pixels across. */
function disc(image: Image, point: { x: number; y: number }, radius: number): number[] {
	const pixels: number[] = [];
	for (let y = Math.floor(point.y - radius); y <= point.y + radius; y++)
		for (let x = Math.floor(point.x - radius); x <= point.x + radius; x++) {
			if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
			if ((x + 0.5 - point.x) ** 2 + (y + 0.5 - point.y) ** 2 > radius * radius) continue;
			pixels.push(y * image.width + x);
		}
	return pixels;
}

/** The pixels of a sphere's whole disc in the image. */
function sphereDisc(image: Image, x: number): number[] {
	const center = project(CAMERA, [x, SPHERE_Y, 0], image.width, image.height);
	const edge = project(CAMERA, [x + SPHERE_RADIUS, SPHERE_Y, 0], image.width, image.height);
	return disc(image, center, Math.abs(edge.x - center.x) * 0.96);
}

/** The pixels just on the dark side of a sphere's terminator, facing the camera. */
function darkTerminator(image: Image, x: number): number[] {
	const center: Vec3 = [x, SPHERE_Y, 0];
	const toCamera = unit(sub(CAMERA.position as unknown as Vec3, center));
	const toLight = unit(mul(SUN, -1));
	const terminator = unit(sub(toCamera, mul(toLight, dot(toCamera, toLight))));
	const normal = unit(add(terminator, mul(toLight, -0.02)));
	const point = project(CAMERA, add(center, mul(normal, SPHERE_RADIUS)), image.width, image.height);
	return disc(image, point, 3);
}

/** The pixels of the middle of a panel's front face. */
function panelFace(image: Image, k: number): number[] {
	const x = PANEL_X[k] as number;
	const [w, h] = PANEL_SIZE;
	const low = project(CAMERA, [x - w * 0.22, PANEL_Y - h * 0.22, 0], image.width, image.height);
	const high = project(CAMERA, [x + w * 0.22, PANEL_Y + h * 0.22, 0], image.width, image.height);
	const pixels: number[] = [];
	for (let y = Math.ceil(high.y); y < low.y; y++)
		for (let px = Math.ceil(low.x); px < high.x; px++) pixels.push(y * image.width + px);
	return pixels;
}

const brightness = (image: Image, pixels: readonly number[]) =>
	pixels.reduce((sum, p) => sum + luma(image, p), 0) / pixels.length;
const redness = ([r, , b]: Vec3) => r - b;

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	test(`the lookup lights the dark side of a scattering surface on ${gpu}`, async ({ page }) => {
		// Compatibility mode's High preset draws no blur, so only the other two paths compare them.
		const blurs = gpu !== 'compat';
		test.setTimeout(blurs ? 120_000 : 60_000);
		const lookup = await imageOf(page, address(gpu, 'low'));
		// The scattering sphere wraps light into the dark side of its terminator, while the plain
		// sphere beside it stays dark there.
		const plain = darkTerminator(lookup, SPHERE_X[0]);
		const skin = darkTerminator(lookup, SPHERE_X[1]);
		expect
			.soft(brightness(lookup, skin) - brightness(lookup, plain), 'the dark side glows')
			.toBeGreaterThan(0.01);
		// Red spreads furthest, so the glow is redder than the plain sphere.
		expect
			.soft(redness(meanOf(lookup, skin)) - redness(meanOf(lookup, plain)), 'red wraps furthest')
			.toBeGreaterThan(0.025);
		// The back-lit panel glows through to the camera, brighter than the opaque one, and its light
		// carries its warm transmission color.
		const [opaque, lit] = [panelFace(lookup, 0), panelFace(lookup, 1)];
		expect
			.soft(brightness(lookup, lit) - brightness(lookup, opaque), 'the back-lit panel glows')
			.toBeGreaterThan(0.05);
		expect
			.soft(redness(meanOf(lookup, lit)) - redness(meanOf(lookup, opaque)), 'its light is warm')
			.toBeGreaterThan(0.04);
		if (!blurs) return;
		// High draws the blur and Low the lookup. A fault that forces the lookup at High would compare
		// it with itself, so a unit test of the routing in frame.rs keeps High on the ordinary build.
		const blur = await imageOf(page, address(gpu, 'high'));
		expect(
			difference(blur, lookup, sphereDisc(blur, SPHERE_X[1])),
			'the blur and the lookup agree on the scattering sphere',
		).toBeLessThan(0.01);
		expect(
			difference(blur, lookup, darkTerminator(blur, SPHERE_X[1])),
			'the blur and the lookup agree at the terminator',
		).toBeLessThan(0.02);
	});
