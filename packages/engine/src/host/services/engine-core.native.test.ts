// The core's loader and start on a native host, which links the core into the app and installs its
// binding and its memory. Both take them as they are: they download and compile nothing.
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import { loadCore } from '../../page/loader';
import { type Build, startCore } from '../../shared/core';
import * as native from './engine-core.native';

const globals = globalThis as Record<string, unknown>;
const savedFetch = globalThis.fetch;

// Test files share one process, and a replaced module stays replaced. So the replacement passes each
// call on to the side in use, which is the browser's again once this file ends.
const browserSide = { ...(await import('./engine-core')) };
let side: typeof browserSide = native;
mock.module('./engine-core', () => ({
	importCoreGlue: (build: Build, address: URL) => side.importCoreGlue(build, address),
	installedCoreMemory: (build: Build) => side.installedCoreMemory(build),
}));
afterAll(() => {
	side = browserSide;
});

/** The host's memory, which is an object with a buffer and no WebAssembly memory. */
const memory = { buffer: new ArrayBuffer(1024) } as never;
/** A binding with every function except the one that starts a downloaded core. */
const glue = new Proxy(
	{},
	{
		get: (_target, name) =>
			name === 'then' || name === 'initSync' || name === 'coreSources' ? undefined : () => 0,
	},
);
let fetched = 0;

beforeEach(() => {
	fetched = 0;
	globalThis.fetch = (async () => {
		fetched++;
		throw new Error('the native loader fetched a file');
	}) as unknown as typeof fetch;
	globals.glue = glue;
	globals.memory = memory;
});

afterEach(() => {
	globalThis.fetch = savedFetch;
	Reflect.deleteProperty(globals, 'glue');
	Reflect.deleteProperty(globals, 'memory');
});

describe('the start of a core that the host installed', () => {
	for (const build of ['threaded', 'single'] as const) {
		it(`takes the host's memory for the ${build} build, and downloads nothing`, async () => {
			expect(await loadCore(build, 'webgpu')).toEqual({ build, path: 'webgpu', memory });
			expect(fetched).toBe(0);
		});

		it(`starts the ${build} build with the host's binding and memory, in both steps`, async () => {
			const steps: string[] = [];
			const started = await startCore(build, undefined, undefined, (step) => steps.push(step));
			expect(started.glue).toBe(glue as never);
			expect(started.memory).toBe(memory);
			expect(steps).toEqual(['glue loaded', 'core started']);
		});
	}

	it('fails with E1402 while the host has not installed the memory or the binding', async () => {
		Reflect.deleteProperty(globals, 'memory');
		await expect(loadCore('single', 'webgpu')).rejects.toMatchObject({ code: 'E1402' });
		globals.memory = memory;
		Reflect.deleteProperty(globals, 'glue');
		await expect(startCore('single', undefined)).rejects.toMatchObject({ code: 'E1402' });
		expect(fetched).toBe(0);
	});
});
