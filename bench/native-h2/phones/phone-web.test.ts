// The Chrome side of the phone frame time runs, on a fake page: a window counts only when the engine
// reported no failure. The program's own page scripts run here, with a fake engine.

import { describe, expect, test } from 'bun:test';
import { makePhonePage } from '../creek-frame/web/phone-web.mjs';

type Handler = (error: Error) => void;
/** What a fake page does: the failure it reports while the window runs, and the GPUs it loses. */
interface Faults {
	readonly failure?: Error;
	readonly gpuLosses?: number;
}

/** Loads a fake page, runs one window in it, and gives the window's result. */
async function windowOf({ failure, gpuLosses = 0 }: Faults) {
	const handlers: Handler[] = [];
	const engine = {
		settled: Promise.resolve(),
		onSketchError() {},
		onFailure: (handler: Handler) => handlers.push(handler),
		measure: async (seconds: number) => {
			if (failure) for (const handler of handlers) handler(failure);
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
		client: { navigate: async () => {}, context: async () => null },
		execute: async (_session: string, script: string) =>
			new Function('globalThis', 'document', 'navigator', 'performance', script)(
				page,
				document,
				{ gpu, userAgent: 'a fake Chrome' },
				{ getEntriesByType: () => [] },
			),
		log() {},
	});
	await phone.openPage('a session', { run: 1, base: 'http://localhost', waitSeconds: 10 });
	return (await phone.measureOnce('a session', { run: 1, seconds: 1 })).result;
}

describe('a Chrome window of the phone frame time runs', () => {
	test.concurrent('counts when the engine reports no failure', async () => {
		expect(await windowOf({})).toMatchObject({ frames: 1, gpuLosses: 0, engineFailure: null });
	});
	test.concurrent('is refused after a command that the GPU rejected', async () => {
		const failure = new Error('E1305: the GPU rejected a command');
		await expect(windowOf({ failure })).rejects.toThrow('E1305');
	});
	test.concurrent('is refused when the engine lost the GPU', async () => {
		await expect(windowOf({ gpuLosses: 1 })).rejects.toThrow('lost the GPU (1 times)');
	});
});
