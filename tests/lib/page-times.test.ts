import { describe, expect, it } from 'bun:test';
import { LEAST_SECONDS, pageKind, pageTime, pageTimesOf, wholeReading } from './page-times.ts';

describe('pageTimesOf', () => {
	it("keeps each page's median in each browser, and the mean of two middle times", () => {
		const times = pageTimesOf([
			{
				browser: 'Safari',
				pages: [
					{ id: 'slow', seconds: 30 },
					{ id: 'quick', seconds: 1 },
				],
			},
			{
				browser: 'Safari',
				pages: [
					{ id: 'slow', seconds: 50 },
					{ id: 'quick', seconds: 2 },
				],
			},
			{ browser: 'Safari', pages: [{ id: 'slow', seconds: 40 }] },
			{ browser: 'Firefox', pages: [{ id: 'slow', seconds: 10 }] },
		]);
		expect(times).toEqual({ Firefox: { slow: 10 }, Safari: { quick: 1.5, slow: 40 } });
	});
});

describe('wholeReading', () => {
	const pages = [{ id: 'slow', seconds: 30 }];

	it('gives a reading back', () => {
		const reading = { shards: 1, times: [{ browser: 'Safari', pages }] };
		expect(wholeReading(JSON.stringify(reading))).toEqual(reading);
	});

	it('refuses a cut file, an empty one, and one without times', () => {
		const times = [{ browser: 'Safari', pages }];
		for (const text of [
			JSON.stringify({ shards: 1, times }).slice(0, -5),
			'',
			'null',
			'[]',
			JSON.stringify({ shards: 0, times }),
			JSON.stringify({ shards: 1, times: [] }),
			JSON.stringify({ shards: 2, times }),
			JSON.stringify({ shards: 1, times: [{ browser: 'Safari', pages: [] }] }),
			JSON.stringify({ shards: 1, times: [{ browser: 'Safari', pages: [{ id: 'slow' }] }] }),
		])
			expect(wholeReading(text), text).toBeUndefined();
	});
});

describe('pageTime', () => {
	const times = {
		Safari: {
			'shaders-coat-1': 30,
			'shaders-coat-2': 40,
			'shaders-coat-3': 90,
			'shaders-first-use-1': 2,
			'image-clear-webgl2-pipelined': 6,
			'image-clear-webgpu-pipelined': 0,
			restarts: 32,
		},
	};
	const seconds = (id: string) => pageTime(id, 'Safari', times)?.seconds;

	it("counts a page's own time, and never less than the least time", () => {
		expect(pageTime('shaders-coat-3', 'Safari', times)).toEqual({ seconds: 90, measured: true });
		expect(seconds('image-clear-webgpu-pipelined')).toBe(LEAST_SECONDS);
	});

	it('gives a page that no run holds the middle time of its kind, and says so', () => {
		expect(pageTime('shaders-coat-9', 'Safari', times)).toEqual({ seconds: 40, measured: false });
		expect(seconds('shaders-first-use-9')).toBe(2);
		expect(seconds('image-new-webgl2-pipelined')).toBe(6);
		expect(seconds('image-new-webgpu-pipelined')).toBe(LEAST_SECONDS);
		// A kind that no run holds takes the mean of every page.
		expect(seconds('parity-new-webgl')).toBeCloseTo(200 / 7);
	});

	it('knows nothing of a browser that no run holds', () => {
		expect(pageTime('restarts', 'Chrome', times)).toBeUndefined();
	});

	it("reads a page's kind from its name", () => {
		expect(pageKind('shaders-61')).toBe('shaders');
		expect(pageKind('shaders-first-use-35')).toBe('shaders-first-use');
		expect(pageKind('image-lod-compat-low-latency')).toBe('image on compat');
		expect(pageKind('capabilities')).toBe('capabilities');
	});
});
