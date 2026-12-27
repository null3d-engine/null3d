// Draws a small scene of standard and custom material pipelines on the GPU path and conditions of
// the address, and reports the picture's digest, any GL error that the start left on the WebGL2
// context, and any failure. The first frame stores its pipeline list as any live start does, so the
// test can reload the page with a stale, broken or missing list and see the scene still start.
import { createEngine } from '@null3d/engine';
import { progress, run } from './lib/result';

const tierOf = (engine: { capabilities: { tier: string } }) => engine.capabilities.tier;

/** A digest of the picture's pixels, which the test compares between starts. */
function digest(pixels: Uint8Array): string {
	let a = 0x811c9dc5;
	let b = 0x9e3779b9;
	for (let k = 0; k < pixels.length; k++) {
		const value = pixels[k] as number;
		a = Math.imul(a ^ value, 0x01000193) >>> 0;
		b = Math.imul(b + value + 1, 0x85ebca6b) >>> 0;
	}
	return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

run('early-builds', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const failures: string[] = [];
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/pipeline-parity-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
	});
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	progress('first frame');
	// Let the hidden draws stop, and take two captures so a changed state shows in a later frame.
	await new Promise((resolve) => setTimeout(resolve, 250));
	const first = await engine.captureFrame();
	await new Promise((resolve) => setTimeout(resolve, 150));
	const later = await engine.captureFrame();
	// A threaded engine gives the canvas to its drawing worker, so the page cannot read the context.
	let glError: number | null = null;
	if (tierOf(engine) === 'webgl2') {
		try {
			glError = canvas.getContext('webgl2')?.getError() ?? null;
		} catch {
			glError = null;
		}
	}
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		digest: digest(first.pixels),
		laterDigest: digest(later.pixels),
		width: first.width,
		height: first.height,
		glError,
		failures,
	};
});
