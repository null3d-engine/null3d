import { afterEach, describe, expect, it } from 'bun:test';
import { CANVAS, COSTS, type Costs, type LimitedPreset, limitOf } from './showcase-limits.ts';
import {
	highestOf,
	type Reading,
	ROUTE_SECONDS,
	type RunBrowser,
	type RunPage,
	readCosts,
	readingProblem,
	run,
	runSeconds,
} from './showcase-run.ts';

/** Costs under the limits of a preset, with a full canvas. */
function costsAt(preset: LimitedPreset, over: Partial<Costs> = {}): Costs {
	const cost = (name: (typeof COSTS)[number], used: number, asked: number) => ({
		used,
		asked,
		limit: limitOf(preset, name),
		cut: false,
	});
	const pixels = limitOf(preset, 'pixels');
	return {
		textures: cost('textures', 30, 20),
		geometry: cost('geometry', 50, 40),
		shadows: cost('shadows', 7, 7),
		pixels: cost('pixels', pixels, pixels),
		...over,
	};
}

/** A reading that stands for High. */
function readingAt(over: Partial<Reading> = {}): Reading {
	return {
		preset: 'high',
		pixelRatio: 1,
		renderScale: 1,
		lowestTier: false,
		bc: true,
		highest: costsAt('high'),
		...over,
	};
}

describe('the length of a run', () => {
	it('is the whole route for a record, whatever the command asks for', () => {
		expect(runSeconds(undefined, false)).toBe(ROUTE_SECONDS);
		expect(() => runSeconds('5', false)).toThrow('--seconds goes with --survey');
		expect(() => runSeconds('900', false)).toThrow('--seconds goes with --survey');
	});

	it('is 20 seconds for a survey, or what the command asks for', () => {
		expect(runSeconds(undefined, true)).toBe(20);
		expect(runSeconds('5', true)).toBe(5);
		for (const wrong of ['', '0', '-3', 'long'])
			expect(() => runSeconds(wrong, true)).toThrow('above 0');
	});
});

describe('a reading', () => {
	it('stands when the page drew the whole preset', () => {
		expect(readingProblem(readingAt(), 'high')).toBeUndefined();
	});

	it('does not stand for another preset, scale, canvas, texture format or limit', () => {
		const smaller = costsAt('high');
		smaller.pixels.used--;
		const limited = costsAt('high');
		limited.shadows.limit--;
		const cases: [Partial<Reading>, string][] = [
			[{ preset: 'medium' }, 'medium preset'],
			[{ bc: false }, 'BC texture formats'],
			[{ lowestTier: true }, 'governor'],
			[{ renderScale: 0.8 }, 'render scale of 0.8'],
			[{ pixelRatio: 0.9 }, 'ratio of 0.9'],
			[{ highest: smaller }, 'canvas held'],
			[{ highest: limited }, "on shadows, not the preset's"],
		];
		for (const [over, text] of cases)
			expect(readingProblem(readingAt(over), 'high')).toContain(text);
	});
});

describe('the figures of several runs', () => {
	it('keep the highest of each cost, what it asks for apart from what it takes, and any cut', () => {
		const day = costsAt('high', {
			shadows: { used: 90, asked: 120, limit: limitOf('high', 'shadows'), cut: true },
		});
		const night = costsAt('high', {
			textures: { used: 25, asked: 80, limit: limitOf('high', 'textures'), cut: false },
		});
		const both = highestOf([day, night], 'high');
		expect(both.textures).toMatchObject({ used: 30, asked: 80, cut: false });
		expect(both.geometry).toMatchObject({ used: 50, asked: 40 });
		expect(both.shadows).toMatchObject({ used: 90, asked: 120, cut: true });
		for (const cost of COSTS) expect(both[cost].limit).toBe(limitOf('high', cost));
	});
});

