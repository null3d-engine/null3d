// The scenery of the morph targets demo: a raised bed of weathered planks full of soil, on a lawn with
// clover, in front of a mossy garden wall with shrubs and birches behind it.
import {
	type MeshArrays,
	math,
	type PerspectiveCamera,
	type SketchContext,
	vec3,
} from '@null3d/engine';
import { createGrass } from '@null3d/grass';
import { createWind } from '@null3d/wind';
import { Builder } from '../lib/builder';
import { loadFlora } from '../lib/flora';
import { flowerPot, loadObjects, type ObjectPlaces, standObjects } from '../lib/objects';
import { loadGardenScans, loadTownScans, scanSurface } from '../lib/scans';
import { createSway } from '../lib/sway';
import { mossyStone, scatter, standRocks } from '../lib/wild';

/** The bed's half length and half width, and the height of its soil, in meters. */
const [LONG, WIDE] = [1.4, 0.76];
export const SOIL = 0.13;

/** Builds the bed and the garden round it. Gives the step of its plants in the wind. */
export async function createBed(ctx: SketchContext, camera: PerspectiveCamera) {
	const { scene, geometry } = ctx;
	const wind = createWind(ctx, { camera, box: 40, air: { speed: 1.3 } });
	const sway = createSway(ctx, { wind, swayDistance: 40 });
	const [town, garden, flora, objects] = await Promise.all([
		loadTownScans(ctx),
		loadGardenScans(ctx),
		loadFlora(ctx, sway, ['birch', 'azalea', 'fern', 'shrub']),
		loadObjects(ctx),
	]);
	const solid = { castShadows: true, receiveShadows: true };
	const flat = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] as const;
	scene.createMesh({
		mesh: geometry.plane({ width: 300, height: 300 }),
		material: scanSurface(ctx, garden, 'moss', {
			color: [0.05, 0.085, 0.018],
			drift: 0.5,
			vertexColors: false,
		}),
		rotation: flat,
		receiveShadows: true,
	});
	scene.createMesh({
		mesh: geometry.plane({ width: LONG * 2, height: WIDE * 2 }),
		material: scanSurface(ctx, garden, 'litter', {
			color: [0.05, 0.034, 0.022],
			tile: 0.7,
			hue: 0.2,
			relief: 1.7,
			vertexColors: false,
		}),
		position: [0, SOIL, 0],
		rotation: flat,
		receiveShadows: true,
	});
	// Two planks high on each side, with posts at the corners.
	const planks = new Builder();
	for (const side of [-1, 1])
		for (const [low, high] of [
			[0, 0.09],
			[0.095, 0.185],
		] as const) {
			const [z, x] = [side * (WIDE + 0.02), side * (LONG + 0.02)];
			planks.box([-LONG, low, z - 0.02], [LONG, high, z + 0.02]);
			planks.box([x - 0.02, low, -WIDE], [x + 0.02, high, WIDE]);
		}
	for (const x of [-LONG, LONG])
		for (const z of [-WIDE, WIDE])
			planks.box([x - 0.045, 0, z - 0.045], [x + 0.045, 0.22, z + 0.045]);
	scene.createMesh({
		mesh: geometry.fromArrays(planks.arrays()),
		material: scanSurface(ctx, town, 'boards', {
			color: [0.2, 0.16, 0.12],
			tile: 1.2,
			hue: 0.35,
			relief: 1.4,
			foot: { color: [0.05, 0.05, 0.025], climb: 0.09 },
			vertexColors: false,
		}),
		...solid,
	});
	const wall = new Builder().box([-9, -0.1, -3.4], [9, 1.15, -2.95]);
	wall.box([-9.1, 1.15, -3.48], [9.1, 1.24, -2.87]);
	scene.createMesh({
		mesh: geometry.fromArrays(wall.arrays()),
		material: scanSurface(ctx, town, 'rubble', {
			color: [0.3, 0.26, 0.2],
			hue: 0.5,
			relief: 1.4,
			top: { scan: 'soil', color: [0.07, 0.1, 0.02], amount: 0.9 },
			foot: { color: [0.07, 0.08, 0.03], climb: 0.35 },
			vertexColors: false,
		}),
		...solid,
	});

	const lie = { ground: () => 0 } as const;
	const front = { ...lie, from: [-5, -2.75], to: [5, -1.6], chance: () => 0.7 } as const;
	flora.stand('azalea', scatter({ ...front, seed: 3, tries: 40, size: [0.35, 0.6], room: 0.9 }));
	flora.stand('fern', scatter({ ...front, seed: 7, tries: 40, size: [0.3, 0.55], room: 0.5 }));
	const behind = { ...lie, from: [-30, -40], to: [30, -5.5], chance: () => 0.6 } as const;
	flora.stand('birch', scatter({ ...behind, seed: 9, tries: 130, size: [0.9, 1.4], room: 4.5 }));
	flora.stand('shrub', scatter({ ...behind, seed: 2, tries: 60, size: [0.8, 1.6], room: 3 }));
	standRocks(ctx, mossyStone(ctx, garden), [
		{ x: -1.95, y: -0.04, z: -0.95, yaw: 1, size: 0.24, shape: 0 },
		{ x: 1.9, y: -0.03, z: 0.75, yaw: 2.4, size: 0.17, shape: 2 },
	]);
	const places: ObjectPlaces = {};
	flowerPot(places, { x: 1.9, y: 0, z: -1.05 }, 1.3);
	flowerPot(places, { x: -2.2, y: 0, z: -1.5 }, 1.6);
	standObjects(ctx, objects, places);
	const grass = await createGrass(ctx, {
		height: () => 0,
		area: { x: 0, z: 0, size: 12 },
		count: 14_000,
		blades: 12,
		seed: 5,
		clump: 0.25,
		where: (x, z) => (Math.abs(x) > LONG + 0.08 || z < -WIDE - 0.08 || z > WIDE + 0.3) && z > -2.8,
		wind: wind.field,
		camera,
	});
	return {
		/** Moves the wind on. Call once a frame. */
		update() {
			wind.update();
			sway.update();
			grass.setWindLayer(wind.field);
		},
	};
}

