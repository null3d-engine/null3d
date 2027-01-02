import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GroundCoverOptions, SketchContext, Texture } from '@null3d/engine';
import ts from 'typescript';
import { Blocks } from './blocks';
import { chunkShape } from './chunk';
import { createHeightfield } from './heightfield';
import { packBytes } from './maps-material';
import type { TerrainLayer } from './material';
import { ReferenceTerrainBuilder } from './reference-builder';
import { Terrain, type TerrainOptions } from './terrain';
import {
	type TerrainBuilderListener,
	type TerrainBuilderOptions,
	WasmTerrainBuilder,
} from './terrain-builder';
import type { TerrainBuildAnswer, TerrainSelectAnswer } from './terrain-task';

/** A block's mesh as the fake geometry keeps it: the ground it holds, and its life. */
interface FakeMesh {
	side: number;
	destroyed: boolean;
	/** The four-number vertex record that the mesh was made with. */
	targets?: Float32Array;
	destroy(): void;
	updateVertices(name: string, values: Float32Array): void;
}

/** A block's object as the fake scene keeps it: its mesh, whether it draws, and its life. */
interface FakeBlock {
	mesh: FakeMesh;
	visible: boolean;
	destroyed: boolean;
	meshDestroyed: boolean;
	/** The vertices the block's mesh was made with, which its bounds must hold. */
	positions: Float32Array;
	/** The sphere the object was given, and how many times it was given one. */
	bounds: { center: readonly [number, number, number]; radius: number } | undefined;
	boundsCalls: number;
}

/**
 * The side of a block, read from the vertices just written into its mesh: a block's grid starts at
 * its own low corner, so the largest x is the block's side.
 */
function sideOf(positions: Float32Array): number {
	let side = 0;
	for (let i = 0; i < positions.length; i += 3) side = Math.max(side, positions[i] as number);
	return side;
}

/** A sketch context with just what a terrain calls, which logs every block it makes. */
function fakeContext() {
	const blocks: FakeBlock[] = [];
	const selections: { selection: [number, number] }[] = [];
	/** Each colour that a material was given, which a scene's night tint writes. */
	const tints: (readonly [number, number, number])[] = [];
	/** The uniforms that each material was made with. */
	const uniforms: Record<string, unknown>[] = [];
	/** The objects that only cast shadows: the wall under the border. */
	const walls: { visible: boolean; destroyed: boolean; casts: boolean }[] = [];
	const wallMaterial = { destroy: () => {} };
	/** Each height map that the ground gave the scene, or null when it cleared it. */
	const heightMaps: unknown[] = [];
	let currentMap: unknown = null;
	/** Each write of a mapped ground's own values, which a change of preset makes. */
	const grounds: number[][] = [];
	/** Whether each material draws and casts both sides of its faces. */
	const bothSides: (boolean | undefined)[] = [];
	/** Every texture that the ground made, with its texels, and whether it still lives. */
	const textures: { data: Uint8Array; width: number; destroyed: boolean }[] = [];
	const texture = (source: { data: Uint8Array; width: number }) => {
		const made = {
			...source,
			destroyed: false,
			destroy: () => {
				made.destroyed = true;
			},
		};
		textures.push(made);
		return made as unknown as Texture;
	};
	const quality = { preset: 'high', settings: { lodThreshold: 1, maxRenderScale: 1 } };
	/** What the ground told the engine about the water that it hides, in order. */
	const covers: unknown[][] = [];
	const context = {
		textures: { fromData: texture },
		materials: {
			unlit: () => wallMaterial,
			shader: (options: {
				uniforms: Record<string, unknown>;
				doubleSided?: boolean;
				shadowSide?: string;
			}) => {
				uniforms.push(options.uniforms);
				bothSides.push(options.doubleSided && options.shadowSide === 'both');
				return {
					destroy: () => {},
					set: (values: {
						selection?: [number, number];
						color?: readonly [number, number, number];
						ground?: readonly number[];
					}) => {
						if (values.ground) grounds.push([...values.ground]);
						if (values.selection)
							selections.push({ selection: [values.selection[0], values.selection[1]] });
						if (values.color) tints.push(values.color);
					},
				};
			},
		},
		// The ground picks blocks from the drawing buffer's height and the preset's detail.
		engine: { viewport: { width: 1920, height: 1080, pixelRatio: 1 } },
		quality,
		geometry: {
			// The ground writes a block's vertices into whichever mesh it holds, so the mesh's side
			// follows the ground it now carries.
			fromArrays: (arrays: {
				positions: Float32Array;
				normals?: Float32Array;
				computeNormals?: boolean;
				targets?: Float32Array;
			}) => {
				// The engine refuses a mesh without normals.
				if (!arrays.normals && !arrays.computeNormals) throw new Error('no normals');
				const kept = arrays.positions.slice();
				const mesh: FakeMesh = {
					side: sideOf(arrays.positions),
					destroyed: false,
					destroy() {
						this.destroyed = true;
					},
					updateVertices(name: string, values: Float32Array) {
						if (name === 'positions') this.side = sideOf(values);
						if (name === 'targets') this.targets = values.slice();
					},
				};
				if (arrays.targets) mesh.targets = arrays.targets.slice();
				(mesh as FakeMesh & { positions: Float32Array }).positions = kept;
				return mesh;
			},
		},
		scene: {
			setHeightMap: (options: unknown) => {
				currentMap = options;
				heightMaps.push(options);
			},
			clearHeightMapIf: (options: unknown) => {
				if (currentMap !== options) return;
				currentMap = null;
				heightMaps.push(null);
			},
			createGroundCover: ({ size, cells, lows }: GroundCoverOptions) => {
				covers.push(['cover', size, cells, ...lows]);
				return {
					show: (finest: number, eye: Float64Array, perMeter: number) =>
						covers.push(['cells', eye[0], eye[1], eye[2], finest, perMeter]),
					hide: () => covers.push(['none']),
					destroy: () => covers.push(['clear']),
				};
			},
			createMesh: ({
				mesh,
				material,
				castShadows,
			}: {
				mesh: FakeMesh & { positions?: Float32Array };
				material: unknown;
				castShadows?: boolean;
			}) => {
				if (material === wallMaterial) {
					const wall = { visible: true, destroyed: false, casts: castShadows === true };
					walls.push(wall);
					return {
						setVisible: (visible: boolean) => {
							wall.visible = visible;
						},
						destroy: () => {
							wall.destroyed = true;
						},
					};
				}
				const block: FakeBlock = {
					mesh,
					visible: true,
					destroyed: false,
					meshDestroyed: false,
					positions: mesh.positions ?? new Float32Array(0),
					bounds: undefined,
					boundsCalls: 0,
				};
				blocks.push(block);
				return {
					setVisible: (visible: boolean) => {
						block.visible = visible;
					},
					setPosition: () => {},
					setBounds: (center: readonly [number, number, number], radius: number) => {
						block.bounds = { center: [center[0], center[1], center[2]], radius };
						block.boundsCalls++;
					},
					destroy: () => {
						block.destroyed = true;
						block.meshDestroyed = mesh.destroyed;
					},
				};
			},
		},
	} as unknown as SketchContext;
	const visible = () => blocks.filter((b) => b.visible && !b.destroyed);
	const area = () => visible().reduce((sum, b) => sum + b.mesh.side * b.mesh.side, 0);
	return {
		context,
		heightMaps,
		blocks,
		walls,
		selections,
		tints,
		uniforms,
		grounds,
		quality,
		bothSides,
		textures,
		covers,
		visible,
		area,
	};
}

