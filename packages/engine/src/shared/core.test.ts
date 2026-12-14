// The development check that a generated core module belongs with the engine's code.
import { describe, expect, test } from 'bun:test';
import { glueMismatch, type LoadedGlue, loadGlue, startCore } from './core';

/** A generated module with every function, and `coreSources` as its build wrote it. */
function glue(coreSources?: string, without?: string): LoadedGlue {
	return new Proxy(
		{},
		{
			get: (_target, name) =>
				name === 'coreSources' ? coreSources : name === without ? undefined : () => 0,
		},
	) as LoadedGlue;
}

describe('the check of a generated core module', () => {
	test('passes a core built from the sources that the dev server gives', () => {
		expect(
			glueMismatch('threaded', glue('0123456789abcdef'), ['0123456789abcdef']),
		).toBeUndefined();
	});

	test('passes a core that carries an earlier stamp for the same sources', () => {
		expect(
			glueMismatch('threaded', glue('0123456789abcdef'), ['fedcba9876543210', '0123456789abcdef']),
		).toBeUndefined();
	});

	test('passes any built core when no dev server gives a stamp', () => {
		expect(glueMismatch('single', glue('0123456789abcdef'), undefined)).toBeUndefined();
		expect(glueMismatch('single', glue(), undefined)).toBeUndefined();
	});

	test('fails with E1402 for a core built from other sources, or with no stamp', () => {
		const message = 'the threaded engine core was built from other Rust sources';
		const other = glueMismatch('threaded', glue('fedcba9876543210'), ['0123456789abcdef']);
		expect(other?.code).toBe('E1402');
		expect(other?.message).toContain(message);
		// A core built before the builds wrote a stamp.
		expect(glueMismatch('threaded', glue(), ['0123456789abcdef'])?.message).toContain(message);
	});

	test('fails with E1402 for a core that lacks a function', () => {
		const error = glueMismatch('single', glue(undefined, 'batchArrays'), undefined);
		expect(error?.code).toBe('E1402');
		expect(error?.message).toContain('the single engine core lacks batchArrays.');
	});
});

/** A native core binding with every call except `initSync`, which the native binding lacks. */
function nativeBinding(without?: string): LoadedGlue {
	return new Proxy(
		{},
		{
			get: (_target, name) => {
				if (name === 'then' || name === 'initSync' || name === 'coreSources') return undefined;
				return name === without ? undefined : () => 0;
			},
		},
	) as LoadedGlue;
}

describe('native core glue selection', () => {
	test('the native check accepts a binding without initSync', () => {
		expect(glueMismatch('threaded', nativeBinding(), undefined, true)).toBeUndefined();
		const missing = glueMismatch('threaded', nativeBinding('batchArrays'), undefined, true);
		expect(missing?.code).toBe('E1402');
		expect(missing?.message).toContain('the threaded engine core lacks batchArrays.');
	});

	test('loadGlue and startCore use the binding and memory that the host installed', async () => {
		const glue = nativeBinding();
		const memory = { buffer: new ArrayBuffer(1024) };
		const globals = globalThis as Record<string, unknown>;
		globals.__null3dHost = {};
		globals.glue = glue;
		globals.memory = memory;
		try {
			expect(await loadGlue('threaded')).toBe(glue as never);
			const steps: string[] = [];
			const started = await startCore('threaded', {} as WebAssembly.Module, undefined, (step) =>
				steps.push(step),
			);
			expect(started.glue).toBe(glue as never);
			expect(started.memory).toBe(memory as never);
			expect(steps).toEqual(['glue loaded', 'core started']);
		} finally {
			Reflect.deleteProperty(globals, '__null3dHost');
			Reflect.deleteProperty(globals, 'glue');
			Reflect.deleteProperty(globals, 'memory');
		}
	});

	test('a native context without the core binding fails with E1402', async () => {
		const globals = globalThis as Record<string, unknown>;
		globals.__null3dHost = {};
		Reflect.deleteProperty(globals, 'glue');
		try {
			const error = await loadGlue('single').catch((failure: unknown) => failure);
			expect((error as { code?: string }).code).toBe('E1402');
			expect((error as Error).message).toContain('engine core binding');
		} finally {
			Reflect.deleteProperty(globals, '__null3dHost');
		}
	});
});
