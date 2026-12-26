import { describe, expect, it } from 'bun:test';
import { BUILD_WAIT_LIMIT_MS } from '../render/scene-renderer';
import * as Slot from '../shared/slot';
import {
	BounceFollower,
	type BounceFrameFacts,
	BounceVerdict,
	HELD_MEASURE_LIMIT_MS,
	MEASURE_GAP_MS,
	MEASURED_FRAMES,
	NEGLIGIBLE_SHARE,
	NEGLIGIBLE_STATES,
	negligible,
	RESETTLE_MS,
	SETTLE_FRAMES,
} from './bounce-verdict';
import type { HdrLightFacts } from './presets';
import { type ComposedScene, followComposition, SceneComposition } from './scene-composition';

/** The milliseconds of one frame at 60 frames a second. */
const FRAME_MS = 16;

const TEXELS = 160 * 90;
/** The most texels that a negligible measure may count. */
const FLOOR = Math.floor(TEXELS * NEGLIGIBLE_SHARE);

/**
 * A verdict with a clock that moves one frame each time a frame is noted. Each frame draws with
 * the output that the verdict chose before it, unless its facts say otherwise.
 */
class Run {
	readonly verdict = new BounceVerdict();
	now = 0;
	/** The facts of the frames that follow, other than the time and the output. */
	facts: Omit<BounceFrameFacts, 'now' | 'hdr'> = {
		settings: 'high',
		lighting: 'scene',
		scene: 0,
		loaded: true,
	};

	/** Notes `count` frames, and returns what the last one answered. */
	frames(count: number, facts: Partial<BounceFrameFacts> = {}): boolean {
		let measured = false;
		for (let k = 0; k < count; k++) {
			const hdr = this.verdict.drawsHdr;
			measured = this.verdict.frame({ ...this.facts, hdr, ...facts, now: this.now });
			this.now += FRAME_MS;
		}
		return measured;
	}

	/** Notes frames until the verdict opens for a measure that starts again, at most `limit`. */
	untilOpen(facts: Partial<BounceFrameFacts>, limit = framesOf(MEASURE_GAP_MS * 2)): void {
		for (let k = 0; k < limit && !this.verdict.open; k++) this.frames(1, facts);
	}

	/** Takes `count` measures that count `counted` texels each. */
	take(counted: number, count = 1): void {
		for (let k = 0; k < count; k++) this.verdict.take({ counted, texels: TEXELS });
	}
}

/** A run whose scene has settled, so its frames are measured. */
function settled(): Run {
	const run = new Run();
	run.frames(SETTLE_FRAMES);
	return run;
}

/** A run that found the scene's bounce light negligible. */
function foundNegligible(): Run {
	const run = settled();
	run.take(0, MEASURED_FRAMES);
	return run;
}

/** The frames that span `ms` milliseconds. */
function framesOf(ms: number): number {
	return Math.ceil(ms / FRAME_MS);
}

/** A stream of numbers from 0 to 1 that is the same on every run. */
function stream(seed: number): () => number {
	let state = seed;
	return () => {
		state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
		return state / 2 ** 32;
	};
}

/**
 * A page that follows the verdict for `seconds`: each frame takes its facts from `at`, draws with
 * the output that the frame before chose, the GPU counts each measured frame at once, and `shows`
 * says whether the bounce light of a frame's lighting and scene shows. Returns each measure after
 * the first verdict, with the lighting that it started on, the lighting of each verdict after the
 * first, the anti-aliasing switches after it, and the verdict. A measure without a verdict is one
 * that a change ended.
 */
function follow(
	seconds: number,
	at: (now: number) => Pick<BounceFrameFacts, 'lighting' | 'scene'> & { settings?: string },
	shows: (facts: { lighting: string; scene: number }) => boolean = () => false,
) {
	const run = new Run();
	let hdr = true;
	let decided = false;
	let switches = 0;
	const stretches: { from: number; to: number; lighting: string }[] = [];
	const verdicts: string[] = [];
	for (; run.now < seconds * 1000; run.now += FRAME_MS) {
		const facts = { settings: 'high', ...at(run.now), loaded: true, hdr, now: run.now };
		const wasOpen = run.verdict.open;
		if (run.verdict.frame(facts)) {
			run.verdict.take({ counted: shows(facts) ? TEXELS : 0, texels: TEXELS });
			if (decided && !run.verdict.open) verdicts.push(facts.lighting);
		}
		const { open } = run.verdict;
		if (decided && open && !wasOpen)
			stretches.push({ from: run.now, to: Number.POSITIVE_INFINITY, lighting: facts.lighting });
		if (decided && wasOpen && !open) {
			const last = stretches.at(-1);
			if (last) last.to = run.now;
		}
		// The first verdict's own switch, at the start, is not one that the changes caused.
		const first: boolean = !decided && !open;
		decided ||= first;
		if (decided && !first && run.verdict.drawsHdr !== hdr) switches++;
		hdr = run.verdict.drawsHdr;
	}
	return { stretches, verdicts, switches, verdict: run.verdict };
}

