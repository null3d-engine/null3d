// The Ocean demo's sailing boat: a wooden hull lofted from its sections, a deck of planks, a cabin,
// a mast with its spars and stays, and two sails of canvas that the low sun shines through. The boat
// floats by the sea's own heights at its bow, its stern and its two sides.
import {
	type Group,
	type Material,
	type MeshArrays,
	math,
	quat,
	type SketchContext,
} from '@null3d/engine';
import type { Ocean } from '@null3d/water';
import { Builder } from '../lib/builder';
import { Noise, textureSet } from '../lib/procedural';

/** Half the hull's length, in meters. The bow points along +z. */
const HALF = 4.6;
type Point = readonly [number, number, number];
const { smoothstep, lerp } = math;
const noise = new Noise(12);

/** Half the hull's width, the height of its edge and the depth of its keel at a share of its length. */
const beam = (t: number) =>
	t < 0.42
		? 0.92 + 0.53 * Math.sin(((t / 0.42) * Math.PI) / 2)
		: 1.45 * Math.max(Math.cos((((t - 0.42) / 0.58) * Math.PI) / 2), 0) ** 0.8 + 0.02;
const sheer = (t: number) =>
	0.78 + 1.5 * Math.max(t - 0.36, 0) ** 2 + 0.7 * Math.max(0.36 - t, 0) ** 2;
const keel = (t: number) =>
	-0.9 * Math.sqrt(1 - Math.min(t, 1) ** 5) * (0.55 + 0.45 * smoothstep(t, 0, 0.3));

/** A surface over a grid: `at` gives the place at each share across and along it. */
function sheet(
	columns: number,
	rows: number,
	at: (u: number, v: number) => readonly [number, number, number],
	uv: (u: number, v: number) => readonly [number, number],
): MeshArrays {
	const positions: number[] = [];
	const uvs: number[] = [];
	const indices: number[] = [];
	for (let r = 0; r <= rows; r++)
		for (let c = 0; c <= columns; c++) {
			positions.push(...at(c / columns, r / rows));
			uvs.push(...uv(c / columns, r / rows));
			if (r === rows || c === columns) continue;
			const i = r * (columns + 1) + c;
			indices.push(i, i + columns + 1, i + 1, i + 1, i + columns + 1, i + columns + 2);
		}
	return {
		positions: new Float32Array(positions),
		uvs: new Float32Array(uvs),
		indices: new Uint32Array(indices),
		computeNormals: true,
	};
}

/** The hull's skin, from the edge on its left down round the keel and up to the edge on its right. */
const hull = (): MeshArrays =>
	sheet(
		36,
		56,
		(u, v) => {
			const side = u * 2 - 1;
			const down = 1 - Math.abs(side);
			const bend = (down * Math.PI) / 2;
			const [top, low] = [sheer(v), keel(v)];
			// The bow and the stern rake outward over the water.
			const rake =
				0.55 * smoothstep(v, 0.8, 1) * (1 - down) - 0.3 * smoothstep(v, 0.2, 0) * (1 - down);
			return [
				Math.sign(side) * beam(v) * Math.cos(bend) ** 0.6,
				top + (low - top) * Math.sin(bend) ** 1.5,
				-HALF + 2 * HALF * v + rake,
			];
		},
		(u, v) => [v * 2 * HALF, u * 4.2],
	);

