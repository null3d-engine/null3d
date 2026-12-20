import { afterEach, describe, expect, it } from 'bun:test';
import { log } from './services/log.native.ts';
import { decodeSourceMap, SourceMapRemapper } from './source-map.ts';
import type { HostLogLevel, NativeHostHooks } from './types.ts';

const MAP = JSON.stringify({
	sources: ['src/a.ts', 'src/b.ts'],
	mappings: 'AAAA,KCAE;ADCF',
});

describe('source map decoding', () => {
	it('gives the source location for a generated line and column', () => {
		const map = decodeSourceMap(MAP);
		expect(map.sources).toEqual(['src/a.ts', 'src/b.ts']);
		expect(map.lines[0]).toEqual([
			{ column: 0, source: 0, line: 0, originalColumn: 0 },
			{ column: 5, source: 1, line: 0, originalColumn: 2 },
		]);
		expect(map.lines[1]).toEqual([{ column: 0, source: 0, line: 1, originalColumn: 0 }]);
	});

	it('maps stack frames in a message and leaves other text alone', () => {
		const files = new Map([
			['sketch.js.map', MAP],
			['worker.js.map', MAP],
		]);
		const remapper = new SourceMapRemapper((path) => files.get(path));
		expect(remapper.remap('Error: boom')).toBe('Error: boom');
		expect(remapper.remap('Error: boom\nfoo@sketch.js:1:1')).toBe('Error: boom\nfoo@src/a.ts:1:1');
		expect(remapper.remap('at sketch.js:1:6 (nested)')).toBe('at src/b.ts:1:3 (nested)');
		expect(remapper.remap('@https://appassets.androidplatform.net/worker.js:2:5')).toBe(
			'@src/a.ts:2:1',
		);
	});

	it('leaves a frame unchanged when its script has no map', () => {
		const remapper = new SourceMapRemapper(() => undefined);
		expect(remapper.remap('@missing.js:4:2')).toBe('@missing.js:4:2');
	});
});

describe('native log service', () => {
	const previous = (globalThis as { __null3dHost?: unknown }).__null3dHost;

	afterEach(() => {
		(globalThis as { __null3dHost?: unknown }).__null3dHost = previous;
	});

	it('maps error stacks before passing them to the host log hook', () => {
		const logs: [HostLogLevel, string][] = [];
		const hooks = {
			log(level: HostLogLevel, message: string) {
				logs.push([level, message]);
			},
			readAsset(path: string) {
				if (path !== 'sketch.js.map') throw new Error('missing');
				return new TextEncoder().encode(MAP).buffer;
			},
			utf8Decode(bytes: ArrayBuffer) {
				return new TextDecoder().decode(new Uint8Array(bytes));
			},
		} as unknown as NativeHostHooks;
		(globalThis as { __null3dHost?: unknown }).__null3dHost = hooks;
		const error = new Error('boom');
		error.stack = 'Error: boom\nfoo@sketch.js:2:5';
		log('error', error);
		expect(logs).toEqual([['error', 'Error: boom\nfoo@src/a.ts:2:1']]);
	});

	it('maps a service log when the hooks object cannot be wrapped', () => {
		const logs: [HostLogLevel, string][] = [];
		const hooks = Object.freeze({
			log(level: HostLogLevel, message: string) {
				logs.push([level, message]);
			},
			readAsset(path: string) {
				if (path !== 'sketch.js.map') throw new Error('missing');
				return new TextEncoder().encode(MAP).buffer;
			},
			utf8Decode(bytes: ArrayBuffer) {
				return new TextDecoder().decode(new Uint8Array(bytes));
			},
		}) as unknown as NativeHostHooks;
		(globalThis as { __null3dHost?: unknown }).__null3dHost = hooks;
		const error = new Error('boom');
		error.stack = 'Error: boom\nfoo@sketch.js:2:5';
		log('error', error);
		expect(logs).toEqual([['error', 'Error: boom\nfoo@src/a.ts:2:1']]);
	});

	it('logs a typed array by its kind and length, not by its elements', () => {
		const logs: string[] = [];
		const hooks = {
			log: (_level: HostLogLevel, message: string) => logs.push(message),
			readAsset() {
				throw new Error('missing');
			},
		} as unknown as NativeHostHooks;
		(globalThis as { __null3dHost?: unknown }).__null3dHost = hooks;
		const bytes = new Uint8Array(4096);
		log('info', bytes, { name: 'rock', bytes }, new DataView(bytes.buffer), [1, 2]);
		expect(logs).toEqual([
			'Uint8Array(4096) {"name":"rock","bytes":"Uint8Array(4096)"} DataView(4096) [1,2]',
		]);
		const loop: unknown[] = [bytes];
		loop.push(loop);
		log('info', [bytes, 1n], loop);
		expect(logs[1]).toBe('Array(2) Array(2)');
	});

	it('shares one remapper between service logs and direct hook logs', () => {
		let reads = 0;
		const logs: [HostLogLevel, string][] = [];
		const hooks = {
			log(level: HostLogLevel, message: string) {
				logs.push([level, message]);
			},
			readAsset(path: string) {
				reads++;
				if (path !== 'sketch.js.map') throw new Error('missing');
				return new TextEncoder().encode(MAP).buffer;
			},
			utf8Decode(bytes: ArrayBuffer) {
				return new TextDecoder().decode(new Uint8Array(bytes));
			},
		} as unknown as NativeHostHooks;
		(globalThis as { __null3dHost?: unknown }).__null3dHost = hooks;
		const error = new Error('boom');
		error.stack = 'Error: boom\nfoo@sketch.js:2:5';
		log('error', error);
		hooks.log('error', 'bar@sketch.js:1:1');
		log('error', error);
		expect(reads).toBe(1);
		expect(logs).toEqual([
			['error', 'Error: boom\nfoo@src/a.ts:2:1'],
			['error', 'bar@src/a.ts:1:1'],
			['error', 'Error: boom\nfoo@src/a.ts:2:1'],
		]);
	});
});