/** Checks that each measure starts at least the gap after the one before ended. */
function expectGaps(stretches: { from: number; to: number }[]): void {
	for (let k = 1; k < stretches.length; k++) {
		const [before, after] = [stretches[k - 1], stretches[k]];
		expect((after?.from ?? 0) - (before?.to ?? 0)).toBeGreaterThanOrEqual(MEASURE_GAP_MS);
	}
}

describe('BounceVerdict', () => {
	it('measures only once the scene has kept its lighting, loaded and in HDR, for the settle frames', () => {
		const run = new Run();
		expect(run.frames(SETTLE_FRAMES - 1)).toBe(false);
		expect(run.verdict.state).toBe('waiting');
		expect(run.verdict.drawsHdr).toBe(true);
		expect(run.frames(1)).toBe(true);
		expect(run.verdict.state).toBe('measuring');
	});

	it('finds a bounce light that changes no texel negligible after the measured frames', () => {
		const run = settled();
		for (let k = 0; k < MEASURED_FRAMES; k++) {
			expect(run.verdict.drawsHdr).toBe(true);
			run.take(0);
		}
		expect(run.verdict.state).toBe('negligible');
		expect(run.verdict.drawsHdr).toBe(false);
		expect(run.verdict.open).toBe(false);
		expect(run.frames(1)).toBe(false);
	});

	it('keeps HDR color once one measured frame shows the bounce light, until a change', () => {
		const run = settled();
		run.take(0);
		run.take(FLOOR + 1);
		expect(run.verdict.state).toBe('shows');
		run.take(0, MEASURED_FRAMES);
		expect(run.frames(framesOf(MEASURE_GAP_MS * 2))).toBe(false);
		expect(run.verdict.state).toBe('shows');
		expect(run.verdict.drawsHdr).toBe(true);
	});

	it('measures a scene on HDR color again after a change, there, and can go back to MSAA', () => {
		// The first verdict finds the light negligible; a new light that the 8-bit path's estimate
		// finds showing moves the device to HDR color, and the next change measures it there.
		const run = foundNegligible();
		run.untilOpen({ lighting: 'lamp' });
		expect(run.verdict.drawsHdr).toBe(false);
		expect(run.frames(SETTLE_FRAMES, { lighting: 'lamp' })).toBe(true);
		run.take(FLOOR + 1);
		expect(run.verdict.state).toBe('shows');
		expect(run.verdict.drawsHdr).toBe(true);
		run.untilOpen({ lighting: 'dim lamp' });
		expect(run.verdict.open).toBe(true);
		// The measure waits for frames in HDR color, which keep the exact surface term.
		expect(run.frames(SETTLE_FRAMES * 2, { lighting: 'dim lamp', hdr: false })).toBe(false);
		expect(run.frames(SETTLE_FRAMES - 1, { lighting: 'dim lamp' })).toBe(false);
		expect(run.verdict.drawsHdr).toBe(true);
		expect(run.frames(1, { lighting: 'dim lamp' })).toBe(true);
		run.take(0, MEASURED_FRAMES);
		expect(run.verdict.state).toBe('negligible');
		expect(run.verdict.drawsHdr).toBe(false);
	});

	it('draws the line at the negligible share of the texels read', () => {
		expect(negligible({ counted: FLOOR, texels: TEXELS })).toBe(true);
		expect(negligible({ counted: FLOOR + 1, texels: TEXELS })).toBe(false);
		expect(negligible({ counted: 0, texels: 0 })).toBe(true);
	});

	it('counts nothing for a frame that drew no bounce light', () => {
		const run = settled();
		for (let k = 0; k < MEASURED_FRAMES * 2; k++) run.verdict.take({ counted: 0, texels: 0 });
		expect(run.verdict.state).toBe('measuring');
	});

	it('never moves a borderline scene back and forth', () => {
		// Measures that sit on either side of the line in turn: the first that shows ends it.
		const run = settled();
		const outputs: boolean[] = [];
		for (let k = 0; k < 40; k++) {
			run.frames(1);
			run.take(FLOOR + (k % 2));
			outputs.push(run.verdict.drawsHdr);
		}
		expect(run.verdict.state).toBe('shows');
		expect(outputs.every((hdr) => hdr)).toBe(true);
	});

	it('measures a negligible scene again once its new lighting has held, and the gap has passed', () => {
		const run = foundNegligible();
		const ended = run.now - FRAME_MS;
		const moved = { lighting: 'moved', hdr: false };
		// The new lighting holds after its first second, but the last measure ended less than the
		// gap ago.
		while (run.now < ended + MEASURE_GAP_MS) {
			run.frames(1, moved);
			expect(run.verdict.drawsHdr).toBe(false);
		}
		run.frames(1, moved);
		expect(run.verdict.state).toBe('waiting');
		// The measure runs on the 8-bit path, where the device stays, after the settle frames.
		expect(run.verdict.drawsHdr).toBe(false);
		expect(run.frames(SETTLE_FRAMES - 1, moved)).toBe(false);
		expect(run.frames(1, moved)).toBe(true);
	});

	it('waits for a new lighting state to hold before it measures again', () => {
		const run = foundNegligible();
		run.frames(framesOf(MEASURE_GAP_MS));
		run.frames(framesOf(RESETTLE_MS) - 1, { lighting: 'moved', hdr: false });
		expect(run.verdict.drawsHdr).toBe(false);
		run.frames(2, { lighting: 'moved', hdr: false });
		expect(run.verdict.state).toBe('waiting');
	});

	it('never measures again a negligible scene whose lighting changes all the time', () => {
		const run = foundNegligible();
		for (let k = 0; k < framesOf(MEASURE_GAP_MS * 3); k++) {
			run.frames(1, { lighting: `frame ${k - (k % 30)}`, hdr: false });
			expect(run.verdict.drawsHdr).toBe(false);
		}
	});

	it("measures no frame drawn off the verdict's output, nor while the scene loads", () => {
		expect(new Run().frames(SETTLE_FRAMES * 2, { hdr: false })).toBe(false);
		expect(new Run().frames(SETTLE_FRAMES * 2, { loaded: false })).toBe(false);
		const run = settled();
		expect(run.frames(1, { hdr: false })).toBe(false);
		expect(run.verdict.state).toBe('waiting');
		run.take(0);
		expect(run.frames(SETTLE_FRAMES - 1)).toBe(false);
	});

	it('starts the quiet count over when the lighting changes during the first measure', () => {
		const run = settled();
		run.take(0, MEASURED_FRAMES - 1);
		run.frames(1, { lighting: 'another' });
		expect(run.verdict.state).toBe('waiting');
		run.frames(SETTLE_FRAMES - 1, { lighting: 'another' });
		run.take(0);
		expect(run.verdict.state).toBe('measuring');
	});

	it('ends a measure that starts again at a change, on its output, and waits the gap again', () => {
		const run = foundNegligible();
		run.frames(framesOf(MEASURE_GAP_MS) + 1, { lighting: 'moved', hdr: false });
		expect(run.verdict.state).toBe('waiting');
		run.frames(SETTLE_FRAMES, { lighting: 'moved' });
		expect(run.verdict.state).toBe('measuring');
		const ended = run.now;
		run.frames(1, { lighting: 'moved again' });
		expect(run.verdict.state).toBe('negligible');
		expect(run.verdict.drawsHdr).toBe(false);
		while (run.now < ended + MEASURE_GAP_MS) {
			run.frames(1, { lighting: 'moved again', hdr: false });
			expect(run.verdict.drawsHdr).toBe(false);
		}
		run.frames(1, { lighting: 'moved again', hdr: false });
		expect(run.verdict.state).toBe('waiting');
	});

	it('measures again at once after a step of the settings, with no hold and no gap', () => {
		const run = foundNegligible();
		run.frames(2, { hdr: false });
		run.frames(1, { settings: 'ultra', hdr: false });
		expect(run.verdict.state).toBe('waiting');
		run.frames(SETTLE_FRAMES, { settings: 'ultra' });
		expect(run.verdict.state).toBe('measuring');
		// A step during the measure starts it over at once.
		run.frames(1, { settings: 'medium' });
		expect(run.verdict.state).toBe('waiting');
		run.frames(SETTLE_FRAMES, { settings: 'medium' });
		run.take(0, MEASURED_FRAMES);
		expect(run.verdict.state).toBe('negligible');
		// A step back to settings found negligible measures nothing.
		run.frames(1, { hdr: false });
		expect(run.verdict.state).toBe('negligible');
		// A change of the lighting after the step's measure still holds and waits the gap.
		run.frames(framesOf(RESETTLE_MS) + 1, { lighting: 'moved', hdr: false });
		expect(run.verdict.state).toBe('negligible');
	});

	it('holds a step of the settings to the hold and the gap after another change', () => {
		const run = foundNegligible();
		run.frames(2, { lighting: 'moved', hdr: false });
		run.frames(1, { settings: 'ultra', lighting: 'moved', hdr: false });
		expect(run.verdict.state).toBe('negligible');
		run.frames(framesOf(RESETTLE_MS) + 1, { settings: 'ultra', lighting: 'moved', hdr: false });
		expect(run.verdict.state).toBe('negligible');
		// So does a step on the same frame as a change of the scene.
		const again = foundNegligible();
		again.frames(1, { settings: 'ultra', scene: 1, hdr: false });
		expect(again.verdict.state).toBe('negligible');
	});

	it('holds a step of the settings to the hold and the gap during a load and after it', () => {
		// A step while a model loads.
		const during = foundNegligible();
		during.frames(2, { loaded: false, hdr: false });
		during.frames(1, { settings: 'ultra', loaded: false, hdr: false });
		during.frames(1, { settings: 'ultra', hdr: false });
		expect(during.verdict.state).toBe('negligible');
		during.frames(framesOf(RESETTLE_MS) + 1, { settings: 'ultra', hdr: false });
		expect(during.verdict.state).toBe('negligible');
		// A step on the first frame after the load ends.
		const after = foundNegligible();
		after.frames(2, { loaded: false, hdr: false });
		after.frames(1, { settings: 'ultra', hdr: false });
		expect(after.verdict.state).toBe('negligible');
		after.frames(framesOf(RESETTLE_MS) + 1, { settings: 'ultra', hdr: false });
		expect(after.verdict.state).toBe('negligible');
		// The step measures once the gap since the last measure has passed.
		after.frames(framesOf(MEASURE_GAP_MS), { settings: 'ultra', hdr: false });
		expect(after.verdict.open).toBe(true);
	});

	it('keeps the gap on a page that steps its settings every 2 seconds while new lights come', () => {
		for (const seed of [1, 2, 3, 4, 5]) {
			const next = stream(seed);
			const lights: number[] = [];
			for (let at = 1000 + next() * 4000; at < 120_000; at += 1000 + next() * 4000) lights.push(at);
			const { stretches } = follow(120, (now) => ({
				settings: `setting ${Math.floor(now / 2000) % 3}`,
				lighting: `light ${lights.filter((at) => at <= now).length}`,
				scene: 0,
			}));
			// A measure sooner than the gap after the one before follows a step alone, with the
			// lighting that the measure before ended on.
			for (let k = 1; k < stretches.length; k++) {
				const [before, after] = [stretches[k - 1], stretches[k]];
				if ((after?.from ?? 0) - (before?.to ?? 0) < MEASURE_GAP_MS)
					expect(after?.lighting).toBe(before?.lighting);
			}
			expect(stretches.length).toBeLessThanOrEqual(24);
		}
	});

	it('measures a sun that crosses a quarter of the sky a few times, the gap apart', () => {
		// The core's steps of a light's height: bands of a sixteenth of a turn, centered on 0.
		const band = (degrees: number) => Math.round(degrees / 22.5);
		const { stretches, verdicts } = follow(120, (now) => ({
			lighting: `sun ${band((90 * now) / 120_000)}`,
			scene: 0,
		}));
		expect(verdicts.length).toBe(4);
		expectGaps(stretches);
	});

	it('measures each setting once when the settings step back and forth', () => {
		const { stretches, verdicts } = follow(60, (now) => ({
			settings: Math.floor(now / 3000) % 2 === 0 ? 'high' : 'ultra',
			lighting: 'scene',
			scene: 0,
		}));
		expect(verdicts).toEqual(['scene']);
		expect(stretches.length).toBe(1);
	});

	it('decides a held frame on its one measure, the same on every run', () => {
		for (const counted of [FLOOR, FLOOR + 1]) {
			const answers = [1, 2, 3].map(() => {
				const verdict = new BounceVerdict();
				verdict.decideHeld({ counted, texels: TEXELS });
				return verdict.state;
			});
			expect(new Set(answers).size).toBe(1);
			expect(answers[0]).toBe(counted === FLOOR ? 'negligible' : 'shows');
		}
	});

	it('moves the output at most once after one change of the lighting while the verdict is open', () => {
		let changesWhileOpen = 0;
		for (const shows of [false, true])
			for (let at = 0; at < SETTLE_FRAMES + MEASURED_FRAMES + 4; at++) {
				// The page draws in HDR color while the verdict is open, and each frame draws with the
				// output that the frame before chose. The environment arrives at frame `at`.
				const run = new Run();
				let hdr = true;
				let openAtChange = false;
				let switches = 0;
				for (let frame = 0; frame < framesOf(MEASURE_GAP_MS * 3); frame++) {
					const lighting = frame < at ? 'dark' : 'room';
					if (frame === at) openAtChange = run.verdict.open;
					if (run.frames(1, { lighting, hdr })) run.take(shows && lighting === 'room' ? TEXELS : 0);
					if (frame >= at && run.verdict.drawsHdr !== hdr) switches++;
					hdr = run.verdict.drawsHdr;
				}
				expect(run.verdict.answered).toBe(true);
				if (!openAtChange) continue;
				changesWhileOpen++;
				expect(switches).toBeLessThanOrEqual(1);
				expect(run.verdict.state).toBe(shows ? 'shows' : 'negligible');
			}
		expect(changesWhileOpen).toBeGreaterThanOrEqual(2 * (SETTLE_FRAMES + MEASURED_FRAMES - 1));
	});

	it('moves the output at most once after one change of the lighting after a verdict', () => {
		let cases = 0;
		for (const first of [false, true])
			for (const then of [false, true])
				for (let at = 0; at < MEASURED_FRAMES + SETTLE_FRAMES + 4; at++) {
					// The first verdict, then a new lighting that holds from `at` frames after it.
					const run = settled();
					run.take(first ? TEXELS : 0, first ? 1 : MEASURED_FRAMES);
					run.frames(at);
					let hdr = run.verdict.drawsHdr;
					let switches = 0;
					for (let frame = 0; frame < framesOf(MEASURE_GAP_MS * 3); frame++) {
						if (run.frames(1, { lighting: 'lamp', hdr })) run.take(then ? TEXELS : 0);
						if (run.verdict.drawsHdr !== hdr) switches++;
						hdr = run.verdict.drawsHdr;
					}
					cases++;
					expect(switches).toBeLessThanOrEqual(1);
					expect(switches).toBe(first === then ? 0 : 1);
					expect(run.verdict.state).toBe(then ? 'shows' : 'negligible');
					expect(run.verdict.answered).toBe(true);
				}
		expect(cases).toBe(4 * (MEASURED_FRAMES + SETTLE_FRAMES + 4));
	});

	it('is settled only while it answers for the lighting as it stands', () => {
		const run = new Run();
		expect(run.verdict.answered).toBe(false);
		run.frames(SETTLE_FRAMES);
		run.take(0, MEASURED_FRAMES);
		expect(run.verdict.answered).toBe(true);
		// A new lighting state waits for its hold and the gap, then for its measure, which may draw
		// with FXAA: the verdict is not settled through all of that.
		let frames = 0;
		while (run.verdict.state === 'negligible') {
			run.frames(1, { lighting: 'room', hdr: false });
			expect(run.verdict.answered).toBe(false);
			frames++;
		}
		expect(frames).toBeGreaterThanOrEqual(framesOf(RESETTLE_MS));
		run.frames(SETTLE_FRAMES, { lighting: 'room' });
		expect(run.verdict.answered).toBe(false);
		run.take(0, MEASURED_FRAMES);
		expect<string>(run.verdict.state).toBe('negligible');
		expect(run.verdict.answered).toBe(true);
		// A step back to a state found negligible needs no measure.
		run.frames(1, { lighting: 'scene', hdr: false });
		expect(run.verdict.answered).toBe(true);
		// A change of the scene as a whole forgets the states found negligible.
		run.frames(1, { lighting: 'scene', scene: 1, hdr: false });
		expect(run.verdict.answered).toBe(false);
		// A verdict of light that shows answers until a change, which measures it again.
		const shows = settled();
		shows.take(FLOOR + 1);
		shows.frames(1);
		expect(shows.verdict.answered).toBe(true);
		shows.frames(1, { lighting: 'room', scene: 2 });
		expect(shows.verdict.answered).toBe(false);
	});
});

