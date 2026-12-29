// What the demos of wild places share beyond their plants: the scanned ground, mossy rocks made in
// code, and reeds. The rocks and the ground draw with one family of scans, so a boulder looks as if it
// came out of the bank that it lies in.
import {
	type InstanceBatch,
	type Material,
	type MeshArrays,
	math,
	type SketchContext,
} from '@null3d/engine';
import { type GroundPicture, groundPicture } from '@null3d/engine/ground';
import type { Terrain, TerrainMaps } from '@null3d/terrain';
import type { Stand } from './blender-models';
import { Noise, random, rock } from './procedural';
import { type ScanSurface, type Scans, scanSurface } from './scans';
import type { Sway } from './sway';

/** The ground's layers, in the scans' own order, as `createTerrain` takes them. */
export const GROUND_LAYERS = [
	{ tile: 1.5, roughness: 1 },
	{ tile: 2.2, roughness: 1 },
	{ tile: 4.2, farTile: 26, roughness: 1, porosity: 0.7 },
	{ tile: 1.6, roughness: 1, porosity: 0.8 },
] as const;

/**
 * The layer of plants that are too low and too small for a lake to show. A water's mirror draws layer 0
 * alone, and a camera beside it draws `SEEN`.
 */
export const LOW_LAYER = 1 << 1;
export const SEEN = 1 | LOW_LAYER;

/** The garden's scans as a terrain's maps: moss, leaf litter, rock and gravel. */
export const groundMaps = (scans: Scans): TerrainMaps => ({
	color: scans.color,
	surface: scans.normal,
});

/** The shapes of the rocks: broken blocks, long slabs and worn cobbles. */
const SHAPES: readonly (() => MeshArrays)[] = [
	() => rock(3, 4, [1, 0.78, 0.86], 0.16),
	() => rock(8, 4, [0.82, 0.9, 1.08], 0.12),
	() => rock(21, 4, [1.3, 0.5, 0.84], 0.13),
	() => rock(34, 3, [1.1, 0.62, 0.95], 0.03),
	() => rock(55, 3, [0.9, 0.7, 1.1], 0.03),
];

/** One rock: where it stands, and which of the shapes it has. */
export interface RockStand extends Stand {
	readonly shape: number;
}

/** The materials of a demo's rocks, for `standRocks`. */
export const mossyStone = (
	ctx: Pick<SketchContext, 'materials'>,
	scans: Scans,
	look: ScanSurface = {},
): Material =>
	scanSurface(ctx, scans, 'rock', {
		color: [0.16, 0.148, 0.125],
		relief: 1.5,
		hue: 0.5,
		drift: 0.5,
		top: { scan: 'moss', color: [0.075, 0.105, 0.022], amount: 0.85 },
		vertexColors: false,
		...look,
	});

/** Stands rocks, one batch for each shape. Each rock turns, leans and grows by its own stand. */
export function standRocks(
	{ scene, geometry }: SketchContext,
	material: Material,
	stands: readonly RockStand[],
	look: { readonly shadows?: boolean; readonly reach?: number } = {},
): InstanceBatch[] {
	return SHAPES.flatMap((shape, k) => {
		const own = stands.filter((stand) => stand.shape % SHAPES.length === k);
		if (own.length === 0) return [];
		const batch = scene.createInstances(geometry.fromArrays(shape()), own.length, {
			material,
			castShadows: look.shadows ?? true,
			receiveShadows: true,
		});
		own.forEach(({ x, y, z, yaw, size, lean = 0 }, row) => {
			const [cy, sy] = [Math.cos(yaw / 2), Math.sin(yaw / 2)];
			const [cl, sl] = [Math.cos(lean / 2), Math.sin(lean / 2)];
			batch.positions.set([x, y, z], row * 3);
			batch.rotations.set([cy * sl, sy * cl, -sy * sl, cy * cl], row * 4);
			batch.scales.set([size, size, size], row * 3);
		});
		batch.markDirty();
		if (look.reach !== undefined) batch.setDrawRange(0, look.reach);
		return [batch];
	});
}

