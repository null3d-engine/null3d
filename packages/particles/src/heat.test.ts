// The heat shimmer's page side: when its effect is in the chain, the values that it sends for a
// camera, and the options that it refuses.
import { describe, expect, it } from 'bun:test';
import type { PerspectiveCamera, SketchContext } from '@null3d/engine';
import { cameraOnBoat } from '../../../tests/pages/lib/camera-on-boat';
import { createHeatShimmer, type HeatShimmerOptions, type HotAir } from './heat';

/** A camera at a place, with a square lens that sits off its axis. */
const camera = {
	fov: 90,
	lensShift: [0.25, -0.5],
	getParent: () => null,
	getPosition: (out: number[]) => Object.assign(out, [1, 2, 3]),
	getRotation: (out: number[]) => Object.assign(out, [0, 1, 0, 0]),
} as unknown as PerspectiveCamera;

/** A context that counts the live effects and keeps the values sent to them. */
function page() {
	const sent: Record<string, unknown> = {};
	const chain = new Set<object>();
	let added = 0;
	const post = {
		addEffect({ uniforms }: { uniforms: Record<string, unknown> }) {
			Object.assign(sent, uniforms);
			const effect = {};
			chain.add(effect);
			added++;
			return effect;
		},
		removeEffect: (effect: object) => chain.delete(effect),
		setEffectUniform(effect: object, name: string, value: readonly number[]) {
			if (!chain.has(effect)) throw new Error('the effect is not in the chain');
			sent[name] = [...value];
		},
	};
	return { ctx: { post } as unknown as SketchContext, sent, chain, added: () => added };
}

const options: HeatShimmerOptions = {
	air: [
		{ position: [10, 0, -40], size: [60, 4, 20] },
		{ position: [0, 5, 0], size: [2, 2, 2], strength: 0.5 },
	],
	start: 20,
};

describe('the heat shimmer', () => {
	it('is in the chain only while its strength is above 0', () => {
		const { ctx, chain, added } = page();
		const shimmer = createHeatShimmer(ctx, camera, options);
		expect(chain.size).toBe(0);
		shimmer.update(0);
		expect(added()).toBe(0);
		shimmer.update();
		shimmer.update(0.5);
		expect([chain.size, added()]).toEqual([1, 1]);
		shimmer.update(0);
		expect(chain.size).toBe(0);
		shimmer.update(1);
		expect([chain.size, added()]).toEqual([1, 2]);
		shimmer.destroy();
		expect(chain.size).toBe(0);
		expect(() => shimmer.update()).toThrow('E2701');
	});

	it('sends each box from the eye, with its own strength times the frame’s', () => {
		const { ctx, sent } = page();
		createHeatShimmer(ctx, camera, options).update(0.5);
		expect(sent.air_a).toEqual([9, 0, -43, 0.5]);
		expect(sent.air_b).toEqual([-1, 4, -3, 0.25]);
		expect(sent.half_a).toEqual([30, 2, 10]);
		expect(sent.start).toBe(20);
		expect(sent.turn).toEqual([0, 1, 0, 0]);
		const [lens, ...shift] = sent.lens as number[];
		expect(lens).toBeCloseTo(1, 6);
		expect(shift).toEqual([0.5, -1]);
		// A box that the scene did not ask for never gets a strength.
		expect(sent.air_c).toBeUndefined();
	});

	it('takes the world place of a camera that a parent carries', () => {
		const { ctx, sent } = page();
		const carried = {
			...camera,
			getParent: () => ({}),
			getWorldPosition: (out: number[]) => Object.assign(out, [101, 2, 3]),
			getWorldQuaternion: (out: number[]) => Object.assign(out, [0, 0, 1, 0]),
		} as unknown as PerspectiveCamera;
		createHeatShimmer(ctx, carried, options).update();
		expect(sent.air_a).toEqual([-91, 0, -43, 1]);
		expect(sent.turn).toEqual([0, 0, 1, 0]);
	});

	it('takes this frame’s place on a boat in the late update, and the frame before’s in the update', () => {
		const { ctx, sent } = page();
		const { camera, sail, frame } = cameraOnBoat();
		const shimmer = createHeatShimmer(ctx, camera, {
			air: [{ position: [0, 0, 0], size: [2, 2, 2] }],
		});
		const update = () => shimmer.update();
		frame({ onUpdate: () => sail(10, 0, 0), onLateUpdate: update });
		expect(sent.air_a).toEqual([-11, -1, -3, 1]);
		frame({ onUpdate: () => sail(20, 0, 0), onLateUpdate: update });
		expect(sent.air_a).toEqual([-21, -1, -3, 1]);
		frame({
			onUpdate: () => {
				sail(30, 0, 0);
				update();
			},
		});
		expect(sent.air_a).toEqual([-21, -1, -3, 1]);
	});

	it('keeps the boxes that it was made with when the scene changes its lists', () => {
		const { ctx, sent } = page();
		const size: [number, number, number] = [2, 2, 2];
		const air: HotAir[] = [{ position: [0, 0, 0], size }];
		const shimmer = createHeatShimmer(ctx, camera, { air });
		size[1] = 10;
		air.push({ position: [5, 5, 5], size });
		shimmer.update();
		expect(sent.air_a).toEqual([-1, -1, -3, 1]);
		expect(sent.half_a).toEqual([1, 1, 1]);
		expect(sent.air_b).toBeUndefined();
	});

	it('stays out of the chain while no box has a strength', () => {
		const { ctx, added } = page();
		const [box] = options.air;
		if (!box) throw new Error('the options hold no box');
		createHeatShimmer(ctx, camera, { air: [{ ...box, strength: 0 }] }).update(1);
		expect(added()).toBe(0);
	});

	it('refuses options that it cannot draw', () => {
		const { ctx } = page();
		const [box] = options.air;
		if (!box) throw new Error('the options hold no box');
		const refused: [string, HeatShimmerOptions][] = [
			['1 to 3 boxes', { air: [] }],
			['1 to 3 boxes', { air: [box, box, box, box] }],
			['position', { air: [{ ...box, position: [0, Number.NaN, 0] }] }],
			['size', { air: [{ ...box, size: [4, 0, 4] }] }],
			['strength', { air: [{ ...box, strength: -1 }] }],
			['start', { air: [box], start: Number.POSITIVE_INFINITY }],
			['ripple', { air: [box], ripple: 0 }],
			// Finite numbers that a 32-bit float turns into infinity and into 0.
			['start', { air: [box], start: 1e39 }],
			['ripple', { air: [box], ripple: 1e-320 }],
		];
		for (const [text, wrong] of refused) {
			expect(() => createHeatShimmer(ctx, camera, wrong)).toThrow('E2700');
			expect(() => createHeatShimmer(ctx, camera, wrong)).toThrow(text);
		}
		expect(() => createHeatShimmer(ctx, camera, options).update(Number.NaN)).toThrow('E2700');
	});
});
