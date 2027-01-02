// The rooftop demo's scenery: the terrace with its walls, stair house, pots and posts, and the town
// that falls away behind it into the evening haze.
import type { SketchContext } from '@null3d/engine';
import { Builder } from '../lib/builder';
import { Noise, random } from '../lib/procedural';
import { CLAY_REPEAT, PLASTER_REPEAT, ROOF_REPEAT, surfaces, TILE_REPEAT } from './build';

type Surfaces = ReturnType<typeof surfaces>;
type Color = readonly [number, number, number];

const WHITE: Color = [1, 1, 1];
const IRON: Color = [0.03, 0.03, 0.035];

/** The face of the stair house that holds the door, and the top of the parapet. */
export const DOOR = { x: 3.35, z: -1.6, head: 2.2 } as const;
export const PARAPET = 0.95;

/** Builds the terrace: its floor, its parapet, the stair house, the posts, the pots and a basket. */
function terrace(ctx: SketchContext, look: Surfaces): void {
	const { scene, geometry } = ctx;
	const add = (
		mesh: Builder,
		material: Surfaces['plaster'],
		...uv: Parameters<Builder['arrays']>
	) =>
		scene.createMesh({
			mesh: geometry.fromArrays(mesh.arrays(...uv)),
			material,
			castShadows: true,
			receiveShadows: true,
		});
	add(new Builder().box([-5.2, -0.3, -4.4], [6.2, 0, 6]), look.floor, TILE_REPEAT);

	const walls = new Builder();
	walls.box([-5.2, 0, -4.4], [2, PARAPET - 0.06, -4.16]);
	walls.box([-5.2, 0, -4.16], [-4.96, PARAPET - 0.06, 6]);
	// The stair house, with the door's opening left between its two halves.
	const [l, r] = [DOOR.x - 0.48, DOOR.x + 0.48];
	walls.box([2, 0, -4.4], [l, 3, DOOR.z]).box([r, 0, -4.4], [6.2, 3, DOOR.z]);
	walls.box([l, 2.08, -4.4], [r, 3, DOOR.z]).box([l, 0, -4.4], [r, 2.08, DOOR.z - 0.22]);
	// The town side of the house below the terrace, and a chimney with a cap on it.
	walls.box([-5.2, -8, -4.4], [6.2, -0.3, 6]);
	walls.box([4.9, 3, -3.6], [5.45, 4.35, -3.05]);
	add(walls, look.plaster, PLASTER_REPEAT);

	const roof = new Builder();
	roof.gable([2, 3, -4.4], [6.2, 3, DOOR.z], 0.75, 0.22);
	roof.gable([4.85, 4.35, -3.65], [5.5, 4.35, -3], 0.2, 0.05);
	add(roof, look.roof, ROOF_REPEAT);
	// Coping of clay tiles on the parapet, each a little out of line with the next.
	const next = random(21);
	const coping = new Builder();
	const cope = (x: number, z: number, along: 'x' | 'z') => {
		const [skew, tone] = [(next() - 0.5) * 0.012, 0.75 + next() * 0.35];
		coping.shade = [0.55 * tone, 0.3 * tone, 0.19 * tone];
		const [a, b] = along === 'x' ? [0.148, 0.17] : [0.17, 0.148];
		coping.box([x - a, PARAPET - 0.06, z - b + skew], [x + a, PARAPET + skew, z + b + skew]);
	};
	for (let x = -4.72; x < 1.9; x += 0.3) cope(x, -4.28, 'x');
	for (let z = -4.24; z < 6; z += 0.3) cope(-5.08, z, 'z');
	add(coping, look.paint);

	const door = new Builder();
	door.box([l, 0, DOOR.z - 0.2], [r, 2.08, DOOR.z - 0.14]);
	// Planks, with a rail across them at two heights.
	for (let k = 0; k < 6; k++) {
		door.box(
			[l + 0.03 + k * 0.152, 0.03, DOOR.z - 0.14],
			[l + 0.17 + k * 0.152, 2.03, DOOR.z - 0.12],
		);
	}
	door.box([l, 0.55, DOOR.z - 0.12], [r, 0.67, DOOR.z - 0.1]);
	door.box([l, 1.5, DOOR.z - 0.12], [r, 1.62, DOOR.z - 0.1]);
	add(door, look.door, [r - l, 2.08], [l, 0]);

	const wood = new Builder();
	wood.shade = IRON;
	wood.turn(
		[r - 0.12, 1.02, DOOR.z - 0.07],
		[
			[0, -0.03],
			[0.03, -0.02],
			[0.034, 0],
			[0.03, 0.02],
			[0, 0.03],
		],
	);
	// The flag's pole in the corner, and the two posts of the clothes lines, with their arms.
	wood.turn(
		[-4.7, 0, -4],
		[
			[0.03, 0],
			[0.022, 4.75],
			[0.05, 4.77],
			[0.05, 4.83],
			[0, 4.87],
		],
		12,
	);
	wood.shade = [0.2, 0.22, 0.2];
	for (const x of LINE_ENDS) {
		wood.turn(
			[x, 0, LINE_MIDDLE],
			[
				[0.09, 0],
				[0.09, 0.02],
				[0.028, 0.03],
				[0.028, LINE_TOP + 0.04],
				[0, LINE_TOP + 0.05],
			],
			12,
		);
		wood.box(
			[x - 0.02, LINE_TOP - 0.02, LINE_MIDDLE - 0.72],
			[x + 0.02, LINE_TOP + 0.02, LINE_MIDDLE + 0.72],
		);
	}
	// A basket of woven slats, for the washing.
	const basket = new Builder();
	for (let k = 0; k < 9; k++) {
		// The lowest slats took up the dirt of the floor.
		const tone = (0.85 + next() * 0.4) * Math.min(0.7 + k * 0.1, 1.1);
		basket.shade = [0.62 * tone, 0.29 * tone, 0.11 * tone];
		const [wide, y] = [0.25 + k * 0.008, k * 0.034];
		basket.turn(
			[BASKET[0], y, BASKET[1]],
			[
				[wide - 0.012, 0],
				[wide, 0.006],
				[wide, 0.027],
				[wide - 0.012, 0.033],
				[wide - 0.02, 0.02],
				[wide - 0.012, 0],
			],
			28,
		);
	}
	add(basket, look.clay, CLAY_REPEAT);
	add(wood, look.paint);
	pots(ctx, look);
}

