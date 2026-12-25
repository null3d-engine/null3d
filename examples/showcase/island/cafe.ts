// The cafes' places on the island's square: scanned tables and folding chairs, larger round tables of
// marble on an iron foot, linen cloths, canvas umbrellas, and what guests leave on a table. The
// scanned pieces join the town's other objects; the rest is built here, each one instance batch.
//
// The chairs' places come from the pieces' true sizes. Each one stands with its seat a little under
// the table's top, or pushed back and turned as someone left it, and never touches its neighbor.
import type { InstanceBatch, Material, SketchContext } from '@null3d/engine';
import type { Stand } from '../../lib/blender-models';
import { type Build, build, finish, turned } from './kit';
import { type ObjectPlaces, placeShare } from './objects';

/** Half a chair's width and half its depth, in meters. Its front points along its own +z. */
export const CHAIR_HALF = [0.24, 0.3] as const;
/** Half the side of the scanned square table, and the round table's radius, in meters. */
export const SQUARE_TABLE = 0.346;
export const ROUND_TABLE = 0.46;
/** How far a chair's front slides under the table, and how far back a guest may leave it, in meters. */
const TUCK = 0.1;
const PULLED = 0.34;
/** The height of the round table's top, in meters. */
const ROUND_TOP = 0.745;

/** A table with its chairs, as they stand on the ground. */
export interface CafeSet {
	readonly round: boolean;
	readonly table: Stand;
	readonly chairs: readonly Stand[];
	readonly cloth: boolean;
	readonly umbrella: boolean;
	readonly laid: boolean;
}

/** Sets a table with its chairs at a place on the ground. A covered one is round and has a cloth. */
export function cafeSet(
	at: { x: number; y: number; z: number },
	covered: boolean,
	umbrella = covered,
): CafeSet {
	const own = (salt: number) => placeShare(at.x, at.z, salt);
	const round = covered || own(31) > 0.45;
	const turn = own(0) * Math.PI;
	const half = round ? ROUND_TABLE : SQUARE_TABLE;
	const seats = own(32) > 0.3 ? 4 : 3;
	const chairs = Array.from({ length: seats }, (_, k): Stand => {
		const angle = turn + (k * Math.PI) / 2;
		const [left, turnedBy] = [own(33 + k), own(43 + k) - 0.5];
		const back = left * left * PULLED;
		const out = half + CHAIR_HALF[1] - TUCK + back;
		return {
			x: at.x + Math.sin(angle) * out,
			y: at.y,
			z: at.z + Math.cos(angle) * out,
			// A chair faces its table, and only one that is pushed back has the room to turn.
			yaw: angle + Math.PI + turnedBy * (0.12 + (back / PULLED) * 0.9),
			size: 1,
		};
	});
	return {
		round,
		table: { ...at, yaw: turn, size: 1 },
		chairs,
		cloth: round && (covered || own(53) > 0.4),
		umbrella,
		laid: own(54) > 0.35,
	};
}

/** Adds the scanned pieces of the sets to the town's objects. */
export function addCafes(places: ObjectPlaces, sets: readonly CafeSet[]): void {
	places['cafe-table'] = sets.filter((set) => !set.round).map((set) => set.table);
	places['cafe-chair'] = sets.flatMap((set) => set.chairs);
}

/** A round marble top with a soft rim, which stands on a turned iron column with a wide foot. */
function roundTable(sides = 40): { top: Build; foot: Build } {
	const [top, foot] = [build(), build()];
	const r = ROUND_TABLE;
	const marble = [0.62, 0.59, 0.54] as const;
	const y = ROUND_TOP;
	turned(
		top,
		0,
		0,
		[
			[0, y - 0.028],
			[r - 0.014, y - 0.028],
			[r - 0.003, y - 0.022],
			[r, y - 0.014],
			[r - 0.003, y - 0.006],
			[r - 0.012, y],
			[0, y],
		],
		sides,
		marble,
	);
	const iron = [0.045, 0.048, 0.046] as const;
	turned(
		foot,
		0,
		0,
		[
			[0.25, 0],
			[0.255, 0.018],
			[0.22, 0.032],
			[0.12, 0.05],
			[0.062, 0.085],
			[0.05, 0.13],
			[0.064, 0.15],
			[0.05, 0.17],
			[0.034, 0.21],
			[0.03, 0.4],
			[0.042, 0.42],
			[0.03, 0.44],
			[0.028, 0.62],
			[0.046, 0.665],
			[0.15, 0.7],
			[0.15, y - 0.028],
		],
		sides / 2,
		iron,
	);
	return { top, foot };
}

