// The close shots' lens: closed over the whole garden and under the water, open near the bank.
import { expect, test } from 'bun:test';
import { closeAperture, createCloseLens } from './lens';

test('the lens stays closed for wide views, low over the stream and under the water', () => {
	expect(closeAperture(45, 18)).toBe(0);
	expect(closeAperture(8, 1.8)).toBe(0);
	expect(closeAperture(10, -0.2)).toBe(0);
});

test('the lens opens as the camera comes near, with no step', () => {
	let last = 22;
	for (let distance = 15.9; distance > 8; distance -= 0.1) {
		const aperture = closeAperture(distance, 4);
		expect(aperture).toBeLessThanOrEqual(last);
		expect(last / aperture).toBeLessThan(1.1);
		last = aperture;
	}
	expect(last).toBeLessThan(7);
});

test('the lens writes nothing while it stays closed, and turns off once', () => {
	const calls: unknown[] = [];
	const post = { set: (settings: { dof: unknown }) => calls.push(settings.dof === false) };
	const lens = createCloseLens(
		{ post } as unknown as Parameters<typeof createCloseLens>[0],
		[0, 0, 0],
		0,
	);
	lens([0, 18, 45], true);
	expect(calls).toEqual([]);
	lens([0, 4, 7], true);
	lens([0, 4, 7], false);
	lens([0, 4, 7], false);
	expect(calls).toEqual([false, true]);
});
