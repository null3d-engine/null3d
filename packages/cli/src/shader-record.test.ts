import { describe, expect, it } from 'bun:test';
import { presetSettings } from '../../engine/src/quality/presets.ts';
import { parseShaderList } from '../../vite-plugin/src/shader-list.ts';
import {
	LIVE_MS,
	LIVE_PRESETS,
	RECORD_GPUS,
	RECORD_PRESETS,
	readExtraWords,
	recordingUrl,
	recordSwitches,
	recordTargets,
	SCENE_READY_MS,
	scrollToEnd,
	waitForSceneReady,
	waitForStableWords,
} from './shader-record.js';
import { listText, WRITER } from './shader-words.js';
import { parseRecordArgs } from './shaders/record.js';

describe('recordSwitches', () => {
	it('runs each preset on each GPU path, with a preset of each anti-aliasing mode among them', () => {
		const runs = recordSwitches(['low', 'high']);
		expect(runs).toEqual(
			RECORD_GPUS.flatMap((gpu) => [
				{ gpu, preset: 'low' },
				{ gpu, preset: 'high' },
			]),
		);
		const modes = RECORD_PRESETS.map((preset) => presetSettings(preset).antialias);
		expect(modes).toEqual(['fxaa', 'fxaa', 'msaa']);
	});
});

describe('recordTargets', () => {
	it('holds each page at each preset on each GPU path', () => {
		const targets = recordTargets({ held: ['/'] });
		expect(targets.length).toBe(recordSwitches(RECORD_PRESETS).length);
		expect(targets.map((target) => target.path)).toContain('/?hold=&gpu=webgl2&preset=low');
		expect(targets.every((target) => !target.live)).toBe(true);
	});

	it("keeps a page's own hold time and query", () => {
		const [first] = recordTargets({ held: ['/game.html?level=2&hold=3'] });
		expect(first?.path).toBe('/game.html?level=2&hold=3&gpu=webgpu&preset=low');
	});

	it('records each live page at each preset on each GPU path, scrolled when asked', () => {
		const targets = recordTargets({ live: ['/'], scroll: true });
		expect(targets.length).toBe(recordSwitches(LIVE_PRESETS).length);
		expect(targets.every((target) => target.live && target.scroll)).toBe(true);
		for (const gpu of RECORD_GPUS)
			for (const preset of LIVE_PRESETS)
				expect(targets.map((target) => target.path)).toContain(`/?gpu=${gpu}&preset=${preset}`);
	});
});

describe('waitForStableWords', () => {
	/** The globals of a recording page, which the fake page below keeps on this process's own. */
	const page = globalThis as unknown as {
		__null3dPermutations?: number[];
		__null3dPermutationsHeard?: number[];
	};
	/** A page driven as Playwright drives it: each function runs where the page's globals are. */
	const fake = { evaluate: async (fn: () => unknown) => fn() };

	it("counts the words that the page has found so far, not a held frame's answer", async () => {
		try {
			page.__null3dPermutations = [1, 2, 3];
			const options = { minMs: 0, settleMs: 0, maxMs: 1_000 };
			// @ts-expect-error The fake page has only the method that the wait calls.
			expect(await waitForStableWords(fake, options)).toBe(0);
			page.__null3dPermutationsHeard = [1, 2];
			// @ts-expect-error The fake page has only the method that the wait calls.
			expect(await waitForStableWords(fake, options)).toBe(2);
		} finally {
			delete page.__null3dPermutations;
			delete page.__null3dPermutationsHeard;
		}
	});
});

