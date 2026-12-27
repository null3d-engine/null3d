// Draws a soft lamp's shadow on a two-sided receiver that is its own only caster, or under a thin
// post, and captures it with the caster on, off and on again. The sketch takes `case=wall` (the
// default) or `case=post` and `lamp=spot` (the default) or `lamp=point`.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';

/** The time between two captures that must agree before a frame counts as settled. */
const SETTLE_MS = 700;
/** How often a frame may still change. */
const MOST_CAPTURES = 40;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

run('lamp-soft-receiver', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const warnings: string[] = [];
	const { warn } = console;
	console.warn = (...parts: unknown[]) => {
		warnings.push(parts.join(' '));
		warn(...parts);
	};
	const params = new URLSearchParams(location.search);
	const lamp = params.get('lamp') === 'point' ? 'point' : 'spot';
	const kind = params.get('case') === 'post' ? 'post' : 'wall';
	const engine = await createEngine({
		canvas,
		sketch: new URL(
			`./sketches/lamp-soft-receiver-sketch.ts?lamp=${lamp}&case=${kind}`,
			import.meta.url,
		),
		maxPixelRatio: 1,
		antialias: 'none',
		shadowTileSize: 1024,
		shadowTiles: 8,
		pointLightShadows: true,
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	const settled = async (): Promise<{ width: number; height: number; pixels: string }> => {
		await pause(SETTLE_MS * 2);
		let last = '';
		for (let k = 0; k < MOST_CAPTURES; k++) {
			await pause(SETTLE_MS);
			const frame = await engine.captureFrame();
			const next = toBase64(frame.pixels);
			if (next === last) return { width: frame.width, height: frame.height, pixels: next };
			last = next;
		}
		throw new Error('the frame never settled');
	};
	const frames: { width: number; height: number; pixels: string }[] = [];
	frames.push(await settled());
	engine.postToSketch('cast', false);
	frames.push(await settled());
	engine.postToSketch('cast', true);
	frames.push(await settled());
	await engine.destroy();
	return { tier: engine.capabilities.tier, frames, failures, warnings };
});
