// The file of the real stars holds what its writer packed, and the sky that a visitor knows.
import { expect, test } from 'bun:test';
import { packStars, readStars, type Star } from './stars';

test('a packed star reads back within a step of its place, brightness and color', () => {
	const stars: Star[] = [
		{ rightAscension: 101.287, declination: -16.716, magnitude: -1.46, temperature: 9940 },
		{ rightAscension: 359.999, declination: 89.264, magnitude: 1.98, temperature: 6015 },
		{ rightAscension: 0, declination: -90, magnitude: 6.5, temperature: 2900 },
	];
	const numbers = readStars(packStars(stars).buffer);
	expect(numbers.length).toBe(stars.length * 4);
	stars.forEach((star, k) => {
		const [across, up, magnitude, temperature] = numbers.subarray(k * 4, k * 4 + 4);
		const turned = Math.abs((across as number) - star.rightAscension);
		expect(Math.min(turned, 360 - turned)).toBeLessThan(0.004);
		expect(Math.abs((up as number) - star.declination)).toBeLessThan(0.002);
		expect(Math.abs((magnitude as number) - star.magnitude)).toBeLessThan(0.017);
		expect(Math.abs((temperature as number) / star.temperature - 1)).toBeLessThan(0.02);
	});
});

test('the demos’ file holds the bright stars where they stand', async () => {
	const file = await Bun.file(new URL('./stars.bin', import.meta.url)).arrayBuffer();
	const numbers = readStars(file);
	/** The brightest star within a fifth of a degree of a place. */
	const at = (rightAscension: number, declination: number): number => {
		let found = Number.POSITIVE_INFINITY;
		for (let k = 0; k < numbers.length; k += 4) {
			const across =
				Math.abs((numbers[k] as number) - rightAscension) * Math.cos((declination * Math.PI) / 180);
			const up = Math.abs((numbers[k + 1] as number) - declination);
			if (across < 0.2 && up < 0.2) found = Math.min(found, numbers[k + 2] as number);
		}
		return found;
	};
	// Sirius, Canopus, Vega, Betelgeuse, Polaris and Acrux.
	expect(at(101.29, -16.72)).toBeCloseTo(-1.46, 0);
	expect(at(95.99, -52.7)).toBeCloseTo(-0.7, 0);
	expect(at(279.23, 38.78)).toBeCloseTo(0, 0);
	expect(at(88.79, 7.41)).toBeLessThan(1);
	expect(at(37.95, 89.26)).toBeCloseTo(2, 0);
	expect(at(186.65, -63.1)).toBeLessThan(2);
	// No star outshines Sirius, and a sky has about twenty stars down to magnitude 1.5.
	const magnitudes = numbers.filter((_, k) => k % 4 === 2);
	expect(Math.min(...magnitudes)).toBe(at(101.29, -16.72));
	const bright = magnitudes.filter((magnitude) => magnitude < 1.5).length;
	expect(bright).toBeGreaterThan(15);
	expect(bright).toBeLessThan(25);
});
