import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import {
	missingWordsOf,
	parseVerifyArgs,
	runVerify,
	startState,
	verifyUrl,
	verifyVerdict,
} from './shader-verify.js';

/**
 * A stub of one page, in the engine's order: the start publishes the word list at once and the
 * engine object later, once the start is done. A start that fails never publishes the engine.
 */
interface Stub {
	/** The error of a load that fails. */
	load?: string;
	/** The server's answer to the page, 200 without it. */
	answer?: number;
	/** The browser offers no WebGPU adapter, or no WebGL2 context. */
	lacks?: 'webgpu' | 'webgl2';
	/** The WebGPU adapters it offers: a compatibility one alone, or a core one too. */
	adapters?: 'compatibility' | 'both';
	/** The browser's request for a WebGPU adapter rejects, or never answers. */
	adapter?: 'rejects' | 'never';
	/** The engine starts only when the element `#play` is pressed. */
	startsOnClick?: boolean;
	/** When the start publishes the engine, in ms, or never. */
	engineAfterMs?: number;
	/** The error that the start throws, after this many ms. */
	throws?: { afterMs: number; message: string };
	/** The error that the page writes to its console instead, after this many ms. */
	logs?: { afterMs: number; message: string };
	/** The error that the first frame rejects with; without it the first frame draws. */
	firstFrameFails?: string;
	/** The words that the engine reports missing once its first frame has drawn. */
	words?: number[];
	/** The JSON that the page's canvas holds as its live loading state, or none. */
	canvas?: string;
}

/**
 * A browser tab that plays the stub for the page in its address. It runs the check's own page
 * functions from their text, as the browser does, with the stub's window as their global object.
 */
function stubPage(stubs: Record<string, Stub>): Page {
	const window: Record<string, unknown> = {};
	const handlers: Record<string, ((value: unknown) => void)[]> = {};
	const timers: ReturnType<typeof setTimeout>[] = [];
	const emit = (event: string, value: unknown) => {
		for (const handler of handlers[event] ?? []) handler(value);
	};
	const later = (ms: number, run: () => void) => timers.push(setTimeout(run, ms));
	let stub: Stub = {};
	const start = () => {
		window.__null3dMissingWords = [];
		if (stub.throws) {
			const { afterMs, message } = stub.throws;
			later(afterMs, () => emit('pageerror', new Error(message)));
		}
		if (stub.logs) {
			const { afterMs, message } = stub.logs;
			later(afterMs, () =>
				emit('console', {
					type: () => 'error',
					text: () => message,
					location: () => ({ url: 'https://stub.test/' }),
				}),
			);
		}
		if (stub.engineAfterMs !== undefined)
			later(stub.engineAfterMs, () => {
				window.__null3dEngine = {
					get firstFrame() {
						if (stub.firstFrameFails !== undefined)
							return Promise.reject(new Error(stub.firstFrameFails));
						window.__null3dMissingWords = stub.words ?? [];
						return Promise.resolve();
					},
				};
			});
	};
	const page = {
		on(event: string, handler: (value: unknown) => void) {
			handlers[event] ??= [];
			handlers[event].push(handler);
		},
		async goto(url: string) {
			stub = stubs[new URL(url).pathname] ?? {};
			if (stub.load !== undefined) throw new Error(stub.load);
			const webgl2 = stub.lacks === 'webgl2' ? null : { getExtension: () => null };
			const compatibilityOf = (options?: { featureLevel?: string }) =>
				options?.featureLevel === 'compatibility';
			const requestAdapter =
				stub.adapter === 'rejects'
					? () => Promise.reject(new Error('the GPU process crashed'))
					: stub.adapter === 'never'
						? () => new Promise(() => {})
						: async (options?: { featureLevel?: string }) => {
								const compatibility = compatibilityOf(options);
								if (stub.adapters === 'compatibility' && !compatibility) return null;
								return {};
							};
			window.navigator = { gpu: stub.lacks === 'webgpu' ? undefined : { requestAdapter } };
			window.document = {
				createElement: () => ({ getContext: () => webgl2 }),
				querySelector: (selector: string) =>
					selector === 'canvas' && stub.canvas !== undefined
						? { getAttribute: () => stub.canvas }
						: null,
			};
			if (!stub.startsOnClick) start();
			return { status: () => stub.answer ?? 200 };
		},
		locator(selector: string) {
			return {
				count: async () => 0,
				first: () => ({
					async click() {
						if (selector !== '#play' || !stub.startsOnClick)
							throw new Error(`locator.click: Timeout 30000ms exceeded waiting for ${selector}`);
						start();
					},
				}),
			};
		},
		async evaluate(run: (argument?: unknown) => unknown, argument?: unknown) {
			const inPage = new Function('globalThis', `return (${run.toString()});`)(window);
			return inPage(argument);
		},
		async close() {
			for (const timer of timers) clearTimeout(timer);
		},
	};
	return page as unknown as Page;
}