describe('the verdict under a page whose lighting or view changes', () => {
	/** The lighting of a light that turns on or off at times 0.75 to 5 seconds apart: 45 to 300 frames. */
	function toggled(seed: number): (now: number) => { lighting: string; scene: number } {
		const next = stream(seed);
		const flips: number[] = [];
		for (let at = 3000; at < 300_000; at += 750 + next() * 4250) flips.push(at);
		return (now) => ({
			lighting: flips.filter((at) => at <= now).length % 2 === 0 ? 'off' : 'on',
			scene: 0,
		});
	}

	it('decides each state of a light that toggles every 45 to 300 frames once', () => {
		for (const seed of [1, 2, 3, 4, 5]) {
			const { stretches, verdicts, switches } = follow(120, toggled(seed));
			// The off state was decided first, so only the on state is decided again, once. A measure
			// that the light ends by turning off again decides nothing, and tries again the gap later.
			// Each one runs on the 8-bit path, so the output never moves.
			expect(verdicts).toEqual(['on']);
			expect(stretches.every((s) => s.lighting === 'on')).toBe(true);
			expect(switches).toBe(0);
			expectGaps(stretches);
			// Once both states are known, the light turns on and off with no switch at all.
			const decidedAt = stretches.at(-1)?.to ?? 0;
			expect(decidedAt).toBeLessThan(60_000);
		}
	});

	it('measures a toggled light that shows again after each change, and moves once a verdict', () => {
		for (const seed of [1, 2, 3]) {
			const { stretches, verdicts, switches } = follow(
				120,
				toggled(seed),
				(f) => f.lighting === 'on',
			);
			// The off state was decided first. A verdict that answers the other way from the one
			// before moves the output once; one that answers the same, or a measure that a change
			// ended, moves nothing.
			expect(verdicts).toContain('off');
			const turns = verdicts.filter((lighting, k) => lighting !== (verdicts[k - 1] ?? 'off'));
			expect(switches).toBe(turns.length);
			expectGaps(stretches);
		}
	});

	it('holds the measures of a light made new every 1 to 5 seconds at least the gap apart', () => {
		for (const seed of [1, 2, 3, 4, 5]) {
			const next = stream(seed);
			const lights: number[] = [];
			for (let at = 3000; at < 300_000; at += 1000 + next() * 4000) lights.push(at);
			const seconds = 120;
			const { stretches, switches } = follow(seconds, (now) => ({
				lighting: `light ${lights.filter((at) => at <= now).length}`,
				scene: 0,
			}));
			expectGaps(stretches);
			expect(stretches.length).toBeLessThanOrEqual(Math.ceil((seconds * 1000) / MEASURE_GAP_MS));
			expect(switches).toBeLessThanOrEqual(stretches.length * 2);
		}
	});

	it('never measures for a light that flashes for less than the hold', () => {
		// A muzzle flash: a new light for a tenth of a second, every one and a half seconds.
		const { stretches, switches } = follow(60, (now) => ({
			lighting: now > 3000 && now % 1500 < 100 ? `flash ${Math.floor(now / 1500)}` : 'scene',
			scene: 0,
		}));
		expect(stretches).toEqual([]);
		expect(switches).toBe(0);
	});

	it('holds the measures of a walk whose view changes as a whole every 2 seconds the gap apart', () => {
		const seconds = 120;
		const { stretches, switches } = follow(seconds, (now) => ({
			lighting: 'scene',
			scene: Math.floor(now / 2000),
		}));
		expect(stretches.length).toBeGreaterThan(0);
		expectGaps(stretches);
		expect(stretches.length).toBeLessThanOrEqual(Math.ceil((seconds * 1000) / MEASURE_GAP_MS));
		expect(switches).toBeLessThanOrEqual(stretches.length * 2);
	});

	it('gives the bounce light back to a page that starts on the sky and walks into a lit room', () => {
		// The view changes as a whole at 20 seconds, into a room whose bounce light shows.
		const { stretches, verdict } = follow(
			40,
			(now) => ({ lighting: 'scene', scene: now < 20_000 ? 0 : 1 }),
			(facts) => facts.scene === 1,
		);
		expect(verdict.state).toBe('shows');
		expect(stretches.length).toBe(1);
		expect(stretches[0]?.from).toBeGreaterThanOrEqual(20_000 + RESETTLE_MS);
	});

	it('drops the oldest negligible state past its store, and keeps the rest', () => {
		// A new state every 13 seconds, one past the store, then the second state and the first.
		const step = MEASURE_GAP_MS + 3000;
		const states = NEGLIGIBLE_STATES + 1;
		const lighting = (now: number): string => {
			const k = Math.floor(now / step);
			if (k < states) return `light ${k}`;
			return k === states ? 'light 1' : 'light 0';
		};
		const { stretches } = follow(((states + 2) * step) / 1000, (now) => ({
			lighting: lighting(now),
			scene: 0,
		}));
		expectGaps(stretches);
		// The first state was the scene's own, decided at the start; each later one measured once,
		// and the first, dropped for the last, measured again, while the second stayed known.
		expect(stretches.map((s) => s.lighting)).toEqual([
			...Array.from({ length: states - 1 }, (_, k) => `light ${k + 1}`),
			'light 0',
		]);
	});

	it('never measures for a torch whose flicker crosses a step every few frames', () => {
		const next = stream(7);
		let level = 0;
		let until = 0;
		const { stretches, switches } = follow(60, (now) => {
			if (now >= until) {
				level = 1 - level;
				until = now + FRAME_MS * (5 + Math.floor(next() * 25));
			}
			return { lighting: now < 3000 ? 'scene' : `torch ${level}`, scene: 0 };
		});
		expect(stretches).toEqual([]);
		expect(switches).toBe(0);
	});
});

