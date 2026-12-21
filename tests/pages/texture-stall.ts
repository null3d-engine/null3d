// Runs a live engine whose heap fills while large textures wait to upload. The engine reports its
// textures-ready signal, and the sketch reports its frame and the textures that still wait. A test
// sees the stall rejection, that the frames kept running, and that the uploads finish once the page
// frees the heap. The page also gives the time after the stall at which the scene-built and settled
// signals and the preset check ended, so a test sees that the check, which waits for the scene,
// holds none of them. With ?freeAfterMs, the page frees the heap before the stall's threshold, and
// the signal resolves as usual.
import { createEngine } from '@null3d/engine';
import { run } from './lib/result';

const params = new URLSearchParams(location.search);

/** The engine's lowest memory maximum, in MiB, which the sketch fills quickly. */
const MEMORY_MIB = 256;
/** How long the page waits for each step before it fails. */
const WAIT_MS = 180_000;
/** How often the page checks the sketch's reports. */
const POLL_MS = 20;

/** Resolves after `ms`. */
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** When a promise of the engine ended, on the page's clock, and whether it resolved. */
const ended = (promise: Promise<void>) =>
	promise.then(
		() => ({ at: performance.now(), resolved: true }),
		() => ({ at: performance.now(), resolved: false }),
	);

/** Waits until `done` holds, and throws when the wait passes `limitMs`. */
async function waitFor(done: () => boolean, what: string, limitMs = WAIT_MS): Promise<void> {
	const until = performance.now() + limitMs;
	while (!done()) {
		if (performance.now() > until) throw new Error(`the page waited too long for ${what}`);
		await delay(POLL_MS);
	}
}

run('texture-stall', async () => {
	const sketch = params.get('sketch');
	if (!sketch?.startsWith('/'))
		throw new Error('Add ?sketch= with the path of a sketch module from the server root.');
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const freeAfterMs = params.get('freeAfterMs');
	/** The latest report that the sketch sent. */
	const report = { frame: 0, pending: -1, total: 0 };
	/** The stalled signal, once it settles, and the error that rejected it. */
	let resident: 'waiting' | 'reached' | 'rejected' = 'waiting';
	let residentError = '';
	let filled = false;
	let framesAtReject = 0;
	let framesAtEnd = 0;
	let rejectedAt = 0;
	let checkEnded = false;
	/** True when the preset check still ran at the stall. */
	let checking = false;
	/** The time of each signal after the stall, and whether it resolved. */
	let after: Record<string, { ms: number; resolved: boolean }> = {};
	const engine = await createEngine({
		canvas,
		sketch: new URL(sketch, location.origin),
		maxPixelRatio: 1,
		memory: { maximumMiB: MEMORY_MIB },
		onSketchMessage: (name, data) => {
			const value = data as { frame?: number; pending?: number; total?: number } | null;
			if (name === 'filled') filled = true;
			if (name !== 'report') return;
			report.frame = value?.frame ?? report.frame;
			report.pending = value?.pending ?? report.pending;
			report.total = value?.total ?? report.total;
		},
	});
	engine.texturesResident.then(
		() => {
			resident = 'reached';
		},
		(error: Error) => {
			resident = 'rejected';
			residentError = error.message;
			rejectedAt = performance.now();
			checking = !checkEnded;
		},
	);
	const checked = ended(engine.presetChecked);
	void checked.then(() => {
		checkEnded = true;
	});
	const signals = Promise.all([ended(engine.sceneBuilt), ended(engine.settled), checked]);
	try {
		await waitFor(() => filled, 'the sketch to fill the heap');
		if (freeAfterMs !== null) {
			await delay(Number(freeAfterMs));
			engine.postToSketch('free');
			await waitFor(() => resident !== 'waiting', 'the textures to reach the GPU');
		} else {
			await waitFor(() => resident !== 'waiting', 'the stall to report');
			framesAtReject = report.frame;
			let ends: Awaited<typeof signals> | undefined;
			void signals.then((value) => {
				ends = value;
			});
			await waitFor(() => ends !== undefined, 'the signals to end');
			const [built, settled, check] = ends as Awaited<typeof signals>;
			const since = (end: { at: number; resolved: boolean }) => ({
				ms: end.at - rejectedAt,
				resolved: end.resolved,
			});
			after = { built: since(built), settled: since(settled), checked: since(check) };
			engine.postToSketch('free');
			await waitFor(() => report.total > 0 && report.pending === 0, 'the uploads to finish');
			framesAtEnd = report.frame;
		}
	} finally {
		await engine.destroy();
	}
	return {
		resident,
		stallError: residentError,
		filled,
		pending: report.pending,
		total: report.total,
		framesAtReject,
		framesAtEnd,
		checking,
		after,
		measured: engine.mode.presetCheck !== null,
	};
});