/** The clothes lines: their posts' x, the z between the two lines, and their height. */
export const LINE_ENDS = [-3.5, 1.5] as const;
export const LINE_MIDDLE = -1.7;
export const LINE_TOP = 2.05;
const BASKET = [-0.9, -0.25] as const;

/** Clay pots with geraniums along the walls, each plant with leaves and flowers of its own. */
function pots({ scene, geometry }: SketchContext, look: Surfaces): void {
	const next = random(8);
	const [clay, plants, petals] = [new Builder(), new Builder(), new Builder()];
	const spots = [
		[-4.55, 0, -2.6, 1.15],
		[-4.6, 0, -1.75, 0.8],
		[-4.5, 0, 0.1, 1.3],
		[2.35, 0, -1.25, 1.2],
		[2.02, 0, -0.82, 0.75],
		[4.5, 0, -1.2, 1.35],
		[-2.9, PARAPET, -4.28, 0.62],
		[-2.35, PARAPET, -4.28, 0.55],
		[0.75, PARAPET, -4.28, 0.62],
	] as const;
	for (const [x, y, z, size] of spots) {
		const tone = 0.8 + next() * 0.35;
		clay.shade = [0.5 * tone, 0.23 * tone, 0.13 * tone];
		const s = size * 0.22;
		clay.turn(
			[x, y, z],
			[
				[0, 0],
				[0.62 * s, 0],
				[0.95 * s, 1.45 * s],
				[1.08 * s, 1.45 * s],
				[1.08 * s, 1.8 * s],
				[0.93 * s, 1.8 * s],
				[0.9 * s, 1.6 * s],
				[0, 1.6 * s],
			],
			24,
		);
		const soil = y + 1.6 * s;
		for (let k = 0; k < 170 * size; k++) {
			const [angle, high] = [next() * Math.PI * 2, next()];
			const wide = s * (0.5 + 1.25 * Math.sin(Math.PI * (0.18 + 0.72 * high))) * Math.sqrt(next());
			const [c, i] = [Math.cos(angle), Math.sin(angle)];
			const at = [x + c * wide, soil + high * 2.5 * s, z + i * wide] as const;
			const green = 0.55 + next() * 0.8;
			plants.shade = [0.1 * green, 0.24 * green, 0.045 * green];
			// Each leaf looks up and out of the plant, more so at the plant's sides.
			const lean = 0.35 + 0.9 * (1 - high) + next() * 0.4;
			const l = Math.hypot(lean, 1);
			const long = s * (0.36 + next() * 0.24);
			plants.leaf(
				at,
				[at[0] + (c * long) / l, at[1] - (long * lean) / l, at[2] + (i * long) / l],
				[(c * lean) / l, 1 / l, (i * lean) / l],
				long * 1.12,
				4,
			);
		}
		// Heads of flowers on stems above the leaves, each a dome of small five-petal flowers.
		for (let head = 0; head < 7 * size; head++) {
			const [angle, wide] = [next() * Math.PI * 2, s * 1.35 * Math.sqrt(next())];
			const top = [
				x + Math.cos(angle) * wide,
				soil + s * (2.9 - next() * 0.7),
				z + Math.sin(angle) * wide,
			];
			const [tx, ty, tz] = top as [number, number, number];
			plants.shade = [0.09, 0.17, 0.04];
			plants.turn(
				[tx, ty - s * 1.4, tz],
				[
					[0.012 * s, 0],
					[0.03 * s, 0.02 * s],
					[0.03 * s, 1.4 * s],
				],
				5,
			);
			for (let k = 0; k < 14; k++) {
				const up = 1 - (k / 14) * 1.15;
				const [turn, out] = [k * 2.4, Math.sqrt(1 - up * up)];
				const face = [Math.cos(turn) * out, up, Math.sin(turn) * out] as const;
				const r = s * 0.27;
				const at = [tx + face[0] * r, ty + face[1] * r, tz + face[2] * r] as const;
				const tone = 0.75 + next() * 0.4;
				petals.shade = [0.86 * tone, 0.035 * tone, 0.07 * tone];
				const [side, over] = [
					[-Math.sin(turn), 0, Math.cos(turn)],
					[-Math.cos(turn) * up, out, -Math.sin(turn) * up],
				] as const;
				for (let petal = 0; petal < 5; petal++) {
					const [a, b] = [Math.cos(petal * 1.257) * s * 0.17, Math.sin(petal * 1.257) * s * 0.17];
					const tip = [0, 1, 2].map(
						(n) => (at[n] as number) + (side[n] as number) * a + (over[n] as number) * b,
					);
					petals.leaf(at, tip as unknown as typeof at, face, s * 0.15, 1);
				}
			}
		}
	}
	for (const [mesh, material, repeat] of [
		[clay, look.clay, CLAY_REPEAT],
		[plants, look.leaf, 1],
		[petals, look.petal, 1],
	] as const)
		scene.createMesh({
			mesh: geometry.fromArrays(mesh.arrays(repeat)),
			material,
			castShadows: true,
			receiveShadows: true,
		});
}

