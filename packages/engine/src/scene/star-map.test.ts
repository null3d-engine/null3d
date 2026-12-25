import { describe, expect, test } from 'bun:test';
import { starCells } from './star-map';
import { timeOfDay } from './time-of-day';

type Vec3 = [number, number, number];
const DEGREE = Math.PI / 180;

/** The unit direction of a place in the sky, in degrees. */
const toward = (rightAscension: number, declination: number): Vec3 => {
	const [a, d] = [rightAscension * DEGREE, declination * DEGREE];
	return [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
};

const apart = (a: Vec3, b: Vec3) =>
	Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) / DEGREE;

/** The stars that a map holds, read back as the sky's shader reads them. */
function starsOf(numbers: readonly number[]) {
	const { width, texels } = starCells(numbers);
	const found: { direction: Vec3; magnitude: number; temperature: number }[] = [];
	for (let texel = 0; texel < texels.length / 4; texel++) {
		const [x, y, brightness, warmth] = [...texels.subarray(texel * 4, texel * 4 + 4)].map(
			(value) => value / 255,
		) as [number, number, number, number];
		if (brightness === 0) continue;
		const face = Math.floor(texel / width ** 2);
		const u = (((texel % width) + x) / width) * 2 - 1;
		const v = (((Math.floor(texel / width) % width) + y) / width) * 2 - 1;
		const side = face % 2 === 0 ? 1 : -1;
		const at: Vec3 = face < 2 ? [side, u, v] : face < 4 ? [u, side, v] : [u, v, side];
		const length = Math.hypot(...at);
		found.push({
			direction: at.map((c) => c / length) as Vec3,
			magnitude: brightness * 8.5 - 2,
			temperature: 1e6 / (warmth * 510),
		});
	}
	return found;
}

describe('starCells', () => {
	test('keeps each star in its place, with its brightness and color', () => {
		// Sirius, Canopus, Betelgeuse, Rigel, and a star at each pole of the sky.
		const stars = [
			[101.29, -16.72, -1.46, 9900],
			[95.99, -52.7, -0.74, 7400],
			[88.79, 7.41, 0.42, 3500],
			[78.63, -8.2, 0.13, 12_100],
			[0, 90, 2, 6000],
			[0, -90, 5.4, 6900],
		] as const;
		const found = starsOf(stars.flat());
		expect(found.length).toBe(stars.length);
		for (const [rightAscension, declination, magnitude, temperature] of stars) {
			const wanted = toward(rightAscension, declination);
			const [star] = found.sort((a, b) => apart(a.direction, wanted) - apart(b.direction, wanted));
			expect(apart(star?.direction as Vec3, wanted)).toBeLessThan(0.33);
			expect(star?.magnitude).toBeCloseTo(magnitude, 1);
			expect(Math.abs((star?.temperature ?? 0) / temperature - 1)).toBeLessThan(0.05);
		}
	});

	test('keeps each star clear of the sides of its cell, which a pixel reads alone', () => {
		const { texels } = starCells(
			Array.from({ length: 500 }, (_, k) => [k * 137.5, ((k * 61) % 178) - 89, 4, 6000]).flat(),
		);
		for (let at = 0; at < texels.length; at += 4)
			if (texels[at + 2] !== 0)
				for (const place of [texels[at], texels[at + 1]] as [number, number]) {
					expect(place).toBeGreaterThanOrEqual(63);
					expect(place).toBeLessThanOrEqual(192);
				}
	});

	test('moves a star aside for a brighter one, and adds light where no cell is free', () => {
		const pair = starsOf([80.02, 0.02, 3, 6000, 80.03, 0.02, 1, 6000]);
		expect(pair.map((star) => Math.round(star.magnitude)).sort()).toEqual([1, 3]);
		expect(apart((pair[0] as { direction: Vec3 }).direction, toward(80, 0))).toBeLessThan(1);
		// Ten equal stars in one place fill nine cells, and the tenth doubles one of them.
		const crowd = starsOf(Array.from({ length: 10 }, () => [80.35, 0.35, 3, 6000]).flat());
		expect(crowd.length).toBe(9);
		const light = crowd.reduce((sum, star) => sum + 10 ** (-0.4 * (star.magnitude - 3)), 0);
		expect(light).toBeCloseTo(10, 0);
	});

	test('leaves out what no eye sees, and refuses a list that is no list of stars', () => {
		expect(starCells([0, 0, 1, 6000, 90, 0, 7, 6000]).count).toBe(1);
		expect(() => starCells([])).toThrow('at least one star');
		expect(() => starCells([1, 2, 3])).toThrow('give 4 for each star');
		expect(() => starCells([1, Number.NaN, 3, 6000])).toThrow('NaN at number 1');
		expect(() => starCells([1, 2, 3, 0])).toThrow('color temperature of 0');
	});
});

