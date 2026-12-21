import { describe, expect, it } from 'bun:test';
import { type AfterLoss, HELD_MS, LONG_WORK_MS, LossRule, type LostDevice } from './loss-rule';

/** A player's losses in turn: each entry is a device, with times in seconds since its start. */
interface Life {
	/** When its first frame was finished, if ever. */
	finished?: number;
	lost: number;
	sent?: boolean;
	away?: boolean;
	raised?: number;
	/** The longest time that it had a frame without a proof that it finished it, in ms. */
	worked?: number;
}

/** What the rule answers to each device of a run. Each device starts when the one before it was lost. */
function play(lives: Life[], rule = new LossRule()): AfterLoss[] {
	let start = 0;
	return lives.map(({ finished, lost, sent = true, away = false, raised, worked }) => {
		const device: LostDevice = { at: (start + lost) * 1000, sent, away, worked };
		if (finished !== undefined) device.finishedAt = (start + finished) * 1000;
		if (raised !== undefined) device.raisedAt = (start + raised) * 1000;
		start += lost;
		return rule.next(device);
	});
}

describe('LossRule', () => {
	it('ends at the second loss when the lowest level hangs at its first frame too', () => {
		// The times of four runs on a Galaxy Tab A9+, whose driver refused each frame that it got.
		for (const [first, second] of [
			[23.5, 15.2],
			[24.6, 17.2],
			[29.8, 21.5],
			[49.3, 36.6],
		] as const)
			expect(play([{ lost: first }, { lost: second }])).toEqual(['lowest', 'end']);
	});

	it('gives a device that got no frame a second new start', () => {
		const early = { lost: 5, sent: false };
		expect(play([early, early, early])).toEqual(['lowest', 'lowest', 'end']);
		expect(play([early, { lost: 5 }])).toEqual(['lowest', 'end']);
	});

	it('takes the lowest level at the first loss of a picture that does not hold, and ends at the third', () => {
		const short = { finished: 5, lost: 30 };
		expect(play([short, short, short])).toEqual(['lowest', 'lowest', 'end']);
		// Long work at the second loss ends nothing yet: the cause can still pass.
		const long = { ...short, worked: 2030 };
		expect(play([long, long, long])).toEqual(['lowest', 'lowest', 'end']);
	});

	it('never starts more than twice in a row without a held picture', () => {
		const kinds: Life[] = [{ lost: 9 }, { lost: 9, sent: false }, { finished: 3, lost: 9 }];
		for (const a of kinds)
			for (const b of kinds)
				for (const c of kinds) expect(play([a, b, c]).includes('end')).toBe(true);
	});

	it('starts the count again after a picture that held', () => {
		const short = { finished: 5, lost: 30 };
		const held = { finished: 5, lost: 5 + HELD_MS / 1000 };
		const rule = new LossRule();
		expect(play([short, short, held], rule)).toEqual(['lowest', 'lowest', 'lowest']);
		expect(rule.count).toBe(0);
		expect(play([held])).toEqual(['same']);
		expect(play([{ finished: 5, lost: 5 + HELD_MS / 1000 - 1 }])).toEqual(['lowest']);
	});

	it('does not count a loss while the player is away', () => {
		const left = { finished: 2, lost: 75, away: true };
		const soon = { finished: 2, lost: 37, away: true };
		const rule = new LossRule();
		expect(play([left, soon, soon, soon, left], rule)).toEqual(Array(5).fill('same'));
		expect(rule.count).toBe(0);
		expect(rule.lowest).toBe(false);
	});

	it('counts a black picture that the player leaves', () => {
		expect(
			play([
				{ lost: 40, away: true },
				{ lost: 20, away: true },
			]),
		).toEqual(['lowest', 'end']);
	});

	it('takes the lowest level at the third loss within ten minutes, and goes on there', () => {
		const held = { finished: 5, lost: 75 };
		expect(play([held, held, held, held])).toEqual(['same', 'same', 'lowest', 'lowest']);
		const rare = { finished: 5, lost: 400 };
		expect(play([rare, rare, rare, rare])).toEqual(Array(4).fill('same'));
	});

	it('ends at one more loss behind long work at the lowest level, also after a minute of pictures', () => {
		const held = { finished: 5, lost: 75, worked: 2030 };
		expect(play([held, held, held, held])).toEqual(['same', 'same', 'lowest', 'end']);
		expect(play([{ lost: 24, worked: 2030 }, held, held])).toEqual(['lowest', 'same', 'end']);
		const limit = { ...held, worked: LONG_WORK_MS };
		expect(play([held, held, held, limit]).at(-1)).toBe('end');
		expect(play([held, held, held, { ...held, worked: LONG_WORK_MS - 1 }]).at(-1)).toBe('lowest');
		// Losses more than ten minutes apart have no common cause.
		expect(play([held, held, held, { ...held, lost: 700 }]).at(-1)).toBe('same');
	});

	it('names the total losses when long work at the lowest level ends after a held picture', () => {
		const held = { finished: 5, lost: 75, worked: 2030 };
		const rule = new LossRule();
		expect(play([held, held, held, held], rule)).toEqual(['same', 'same', 'lowest', 'end']);
		expect(rule.count).toBe(0);
		expect(rule.lossDetail(4)).toBe(
			'was lost 4 times, also after a start for the lowest quality level',
		);
		const mixed = new LossRule();
		expect(play([{ lost: 24, worked: 2030 }, held, held], mixed)).toEqual([
			'lowest',
			'same',
			'end',
		]);
		expect(mixed.lossDetail(3)).toBe(
			'was lost 3 times, also after a start for the lowest quality level',
		);
	});

	it('names the losses in a row when a hung frame at the lowest level ends the engine', () => {
		const short = { finished: 5, lost: 30 };
		const rule = new LossRule();
		expect(play([short, short, short], rule)).toEqual(['lowest', 'lowest', 'end']);
		expect(rule.lossDetail(3)).toBe(
			'was lost 3 times in a row before a picture held for a minute, also after a start for the lowest quality level',
		);
		const hung = new LossRule();
		expect(
			play(
				[
					{ lost: 24, worked: 2030 },
					{ lost: 24, worked: 2030 },
				],
				hung,
			),
		).toEqual(['lowest', 'end']);
		expect(hung.lossDetail(2)).toBe(
			'was lost 2 times in a row before a picture held for a minute, also after a start for the lowest quality level',
		);
	});

	it('lets a fast computer play on that loses its GPU every three minutes', () => {
		const other = { finished: 1, lost: 180, worked: 80 };
		const answers = play(Array(20).fill(other));
		expect(answers).not.toContain('end');
		expect(answers.at(-1)).toBe('lowest');
	});

	it('goes back to the lowest level before it ends, when the governor had raised it', () => {
		const held = { finished: 5, lost: 75, worked: 2030 };
		const rule = new LossRule();
		expect(play([held, held, held, { ...held, raised: 40 }], rule).at(-1)).toBe('lowest');
		expect(rule.fixed).toBe(true);
		const raised = { finished: 5, raised: 20, lost: 75, away: true };
		// The player left at a raised level. The next start keeps that level, so it has a lower one.
		expect(play([{ lost: 20 }, raised, { lost: 30, worked: 2030 }])).toEqual([
			'lowest',
			'same',
			'lowest',
		]);
	});

	it('keeps the lowest level when the GPU is lost soon after the governor raised it', () => {
		const rule = new LossRule();
		expect(play([{ lost: 20 }, { finished: 5, raised: 80, lost: 100 }], rule)).toEqual([
			'lowest',
			'lowest',
		]);
		expect(rule.fixed).toBe(true);
	});

	it('forgets the lowest level once the raised one has held', () => {
		const rule = new LossRule();
		expect(play([{ lost: 20 }, { finished: 5, raised: 20, lost: 700 }], rule)).toEqual([
			'lowest',
			'same',
		]);
		expect(rule.fixed).toBe(false);
		expect(rule.lowest).toBe(false);
	});
});
