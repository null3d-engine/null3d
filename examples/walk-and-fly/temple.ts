// The ruined temple of the first-person demo, at the edge of a dry wood. Its steps, its floor and its
// walls wear scanned stone, worn round at the edges and patched with moss. Fluted columns stand in
// two rows, some of them broken, with their drums on the floor. Olive trees, cypresses and holm oaks
// stand round it, and shrubs and grass grow in the cracks; at Low the trees and rocks within 50 m
// of the camera draw alone.
import {
	type InstanceBatch,
	type MeshArrays,
	math,
	type PerspectiveCamera,
	type SketchContext,
} from '@null3d/engine';
import { createWind } from '@null3d/wind';
import { Builder } from '../lib/builder';
import { loadFlora } from '../lib/flora';
import { Noise } from '../lib/procedural';
import { loadGardenScans, loadTownScans, scanSurface } from '../lib/scans';
import { createSway } from '../lib/sway';
import { mossyStone, scatter, standRocks } from '../lib/wild';

/** Columns along each side, how far apart, and which of them stand broken. */
const [ROW, GAP, BROKEN] = [7, 3.2, [2, 9, 12]];
/** The height of the floor, and the places of the braziers on it. */
export const FLOOR = 0.9;
export const BRAZIERS = [
	[-1.7, -5],
	[1.7, -5],
	[-1.7, 5],
	[1.7, 5],
] as const;
/** The distance within which Low draws the trees and rocks, in meters. */
const LOW_REACH = 50;
const noise = new Noise(31);

/** A block whose edges are worn: each corner steps back by its own amount. */
function block(wall: Builder, low: readonly number[], high: readonly number[], wear = 0.035): void {
	const [x, y, z] = low as [number, number, number];
	const [X, Y, Z] = high as [number, number, number];
	const w = wear * math.randFloat(0.6, 1.5);
	// The sides, the top, and a slope along each upper edge between them.
	wall
		.face([x, y, Z], [X, y, Z], [X, Y - w, Z], [x, Y - w, Z])
		.face([X, y, z], [x, y, z], [x, Y - w, z], [X, Y - w, z])
		.face([X, y, Z], [X, y, z], [X, Y - w, z], [X, Y - w, Z])
		.face([x, y, z], [x, y, Z], [x, Y - w, Z], [x, Y - w, z])
		.face([x + w, Y, Z - w], [X - w, Y, Z - w], [X - w, Y, z + w], [x + w, Y, z + w])
		.face([x, y, z], [X, y, z], [X, y, Z], [x, y, Z])
		.face([x, Y - w, Z], [X, Y - w, Z], [X - w, Y, Z - w], [x + w, Y, Z - w])
		.face([X, Y - w, z], [x, Y - w, z], [x + w, Y, z + w], [X - w, Y, z + w])
		.face([X, Y - w, Z], [X, Y - w, z], [X - w, Y, z + w], [X - w, Y, Z - w])
		.face([x, Y - w, z], [x, Y - w, Z], [x + w, Y, Z - w], [x + w, Y, z + w]);
}

/** A course of blocks along x or z, each with a length and a small step of its own. */
function course(
	wall: Builder,
	low: readonly [number, number, number],
	high: readonly [number, number, number],
	along: 0 | 2,
	length: number,
): void {
	for (let at = low[along]; at < high[along] - 0.05; ) {
		const next = Math.min(at + length * math.randFloat(0.75, 1.25), high[along]);
		const end = high[along] - next < length * 0.3 ? high[along] : next;
		const step = math.randFloat(-0.012, 0.012);
		const [a, b] = [[...low], [...high]] as [number[], number[]];
		a[along] = at + 0.004;
		b[along] = end - 0.004;
		b[1] = (b[1] as number) + step;
		block(wall, a, b);
		at = end;
	}
}

/**
 * A fluted shaft of a height, with a broken top where it asks for one. It stands on y = 0, and its
 * foot is closed.
 */
