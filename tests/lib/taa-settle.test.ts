// The settle loop of the TAA still view must see every jitter offset even when each capture returns
// a frame ahead of the one asked for by a lead that changes between captures. A fixed sequence of
// leads stands in for the timing of a slow GPU.
import { describe, expect, it } from 'bun:test';
import {
	JITTER_CYCLE,
	nextSettleAsk,
	recordSettle,
	type SettleView,
	settleComplete,
	settleNote,
	startSettle,
} from './taa-settle';

/** Runs the settle loop with a lead that takes the values of `leads` in turn, up to `limit` captures. */
function settle(leads: readonly number[], limit = 64): { view: SettleView; captures: number } {
	const view = startSettle(70);
	let captures = 0;
	while (!settleComplete(view) && captures < limit) {
		const asked = nextSettleAsk(view, view.last);
		const frame = asked + (leads[captures % leads.length] as number);
		recordSettle(view, asked, frame);
		captures++;
	}
	return { view, captures };
}

/** Runs the settle loop with the lead of each capture from `leads`, holding its last value. */
function settleSequence(
	leads: readonly number[],
	limit = 64,
): { view: SettleView; captures: number } {
	const view = startSettle(70);
	let captures = 0;
	while (!settleComplete(view) && captures < limit) {
		const asked = nextSettleAsk(view, view.last);
		const frame = asked + (leads[Math.min(captures, leads.length - 1)] as number);
		recordSettle(view, asked, frame);
		captures++;
	}
	return { view, captures };
}

/** `prefix`, then copies of `cycle`. */
function afterWarmup(prefix: readonly number[], cycle: readonly number[]): number[] {
	return [...prefix, ...Array.from({ length: 80 }, (_, i) => cycle[i % cycle.length] as number)];
}

describe('the TAA settle captures', () => {
	it('sees every jitter offset with a steady lead', () => {
		for (const lead of [0, 1, 2]) {
			const { view, captures } = settle([lead]);
			expect(view.offsets.size).toBe(JITTER_CYCLE);
			expect(captures).toBeLessThanOrEqual(8);
		}
	});

	it('sees every jitter offset with a lead that alternates between two values', () => {
		for (const leads of [
			[1, 2],
			[2, 1],
			[0, 1],
		]) {
			const { view, captures } = settle(leads);
			expect(view.offsets.size).toBe(JITTER_CYCLE);
			expect(captures).toBeLessThanOrEqual(12);
		}
	});

	it('sees every jitter offset with a lead that follows a longer pattern', () => {
		const { view, captures } = settle([2, 3, 1, 2]);
		expect(view.offsets.size).toBe(JITTER_CYCLE);
		expect(captures).toBeLessThanOrEqual(16);
	});

	it('sees every jitter offset when a repeating lead follows a warm-up', () => {
		const cases: readonly (readonly [readonly number[], readonly number[]])[] = [
			[[0], [1, 2]],
			[[3], [1, 2]],
			[
				[1, 1],
				[0, 2],
			],
			[
				[2, 1],
				[2, 3, 1],
			],
			[
				[0, 1],
				[2, 1, 0],
			],
		];
		for (const [prefix, cycle] of cases) {
			const { view, captures } = settleSequence(afterWarmup(prefix, cycle));
			expect(view.offsets.size).toBe(JITTER_CYCLE);
			expect(captures).toBeLessThanOrEqual(12);
		}
	});

	it('asks for a frame after the last one heard, whose predicted offset is missing', () => {
		const view = startSettle(70);
		expect(nextSettleAsk(view, 70)).toBe(71);
		expect(nextSettleAsk(view, 75)).toBe(76);
	});

	it('names the offsets and leads in its progress note', () => {
		const view = startSettle(70);
		recordSettle(view, 71, 73);
		expect(settleNote(view, 90)).toBe('asked 90, last capture 73, offsets 1,6 (2 of 8), leads 2');
	});
});