/** The numbers of a clump of reeds 1 m high: long blades that arch over, and a few brown heads. */
function reedArrays(seed: number, blades: number, rows: number): MeshArrays {
	const next = random(seed);
	const positions: number[] = [];
	const normals: number[] = [];
	const uvs: number[] = [];
	const uvs1: number[] = [];
	const colors: number[] = [];
	const indices: number[] = [];
	const strip = (
		at: readonly [number, number],
		way: number,
		height: number,
		arch: number,
		width: (t: number) => number,
		color: (t: number) => readonly [number, number, number],
		phase: number,
	) => {
		const start = positions.length / 3;
		const [dx, dz] = [Math.cos(way), Math.sin(way)];
		for (let r = 0; r <= rows; r++) {
			const t = r / rows;
			const out = arch * t * t;
			const y = height * (t - 0.32 * arch * t * t * t);
			const half = width(t) / 2;
			for (const side of [-1, 1]) {
				positions.push(at[0] + dx * out - dz * half * side, y, at[1] + dz * out + dx * half * side);
				// The normal leans up, so a stand of reeds lights as one soft mass.
				const n = [dx * 0.5 - dz * 0.35 * side, 0.75, dz * 0.5 + dx * 0.35 * side];
				const l = Math.hypot(...n);
				normals.push(...n.map((c) => c / l));
				uvs.push((side + 1) / 2, t);
				uvs1.push(t, phase);
				colors.push(...color(t));
			}
			if (r < rows) {
				const i = start + r * 2;
				indices.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
			}
		}
	};
	for (let k = 0; k < blades; k++) {
		const at = [(next() - 0.5) * 0.55, (next() - 0.5) * 0.55] as const;
		const [way, tone, dry] = [next() * Math.PI * 2, 0.75 + next() * 0.5, next() < 0.16];
		const height = 0.55 + next() * 0.5;
		const green = dry ? ([0.3, 0.22, 0.09] as const) : ([0.085, 0.15, 0.03] as const);
		strip(
			at,
			way,
			height,
			0.12 + next() * 0.45,
			(t) => 0.022 * Math.min(1, (1 - t) * 3.2) * (0.7 + 0.3 * t),
			(t) =>
				green.map((c, i) => c * tone * (0.35 + 0.75 * t) + (i === 0 ? 0.03 * t : 0)) as unknown as [
					number,
					number,
					number,
				],
			next(),
		);
		if (k % 6 !== 0) continue;
		// A bulrush: a straight stalk with its brown head near the top.
		const phase = next();
		for (const turn of [way, way + Math.PI / 2])
			strip(
				at,
				turn,
				1.12,
				0.03,
				(t) => (t > 0.76 && t < 0.95 ? 0.035 : 0.008),
				(t) => (t > 0.74 && t < 0.97 ? [0.09, 0.042, 0.016] : [0.13, 0.17, 0.05]),
				phase,
			);
	}
	return {
		positions: new Float32Array(positions),
		normals: new Float32Array(normals),
		uvs: new Float32Array(uvs),
		uvs1: new Float32Array(uvs1),
		colors: new Float32Array(colors),
		indices: new Uint32Array(indices),
	};
}

/** Stands clumps of reeds that sway in the demo's wind. A far clump draws with fewer blades. */
export function standReeds(
	{ scene, geometry }: SketchContext,
	sway: Sway,
	stands: readonly Stand[],
	reach = 140,
): InstanceBatch {
	const mesh = geometry.fromArrays(reedArrays(5, 34, 12));
	// The wind bends the blades in the shader, so the levels are clumps of fewer blades, set by hand.
	mesh.setLevels([
		{ mesh: geometry.fromArrays(reedArrays(5, 24, 5)), error: 0.02 },
		{ mesh: geometry.fromArrays(reedArrays(5, 13, 2)), error: 0.07 },
	]);
	const batch = scene.createInstances(mesh, stands.length, {
		material: sway.material({
			sway: 0.05,
			stiffness: 1.6,
			rustle: 0.012,
			spring: 1.1,
			weight: 'uv1',
			perSize: true,
			roughness: 0.7,
			translucency: { share: 0.3, color: [0.85, 1, 0.3] },
		}),
		castShadows: true,
		receiveShadows: true,
	});
	stands.forEach(({ x, y, z, yaw, size }, row) => {
		batch.positions.set([x, y, z], row * 3);
		batch.rotations.set([0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], row * 4);
		batch.scales.set([size, size, size], row * 3);
	});
	batch.markDirty();
	batch.setDrawRange(0, reach);
	return batch;
}