describe("timeOfDay's turn of the stars", () => {
	/** A place in the sky as the scene has it at an hour. */
	const seen = (hours: number, place: Vec3, options = {}): Vec3 => {
		const [x, y, z, w] = timeOfDay(hours, options).atmosphere.starTurn;
		const [a, b, c] = place;
		const t = [2 * (y * c - z * b), 2 * (z * a - x * c), 2 * (x * b - y * a)] as const;
		return [
			a + w * t[0] + y * t[2] - z * t[1],
			b + w * t[1] + z * t[0] - x * t[2],
			c + w * t[2] + x * t[1] - y * t[0],
		];
	};

	test('keeps the sun at its place among the stars, and the full moon across from it', () => {
		for (const options of [
			{},
			{ heading: 1.1, noonElevation: 0.7, sunRightAscension: 0 },
			{ heading: -2.4, sunRightAscension: 180 },
		])
			for (const hours of [0, 5.3, 12, 18.6, 23.9]) {
				const { sunPosition, moonPosition } = timeOfDay(hours, options).atmosphere;
				const sun = options.sunRightAscension ?? 0;
				expect(apart(seen(hours, toward(sun, 0), options), sunPosition)).toBeLessThan(0.01);
				expect(apart(seen(hours, toward(sun + 180, 0), options), moonPosition)).toBeLessThan(0.01);
			}
	});

	test('turns the sky about a pole that stands still, east to west', () => {
		const pole = seen(1, [0, 0, 1], { heading: 0.8 });
		for (const hours of [4, 13, 22])
			expect(apart(seen(hours, [0, 0, 1], { heading: 0.8 }), pole)).toBeLessThan(0.01);
		// The pole stands as far from the noon sun as from the horizon's far side.
		expect(Math.abs(pole[1])).toBeCloseTo(Math.cos(Math.PI / 3), 5);
		// Stars rise toward the side that the sun rises on, and a mirror image would not.
		const star = toward(200, 0);
		const rising = Array.from({ length: 96 }, (_, k) => k / 4).find(
			(hours) => seen(hours, star)[1] <= 0 && seen(hours + 0.25, star)[1] > 0,
		) as number;
		expect(seen(rising, star)[0]).toBeGreaterThan(0.99);
		const [ahead, behind] = [toward(170, 0), toward(190, 0)];
		expect(seen(rising, ahead)[1]).toBeGreaterThan(seen(rising, behind)[1]);
	});

	test('shows the sky of a latitude: its pole, its rising side and Orion the right way up', () => {
		const ORION = { betelgeuse: toward(88.8, 7.4), rigel: toward(78.6, -8.2) };
		for (const [starLatitude, upright] of [
			[40, true],
			[35, true],
			[-30, false],
		] as const) {
			const options = { starLatitude, sunRightAscension: 90 };
			const north = seen(3, [0, 0, 1], options);
			expect(Math.asin(north[1]) / DEGREE).toBeCloseTo(starLatitude, 4);
			expect(north[2]).toBeLessThan(0);
			// With the sun in Orion, the constellation stands highest at noon, across from the pole.
			const [shoulder, foot] = [
				seen(12, ORION.betelgeuse, options),
				seen(12, ORION.rigel, options),
			];
			expect(shoulder[1] > foot[1]).toBe(upright);
			expect(shoulder[2] > 0).toBe(upright);
			// It rises toward +X in the morning and sets toward -X.
			expect(seen(6.5, ORION.betelgeuse, options)[0]).toBeGreaterThan(0.9);
			expect(seen(17.5, ORION.betelgeuse, options)[0]).toBeLessThan(-0.9);
		}
		// Facing south at a northern latitude, Rigel stands to the right of Betelgeuse: west.
		const options = { starLatitude: 40, sunRightAscension: 90 };
		expect(seen(12, ORION.rigel, options)[0]).toBeLessThan(seen(12, ORION.betelgeuse, options)[0]);
	});
});
