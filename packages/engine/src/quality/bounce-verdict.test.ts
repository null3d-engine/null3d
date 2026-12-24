import { describe, expect, it } from 'bun:test';
import {
	type BounceFrameFacts,
	BounceVerdict,
	MEASURED_FRAMES,
	NEGLIGIBLE_SHARE,
	negligible,
	SceneComposition,
	SETTLE_FRAMES,
} from './bounce-verdict';

const SCENE: BounceFrameFacts = { lighting: 'scene', loaded: true, hdr: true };

/** Notes `count` frames with `facts`, and returns what the last one answered. */
function frames(verdict: BounceVerdict, count: number, facts: BounceFrameFacts = SCENE): boolean {
	let measured = false;
	for (let k = 0; k < count; k++) measured = verdict.frame(facts);
	return measured;
}

/** A verdict whose scene has settled, so its frames are measured. */
function settled(facts: BounceFrameFacts = SCENE): BounceVerdict {
	const verdict = new BounceVerdict();
	frames(verdict, SETTLE_FRAMES, facts);
	return verdict;
}

/** A verdict that found the scene's bounce light negligible. */
function foundNegligible(): BounceVerdict {
	const verdict = settled();
	for (let k = 0; k < MEASURED_FRAMES; k++) verdict.take({ counted: 0, texels: TEXELS });
	return verdict;
}

const TEXELS = 160 * 90;
/** The most texels that a negligible measure may count. */
const FLOOR = Math.floor(TEXELS * NEGLIGIBLE_SHARE);