/** A house of the town, its walls with windows and shutters: `floors` high, with its door at y 0. */
function house(width: number, depth: number, floors: number) {
	const [walls, trim, roof] = [new Builder(), new Builder(), new Builder()];
	const high = floors * 3;
	const [x, z] = [width / 2, depth / 2];
	walls.box([-x, -6, -z], [x, high, z]);
	roof.gable([-x, high, -z], [x, high, z], depth * 0.24, 0.3);
	const count = Math.max(2, Math.round(width / 2.4));
	for (let floor = 0; floor < floors; floor++)
		for (let k = 0; k < count; k++)
			for (const side of [-1, 1]) {
				const [at, y, face] = [((k + 0.5) / count - 0.5) * width, floor * 3 + 1, side * z];
				trim.shade = [0.012, 0.014, 0.02];
				trim.box([at - 0.45, y, face - 0.03], [at + 0.45, y + 1.35, face + 0.03]);
				trim.shade = (floor + k) % 3 ? [0.05, 0.12, 0.09] : [0.14, 0.09, 0.05];
				for (const s of [-1, 1])
					trim.box(
						[at + s * 0.7 - 0.23, y - 0.03, face - 0.06],
						[at + s * 0.7 + 0.23, y + 1.4, face + 0.06],
					);
			}
	return { walls, trim, roof };
}