describe('the reader in the page', () => {
	const GLOBAL = '__testEngine';
	afterEach(() => {
		Reflect.deleteProperty(globalThis, GLOBAL);
	});

	it('keeps the highest figure of each cost from the readings that have figures', async () => {
		const first = costsAt('high', {
			geometry: { used: 60, asked: 45, limit: 512, cut: true },
		});
		const second = costsAt('high', {
			geometry: { used: 55, asked: 70, limit: 512, cut: false },
		});
		const readings = [null, first, null, second];
		let settled = false;
		Object.assign(globalThis, {
			[GLOBAL]: {
				settled: new Promise<void>((resolve) => {
					setTimeout(() => {
						settled = true;
						resolve();
					}, 5);
				}),
				capabilities: { features: ['texture-compression-bc'] },
				quality: { preset: 'high', pixelRatio: 1, renderScale: 1, lowestTier: false },
				measure: async () => {
					expect(settled).toBe(true);
					await new Promise((resolve) => setTimeout(resolve, 10));
					return { limits: readings.length > 0 ? readings.shift() : second };
				},
			},
		});
		const reading = await readCosts({ global: GLOBAL, costs: COSTS, seconds: 0.1 });
		expect(reading).toMatchObject({ preset: 'high', bc: true, renderScale: 1, pixelRatio: 1 });
		expect(reading.highest.geometry).toEqual({ used: 60, asked: 70, limit: 512, cut: true });
		expect(reading.highest.textures).toMatchObject({ used: 30, asked: 20 });
	});

	it('names nothing outside itself, as the browser runs it from its text', async () => {
		const text = `return (${readCosts.toString()})(wanted)`;
		const engine = {
			settled: Promise.resolve(),
			capabilities: { features: [] },
			quality: { preset: 'low', pixelRatio: 1, renderScale: 1, lowestTier: false },
			measure: async () => ({ limits: costsAt('low') }),
		};
		Object.assign(globalThis, { [GLOBAL]: engine });
		const alone = new Function('wanted', text) as typeof readCosts;
		const reading = await alone({ global: GLOBAL, costs: COSTS, seconds: 0 });
		expect(reading).toMatchObject({ preset: 'low', bc: false });
	});
});

describe('one run of a page', () => {
	type Heard = { pageerror?: (error: Error) => void; console?: (message: never) => void };

	/** A browser whose page gives `evaluate`'s answer, and what the run did with it. */
	function browser(evaluate: (heard: Heard) => Promise<Reading>) {
		const seen = { address: '', viewport: {}, closed: 0 };
		const heard: Heard = {};
		const page = {
			setDefaultTimeout() {},
			on(event: 'pageerror' | 'console', listener: never) {
				heard[event] = listener;
			},
			async goto(address: string) {
				seen.address = address;
			},
			async waitForFunction() {},
			evaluate: () => evaluate(heard),
		} as unknown as RunPage;
		const made: RunBrowser = {
			newContext: async (options) => {
				seen.viewport = options.viewport;
				return {
					newPage: async () => page,
					close: async () => {
						seen.closed++;
					},
				};
			},
		};
		return { made, seen };
	}
	const options = {
		name: 'bay',
		preset: 'high',
		seconds: 1,
		base: 'https://localhost:5173',
		pageRoot: '/',
	} as const;
	const message = (type: string, text: string) =>
		({ type: () => type, text: () => text }) as unknown as never;

	it("gives the figures of a page on the preset's largest canvas", async () => {
		const { made, seen } = browser(async (heard) => {
			// A warning is no error: a limit that cuts the scene raises one.
			heard.console?.(message('warning', 'null3D: a limit'));
			return readingAt();
		});
		expect(await run(made, { ...options, mood: 'Night' })).toEqual(costsAt('high'));
		expect(seen.viewport).toEqual(CANVAS.high);
		const { searchParams } = new URL(seen.address);
		expect(searchParams.get('demo')).toBe('bay');
		expect(searchParams.get('preset')).toBe('high');
		expect(searchParams.get('mood')).toBe('Night');
		expect(seen.closed).toBe(1);
	});

	it('stops at a reading that does not stand', async () => {
		const { made, seen } = browser(async () => readingAt({ renderScale: 0.7 }));
		await expect(run(made, options)).rejects.toThrow('gave no figure');
		expect(seen.closed).toBe(1);
	});

	it('stops at an error of the page or of the console, also after the scene settled', async () => {
		const late = browser(async (heard) => {
			heard.console?.(message('error', 'the level did not load'));
			return readingAt();
		});
		await expect(run(late.made, options)).rejects.toThrow('the level did not load');
		// The error ends the run at once, though the route goes on.
		const thrown = browser((heard) => {
			heard.pageerror?.(new Error('no such mesh'));
			return new Promise(() => {});
		});
		await expect(run(thrown.made, options)).rejects.toThrow('no such mesh');
		expect([late.seen.closed, thrown.seen.closed]).toEqual([1, 1]);
	});
});