describe('the change of a scene as a whole', () => {
	/** A composition whose mark holds `count` objects, with the objects. */
	const marked = (count: number): { composition: SceneComposition; items: object[] } => {
		const composition = new SceneComposition();
		const items = Array.from({ length: count }, () => ({}));
		for (const item of items) composition.add(item);
		expect(composition.changedAsWhole()).toBe(false);
		return { composition, items };
	};

	it('never counts one object that comes or goes, even in a scene of one or two', () => {
		for (const count of [0, 1, 2, 10, 1000]) {
			const { composition, items } = marked(count);
			composition.add({});
			expect(composition.changedAsWhole()).toBe(false);
			if (count === 0) continue;
			composition.remove(items[0] as object);
			expect(composition.changedAsWhole()).toBe(false);
		}
	});

	it('counts nothing for shots that come and go, however many', () => {
		const { composition } = marked(20);
		for (let k = 0; k < 10_000; k++) {
			const shot = {};
			const other = {};
			composition.add(shot);
			composition.add(other);
			expect(composition.changedAsWhole()).toBe(false);
			composition.remove(shot);
			composition.remove(other);
		}
		expect(composition.changedAsWhole()).toBe(false);
	});

	it('counts a level that loads in place of the last', () => {
		const { composition, items } = marked(40);
		for (const item of items) composition.remove(item);
		for (let k = 0; k < 30; k++) composition.add({});
		expect(composition.changedAsWhole()).toBe(true);
		// The mark moves to the new level, so the next shot counts nothing.
		composition.add({});
		expect(composition.changedAsWhole()).toBe(false);
	});

	it('draws the line at half of the marked objects gone and at more new objects than marked', () => {
		{
			const { composition, items } = marked(40);
			for (const item of items.slice(0, 20)) composition.remove(item);
			expect(composition.changedAsWhole()).toBe(false);
			composition.remove(items[20] as object);
			expect(composition.changedAsWhole()).toBe(true);
		}
		{
			const { composition } = marked(40);
			for (let k = 0; k < 40; k++) composition.add({});
			expect(composition.changedAsWhole()).toBe(false);
			composition.add({});
			expect(composition.changedAsWhole()).toBe(true);
		}
	});

	it('finds the same changes from a count of the live objects as from one that followed every object', () => {
		/** A scene's slot tables, which reuse a freed slot, with a batch in two slots. */
		type Item = { destroyedFrame: number };
		let seed = 7;
		const random = () => {
			seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
			return seed / 2 ** 32;
		};
		for (let run = 0; run < 200; run++) {
			const objects: (Item | undefined)[] = [];
			const batches: (Item | undefined)[] = [];
			const scene: ComposedScene = {
				lightingObjects: objects,
				lightingBatches: batches,
				watcher: undefined,
			};
			const always = new SceneComposition();
			const live: Item[] = [];
			const add = () => {
				const item: Item = { destroyedFrame: -1 };
				const batch = random() < 0.3;
				const table = batch ? batches : objects;
				const free = table.findIndex((slot) => slot === undefined || slot.destroyedFrame !== -1);
				const at = free >= 0 && random() < 0.5 ? free : table.length;
				table[at] = item;
				if (batch) table[at + 1000] = item;
				live.push(item);
				always.add(item);
				scene.watcher?.add(item);
			};
			const remove = () => {
				const item = live.splice(Math.floor(random() * live.length), 1)[0];
				if (item === undefined) return;
				always.remove(item);
				scene.watcher?.remove(item);
				item.destroyedFrame = 1;
			};
			/** Adds and removes objects at random, a level's worth now and then. */
			const steps = (count: number) => {
				for (let k = 0; k < count; k++) {
					const level = random() < 0.02;
					const many = level ? Math.floor(random() * 60) : 1;
					for (let n = 0; n < many; n++) (random() < 0.55 ? add : remove)();
				}
			};
			steps(Math.floor(random() * 80));
			const followed = followComposition(scene);
			expect(scene.watcher).toBe(followed);
			for (let check = 0; check < 40; check++) {
				expect(followed.changedAsWhole()).toBe(always.changedAsWhole());
				if (random() < 0.2) {
					followed.mark();
					always.mark();
				}
				steps(Math.floor(random() * 20));
			}
		}
	});
});

