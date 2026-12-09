import { describe, expect, it } from 'bun:test';
import { RefreshMeter, snapMeanInterval } from './refresh';

function feed(meter: RefreshMeter, intervals: number[]): number | undefined {
	let time = 0;
	let hz: number | undefined;
	meter.tick(time);
	for (const interval of intervals) {
		time += interval;
		hz = meter.tick(time) ?? hz;
	}
	return hz;
}

describe('RefreshMeter', () => {
	it('finds the refresh rate from steady callbacks', () => {
		expect(feed(new RefreshMeter(), Array(32).fill(1000 / 120))).toBe(120);
		expect(feed(new RefreshMeter(), Array(32).fill(1000 / 60))).toBe(60);
	});

	it('averages out the jitter of real frame callbacks', () => {
		const period = 1000 / 144;
		const intervals = Array.from({ length: 32 }, (_, i) => period + (i % 2 === 0 ? -0.6 : 0.6));
		expect(feed(new RefreshMeter(), intervals)).toBe(144);
	});

	it("keeps a late callback's long interval with the shorter ones that make up for it", () => {
		// Chrome on a Mac's 120 Hz screen: frame intervals from 6.3 to 10.3 ms whose mean is the
		// period. A long one now and then is made up by two a little shorter, and an average that
		// drops the long ones alone reads 124 to 132 Hz.
		const period = 1000 / 120;
		const late = 10.2;
		const early = period - (late - period) / 2;
		const intervals = [
			...Array.from({ length: 6 }, () => [late, early, early]).flat(),
			...Array(14).fill(period),
		];
		expect(feed(new RefreshMeter(), intervals)).toBe(120);
	});

	it('reads half the rate of a thread that mostly draws every other refresh', () => {
		const intervals = Array.from({ length: 32 }, (_, i) =>
			i % 2 === 0 || i % 7 === 0 ? 16.6 : 8.4,
		);
		expect(feed(new RefreshMeter(), intervals)).toBe(60);
	});

	it('counts the refreshes that a busy thread skipped', () => {
		const intervals = Array.from({ length: 32 }, (_, i) => (i % 3 === 0 ? 2000 / 144 : 1000 / 144));
		expect(feed(new RefreshMeter(), intervals)).toBe(144);
	});

	it('reads a display rate for a worker that draws slower than its display', () => {
		// A 144 Hz screen whose worker draws every 2 or 3 refreshes, about 58 times a second. An
		// average of both lengths read 58 Hz, which matches no display, as a timer's callbacks do.
		const refreshes = [2, 3, 2, 2, 3, 3, 2, 3];
		const intervals = Array.from(
			{ length: 32 },
			(_, i) => ((refreshes[i % 8] as number) * 1000) / 144,
		);
		const meter = new RefreshMeter();
		expect(feed(meter, intervals)).toBe(48);
		expect(meter.onDisplayRate).toBe(true);
	});

	it('reads one of the rates of a display that switched between them', () => {
		// An average of both rates read 69 Hz for the first and 107 Hz for the second.
		const switched = (from: number, to: number, before: number) =>
			Array.from({ length: 32 }, (_, i) => 1000 / (i < before ? from : to));
		const meter = new RefreshMeter();
		expect(feed(meter, switched(90, 60, 12))).toBe(60);
		expect(meter.onDisplayRate).toBe(true);
		expect(feed(new RefreshMeter(), switched(120, 90, 20))).toBe(120);
	});

	it('reports nothing until it has enough samples', () => {
		expect(feed(new RefreshMeter(), Array(10).fill(16.7))).toBeUndefined();
	});

	it('reports a common display rate when the measurement is within a few percent of one', () => {
		const snapped = (hz: number) => snapMeanInterval(Math.round(1_000_000 / hz), 1);
		expect(snapped(146.3)).toBe(144);
		expect(snapped(59.94)).toBe(60);
		expect(snapped(110)).toBe(110);
		// The mean of several intervals counts the same as one interval of that length.
		expect(snapMeanInterval(4 * 16_683, 4)).toBe(60);
	});

	it('says whether the callbacks came at a display rate or from a timer', () => {
		const meter = new RefreshMeter();
		expect(meter.onDisplayRate).toBe(true);
		expect(feed(meter, Array(32).fill(1000 / 60))).toBe(60);
		expect(meter.onDisplayRate).toBe(true);
		// Safari runs a worker's frame callbacks from a timer, every 15 ms.
		const timer = new RefreshMeter();
		expect(feed(timer, Array(32).fill(15))).toBe(67);
		expect(timer.onDisplayRate).toBe(false);
	});

	it('measures chosen intervals alone, with a sample count of its own', () => {
		const meter = new RefreshMeter(8);
		// Safari's page callbacks carry whole milliseconds: 13 to 15 ms on a 72 Hz display.
		const intervals = [14, 14, 13, 15, 14, 14, 14];
		for (const interval of intervals) expect(meter.add(interval)).toBeUndefined();
		expect(meter.add(14)).toBe(72);
	});

	it('keeps a long pause from swamping the samples', () => {
		const intervals = Array.from({ length: 32 }, (_, i) => (i === 5 ? 3_600_000 : 1000 / 120));
		expect(feed(new RefreshMeter(), intervals)).toBe(120);
	});
});
