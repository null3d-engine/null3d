// The settings that the swaying plants read from the wind: the time of a gust that a page sent
// stays exact in the half-float texture, however long the page has run.
import { expect, test } from 'bun:test';
import type { SketchContext } from '@null3d/engine';
import type { Wind } from '@null3d/wind';
import { createSway } from './sway';

/** A number as a half float holds it, for numbers that are not tiny. */
function half(value: number): number {
	const step = 2 ** (Math.floor(Math.log2(Math.abs(value))) - 10);
	return Math.round(value / step) * step;
}

test('the plants get the time of a sent gust to within milliseconds after an hour', () => {
	const updates: Float32Array[] = [];
	const shaders: string[] = [];
	const ctx = {
		textures: { fromData: () => ({ update: (data: Float32Array) => updates.push(data) }) },
		materials: {
			shader(options: { wgsl: string }) {
				shaders.push(options.wgsl);
				return { setUniform() {} };
			},
		},
	} as unknown as SketchContext;
	const air = {
		base: [4, 0, 0.65, 0],
		gust: [3.5, 14, 2, 6],
		swirl: [1.6, 0.06, 0.5, 0],
		sent: [0, 0, 0, -1e9],
		surge: [0, 13, 4.5, 1.2],
	};
	const wind = { field: { texture: { layer: 0 }, size: 128, air } } as unknown as Wind;
	const sway = createSway(ctx, { wind });
	sway.material({ sway: 0.1 });
	sway.update();
	expect(updates).toHaveLength(0);
	air.sent = [10.5, -3.25, 6, 3601.37];
	sway.update();
	const held = updates[0] as Float32Array;
	expect(half(held[15] as number) + half(held[11] as number)).toBeCloseTo(3601.37, 2);
	expect([...held.slice(12, 15)]).toEqual([10.5, -3.25, 6]);
	// The plants' shader adds the two parts again.
	expect(shaders[0]).toContain(
		'textureLoad(airSettings, vec2i(3, 0), 0) + vec4f(0.0, 0.0, 0.0, swirl.w)',
	);
});
