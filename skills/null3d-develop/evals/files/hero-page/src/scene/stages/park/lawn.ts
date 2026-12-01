// The park's own ground, which the stage builds with the stop: the lawn with its paths and the
// pond's dug basin, the rock ledge that the waterfall drops from, stones round the pond, and lamp
// posts that light the paths at night. None of it is an add-on, so it loads with the stage.
import type { InstanceBatch, Mesh, MeshGeometry, PointLight } from '@null3d/engine';
import { mulberry32, smooth } from '../../../lib/util.ts';
import type { StageContext } from '../../stage.ts';
import { POND } from '../../world.ts';
import { AT, FALL_DIR, inMeadow, LIP_LEVEL, lawnHeight, onPath, PARK, pondDistance, WATER_LEVEL } from './layout.ts';

/** The lamp posts' places along the paths. */
const LAMPS: readonly (readonly [number, number])[] = [
	[13, 572],
	[25, 600],
	[3, 630],
	[8, 662],
	[44, 668],
	[50, 632],
	[72, 636],
	[88, 648],
	[100, 612],
	[130, 600],
];
const LAMP_H = 4.2;

/**
 * The lawn's texture: short blades in light and shade, as seeded noise with no pattern that repeats
 * inside the tile, bright so the lawn's vertex colors tint it.
 */
function lawnTexture(size = 128): Uint8Array {
	const random = mulberry32(41);
	const data = new Uint8Array(size * size * 4).fill(255);
	// A coarse grid of shades, read with wrapping, softens the texel noise into clumps.
	const coarse = Array.from({ length: 16 * 16 }, () => random());
	const at = (x: number, y: number) => coarse[((y & 15) << 4) | (x & 15)] as number;
	for (let i = 0; i < size * size; i++) {
		const [x, y] = [(i % size) / 8, Math.floor(i / size) / 8];
		const [xi, yi] = [Math.floor(x), Math.floor(y)];
		const [u, v] = [smooth(0, 1, x - xi), smooth(0, 1, y - yi)];
		const top = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * u;
		const bottom = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * u;
		const clump = top + (bottom - top) * v;
		const shade = (170 + 50 * clump) * (0.8 + random() * 0.3);
		data.set([shade * 0.92, shade, shade * 0.72, 255].map((c) => Math.min(255, Math.round(c))), i * 4);
	}
	return data;
}

/** A lumpy stone 1 across: a sphere whose surface a seeded hash pushes in and out. */
function stoneArrays(seed: number) {
	const random = mulberry32(seed);
	const [rings, segments] = [10, 14];
	const positions: number[] = [];
	const indices: number[] = [];
	const bumps = Array.from({ length: (rings + 1) * segments }, () => 0.78 + random() * 0.32);
	for (let r = 0; r <= rings; r++)
		for (let s = 0; s < segments; s++) {
			const [v, u] = [r / rings, s / segments];
			const k = r === 0 || r === rings ? 0.9 : (bumps[r * segments + s] as number);
			const phi = v * Math.PI;
			positions.push(Math.sin(phi) * Math.cos(u * Math.PI * 2) * 0.5 * k, Math.cos(phi) * 0.5 * k, Math.sin(phi) * Math.sin(u * Math.PI * 2) * 0.5 * k);
		}
	for (let r = 0; r < rings; r++)
		for (let s = 0; s < segments; s++) {
			const a = r * segments + s;
			const b = r * segments + ((s + 1) % segments);
			indices.push(a, b, a + segments, b, b + segments, a + segments);
		}
	return { positions: new Float32Array(positions), indices: new Uint32Array(indices), computeNormals: true };
}

export interface Lawn {
	/** Every mesh and batch, for the stage to hide when the park cannot be on screen. */
	setVisible(on: boolean): void;
	/** Lights the lamps by the hour: off by day, on at dusk and night. */
	setNight(night: number): void;
}

