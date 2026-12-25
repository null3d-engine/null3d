import { describe, expect, it } from 'bun:test';
import { type HeadroomResult, headroomFigures, headroomProblems } from './headroom-check.ts';

/** A run at Low from a stored result, with the GPU's finish after a frame's start, in ms. */
const low = (headroom: boolean, median: number, p95: number): HeadroomResult => ({
	ok: true,
	headroom,
	stats: { presentedFps: 60, completedFps: 60, gpuLatencyMs: { median, p95 } },
});

/** A run at Medium that held `fps`. */
const medium = (fps: number): HeadroomResult => ({
	ok: true,
	stats: { presentedFps: fps, completedFps: fps },
});

const agrees = { kind: 'agrees', with: 'low' } as const;
const judged = (lowRun: HeadroomResult | undefined, mediumRun: HeadroomResult) =>
	headroomProblems(agrees, mediumRun, (id) => (id === 'low' ? lowRun : undefined));

describe('the checks of runs from a stored calibration result', () => {
	it('passes a mark that Medium bears out, and no mark where Medium misses the target', () => {
		expect(judged(low(true, 3, 4), medium(60))).toEqual([]);
		expect(judged(low(false, 8, 11), medium(30))).toEqual([]);
	});

	it('fails a mark where Medium misses the target', () => {
		expect(judged(low(true, 3, 4), medium(40))).toEqual([
			expect.stringContaining('play at Low marked headroom, but Medium misses the target'),
		]);
	});

	it('fails no mark where Medium holds the target, whatever the GPU figures at Low', () => {
		// On a Pixel 9 the busy phone town read a GPU delay past the line at Low, and Medium held
		// the target: the delay held waits that were no work of the GPU.
		for (const [median, p95] of [
			[3, 4],
			[12.6, 17.5],
		] as const)
			expect(judged(low(false, median, p95), medium(60))).toEqual([
				expect.stringContaining('play at Low set no headroom mark, though Medium holds'),
			]);
	});

	it('fails a comparison with a run at Low that gave no result', () => {
		expect(judged(undefined, medium(60))).toEqual([
			'the run at Low, low, gave no result to compare with',
		]);
	});

	it('names when play set the mark, so a result shows how much of its play the mark needed', () => {
		expect(headroomFigures({ ...low(true, 7, 9), headroomAtS: 41.2 })).toStartWith(
			'marked at 41.2 s of play, ',
		);
		expect(headroomFigures(low(true, 7, 9))).toStartWith('marked, ');
		const timed = { ...low(false, 12.6, 17.5) };
		timed.stats = { ...timed.stats, gpuMs: { median: 8.5 }, reportDelayMs: 2.9 };
		expect(headroomFigures(timed)).toContain(
			'17.5 ms at the 95th percentile, a GPU time of 8.5 ms in the middle, a report delay of 2.9 ms,',
		);
	});

	it('fails a light page that sets no mark, with the figures that say why', () => {
		expect(headroomProblems({ kind: 'marks' }, low(true, 3, 4), () => undefined)).toEqual([]);
		expect(headroomProblems({ kind: 'marks' }, low(false, 12, 13), () => undefined)).toEqual([
			"play at Low with clear headroom set no headroom mark: no mark, the GPU done 12.0 ms after a frame's start in the middle and 13.0 ms at the 95th percentile, against a line of 10.0 ms",
		]);
	});

	it('passes only a next start that found the marked result at Low and calibrates again from it', () => {
		const marked = { preset: 'low', headroom: true };
		const next = (
			calibrates: boolean,
			from: string,
			reused: boolean,
			storedBefore: HeadroomResult['storedBefore'] = marked,
		): HeadroomResult => ({
			ok: true,
			storedBefore,
			mode: { calibrates, presetCheck: { from, reused } },
		});
		const recalibrates = { kind: 'recalibrates' } as const;
		expect(headroomProblems(recalibrates, next(true, 'low', false), () => undefined)).toEqual([]);
		expect(headroomProblems(recalibrates, next(false, 'low', true), () => undefined)).toEqual([
			'the start after a headroom mark did not calibrate again from Low: it ran the stored result, from low',
		]);
		// A first visit with nothing stored calibrates from Low as well, and must not pass.
		expect(headroomProblems(recalibrates, next(true, 'low', false, null), () => undefined)).toEqual(
			['the start found no stored result, where it needs one at Low with the mark'],
		);
		expect(
			headroomProblems(
				recalibrates,
				next(true, 'low', false, { preset: 'low', headroom: false }),
				() => undefined,
			),
		).toEqual([
			'the start found a stored result at low without the headroom mark, where it needs one at Low with the mark',
		]);
	});
});