const SIZE = 1024;
const layer = { map: {} as Texture };

function terrain(options: Partial<TerrainOptions> = {}, fake = fakeContext()) {
	const ground = new Terrain(
		fake.context,
		{
			size: SIZE,
			height: () => 0,
			resolution: 8,
			splatResolution: 2,
			chunkQuads: 16,
			layers: [layer],
			maxLevel: 5,
			...options,
		},
		(builder, listener) => new ReferenceTerrainBuilder(builder, listener),
	);
	return { ...fake, ground };
}

/** Moves the camera to a place and lets the selection that it asks for finish. */
async function settle(t: ReturnType<typeof terrain>, x: number, z: number, y = 0): Promise<void> {
	t.ground.update([x, y, z]);
	await t.ground.settled();
}

describe('the water that the ground hides', () => {
	test('the engine gets the lowest height of each cell before anything draws', () => {
		const t = terrain({ size: 8, resolution: 3, height: (x, z) => x + 10 * z });
		expect(t.covers).toEqual([['cover', 8, 2, -44, -40, -4, 0]]);
	});

	test('the ground says how it draws once its blocks draw, and not while it is hidden', async () => {
		const t = terrain({ blocksPerUpdate: 1 });
		t.covers.length = 0;
		t.ground.setVisible(true);
		expect(t.covers).toEqual([['none']]);
		t.ground.update([10, 5, 20]);
		expect(t.covers.length).toBe(1);
		await t.ground.settled();
		const told = t.covers.at(-1) as number[];
		expect(told.slice(0, 4)).toEqual(['cells', 10, 5, 20] as never);
		// The finest cell, and the widest one a meter away, by the scale that the ground's shader has.
		expect(told[4]).toBe(SIZE / 2 ** 5 / 16);
		expect(told[5]).toBeCloseTo(1 / (t.selections.at(-1)?.selection[0] as number), 9);
		t.ground.setVisible(false);
		expect(t.covers.at(-1)).toEqual(['none']);
		await settle(t, 300, 300);
		expect(t.covers.at(-1)).toEqual(['none']);
		t.ground.setVisible(true);
		expect((t.covers.at(-1) as unknown[]).slice(0, 4)).toEqual(['cells', 300, 0, 300]);
		t.ground.destroy();
		expect(t.covers.at(-1)).toEqual(['clear']);
	});

	test('a selection that still builds keeps the word of the one that draws', async () => {
		const t = terrain({ blocksPerUpdate: 1 });
		await settle(t, 10, 10);
		const count = t.covers.length;
		t.ground.update([400, 0, 400]);
		t.ground.setVisible(true);
		expect((t.covers.at(-1) as unknown[]).slice(0, 4)).toEqual(['cells', 10, 0, 10]);
		expect(t.covers.length).toBe(count + 1);
		await t.ground.settled();
		expect((t.covers.at(-1) as unknown[]).slice(0, 4)).toEqual(['cells', 400, 0, 400]);
	});
});

