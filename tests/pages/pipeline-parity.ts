// Starts the pipeline parity sketch in a fresh browser profile and reports the pipeline list that
// the engine stores once the first frame has drawn, with the start's conditions stored beside it.
// It also reports the engine's own count of the first frame's pipelines and the count that the
// first-frame progress report carries. It then acts out a GPU loss, waits until the new device
// draws, and reports the stored list again with every write of it, so the test sees that the new
// device stores no list of its own. The test loads it on the dev server and in the production
// build, and compares the two.
import { createEngine, type StartupProgress } from '@null3d/engine';
import { measureUntil } from './lib/measure';
import { run } from './lib/result';

/** The start of the key under which the engine stores a sketch's pipeline list. */
const KEY_PREFIX = 'null3d.pipelines:';
/** How long the page waits for the stored list after the first frame, in ms. */
const SAVE_WAIT_MS = 10_000;
/** How often the page looks for the stored list, in ms. */
const SAVE_POLL_MS = 50;
/**
 * The first measurement after the loss, in seconds, and the most times the page doubles it while
 * the new device draws no frame: 15.5 seconds in all.
 */
const RECOVERY_SECONDS = 0.5;
const MAX_RECOVERY_DOUBLINGS = 4;
/** How long a list that the new device sent has to arrive, once that device draws, in ms. */
const LATE_SAVE_MS = 1000;

/** A pipeline list's command, as the engine stores it. */
interface StoredCommand {
	op: number;
	template: number | { key: string; place: number };
	operands: number[];
}

/** What the engine stores for a sketch: the start's conditions and its pipeline list. */
interface Stored {
	conditions: unknown;
	list: { commands: StoredCommand[]; lateCode?: number };
}

/** The stored pipelines of the page's sketch, or null while there are none. */
function stored(): Stored | null {
	for (let k = 0; k < localStorage.length; k++) {
		const key = localStorage.key(k);
		if (key?.startsWith(KEY_PREFIX)) return JSON.parse(localStorage.getItem(key) as string);
	}
	return null;
}

/** Each write of a stored pipeline list from now on, as the number of commands that it stored. */
function recordWrites(): number[] {
	const writes: number[] = [];
	const setItem = Storage.prototype.setItem;
	Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
		if (key.startsWith(KEY_PREFIX)) writes.push((JSON.parse(value) as Stored).list.commands.length);
		setItem.call(this, key, value);
	};
	return writes;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

run('pipeline-parity', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const writes = recordWrites();
	let firstFrameProgress: StartupProgress | undefined;
	const engine = await createEngine({
		canvas,
		sketch: new URL('./sketches/pipeline-parity-sketch.ts', import.meta.url),
		maxPixelRatio: 1,
		onProgress: (stage, progress) => {
			if (stage === 'first-frame') firstFrameProgress = progress;
		},
	});
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	// The thread that draws sends its list once the first frame has drawn, which can reach the
	// page after the GPU finished that frame.
	for (let waited = 0; stored() === null && waited < SAVE_WAIT_MS; waited += SAVE_POLL_MS)
		await wait(SAVE_POLL_MS);
	const first = stored();
	const { load } = await engine.measure(0.25);
	const writesBeforeLoss = writes.length;

	engine.simulateGpuLoss();
	let gpuLosses = 0;
	let framesAfterLoss = 0;
	await measureUntil(
		engine,
		RECOVERY_SECONDS,
		MAX_RECOVERY_DOUBLINGS,
		(stats) => {
			// Frames that the old device drew before the loss took hold count for nothing.
			if (gpuLosses > 0) framesAfterLoss += stats.frames;
			gpuLosses = stats.gpuLosses;
		},
		() => framesAfterLoss > 0,
	);
	await wait(LATE_SAVE_MS);
	const listAfterLoss = stored()?.list ?? null;
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		conditions: first?.conditions ?? null,
		list: first?.list ?? null,
		firstFramePipelines: load.firstFramePipelines,
		firstFrameProgress,
		writesBeforeLoss,
		gpuLosses,
		framesAfterLoss,
		listAfterLoss,
		writes,
		failures,
	};
});
