// Starts the engine at Low with limits far below the preset's, on a canvas and with a model that
// pass them, and reports the canvas in the engine's control block and `engine.measure`'s limits: as
// the engine starts, once the model lacks levels of detail, and after the sketch lowered both limits
// with `quality.set`. With ?limits=preset, the page names no limit and the sketch changes none, so
// the page reports the canvas that the preset and the device's kind give. With ?limits=raised, the
// page raises limits at the start and again during play, while its option and the sketch ask for more.
import { createEngine, type LimitStats } from '@null3d/engine';
import { Slot } from '../../packages/engine/src/shared/control';
import { engineSlots } from './lib/engine-watch';
import { progress, run } from './lib/result';

/** How long the page waits for the engine to act on a limit. A software GPU takes seconds a frame. */
const WAIT_MS = 60_000;
/** The limits at the start, and those that the sketch sets later, near the least that each takes. */
const START = { maxPixels: 100_000, geometryMemoryMiB: 24 };
const LATER = { maxPixels: 70_000, geometryMemoryMiB: 16 };
const MIB = 1024 * 1024;

run('fixed-limits', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const limits = new URLSearchParams(location.search).get('limits');
	const own = limits === null;
	const raised = limits === 'raised';
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/fixed-limits-sketch.ts', import.meta.url),
		preset: 'low',
		...(own ? { ...START, maxPixelRatio: 1 } : {}),
		...(raised
			? {
					raiseLimits: { maxPixels: 5_000_000, geometryMemoryMiB: 200 },
					geometryMemoryMiB: 9999,
					maxPixelRatio: 1,
				}
			: {}),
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
	if (raised) {
		const start = await limitsOnce(({ geometry }) => geometry.limit === 200 * MIB);
		// The sketch asks for more than the raised limit, which gives it no more.
		engine.postToSketch('set', { maxPixels: 9_000_000 });
		// This takes the raise of the pixels back, and gives the meshes another.
		engine.raiseLimits({ geometryMemoryMiB: 300 });
		const later = await limitsOnce(({ geometry }) => geometry.limit === 300 * MIB);
		const after = canvasPixels();
		progress(`limits after engine.raiseLimits: ${JSON.stringify(later)}`);
		await engine.destroy();
		return { atStart, start, after, later };
	}
	if (!own) {
		await engine.destroy();
		return { atStart };
	}
	const start = await limitsOnce(
		({ geometry }) => geometry.cut && geometry.used <= START.geometryMemoryMiB * MIB,
	);
	progress(`limits at the start: ${JSON.stringify(start)}`);
	engine.postToSketch('set', LATER);
	const later = await limitsOnce(
		({ pixels, geometry }) =>
			pixels.used <= LATER.maxPixels &&
			geometry.limit === LATER.geometryMemoryMiB * MIB &&
			geometry.used <= geometry.limit,
	);
	const after = canvasPixels();
	progress(`limits after quality.set: ${JSON.stringify(later)}`);
	const { tier } = engine.capabilities;
	await engine.destroy();
	return { tier, atStart, start, after, later };
});