describe('terrain updates', () => {
	test('the first update builds its whole selection, which tiles the ground once', async () => {
		const t = terrain({ blocksPerUpdate: 1 });
		await settle(t, 10, 10);
		expect(t.ground.building).toBe(false);
		expect(t.visible().length).toBe(t.ground.drawn);
		expect(t.area()).toBeCloseTo(SIZE * SIZE, 6);
	});

	test('a lodThreshold of 0 keeps the last positive threshold the ground saw', async () => {
		const t = terrain();
		await settle(t, 10, 10);
		const atOne = (t.selections.at(-1) as { selection: [number, number] }).selection[0];
		// The preset changes to Low, whose threshold is 2, and then meshes' levels turn off.
		t.quality.preset = 'low';
		t.quality.settings.lodThreshold = 2;
		await settle(t, 10, 10);
		const atTwo = (t.selections.at(-1) as { selection: [number, number] }).selection[0];
		expect(atTwo).toBeLessThan(atOne);
		t.quality.settings.lodThreshold = 0;
		await settle(t, 10, 10);
		const count = t.selections.length;
		const kept = (t.selections.at(-1) as { selection: [number, number] }).selection[0];
		expect(kept).toBeCloseTo(atTwo, 9);
		await settle(t, 10, 10);
		expect(t.selections.length).toBe(count);
		// An error of 0 given to the ground itself still keeps the finest level everywhere.
		const fine = terrain({ error: 0 });
		await settle(fine, 10, 10);
		expect(fine.ground.drawn).toBeGreaterThan(t.ground.drawn);
		expect((fine.selections.at(-1) as { selection: [number, number] }).selection[0]).toBe(0);
	});

	test('a ground created while lodThreshold is 0 uses one pixel until a positive threshold appears', async () => {
		const zero = fakeContext();
		zero.quality.settings.lodThreshold = 0;
		const startedAtZero = terrain({}, zero);
		await settle(startedAtZero, 10, 10);
		const atOne = (startedAtZero.selections.at(-1) as { selection: [number, number] }).selection[0];
		const atOneGround = terrain();
		await settle(atOneGround, 10, 10);
		expect(atOne).toBeCloseTo(
			(atOneGround.selections.at(-1) as { selection: [number, number] }).selection[0],
			9,
		);
		// A positive threshold seen later becomes the one that 0 keeps.
		zero.quality.settings.lodThreshold = 2;
		await settle(startedAtZero, 10, 10);
		const atTwo = (startedAtZero.selections.at(-1) as { selection: [number, number] }).selection[0];
		expect(atTwo).toBeLessThan(atOne);
		zero.quality.settings.lodThreshold = 0;
		await settle(startedAtZero, 10, 10);
		expect(
			(startedAtZero.selections.at(-1) as { selection: [number, number] }).selection[0],
		).toBeCloseTo(atTwo, 9);
	});

	test('ready resolves once the first selection draws the whole ground, and only then', async () => {
		const t = terrain({ blocksPerUpdate: 1 });
		let ready = false;
		void t.ground.ready.then(() => {
			ready = true;
		});
		t.ground.update([10, 0, 10]);
		expect(ready).toBe(false);
		await t.ground.ready;
		expect(t.visible().length).toBe(t.ground.drawn);
		expect(t.area()).toBeCloseTo(SIZE * SIZE, 6);
	});

	test('a camera that moves on during the first selection still gets the whole first ground', async () => {
		const t = terrain({ blocksPerUpdate: 1 });
		t.ground.update([10, 0, 10]);
		t.ground.update([300, 0, -200]);
		t.ground.update([-400, 0, 300]);
		await t.ground.ready;
		expect(t.visible().length).toBe(t.ground.drawn);
		expect(t.area()).toBeCloseTo(SIZE * SIZE, 6);
		// The newest view follows, and draws whole too.
		await t.ground.settled();
		expect(t.area()).toBeCloseTo(SIZE * SIZE, 6);
	});

	test('ready resolves for a ground destroyed before its first selection', async () => {
		const t = terrain();
		t.ground.update([10, 0, 10]);
		t.ground.destroy();
		await t.ground.ready;
	});

	test('a still camera does no work', async () => {
		const t = terrain();
		await settle(t, 10, 10);
		const made = t.blocks.length;
		await settle(t, 11, 12);
		expect(t.blocks.length).toBe(made);
	});

	test('a new cell keeps the old ground drawn whole until its selection is built', async () => {
		const t = terrain({ blocksPerUpdate: 2 });
		await settle(t, 10, 10);
		const before = t.visible();
		// Far enough that the new cell needs more than two new blocks.
		t.ground.update([300, 0, -200]);
		expect(t.ground.building).toBe(true);
		expect(t.visible()).toEqual(before);
		await t.ground.settled();
		expect(t.visible()).not.toEqual(before);
		expect(t.visible().length).toBe(t.ground.drawn);
		expect(t.area()).toBeCloseTo(SIZE * SIZE, 6);
	});

	test('setVisible(true) shows the current selection alone, not every cached block', async () => {
		const t = terrain();
		await settle(t, 10, 10);
		await settle(t, 400, 400);
		await settle(t, -400, 300);
		expect(t.blocks.filter((b) => !b.destroyed).length).toBeGreaterThan(t.ground.drawn);
		t.ground.setVisible(false);
		expect(t.visible()).toEqual([]);
		expect(t.ground.drawn).toBe(0);
		t.ground.setVisible(true);
		expect(t.visible().length).toBe(t.ground.drawn);
		expect(t.area()).toBeCloseTo(SIZE * SIZE, 6);
	});

	test('a hidden ground stays hidden while the camera moves', async () => {
		const t = terrain();
		await settle(t, 10, 10);
		t.ground.setVisible(false);
		await settle(t, 400, 400);
		expect(t.visible()).toEqual([]);
		t.ground.setVisible(true);
		expect(t.area()).toBeCloseTo(SIZE * SIZE, 6);
	});

	test('past maxBlocks, the ground holds no more meshes than its cap or one selection', async () => {
		const t = terrain({ maxBlocks: 64 });
		for (let k = 0; k < 20; k++) await settle(t, -500 + k * 50, (k % 5) * 100 - 250);
		const kept = t.blocks.filter((b) => !b.destroyed);
		// A selection draws more blocks than the cap, so the ground holds one selection of meshes
		// and gives up the ones that no selection draws.
		expect(t.ground.drawn).toBeGreaterThan(64);
		expect(kept.length).toBeLessThanOrEqual(t.ground.drawn);
		const ended = t.blocks.filter((b) => b.destroyed);
		expect(ended.length).toBeGreaterThan(0);
		for (const block of ended) {
			expect(block.visible).toBe(false);
			// The object goes first, so its mesh is still there at that moment.
			expect(block.meshDestroyed).toBe(false);
		}
		expect(t.area()).toBeCloseTo(SIZE * SIZE, 6);
	});

	test('the ground takes the meshes that no selection draws before it builds new ones', async () => {
		const t = terrain();
		// Two places far apart: each move needs almost its whole selection built again, and the
		// ground holds the meshes of the selection that it leaves behind.
		for (let k = 0; k < 10; k++) await settle(t, k % 2 === 0 ? -400 : 400, 100);
		expect(t.blocks.length).toBeLessThan(t.ground.drawn * 4);
		expect(t.area()).toBeCloseTo(SIZE * SIZE, 6);
	});

	test('the last complete ground stays whole while the new one builds at the pool limit', async () => {
		// A pool smaller than one selection holds no spare mesh, so a build that cannot take one
		// must not take the mesh of a block that still draws.
		const t = terrain({ blocksPerUpdate: 2, maxBlocks: 16 });
		await settle(t, 10, 10);
		const before = t.visible();
		expect(before.length).toBeGreaterThan(16);
		t.ground.update([300, 0, -200]);
		expect(t.ground.building).toBe(true);
		expect(t.visible()).toEqual(before);
		await t.ground.settled();
		expect(t.area()).toBeCloseTo(SIZE * SIZE, 6);
	});

	test('destroy ends every block', async () => {
		const t = terrain();
		await settle(t, 10, 10);
		await settle(t, 400, 400);
		t.ground.destroy();
		expect(t.blocks.every((b) => b.destroyed)).toBe(true);
		t.ground.update([0, 0, 0]);
		await t.ground.settled();
		expect(t.blocks.every((b) => b.destroyed)).toBe(true);
	});

	test('the ground gives the scene its height map by default, and takes it away when destroyed', () => {
		const { context, heightMaps } = fakeContext();
		const builder = (built: TerrainBuilderOptions, listener: TerrainBuilderListener) =>
			new ReferenceTerrainBuilder(built, listener);
		const ground = new Terrain(
			context,
			{
				size: 200,
				resolution: 16,
				height: (x, z) => x * 0.01 + z * 0.02,
				layers: [{ map: {} as Texture, tile: 4 }],
			},
			builder,
		);
		expect(heightMaps).toHaveLength(1);
		const map = heightMaps[0] as {
			size: number;
			resolution: number;
			heights: Float32Array;
		};
		expect([map.size, map.resolution, map.heights.length]).toEqual([200, 16, 256]);
		expect(map.heights).toBe(ground.heightfield.heights);
		ground.destroy();
		expect(heightMaps.at(-1)).toBeNull();
		// A later custom map survives the terrain's destroy, and so does another terrain's map.
		const replacement = fakeContext();
		const first = new Terrain(
			replacement.context,
			{ size: 200, resolution: 16, height: () => 0, layers: [{ map: {} as Texture, tile: 4 }] },
			builder,
		);
		const custom = { size: 50, resolution: 2, heights: new Float32Array(4) };
		(replacement.context.scene as unknown as { setHeightMap(o: unknown): void }).setHeightMap(
			custom,
		);
		first.destroy();
		expect(replacement.heightMaps.at(-1)).toBe(custom);
		const layered = fakeContext();
		const lower = new Terrain(
			layered.context,
			{ size: 200, resolution: 16, height: () => 0, layers: [{ map: {} as Texture, tile: 4 }] },
			builder,
		);
		const upper = new Terrain(
			layered.context,
			{ size: 200, resolution: 16, height: () => 0, layers: [{ map: {} as Texture, tile: 4 }] },
			builder,
		);
		lower.destroy();
		expect(layered.heightMaps.at(-1)).toBe(layered.heightMaps[1]);
		expect(layered.heightMaps.filter((map) => map === null)).toHaveLength(0);
		upper.destroy();
		expect(layered.heightMaps.at(-1)).toBeNull();
		const off = fakeContext();
		const quiet = new Terrain(
			off.context,
			{
				size: 200,
				resolution: 16,
				height: () => 0,
				layers: [{ map: {} as Texture, tile: 4 }],
				farShadows: false,
			},
			builder,
		);
		expect(off.heightMaps).toEqual([]);
		quiet.destroy();
		expect(off.heightMaps).toEqual([]);
	});

	test('createTerrain refuses an error or blocksPerUpdate out of range', () => {
		expect(() => terrain({ error: -1 })).toThrow('0 or more');
		expect(() => terrain({ error: Number.POSITIVE_INFINITY })).toThrow('0 or more');
		expect(() => terrain({ blocksPerUpdate: 0 })).toThrow('blocksPerUpdate');
	});

	test('a high camera picks coarser blocks under it', async () => {
		const t = terrain();
		await settle(t, 10, 10, 0);
		const near = t.ground.drawn;
		await settle(t, 10, 10, 500);
		expect(t.ground.drawn).toBeLessThan(near);
		expect(t.area()).toBeCloseTo(SIZE * SIZE, 6);
	});

	test('the ground picks again when the camera rises without moving across', async () => {
		const t = terrain();
		await settle(t, 10, 10, 0);
		const before = t.ground.drawn;
		await settle(t, 10, 10, 400);
		expect(t.ground.drawn).toBeLessThan(before);
	});
});