/** Runs the check on the stub pages, and gives its exit code and what it printed. */
async function verifyStubs(args: string[], stubs: Record<string, Stub>) {
	const lines: string[] = [];
	const code = await runVerify(
		parseVerifyArgs(['--base', 'https://stub.test', '--settle-ms', '0', ...args]),
		{
			open: async (base) => ({
				base: base ?? '',
				newPage: async () => stubPage(stubs),
				close: async () => {},
			}),
			log: (line) => lines.push(line),
		},
	);
	return { code, lines: lines.filter((line) => !line.startsWith('Checking ')) };
}

/** The engine's error for a device that lacks the GPU path that the address forces. */
const NO_PATH = 'E1301: no usable GPU path for ?gpu=webgpu in this browser.';

/** The reason of a page that did not publish the started engine within `seconds`. */
const notStarted = (seconds: number) =>
	`the page did not publish the started engine within ${seconds} s. A page that catches a failed start, as a loading screen does, keeps its error from the check. A page whose engine starts on a click needs --click. The build must read the ?bench switch: a --base build reads it only with the Vite plugin's urlSwitches option, and urlSwitches: false turns it off in every build.`;

const folders: string[] = [];
afterAll(() => {
	for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

describe('parseVerifyArgs', () => {
	it('checks every page on each GPU path by default', () => {
		const options = parseVerifyArgs([]);
		expect([options.live, options.tiers]).toEqual([['/'], ['webgpu', 'compat', 'webgl2']]);
		expect([options.settleMs, options.maxMs, options.timeoutMs, options.scrollDwell]).toEqual([
			5_000, 60_000, 120_000, 0,
		]);
	});

	it('takes pages, a path, steps and times of its own', () => {
		const options = parseVerifyArgs([
			'--live',
			'/start',
			'--live',
			'/game',
			'--gpu',
			'webgl2',
			'--steps',
			'./steps.mjs',
			'--click',
			'#play',
			'--scroll',
			'--scroll-dwell',
			'250',
			'--settle-ms',
			'1000',
			'--max-ms',
			'5000',
			'--timeout-ms',
			'9000',
		]);
		expect(options.live).toEqual(['/start', '/game']);
		expect(options.tiers).toEqual(['webgl2']);
		expect(options.steps).toBe('./steps.mjs');
		expect(options.click).toBe('#play');
		expect([options.scroll, options.scrollDwell, options.settleMs, options.maxMs]).toEqual([
			true,
			250,
			1000,
			5000,
		]);
		expect(options.timeoutMs).toBe(9000);
	});

	it('refuses a full address as a page, a base that is no address, and an unknown path', () => {
		expect(() => parseVerifyArgs(['--live', 'https://example.com/'])).toThrow(
			/path from the server's root/,
		);
		expect(() => parseVerifyArgs(['--base', 'localhost:5173'])).toThrow(/--base takes an address/);
		expect(() => parseVerifyArgs(['--gpu', 'metal'])).toThrow(/webgpu, compat, webgl2/);
		expect(() => parseVerifyArgs(['--gpu', ','])).toThrow(/names no GPU path/);
	});

	it('refuses a time that is not a number of milliseconds', () => {
		expect(() => parseVerifyArgs(['--settle-ms', 'soon'])).toThrow(/--settle-ms/);
		expect(() => parseVerifyArgs(['--max-ms', '0'])).toThrow(/--max-ms/);
		expect(() => parseVerifyArgs(['--scroll-dwell', '-1'])).toThrow(/--scroll-dwell/);
	});
});

describe('missingWordsOf', () => {
	it('reads the published words and a word that a page error names', () => {
		const words = missingWordsOf(
			[0x124],
			[
				"null3D: the shader set holds only the permutation words of the project's shader list, and this pipeline asks for 0x00080124, which the list lacks.",
				'some other page error',
			],
		);
		expect(words).toEqual([
			{ pipeline: 'a pipeline or pass', word: 0x124 },
			{
				pipeline:
					"null3D: the shader set holds only the permutation words of the project's shader list, and this pipeline asks for 0x00080124, which the list lacks",
				word: -1,
			},
		]);
	});

	it('gives nothing for a page that lacked no word', () => {
		expect(missingWordsOf([], ['a script failed'])).toEqual([]);
	});
});

describe('verifyUrl', () => {
	it('opens the page with its GPU path, and publishes the engine for the check', () => {
		const url = verifyUrl('https://localhost:5173', '/?view=city', 'webgl2');
		expect(url).toBe('https://localhost:5173/?view=city&gpu=webgl2&bench=&shader-tools=');
	});
});

describe('runVerify', () => {
	it('reads the words after the first frame of a start that publishes the engine late', async () => {
		const { code, lines } = await verifyStubs(['--gpu', 'webgl2'], {
			'/': { engineAfterMs: 250, words: [0x10] },
		});
		expect(lines).toEqual([
			'MISSING / on webgl2: the permutation word 0x00000010',
			'1 page and path check lacked a word. Record the pages again with bunx @null3d/cli shaders record, or add the word with --extra, then build again.',
		]);
		expect(code).toBe(1);
	});

	it('fails a page with a missing word, not the residency time limit, when the live state clears', async () => {
		const state = JSON.stringify({
			loading: false,
			groups: ['first-view'],
			resident: ['first-view'],
			running: [],
			builds: 3,
			building: false,
		});
		const { code, lines } = await verifyStubs(
			['--gpu', 'webgl2', '--settle-ms', '50', '--max-ms', '200'],
			{ '/': { engineAfterMs: 50, words: [0x20], canvas: state } },
		);
		expect(lines[0]).toBe('MISSING / on webgl2: the permutation word 0x00000020');
		expect(lines.join(' ')).not.toContain('E1231');
		expect(code).toBe(1);
	});

	it('skips a path that the browser lacks at once, even when the page catches its failed start', async () => {
		const run = await verifyStubs([], { '/': { lacks: 'webgpu', engineAfterMs: 50 } });
		expect(run.lines).toEqual([
			'SKIPPED / on webgpu: this browser offers no WebGPU adapter',
			'SKIPPED / on compat: this browser offers no WebGPU adapter',
			'OK      / on webgl2',
			'Every page drew with the words of the shader list on the GPU paths that this device starts. Each SKIPPED line names a path that it cannot start.',
		]);
		expect(run.code).toBe(0);
		const none = await verifyStubs(['--gpu', 'webgl2'], { '/': { lacks: 'webgl2' } });
		expect(none.lines[0]).toBe('SKIPPED / on webgl2: this browser offers no WebGL2 context');
		expect(none.code).toBe(1);
	});

	it('checks compatibility mode on a device whose only adapter is a compatibility one', async () => {
		const run = await verifyStubs([], { '/': { adapters: 'compatibility', engineAfterMs: 50 } });
		expect(run.lines).toEqual([
			'SKIPPED / on webgpu: this browser offers no WebGPU adapter',
			'OK      / on compat',
			'OK      / on webgl2',
			'Every page drew with the words of the shader list on the GPU paths that this device starts. Each SKIPPED line names a path that it cannot start.',
		]);
		expect(run.code).toBe(0);
	});

	it('checks every path on a device that offers a core adapter and a compatibility one', async () => {
		const run = await verifyStubs([], { '/': { adapters: 'both', engineAfterMs: 50 } });
		expect(run.lines).toEqual([
			'OK      / on webgpu',
			'OK      / on compat',
			'OK      / on webgl2',
			'Every page drew with the words of the shader list.',
		]);
		expect(run.code).toBe(0);
	});

	it('fails a page whose browser test for the path throws or never answers', async () => {
		const run = await verifyStubs(
			['--live', '/rejects', '--live', '/never', '--gpu', 'webgpu', '--timeout-ms', '300'],
			{
				'/rejects': { adapter: 'rejects', engineAfterMs: 50 },
				'/never': { adapter: 'never', engineAfterMs: 50 },
			},
		);
		expect(run.lines.slice(0, 2)).toEqual([
			"FAILED  /rejects on webgpu: the browser's test for a WebGPU adapter failed: the GPU process crashed",
			'FAILED  /never on webgpu: the browser did not say within 0.3 s whether it offers a WebGPU adapter',
		]);
		expect(run.code).toBe(1);
	});

	it('skips a path whose start the engine reports as E1301, and passes on the path that drew', async () => {
		const pages = { '/': { throws: { afterMs: 50, message: NO_PATH } } };
		const skipped = await verifyStubs(['--gpu', 'webgpu'], pages);
		expect(skipped.lines[0]).toBe(`SKIPPED / on webgpu: ${NO_PATH}`);
		const both = await verifyStubs([], {
			'/': { logs: { afterMs: 50, message: `Uncaught (in promise) ${NO_PATH}` } },
		});
		expect(both.lines[0]).toStartWith('SKIPPED / on webgpu: Uncaught (in promise) E1301');
		expect(skipped.code).toBe(1);
		expect(both.code).toBe(1);
		const drew = await verifyStubs(['--live', '/a', '--live', '/b', '--gpu', 'webgl2'], {
			'/a': { throws: { afterMs: 50, message: NO_PATH } },
			'/b': { engineAfterMs: 50 },
		});
		expect(drew.lines).toEqual([
			`SKIPPED /a on webgl2: ${NO_PATH}`,
			'OK      /b on webgl2',
			'Every page drew with the words of the shader list on the GPU paths that this device starts. Each SKIPPED line names a path that it cannot start.',
		]);
		expect(drew.code).toBe(0);
	});

	it('fails a run that skipped every page and path, because it checked nothing', async () => {
		const { code, lines } = await verifyStubs([], {
			'/': { throws: { afterMs: 50, message: NO_PATH } },
		});
		expect(lines.at(-1)).toBe(
			'This device started the engine on no page and path, so the check judged nothing. Run it on a device that has the GPU paths that --gpu names.',
		);
		expect(code).toBe(1);
	});

	it('fails each page that does not load, start, draw its first frame or take its drive', async () => {
		const pages: Record<string, Stub> = {
			'/gone': { load: 'page.goto: net::ERR_CONNECTION_REFUSED at https://stub.test/gone' },
			'/not-found': { answer: 404 },
			'/one-path': {
				throws: { afterMs: 50, message: 'E1308: this build ships only the WebGPU shaders.' },
			},
			'/no-engine': { logs: { afterMs: 20, message: 'E1308: caught by the loading screen.' } },
			'/no-frame': { engineAfterMs: 50, firstFrameFails: 'E1404: the render worker failed.' },
		};
		const live = Object.keys(pages).flatMap((path) => ['--live', path]);
		const run = await verifyStubs([...live, '--gpu', 'webgl2', '--timeout-ms', '400'], pages);
		expect(run.lines.slice(0, 5)).toEqual([
			'FAILED  /gone on webgl2: page.goto: net::ERR_CONNECTION_REFUSED at https://stub.test/gone',
			'FAILED  /not-found on webgl2: the server answered 404 for the page',
			'FAILED  /one-path on webgl2: the engine did not start: E1308: this build ships only the WebGPU shaders.',
			`FAILED  /no-engine on webgl2: ${notStarted(0.4)} The page's errors: E1308: caught by the loading screen.`,
			'FAILED  /no-frame on webgl2: the engine stopped before its first frame: E1404: the render worker failed.',
		]);
		expect(run.lines[5]).toStartWith(
			'5 page and path checks failed before the check could read their words.',
		);
		expect(run.code).toBe(1);
	});

	it('waits through an error that does not stop the engine, and quotes it when the engine never starts', async () => {
		const stray = { afterMs: 20, message: 'TypeError: analytics is not defined' };
		const run = await verifyStubs(
			['--live', '/starts', '--live', '/never', '--gpu', 'webgl2', '--timeout-ms', '400'],
			{ '/starts': { throws: stray, engineAfterMs: 150 }, '/never': { throws: stray } },
		);
		expect(run.lines.slice(0, 2)).toEqual([
			'OK      /starts on webgl2',
			`FAILED  /never on webgl2: ${notStarted(0.4)} The page's errors: ${stray.message}`,
		]);
		expect(run.code).toBe(1);
	});

	it('presses the --click element before it waits for the engine, and fails when it finds none', async () => {
		const pages = { '/': { startsOnClick: true, engineAfterMs: 50 } };
		const pressed = await verifyStubs(['--gpu', 'webgl2', '--click', '#play'], pages);
		expect(pressed.lines[0]).toBe('OK      / on webgl2');
		expect(pressed.code).toBe(0);
		const missed = await verifyStubs(['--gpu', 'webgl2', '--click', '#start'], pages);
		expect(missed.lines[0]).toStartWith(
			'FAILED  / on webgl2: --click could not press #start: locator.click: Timeout',
		);
		expect(missed.code).toBe(1);
	});

	it('fails a page whose --steps module throws', async () => {
		const folder = mkdtempSync(join(tmpdir(), 'null3d-verify-'));
		folders.push(folder);
		const steps = join(folder, 'steps.mjs');
		writeFileSync(steps, "export default () => { throw new Error('no button named Play'); };\n");
		const { code, lines } = await verifyStubs(['--gpu', 'webgl2', '--steps', steps], {
			'/': { engineAfterMs: 50 },
		});
		expect(lines[0]).toBe('FAILED  / on webgl2: the --steps module failed: no button named Play');
		expect(code).toBe(1);
	});
});

describe('startState', () => {
	const page = {
		engine: false,
		thrown: [],
		logged: [],
		crashed: false,
		overdue: false,
		seconds: 1,
	};

	it('waits while the start goes on, and reads a published engine as started', () => {
		expect(startState(page)).toBeUndefined();
		expect(startState({ ...page, engine: true, thrown: ['a later error'] })).toBe('started');
	});

	it('skips only the no-path error, and fails a crashed tab', () => {
		expect(startState({ ...page, logged: ['a favicon 404', NO_PATH] })).toEqual({
			status: 'skipped',
			reason: NO_PATH,
		});
		expect(startState({ ...page, crashed: true, logged: ['E1405: no adapter'] })).toEqual({
			status: 'failed',
			reason:
				"the browser tab crashed before the engine started. The page's errors: E1405: no adapter",
		});
	});

	it("ends the wait at once only for an uncaught error with the engine's code", () => {
		expect(startState({ ...page, thrown: ['E1405: the render worker did not start.'] })).toEqual({
			status: 'failed',
			reason: 'the engine did not start: E1405: the render worker did not start.',
		});
		expect(startState({ ...page, thrown: ['TypeError: x is not a function'] })).toBeUndefined();
		expect(startState({ ...page, logged: ['E1405: logged, not thrown'] })).toBeUndefined();
	});
});

describe('verifyVerdict', () => {
	it('passes only when no page lacked a word or failed, and some page was judged', () => {
		const ok = { status: 'ok' } as const;
		const skipped = { status: 'skipped', reason: NO_PATH } as const;
		const failed = { status: 'failed', reason: 'page.goto: timeout' } as const;
		const missing = { status: 'missing' as const, missing: [{ pipeline: 'a pass', word: 1 }] };
		expect(verifyVerdict([ok]).code).toBe(0);
		expect(verifyVerdict([ok, skipped]).code).toBe(0);
		expect(verifyVerdict([skipped, skipped]).code).toBe(1);
		expect(verifyVerdict([ok, failed]).code).toBe(1);
		expect(verifyVerdict([ok, missing]).code).toBe(1);
		expect(verifyVerdict([missing, failed]).lines).toHaveLength(2);
	});
});