function shaft(height: number, broken: boolean, seed: number): MeshArrays {
	const [sides, rows, flutes] = [120, broken ? 26 : 22, 20];
	const positions: number[] = [];
	const indices: number[] = [];
	for (let r = 0; r <= rows + 2; r++) {
		// The first and the last row lie on the middle line, and close the foot and the top.
		const t = math.clamp((r - 1) / rows, 0, 1);
		// The shaft swells a little and narrows toward its top.
		const radius = 0.47 - 0.075 * t ** 1.6;
		for (let s = 0; s <= sides; s++) {
			const a = (s / sides) * Math.PI * 2;
			const [c, i] = [Math.cos(a), Math.sin(a)];
			const cup = 0.026 * Math.abs(Math.sin((a * flutes) / 2)) ** 0.6;
			const chip = Math.max(noise.fbm3(c * 2.4 + seed * 7, t * height * 1.3, i * 2.4, 3) - 0.16, 0);
			const out = r === 0 || r > rows + 1 ? 0 : radius - 0.026 + cup - 0.12 * chip;
			// A broken top slopes and is jagged.
			const torn = broken ? 0.36 * c + 0.3 * noise.fbm3(c * 2 + seed, i * 2, seed, 3) : 0;
			positions.push(c * out, t * height + torn * t ** 6, i * out);
			if (r > rows + 1 || s === sides) continue;
			const at = r * (sides + 1) + s;
			indices.push(at, at + sides + 1, at + 1, at + 1, at + sides + 1, at + sides + 2);
		}
	}
	return {
		positions: new Float32Array(positions),
		indices: new Uint32Array(indices),
		computeNormals: true,
	};
}

