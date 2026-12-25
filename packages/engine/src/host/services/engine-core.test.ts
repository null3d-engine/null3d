// How the engine's core reaches a context: downloaded in a browser, installed by a native host.
import { afterEach, describe, expect, it } from 'bun:test';
import * as web from './engine-core';
import * as native from './engine-core.native';

const globals = globalThis as Record<string, unknown>;

/** The error code and message of what `call` throws or rejects with. */
async function failure(call: () => unknown): Promise<{ code?: string; message: string }> {
	try {
		await call();
	} catch (error) {
		return error as { code?: string; message: string };
	}
	throw new Error('the call did not fail');
}

describe('the engine core in a browser', () => {
	it('imports the generated module from its address, and finds no installed core', async () => {
		const address = new URL('data:text/javascript,export const coreSources = "stamp";');
		expect(await web.importCoreGlue('single', address)).toMatchObject({ coreSources: 'stamp' });
		expect(web.installedCoreMemory('single')).toBeUndefined();
	});
});

describe('the engine core in a native host', () => {
	const address = new URL('https://example.com/never-loaded.js');

	afterEach(() => {
		Reflect.deleteProperty(globals, 'glue');
		Reflect.deleteProperty(globals, 'memory');
	});

	it('is the binding and the memory that the host installed', async () => {
		const glue = { engineVersion: () => '1' };
		const memory = { buffer: new ArrayBuffer(1024) };
		globals.glue = glue;
		globals.memory = memory;
		expect(await native.importCoreGlue('threaded', address)).toBe(glue);
		expect(native.installedCoreMemory('threaded')).toBe(memory as never);
	});

	it('fails with E1402 while the host has not installed the binding or the memory', async () => {
		const binding = await failure(() => native.importCoreGlue('single', address));
		expect(binding.code).toBe('E1402');
		expect(binding.message).toContain('single engine core binding');
		const memory = await failure(() => native.installedCoreMemory('threaded'));
		expect(memory.code).toBe('E1402');
		expect(memory.message).toContain('threaded engine core memory');
	});
});
