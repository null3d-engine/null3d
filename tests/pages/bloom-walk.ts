// Walks the lone lamp of the bloom steadiness test (sketches/bloom-steady-sketch.ts) through the
// render scales from just under 1 to a half in steps of half a percent, on a live engine, and measures the
// lamp's glow in the frame of each. It also counts the textures that the GPU backends make on this
// page's thread: a capture makes some of its own, so it counts as many captures at one scale first,
// and then the walk. `?rows=` sets the height of the square canvas.
import { createEngine } from '@null3d/engine';
import { lightOf, type Spread, spreadOf } from '../lib/bloom-dots';
import { progress, run } from './lib/result';

const params = new URLSearchParams(location.search);
const [FIRST, STEPS] = [0.995, 99];

let textures = 0;
/** Counts the calls of a GPU interface's `createTexture`. */
function countTextures(proto: { createTexture(...given: never[]): unknown } | undefined): void {
	if (!proto) return;
	const make = proto.createTexture;
	proto.createTexture = function (...given) {
		textures++;
		return make.apply(this, given);
	};
}
countTextures(globalThis.GPUDevice?.prototype);
countTextures(globalThis.WebGL2RenderingContext?.prototype);

run('bloom-walk', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const rows = Number(params.get('rows'));
	canvas.style.width = `${rows}px`;
	canvas.style.height = `${rows}px`;
	const engine = await createEngine({
		canvas,
		sketch: new URL(`./sketches/bloom-steady-sketch.ts?rows=${rows}&lang.ts`, import.meta.url),
		maxPixelRatio: 1,
		antialias: 'none',
	});
	await engine.firstFrame;
	await engine.presetChecked;
	/** The glow in the first captured frame that draws at `scale`. */
	const glowAt = async (scale: number) => {
		engine.postToSketch('scale', scale);
		while (Math.abs(engine.quality.renderScale - scale) > 5e-4)
			await new Promise((resolve) => requestAnimationFrame(resolve));
		return spreadOf(lightOf((await engine.captureFrame()).pixels), rows);
	};
	// Bloom's pipelines load on first use, so the glow shows a few frames after the first.
	while ((await glowAt(1)).whole < 1e-5);
	// Leaving the full scale makes the target of the pass that enlarges the picture, which every later
	// scale uses.
	for (let k = 0; k < 3; k++) await glowAt(FIRST);
	const before = textures;
	for (let k = 0; k <= STEPS; k++) await glowAt(FIRST);
	const still = textures - before;
	const steps: (Spread & { scale: number })[] = [];
	for (let k = 0; k <= STEPS; k++) {
		const scale = (1000 * FIRST - 5 * k) / 1000;
		steps.push({ scale, ...(await glowAt(scale)) });
		if (k % 20 === 0) progress(`drew the scale ${scale}`);
	}
	const walked = textures - before - still;
	await engine.destroy();
	return { before, still, walked, steps };
});