export function buildLawn(sc: StageContext): Lawn {
	const { scene, geometry, materials, textures } = sc.ctx;
	const meshes: Mesh[] = [];
	const batches: { batch: InstanceBatch; count: number }[] = [];

	// ---- The lawn: a grid a meter apart, with the paths and the basin in its vertex colors ------
	const [nx, nz] = [PARK.x1 - PARK.x0, PARK.z1 - PARK.z0];
	const positions = new Float32Array((nx + 1) * (nz + 1) * 3);
	const colors = new Float32Array((nx + 1) * (nz + 1) * 3);
	const uvs = new Float32Array((nx + 1) * (nz + 1) * 2);
	const indices = new Uint32Array(nx * nz * 6);
	const random = mulberry32(5);
	for (let j = 0; j <= nz; j++)
		for (let i = 0; i <= nx; i++) {
			const v = j * (nx + 1) + i;
			const [x, z] = [PARK.x0 + i, PARK.z0 + j];
			const y = lawnHeight(x, z);
			positions.set([x, y, z], v * 3);
			uvs.set([x / 6, z / 6], v * 2);
			// Grass, with broad patches of lighter and darker green.
			const patch = 0.85 + 0.15 * Math.sin(x * 0.09 + 1.3) * Math.sin(z * 0.07) + 0.06 * (random() - 0.5);
			let c = [0.2 * patch, 0.3 * patch, 0.1 * patch];
			// The bank darkens and browns toward the water; the bed is silt and gravel.
			const wet = smooth(POND.radius + 3, POND.radius - 1, pondDistance(x, z));
			c = c.map((k, a) => k + ([0.16, 0.14, 0.1][a]! - k) * wet);
			// The meadow's ground is drier and paler than the mown lawn, so the meadow reads as one even
			// where the far blades thin out.
			const meadow = inMeadow(x, z);
			c = c.map((k, a) => k + ([0.27, 0.29, 0.1][a]! - k) * meadow);
			const path = onPath(x, z);
			c = c.map((k, a) => k + ([0.42, 0.38, 0.3][a]! - k) * path);
			colors.set(c, v * 3);
		}
	let n = 0;
	for (let j = 0; j < nz; j++)
		for (let i = 0; i < nx; i++) {
			const a = j * (nx + 1) + i;
			indices.set([a, a + nx + 1, a + 1, a + 1, a + nx + 1, a + nx + 2], n);
			n += 6;
		}
	const lawnMap = textures.fromData({ width: 128, height: 128, data: lawnTexture(), colorSpace: 'srgb', wrap: 'repeat', mipmaps: true, anisotropy: 8 });
	meshes.push(
		scene.createMesh({
			name: 'park-lawn',
			mesh: geometry.fromArrays({ positions, colors, uvs, indices, computeNormals: true }),
			material: materials.standard({ map: lawnMap, vertexColors: true, roughness: 0.95 }),
			receiveShadows: true,
		}),
	);

	// ---- Rocks: the waterfall's ledge, and stones round the pond ---------------------------------
	const rock = materials.standard({ color: '#77716a', roughness: 0.92, flatShading: true });
	const stones: MeshGeometry[] = [stoneArrays(3), stoneArrays(8), stoneArrays(13)].map((a) => geometry.fromArrays(a));
	const ledge = ledgeStones();
	const ring = pondStones();
	stones.forEach((mesh, kind) => {
		const mine = [...ledge, ...ring].filter((_, k) => k % 3 === kind);
		const batch = scene.createInstances(mesh, mine.length, { material: rock, castShadows: true, receiveShadows: true });
		mine.forEach(([x, y, z, sx, sy, sz, turn], k) => {
			batch.positions.set([x, y, z], k * 3);
			batch.scales.set([sx, sy, sz], k * 3);
			batch.rotations.set([0, Math.sin(turn / 2), 0, Math.cos(turn / 2)], k * 4);
		});
		batch.markDirty(0, mine.length);
		batches.push({ batch, count: mine.length });
	});

	// ---- Lamp posts, lit at night ----------------------------------------------------------------
	const post = scene.createInstances(geometry.cylinder({ radiusTop: 0.08, radiusBottom: 0.12, height: LAMP_H, radialSegments: 8 }), LAMPS.length, {
		material: materials.standard({ color: '#2b2a30', roughness: 0.5, metalness: 0.7 }),
		castShadows: true,
	});
	const bulbMaterial = materials.standard({ color: '#20201c', emissive: '#ffd6a0', emissiveIntensity: 0 });
	const bulbs = scene.createInstances(geometry.sphere({ radius: 0.32, widthSegments: 12, heightSegments: 8 }), LAMPS.length, { material: bulbMaterial });
	const lights: PointLight[] = [];
	LAMPS.forEach(([x, z], k) => {
		const y = lawnHeight(x, z);
		post.positions.set([x, y + LAMP_H / 2, z], k * 3);
		bulbs.positions.set([x, y + LAMP_H + 0.2, z], k * 3);
		lights.push(scene.createPointLight({ position: [x, y + LAMP_H + 0.1, z], color: '#ffc98a', intensity: 0, range: 18, decay: 2 }));
	});
	post.markDirty(0, LAMPS.length);
	bulbs.markDirty(0, LAMPS.length);
	batches.push({ batch: post, count: LAMPS.length }, { batch: bulbs, count: LAMPS.length });

	let lit = -1;
	return {
		setVisible(on) {
			for (const mesh of meshes) mesh.setVisible(on);
			for (const { batch, count } of batches) batch.setActiveCount(on ? count : 0);
			for (const light of lights) light.setVisible(on);
		},
		setNight(night) {
			if (Math.abs(night - lit) < 0.01) return;
			lit = night;
			for (const light of lights) light.setIntensity(night * 110);
			bulbMaterial.setUniform('emissiveIntensity', night * 40);
		},
	};
}

