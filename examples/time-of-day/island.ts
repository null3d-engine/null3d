// The island of the time of day demo: a rock in the open sea with a lighthouse, two cottages, stone
// pines and shrubs. The rock is a small terrain of scanned stone and moss, boulders lie in the surf
// round it, and the sea is the water add-on's. The lamp, its beams and the windows light at dusk.
import {
	type Material,
	math,
	type PerspectiveCamera,
	type SketchContext,
	type Vec3Like,
} from '@null3d/engine';
import { createTerrain } from '@null3d/terrain';
import { createOcean } from '@null3d/water';
import { createWind } from '@null3d/wind';
import { Builder } from '../lib/builder';
import { loadFlora } from '../lib/flora';
import { Noise } from '../lib/procedural';
import {
	loadGardenScans,
	loadTownScans,
	type ScanName,
	type ScanSurface,
	scanSurface,
} from '../lib/scans';
import { createSway } from '../lib/sway';
import { GROUND_LAYERS, groundMaps, mossyStone, scatter, standRocks } from '../lib/wild';

const { smoothstep } = math;
const noise = new Noise(12);
/** The lighthouse's place, and each cottage's place and turn. */
const TOWER = [5, -5] as const;
const HOUSES = [
	[-10, 4, 0.35],
	[2.5, 11, -0.3],
] as const;
/** The path from the cottages to the lighthouse, as x and z. */
const PATH = [
	[-9, 7.4],
	[-3, 6.4],
	[2, 3],
	[5, -1.6],
] as const;

/** The island's height over the sea: a top that is nearly level, and cliffs that fall into it. */
export function rock(x: number, z: number): number {
	const a = Math.atan2(z, x);
	const reach =
		25 +
		4 * Math.sin(a * 2 + 0.6) +
		2.4 * Math.sin(a * 5 + 1) +
		1.6 * noise.fbm2(x * 0.1, z * 0.1, 3);
	const away = Math.hypot(x, z);
	const top =
		6.6 + 1.6 * noise.fbm2(x * 0.045 + 4, z * 0.045, 3) + 1.2 * (1 - smoothstep(away, 0, 12));
	const crag = 2.4 * noise.fbm2(x * 0.16, z * 0.16, 4) + 1.1 * noise.fbm2(x * 0.45, z * 0.45, 3);
	const cliff = smoothstep(away + crag * 1.3, reach - 7, reach + 1.5);
	return (
		math.lerp(top, -7, cliff) +
		crag * 0.55 * smoothstep(away, reach - 9, reach - 4) * (1 - 0.5 * cliff)
	);
}

/** How far a place lies from the path, in meters. */
function offPath(x: number, z: number): number {
	let least = 1e3;
	for (let k = 0; k < PATH.length - 1; k++) {
		const [a, b] = [PATH[k], PATH[k + 1]] as [readonly [number, number], readonly [number, number]];
		const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
		const t = math.clamp(((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz), 0, 1);
		least = Math.min(least, Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t));
	}
	return least;
}

/** Moss on the level ground, bare stone on the cliffs, and gravel on the path. */
function layers(x: number, z: number, out: number[]): void {
	const slope = Math.hypot(
		rock(x + 0.5, z) - rock(x - 0.5, z),
		rock(x, z + 0.5) - rock(x, z - 0.5),
	);
	const patch = noise.fbm2(x * 0.3, z * 0.3, 3);
	const path = 1 - smoothstep(offPath(x, z) + 0.5 * patch, 0.5, 1);
	const stone = Math.max(
		smoothstep(slope + 0.5 * patch, 0.5, 0.95),
		smoothstep(-rock(x, z), -3.4, -2),
	);
	out[0] = (1 - stone) * (1 - path);
	out[1] = 0;
	out[2] = stone * (1 - path);
	out[3] = path;
}

/** The materials that the hour lights. */
export interface Lamps {
	readonly lantern: Material;
	readonly windows: Material;
	readonly beam: Material;
}

