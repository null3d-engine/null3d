// The climbing and spilling plants take their places from the house plan: a climber roots at a
// front wall beside the door, and a wide yard plant is a group of true-sized ones.
import { describe, expect, it } from 'bun:test';
import { HOUSE_KINDS } from './kit';
import { DOORS } from './objects';
import { vinePlaces } from './vines';

// Many copies of every kind, since a house's place decides whether it has a climber.
const lots = HOUSE_KINDS.flatMap((_, kind) =>
	Array.from({ length: 40 }, (_, k) => ({ x: k * 60, y: 0, z: kind * 100, yaw: 0, kind })),
);
const flat = () => 0;
const CLIMBERS = ['wall-a', 'wall-b', 'eaves-a', 'eaves-b'] as const;

describe('the climbers of the houses', () => {
	const { forms, petals } = vinePlaces(lots, [], flat);
	const climbers = CLIMBERS.flatMap((form) => forms[form]);

	it('grow on some houses and drop petals at every root', () => {
		expect(climbers.length).toBeGreaterThan(20);
		expect(climbers.length).toBeLessThan(lots.length);
		expect(petals.length).toBe(climbers.length);
	});

	it('stand against a wall of their house and leave its door free', () => {
		for (const { x, z } of climbers) {
			const kind = Math.round(z / 100);
			const [across, forward] = [x - Math.round(x / 60) * 60, z - kind * 100];
			const onWall = (HOUSE_KINDS[kind]?.blocks ?? []).some(
				([x0, , x1, z1]) => across > x0 && across < x1 && Math.abs(forward - z1) < 0.3,
			);
			expect(onWall).toBe(true);
			const [door, front] = DOORS[kind] ?? [0, 4];
			if (Math.abs(forward - front) < 0.5) expect(Math.abs(across - door)).toBeGreaterThan(0.8);
		}
	});

	it('do not grow where the ground lies far below the floor', () => {
		const high = vinePlaces(lots, [], () => -4);
		expect(CLIMBERS.flatMap((form) => high.forms[form])).toEqual([]);
		expect(high.petals).toEqual([]);
	});
});

describe('the plants of the yards', () => {
	it('turn a wide plant into three and keep a small one alone', () => {
		const count = (scale: number) => {
			const { forms } = vinePlaces([], [{ x: 3, y: 0, z: 5, scale }], flat);
			return forms.bush.length + forms.shrub.length;
		};
		expect(count(0.8)).toBe(1);
		expect(count(2)).toBe(3);
	});
});
