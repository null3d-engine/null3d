// Runs a live engine whose heap fills while large textures wait to upload. The engine reports its
// textures-ready signal, and the sketch reports its frame and the textures that still wait. A test
// sees the stall rejection, that the frames kept running, and that the uploads finish once the page
// frees the heap. With ?freeAfterMs, the page frees the heap before the stall's threshold, and the
// signal resolves as usual.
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
		},
	);
	try {
		await waitFor(() => filled, 'the sketch to fill the heap');
		if (freeAfterMs !== null) {
			await delay(Number(freeAfterMs));
			engine.postToSketch('free');
			await waitFor(() => resident !== 'waiting', 'the textures to reach the GPU');
		} else {
			await waitFor(() => resident !== 'waiting', 'the stall to report');
			framesAtReject = report.frame;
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
	};
});