describe('waitForSceneReady', () => {
	/** A page's globals, which hold the document that the page's predicate reads. */
	const globals = globalThis as unknown as { document?: unknown };

	/** A fake page whose wait runs the predicate against a page with this card and ready marker. */
	function fakePage(card: 'loading' | 'done' | 'none', ready: boolean) {
		const waits: { timeout?: number; polling?: number }[] = [];
		return {
			waits,
			waitForFunction: async (
				check: () => boolean,
				_arg: unknown,
				options: { timeout?: number; polling?: number },
			) => {
				waits.push(options);
				globals.document = {
					querySelector: (selector: string) => {
						if (selector === '[data-scene-ready]') return ready ? {} : null;
						if (selector !== '.loader' || card === 'none') return null;
						return {
							classList: { contains: (name: string) => card === 'done' && name === 'loader--done' },
						};
					},
				};
				if (!check()) throw new Error('Timeout 120000ms exceeded.');
			},
		};
	}

	it('waits while the loading card shows, and passes a ready, cleared or card-less page', async () => {
		const previous = globals.document;
		try {
			const loading = fakePage('loading', false);
			// @ts-expect-error The fake page has only the method that the wait calls.
			await expect(waitForSceneReady(loading)).rejects.toThrow(/Timeout/);
			expect(loading.waits).toEqual([{ timeout: SCENE_READY_MS, polling: 250 }]);
			const ready = fakePage('loading', true);
			// @ts-expect-error The fake page has only the method that the wait calls.
			await waitForSceneReady(ready);
			const cleared = fakePage('done', false);
			// @ts-expect-error The fake page has only the method that the wait calls.
			await waitForSceneReady(cleared);
			const bare = fakePage('none', false);
			// @ts-expect-error The fake page has only the method that the wait calls.
			await waitForSceneReady(bare);
			expect(bare.waits).toHaveLength(1);
		} finally {
			if (previous === undefined) delete globals.document;
			else globals.document = previous;
		}
	});
});

describe('recordingUrl', () => {
	it('adds the recording switch to the page under the base address', () => {
		expect(recordingUrl('https://localhost:5173', '/?demo=creek')).toBe(
			'https://localhost:5173/?demo=creek&permutations=record',
		);
		expect(recordingUrl('http://localhost:5173/site/', '/game.html')).toBe(
			'http://localhost:5173/site/game.html?permutations=record',
		);
	});
});

describe('readExtraWords', () => {
	it('reads hexadecimal words with or without 0x', () => {
		expect(readExtraWords('0x10, 14,')).toEqual([0x10, 0x14]);
		expect(readExtraWords('')).toEqual([]);
	});

	it('refuses a word that is not hexadecimal', () => {
		expect(() => readExtraWords('0x10,soon')).toThrow(/"soon" is not a permutation word/);
	});
});

describe('listText', () => {
	it("writes the words in order, once each, in the form the plugin's list reads", () => {
		const text = listText([0x14, 0, 0x14, 0x8000_0000], WRITER);
		expect(text).toContain(`# Written by ${WRITER}.`);
		expect(text.split('\n').filter((line) => line.startsWith('0x'))).toEqual([
			'0x00000000',
			'0x00000014',
			'0x80000000',
		]);
		expect(parseShaderList(text, 'list.txt')).toEqual([0, 0x14, 0x8000_0000]);
	});
});

describe('scrollToEnd', () => {
	/** A page of three windows' height that scrolls by the wheel, as Playwright's page does. */
	function page() {
		let top = 0;
		const wheels: number[] = [];
		return {
			wheels,
			viewportSize: () => ({ width: 800, height: 600 }),
			mouse: {
				move: async () => {},
				wheel: async (_x: number, y: number) => {
					wheels.push(y);
					top = Math.min(1200, top + y);
				},
			},
			evaluate: async () => top,
		};
	}

	it('steps down a window at a time until a step moves nothing, waiting after each', async () => {
		const fake = page();
		let waits = 0;
		const steps = await scrollToEnd(fake as never, {
			quiet: async () => {
				waits++;
			},
		});
		expect(steps).toBe(2);
		expect(fake.wheels).toEqual([600, 600, 600]);
		expect(waits).toBe(3);
	});
});