/** The materials: painted planks, bare wood and canvas, each made in code. */
function surfaces({ materials, textures }: SketchContext) {
	/** Planks a sixth of the texture wide, with dark seams and grain along them. */
	const planks = (paint: readonly [number, number, number], worn: number) =>
		textureSet(textures, 512, (u, v, out) => {
			const row = Math.floor(v * 6);
			const across = v * 6 - row;
			const seam = Math.min(smoothstep(across, 0, 0.05), smoothstep(across, 1, 0.95));
			const grain = noise.fbm2(u * 5 + row * 7, v * 90, 4, 5);
			const age = smoothstep(noise.fbm2(u * 4 + row, v * 6, 4, 4), 0.1, 0.32) * worn;
			const tone = 0.93 + 0.22 * grain + 0.1 * noise.value2(row * 3.7, 0.5);
			const wood = [0.42, 0.3, 0.2];
			[out.r, out.g, out.b] = paint.map(
				(c, k) => lerp(c, wood[k] as number, age) * tone * (0.35 + 0.65 * seam),
			) as [number, number, number];
			out.height = 2.5 * seam + 1.2 * grain - 0.8 * age;
			out.roughness = 0.42 + 0.35 * age + 0.15 * grain;
			out.occlusion = 0.5 + 0.5 * seam;
		});
	const canvas = textureSet(textures, 512, (u, v, out) => {
		// Panels of cloth, sewn with a doubled seam that lets less light through.
		const panel = (v * 5) % 1;
		const seam = Math.max(smoothstep(panel, 0.045, 0.02), 0);
		const weave = noise.value2(u * 128, v * 128, 128) * 0.5;
		const stain = noise.fbm2(u * 3, v * 3, 5, 3);
		const tone = 0.95 + 0.05 * weave + 0.12 * stain - 0.22 * seam;
		[out.r, out.g, out.b] = [0.93 * tone, 0.86 * tone, 0.72 * tone];
		out.height = 1.4 * seam + 0.5 * weave + 3 * stain;
		out.roughness = 0.92;
		out.occlusion = 1;
	});
	return {
		hull: materials.standard({ ...planks([0.8, 0.78, 0.72], 0.75), roughness: 1, metalness: 0 }),
		band: materials.standard({ ...planks([0.1, 0.2, 0.24], 0.4), roughness: 1, metalness: 0 }),
		wood: materials.standard({ ...planks([0.5, 0.33, 0.19], 0.35), roughness: 1, metalness: 0 }),
		glass: materials.standard({ color: '#0a1014', roughness: 0.06 }),
		rope: materials.standard({ color: '#6d5f49', roughness: 0.95 }),
		sail: materials.standard({
			...canvas,
			roughness: 1,
			doubleSided: true,
			diffuseTransmission: 0.5,
			diffuseTransmissionColor: [1, 0.86, 0.62],
		}),
	};
}

/** The boat in the scene: `update` floats it on the sea. */
export interface Boat {
	readonly group: Group;
	update(dt: number): void;
}