describe('terrain block spheres', () => {
	/** The skirt the test sets, which every block's sphere must cover below the ground. */
	const SKIRT = 5;

	test("a block's bounds are centred on its middle and hold every vertex of its mesh", async () => {
		const t = terrain({
			skirt: SKIRT,
			height: (x: number, z: number) => Math.sin(x / 40) * 20 + Math.cos(z / 60) * 12,
		});
		await settle(t, 10, 10);
		expect(t.blocks.length).toBeGreaterThan(0);
		// A level's block size identifies it, so the radii its blocks report are gathered by it.
		const levelRadii = new Map<number, { radius: number; blocks: number }>();
		const { min, max } = t.ground.heightfield;
		for (const block of t.blocks) {
			expect(block.bounds).toBeDefined();
			const { center, radius } = block.bounds as {
				center: readonly [number, number, number];
				radius: number;
			};
			let farthest = 0;
			let corner = 0;
			let maxX = 0;
			let maxZ = 0;
			for (let at = 0; at < block.positions.length; at += 3) {
				const x = block.positions[at] as number;
				const y = block.positions[at + 1] as number;
				const z = block.positions[at + 2] as number;
				farthest = Math.max(farthest, Math.hypot(x - center[0], y - center[1], z - center[2]));
				corner = Math.max(corner, Math.hypot(x, y, z));
				maxX = Math.max(maxX, x);
				maxZ = Math.max(maxZ, z);
			}
			expect(farthest).toBeLessThanOrEqual(radius + 1e-3);
			// The sphere sits on the block's middle across its two sides, not on its low corner.
			expect(center[0]).toBeCloseTo(maxX / 2, 6);
			expect(center[2]).toBeCloseTo(maxZ / 2, 6);
			expect(corner).toBeGreaterThan(0);
			// Every block of a level reports the same radius, and its block size identifies the level.
			const level = levelRadii.get(maxX);
			if (level) {
				expect(radius).toBe(level.radius);
				level.blocks++;
			} else {
				levelRadii.set(maxX, { radius, blocks: 1 });
			}
			// No larger than the level's ground needs: the diagonal across the block's two sides,
			// and half the height range that its ground spans, the skirt below it included.
			const required = Math.hypot(maxX / Math.SQRT2, (max - (min - SKIRT)) / 2);
			expect(radius).toBeLessThanOrEqual(required + 1e-3);
		}
		// A shared radius means something only where a level holds more than one block, and the
		// selection covers more than one level.
		expect(levelRadii.size).toBeGreaterThan(1);
		for (const level of levelRadii.values()) expect(level.blocks).toBeGreaterThan(1);
	});

	test('writes each block its parent surface and its height box for the morph', async () => {
		const t = terrain();
		await settle(t, 10, 10);
		const morphed = t.visible();
		expect(morphed.length).toBeGreaterThan(1);
		const sizes = new Set<number>();
		for (const block of morphed) {
			const record = block.mesh.targets as Float32Array;
			const vertices = block.positions.length / 3;
			expect(record.length).toBe(vertices * 4);
			// The size, the low and the high are the same at every vertex of a block.
			const size = record[1] as number;
			const low = record[2] as number;
			const high = record[3] as number;
			expect(size).toBeGreaterThan(0);
			expect(low).toBeLessThanOrEqual(high);
			sizes.add(size);
			for (let v = 0; v < vertices; v++) {
				expect(record[v * 4 + 1]).toBe(size);
				expect(record[v * 4 + 2]).toBe(low);
				expect(record[v * 4 + 3]).toBe(high);
				expect(Number.isFinite(record[v * 4] as number)).toBe(true);
			}
		}
		// The selection holds more than one level, so the blocks differ in size.
		expect(sizes.size).toBeGreaterThan(1);
	});

	test('setTint darkens the shared material, and a value that holds still writes nothing', async () => {
		const t = terrain();
		await settle(t, 10, 10);
		const before = t.tints.length;
		t.ground.setTint([0.5, 0.6, 0.7]);
		expect(t.tints.length).toBe(before + 1);
		expect(t.tints.at(-1)).toEqual([0.5, 0.6, 0.7]);
		// A sketch calls this every frame, so an unchanged night costs no uniform write.
		t.ground.setTint([0.5, 0.6, 0.7]);
		expect(t.tints.length).toBe(before + 1);
		t.ground.setTint([1, 1, 1]);
		expect(t.tints.length).toBe(before + 2);
	});

	test('moves the selection scale with setMorph', async () => {
		const t = terrain();
		await settle(t, 10, 10);
		const before = (t.selections.at(-1) as { selection: [number, number] }).selection[0];
		expect(before).toBeGreaterThan(0);
		t.ground.setMorph(false);
		expect((t.selections.at(-1) as { selection: [number, number] }).selection[0]).toBe(0);
		t.ground.setMorph(true);
		expect((t.selections.at(-1) as { selection: [number, number] }).selection[0]).toBeCloseTo(
			before,
			9,
		);
	});

	test('writes the record with the morph off too, which moves nothing', async () => {
		const t = terrain({ morph: false });
		await settle(t, 10, 10);
		for (const block of t.visible())
			expect((block.mesh.targets as Float32Array).length).toBe((block.positions.length / 3) * 4);
	});

	test('a cell crossing gives no block that already draws new bounds', async () => {
		const t = terrain({ maxBlocks: 64 });
		await settle(t, 10, 10);
		const existing = t.blocks.slice();
		await settle(t, 200, 10);
		expect(existing.length).toBeGreaterThan(0);
		for (const block of existing) expect(block.boundsCalls).toBe(1);
	});
});