/** How far the round pieces' simpler forms, the plain cloth's and the plain canvas's lie off, in meters. */
const ROUND_ERROR = 0.02;
const CLOTH_ERROR = 0.05;
const CANVAS_ERROR = 0.03;
/** How far off the cups and bottles still show, in meters. */
const WARE_REACH = 90;

/** A square linen cloth over the round table, whose overhang falls in folds. */
function cloth(sides = 96, falls = 7): Build {
	const b = build();
	const half = 0.66;
	const r = ROUND_TABLE + 0.004;
	const y = ROUND_TOP + 0.004;
	const rings = falls + 3;
	for (let k = 0; k <= sides; k++) {
		const a = (k / sides) * Math.PI * 2;
		const [sin, cos] = [Math.sin(a), Math.cos(a)];
		const reach = half / Math.max(Math.abs(sin), Math.abs(cos));
		for (let ring = 0; ring < rings; ring++) {
			// The first rings lie on the table, and the rest hang over its rim.
			const fall = Math.max(0, ring - 2) / falls;
			const flat = Math.min(1, ring / 2) * r;
			const hang = (reach - r) * fall;
			// The cloth has more length around than its fall has room for, so it gathers in folds that
			// deepen toward the hem, and the corners swing out the most.
			const wave = Math.sin(a * 13 + Math.sin(a * 3) * 0.9) * 0.5 + Math.sin(a * 8 + 1.3) * 0.5;
			const bend = Math.min(1, hang / 0.05);
			const out = flat + bend * 0.012 + hang * (0.16 + 0.17 * wave);
			b.positions.push(sin * out, y - Math.max(0, hang - 0.006 * bend) * 0.965, cos * out);
			const at = flat + hang;
			b.uvs.push(0.5 + (sin * at) / (half * 2), 0.5 + (cos * at) / (half * 2));
			b.colors.push(1, 1, 1);
		}
	}
	for (let k = 0; k < sides; k++)
		for (let ring = 0; ring + 1 < rings; ring++) {
			const p = k * rings + ring;
			b.indices.push(p, p + 1, p + rings + 1, p, p + rings + 1, p + rings);
		}
	return b;
}

/** An umbrella's canvas: eight sagging panels between its ribs, a vent on top and a short valance. */
function canopy(across = 6, down = 5): Build {
	const b = build();
	const ribs = 8;
	const dome = (r0: number, y0: number, r1: number, y1: number, valance: number) => {
		const at = b.positions.length / 3;
		const rows = down + (valance > 0 ? 2 : 1);
		const columns = ribs * across;
		for (let k = 0; k <= columns; k++) {
			const a = (k / columns) * Math.PI * 2;
			const between = (k % across) / across;
			const sag = Math.sin(between * Math.PI);
			// A panel is straight from rib to rib, so its middle lies nearer the pole.
			const chord = Math.cos(Math.PI / ribs) / Math.cos((between - 0.5) * ((Math.PI * 2) / ribs));
			for (let row = 0; row < rows; row++) {
				const t = Math.min(1, row / down);
				const skirt = row > down ? valance * (1 - 0.25 * sag) : 0;
				const r = (r0 + (r1 - r0) * t) * chord;
				const drop = (y1 - y0) * t ** 1.15 - sag * 0.055 * Math.sin(t * Math.PI * 0.85) - skirt;
				b.positions.push(Math.sin(a) * r, y0 + drop, Math.cos(a) * r);
				b.uvs.push(a * r1, t * r1 + skirt);
				b.colors.push(1, 1, 1);
			}
		}
		for (let k = 0; k < columns; k++)
			for (let row = 0; row + 1 < rows; row++) {
				const p = at + k * rows + row;
				b.indices.push(p, p + 1, p + rows + 1, p, p + rows + 1, p + rows);
			}
	};
	dome(0.2, 2.72, 1.55, 2.2, 0.16);
	dome(0.02, 2.86, 0.34, 2.74, 0);
	return b;
}

