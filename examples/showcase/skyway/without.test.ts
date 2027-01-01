// The parts that a cost run leaves out: every name that the guides document is read, a word that
// names no part is refused, and the effects that the address leaves out make no particle system.
import { describe, expect, it } from 'bun:test';
import type { Object3D, SketchContext } from '@null3d/engine';
import { planLamps, roadStains, steelMasked } from './city';
import { createAirEffects } from './effects';
import { MIST_VOLUMES, skywayMist } from './sketch';
import type { Blade } from './skyline';
import { PARTS, type Part, partsWithout } from './without';

/** The names that D-575 and the examples guide list. */
const DOCUMENTED: Part[] = [
	'towers',
	'outer',
	'roofs',
	'neon',
	'bridges',
	'ground',
	'lamps',
	'beams',
	'signs',
	'stains',
	'masks',
	'softlamps',
	'mist',
	'traffic',
	'roamers',
	'rain',
	'lit',
	'trails',
	'sparks',
	'shadows',
	'ssr',
];

describe('partsWithout', () => {
	it('reads the parts that the guides document, and none from an address without the word', () => {
		expect([...partsWithout(null)]).toEqual([]);
		expect([...partsWithout('')]).toEqual([]);
		expect([...PARTS]).toEqual(DOCUMENTED);
		expect([...partsWithout(DOCUMENTED.join())]).toEqual(DOCUMENTED);
	});

	it('refuses a word that names no part', () => {
		expect(() => partsWithout('towers,bridge')).toThrow('no part "bridge"');
	});
});

describe('createAirEffects', () => {
	const sign = { x: 0, y: 100, z: 0, height: 10 } as Blade;

	it('makes no system for the trails and sparks that the address leaves out', async () => {
		// A context that would throw on any use: the call must make no particle system at all.
		const unused = {} as SketchContext;
		const nozzles = [{} as Object3D, {} as Object3D];
		const air = await createAirEffects(unused, nozzles, sign, partsWithout('trails,sparks'));
		expect(() => air.update()).not.toThrow();
		expect(() => air.setVisible(false)).not.toThrow();
	});

	it('still builds the trails when only the sparks are left out', async () => {
		// The empty context refuses the system, so a rejected call shows that the trails were kept.
		const empty = {} as SketchContext;
		const nozzles = [{} as Object3D];
		await expect(createAirEffects(empty, nozzles, sign, partsWithout('sparks'))).rejects.toThrow();
	});

	it('hides and shows every system that it made', async () => {
		const shown: boolean[] = [];
		const make = async () =>
			({
				object: {
					setVisible(on: boolean) {
						shown.push(on);
					},
				},
				update() {},
			}) as never;
		const nozzles = [{} as Object3D, {} as Object3D];
		const air = await createAirEffects(
			{} as SketchContext,
			nozzles,
			sign,
			partsWithout(null),
			make as never,
		);
		air.setVisible(false);
		expect(shown).toEqual([false, false, false]);
		shown.length = 0;
		air.setVisible(true);
		expect(shown).toEqual([true, true, true]);
	});
});

describe('the parts that drop out', () => {
	it('drops the local mist, the road stains, the steel masks and the soft lamps', () => {
		expect(skywayMist(partsWithout(null))).toEqual(MIST_VOLUMES);
		expect(MIST_VOLUMES.length).toBe(4);
		expect(skywayMist(partsWithout('mist'))).toEqual([]);
		// The lowest quality tier draws no local mist.
		expect(skywayMist(partsWithout(null), true)).toEqual([]);
		expect(skywayMist(partsWithout(null), false)).toEqual(MIST_VOLUMES);
		const rows = (without: ReadonlySet<Part>) =>
			roadStains(without).reduce((sum, stain) => sum + stain.rows.length, 0);
		expect(rows(partsWithout(null))).toBe(21);
		expect(rows(partsWithout('stains'))).toBe(0);
		expect(steelMasked(partsWithout(null))).toBe(true);
		expect(steelMasked(partsWithout('masks'))).toBe(false);
	});

	it('gives the route street lamps soft shadows, and drops them on request', () => {
		const all = planLamps(partsWithout(null));
		expect(all.heads.length).toBe(162);
		const soft = all.heads.filter((head) => head.soft);
		expect(soft.length).toBe(12);
		for (const head of soft) {
			// On the four streets of the camera's route: x = -525, x = 525, z = -75, z = -525.
			const onRoute =
				Math.abs(head.x + 525) < 20 ||
				Math.abs(head.x - 525) < 20 ||
				Math.abs(head.z + 75) < 20 ||
				Math.abs(head.z + 525) < 20;
			expect(onRoute).toBe(true);
		}
		expect(planLamps(partsWithout('softlamps')).heads.filter((head) => head.soft)).toEqual([]);
		expect(planLamps(partsWithout('shadows')).heads.filter((head) => head.soft)).toEqual([]);
		expect(planLamps(partsWithout('softlamps')).heads.length).toBe(162);
	});
});