test('the ground draws and casts both of its sides, so no sun shines through it', () => {
	const maps = { color: { depth: 4 } as Texture };
	expect(terrain().bothSides).toEqual([true]);
	expect(terrain({ maps }).bothSides).toEqual([true]);
});

describe('the rock on steep faces', () => {
	const shader = readFileSync(join(import.meta.dirname, 'terrain.wgsl'), 'utf8');

	/** The body of the WGSL function `name`, from its signature to its closing brace. */
	function wgslFunction(name: string): string {
		const start = shader.indexOf(`fn ${name}(`);
		expect(start).toBeGreaterThanOrEqual(0);
		const end = shader.indexOf('\n}', start);
		expect(end).toBeGreaterThan(start);
		return shader.slice(start, end);
	}

	/** The branch that maps the third layer, the rock, from the sides. */
	function steepBranch(): string {
		const surface = wgslFunction('surface');
		const start = surface.indexOf('if material.steepFaces > 0.5 {');
		expect(start).toBeGreaterThanOrEqual(0);
		const end = surface.indexOf('\n    }', start);
		expect(end).toBeGreaterThan(start);
		return surface.slice(start, end);
	}

	test('the ground takes the option that the page asks for', () => {
		expect(terrain().uniforms.at(-1)?.steepFaces).toBe(0);
		expect(terrain({ steepFaces: true }).uniforms.at(-1)?.steepFaces).toBe(1);
	});

	test('the rock turns with the ground’s facing', () => {
		const branch = steepBranch();
		expect(branch).toContain('input.worldPosition.zy');
		expect(branch).toContain('input.worldPosition.xy');
		expect(branch).toContain('1.0 - smoothstep(0.45, 0.75, facing.y)');
		expect(branch).toContain('c2 = mix(c2, sideways, steep)');
	});

	test('the side maps are read only where the page asks for them', () => {
		const surface = wgslFunction('surface');
		const outside = surface.replace(steepBranch(), '');
		expect(outside).not.toContain('input.worldPosition.zy');
		expect(outside).not.toContain('input.worldPosition.xy');
	});

	test('the side samples take their gradients from outside the branch', () => {
		const surface = wgslFunction('surface');
		const branch = steepBranch();
		const before = surface.slice(0, surface.indexOf(branch));
		expect(before).toContain('dpdx(input.worldPosition)');
		expect(before).toContain('dpdy(input.worldPosition)');
		expect(branch).toContain('textureSampleGrad(');
		expect(branch).not.toContain('textureSample(');
	});
});

/** A file of the ask path, and the functions in it that a frame runs. */
interface Scanned {
	readonly file: string;
	readonly names: readonly string[];
}

/** The functions that a frame runs, in each file of the terrain's ask path. */
const FRAME_FILES: readonly Scanned[] = [
	{ file: 'terrain.ts', names: ['update', 'pump', 'selected', 'buildNext', 'built'] },
	{
		file: 'terrain-builder.ts',
		names: ['select', 'build', 'askSelection', 'takeSelection', 'takeBuild'],
	},
];