/** A place's picture for the feet of the rocks that stand on it. */
export const pictureOf = (ctx: Pick<SketchContext, 'textures'>, terrain: Terrain): GroundPicture =>
	groundPicture(ctx, terrain.ground());

/** What a demo scatters over its ground, and where. */
export interface ScatterOptions {
	readonly seed: number;
	/** The number of places to try. */
	readonly tries: number;
	/** The corners of the ground that takes them, as x and z. */
	readonly from: readonly [number, number];
	readonly to: readonly [number, number];
	/** The height of the ground at a place. */
	readonly ground: (x: number, z: number) => number;
	/** The chance from 0 to 1 that a place takes one. */
	readonly chance: (x: number, z: number) => number;
	/** The smallest and the largest size. */
	readonly size: readonly [number, number];
	/** How deep each one sinks, in meters for a size of 1. */
	readonly sink?: number;
	/** The least room between two, in meters. */
	readonly room?: number;
	/** The most that one leans, in radians. */
	readonly lean?: number;
}

/** The places of what grows or lies on the ground, the same on every visit. */
export function scatter(options: ScatterOptions): RockStand[] {
	const { seed, tries, from, to, ground, chance, size, sink = 0, room = 0, lean = 0 } = options;
	const next = random(seed);
	const placed: RockStand[] = [];
	const cell = Math.max(room, 1e-6);
	const taken = new Map<string, RockStand[]>();
	const crowded = (x: number, z: number): boolean => {
		if (room <= 0) return false;
		const [cx, cz] = [Math.floor(x / cell), Math.floor(z / cell)];
		for (let i = -1; i <= 1; i++)
			for (let j = -1; j <= 1; j++)
				for (const other of taken.get(`${cx + i},${cz + j}`) ?? [])
					if (Math.hypot(other.x - x, other.z - z) < room) return true;
		return false;
	};
	for (let k = 0; k < tries; k++) {
		const x = math.lerp(from[0], to[0], next());
		const z = math.lerp(from[1], to[1], next());
		const [pick, own, yaw, tilt, shape] = [next(), next(), next(), next(), next()];
		if (pick >= chance(x, z) || crowded(x, z)) continue;
		const s = math.lerp(size[0], size[1], own * own);
		const stand = {
			x,
			y: ground(x, z) - sink * s,
			z,
			yaw: yaw * Math.PI * 2,
			size: s,
			lean: (tilt * 2 - 1) * lean,
			shape: Math.floor(shape * 64),
		};
		placed.push(stand);
		if (room > 0) {
			const key = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
			taken.set(key, [...(taken.get(key) ?? []), stand]);
		}
	}
	return placed;
}

/**
 * The roots of an old tree, spread about the origin: each leaves the trunk above the ground, runs down
 * and out, and dives into the earth. A size of 1 suits a trunk about 0.35 m thick at its foot.
 */