describe('BounceVerdict', () => {
	it('measures only once the scene has kept its lighting, loaded and in HDR, for the settle frames', () => {
		const verdict = new BounceVerdict();
		expect(frames(verdict, SETTLE_FRAMES - 1)).toBe(false);
		expect(verdict.state).toBe('waiting');
		expect(verdict.drawsHdr).toBe(true);
		expect(verdict.frame(SCENE)).toBe(true);
		expect(verdict.state).toBe('measuring');
	});

	it('finds a bounce light that changes no texel negligible after the measured frames', () => {
		const verdict = settled();
		for (let k = 0; k < MEASURED_FRAMES; k++) {
			expect(verdict.drawsHdr).toBe(true);
			verdict.take({ counted: 0, texels: TEXELS });
		}
		expect(verdict.state).toBe('negligible');
		expect(verdict.drawsHdr).toBe(false);
		expect(verdict.open).toBe(false);
		expect(verdict.frame(SCENE)).toBe(false);
	});

	it('keeps HDR color for good once one measured frame shows the bounce light', () => {
		const verdict = settled();
		verdict.take({ counted: 0, texels: TEXELS });
		verdict.take({ counted: FLOOR + 1, texels: TEXELS });
		expect(verdict.state).toBe('shows');
		for (let k = 0; k < MEASURED_FRAMES; k++) verdict.take({ counted: 0, texels: TEXELS });
		expect(frames(verdict, SETTLE_FRAMES * 2, { ...SCENE, lighting: 'another' })).toBe(false);
		expect(verdict.state).toBe('shows');
		expect(verdict.drawsHdr).toBe(true);
	});

	it('draws the line at the negligible share of the texels read', () => {
		expect(negligible({ counted: FLOOR, texels: TEXELS })).toBe(true);
		expect(negligible({ counted: FLOOR + 1, texels: TEXELS })).toBe(false);
		expect(negligible({ counted: 0, texels: 0 })).toBe(true);
	});

	it('counts nothing for a frame that drew no bounce light', () => {
		const verdict = settled();
		for (let k = 0; k < MEASURED_FRAMES * 2; k++) verdict.take({ counted: 0, texels: 0 });
		expect(verdict.state).toBe('measuring');
	});

	it('never moves a borderline scene back and forth', () => {
		// Measures that sit on either side of the line in turn: the first that shows ends it.
		const verdict = settled();
		const outputs: boolean[] = [];
		for (let k = 0; k < 40; k++) {
			verdict.frame(SCENE);
			verdict.take({ counted: FLOOR + (k % 2), texels: TEXELS });
			outputs.push(verdict.drawsHdr);
		}
		expect(verdict.state).toBe('shows');
		expect(outputs.every((hdr) => hdr)).toBe(true);
	});

	it('measures a negligible scene again only once its new lighting settles', () => {
		const verdict = foundNegligible();
		const changed = { ...SCENE, lighting: 'moved', hdr: false };
		expect(frames(verdict, SETTLE_FRAMES - 1, changed)).toBe(false);
		expect(verdict.drawsHdr).toBe(false);
		verdict.frame(changed);
		expect(verdict.state).toBe('waiting');
		expect(verdict.drawsHdr).toBe(true);
		// The switch to HDR color settles before any frame is measured.
		expect(frames(verdict, SETTLE_FRAMES - 1, { ...changed, hdr: true })).toBe(false);
		expect(verdict.frame({ ...changed, hdr: true })).toBe(true);
	});

	it('never measures again a negligible scene whose lighting changes all the time', () => {
		const verdict = foundNegligible();
		for (let k = 0; k < SETTLE_FRAMES * 10; k++) {
			verdict.frame({ ...SCENE, lighting: `frame ${k % 5 === 0 ? k : k - (k % 5)}`, hdr: false });
			expect(verdict.drawsHdr).toBe(false);
		}
	});

	it('measures no frame drawn while the device is not in HDR color, nor while the scene loads', () => {
		const verdict = new BounceVerdict();
		expect(frames(verdict, SETTLE_FRAMES * 2, { ...SCENE, hdr: false })).toBe(false);
		expect(frames(verdict, SETTLE_FRAMES * 2, { ...SCENE, loaded: false })).toBe(false);
		const measuring = settled();
		expect(measuring.frame({ ...SCENE, hdr: false })).toBe(false);
		expect(measuring.state).toBe('waiting');
		measuring.take({ counted: 0, texels: TEXELS });
		expect(frames(measuring, SETTLE_FRAMES - 1)).toBe(false);
	});

	it('starts the quiet count over when the lighting changes during the measure', () => {
		const verdict = settled();
		for (let k = 1; k < MEASURED_FRAMES; k++) verdict.take({ counted: 0, texels: TEXELS });
		verdict.frame({ ...SCENE, lighting: 'another' });
		expect(verdict.state).toBe('waiting');
		frames(verdict, SETTLE_FRAMES, { ...SCENE, lighting: 'another' });
		verdict.take({ counted: 0, texels: TEXELS });
		expect(verdict.state).toBe('measuring');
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
});

describe('the change of a scene as a whole', () => {
	/** A composition whose mark holds `count` objects, with their numbers. */
	const marked = (count: number): { composition: SceneComposition; serials: number[] } => {
		const composition = new SceneComposition();
		const serials = Array.from({ length: count }, () => composition.add());
		expect(composition.changedAsWhole()).toBe(false);
		return { composition, serials };
	};

	it('never counts one object that comes or goes, even in a scene of one or two', () => {
		for (const count of [0, 1, 2, 10, 1000]) {
			const { composition, serials } = marked(count);
			composition.add();
			expect(composition.changedAsWhole()).toBe(false);
			if (count === 0) continue;
			composition.remove(serials[0] as number);
			expect(composition.changedAsWhole()).toBe(false);
		}
	});

	it('counts nothing for shots that come and go, however many', () => {
		const { composition } = marked(20);
		for (let k = 0; k < 10_000; k++) {
			const shot = composition.add();
			const other = composition.add();
			expect(composition.changedAsWhole()).toBe(false);
			composition.remove(shot);
			composition.remove(other);
		}
		expect(composition.changedAsWhole()).toBe(false);
	});

	it('counts a level that loads in place of the last', () => {
		const { composition, serials } = marked(40);
		for (const serial of serials) composition.remove(serial);
		for (let k = 0; k < 30; k++) composition.add();
		expect(composition.changedAsWhole()).toBe(true);
		// The mark moves to the new level, so the next shot counts nothing.
		composition.add();
		expect(composition.changedAsWhole()).toBe(false);
	});

	it('draws the line at half of the marked objects gone and at more new objects than marked', () => {
		{
			const { composition, serials } = marked(40);
			for (const serial of serials.slice(0, 20)) composition.remove(serial);
			expect(composition.changedAsWhole()).toBe(false);
			composition.remove(serials[20] as number);
			expect(composition.changedAsWhole()).toBe(true);
		}
		{
			const { composition } = marked(40);
			for (let k = 0; k < 40; k++) composition.add();
			expect(composition.changedAsWhole()).toBe(false);
			composition.add();
			expect(composition.changedAsWhole()).toBe(true);
		}
	});
});
