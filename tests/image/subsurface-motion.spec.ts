// Motion blur on a moving scattering surface: the lookup form draws light under the surface on Low
// and Medium, and its surfaces must still write motion vectors on the CPU-culled layout (WebGL2)
// and the GPU-driven layout (WebGPU). A blur-on picture must differ from the blur-off one where the
// ball moves; without motion vectors the moving ball draws sharp and the two pictures match.
import { expect, test } from '@playwright/test';
import { difference, type Image, imageOf, project } from '../lib/frame-pixels.ts';

const SKETCH = '/tests/pages/sketches/subsurface-motion-sketch.ts';
const SIZE = [640, 360] as const;

function address(gpu: string, preset: string, blur: boolean): string {
	const query = blur ? '?blur' : '';
	const sketch = encodeURIComponent(`${SKETCH}${query}`).replaceAll('%2F', '/');
	return `image.html?gpu=${gpu}&hold=1&preset=${preset}&antialias=none&size=${SIZE[0]}x${SIZE[1]}&sketch=${sketch}`;
}

/** The pixels around the ball's path between its previous and held places, a little padded. */
function pathPixels(image: Image): number[] {
	const camera = { fov: 35, position: [0, 0, 4.4], target: [0, 0, 0] } as const;
	const center = project(camera, [0, 0.1, 0], image.width, image.height);
	const back = project(camera, [-0.3, 0.1, 0], image.width, image.height);
	const radius = Math.abs(back.x - center.x) + 8;
	const pixels: number[] = [];
	for (
		let y = Math.max(0, Math.floor(center.y - radius));
		y <= Math.min(image.height - 1, Math.ceil(center.y + radius));
		y++
	)
		for (
			let x = Math.max(0, Math.floor(center.x - radius));
			x <= Math.min(image.width - 1, Math.ceil(center.x + radius));
			x++
		)
			pixels.push(y * image.width + x);
	return pixels;
}

/** A part of the frame far from the ball, which the moving ball's blur does not change. */
function stillPixels(image: Image): number[] {
	const pixels: number[] = [];
	for (let y = 4; y < 28; y++) for (let x = 4; x < 44; x++) pixels.push(y * image.width + x);
	return pixels;
}

for (const preset of ['low', 'medium'] as const)
	for (const gpu of ['webgpu', 'webgl2'] as const)
		test(`a moving scattering surface streaks under motion blur on ${gpu} at ${preset}`, async ({
			page,
		}) => {
			const sharp = await imageOf(page, address(gpu, preset, false));
			const blurred = await imageOf(page, address(gpu, preset, true));
			const changed = difference(blurred, sharp, pathPixels(blurred));
			const rest = difference(blurred, sharp, stillPixels(blurred));
			expect(changed, 'the blur streaks the moving scattering ball').toBeGreaterThan(0.005);
			expect(rest, 'the still background keeps its pixels').toBeLessThan(0.002);
		});