/** One stone: its place, its size on each axis, and its turn. */
type Stone = readonly [x: number, y: number, z: number, sx: number, sy: number, sz: number, turn: number];

/**
 * The ledge the waterfall drops from: a wall of big stones behind the lip, whose tops stand just
 * under the water's height at the lip, and smaller stones heaped at its flanks.
 */
function ledgeStones(): Stone[] {
	const random = mulberry32(19);
	const len = Math.hypot(...FALL_DIR);
	const [fx, fz] = [FALL_DIR[0] / len, FALL_DIR[1] / len];
	const [px, pz] = [-fz, fx];
	const out: Stone[] = [];
	const at = (along: number, back: number, y: number, s: [number, number, number]): Stone => [
		AT.fall[0] + px * along - fx * back,
		y,
		AT.fall[1] + pz * along - fz * back,
		...s,
		random() * Math.PI * 2,
	];
	// The wall: its stones' fronts lean back from the lip, so the falling water clears them.
	for (let k = -2; k <= 2; k++) out.push(at(k * 3.2, 3.6 + Math.abs(k) * 0.6, 2.2 - Math.abs(k) * 0.5, [5.5, 8.6 - Math.abs(k) * 1.3, 6.5]));
	// The slab the water slides over, whose front edge is the lip, and the top behind it.
	out.push(at(0, 2.3, LIP_LEVEL - 0.5, [7.5, 0.9, 4.2]));
	for (let k = -1; k <= 1; k++) out.push(at(k * 4, 8, 4.2, [6, 4.5, 8]));
	for (const side of [-1, 1]) {
		out.push(at(side * 9.5, 2.5, 0.6, [5, 4, 5]));
		out.push(at(side * 12.5, 4, 0, [4, 2.4, 4]));
		out.push(at(side * 7, 9, 2.4, [6, 5, 6]));
	}
	return out;
}

/** Stones along the pond's shore, at the water's edge, half sunk in the bank. */
function pondStones(): Stone[] {
	const random = mulberry32(23);
	const out: Stone[] = [];
	for (let k = 0; k < 26; k++) {
		const a = (k / 26) * Math.PI * 2 + random() * 0.15;
		const r = POND.radius + 0.4 + random() * 1.4;
		const [x, z] = [POND.centre[0] + Math.cos(a) * r, POND.centre[1] + Math.sin(a) * r];
		const s = 0.7 + random() * 1.1;
		out.push([x, WATER_LEVEL + s * 0.1, z, s * 1.3, s * 0.7, s, random() * Math.PI * 2]);
	}
	return out;
}