describe('parseRecordArgs', () => {
	it('records / held and live when no page is named, into shader-permutations.txt', () => {
		const options = parseRecordArgs([]);
		expect([options.held, options.live, options.out, options.base]).toEqual([
			['/'],
			['/'],
			'shader-permutations.txt',
			undefined,
		]);
	});

	it('takes repeated pages, the scroll, the click and extra words', () => {
		const options = parseRecordArgs([
			'--base',
			'https://localhost:5173',
			'--page',
			'/',
			'--page',
			'/game.html',
			'--live',
			'/story.html',
			'--scroll',
			'--click',
			'#play',
			'--extra',
			'0x10',
		]);
		expect(options.held).toEqual(['/', '/game.html']);
		expect(options.live).toEqual(['/story.html']);
		expect([options.scroll, options.click, options.extra]).toEqual([true, '#play', [0x10]]);
	});

	it('opens one live page by hand, at a GPU path and preset of its own', () => {
		const options = parseRecordArgs(['--manual', '--gpu', 'webgl2', '--preset', 'low']);
		expect([options.manual, options.held, options.live, options.gpu, options.preset]).toEqual([
			true,
			[],
			['/'],
			'webgl2',
			'low',
		]);
		expect(parseRecordArgs(['--manual', '--live', '/game.html']).live).toEqual(['/game.html']);
		expect(parseRecordArgs(['--replace']).replace).toBe(true);
	});

	it('times each live page at fifteen seconds unless --live-ms sets another', () => {
		expect(parseRecordArgs([]).liveMs).toBe(LIVE_MS);
		expect(parseRecordArgs(['--live', '/', '--live-ms', '90000']).liveMs).toBe(90_000);
		expect(parseRecordArgs(['--live-ms', '0']).liveMs).toBe(0);
	});

	it('records until the word set settles, and can rest at each scroll step', () => {
		const options = parseRecordArgs([
			'--live',
			'/',
			'--settle-ms',
			'1000',
			'--max-ms',
			'20000',
			'--scroll',
			'--scroll-dwell',
			'250',
		]);
		expect([options.settleMs, options.maxMs, options.scrollDwell]).toEqual([1000, 20_000, 250]);
	});

	it('keeps a live time above the default maximum, and takes a steps module', () => {
		const options = parseRecordArgs([
			'--live',
			'/',
			'--live-ms',
			'90000',
			'--steps',
			'./steps.mjs',
		]);
		expect(options.maxMs).toBe(90_000);
		expect(options.stepsFile).toBe('./steps.mjs');
	});

	it('refuses a settle time that is not a number of milliseconds', () => {
		expect(() => parseRecordArgs(['--live', '/', '--settle-ms', 'soon'])).toThrow(/--settle-ms/);
		expect(() => parseRecordArgs(['--live', '/', '--max-ms', '0'])).toThrow(/--max-ms/);
	});

	it('refuses a live time that is not a number of milliseconds, and one with --manual', () => {
		expect(() => parseRecordArgs(['--live-ms', 'soon'])).toThrow(/--live-ms takes a number/);
		expect(() => parseRecordArgs(['--manual', '--live-ms', '1000'])).toThrow(
			/goes without --manual/,
		);
		expect(() => parseRecordArgs(['--page', '/', '--live-ms', '1000'])).toThrow(/no --live page/);
	});

	it('refuses a manual run of several pages, and a GPU path or preset without one', () => {
		expect(() => parseRecordArgs(['--manual', '--page', '/'])).toThrow(/one --live/);
		expect(() => parseRecordArgs(['--manual', '--live', '/a', '--live', '/b'])).toThrow(
			/one --live/,
		);
		expect(() => parseRecordArgs(['--gpu', 'webgl2'])).toThrow(/go with --manual/);
		expect(() => parseRecordArgs(['--manual', '--gpu', 'metal'])).toThrow(/webgpu, compat, webgl2/);
		expect(() => parseRecordArgs(['--manual', '--preset', 'max'])).toThrow(/low, medium/);
	});

	it('refuses a full address as a page, a base that is no address, and a scroll without a live page', () => {
		expect(() => parseRecordArgs(['--page', 'https://example.com/'])).toThrow(
			/path from the server's root/,
		);
		expect(() => parseRecordArgs(['--base', 'localhost:5173'])).toThrow(/--base takes an address/);
		expect(() => parseRecordArgs(['--page', '/', '--scroll'])).toThrow(/no --live page/);
	});
});
