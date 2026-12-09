// The comparison of an image with its reference: the share of pixels that differ past the
// threshold, and each channel's mean difference, which catches a change that moves every pixel a
// little.
import { describe, expect, it } from 'bun:test';
import { compareImages, excesses, meanDifference, TOLERANCE, withinTolerance } from './compare.js';

/** A 100 by 100 image of one opaque color. */
function flat(rgb: readonly [number, number, number]) {
	const data = new Uint8Array(100 * 100 * 4);
	for (let i = 0; i < data.length; i += 4) data.set([...rgb, 255], i);
	return { width: 100, height: 100, data };
}

/** A copy of an image with `count` pixels from the first turned to another color. */
function marked(
	image: ReturnType<typeof flat>,
	count: number,
	rgb: readonly [number, number, number],
) {
	const data = image.data.slice();
	for (let p = 0; p < count; p++) data.set(rgb, p * 4);
	return { ...image, data };
}

describe('compareImages', () => {
	it('passes an image equal to its reference, with no difference in any channel', () => {
		const compared = compareImages(flat([90, 120, 150]), flat([90, 120, 150]), TOLERANCE.threshold);
		expect(compared.share).toBe(0);
		expect(compared.mean.levels).toBe(0);
		expect(withinTolerance(compared, TOLERANCE)).toBe(true);
	});

	it('fails an even shift that no single pixel shows past the threshold', () => {
		// Every pixel 20 levels lighter in each channel: under the threshold at every pixel, as the
		// ambient occlusion pictures moved before the mean had a bound.
		const compared = compareImages(flat([60, 60, 60]), flat([80, 80, 80]), TOLERANCE.threshold);
		expect(compared.share).toBe(0);
		expect(compared.mean.levels).toBe(20);
		expect(withinTolerance(compared, TOLERANCE)).toBe(false);
		expect(excesses(compared, TOLERANCE, 'from the reference')).toEqual([
			`red moves by 20.00 levels of 255 per pixel on average from the reference, and at most ${TOLERANCE.maxMeanDifference.toFixed(2)} may`,
		]);
	});

	it('fails a shift that lightens one part and darkens another, which a signed mean would cancel', () => {
		const reference = flat([100, 100, 100]);
		const half = 50 * 100;
		const image = marked(marked(reference, 100 * 100, [90, 90, 90]), half, [110, 110, 110]);
		const compared = compareImages(reference, image, TOLERANCE.threshold);
		expect(compared.share).toBe(0);
		expect(compared.mean.levels).toBe(10);
		expect(withinTolerance(compared, TOLERANCE)).toBe(false);
	});

	it('names the channel that moved most', () => {
		expect(meanDifference(flat([10, 10, 10]), flat([10, 13, 11]))).toEqual({
			channel: 'green',
			levels: 3,
		});
		expect(meanDifference(flat([10, 10, 10]), flat([10, 10, 6]))).toEqual({
			channel: 'blue',
			levels: 4,
		});
	});

	it('leaves alone a difference of one level at a few pixels, as GPU rounding gives', () => {
		const reference = flat([128, 128, 128]);
		const compared = compareImages(reference, marked(reference, 500, [129, 127, 129]), 0.1);
		expect(compared.mean.levels).toBe(0.05);
		expect(withinTolerance(compared, TOLERANCE)).toBe(true);
	});

	it('fails a few pixels that differ by far, by their share alone', () => {
		const reference = flat([128, 128, 128]);
		// Twenty pixels of ten thousand: 0.2%, twice the share allowed.
		const compared = compareImages(reference, marked(reference, 20, [255, 0, 0]), 0.1);
		expect(compared.share).toBe(0.002);
		expect(compared.mean.levels).toBeLessThanOrEqual(TOLERANCE.maxMeanDifference);
		expect(excesses(compared, TOLERANCE, 'from the reference')).toEqual([
			'0.200% of pixels differ from the reference, and at most 0.100% may',
		]);
	});

	it('names both figures when both pass their limits', () => {
		const compared = compareImages(flat([0, 0, 0]), flat([255, 255, 255]), 0.1);
		expect(excesses(compared, TOLERANCE, 'from X')).toEqual([
			'100.000% of pixels differ from X, and at most 0.100% may',
			`red moves by 255.00 levels of 255 per pixel on average from X, and at most ${TOLERANCE.maxMeanDifference.toFixed(2)} may`,
		]);
	});
});
