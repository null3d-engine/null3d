// The lookup form of light under the surface: a scattering sphere beside a plain one, and a
// back-lit panel beside an opaque one, with a clustered point light and a map on the scattering
// sphere so the lookup's cluster path and maps template also draw. Low and Medium draw the lookup
// where the blur has no taps, on every GPU path; High draws the blur instead. This spec measures
// the lookup's wrap into the sphere's dark side and its red tint, the back-lit panel's glow, and
// the lookup against the blur at High on the same scene. It needs no reference picture.
import { expect, type Page, test } from '@playwright/test';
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
const TIERS = ['webgpu', 'compat', 'webgl2'] as const;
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

/** Draws `address` and gives the image. */
const draw = (page: Page, gpu: string, preset: string) => imageOf(page, address(gpu, preset));

test('the lookup draws on Low and Medium on every GPU path, and the blur agrees at High', async ({
	page,
}) => {
	test.setTimeout(600_000);
	for (const gpu of TIERS) {
		for (const preset of ['low', 'medium'] as const) {
			const image = await draw(page, gpu, preset);
			const id = `${gpu} ${preset}`;
			// The scattering sphere wraps light into the dark side of its terminator, while the
			// plain sphere beside it stays dark there.
			const [plain, skin] = [
				darkTerminator(image, SPHERE_X[0]),
				darkTerminator(image, SPHERE_X[1]),
			];
			const glow = brightness(image, skin) - brightness(image, plain);
			expect.soft(glow, `${id}: the dark side of the terminator glows`).toBeGreaterThan(0.01);
			// Red spreads furthest, so the glow is redder than the plain sphere.
			const red = redness(meanOf(image, skin)) - redness(meanOf(image, plain));
			expect.soft(red, `${id}: the wrap carries red furthest`).toBeGreaterThan(0.025);
			// The back-lit panel glows through to the camera, brighter than the opaque one.
			const back = brightness(image, panelFace(image, 1));
			const opaque = brightness(image, panelFace(image, 0));
			expect.soft(back - opaque, `${id}: the back-lit panel glows`).toBeGreaterThan(0.05);
			// The panel's light carries its warm transmission color.
			expect
				.soft(redness(meanOf(image, panelFace(image, 1))), `${id}: the back light is warm`)
				.toBeGreaterThan(redness(meanOf(image, panelFace(image, 0))) + 0.04);
			console.log(
				`lookup ${id}: glow ${glow.toFixed(4)}, red ${red.toFixed(4)}, back ${(back - opaque).toFixed(4)}`,
			);
		}
	}
	for (const gpu of ['webgpu', 'webgl2'] as const) {
		// High draws the blur and Low the lookup. A plant that forces the lookup at High compares
		// lookup with itself, so frame.rs's routing test keeps High on the ordinary build.
		const blur = await draw(page, gpu, 'high');
		const lookup = await draw(page, gpu, 'low');
		const pixels = sphereDisc(blur, SPHERE_X[1]);
		const mean = difference(blur, lookup, pixels);
		const near = difference(blur, lookup, darkTerminator(blur, SPHERE_X[1]));
		console.log(
			`agreement ${gpu}: sphere mean difference ${mean.toFixed(4)}, terminator ${near.toFixed(4)}`,
		);
		expect(mean, `${gpu}: blur and lookup agree on the scattering sphere`).toBeLessThan(0.01);
		expect(near, `${gpu}: blur and lookup agree at the terminator`).toBeLessThan(0.02);
	}
});
