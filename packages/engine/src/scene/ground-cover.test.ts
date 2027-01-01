// The ground that hides reflections' surfaces from the cameras. A scene holds one, so a cover that a
// newer one replaced changes nothing.
import { describe, expect, test } from 'bun:test';
import type { EngineError } from '../errors/engine-error';
import type { CoreGlue } from '../shared/core';
import { withCallValues } from './fake-call-values';
import { CoreMemory } from './memory';
import { Scene } from './scene';

/** A scene on a core that keeps the calls that the ground makes. */
function setup() {
	const memory = new WebAssembly.Memory({ initial: 1 });
	const calls: unknown[][] = [];
	const glue = {
		sceneCapacity: () => 15,
		sceneArrays: (field: number) => field * 256,
		commandRing: (field: number) => [2048, 64, 4096, 4100][field] as number,
		coverStaging: () => 8192,
		setGroundCover(side: number, size: number) {
			calls.push([side, size, ...new Float32Array(memory.buffer, 8192, side * side)]);
			return 0;
		},
		setFog: () => 0,
		setFogVolume: () => 0,
		setFogVolumes: () => 0,
		setDecalLayers: () => 0,
		setGroundCells(...values: unknown[]) {
			calls.push(values);
			return 0;
		},
		clearHeightMap: () => 0,
	};
	const core = new CoreMemory(withCallValues(glue, memory) as unknown as CoreGlue, memory);
	return { calls, scene: new Scene(core, { frame: 1 }, false) };
}

describe('scene.createGroundCover', () => {
	test('gives the core the lowest heights, then how the ground draws', () => {
		const { calls, scene } = setup();
		const cover = scene.createGroundCover({
			size: 100,
			cells: 2,
			lows: new Float32Array([1, 2, 3, 4]),
		});
		cover.show(0.5, [5, 6, 7], 0.01);
		cover.show(2);
		cover.hide();
		cover.destroy();
		cover.show(2);
		cover.destroy();
		expect(calls).toEqual([
			[2, 100, 1, 2, 3, 4],
			[true, 5, 6, 7, 0.5, 0.01],
			[true, 0, 0, 0, 2, 0],
			[false, 0, 0, 0, 0, 0],
			[0, 0],
		]);
	});

	test('ends the cover before it, whose calls then do nothing', () => {
		const { calls, scene } = setup();
		const lows = new Float32Array([1]);
		const first = scene.createGroundCover({ size: 100, cells: 1, lows });
		const second = scene.createGroundCover({ size: 50, cells: 1, lows });
		calls.length = 0;
		first.show(1);
		first.destroy();
		expect(calls).toEqual([]);
		second.show(1);
		expect(calls.length).toBe(1);
	});

	test('goes with the contents of its scene', () => {
		const { calls, scene } = setup();
		scene.createGroundCover({ size: 100, cells: 1, lows: new Float32Array([1]) });
		calls.length = 0;
		scene.destroyContents();
		scene.destroyContents();
		expect(calls).toEqual([[0, 0]]);
	});

	test('refuses a ground that the core does not take', () => {
		const { calls, scene } = setup();
		const lows = new Float32Array(4);
		for (const options of [
			{ size: 0, cells: 2, lows },
			{ size: Number.POSITIVE_INFINITY, cells: 2, lows },
			{ size: 10, cells: 0, lows: new Float32Array(0) },
			{ size: 10, cells: 1.5, lows },
			{ size: 10, cells: 513, lows: new Float32Array(513 * 513) },
			{ size: 10, cells: 3, lows },
		]) {
			let code = '';
			try {
				scene.createGroundCover(options);
			} catch (error) {
				code = (error as EngineError).code;
			}
			expect(code).toBe('E1208');
		}
		expect(calls).toEqual([]);
	});
});
