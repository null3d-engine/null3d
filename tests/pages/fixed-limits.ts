// Starts the engine at Low with limits far below the preset's, on a canvas and with a model that
// pass them, and reports the canvas in the engine's control block and `engine.measure`'s limits: as
// the engine starts, once the model lacks levels of detail, and after the sketch lowered both limits
// with `quality.set`. With ?limits=preset, the page names no limit and the sketch changes none, so
// the page reports the canvas that the preset and the device's kind give.
import { createEngine, type LimitStats } from '@null3d/engine';
import { Slot } from '../../packages/engine/src/shared/control';
import { engineSlots } from './lib/engine-watch';
import { progress, run } from './lib/result';

/** How long the page waits for the engine to act on a limit. A software GPU takes seconds a frame. */
const WAIT_MS = 60_000;
/** The limits at the start, and those that the sketch sets later. */
const START = { maxPixels: 100_000, geometryMemoryMiB: 2 };
const LATER = { maxPixels: 40_000, geometryMemoryMiB: 1 };

run('fixed-limits', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const own = new URLSearchParams(location.search).get('limits') !== 'preset';
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/fixed-limits-sketch.ts', import.meta.url),
		preset: 'low',
		...(own ? { ...START, maxPixelRatio: 1 } : {}),
	});
	const slots = engineSlots();
	if (!slots) throw new Error('the engine handed no control block to a worker');
	const canvasPixels = () =>
		Atomics.load(slots, Slot.CanvasWidth) * Atomics.load(slots, Slot.CanvasHeight);
	// The sketch thread sends the page its settings only later, so this is the page's own start.
	const atStart = canvasPixels();
	await engine.firstFrame;
	progress('first frame drawn');
	/** The limits once `holds` takes them, or the last ones when the wait ends. */
	const limitsOnce = async (holds: (limits: LimitStats) => boolean) => {
		const until = performance.now() + WAIT_MS;
		for (;;) {
			const { limits } = await engine.measure(1);
			if (limits && (holds(limits) || performance.now() > until)) return limits;
			if (performance.now() > until) throw new Error('the engine published no limits');
		}
	};
	if (!own) {
		await engine.destroy();
		return { atStart };
	}
	const start = await limitsOnce(({ geometry }) => geometry.cut);
	progress(`limits at the start: ${JSON.stringify(start)}`);
	engine.postToSketch('set', LATER);
	const later = await limitsOnce(
		({ pixels, geometry }) =>
			pixels.used <= LATER.maxPixels && geometry.limit === LATER.geometryMemoryMiB * 1024 * 1024,
	);
	const after = canvasPixels();
	progress(`limits after quality.set: ${JSON.stringify(later)}`);
	const { tier } = engine.capabilities;
	await engine.destroy();
	return { tier, atStart, start, after, later };
});