/** Builds the temple and what grows round it. Gives the step of the plants in the wind. */
export async function createTemple(ctx: SketchContext, camera: PerspectiveCamera) {
	const { scene, geometry, materials, quality } = ctx;
	const wind = createWind(ctx, { camera, box: 60, air: { speed: 1.6 } });
	const sway = createSway(ctx, { wind, swayDistance: 50 });
	const [town, garden, flora] = await Promise.all([
		loadTownScans(ctx),
		loadGardenScans(ctx),
		loadFlora(ctx, sway, ['olive', 'cypress', 'holm-oak', 'juniper', 'fern', 'moss-cushion']),
	]);
	const solid = { castShadows: true, receiveShadows: true };
	const moss = [0.075, 0.1, 0.022] as const;
	// Pale limestone for what was cut, and paving for the floor.
	const cut = scanSurface(ctx, town, 'plaster', {
		color: [0.47, 0.4, 0.3],
		relief: 1.6,
		drift: 0.55,
		hue: 0.5,
		top: { scan: 'soil', color: moss, amount: 0.62 },
		foot: { color: [0.2, 0.15, 0.09], climb: 0.7, base: FLOOR },
		vertexColors: false,
	});
	const paved = scanSurface(ctx, town, 'flags', {
		color: [0.37, 0.3, 0.215],
		relief: 1.5,
		drift: 0.6,
		top: { scan: 'soil', color: moss, amount: 0.3 },
		vertexColors: false,
	});

	// The three steps in courses of blocks, the paved floor, and the inner room's wall at the far end.
	math.seed(11);
	const wall = new Builder();
	for (let s = 0; s < 3; s++) {
		const [w, d, y] = [7 - s * 0.5, 14 - s * 0.5, s * 0.3];
		for (const side of [-1, 1]) {
			const [a, b] = side < 0 ? [-w, -w + 0.75] : [w - 0.75, w];
			course(wall, [a, y - 0.2, -d], [b, y + 0.3, d], 2, 1.5);
			const [c, e] = side < 0 ? [-d, -d + 0.75] : [d - 0.75, d];
			course(wall, [-w, y - 0.2, c], [w, y + 0.3, e], 0, 1.5);
		}
	}
	for (let r = 0; r < 9; r++)
		for (const side of [-1, 1]) {
			// The wall has lost its upper courses toward its outer ends.
			const reach = 4 - Math.max(r - 4, 0) * 0.55;
			const [a, b] = side < 0 ? [-reach, -0.8] : [0.8, reach];
			if (b - a > 0.4)
				course(wall, [a, FLOOR + r * 0.6, -12.5], [b, FLOOR + (r + 1) * 0.6, -11.6], 0, 1.1);
		}
	block(wall, [-1.7, FLOOR + 4.8, -12.55], [1.7, FLOOR + 5.45, -11.55]);

	// Two rows of columns: a base, a fluted shaft and a capital. Lintels join neighbors that stand
	// whole, and a drum of each broken one lies on the floor.
	const whole = (i: number) => !BROKEN.includes(i);
	const tall = geometry.fromArrays(shaft(5, false, 1));
	const drum = geometry.fromArrays(shaft(1.15, true, 5));
	const stand = (mesh: typeof tall, x: number, y: number, z: number, turn: number, lie = 0) => {
		const part = scene.createMesh({ mesh, material: cut, position: [x, y, z], ...solid });
		part.setRotationEuler(lie, turn, 0);
	};
	for (let i = 0; i < ROW * 2; i++) {
		const [x, z] = [i < ROW ? -3.6 : 3.6, ((i % ROW) - (ROW - 1) / 2) * GAP];
		block(wall, [x - 0.6, FLOOR - 0.05, z - 0.6], [x + 0.6, FLOOR + 0.2, z + 0.6]);
		wall.turn(
			[x, FLOOR + 0.2, z],
			[
				[0.56, 0],
				[0.58, 0.05],
				[0.54, 0.11],
				[0.48, 0.14],
			],
			32,
		);
		const height = math.randFloat(1, 2.8);
		if (!whole(i)) {
			stand(geometry.fromArrays(shaft(height, true, i)), x, FLOOR + 0.3, z, i);
			stand(drum, x * 0.55, FLOOR + 0.4, z + 0.9, i * 1.3, Math.PI / 2);
			continue;
		}
		stand(tall, x, FLOOR + 0.3, z, i * 0.7);
		wall.turn(
			[x, FLOOR + 5.25, z],
			[
				[0.4, 0],
				[0.44, 0.05],
				[0.62, 0.22],
				[0.64, 0.27],
			],
			32,
		);
		block(wall, [x - 0.68, FLOOR + 5.5, z - 0.68], [x + 0.68, FLOOR + 5.72, z + 0.68]);
		if (i % ROW < ROW - 1 && whole(i + 1))
			block(wall, [x - 0.5, FLOOR + 5.7, z - 0.02], [x + 0.5, FLOOR + 6.4, z + GAP - 0.02], 0.05);
	}
	scene.createMesh({ mesh: geometry.fromArrays(wall.arrays()), material: cut, ...solid });
	scene.createMesh({
		mesh: geometry.box({ width: 11.2, height: 0.3, depth: 25.2 }),
		material: paved,
		position: [0, FLOOR - 0.16, 0],
		...solid,
	});

	// Dry earth to the horizon, with stones, trees and shrubs round the temple.
	scene.createMesh({
		mesh: geometry.plane({ width: 800, height: 800 }),
		material: scanSurface(ctx, town, 'soil', {
			color: [0.25, 0.2, 0.11],
			drift: 0.7,
			relief: 1.3,
			vertexColors: false,
		}),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	const outside = (x: number, z: number) =>
		math.smoothstep(Math.max(Math.abs(x) - 7, Math.abs(z) - 14), 0.3, 2.5);
	const lie = { from: [-90, -110], to: [90, 90], ground: () => 0 } as const;
	const trees = scatter({
		...lie,
		seed: 6,
		tries: 900,
		chance: (x, z) => 0.5 * math.smoothstep(Math.max(Math.abs(x) - 7, Math.abs(z) - 14), 4, 14),
		size: [0.8, 1.35],
		sink: 0.1,
		room: 7,
	});
	const kinds = ['olive', 'cypress', 'holm-oak', 'cypress'] as const;
	const treesOf = (name: (typeof kinds)[number]) =>
		trees.filter(({ shape }) => kinds[shape % 4] === name);
	const olive = flora.stand('olive', treesOf('olive'));
	const cypress = flora.stand('cypress', treesOf('cypress'));
	const holmOak = flora.stand('holm-oak', treesOf('holm-oak'));
	const rocks = standRocks(
		ctx,
		mossyStone(ctx, garden, { color: [0.26, 0.22, 0.165], hue: 0.3 }),
		scatter({
			...lie,
			seed: 3,
			tries: 700,
			chance: (x, z) => 0.3 * outside(x, z),
			size: [0.15, 1.1],
			sink: 0.3,
			room: 2,
		}),
	);
	const juniper = flora.stand(
		'juniper',
		scatter({
			...lie,
			seed: 15,
			tries: 800,
			chance: (x, z) => 0.4 * outside(x, z),
			size: [0.4, 1],
			sink: 0.08,
			room: 2.6,
		}),
	);
	// Moss in cushions, and ferns, where the floor meets the bases and in the corners.
	const inside = { from: [-5.2, -12], to: [5.2, 12.2], ground: () => FLOOR - 0.01 } as const;
	const beside = (x: number) => math.smoothstep(Math.abs(x), 2.6, 3.2);
	const mossBeds = flora.stand(
		'moss-cushion',
		scatter({
			...inside,
			seed: 2,
			tries: 420,
			chance: (x) => 0.5 * beside(x),
			size: [0.08, 0.34],
			sink: 0.06,
			room: 0.5,
		}),
	);
	const ferns = flora.stand(
		'fern',
		scatter({
			...inside,
			seed: 5,
			tries: 150,
			chance: (x) => 0.5 * math.smoothstep(Math.abs(x), 3.9, 4.6),
			size: [0.25, 0.5],
			room: 0.6,
		}),
	);
	// At every preset the same plants stand, and the preset decides how many draw. Low draws the
	// trees and rocks within 50 m of the camera and leaves the undergrowth out, so a phone or a
	// software GPU keeps its frames and its start short. Low draws no fade band at the cutoff, so a
	// tree leaves and returns abruptly as the camera moves. A preset change during play shows or
	// hides the plants again.
	const ranged: [readonly InstanceBatch[], number][] = [
		[olive, Number.POSITIVE_INFINITY],
		[cypress, Number.POSITIVE_INFINITY],
		[holmOak, Number.POSITIVE_INFINITY],
		[rocks, 120],
		[juniper, 120],
	];
	// The juniper is undergrowth: Low hides it, and above Low it draws within 120 m like the rocks.
	const undergrowth = [...juniper, ...mossBeds, ...ferns];
	const fit = () => {
		const low = quality.preset === 'low';
		for (const [batches, far] of ranged)
			for (const batch of batches) batch.setDrawRange(0, low ? LOW_REACH : far);
		for (const batch of undergrowth) batch.setActiveCount(low ? 0 : batch.count);
	};
	fit();
	quality.onChange(fit);

	// The braziers: a bronze bowl on a stem, with coals in it.
	const bronze = materials.standard({ color: '#6b4a2a', metalness: 1, roughness: 0.38 });
	const coal = materials.standard({
		color: '#0c0908',
		emissive: '#ff5a14',
		emissiveIntensity: 1.6,
		roughness: 1,
	});
	const bowls = new Builder();
	for (const [x, z] of BRAZIERS)
		bowls.turn(
			[x, FLOOR, z],
			[
				[0.24, 0],
				[0.24, 0.05],
				[0.06, 0.12],
				[0.045, 0.7],
				[0.09, 0.78],
				[0.3, 0.9],
				[0.38, 1.04],
				[0.4, 1.06],
				[0.36, 1.05],
				[0.26, 0.96],
			],
			36,
		);
	scene.createMesh({ mesh: geometry.fromArrays(bowls.arrays()), material: bronze, ...solid });
	const beds = new Builder();
	for (const [x, z] of BRAZIERS)
		for (let k = 0; k < 14; k++) {
			const [a, r, s] = [k * 2.4, 0.07 * Math.sqrt(k), math.randFloat(0.035, 0.06)];
			const [cx, cz] = [x + Math.cos(a) * r, z + Math.sin(a) * r];
			const y = FLOOR + 1.02 - r * 0.2;
			beds.box([cx - s, y - 0.05, cz - s], [cx + s, y + s, cz + s]);
		}
	scene.createMesh({ mesh: geometry.fromArrays(beds.arrays()), material: coal });
	return {
		/** Moves the wind on. Call once a frame. */
		update() {
			wind.update();
			sway.update();
		},
	};
}
