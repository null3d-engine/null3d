// The room tracer of the tests' light reference: it must split the light by its bounces, keep
// the light of later bounces, and take each wall's color.
import { describe, expect, it } from 'bun:test';
import { COLOURED_ROOM, traceRoom, WHITE_ROOM } from './light-reference.ts';

describe('the room light reference', () => {
	it('gives a white floor under an even sky the albedo times the sky radiance alone with no bounce', () => {
		const dark = { ...WHITE_ROOM, albedos: Array(5).fill([0, 0, 0]) as never };
		const light = traceRoom(dark, 0, 0, 4096, 7);
		expect(light.direct).toEqual([0, 0, 0]);
		const white = {
			...WHITE_ROOM,
			albedos: Array(5).fill([1, 1, 1]) as never,
		};
		// The floor sees the open top, not the whole hemisphere, so direct is below one.
		const open = traceRoom(white, 0, 0, 4096, 7);
		expect(open.direct[0]).toBeGreaterThan(0);
		expect(open.direct[0]).toBeLessThan(1);
	});

	it('finds later bounces beyond the first in the white room', () => {
		const light = traceRoom(WHITE_ROOM, 0, 0, 32_768, 11);
		expect(light.once[0]).toBeGreaterThan(light.twice[0]);
		expect(light.twice[0]).toBeGreaterThan(light.later[0]);
		expect(light.later[0] / light.total[0]).toBeGreaterThan(0.02);
	});

	it('lets the red wall colour the floor redder than the green wall does', () => {
		const red = traceRoom(COLOURED_ROOM, -2.4, 0, 32_768, 5).total;
		const green = traceRoom(COLOURED_ROOM, 2.4, 0, 32_768, 5).total;
		expect(red[0]).toBeGreaterThan(red[1] * 1.15);
		expect(green[1]).toBeGreaterThan(green[0] * 1.15);
	});
});