describe('the follower and the settled signal', () => {
	/** A follower of an empty scene, whose core counts nothing. */
	const follower = (): BounceFollower =>
		new BounceFollower(
			{
				lightingObjects: [],
				lightingBatches: [],
				watcher: undefined,
				lightFacts: 0,
				litLights: [],
				litEnvironment: undefined,
				litBackground: undefined,
				skyLayerKey: 0,
			},
			{
				bounceLightPlaces: () => 0,
				bounceViewChanged: () => 0,
				measureBounce: () => 0,
				takeBounceMeasure: () => 0,
				bounceMeasurePending: () => 0,
				readsLastFrame: () => 0,
				probesWaiting: () => 0,
				lightImagesWaiting: () => 0,
			},
			new Int32Array(256),
			{ callValues: () => [0] },
		);

	/** The facts of a High frame whose bounce light draws. */
	const facts: HdrLightFacts = {
		settings: { bounceRays: 4, subsurfaceSamples: 0 },
		preset: 'high',
		chose: () => false,
		probeGrid: false,
		screenLight: true,
		debugView: false,
		scatters: false,
	};

	it('holds the signal only while it follows the frames with its verdict open', () => {
		const light = follower();
		expect(light.verdict.open).toBe(true);
		// Before any frame, and on a path that stops it in every frame, as where the scene draws no
		// bounce light or its color is HDR already, the open verdict never holds the scene back.
		expect(light.settling).toBe(false);
		light.stop();
		expect(light.settling).toBe(false);
		light.followHeld(false, true);
		expect(light.settling).toBe(true);
		light.stop();
		expect(light.settling).toBe(false);
	});

	it('holds no signal for a scene that has not loaded, which it cannot measure', () => {
		const light = follower();
		// A first run's preset check runs before the scene counts as loaded, so a preset whose
		// bounce light draws leaves it nothing to wait for.
		for (let frame = 0; frame < 100; frame++) {
			light.follow(facts, false, true, frame * FRAME_MS, undefined);
			expect(light.settling).toBe(false);
		}
		light.follow(facts, true, true, 100 * FRAME_MS, undefined);
		expect([light.verdict.open, light.settling]).toEqual([true, true]);
	});
});