/** An umbrella's wooden pole, with its ribs under the canvas and its stone foot. */
function umbrellaPole(sides = 12): Build {
	const b = build();
	const wood = [0.3, 0.2, 0.115] as const;
	turned(
		b,
		0,
		0,
		[
			[0.024, 0.04],
			[0.024, 2.84],
			[0.045, 2.87],
			[0.038, 2.92],
			[0, 2.95],
		],
		sides,
		wood,
	);
	turned(
		b,
		0,
		0,
		[
			[0.27, 0],
			[0.27, 0.05],
			[0.25, 0.075],
			[0.06, 0.1],
			[0.05, 0.2],
			[0.03, 0.21],
		],
		sides * 2,
		[0.3, 0.28, 0.25],
	);
	// Each rib runs from the pole's head to the canvas's rim, and a stretcher holds it from below.
	const bar = (from: [number, number], to: [number, number], a: number) => {
		const [sin, cos] = [Math.sin(a), Math.cos(a)];
		const w = 0.009;
		const at = b.positions.length / 3;
		for (const [r, y] of [from, to])
			for (const [u, v] of [
				[-w, -w],
				[w, -w],
				[w, w],
				[-w, w],
			] as const) {
				b.positions.push(sin * r + cos * u, y + v, cos * r - sin * u);
				b.colors.push(...wood);
				b.uvs.push(u, v);
			}
		for (let k = 0; k < 4; k++) {
			const n = (k + 1) % 4;
			b.indices.push(at + k, at + n, at + 4 + n, at + k, at + 4 + n, at + 4 + k);
		}
	};
	for (let k = 0; k < 8; k++) {
		const a = (k / 8) * Math.PI * 2;
		bar([0.03, 2.72], [1.53, 2.185], a);
		bar([0.03, 2.05], [0.8, 2.44], a);
	}
	return b;
}

/** What stands on a laid table: two cups on their saucers, a water bottle, a glass and a menu. */
function tableware(): Build {
	const b = build();
	const china = [0.72, 0.7, 0.66] as const;
	const on = (rows: readonly (readonly [number, number])[]) =>
		rows.map(([r, y]) => [r, y + ROUND_TOP + 0.007] as const);
	for (const [x, z] of [
		[0.21, 0.12],
		[-0.18, -0.19],
	] as const) {
		turned(
			b,
			x,
			z,
			on([
				[0.03, 0],
				[0.072, 0.014],
				[0.07, 0.017],
				[0, 0.008],
			]),
			20,
			china,
		);
		turned(
			b,
			x,
			z,
			on([
				[0.02, 0.009],
				[0.034, 0.03],
				[0.039, 0.062],
				[0.036, 0.062],
				[0.033, 0.05],
			]),
			16,
			china,
		);
		turned(
			b,
			x,
			z,
			on([
				[0.033, 0.05],
				[0, 0.05],
			]),
			16,
			[0.03, 0.014, 0.006],
		);
	}
	turned(
		b,
		-0.13,
		0.16,
		on([
			[0.036, 0],
			[0.038, 0.01],
			[0.038, 0.15],
			[0.03, 0.185],
			[0.014, 0.22],
			[0.013, 0.262],
			[0.016, 0.264],
			[0.016, 0.28],
			[0, 0.281],
		]),
		18,
		[0.03, 0.1, 0.05],
	);
	turned(
		b,
		0.05,
		-0.05,
		on([
			[0.05, 0],
			[0.055, 0.03],
			[0.05, 0.03],
			[0.045, 0.008],
			[0, 0.008],
		]),
		18,
		[0.33, 0.13, 0.06],
	);
	// The menu is a folded card that stands open.
	const y = ROUND_TOP + 0.007;
	for (const side of [-1, 1]) {
		const at = b.positions.length / 3;
		const [x, z] = [0.2, -0.17];
		b.positions.push(x - 0.055, y, z + side * 0.032, x + 0.055, y, z + side * 0.032);
		b.positions.push(x + 0.055, y + 0.155, z, x - 0.055, y + 0.155, z);
		for (let k = 0; k < 4; k++) {
			b.colors.push(0.5, 0.42, 0.3);
			b.uvs.push(0, 0);
		}
		if (side > 0) b.indices.push(at, at + 1, at + 2, at, at + 2, at + 3);
		else b.indices.push(at, at + 2, at + 1, at, at + 3, at + 2);
	}
	return b;
}