/** Builds the island in the sea. Gives the group that carries the beams, and the frame's step. */
export async function createIsland(ctx: SketchContext, camera: PerspectiveCamera, lamps: Lamps) {
	const { scene, geometry, materials } = ctx;
	const wind = createWind(ctx, { camera, box: 160, air: { speed: 2.4 } });
	const sway = createSway(ctx, { wind, swayDistance: 130 });
	const [garden, town, flora] = await Promise.all([
		loadGardenScans(ctx),
		loadTownScans(ctx),
		loadFlora(ctx, sway, ['stone-pine', 'olive', 'juniper', 'oleander']),
	]);
	const terrain = createTerrain(ctx, {
		size: 128,
		height: rock,
		resolution: 512,
		splat: layers,
		splatResolution: 512,
		maps: groundMaps(garden),
		layers: [...GROUND_LAYERS],
		variation: { scale: 14, brightness: 0.25 },
		steepFaces: true,
		maxLevel: 4,
		camera,
	});
	const ocean = createOcean(ctx, {
		camera,
		bands: [
			{ tile: 260, height: 0.7, wind: 8, direction: 0.6, seed: 1 },
			{ tile: 58, height: 0.42, wind: 6, direction: 0.9, seed: 2 },
			{ tile: 17, height: 0.2, wind: 4, direction: 1.2, seed: 3 },
		],
		foam: 0.5,
		glow: 0.25,
		body: { color: [0.016, 0.05, 0.066], distance: 2.2 },
		material: { attenuationColor: '#2f8fa8', attenuationDistance: 3 },
	});
	standRocks(
		ctx,
		mossyStone(ctx, garden, {
			color: [0.2, 0.18, 0.15],
			top: { scan: 'moss', color: [0.07, 0.09, 0.022], amount: 0.45 },
		}),
		scatter({
			seed: 5,
			tries: 1500,
			from: [-36, -36],
			to: [36, 36],
			// The boulders of the surf stand on the shelf under it, high enough to break the waves.
			ground: (x, z) => Math.max(rock(x, z), -0.9),
			chance: (x, z) => {
				const y = rock(x, z);
				return y < 1.6 ? 0.6 * smoothstep(y, -6.6, -5) : offPath(x, z) > 1.4 ? 0.06 : 0;
			},
			size: [0.4, 2.6],
			sink: 0.35,
			room: 1.7,
			lean: 0.5,
		}),
	);
	const on = (list: readonly (readonly [x: number, z: number, size: number])[]) =>
		list.map(([x, z, size], k) => ({ x, y: rock(x, z) - 0.15, z, yaw: k * 2.3 + 0.5, size }));
	flora.stand(
		'stone-pine',
		on([
			[-15, -6, 0.72],
			[-12, -11, 0.85],
			[15, 6, 0.66],
		]),
	);
	flora.stand(
		'olive',
		on([
			[-16, 6, 0.75],
			[-3, 12.5, 0.7],
			[11, 9.5, 0.8],
			[-3, -13, 0.75],
		]),
	);
	const low = (seed: number, tries: number) =>
		scatter({
			seed,
			tries,
			from: [-24, -24],
			to: [24, 24],
			ground: rock,
			chance: (x, z) =>
				rock(x, z) > 4.6 &&
				offPath(x, z) > 1.5 &&
				Math.hypot(x - TOWER[0], z - TOWER[1]) > 4.4 &&
				HOUSES.every(([hx, hz]) => Math.hypot(x - hx, z - hz) > 5)
					? 0.5
					: 0,
			size: [0.45, 1.1],
			sink: 0.1,
			room: 2.2,
		});
	flora.stand('juniper', low(8, 130));
	flora.stand('oleander', low(19, 40));

	const solid = { castShadows: true, receiveShadows: true };
	const add = (
		mesh: Builder,
		scan: ScanName,
		look: ScanSurface,
		x: number,
		y: number,
		z: number,
		turn = 0,
	) => {
		const part = scene.createMesh({
			mesh: geometry.fromArrays(mesh.arrays()),
			material: scanSurface(ctx, town, scan, look),
			position: [x, y, z],
			...solid,
		});
		part.setRotationEuler(0, turn, 0);
	};
	const lit = (mesh: Builder, material: Material, x: number, y: number, z: number, turn = 0) => {
		scene
			.createMesh({ mesh: geometry.fromArrays(mesh.arrays()), material, position: [x, y, z] })
			.setRotationEuler(0, turn, 0);
	};

	// The lighthouse: a stone foot, a white tower with two red bands, a gallery and the lantern.
	const [tx, tz] = TOWER;
	const ty = rock(tx, tz) - 0.3;
	const foot = { color: [0.2, 0.16, 0.11], climb: 1.4, base: ty } as const;
	const wide = (y: number) => 2.15 - 0.075 * y;
	const [white, red] = [new Builder(), new Builder()];
	const bands = [0.8, 4.2, 6.6, 10, 12.4, 14.4];
	for (let k = 0; k < bands.length - 1; k++) {
		const [low_, high] = [bands[k], bands[k + 1]] as [number, number];
		(k % 2 ? red : white).turn(
			[0, 0, 0],
			[
				[wide(low_), low_],
				[wide(high), high],
			],
			48,
		);
	}
	add(white, 'plaster', { color: [0.72, 0.69, 0.62], drift: 0.35, foot }, tx, ty, tz);
	add(red, 'plaster', { color: [0.36, 0.045, 0.03], drift: 0.35 }, tx, ty, tz);
	add(
		new Builder().turn(
			[0, 0, 0],
			[
				[2.7, 0],
				[2.7, 0.7],
				[2.2, 0.85],
			],
			32,
		),
		'rubble',
		{ color: [0.36, 0.3, 0.23], foot },
		tx,
		ty,
		tz,
	);
	const iron = materials.standard({ color: '#26282b', roughness: 0.5, metalness: 0.6 });
	const metal = new Builder()
		.turn(
			[0, 14.4, 0],
			[
				[1, 0],
				[1.75, 0.15],
				[1.75, 0.3],
				[0, 0.3],
			],
			32,
		)
		.turn(
			[0, 17, 0],
			[
				[1.15, 0],
				[1.15, 0.1],
				[0.75, 0.6],
				[0.16, 0.95],
				[0.12, 1.5],
				[0, 1.6],
			],
			32,
		);
	for (let k = 0; k < 16; k++) {
		const a = (k / 16) * Math.PI * 2;
		metal.turn(
			[Math.cos(a) * 1.68, 14.7, Math.sin(a) * 1.68],
			[
				[0.025, 0],
				[0.025, 0.95],
			],
			6,
		);
		if (k % 2)
			metal.turn(
				[Math.cos(a) * 1.02, 14.7, Math.sin(a) * 1.02],
				[
					[0.035, 0],
					[0.035, 2.35],
				],
				6,
			);
	}
	for (const y of [15.2, 15.65])
		metal.turn(
			[0, y, 0],
			[
				[1.66, 0],
				[1.71, 0],
				[1.71, 0.04],
				[1.66, 0.04],
				[1.66, 0],
			],
			40,
		);
	scene.createMesh({
		mesh: geometry.fromArrays(metal.arrays()),
		material: iron,
		position: [tx, ty, tz],
		...solid,
	});
	lit(
		new Builder().turn(
			[0, 14.8, 0],
			[
				[0.55, 0],
				[0.7, 0.5],
				[0.7, 1.6],
				[0.55, 2.1],
			],
			24,
		),
		lamps.lantern,
		tx,
		ty,
		tz,
	);
	const slits = new Builder();
	for (const y of [5.4, 8.6, 11.6])
		slits.box([wide(y) - 0.12, y, -0.22], [wide(y) + 0.03, y + 0.75, 0.22]);
	lit(slits, lamps.windows, tx, ty, tz, -0.9);
	add(
		new Builder().box([1.4, 0.7, -0.55], [2.32, 2.9, 0.55]),
		'paint',
		{ color: [0.05, 0.12, 0.16] },
		tx,
		ty,
		tz,
		-0.75,
	);

	// The beams stand on the lantern and turn with their group.
	const beams = scene.createGroup({ position: [tx, ty + 15.9, tz], dynamic: true });
	const cone = geometry.cone({ radius: 6, height: 70, openEnded: true, radialSegments: 32 });
	for (const side of [-1, 1])
		scene.createMesh({
			mesh: cone,
			material: lamps.beam,
			parent: beams,
			position: [side * 35, 0, 0],
			rotation: [0, 0, side * Math.SQRT1_2, Math.SQRT1_2],
		});

	// Two cottages: whitewashed walls, tiled roofs, a chimney, a painted door and windows.
	for (const [x, z, turn] of HOUSES) {
		const y = rock(x, z) - 0.35;
		const base = { color: [0.24, 0.19, 0.13], climb: 0.8, base: y } as const;
		add(
			new Builder().box([-3.2, -1.5, -2.2], [3.2, 2.9, 2.2]).box([1.7, 3, -0.4], [2.4, 5.1, 0.4]),
			'plaster',
			{ color: [0.66, 0.62, 0.54], drift: 0.35, foot: base },
			x,
			y,
			z,
			turn,
		);
		add(
			new Builder().gable([-3.2, 2.9, -2.2], [3.2, 0, 2.2], 1.6, 0.35),
			'tile',
			{ drift: 0.4 },
			x,
			y,
			z,
			turn,
		);
		add(
			new Builder().box([-0.45, 0.3, 2.1], [0.45, 2.35, 2.26]),
			'paint',
			{ color: [0.06, 0.16, 0.2] },
			x,
			y,
			z,
			turn,
		);
		const [glass, frames] = [new Builder(), new Builder()];
		for (const wx of [-2.4, 1.3]) {
			glass.box([wx, 1.1, 2.12], [wx + 1.05, 2.2, 2.24]);
			frames
				.box([wx - 0.08, 1, 2.1], [wx + 1.13, 1.1, 2.32])
				.box([wx + 0.49, 1.1, 2.1], [wx + 0.56, 2.2, 2.27])
				.box([wx, 1.62, 2.1], [wx + 1.05, 1.68, 2.27])
				.box([wx - 0.08, 2.2, 2.1], [wx + 1.13, 2.28, 2.28]);
		}
		lit(glass, lamps.windows, x, y, z, turn);
		add(frames, 'paint', { color: [0.6, 0.57, 0.5] }, x, y, z, turn);
	}
	return {
		beams,
		ready: terrain.ready,
		update(eye: Vec3Like): void {
			terrain.update(eye);
			ocean.update();
			wind.update();
			sway.update();
		},
	};
}