function rootArrays(seed: number): MeshArrays {
	const next = random(seed);
	const positions: number[] = [];
	const uvs: number[] = [];
	const indices: number[] = [];
	const [rings, sides, count] = [12, 8, 7];
	for (let k = 0; k < count; k++) {
		const start = positions.length / 3;
		const way = ((k + 0.6 * next()) / count) * Math.PI * 2;
		const [long, bend, thick] = [1.3 + next() * 1.5, (next() - 0.5) * 1.5, 0.13 + next() * 0.08];
		for (let r = 0; r <= rings; r++) {
			const t = r / rings;
			const turn = way + bend * t * t;
			const out = 0.12 + long * t;
			const radius = thick * (1 - 0.82 * t) * (1 + 0.16 * Math.sin(t * 17 + k * 2));
			const y = 0.62 * Math.exp(-out * 3.1) + 0.05 * Math.sin(t * 9 + k) - 0.02 - 0.16 * t * t;
			for (let c = 0; c <= sides; c++) {
				const a = (c / sides) * Math.PI * 2;
				// A root stands higher than it is wide where it leaves the trunk.
				const [side, up] = [Math.cos(a) * radius, Math.sin(a) * radius * (1.9 - t)];
				positions.push(
					Math.cos(turn) * out - Math.sin(turn) * side,
					y + up,
					Math.sin(turn) * out + Math.cos(turn) * side,
				);
				uvs.push(c / sides, t * long);
				if (r === rings || c === sides) continue;
				const i = start + r * (sides + 1) + c;
				indices.push(i, i + 1, i + sides + 1, i + 1, i + sides + 2, i + sides + 1);
			}
		}
	}
	return {
		positions: new Float32Array(positions),
		uvs: new Float32Array(uvs),
		indices: new Uint32Array(indices),
		computeNormals: true,
	};
}

/** A fallen trunk 1 m long along x, a little bent and uneven, with broken ends. */
function logArrays(seed: number): MeshArrays {
	const noise = new Noise(seed);
	const positions: number[] = [];
	const uvs: number[] = [];
	const indices: number[] = [];
	const [rings, sides] = [28, 18];
	for (let r = -1; r <= rings + 1; r++)
		for (let c = 0; c <= sides; c++) {
			const t = Math.min(Math.max(r / rings, 0), 1);
			const a = (c / sides) * Math.PI * 2;
			const [y, z] = [Math.cos(a), Math.sin(a)];
			const cap = r < 0 || r > rings ? 0 : 1;
			const rough = 1 + 0.24 * noise.fbm3(t * 7, y * 1.6, z * 1.6, 3);
			const radius = cap * 0.055 * (1 - 0.28 * t) * rough;
			const torn = (t === 0 || t === 1 ? 0.02 : 0) * noise.value2(c * 1.7, r);
			positions.push(
				t - 0.5 + torn,
				y * radius + 0.012 * Math.sin(t * 5),
				z * radius + 0.02 * Math.sin(t * 4),
			);
			uvs.push(t * 6, c / sides);
			if (r > rings || c === sides) continue;
			const i = (r + 1) * (sides + 1) + c;
			indices.push(i, i + 1, i + sides + 1, i + 1, i + sides + 2, i + sides + 1);
		}
	return {
		positions: new Float32Array(positions),
		uvs: new Float32Array(uvs),
		indices: new Uint32Array(indices),
		computeNormals: true,
	};
}

/** Stands the roots of old trees, or lays fallen trunks whose size is their length in meters. */
export function standWood(
	{ scene, geometry }: SketchContext,
	kind: 'roots' | 'logs',
	material: Material,
	stands: readonly Stand[],
): InstanceBatch {
	const arrays = kind === 'roots' ? rootArrays(6) : logArrays(4);
	const batch = scene.createInstances(geometry.fromArrays(arrays), stands.length, {
		material,
		castShadows: true,
		receiveShadows: true,
	});
	stands.forEach(({ x, y, z, yaw, size, lean = 0 }, row) => {
		const [cy, sy] = [Math.cos(yaw / 2), Math.sin(yaw / 2)];
		const [cl, sl] = [Math.cos(lean / 2), Math.sin(lean / 2)];
		// A log dips about z, along its own length.
		const turn = kind === 'logs' ? [sy * sl, sy * cl, cy * sl, cy * cl] : [0, sy, 0, cy];
		batch.positions.set([x, y, z], row * 3);
		batch.rotations.set(turn, row * 4);
		batch.scales.set([size, size, size], row * 3);
	});
	batch.markDirty();
	return batch;
}