/** The forms that a frame function must not hold: each makes an object or a promise per call. */
const REFUSED: readonly (readonly [string, (node: ts.Node) => boolean])[] = [
	['an arrow function', ts.isArrowFunction],
	['a function expression', ts.isFunctionExpression],
	['an `async` function', isAsyncFunction],
	['an `await`', ts.isAwaitExpression],
	['a bound function', isBoundFunction],
	['a handler made by a call', handsAnAllocatedHandler],
];

/** The calls that take a handler, where a call's result is a new function at every call. */
const HANDLER_CALLS: ReadonlySet<string> = new Set(['then', 'catch', 'finally', 'queueMicrotask']);

/** True for a `bind` call, which makes a new function at every call. */
function isBoundFunction(node: ts.Node): boolean {
	return (
		ts.isCallExpression(node) &&
		ts.isPropertyAccessExpression(node.expression) &&
		node.expression.name.text === 'bind'
	);
}

/** True for a handler call that a call's result is handed, rather than a handler made once. */
function handsAnAllocatedHandler(node: ts.Node): boolean {
	if (!ts.isCallExpression(node)) return false;
	const callee = node.expression;
	const name = ts.isPropertyAccessExpression(callee)
		? callee.name.text
		: ts.isIdentifier(callee)
			? callee.text
			: '';
	return (
		HANDLER_CALLS.has(name) && node.arguments.some((argument) => ts.isCallExpression(argument))
	);
}

/** True for a function declaration, expression, arrow or method declared `async`. */
function isAsyncFunction(node: ts.Node): boolean {
	if (
		!(
			ts.isFunctionDeclaration(node) ||
			ts.isFunctionExpression(node) ||
			ts.isArrowFunction(node) ||
			ts.isMethodDeclaration(node)
		)
	)
		return false;
	return (
		ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ?? false
	);
}

/** True when the function that a declaration makes is itself declared `async`. */
function isAsyncNamed(node: ts.Node): boolean {
	if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return isAsyncFunction(node);
	if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) {
		const init = node.initializer;
		return init !== undefined && isAsyncFunction(init);
	}
	return false;
}

/**
 * The name of the function that a declaration or a declaration's arrow makes, if any. A constant or
 * field counts only when it is given a function, so a local value of the same name is no function.
 */
function functionName(node: ts.Node): string | undefined {
	if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) {
		const init = node.initializer;
		if (init === undefined || !(ts.isArrowFunction(init) || ts.isFunctionExpression(init)))
			return undefined;
	}
	if (
		(ts.isFunctionDeclaration(node) ||
			ts.isMethodDeclaration(node) ||
			ts.isVariableDeclaration(node) ||
			ts.isPropertyDeclaration(node)) &&
		node.name !== undefined &&
		ts.isIdentifier(node.name)
	)
		return node.name.text;
	return undefined;
}

/** The body of a function that a declaration makes, if any. */
function functionBody(node: ts.Node): ts.Node | undefined {
	if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return node.body;
	if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) {
		const init = node.initializer;
		return init !== undefined && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
			? init.body
			: undefined;
	}
	return undefined;
}

/**
 * The refused forms anywhere in the named functions that `source` holds. A function is a
 * declaration, a method of a class or an object, or a constant or class field given an arrow: a
 * handler that an object makes once is a body to read, not a form to refuse. Every name must
 * appear, so a renamed or removed function leaves no rule unchecked.
 */
function formsIn(source: string, names: readonly string[], what: string): string[] {
	const parsed = ts.createSourceFile(`${what}.ts`, source, ts.ScriptTarget.ESNext, true);
	const wanted = new Set(names);
	const found: string[] = [];
	const walk = (node: ts.Node, name: string): void => {
		for (const [form, matches] of REFUSED)
			if (matches(node)) found.push(`${name}: ${form} at ${node.getText(parsed).slice(0, 40)}`);
		node.forEachChild((child) => walk(child, name));
	};
	const visit = (node: ts.Node): void => {
		const name = functionName(node);
		if (name !== undefined && wanted.has(name)) {
			const body = functionBody(node);
			expect(body, `${what}: ${name} is a function`).toBeDefined();
			if (body !== undefined) {
				wanted.delete(name);
				if (isAsyncNamed(node)) found.push(`${what}: ${name}: an \`async\` function at its name`);
				walk(body, `${what}: ${name}`);
			}
		}
		node.forEachChild(visit);
	};
	visit(parsed);
	expect([...wanted], `${what} holds every function that the rule names`).toEqual([]);
	return found;
}

describe('the ask for a selection', () => {
	// A camera that crosses a cell asks for a selection from `update`, a frame step. An `async`
	// call, an `await`, or a closure would leave its promise, its state and its closures there at
	// every ask, which `bun run bench:allocation --terrain` charges to the frame.
	test('the frame functions hold no async call, await, arrow or function expression', () => {
		const found = FRAME_FILES.flatMap(({ file, names }) =>
			formsIn(readFileSync(join(import.meta.dirname, file), 'utf8'), names, file),
		);
		expect(found).toEqual([]);
	});

	test('the walk refuses every form that makes an object per call', () => {
		const refusals: readonly (readonly [string, string, string])[] = [
			['class B { async update() {} }', 'update', 'an `async` function'],
			['class B { selected = async (count: number) => count; }', 'selected', 'an `async` function'],
			['const built = async count => count;', 'built', 'an `async` function'],
			['class B { update() { const f = async function () {}; } }', 'update', 'an `async` function'],
			['class B { async select() { await task; } }', 'select', 'an `await`'],
			['class B { pump() { const f = () => 0; } }', 'pump', 'an arrow function'],
			['class B { pump() { const f = function () {}; } }', 'pump', 'a function expression'],
			['class B { build() { task.catch(() => {}); } }', 'build', 'an arrow function'],
			['class B { build() { task.finally(() => {}); } }', 'build', 'an arrow function'],
			['class B { update() { queueMicrotask(() => {}); } }', 'update', 'an arrow function'],
			[
				'class B { select() { task.then(this.take.bind(this), this.fail); } }',
				'select',
				'a bound function',
			],
			[
				'class B { select() { task.then(this.makeHandler()); } }',
				'select',
				'a handler made by a call',
			],
		];
		for (const [source, name, form] of refusals) {
			const found = formsIn(source, [name], name);
			expect(
				found.some((line) => line.includes(form)),
				`${form}: ${source}`,
			).toBe(true);
		}
	});

	test('the walk passes a handler made once, a then split over lines and a comment', () => {
		const allowed: readonly (readonly [string, string])[] = [
			['class B { takeSelection = (answer: number) => answer; }', 'takeSelection'],
			['class B { select() { task.then(this.takeSelection); } }', 'select'],
			['class B { select() {\n task.then(\n this.takeSelection,\n this.fail,\n );\n } }', 'select'],
			['class B { update() { queueMicrotask(this.ready); } }', 'update'],
			['class B { update() {\n // an async call (kept out)\n } }', 'update'],
		];
		for (const [source, name] of allowed) expect(formsIn(source, [name], name), source).toEqual([]);
	});
});

