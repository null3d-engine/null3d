// Walks the lone lamp of the bloom steadiness test (sketches/bloom-steady-sketch.ts) through the
// render scales from 1 to a half in steps of half a percent, on a live engine, and measures the
// lamp's glow in the frame of each. It also counts the textures that the GPU backends make on this
// page's thread for drawing: a capture makes some of its own, which are counted apart so that the
// walk's count is the engine's, without a second pass of captures to measure them.
// `?rows=` sets the height of the square canvas, `?steps=` the number of scales in the walk, and
// `?across=` and `?down=` the lamp's place as shares of the view.
import { createEngine } from '@null3d/engine';
import { lightOf, type Spread, spreadOf } from '../lib/bloom-dots';
import { progress, run } from './lib/result';

const params = new URLSearchParams(location.search);
const STEPS = Number(params.get('steps') ?? 100);

let textures = 0;
/** Textures that captures made themselves, which are not the engine's drawing targets. */
let capturedTextures = 0;
/** True while a capture runs, so that its own textures count apart from the engine's. */
let capturing = false;
/** The render scale of the frame that made each texture, and the texture's size and format. */
const made: { scale: number; texture: string }[] = [];
let asked = 1;
/** Counts the calls of a GPU interface's `createTexture`. */
function countTextures(proto: { createTexture(...given: never[]): unknown } | undefined): void {
	if (!proto) return;
	const make = proto.createTexture;
	proto.createTexture = function (...given) {
		if (capturing) capturedTextures++;
		else {
			textures++;
			const { size, format } = (given[0] ?? {}) as Partial<GPUTextureDescriptor>;
			made.push({ scale: asked, texture: `${JSON.stringify(size)} ${format}` });
		}
		return make.apply(this, given);
	};
}
countTextures(globalThis.GPUDevice?.prototype);
countTextures(globalThis.WebGL2RenderingContext?.prototype);

run('bloom-walk', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const rows = Number(params.get('rows'));
	const [across, down] = ['across', 'down'].map((name) => Number(params.get(name) ?? 0.5));
	canvas.style.width = `${rows}px`;
	canvas.style.height = `${rows}px`;
	const engine = await createEngine({
		canvas,
		sketch: new URL(
			`./sketches/bloom-steady-sketch.ts?rows=${rows}&across=${across}&down=${down}&lang.ts`,
			import.meta.url,
		),
		maxPixelRatio: 1,
		antialias: 'none',
	});
	await engine.firstFrame;
	await engine.presetChecked;
	/** The glow in the first captured frame that draws at `scale`. */
	const glowAt = async (scale: number) => {
		asked = scale;
		engine.postToSketch('scale', scale);
		while (Math.abs(engine.quality.renderScale - scale) > 5e-4)
			await new Promise((resolve) => requestAnimationFrame(resolve));
		capturing = true;
		try {
			return spreadOf(lightOf((await engine.captureFrame()).pixels), rows, across, down);
		} finally {
			capturing = false;
		}
	};
	// Bloom's pipelines load on first use, so the glow shows a few frames after the first.
	while ((await glowAt(1)).whole < 1e-5);
	const steps: (Spread & { scale: number })[] = [];
	const step = async (k: number) => {
		const scale = 1 - 0.5 * (k / STEPS);
		steps.push({ scale, ...(await glowAt(scale)) });
		if (k % 20 === 0) progress(`drew the scale ${scale}`);
	};
	// The page sets the scale by hand, so the step that enlarges the picture gets its texture as the
	// scale first leaves 1. In play the adaptive scale has it from the start.
	await step(0);
	await step(1);
	const before = textures;
	const start = made.length;
	for (let k = 2; k <= STEPS; k++) await step(k);
	// Up again and down, as the adaptive scale goes in play.
	for (const scale of [0.995, 0.8, 0.995, 0.5]) await glowAt(scale);
	const walked = textures - before;
	await engine.destroy();
	return { before, walked, captured: capturedTextures, steps, made: made.slice(start) };
});