describe("the held frames' measure rounds", () => {
	/**
	 * Runs the rounds of a hold whose first two frames are published, against a thread that draws
	 * which takes the next published frame only every few milliseconds, and a core that counts every
	 * fourth recorded frame and whose count lands as soon as the rounds look for it, before the frame
	 * is drawn. The
	 * core keeps two frames' lists, so a frame recorded before the thread that draws has taken the
	 * frame before it rewrites a list that may still be replaying. Returns, for each frame recorded
	 * after the first two, how many frames behind the newest frame taken it was recorded.
	 */
	const run = async (counts: boolean, counted: number): Promise<number[]> => {
		const slots = new Int32Array(256);
		Atomics.store(slots, Slot.BounceCounts, counts ? 1 : 0);
		let recorded = 2;
		let pending = 0;
		const follower = new BounceFollower(
			{
				lightingObjects: [],
				lightingBatches: [],
				watcher: undefined,
				lightFacts: 0,
				litLights: [],
				litEnvironment: undefined,
				litBackground: undefined,
				skyLayerKey: 0,
			},
			{
				bounceLightPlaces: () => 0,
				bounceViewChanged: () => 0,
				measureBounce: () => 0,
				takeBounceMeasure: () => {
					pending = 0;
					return counted + 1;
				},
				bounceMeasurePending: () => pending,
				readsLastFrame: () => 1,
				probesWaiting: () => 0,
				lightImagesWaiting: () => 0,
			},
			slots,
			{ callValues: () => [10_000] },
		);
		const gaps: number[] = [];
		const draw = setInterval(() => {
			const taken = Atomics.load(slots, Slot.FramesTaken);
			if (taken < Atomics.load(slots, Slot.FramesPublished))
				Atomics.store(slots, Slot.FramesTaken, taken + 1);
		}, 6);
		try {
			follower.publishHeld(
				{
					stopped: () => false,
					frame: () => {
						recorded++;
						gaps.push(recorded - Atomics.load(slots, Slot.FramesTaken));
						// Every fourth frame counts, so the first round draws frames until one counts.
						if (recorded % 4 === 0) {
							pending = 1;
							Atomics.add(slots, Slot.BounceMeasure, 1);
						}
						return recorded;
					},
					report: (error) => {
						throw error;
					},
				},
				1,
				1,
				2,
			);
			while (Atomics.load(slots, Slot.HeldRound) !== 0)
				await new Promise((resolve) => setTimeout(resolve, 4));
		} finally {
			clearInterval(draw);
		}
		return gaps;
	};

	it('waits for a frame as long as a capture waits for its pipelines', () => {
		// A frame of the rounds waits for its pipelines before the thread that draws takes it.
		expect(HELD_MEASURE_LIMIT_MS).toBeGreaterThanOrEqual(BUILD_WAIT_LIMIT_MS);
	});

	it('records each frame only once the thread that draws has taken the frame before it', async () => {
		// The test switch's estimate draws the most frames: its warm frames, its count and the
		// held frames recorded again after it. A negligible light records the held frames again.
		for (const [counts, counted] of [
			[true, 5_000],
			[false, 0],
		] as const) {
			const gaps = await run(counts, counted);
			expect(gaps.length).toBeGreaterThan(counts ? 6 : 1);
			expect(gaps.filter((gap) => gap > 1)).toEqual([]);
		}
	});
});