describe('a builder answer that it cannot take', () => {
	/** Options for a builder whose task never runs, so a test drives its handlers itself. */
	function builderOptions(): TerrainBuilderOptions {
		const field = createHeightfield({ size: SIZE, resolution: 8, height: () => 0 });
		const blocks = new Blocks({ size: SIZE, maxLevel: 5, quads: 16, field });
		const shape = chunkShape(16);
		return {
			size: SIZE,
			field,
			blocks,
			ring: shape.ring,
			quads: 16,
			maxLevel: 5,
			vertices: shape.vertices,
			maxBlocks: 256,
			builds: 8,
			skirt: undefined,
		};
	}

	// The answer handlers are the first argument of the call's `then`, which has no promise of its
	// own for a throw to reject. Each catches what it throws and reports it, so the terrain clears
	// its busy flag and says what went wrong, as it did when the call's promise rejected.
	test('reaches the failure, rather than leaving an unhandled rejection', () => {
		let failure: unknown;
		let selected = 0;
		let built = 0;
		const builder = new WasmTerrainBuilder(builderOptions(), {
			selected: () => {
				selected++;
			},
			built: () => {
				built++;
			},
			failed: (error) => {
				failure = error;
			},
		});
		const answer = builder as unknown as {
			takeSelection(value: TerrainSelectAnswer): void;
			takeBuild(value: TerrainBuildAnswer): void;
		};
		// A selection whose leaves are longer than the buffer makes the copy throw.
		const tooManyLeaves: TerrainSelectAnswer = [1, new Int32Array(builder.leaves.length + 3)];
		answer.takeSelection(tooManyLeaves);
		expect(selected).toBe(0);
		expect(failure).toBeInstanceOf(RangeError);
		// A build whose arrays are longer than its buffers throws the same way.
		failure = undefined;
		const vertices = (builder.slots[0] as { positions: Float32Array }).positions.length;
		const tooManyPositions: TerrainBuildAnswer = [
			1,
			new Float32Array(vertices * builder.batch + 3),
		];
		answer.takeBuild(tooManyPositions);
		expect(built).toBe(0);
		expect(failure).toBeInstanceOf(RangeError);
	});
});

describe('the wall under the border', () => {
	/** A ground whose border climbs along x. */
	const slope: TerrainOptions = {
		size: 64,
		height: (x) => x,
		layers: [{ map: {} as Texture }],
	};
	const make = (options: Partial<TerrainOptions>) => {
		const { context, walls } = fakeContext();
		const ground = new Terrain(
			context,
			{ ...slope, ...options },
			(built, listener) => new ReferenceTerrainBuilder(built, listener),
		);
		return { ground, walls };
	};

	test('casts shadows, and hides and ends with the ground', () => {
		const { ground, walls } = make({});
		expect(walls).toEqual([{ visible: true, destroyed: false, casts: true }]);
		ground.setVisible(false);
		expect(walls[0]?.visible).toBe(false);
		ground.destroy();
		expect(walls[0]?.destroyed).toBe(true);
	});

	test('is left out of a flat ground, and of one that casts no shadows', () => {
		expect(make({ height: () => 3 }).walls).toEqual([]);
		expect(make({ castShadows: false }).walls).toEqual([]);
	});
});