/** The places of the tulips over the bed: rows that a gardener planted, each a little out of line. */
export function tulipPlaces(
	rows: number,
	columns: number,
): { x: number; z: number; height: number }[] {
	math.seed(9);
	return Array.from({ length: rows * columns }, (_, t) => ({
		x: ((t % columns) - (columns - 1) / 2) * 0.2 + math.randFloat(-0.045, 0.045),
		z: (Math.floor(t / columns) - (rows - 1) / 2) * 0.21 + math.randFloat(-0.045, 0.045),
		height: math.randFloat(0.2, 0.32),
	}));
}

/** A tulip's leaf 1 unit long: a broad blade, folded along its middle, that rises and arches out along +z. */
export function tulipLeaf(): MeshArrays {
	const positions: number[] = [];
	const indices: number[] = [];
	const [along, across] = [12, 4];
	for (let r = 0; r <= along; r++) {
		const t = r / along;
		const half = 0.15 * Math.sin(Math.PI * Math.min(0.12 + 0.88 * t, 1)) ** 0.8 * (1 - 0.35 * t);
		const lean = 0.12 + 1.1 * t * t;
		const [y, z] = [Math.sin(1.45 - 0.5 * lean) * t, 0.02 + 0.42 * t ** 2.2];
		for (let c = 0; c <= across; c++) {
			const s = (c / across) * 2 - 1;
			// The edges stand toward the stem, and wave a little.
			const fold =
				(1 - 0.6 * t) * 0.55 * half * s * s + 0.012 * Math.sin(t * 9 + s * 2) * Math.abs(s);
			positions.push(s * half, y, z - fold);
			if (r === along || c === across) continue;
			const at = r * (across + 1) + c;
			indices.push(at, at + 1, at + across + 1, at + 1, at + across + 2, at + across + 1);
		}
	}
	return {
		positions: new Float32Array(positions),
		indices: new Uint16Array(indices),
		computeNormals: true,
	};
}

/** Petals per head, the grid of each petal, and a petal's length and width, in metres. */
export const [PETALS, ACROSS, ALONG, LENGTH, WIDTH] = [6, 8, 14, 0.085, 0.06];

/** The point of petal `p` at (u, v), with u across it from -1 to 1 and v from its base to its tip. */
export function petal(out: number[], p: number, u: number, v: number, open: number): number[] {
	// The petal's spine leans out more as it rises, and far more when the tulip opens.
	let [r, y] = [0.006 - (p % 2) * 0.002, 0];
	for (let i = 0; i < 8; i++) {
		const lean = math.lerp(-0.3, 0.15, open) + math.lerp(0.6, 1.1, open) * ((i + 0.5) / 8) * v;
		r += (Math.sin(lean) * LENGTH * v) / 8;
		y += (Math.cos(lean) * LENGTH * v) / 8;
	}
	// The petal is widest past its middle, and cupped: its edges curl in toward the axis.
	const width = WIDTH * Math.sin(Math.PI * (0.1 + 0.82 * v)) ** 0.7;
	r += (1 - u * u) * width * math.lerp(0.25, 0.1, open);
	const [x, phi] = [u * width * 0.5, (p / PETALS) * 2 * Math.PI];
	const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
	return vec3.set(out, r * cos - x * sin, y, r * sin + x * cos);
}
