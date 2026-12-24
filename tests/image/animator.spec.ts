// The animator in a running engine, in each thread mode: clips play, fade and finish on the job
// workers (or inline without them), and the sketch's handlers hear each clip's events in order.
// The sketch's characters and their timeline are in `pages/sketches/animator-sketch.ts`.
import { expect, test } from '@playwright/test';
import { ENGINE_MODES } from '../lib/engine-checks.ts';
import { pageResult } from '../lib/page-result.ts';
import type { AnimatorReport, HeardEvent } from '../pages/lib/animator-report.ts';

/** The sketch time at which the hero starts its cross-fade to the run, and how long it takes. */
const CROSS_FADE_AT = 1.2;
const CROSS_FADE = 0.3;

for (const mode of ENGINE_MODES)
	test(`the animator plays, fades and reports events, ${mode.name}`, async ({ page }) => {
		await page.goto(`animator.html?${mode.query}`);
		const result = await pageResult<AnimatorReport & { error?: string }>(page, 60_000);
		expect(result.error).toBeUndefined();
		expect(result.clips).toEqual(['walk', 'run']);
		expect(result.errors).toEqual({
			unknownClip: 'E1218',
			badLayer: 'E1218',
			noClips: 'E1218',
			weightOfIdleClip: 'E1218',
			emptyBlend: 'E1218',
			unknownJoint: 'E1218',
			brokenChain: 'E1218',
			lookWithoutChain: 'E1218',
			afterDestroy: 'E1101',
		});

		// The soldier walks and turns in every frame, and its look-at keeps the last joint of its
		// chain on the target: the job workers aim from the soldier's place in the same frame. Its
		// twin, which walks without aiming, faces elsewhere.
		// CI's software renderer draws about twenty frames in the window this page holds open, so
		// the floor is ten: the aim error and the turn below are what the count has to make
		// meaningful, and they are checked on whatever frames arrive.
		expect(result.aimFrames).toBeGreaterThan(10);
		expect(result.aimError).toBeLessThan(0.005);
		expect(result.aimTurn).toBeGreaterThan(0.1);
		const of = (who: string) => result.heard.filter((e) => e.who === who);
		const names = (events: HeardEvent[]) => events.map((e) => `${e.name} ${e.clip} ${e.layer}`);

		// The guard's run plays once: it finishes once and never loops.
		expect(names(of('guard'))).toEqual(['finished run 0']);

		// The hero's footsteps alternate, a loop of the walk comes between them, and they stop once
		// the walk has faded out. The run then loops.
		const hero = of('hero');
		const steps = hero.filter((e) => e.name === 'left' || e.name === 'right');
		expect(steps.length).toBeGreaterThanOrEqual(2);
		steps.forEach((e, k) => {
			expect(e.name).toBe(k % 2 === 0 ? 'left' : 'right');
			expect(e.time).toBeLessThanOrEqual(CROSS_FADE_AT + CROSS_FADE + 0.1);
		});
		expect(names(hero)).toContain('loop walk 0');
		expect(names(hero)).toContain('loop run 0');

		// The dancer's walk and its additive run on layer 1 both loop at twice the speed, and its
		// handlers hear nothing after it is destroyed.
		const dancer = of('dancer');
		expect(names(dancer)).toContain('loop walk 0');
		expect(names(dancer)).toContain('loop run 1');
		expect(dancer.every((e) => e.time <= result.destroyedAt)).toBe(true);

		// The pair's walk starts halfway through: its first footstep is the right one, a quarter of
		// a second in, as the hero's left one is. So both are heard in the same frame, however long a
		// slow machine's frames take. Its run plays beside it, at the weight the sketch moves, and
		// loops too.
		const pair = of('pair');
		const first = pair.find((e) => e.name === 'left' || e.name === 'right');
		expect(first?.name).toBe('right');
		expect(first?.time).toBe(steps[0]?.time);
		expect(names(pair)).toContain('loop run 0');

		// The strider's walk and run share one phase, so they loop in the same frames, though the
		// run is shorter than the walk.
		const loops = (clip: string) =>
			of('strider')
				.filter((e) => e.name === 'loop' && e.clip === clip)
				.map((e) => e.time);
		expect(loops('walk').length).toBeGreaterThanOrEqual(1);
		expect(loops('run')).toEqual(loops('walk'));
	});

// The same page with `?transition=inertial`: the hero switches from its walk to its run with an
// inertial transition, which samples only the run while the pose eases in.
for (const mode of ENGINE_MODES)
	test(`the animator switches a layer with an inertial transition, ${mode.name}`, async ({
		page,
	}) => {
		await page.goto(`animator.html?transition=inertial&${mode.query}`);
		const result = await pageResult<AnimatorReport & { error?: string }>(page, 60_000);
		expect(result.error).toBeUndefined();
		const hero = result.heard.filter((e) => e.who === 'hero');
		const names = hero.map((e) => `${e.name} ${e.clip} ${e.layer}`);
		// The run takes over and loops; the walk's footsteps stop once the transition reaches it.
		expect(names).toContain('loop run 0');
		const steps = hero.filter((e) => e.name === 'left' || e.name === 'right');
		expect(steps.every((e) => e.time <= CROSS_FADE_AT + CROSS_FADE + 0.1)).toBe(true);
	});
