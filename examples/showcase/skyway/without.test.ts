// The parts that a cost run leaves out: every name that the guides document is read, a word that
// names no part is refused, and the effects that the address leaves out make no particle system.
import { describe, expect, it } from 'bun:test';
import type { Object3D, SketchContext } from '@null3d/engine';
import { createAirEffects } from './effects';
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
	});

	it('still builds the trails when only the sparks are left out', async () => {
		// The empty context refuses the system, so a rejected call shows that the trails were kept.
		const empty = {} as SketchContext;
		const nozzles = [{} as Object3D];
		await expect(createAirEffects(empty, nozzles, sign, partsWithout('sparks'))).rejects.toThrow();
	});
});
