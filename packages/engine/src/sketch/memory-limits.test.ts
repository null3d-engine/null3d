import { describe, expect, it, spyOn } from 'bun:test';
import {
	MEMORY_COST_DROPPED_MESH_LEVELS,
	MEMORY_COST_GEOMETRY_WANTED,
	MEMORY_COST_PASS_TARGETS,
	MEMORY_COST_SHADOWS,
	MEMORY_COST_SHADOWS_WANTED,
	MEMORY_COST_TEXTURES_WANTED,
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
	/** The figures that cost a walk or a text, in the order that something asked for them. */
	const dear: string[] = [];
	const sent = new Map<number, number>();
	const glue = {
		setMemoryLimit: (cost: number, kib: number) => {
			sent.set(cost, kib);
			return 0;
		},
		memoryCost: (figure: number) => {
			if (figure === MEMORY_COST_TEXTURES_WANTED) dear.push('textures asked');
			if (figure === MEMORY_COST_GEOMETRY_WANTED) dear.push('meshes asked');
			return costs.get(figure) ?? 0;
		},
	} as unknown as CoreGlue;
	const printed: string[] = [];
	const held = { textures: 0, budget: 100 * MIB, dropped: 0, pending: 0, geometry: 0, waiting: 0 };
	const textures = {
		memory: {
			get bytes() {
				return held.textures;
			},
			get budgetBytes() {
				return held.budget;
			},
			get droppedLevels() {
				return held.dropped;
			},
		},
		get pendingUploads() {
			return held.pending;
		},
		largest: (count: number) => {
			dear.push('largest textures');
			return ['a map', 'a cube', 'a table', 'a mask'].slice(0, count);
		},
	} as unknown as Textures;
	const geometry = {
		get memoryBytes() {
			return held.geometry;
		},
		get waitingBytes() {
			return held.waiting;
		},
		largest: (count: number) => {
			dear.push('largest meshes');
			return ['the mesh of "Hull"', 'a mesh'].slice(0, count);
		},
	} as unknown as Geometry;
	const made = new MemoryLimits(glue, (message) => printed.push(message));
	const frames = (count: number) => {
		for (let k = 0; k < count; k++) made.check(textures, geometry);
	};
	return { made, costs, sent, printed, held, frames, dear };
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
		made.apply(presetSettings('medium'));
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

	it('warns once at the first cut of the meshes, with what they ask for and take', () => {
		const { made, costs, printed, held, frames } = limits();
		made.apply(presetSettings('low'));
		held.geometry = 100 * MIB;
		costs.set(MEMORY_COST_GEOMETRY_WANTED, 140 * MIB);
		// The levels still go, so no figure is final.
		for (let levels = 1; levels <= 70; levels++) {
			costs.set(MEMORY_COST_DROPPED_MESH_LEVELS, levels);
			frames(1);
		}
		frames(58);
		expect(printed).toEqual([]);
		frames(200);
		expect(printed).toHaveLength(1);
		expect(printed[0]).toContain('ask for 140 MiB, and the limit is 128 MiB');
		expect(printed[0]).toContain('take 100 MiB');
		expect(printed[0]).toContain('geometryMemoryMiB');
		// More levels go later: the first cut was told.
		costs.set(MEMORY_COST_DROPPED_MESH_LEVELS, 90);
		frames(200);
		expect(printed).toHaveLength(1);
		// Content that cannot shrink is another matter, and a short overrun is none.
		held.geometry = made.geometryBytes + 1;
		frames(59);
		expect(printed).toHaveLength(1);
		frames(200);
		expect(printed).toHaveLength(2);
		expect(printed[1]).toContain('no mesh can drop another level');
	});

	it('warns once of a finer stage of a model that waits for room, though no mesh lacks a level', () => {
		const { made, costs, printed, held, frames } = limits();
		made.apply(presetSettings('low'));
		held.geometry = 123 * MIB;
		costs.set(MEMORY_COST_GEOMETRY_WANTED, 123 * MIB);
		frames(100);
		expect(printed).toEqual([]);
		held.waiting = 10 * MIB;
		frames(200);
		expect(printed).toHaveLength(1);
		expect(printed[0]).toContain('ask for 133 MiB, and the limit is 128 MiB');
	});

	it('counts the targets of render passes beside the textures, and says that they stay whole', () => {
		const { made, costs, printed, held, frames } = limits();
		made.apply(presetSettings('low'));
		held.textures = 70 * MIB;
		costs.set(MEMORY_COST_PASS_TARGETS, 30 * MIB);
		frames(200);
		expect(printed).toEqual([]);
		costs.set(MEMORY_COST_PASS_TARGETS, 32 * MIB);
		frames(59);
		expect(printed).toEqual([]);
		frames(200);
		expect(printed).toHaveLength(1);
		expect(printed[0]).toContain(
			'the textures take 70 MiB and the targets of render passes 32 MiB',
		);
		expect(printed[0]).toContain('together 102 MiB, past the limit of 100 MiB');
	});

	it('still names the levels that the textures lost where the targets pass the limit too', () => {
		const { made, costs, printed, held, frames } = limits();
		made.apply(presetSettings('low'));
		held.textures = 90 * MIB;
		held.dropped = 12;
		costs.set(MEMORY_COST_TEXTURES_WANTED, 260 * MIB);
		costs.set(MEMORY_COST_PASS_TARGETS, 32 * MIB);
		frames(300);
		expect(printed).toHaveLength(2);
		expect(printed[0]).toContain('without 12 of their largest mip levels');
		expect(printed[1]).toContain('the targets of render passes 32 MiB');
	});

	it('warns once at the first cut of the textures, after their uploads', () => {
		const { made, costs, printed, held, frames } = limits();
		made.apply(presetSettings('low'));
		held.textures = 90 * MIB;
		held.dropped = 12;
		costs.set(MEMORY_COST_TEXTURES_WANTED, 260 * MIB);
		held.pending = 1;
		frames(200);
		expect(printed).toEqual([]);
		held.pending = 0;
		frames(59);
		expect(printed).toEqual([]);
		frames(200);
		expect(printed).toHaveLength(1);
		expect(printed[0]).toContain('ask for 260 MiB, and the limit is 100 MiB');
		expect(printed[0]).toContain('without 12 of their largest mip levels and take 90 MiB');
		expect(printed[0]).toContain('textureMemoryMiB');
	});

	it('says nothing of levels that come back after a change to a preset without limits', () => {
		const { made, costs, printed, held, frames } = limits();
		made.apply(presetSettings('ultra'));
		held.budget = Number.POSITIVE_INFINITY;
		held.dropped = 12;
		costs.set(MEMORY_COST_DROPPED_MESH_LEVELS, 5);
		frames(700);
		expect(printed).toEqual([]);
	});

	it('warns of a cut in a scene that never settles, once 600 frames drew with it', () => {
		const { made, costs, printed, held, frames } = limits();
		made.apply(presetSettings('low'));
		held.textures = 90 * MIB;
		held.pending = 1;
		held.geometry = 100 * MIB;
		costs.set(MEMORY_COST_TEXTURES_WANTED, 260 * MIB);
		costs.set(MEMORY_COST_GEOMETRY_WANTED, 140 * MIB);
		for (let frame = 1; frame < 600; frame++) {
			held.dropped = 1 + (frame % 2);
			costs.set(MEMORY_COST_DROPPED_MESH_LEVELS, 1 + (frame % 2));
			frames(1);
		}
		expect(printed).toEqual([]);
		frames(1);
		expect(printed).toHaveLength(2);
	});

	it('speaks of a cut only while the content asks for more than the limit', () => {
		const { made, costs, printed, held, frames, dear } = limits();
		made.apply(presetSettings('low'));
		// Levels that went for content which left since, and shadow maps of a lighter preset's frame.
		held.textures = 97 * MIB;
		held.dropped = 2;
		costs.set(MEMORY_COST_TEXTURES_WANTED, held.budget);
		held.geometry = made.geometryBytes - MIB;
		costs.set(MEMORY_COST_DROPPED_MESH_LEVELS, 1);
		costs.set(MEMORY_COST_GEOMETRY_WANTED, made.geometryBytes);
		costs.set(MEMORY_COST_SHADOWS, MIB);
		costs.set(MEMORY_COST_SHADOWS_WANTED, made.shadowBytes);
		frames(600);
		expect(printed).toEqual([]);
		// The sums that found so cost a walk, so each question waits for 60 frames.
		expect(dear.filter((name) => name === 'textures asked')).toHaveLength(10);
		expect(dear.filter((name) => name === 'meshes asked')).toHaveLength(10);
		costs.set(MEMORY_COST_TEXTURES_WANTED, held.budget + 1);
		costs.set(MEMORY_COST_GEOMETRY_WANTED, made.geometryBytes + 1);
		costs.set(MEMORY_COST_SHADOWS_WANTED, made.shadowBytes + 1);
		frames(60);
		expect(printed).toHaveLength(3);
		// The text never gives the limit itself as what the content asks for.
		for (const text of printed) {
			const [, asked, limit] =
				/ask for ([\d.]+) MiB,.* limit (?:of|is) ([\d.]+) MiB/.exec(text) ?? [];
			expect(Number(asked)).toBeGreaterThan(Number(limit));
		}
	});

	it('reads only its few figures in the frames before and after a warning', () => {
		const { made, costs, printed, held, frames, dear } = limits();
		made.apply(presetSettings('low'));
		held.textures = 90 * MIB;
		held.dropped = 12;
		costs.set(MEMORY_COST_TEXTURES_WANTED, 260 * MIB);
		held.geometry = 100 * MIB;
		costs.set(MEMORY_COST_DROPPED_MESH_LEVELS, 3);
		costs.set(MEMORY_COST_GEOMETRY_WANTED, 140 * MIB);
		frames(59);
		expect(dear).toEqual([]);
		const texts = spyOn(Number.prototype, 'toLocaleString');
		try {
			frames(1);
			expect(printed).toHaveLength(2);
			expect(dear).toEqual(['textures asked', 'meshes asked']);
			const built = texts.mock.calls.length;
			expect(built).toBeGreaterThan(0);
			frames(700);
			expect(dear).toHaveLength(2);
			expect(texts.mock.calls).toHaveLength(built);
			// Content that cannot shrink then builds its own text once.
			held.textures = held.budget + 1;
			held.geometry = made.geometryBytes + 1;
			frames(60);
			expect(printed).toHaveLength(4);
			expect(dear.slice(2)).toEqual(['largest textures', 'largest meshes']);
			const after = texts.mock.calls.length;
			frames(700);
			expect(dear).toHaveLength(4);
			expect(texts.mock.calls).toHaveLength(after);
		} finally {
			texts.mockRestore();
		}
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