describe('a ground with full maps', () => {
	const maps = { color: { depth: 4 } as Texture, surface: { depth: 4 } as Texture };
	/** The bits of the features that the shader reads, from its own constants. */
	const shader = readFileSync(join(import.meta.dirname, 'terrain-maps.wgsl'), 'utf8');
	const bit = (name: string) => Number(shader.match(`const ${name}: u32 = (\\d+)u`)?.[1]);
	const features = (t: ReturnType<typeof terrain>) =>
		(t.uniforms.at(-1) as Record<string, number[]>).ground?.[2];

	test('turns on only the features that the options ask for', () => {
		const base = bit('BAKED_NORMALS') + bit('SURFACES');
		expect(features(terrain({ maps }))).toBe(base);
		expect(features(terrain({ maps: { color: maps.color }, bakedNormals: false }))).toBe(0);
		expect(features(terrain({ maps, steepFaces: true }))).toBe(base + bit('STEEP_FACES'));
		expect(features(terrain({ maps, variation: true }))).toBe(base + bit('PATCHES'));
		expect(features(terrain({ maps, variation: false }))).toBe(base);
		expect(features(terrain({ maps, wetness: { height: 0 } }))).toBe(base + bit('WET_BAND'));
		expect(features(terrain({ maps, wetness: { at: () => 1 } }))).toBe(base + bit('WET_MAP'));
	});

	test('drops reads on the light presets, as soon as the preset changes', () => {
		const narrow = bit('NARROW_JOINS');
		const few = bit('FEW_READS');
		const t = terrain({ maps });
		const base = features(t) as number;
		const next = (preset: string) => {
			t.quality.preset = preset;
			t.ground.update([0, 0, 0]);
			return t.grounds.at(-1)?.[2];
		};
		expect(next('high')).toBeUndefined();
		expect(next('low')).toBe(base + narrow + few);
		expect(next('low')).toBe(base + narrow + few);
		expect(t.grounds.length).toBe(1);
		expect(next('medium')).toBe(base + narrow);
		expect(next('ultra')).toBe(base);
	});

	test('packs three values of a layer into one number that a float holds', () => {
		const packed = packBytes(1, 0.5, 0.25);
		expect(Math.fround(packed)).toBe(packed);
		expect([packed & 255, (packed >> 8) & 255, (packed >> 16) & 255]).toEqual([255, 128, 64]);
		const t = terrain({ maps, layers: [{ contrast: 0, roughness: 1, normalStrength: 2 }] });
		expect((t.uniforms.at(-1) as Record<string, number[]>).layerBlend?.[0]).toBe(
			255 * 256 + 255 * 65536,
		);
	});

	test('packs the hidden repeat and the far tile of a layer into one byte', () => {
		const reads = (layer: TerrainLayer) => {
			const t = terrain({ maps, layers: [layer] });
			const look = (t.uniforms.at(-1) as Record<string, number[]>).layerLook?.[0] as number;
			return (look >> 16) & 255;
		};
		expect(reads({ tile: 10 })).toBe(128);
		expect(reads({ tile: 10, hideRepeat: false })).toBe(0);
		expect(reads({ tile: 10, farTile: 90 })).toBe(128 + 36);
		expect(reads({ tile: 10, farTile: 310, hideRepeat: false })).toBe(124);
	});

	test('writes how wet each place is beside the baked normals', () => {
		const t = terrain({ maps, resolution: 8, wetness: { at: (x) => (x > 0 ? 1 : 0.2) } });
		const ground = t.textures.find((made) => made.width === 8);
		expect(ground?.data[2]).toBe(51);
		expect(ground?.data[7 * 4 + 2]).toBe(255);
	});

	test('destroys the textures that it made and leaves the maps to the caller', () => {
		const t = terrain({ maps, variation: true });
		expect(t.textures.length).toBe(3);
		t.ground.destroy();
		expect(t.textures.every((made) => made.destroyed)).toBe(true);
	});

	test('frees the textures that it made when it refuses an option', () => {
		const fake = fakeContext();
		expect(() => terrain({ maps, variation: { scale: -1 } }, fake)).toThrow('variation.scale');
		expect(fake.textures.length).toBe(3);
		expect(fake.textures.every((made) => made.destroyed)).toBe(true);
	});

	test('refuses options that it cannot draw, and says how to fix them', () => {
		expect(() => terrain({ variation: true })).toThrow('terrainMaps()');
		expect(() => terrain({ wetness: { height: 1 } })).toThrow('terrainMaps()');
		expect(() => terrain({ layers: [{}] })).toThrow('has no map');
		expect(() => terrain({ maps: { color: { depth: 1 } as Texture }, layers: [{}, {}] })).toThrow(
			'its maps hold 1',
		);
		expect(() => terrain({ maps, layers: [{ normalStrength: 3 }] })).toThrow('normalStrength 3');
		expect(() => terrain({ maps, layers: [{ tile: 4, farTile: 200 }] })).toThrow('farTile');
		expect(() => terrain({ maps, layers: [{ tile: 10, farTile: 12 }] })).toThrow('farTile');
		const thin = { ...maps, surface: { depth: 1 } as Texture };
		expect(() => terrain({ maps: thin, layers: [{}, {}] })).toThrow('surface maps hold 1');
		expect(() => terrain({ maps, wetness: {} })).toThrow('no `height` and no `at`');
		expect(() => terrain({ maps, wetness: { height: Number.NaN } })).toThrow('wetness.height NaN');
		expect(() => terrain({ maps, wetness: { height: 0, band: 0 } })).toThrow('wetness.band 0');
		expect(() => terrain({ maps, variation: { scale: -1 } })).toThrow('variation.scale -1');
	});

	test('hands its ground to objects that blend into it', () => {
		const tint = (t: ReturnType<typeof terrain>, x: number, z: number) => {
			const out = [1, 1, 1, 1];
			t.ground.ground().tint(x, z, out);
			return out;
		};
		const layers = [{ tile: 2 }, { tile: 3, porosity: 0 }];
		const splat = (x: number, _z: number, out: number[]) => {
			out[0] = x < 0 ? 1 : 0;
			out[1] = x < 0 ? 0 : 1;
		};
		const plain = terrain({ maps, layers, splat, resolution: 8 });
		const ground = plain.ground.ground();
		expect(ground).toMatchObject({ size: plain.ground.size, resolution: 8, maps, layers });
		expect(ground.height(3, 4)).toBe(plain.ground.heightAt(3, 4));
		expect(tint(plain, 1, 1)).toEqual([1, 1, 1, 1]);
		plain.ground.setTint([0.5, 1, 2]);
		expect(tint(plain, 1, 1)).toEqual([0.5, 1, 2, 1]);

		// Water smooths the ground, and it darkens the porous layer and leaves the dense one.
		const wet = terrain({ maps, layers, splat, wetness: { at: () => 1, roughness: 0.2 } });
		const soaked = tint(wet, -9, 0);
		expect(soaked.slice(0, 3)).toEqual([1, 1, 1]);
		expect(soaked[3]).toBeCloseTo(0.2, 9);
		const water = wet.ground.ground();
		expect([water.wetness?.(-9, 0), water.wetness?.(9, 0)]).toEqual([1, 0]);
		expect(ground.wetness).toBeUndefined();

		// The patches spread about the ground's own color.
		const varied = terrain({ maps, layers, splat, variation: { scale: 5 } });
		const patches = varied.ground.ground();
		const reds = Array.from({ length: 400 }, (_, k) => {
			const out = [1, 1, 1, 1];
			patches.tint((k % 20) * 1.7, Math.floor(k / 20) * 1.7, out);
			return Math.log2(out[0] as number);
		});
		expect(Math.min(...reds)).toBeLessThan(-0.15);
		expect(Math.max(...reds)).toBeGreaterThan(0.15);
		expect(Math.abs(reds.reduce((sum, value) => sum + value, 0) / reds.length)).toBeLessThan(0.15);

		expect(() => terrain({}).ground.ground()).toThrow('terrainMaps()');
	});

	test('moves its blocks as the plain ground does', () => {
		const plain = readFileSync(join(import.meta.dirname, 'terrain.wgsl'), 'utf8');
		const offset = (source: string) => {
			const start = source.indexOf('fn vertexOffset(');
			return source.slice(start, source.indexOf('\n}', start));
		};
		expect(offset(plain).length).toBeGreaterThan(100);
		expect(offset(shader)).toBe(offset(plain));
	});
});
