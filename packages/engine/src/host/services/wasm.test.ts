import { describe, expect, test } from 'bun:test';
import {
	compile as nativeCompile,
	compileStreaming as nativeCompileStreaming,
	createInstance as nativeCreateInstance,
	createMemory as nativeCreateMemory,
	createModule as nativeCreateModule,
	instantiate as nativeInstantiate,
	isCompileError as nativeIsCompileError,
	validate as nativeValidate,
} from './wasm.native.ts';
import {
	compile,
	compileStreaming,
	createInstance,
	createMemory,
	createModule,
	instantiate,
	isCompileError,
	validate,
} from './wasm.ts';

const EMPTY_MODULE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);

describe('the WebAssembly host service', () => {
	test('compiles, instantiates and validates modules on both platforms', async () => {
		for (const wasm of [
			{
				validate,
				compile,
				instantiate,
				createModule,
				createInstance,
				createMemory,
				isCompileError,
			},
			{
				validate: nativeValidate,
				compile: nativeCompile,
				instantiate: nativeInstantiate,
				createModule: nativeCreateModule,
				createInstance: nativeCreateInstance,
				createMemory: nativeCreateMemory,
				isCompileError: nativeIsCompileError,
			},
		]) {
			expect(wasm.validate(EMPTY_MODULE)).toBe(true);
			const module = wasm.createModule(EMPTY_MODULE);
			expect(module).toBeInstanceOf(WebAssembly.Module);
			expect(await wasm.compile(EMPTY_MODULE)).toBeInstanceOf(WebAssembly.Module);
			expect(wasm.createInstance(module)).toBeInstanceOf(WebAssembly.Instance);
			expect(await wasm.instantiate(module)).toBeInstanceOf(WebAssembly.Instance);
			const memory = wasm.createMemory({ initial: 1 });
			expect(memory.buffer.byteLength).toBe(65536);
			expect(wasm.isCompileError(new WebAssembly.CompileError())).toBe(true);
			expect(wasm.isCompileError(new Error('not wasm'))).toBe(false);
		}
	});

	test('compiles a streaming response through the service', async () => {
		const response = new Response(EMPTY_MODULE, {
			headers: { 'content-type': 'application/wasm' },
		});
		expect(await compileStreaming(response)).toBeInstanceOf(WebAssembly.Module);
		const nativeResponse = new Response(EMPTY_MODULE, {
			headers: { 'content-type': 'application/wasm' },
		});
		expect(await nativeCompileStreaming(nativeResponse)).toBeInstanceOf(WebAssembly.Module);
	});
});
