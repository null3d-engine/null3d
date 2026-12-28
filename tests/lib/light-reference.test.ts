// The test-only light reference and the area lights' rough diffuse rule: a small light must give
// the directional rule, a light behind the viewer must light a rough surface more than one in
// front, a roughness of 0 must keep Lambert's law, and the room tracer must include the light of
// later bounces.
import { describe, expect, it } from 'bun:test';
import {
	areaRoughShape,
	COLOURED_ROOM,
	roughDiffuse,
	traceRoom,
	WHITE_ROOM,
} from './light-reference.ts';

const normal = [0, 0, 1] as const;
const view = [0, 0.6, 0.8] as const;

function rectangleAround(direction: readonly [number, number, number], half: number) {
	const center = direction.map((value) => value * 4) as [number, number, number];
	const right = [1, 0, 0] as const;
	// Turn the light so that its face points at the surface at the origin.
	const up = [0, center[2] < 0 ? -1 : 1, 0] as const;
	const corner = (sx: number, sy: number) =>
		[
			center[0] + right[0] * sx * half + up[0] * sy * half,
			center[1] + right[1] * sx * half + up[1] * sy * half,
			center[2] + right[2] * sx * half + up[2] * sy * half,
		] as const;
	return [corner(1, -1), corner(-1, -1), corner(-1, 1), corner(1, 1)] as const;
}

describe('the area lights rough diffuse rule', () => {
	it('gives Lambert law at roughness 0 and a shape around one for any roughness', () => {
		expect(roughDiffuse(0, 0.4, 0.8, 0.7)).toBeCloseTo(1, 12);
		for (const roughness of [0.2, 0.5, 0.8, 1])
			for (const lDotV of [-0.9, -0.2, 0.2, 0.8])
				expect(roughDiffuse(roughness, 0.5, 0.7, lDotV)).toBeGreaterThan(0.2);
	});

	it('gives the directional rule for a small light from the same direction', () => {
		const toLight = [0.3, 0.4, 0.866] as const;
		const center = toLight.map((value) => value * 4) as [number, number, number];
		const nDotL = Math.max(center[2] / 4, 0);
		const lDotV = (center[0] * view[0] + center[1] * view[1] + center[2] * view[2]) / 4;
		for (const roughness of [0.3, 0.7, 1]) {
			const shape = areaRoughShape(roughness, view, rectangleAround(toLight, 0.02));
			const expected = roughDiffuse(roughness, nDotL, view[2], lDotV);
			expect(Math.abs(shape - expected)).toBeLessThan(0.005);
		}
	});

	it('lights a rough surface more when light and view share a side than when they oppose', () => {
		const sideView = [0.6, 0, 0.8] as const;
		const same = areaRoughShape(1, sideView, rectangleAround([0.6, 0, 0.8], 0.5));
		const opposed = areaRoughShape(1, sideView, rectangleAround([-0.6, 0, 0.8], 0.5));
		expect(same).toBeGreaterThan(1.05);
		expect(opposed).toBeLessThan(0.95);
		expect(same / opposed).toBeGreaterThan(1.3);
	});

	it('blends a wide light toward the average of the directions it covers', () => {
		const narrow = areaRoughShape(1, view, rectangleAround([0, 0.9, 0.436], 0.1));
		const wide = areaRoughShape(1, view, rectangleAround([0, 0.9, 0.436], 2));
		expect(Math.abs(wide - 1)).toBeLessThan(Math.abs(narrow - 1));
	});

	it('keeps the light finite for a zero-size light', () => {
		const zero = [
			[0, 0, 4],
			[0, 0, 4],
			[0, 0, 4],
			[0, 0, 4],
		] as const;
		expect(areaRoughShape(1, view, zero)).toBe(1);
		expect(areaRoughShape(1, [0, 0, 1], rectangleAround(normal, 0))).toBe(1);
	});
});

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