/** The town: rows of houses down the hill, a church, and three ridges that fade into the haze. */
function town(ctx: SketchContext, look: Surfaces): void {
	const { scene, geometry, materials } = ctx;
	const next = random(12);
	const noise = new Noise(9);
	/** The hill falls from the terrace to a valley, and climbs to a ridge on the other side. */
	const ground = (x: number, z: number) => {
		const away = -z;
		const fall = -9 - 13 * Math.min(away / 70, 1);
		const climb = 52 * Math.max(0, Math.min((away - 80) / 190, 1)) ** 1.25;
		return (
			fall + climb * (0.8 + 0.2 * Math.cos(x * 0.013 + 0.6)) + noise.fbm2(x * 0.02, z * 0.02, 3) * 5
		);
	};
	const kinds = [house(8, 7, 2), house(10, 8, 3), house(6.5, 7, 3)];
	const places: number[][][] = kinds.map(() => []);
	for (let row = 0; row < 17; row++) {
		const z = -17 - row * 13 - row * row * 0.35;
		for (let x = -150 - row * 6; x < 150 + row * 6; x += 10 + next() * 6) {
			if (next() < 0.1 || (Math.abs(z + 130) < 16 && Math.abs(x + 18) < 17)) continue;
			const [px, pz] = [x + next() * 3, z + (next() - 0.5) * 7];
			const turn = (next() - 0.5) * 0.5 + (next() < 0.3 ? Math.PI / 2 : 0);
			places[Math.floor(next() * 3)]?.push([
				px,
				ground(px, pz) + next() * 1.5,
				pz,
				turn,
				0.92 + next() * 0.2,
			]);
		}
	}
	const tints: Color[] = [
		[1.05, 0.98, 0.88],
		[1.02, 0.86, 0.64],
		[0.98, 0.72, 0.56],
		[1.08, 1.05, 1],
		[0.9, 0.86, 0.8],
	];
	kinds.forEach((kind, k) => {
		const rows = places[k] as number[][];
		const parts = [
			[kind.walls, look.plaster, PLASTER_REPEAT],
			[kind.trim, look.paint, 1],
			[kind.roof, look.roof, ROOF_REPEAT],
		] as const;
		parts.forEach(([mesh, material, repeat], part) => {
			const batch = scene.createInstances(geometry.fromArrays(mesh.arrays(repeat)), rows.length, {
				material,
				colors: true,
				castShadows: true,
				receiveShadows: true,
			});
			rows.forEach(([x, y, z, turn, scale], i) => {
				batch.positions.set([x, y, z] as number[], i * 3);
				batch.rotations.set(
					[0, Math.sin((turn as number) / 2), 0, Math.cos((turn as number) / 2)],
					i * 4,
				);
				batch.scales.fill(scale as number, i * 3, i * 3 + 3);
				const [r, g, b] = part === 0 ? (tints[(i * 7) % 5] as Color) : WHITE;
				batch.colors?.set([r, g, b, 1], i * 4);
			});
			batch.markDirty();
		});
	});

	// The church: a nave, a bell tower with open arches in shade, and a roof on each.
	const [stone, tiles] = [new Builder(), new Builder()];
	const y = ground(-18, -130);
	stone.box([-27, y - 5, -138], [-13, y + 13, -124]);
	stone
		.box([-33, y - 5, -135], [-27, y + 25, -129])
		.box([-33.3, y + 24.6, -135.3], [-26.7, y + 25.2, -128.7]);
	stone.shade = [0.04, 0.04, 0.05];
	stone
		.box([-31, y + 18.5, -135.1], [-29, y + 23, -128.9])
		.box([-33.1, y + 18.5, -133], [-26.9, y + 23, -131]);
	tiles.gable([-27, y + 13, -138], [-13, y + 13, -124], 4.5, 0.5);
	tiles
		.face([-33.3, y + 25.2, -128.7], [-26.7, y + 25.2, -128.7], [-30, y + 32, -132])
		.face([-26.7, y + 25.2, -128.7], [-26.7, y + 25.2, -135.3], [-30, y + 32, -132])
		.face([-26.7, y + 25.2, -135.3], [-33.3, y + 25.2, -135.3], [-30, y + 32, -132])
		.face([-33.3, y + 25.2, -135.3], [-33.3, y + 25.2, -128.7], [-30, y + 32, -132]);
	const far = (mesh: Builder, material: Surfaces['plaster'], repeat: number) =>
		scene.createMesh({
			mesh: geometry.fromArrays(mesh.arrays(repeat)),
			material,
			castShadows: true,
			receiveShadows: true,
		});
	far(stone, look.plaster, PLASTER_REPEAT);
	far(tiles, look.roof, ROOF_REPEAT);

	// The hills. The nearest carries the last houses, and each one behind it stands higher.
	const hill = materials.standard({ vertexColors: true, roughness: 1 });
	for (const [away, high, seed] of [
		[300, 66, 1],
		[640, 120, 4],
		[1200, 230, 7],
	] as const) {
		const slope = new Builder();
		const at = (k: number, up: number) => {
			const angle = (k / 90) * 2.4 - 1.2;
			const crest = high * (0.62 + 0.75 * noise.fbm2(k * 0.09 + seed * 9, seed, 5));
			const reach = away * (0.72 + 0.28 * up);
			return [Math.sin(angle) * reach, -22 + crest * up, -Math.cos(angle) * reach] as const;
		};
		for (let k = 0; k < 90; k++)
			for (let up = 0; up < 4; up++) {
				const tone = 0.75 + 0.5 * next();
				slope.shade = [0.13 * tone, 0.15 * tone, 0.07 * tone];
				slope.face(at(k, up / 4), at(k + 1, up / 4), at(k + 1, (up + 1) / 4), at(k, (up + 1) / 4));
			}
		scene.createMesh({ mesh: geometry.fromArrays(slope.arrays()), material: hill });
	}
	const land = new Builder();
	for (let x = -260; x < 260; x += 10)
		for (let z = 0; z > -290; z -= 10) {
			const at = (px: number, pz: number) => [px, ground(px, pz) - 0.4, pz] as const;
			const tone = 0.7 + 0.6 * next();
			land.shade = [0.15 * tone, 0.15 * tone, 0.075 * tone];
			land.face(at(x, z), at(x + 10, z), at(x + 10, z - 10), at(x, z - 10));
		}
	scene.createMesh({
		mesh: geometry.fromArrays(land.arrays()),
		material: hill,
		receiveShadows: true,
	});
}

/** Builds everything that the cloth hangs on and stands in front of. */
export function rooftop(ctx: SketchContext): void {
	const look = surfaces(ctx);
	terrace(ctx, look);
	town(ctx, look);
}