/** Linen with a blue band inside its hem and a weave that shows from near. */
function linenMap({ textures }: SketchContext) {
	const size = 512;
	const data = new Uint8Array(size * size * 4);
	for (let j = 0; j < size; j++)
		for (let i = 0; i < size; i++) {
			const edge = Math.min(i, j, size - 1 - i, size - 1 - j);
			const band = (edge > 26 && edge < 40) || (edge > 46 && edge < 50);
			const weave =
				0.93 +
				0.05 * Math.sin(i * 1.9) * Math.sin(j * 1.9) +
				0.03 * ((i * 7 + j * 13) % 5 === 0 ? -1 : 0);
			const at = (j * size + i) * 4;
			const tint = band ? [70, 104, 150] : [236, 230, 217];
			for (let c = 0; c < 3; c++) data[at + c] = (tint[c] as number) * weave;
			data[at + 3] = 255;
		}
	return textures.fromData({
		width: size,
		height: size,
		data,
		colorSpace: 'srgb',
		mipmaps: true,
	});
}

/** The umbrellas' canvas: bleached ecru, sand and a faded brick red. */
const CANVAS = [
	[0.66, 0.6, 0.49],
	[0.7, 0.67, 0.6],
	[0.4, 0.13, 0.08],
] as const;

/** Stands the sets' built pieces, and returns their batches. The scanned ones join the town's objects. */
export function standCafes(
	ctx: SketchContext,
	sets: readonly CafeSet[],
	marble: Material,
): InstanceBatch[] {
	const { scene, geometry, materials } = ctx;
	const made: InstanceBatch[] = [];
	const put = (
		arrays: Build,
		material: Material,
		wanted: readonly CafeSet[],
		tint?: (stand: Stand) => readonly [number, number, number],
		far?: { readonly mesh: Build; readonly error: number },
	): InstanceBatch | undefined => {
		if (wanted.length === 0) return undefined;
		const mesh = geometry.fromArrays(finish(arrays));
		if (far) mesh.setLevels([{ mesh: geometry.fromArrays(finish(far.mesh)), error: far.error }]);
		const batch = scene.createInstances(mesh, wanted.length, {
			material,
			colors: tint !== undefined,
			castShadows: true,
			receiveShadows: true,
		});
		wanted.forEach(({ table }, k) => {
			batch.positions.set([table.x, table.y, table.z], k * 3);
			batch.rotations.set([0, Math.sin(table.yaw / 2), 0, Math.cos(table.yaw / 2)], k * 4);
			batch.scales.set([1, 1, 1], k * 3);
			if (tint) batch.colors?.set([...tint(table), 1], k * 4);
		});
		batch.markDirty();
		made.push(batch);
		return batch;
	};
	const round = sets.filter((set) => set.round);
	const [table, farTable] = [roundTable(), roundTable(12)];
	put(table.top, marble, round, undefined, { mesh: farTable.top, error: ROUND_ERROR });
	const iron = materials.standard({ vertexColors: true, roughness: 0.5, metalness: 0.35 });
	put(table.foot, iron, round, undefined, { mesh: farTable.foot, error: ROUND_ERROR });
	const linen = materials.standard({
		map: linenMap(ctx),
		roughness: 0.95,
		specularIntensity: 0.25,
		doubleSided: true,
		diffuseTransmission: 0.25,
	});
	put(
		cloth(),
		linen,
		sets.filter((set) => set.cloth),
		({ x, z }) => {
			const worn = 0.72 + 0.14 * placeShare(x, z, 61);
			return [worn, worn * 0.98, worn * 0.94];
		},
		{ mesh: cloth(28, 2), error: CLOTH_ERROR },
	);
	const covered = sets.filter((set) => set.umbrella);
	const canvas = materials.standard({
		roughness: 0.9,
		specularIntensity: 0.25,
		doubleSided: true,
		diffuseTransmission: 0.35,
	});
	put(
		canopy(),
		canvas,
		covered,
		({ x, z }) =>
			CANVAS[Math.floor(placeShare(x, z, 62) * CANVAS.length)] as (typeof CANVAS)[number],
		{ mesh: canopy(2, 2), error: CANVAS_ERROR },
	);
	put(
		umbrellaPole(),
		materials.standard({ vertexColors: true, roughness: 0.6 }),
		covered,
		undefined,
		{ mesh: umbrellaPole(5), error: ROUND_ERROR },
	);
	put(
		tableware(),
		materials.standard({ vertexColors: true, roughness: 0.2, doubleSided: true }),
		sets.filter((set) => set.round && set.laid),
	)?.setDrawRange(0, WARE_REACH);
	return made;
}
