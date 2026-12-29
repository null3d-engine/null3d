import { describe, expect, it } from 'bun:test';
import {
	MEMORY_COST_DROPPED_MESH_LEVELS,
	MEMORY_COST_SHADOWS,
	MEMORY_COST_SHADOWS_WANTED,
	MEMORY_LIMIT_GEOMETRY,
	MEMORY_LIMIT_SHADOWS,
} from '../generated/core';
import { MIB, presetSettings } from '../quality/presets';
import type { Geometry } from '../scene/resources';
import type { Textures } from '../scene/textures';
import type { CoreGlue } from '../shared/core';
import { MemoryLimits } from './memory-limits';

/** The limits over a core whose figures the test sets, with content of set sizes. */
function limits() {
	const costs = new Map<number, number>();
	const sent = new Map<number, number>();
	const glue = {
		setMemoryLimit: (cost: number, kib: number) => {
			sent.set(cost, kib);
			return 0;
		},
		memoryCost: (figure: number) => costs.get(figure) ?? 0,
	} as unknown as CoreGlue;
	const printed: string[] = [];
	const held = { textures: 0, budget: 100 * MIB, pending: 0, geometry: 0 };
	const textures = {
		memory: {
			get bytes() {
				return held.textures;
			},
			get budgetBytes() {
				return held.budget;
			},
		},
		get pendingUploads() {
			return held.pending;
		},
		largest: (count: number) => ['a map', 'a cube', 'a table', 'a mask'].slice(0, count),
	} as unknown as Textures;
	const geometry = {
		get memoryBytes() {
			return held.geometry;
		},
		largest: (count: number) => ['the mesh of "Hull"', 'a mesh'].slice(0, count),
	} as unknown as Geometry;
	const made = new MemoryLimits(glue, (message) => printed.push(message));
	const frames = (count: number) => {
		for (let k = 0; k < count; k++) made.check(textures, geometry);
	};
	return { made, costs, sent, printed, held, frames };
}

describe('MemoryLimits', () => {
	it("gives the core the preset's limits in KiB, and 0 where Ultra has none", () => {
		const { made, sent } = limits();
		const high = presetSettings('high');
		made.apply(high);
		expect(sent.get(MEMORY_LIMIT_GEOMETRY)).toBe(high.geometryMemoryMiB * 1024);
		expect(sent.get(MEMORY_LIMIT_SHADOWS)).toBe(high.shadowMemoryMiB * 1024);
		expect([made.geometryBytes, made.shadowBytes]).toEqual([
			high.geometryMemoryMiB * MIB,
			high.shadowMemoryMiB * MIB,
		]);
		made.apply(presetSettings('ultra'));
		expect([...sent.values()]).toEqual([0, 0]);
		expect([made.geometryBytes, made.shadowBytes]).toEqual([
			Number.POSITIVE_INFINITY,
			Number.POSITIVE_INFINITY,
		]);
	});

	it('hears once of each change of the dropped levels', () => {
		const { made, costs } = limits();
		expect(made.poll()).toBe(false);
		costs.set(MEMORY_COST_DROPPED_MESH_LEVELS, 2);
		expect([made.poll(), made.poll()]).toEqual([true, false]);
		costs.set(MEMORY_COST_DROPPED_MESH_LEVELS, 0);
		expect([made.poll(), made.poll()]).toEqual([true, false]);
	});

	it('warns once that shadow maps shrank, with what they ask for and take', () => {
		const { made, costs, printed, frames } = limits();
		made.apply(presetSettings('high'));
		costs.set(MEMORY_COST_SHADOWS, 32 * MIB);
		costs.set(MEMORY_COST_SHADOWS_WANTED, 32 * MIB);
		frames(3);
		expect(printed).toEqual([]);
		costs.set(MEMORY_COST_SHADOWS_WANTED, 128 * MIB);
		frames(3);
		expect(printed).toHaveLength(1);
		expect(printed[0]).toContain('ask for 128 MiB');
		expect(printed[0]).toContain('take 32 MiB');
		expect(printed[0]).toContain('shadowMemoryMiB');
	});

	it('names the textures and the meshes that stay past their limit, once for each', () => {
		const { made, printed, held, frames } = limits();
		made.apply(presetSettings('low'));
		held.textures = 101 * MIB;
		held.geometry = made.geometryBytes + 1;
		// Uploads on their way may still bring the smaller levels, and a short overrun is not told.
		held.pending = 1;
		frames(59);
		expect(printed).toEqual([]);
		frames(1);
		expect(printed).toHaveLength(1);
		expect(printed[0]).toContain('the mesh of "Hull"; a mesh');
		held.pending = 0;
		frames(200);
		expect(printed).toHaveLength(2);
		expect(printed[1]).toContain('take 101 MiB, past the limit of 100 MiB');
		expect(printed[1]).toContain('a map; a cube; a table.');
	});

	it('waits for the last level to drop before it says that no mesh can drop another', () => {
		const { made, costs, printed, held, frames } = limits();
		made.apply(presetSettings('low'));
		held.geometry = made.geometryBytes + 1;
		for (let levels = 1; levels <= 100; levels++) {
			costs.set(MEMORY_COST_DROPPED_MESH_LEVELS, levels);
			frames(1);
		}
		expect(printed).toEqual([]);
		frames(60);
		expect(printed).toHaveLength(1);
		expect(printed[0]).toContain('meshes and their morph targets take');
	});

	it('says nothing of content at its limit, or without one', () => {
		const { made, printed, held, frames } = limits();
		made.apply(presetSettings('low'));
		held.textures = held.budget;
		held.geometry = made.geometryBytes;
		frames(100);
		made.apply(presetSettings('ultra'));
		held.budget = Number.POSITIVE_INFINITY;
		held.textures = 5000 * MIB;
		held.geometry = 5000 * MIB;
		frames(100);
		expect(printed).toEqual([]);
	});
});
