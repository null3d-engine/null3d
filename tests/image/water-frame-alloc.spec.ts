// The water add-on's frame path allocates nothing. A page runs the two updates that a frame calls in
// a loop of its own, on the page's own thread, while the engine is paused so no sketch frame runs
// beside it. A wind blows over the water, whose height the add-on asks for in each frame. Chrome's
// heap profiler samples long runs of the loop once Chrome has optimized it
// (tests/lib/allocations.ts), and finds no allocation in the two add-ons' own code.
//
// The first test runs the loop hot. The browser then builds the loop and all that it calls as one
// piece, so a fraction that crosses a call makes no object there. The other tests run the updates
// one at a time, as frames do, for as many frames as the engine's own allocation check waits. The
// browser keeps the calls apart, and a fraction that crosses one into a WebAssembly module, or into
// a function that it keeps apart, shows as an object in every frame.
//
// The add-on runs a TypeScript form where its module does not load, and that form passes nothing into
// a module. So each test then counts the calls of one more frame, and expects the module's.
//
// The page calls the current `update(air, caustics)`. To run the first test against the code before
// the fix, copy these three files to that checkout and change the sketch's two calls to
// `underwater.update(time.now, air, caustics)`, the old signature. The old code then fails the test
// with five places, about 109 bytes an iteration.
import { expect, type Page, test } from '@playwright/test';
import { allocatingPlaces } from '../lib/allocations.ts';
import { ALONE } from '../lib/alone.ts';
import { pageResult } from '../lib/page-result.ts';

/** The page's loop, and the time and the camera's place that a test sets. */
interface LoopScope {
	__null3dWaterFrameLoop?: (iterations: number) => void;
	__null3dWaterModuleCalls?: () => Record<string, number>;
	__null3dWaterSetTime?: (now: number) => void;
	__null3dWaterSetCamera?: (x: number, y: number, z: number) => void;
}

/**
 * The two add-ons' own frame code, and the loop that calls it: where the browser inlines a call,
 * the profiler charges the call's objects to the caller, whichever of them that is.
 */
const COUNTED =
	/\/packages\/(?:water|wind)\/src\/|\/tests\/pages\/sketches\/water-frame-loop-sketch\.ts/;

/** Opens the page, whose loop is a function there, as the page runs the sketch on its own thread. */
async function openLoop(page: Page): Promise<void> {
	await page.goto('water-frame-loop.html?threads=off');
	const result = await pageResult<{ loop?: string }>(page, 120_000);
	expect(result.loop).toBe('function');
}

/** The module's functions that one more frame calls, in order of their names. */
const calledInModule = (page: Page): Promise<string[]> =>
	page.evaluate(() =>
		Object.keys((globalThis as LoopScope).__null3dWaterModuleCalls?.() ?? {}).sort(),
	);

test('the water add-on’s frame path allocates nothing', ALONE, async ({ page }) => {
	await openLoop(page);
	const runLoop = (iterations: number, runs: number) =>
		page.evaluate(
			({ iterations, runs }) => {
				const scope = globalThis as LoopScope;
				// A fractional sketch time, as the frame clock gives a running view.
				scope.__null3dWaterSetTime?.(2.375);
				for (let run = 0; run < runs; run++) scope.__null3dWaterFrameLoop?.(iterations);
			},
			{ iterations, runs },
		);
	const plan = {
		warmUpRuns: 40,
		warmUpIterations: 1_000,
		sampledIterations: 20_000,
		counted: COUNTED,
		pauseEngine: true,
	};
	expect(await allocatingPlaces(page, plan, runLoop)).toEqual([]);
	expect(await calledInModule(page)).toEqual(['underwaterFrame', 'waveHeight']);
});

/**
 * Where the camera stands, with the module's functions that a frame calls there. The water's two
 * bodies mix their waves from about x 0 to x 12.
 */
const PLACES: readonly {
	name: string;
	place: [x: number, y: number, z: number];
	calls: readonly string[];
}[] = [
	{
		name: 'close to the water where a river and a lake mix',
		place: [1.37, 0.31, 0.61],
		calls: ['underwaterFrame', 'waveHeight'],
	},
	{
		name: 'above the water where a river and a lake mix',
		place: [3.37, 1.63, 0.61],
		calls: ['waveHeight'],
	},
	{
		name: 'close to the water of a river with one speed',
		place: [-30.3, 0.31, 30.2],
		calls: ['riverContains', 'riverCurrent', 'underwaterFrame', 'waveHeight'],
	},
	{
		name: 'above a lake',
		place: [20.37, 1.63, 1.61],
		calls: ['riverContains', 'waveHeight'],
	},
	{
		name: 'beside every body of water',
		place: [-20.3, 1.63, 50.61],
		calls: ['riverContains', 'waveHeight'],
	},
];

for (const { name, place, calls } of PLACES)
	test(`frames allocate nothing with the camera ${name}`, ALONE, async ({ page }) => {
		await openLoop(page);
		const runFrames = (iterations: number, runs: number) =>
			page.evaluate(
				({ frames, place }) => {
					const scope = globalThis as LoopScope;
					scope.__null3dWaterSetTime?.(2.375);
					scope.__null3dWaterSetCamera?.(...place);
					for (let frame = 0; frame < frames; frame++) scope.__null3dWaterFrameLoop?.(1);
				},
				{ frames: iterations * runs, place },
			);
		const plan = {
			warmUpRuns: 3_600,
			warmUpIterations: 1,
			sampledIterations: 1_000,
			counted: COUNTED,
			pauseEngine: true,
		};
		expect(await allocatingPlaces(page, plan, runFrames)).toEqual([]);
		expect(await calledInModule(page)).toEqual(calls);
	});
