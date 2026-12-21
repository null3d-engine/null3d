import { describe, expect, it } from 'bun:test';
import type { GpuState, SketchContext } from '@null3d/engine';
import { CrawlCount, watchCrawl } from './crawl';

/**
 * The times at which a run of pictures with the given gaps is told to crawl, in ms. A negative gap
 * is a time that the player was away.
 */
function crawls(gaps: number[]): number[] {
	const count = new CrawlCount(0);
	const told: number[] = [];
	let now = 0;
	for (const gap of gaps) {
		now += Math.abs(gap);
		if (count.frame(now, gap < 0)) told.push(now);
	}
	return told;
}

/** Enough equal gaps for `seconds`. */
const steady = (gap: number, seconds: number) =>
	Array<number>(Math.ceil((seconds * 1000) / gap)).fill(gap);

describe('CrawlCount', () => {
	it('finds one picture a second after ten seconds', () => {
		expect(crawls(steady(1000, 12))).toEqual([10_000]);
		// The rates of a Galaxy Tab A9+ at a half and a quarter of the size.
		expect(crawls(steady(1667, 12))).toHaveLength(1);
		expect(crawls(steady(714, 12))).toHaveLength(1);
	});

	it('finds a device that needs longer than five seconds for each picture', () => {
		expect(crawls(steady(6000, 12))).toEqual([12_000]);
		expect(crawls(steady(12_000, 24))).toEqual([24_000]);
	});

	it('leaves a game alone that draws five pictures a second or more', () => {
		expect(crawls(steady(200, 60))).toEqual([]);
		expect(crawls(steady(16, 60))).toEqual([]);
	});

	it('leaves a fast device alone whose shaders hold the pictures up', () => {
		expect(crawls([...steady(16, 0.4), 4900, 4900, ...steady(16, 20)])).toEqual([]);
		expect(crawls([12_000, ...steady(16, 20)])).toEqual([]);
	});

	it('starts again when the player comes back', () => {
		expect(crawls([...steady(1000, 8), -60_000, ...steady(1000, 9)])).toEqual([]);
	});
});

describe('watchCrawl', () => {
	/** A sketch's calls for the watch, with the scene's shaders built when the test says so. */
	function sketch(lowest: boolean) {
		let hear: (state: GpuState) => void = () => {};
		let built: () => void = () => {};
		let told = 0;
		const quality = { governor: { lowest } };
		const ctx = {
			engine: {
				onGpuChange: (handler: typeof hear) => {
					hear = handler;
				},
			},
			scene: {
				warmUp: () =>
					new Promise<void>((resolve) => {
						built = resolve;
					}),
			},
			quality,
		} as unknown as SketchContext;
		const frame = watchCrawl(ctx, () => told++);
		const clock = performance.now;
		let now = 0;
		/** Draws a picture a second for `seconds`, the first one with the step `first`. */
		const crawl = (seconds: number, first = 0.25) => {
			performance.now = () => now;
			for (let k = 0; k < seconds; k++) {
				now += 1000;
				frame(k === 0 ? first : 0.25);
			}
			performance.now = clock;
		};
		const ready = async () => {
			hear('ready');
			performance.now = () => now;
			built();
			await Promise.resolve();
			await Promise.resolve();
			performance.now = clock;
		};
		return { crawl, ready, hear: (state: GpuState) => hear(state), told: () => told };
	}

	it('tells once, only after a lost GPU and with the shaders built', async () => {
		const run = sketch(true);
		run.crawl(30);
		expect(run.told()).toBe(0);
		run.hear('lost');
		run.hear('ready');
		run.crawl(30);
		expect(run.told()).toBe(0);
		await run.ready();
		run.crawl(30);
		expect(run.told()).toBe(1);
		await run.ready();
		run.crawl(30);
		expect(run.told()).toBe(1);
	});

	it('starts again at the first frame after a pause or a hidden page', async () => {
		const run = sketch(true);
		await run.ready();
		run.crawl(9);
		run.crawl(10, 0);
		expect(run.told()).toBe(0);
		run.crawl(1);
		expect(run.told()).toBe(1);
	});

	it('says nothing above the lowest quality level, or once the GPU is lost again', async () => {
		const fast = sketch(false);
		await fast.ready();
		fast.crawl(30);
		expect(fast.told()).toBe(0);
		const again = sketch(true);
		await again.ready();
		again.crawl(5);
		again.hear('lost');
		again.crawl(30);
		expect(again.told()).toBe(0);
	});
});
