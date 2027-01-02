// Which failures refuse a window of the phone frame time runs, on both sides. Chrome's side runs the
// program's own page scripts on a fake engine, and the app's side reads a fake log.

import { describe, expect, test } from 'bun:test';
import { scaledBudget } from '../../../tests/lib/run-budget.ts';
import { watchSteadyLog } from '../creek-frame/web/phone-log.mjs';
import { makePhonePage } from '../creek-frame/web/phone-web.mjs';

type Handler = (error: Error) => void;
/** What a fake page does: a failure that it reports or a GPU that it loses, in the window or after. */
interface Faults {
	readonly failure?: Error;
	readonly losesGpu?: boolean;
	readonly afterWindow?: boolean;
}
/** A time after the window's end at which a late fault comes, shorter than the programs' wait. */
const LATE_MS = 1000;
/** A run waits for late failures in real time, so it lasts longer than the runner's own limit. */
const TIMEOUT_MS = scaledBudget(30_000);

/** Loads a fake page, runs one window in it, and gives the window's result. */
async function windowOf({ failure, losesGpu, afterWindow }: Faults) {
	const handlers: Handler[] = [];
	let gpuLosses = 0;
	let happened = false;
	const fail = () => {
		if (failure) for (const handler of handlers) handler(failure);
		if (losesGpu) gpuLosses++;
	};
	const engine = {
		settled: Promise.resolve(),
		onSketchError() {},
		onFailure: (handler: Handler) => handlers.push(handler),
		measure: async (seconds: number) => {
			if (!happened && afterWindow) setTimeout(fail, LATE_MS);
			else if (!happened) fail();
			happened = true;
			const figure = { mean: 1, count: 1 };
			return {
				...{ seconds, frames: 1, updateErrors: 0, gpuLosses, load: {} },
				...{ intervalMs: figure, drawCalls: figure, triangles: figure },
			};
		},
	};
	const page = {
		__null3dEngine: engine,
		__null3dCreekProbe: { cameraPosition: () => [1, 2, 3] },
	};
	const document = { visibilityState: 'visible', hidden: false, querySelector: () => null };
	const gpu = { requestAdapter: async () => ({ info: { vendor: 'a vendor' } }) };
	const phone = makePhonePage({
		client: {
			navigate: async () => {},
			context: async () => null,
			execute: async (_session: string, script: string) =>
				new Function('globalThis', 'document', 'navigator', 'performance', script)(
					page,
					document,
					{ gpu, userAgent: 'a fake Chrome' },
					{ getEntriesByType: () => [] },
				),
		},
		log() {},
	});
	await phone.openPage('a session', { run: 1, base: 'http://localhost', waitSeconds: 10 });
	return (await phone.measureOnce('a session', { run: 1, seconds: 1 })).result;
}

/** Watches a fake log that gives the app's result at once, and `late` in a later read. */
async function watchedLog(late: string) {
	const line = (text: string) => `12-19 15:27:08.821 I/null3d(4242): ${text}`;
	const results = [
		'STEADY {"frames":1}',
		'PROBE_MEMORY {}',
		'REPLAY_PROFILE {}',
		'STEADY_PROBE_OK',
	];
	const chunks = [results.map((text) => line(`NULL3D_CREEK_${text}`)).join('\n'), line(late)];
	return watchSteadyLog({
		...{ readLog: async () => chunks.shift() ?? '', onText() {}, isGone: () => false, log() {} },
		...{ waitSeconds: 20, startWaitSeconds: 20 },
	});
}

const rejected = new Error('E1305: the GPU rejected a command');

describe('a Chrome window of the phone frame time runs', () => {
	const on = (name: string, body: () => Promise<void>) => test.concurrent(name, body, TIMEOUT_MS);
	on('counts when the engine reports no failure', async () => {
		expect(await windowOf({})).toMatchObject({ frames: 1, gpuLosses: 0, engineFailure: null });
	});
	on('is refused after a command that the GPU rejected', async () => {
		await expect(windowOf({ failure: rejected })).rejects.toThrow('E1305');
	});
	on('is refused when the engine lost the GPU', async () => {
		await expect(windowOf({ losesGpu: true })).rejects.toThrow('lost the GPU (1 times)');
	});
	on('is refused when the failure comes just after the measurement', async () => {
		const run = windowOf({ failure: rejected, afterWindow: true });
		await expect(run).rejects.toThrow('E1305');
	});
	on('is refused when the GPU is lost just after the measurement', async () => {
		const run = windowOf({ losesGpu: true, afterWindow: true });
		await expect(run).rejects.toThrow('lost the GPU (1 times)');
	});
});

describe('the app log of a phone frame time run', () => {
	const on = (name: string, body: () => Promise<void>) => test.concurrent(name, body, TIMEOUT_MS);
	on('gives the result when no failure follows it', async () => {
		const marks = await watchedLog('a line that reports nothing');
		expect(marks).toMatchObject({ steady: { frames: 1 }, probeOk: true });
	});
	on('refuses a failure that comes just after the result', async () => {
		await expect(watchedLog(`[error] ${rejected.message}`)).rejects.toThrow('E1305');
	});
});