/** Builds the boat, and floats it at a place with its bow toward `heading`. */
export function createBoat(ctx: SketchContext, ocean: Ocean, heading: number): Boat {
	const { scene, geometry } = ctx;
	const group = scene.createGroup();
	const look = surfaces(ctx);
	const add = (arrays: MeshArrays, material: Material, levels?: false) =>
		scene.createMesh({
			mesh: geometry.fromArrays(levels === false ? { ...arrays, levels } : arrays),
			material,
			parent: group,
			castShadows: true,
			receiveShadows: true,
		});
	const z = (t: number) => -HALF + 2 * HALF * t;
	add(hull(), look.hull);
	add(
		sheet(
			8,
			40,
			(u, t) => {
				const side = 1 - u * 2;
				return [side * (beam(t) - 0.02), sheer(t) - 0.14 + 0.07 * (1 - side * side), z(t)];
			},
			(u, t) => [t * 2 * HALF, u * 2.4],
		),
		look.wood,
	);
	// The rail stands on the hull's edge, and a painted band runs under it.
	for (const side of [-1, 1]) {
		const edge = (out: number, y: number, t: number): readonly [number, number, number] => {
			const rake = 0.55 * smoothstep(t, 0.8, 1) - 0.3 * smoothstep(t, 0.2, 0);
			return [side * (beam(t) + out), sheer(t) + y, z(t) + rake];
		};
		const strip = (points: readonly (readonly [number, number])[], material: Material) =>
			add(
				sheet(
					points.length - 1,
					48,
					(u, t) => {
						const k = Math.round((side > 0 ? 1 - u : u) * (points.length - 1));
						const [out, y] = points[k] as readonly [number, number];
						return edge(out, y, t);
					},
					(u, t) => [t * 2 * HALF, u * 0.4],
				),
				material,
			);
		strip(
			[
				[-0.07, -0.16],
				[-0.07, 0.07],
				[0.05, 0.07],
				[0.05, -0.01],
				[0.02, -0.01],
			],
			look.wood,
		);
		strip(
			[
				[0.025, -0.01],
				[0.022, -0.17],
			],
			look.band,
		);
	}
	const wood = new Builder();
	// The transom closes the stern, and the cabin stands before the mast's foot.
	wood.box([-0.78, sheer(0) - 0.66, z(0) - 0.24], [0.78, sheer(0) + 0.05, z(0) - 0.05]);
	wood.box([-0.72, 0.6, -0.9], [0.72, 1.32, 1.25]).box([-0.8, 1.32, -1], [0.8, 1.39, 1.35]);
	wood.box([-0.36, 0.6, -2.9], [0.36, 0.86, -1.6]).box([-0.05, 0.7, -4.4], [0.05, 1.5, -4.2]);
	wood.box([-0.04, 1.42, -4.35], [0.04, 1.49, -3]);
	wood.turn(
		[0, 0.7, 1.75],
		[
			[0.1, 0],
			[0.095, 3],
			[0.075, 7],
			[0.045, 8.9],
			[0, 8.95],
		],
		14,
	);
	add(wood.arrays(1.4), look.wood);
	const spar = (
		from: readonly number[],
		to: readonly number[],
		radius: number,
		material: Material,
	) => {
		const way = [0, 1, 2].map((k) => (to[k] as number) - (from[k] as number));
		const long = Math.hypot(...way);
		const pole = new Builder().turn(
			[0, 0, 0],
			[
				[radius, 0],
				[radius, long],
			],
			8,
		);
		const mesh = add(pole.arrays(), material);
		const turn = quat.rotationTo(
			quat.create(),
			[0, 1, 0],
			way.map((c) => c / long) as [number, number, number],
		);
		mesh.setPosition(from[0] as number, from[1] as number, from[2] as number);
		mesh.setRotation(turn[0], turn[1], turn[2], turn[3]);
	};
	const [head, peak, tack, clew] = [
		[0, 7.1, 1.65],
		[0.75, 8.7, -1.35],
		[0, 2.05, 1.62],
		[1.15, 2.2, -3.5],
	] as const;
	spar(tack, clew, 0.05, look.wood);
	spar(head, peak, 0.04, look.wood);
	spar([0, 1.25, 4.55], [0, 1.55, 6.2], 0.055, look.wood);
	for (const [to, from] of [
		[
			[0, 1.55, 6.15],
			[0, 9.2, 1.75],
		],
		[
			[-1.35, 0.9, 1.2],
			[0, 7.4, 1.75],
		],
		[
			[1.35, 0.9, 1.2],
			[0, 7.4, 1.75],
		],
		[
			[0, 1.1, -4.6],
			[0.7, 8.6, -1.3],
		],
	] as const)
		spar(from, to, 0.011, look.rope);
	const windows = new Builder();
	for (const side of [-1, 1])
		for (const at of [-0.45, 0.2, 0.85])
			windows.box([side * 0.727 - 0.006, 0.98, at - 0.17], [side * 0.727 + 0.006, 1.2, at + 0.17]);
	add(windows.arrays(), look.glass);

	/** A sail between four corners, whose belly the wind fills. */
	const sail = (corners: readonly [Point, Point, Point, Point], belly: number) => {
		const [a, b, c, d] = corners;
		return sheet(
			28,
			28,
			(u, v) => {
				const at = [0, 1, 2].map((k) =>
					lerp(lerp(a[k] as number, b[k] as number, u), lerp(d[k] as number, c[k] as number, u), v),
				);
				// The deepest part lies toward the mast, and folds run from the corners.
				const full = Math.sin(Math.PI * u ** 0.8) * Math.sin(Math.PI * (0.12 + 0.8 * v));
				const folds =
					0.018 * Math.sin(v * 34 + u * 9) * u * (1 - v) + 0.02 * noise.fbm2(u * 5, v * 5, 3);
				return [(at[0] as number) + belly * full + folds, at[1] as number, at[2] as number];
			},
			(u, v) => [u * 1.6, v * 1.6],
		);
	};
	// The folds are finer than the planner's coarser levels keep, and only two sails draw.
	add(sail([tack, clew, peak, head], 0.62), look.sail, false);
	add(
		sail(
			[
				[0, 1.6, 6.05],
				[0.95, 1.75, 2.1],
				[0.05, 8.3, 2],
				[0.03, 8.5, 2.15],
			],
			0.5,
		),
		look.sail,
		false,
	);

	const turn = quat.create();
	const [cos, sin] = [Math.cos(heading), Math.sin(heading)];
	/** The sea's height at a place on the boat, `along` toward the bow and `aside` to its left. */
	const under = (along: number, aside: number) =>
		ocean.heightAt(sin * along + cos * aside, cos * along - sin * aside);
	let [height, pitch, roll] = [0, 0, 0];
	let started = false;
	return {
		group,
		update(dt) {
			const [bow, stern, left, right] = [
				under(3.2, 0),
				under(-3.2, 0),
				under(0, 1.3),
				under(0, -1.3),
			];
			// The hull's weight holds it back, so it follows the sea a little late and never jerks.
			const share = started ? 1 - Math.exp(-dt * 2.6) : 1;
			started = true;
			height = lerp(height, (bow + stern + left + right) / 4, share);
			pitch = lerp(pitch, Math.atan2(stern - bow, 6.4), share);
			roll = lerp(roll, 0.5 * Math.atan2(left - right, 2.6) - 0.1, share);
			quat.fromEuler(turn, pitch, heading, roll, 'YXZ');
			group.setPosition(0, height - 0.26, 0);
			group.setRotation(turn[0], turn[1], turn[2], turn[3]);
		},
	};
}
