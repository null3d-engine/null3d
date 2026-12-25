import { describe, expect, test } from 'bun:test';
import type { Material, SketchContext } from '@null3d/engine';
import { Form, row, shared } from './forms';

const PLAIN = { name: 'plain' } as unknown as Material;
const DRESSED = { name: 'dressed' } as unknown as Material;

/** A context that notes each mesh and each batch that a form asks for. */
function counting() {
	const made = { meshes: 0, batches: [] as { count: number; options: Record<string, unknown> }[] };
	const ctx = {
		geometry: {
			fromArrays: () => {
				made.meshes++;
				return { setLevels() {} };
			},
		},
		scene: {
			createInstances: (_mesh: unknown, count: number, options: Record<string, unknown>) => {
				made.batches.push({ count, options });
				return {
					positions: new Float32Array(count * 3),
					rotations: new Float32Array(count * 4),
					scales: new Float32Array(count * 3),
					colors: new Float32Array(count * 4),
					markDirty() {},
				};
			},
		},
	} as unknown as SketchContext;
	return { ctx, made };
}

describe('a form of the town', () => {
	test('stands its copies at their rows, in its last material', () => {
		const { ctx, made } = counting();
		const form = new Form(() => ({ positions: [] }), 2, { material: PLAIN, castShadows: true });
		row(form, 1, 4, 5, 6, 0, undefined, 2);
		form.setMaterial(DRESSED);
		const batch = form.stand(ctx);
		expect(made.batches).toEqual([
			{ count: 2, options: { material: DRESSED, castShadows: true, colors: true } },
		]);
		expect([...(batch?.positions ?? [])]).toEqual([0, 0, 0, 4, 5, 6]);
		expect([...(batch?.scales ?? [])]).toEqual([1, 1, 1, 2, 2, 2]);
		expect([...(batch?.colors ?? [])]).toEqual(Array(8).fill(1));
	});

	test('makes neither a mesh nor a material once a model replaced it', () => {
		const { ctx, made } = counting();
		let materials = 0;
		const form = new Form(() => ({ positions: [] }), 1, {
			material: () => {
				materials++;
				return PLAIN;
			},
		});
		form.destroy();
		expect(form.stand(ctx)).toBeUndefined();
		expect([made.meshes, made.batches.length, materials]).toEqual([0, 0, 0]);
	});

	test('stands once', () => {
		const { ctx, made } = counting();
		const form = new Form(() => ({ positions: [] }), 1, { material: PLAIN });
		form.stand(ctx);
		form.stand(ctx);
		expect(made.batches.length).toBe(1);
	});
});

test('a shared value is made once, at the first call', () => {
	let made = 0;
	const value = shared(() => ++made);
	expect(made).toBe(0);
	expect([value(), value()]).toEqual([1, 1]);
});
