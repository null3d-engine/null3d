// The turf at the cliff's edge: a thick sod of moss that bulges over the rim and curves down over the
// rock, ragged at its foot, with dark soil under it. Grass hangs from its lip and roots from its soil.
import type { MeshArrays, SketchContext } from '@null3d/engine';
import { math } from '@null3d/engine';
import { Noise, random } from '../../lib/procedural';
import { groundHeight, streamHalf, streamZ } from './land';
import { TEXTURED_MOSS } from './stones';
import { mossyRock, type Scans, standRock } from './surfaces';

const { smoothstep } = math;
const noise = new Noise(97);

/**
 * The sod: the meters between two of its columns round the rim, how far it reaches back over the
 * ground, how far its lip stands out past the rim and how deep it hangs, each from its least to its
 * most, and how far past the creek's half width it stays.
 */
export const SOD = {
	step: 0.14,
	back: 0.55,
	out: [0.08, 0.24],
	hang: [0.12, 0.6],
	keep: 1.5,
} as const;
/**
 * Where the turf has broken away and the rock's own edge shows: the size of the noise that places the
 * gaps, in cells to a meter, and the levels between which the sod thins from whole to gone.
 */
const BREAKS = { scale: 0.42, gone: -0.27, whole: 0 } as const;
/** Where the turf has slumped and hangs in long tufts: the noise's cells to a meter, and how much longer. */
const SLUMPS = { scale: 0.6, longer: 1.6 } as const;
/** Linear color of the soil under the sod. */
const SOIL = [0.05, 0.039, 0.035] as const;

/** The grass that hangs from the lip: the blades to a meter, their length and their width. */
const HANGING = { perMeter: 46, length: [0.14, 0.5], width: 0.011 } as const;
/** The roots that hang from the soil: how many to a meter, their length and their width. */
const ROOTS = { perMeter: 4.5, length: [0.25, 1.5], width: 0.022 } as const;
/** Linear colors of the hanging grass, from fresh to straw, and of the roots. */
const GRASS = [
	[0.075, 0.09, 0.02],
	[0.082, 0.096, 0.028],
	[0.15, 0.13, 0.05],
] as const;
const ROOT = [0.07, 0.048, 0.03] as const;

/** The sod's lip at a place along the rim. */
export interface Lip {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	/** The way out from the cliff, along the ground. */
	readonly outX: number;
	readonly outZ: number;
	/** How far it stands out past the rim and how deep it hangs, in meters. */
	readonly out: number;
	readonly hang: number;
	/** How much of the sod grows here: 0 where the creek crosses the rim and where it has broken away. */
	readonly grown: number;
	/** How much longer than elsewhere the grass and the sod hang here, as a factor. */
	readonly long: number;
}

/** The sod's lip, at even steps round the rim. The last place stands one step before the first. */
export function sodLip(rim: Float32Array): Lip[] {
	const count = rim.length / 3;
	const lips: Lip[] = [];
	for (let k = 0; k < count; k++) {
		const [a, b] = [k * 3, ((k + 1) % count) * 3];
		const side = [0, 1, 2].map((c) => (rim[b + c] as number) - (rim[a + c] as number));
		const parts = Math.max(
			1,
			Math.round(Math.hypot(side[0] as number, side[2] as number) / SOD.step),
		);
		for (let part = 0; part < parts; part++) {
			const [x, y, z] = [0, 1, 2].map(
				(c) => (rim[a + c] as number) + ((side[c] as number) * part) / parts,
			) as [number, number, number];
			const reach = Math.hypot(x, z) || 1;
			const grown =
				smoothstep(
					Math.abs(z - streamZ(x)),
					streamHalf(x) * SOD.keep,
					streamHalf(x) * SOD.keep + 0.7,
				) *
				smoothstep(
					noise.value2(x * BREAKS.scale + 41, z * BREAKS.scale + 17) +
						0.18 * noise.value2(x * 2.6, z * 2.6 + 9),
					BREAKS.gone,
					BREAKS.whole,
				);
			const long =
				1 +
				SLUMPS.longer *
					smoothstep(noise.value2(x * SLUMPS.scale + 71, z * SLUMPS.scale + 29), 0.1, 0.55);
			// Broad lobes hang between places where the sod has broken away, with a ragged foot.
			const lobe = smoothstep(noise.value2(x * 0.75 + 3, z * 0.75 + 5), -0.35, 0.75);
			const ragged = 0.5 + 0.5 * noise.value2(x * 3.6 + 7, z * 3.6);
			const share = Math.min(1, 0.75 * lobe + 0.32 * ragged);
			lips.push({
				x,
				y,
				z,
				outX: x / reach,
				outZ: z / reach,
				out: (SOD.out[0] + (SOD.out[1] - SOD.out[0]) * (0.7 * lobe + 0.3 * ragged)) * grown,
				hang: (SOD.hang[0] + (SOD.hang[1] - SOD.hang[0]) * share ** 1.5) * grown * long ** 1.2,
				grown,
				long,
			});
		}
	}
	return lips;
}

/**
 * The sod's section, from the ground behind the rim, over its lip and down, to the rock under it. Each
 * point gives its place out from the rim, as shares of the reach back and of the lip's reach out, and
 * its height, in meters and as a share of how deep the sod hangs. The last share is the soil's.
 */
const SECTION = [
	{ back: 1, out: 0, lift: -0.07, drop: 0, soil: 0 },
	{ back: 0.55, out: 0, lift: 0.035, drop: 0, soil: 0 },
	{ back: 0.1, out: 0, lift: 0.075, drop: 0, soil: 0 },
	{ back: 0, out: 0.5, lift: 0.055, drop: 0.03, soil: 0 },
	{ back: 0, out: 0.85, lift: 0, drop: 0.16, soil: 0 },
	{ back: 0, out: 1, lift: 0, drop: 0.42, soil: 0 },
	{ back: 0, out: 0.98, lift: 0, drop: 0.7, soil: 0.1 },
	{ back: 0, out: 0.8, lift: 0, drop: 0.94, soil: 0.45 },
	{ back: 0, out: 0.45, lift: 0, drop: 1, soil: 1 },
	{ back: 0.5, out: 0, lift: 0, drop: 0.92, soil: 1 },
	{ back: 2, out: 0, lift: 0, drop: 0.7, soil: 1 },
] as const;

/** The least growth that the sod's mesh still covers: thin enough that its end lies in the ground. */
const SOD_ENDS = 0.08;

/** The sod's mesh round the rim, open where the creek crosses it and where the turf has broken away. */
export function sodArrays(lips: readonly Lip[]): MeshArrays {
	const rows = SECTION.length;
	const positions = new Float32Array(lips.length * rows * 3);
	const colors = new Float32Array(positions.length);
	const indices: number[] = [];
	lips.forEach(({ x, y, z, outX, outZ, out, hang, grown }, k) => {
		SECTION.forEach((point, row) => {
			const at = (k * rows + row) * 3;
			const reach = point.out * out - point.back * SOD.back;
			const [px, pz] = [x + outX * reach, z + outZ * reach];
			// Small humps, so no smooth roll runs round the rim.
			const hump = 0.05 * grown * noise.value3(px * 4.2, y * 4.2 - point.drop * 3, pz * 4.2);
			const over = point.back > 0 && point.drop === 0 ? groundHeight(px, pz) : y;
			positions[at] = px + outX * hump * (point.back > 0 ? 0 : 1);
			positions[at + 1] =
				over +
				point.lift * grown -
				0.05 * (1 - grown) -
				point.drop * hang +
				hump * (row === 0 ? 0 : 1);
			positions[at + 2] = pz + outZ * hump * (point.back > 0 ? 0 : 1);
			const shade = 0.82 + 0.36 * (0.5 + 0.5 * noise.value2(px * 2.3, pz * 2.3 + point.drop));
			for (let c = 0; c < 3; c++)
				colors[at + c] =
					shade * math.lerp(TEXTURED_MOSS[c as 0 | 1 | 2], SOIL[c as 0 | 1 | 2], point.soil);
		});
		const next = (k + 1) % lips.length;
		if ((lips[k] as Lip).grown < SOD_ENDS || (lips[next] as Lip).grown < SOD_ENDS) return;
		for (let row = 0; row < rows - 1; row++) {
			const [a, b] = [k * rows + row, next * rows + row];
			indices.push(a, b, a + 1, b, b + 1, a + 1);
		}
	});
	return { positions, colors, indices: new Uint32Array(indices), computeNormals: true };
}

/** The grass and the roots that hang over the rock, as thin tapering strips in one mesh. */
export function fringeArrays(lips: readonly Lip[]): MeshArrays {
	const next = random(131);
	const positions: number[] = [];
	const normals: number[] = [];
	const colors: number[] = [];
	const indices: number[] = [];
	/** Adds a strip along `points` that narrows to its end, facing away from the cliff. */
	const strip = (
		points: readonly (readonly [number, number, number])[],
		[outX, outZ]: readonly [number, number],
		width: number,
		color: readonly [number, number, number],
		foot: number,
	): void => {
		const first = positions.length / 3;
		points.forEach(([x, y, z], k) => {
			const t = k / (points.length - 1);
			const half = 0.5 * width * (1 - t ** 1.6) + 0.0008;
			const shade = foot + (1 - foot) * t;
			for (const hand of [-1, 1]) {
				positions.push(x - outZ * half * hand, y, z + outX * half * hand);
				normals.push(outX * 0.6, 0.8, outZ * 0.6);
				colors.push(color[0] * shade, color[1] * shade, color[2] * shade);
			}
			if (k === 0) return;
			const at = first + k * 2;
			indices.push(at - 2, at, at - 1, at - 1, at, at + 1);
		});
	};
	/** A length between two ends, with short ones the most common. */
	const lengthOf = ([least, most]: readonly [number, number]) =>
		least + (most - least) * next() ** 1.7;
	lips.forEach((lip) => {
		if (lip.grown < 0.6) return;
		// The grass gathers in tufts, with bare lip between them.
		const tuft = smoothstep(noise.value2(lip.x * 1.9 + 13, lip.z * 1.9), -0.25, 0.6);
		const blades = HANGING.perMeter * SOD.step * tuft * 1.5;
		for (let k = 0; k < Math.floor(blades + next()); k++) {
			const along = (next() - 0.5) * SOD.step * 1.6;
			const turn = (next() - 0.5) * 1.5;
			const [wayX, wayZ] = [
				lip.outX * Math.cos(turn) - lip.outZ * Math.sin(turn),
				lip.outZ * Math.cos(turn) + lip.outX * Math.sin(turn),
			];
			const length = lengthOf(HANGING.length) * lip.long;
			const out = lip.out * (0.35 + 0.6 * next());
			const [x, z] = [
				lip.x + lip.outX * out - lip.outZ * along,
				lip.z + lip.outZ * out + lip.outX * along,
			];
			// A blade springs up and out, then its own weight bows it down over the edge.
			const points = [0, 0.3, 0.62, 1].map((t): [number, number, number] => {
				const away = length * (0.62 * t - 0.12 * t * t);
				return [x + wayX * away, lip.y + 0.03 + length * (0.5 * t - 1.25 * t * t), z + wayZ * away];
			});
			strip(
				points,
				[wayX, wayZ],
				HANGING.width * (0.8 + 0.6 * next()),
				GRASS[Math.floor(next() ** 1.5 * GRASS.length)] as (typeof GRASS)[number],
				0.45,
			);
		}
		for (let k = 0; k < Math.floor(ROOTS.perMeter * SOD.step + next()); k++) {
			const length = lengthOf(ROOTS.length);
			const out = lip.out * (0.2 + 0.7 * next());
			const [sway, phase] = [0.05 + 0.07 * next(), next() * 6];
			const points = [0, 0.25, 0.5, 0.75, 1].map((t): [number, number, number] => {
				const wander = sway * (Math.sin(phase + t * 5) - Math.sin(phase)) * length;
				return [
					lip.x + lip.outX * (out - 0.12 * t * length) - lip.outZ * wander,
					lip.y - lip.hang * 0.8 - t * length,
					lip.z + lip.outZ * (out - 0.12 * t * length) + lip.outX * wander,
				];
			});
			strip(points, [lip.outX, lip.outZ], ROOTS.width * (0.6 + 0.9 * next()), ROOT, 0.8);
		}
	});
	return {
		positions: new Float32Array(positions),
		normals: new Float32Array(normals),
		colors: new Float32Array(colors),
		indices: new Uint32Array(indices),
	};
}

/** Lays the turf over the land's rim, and gives its lip. */
export function createTurf(
	{ scene, geometry, materials }: Pick<SketchContext, 'scene' | 'geometry' | 'materials'>,
	rim: Float32Array,
	scans: Scans,
): Lip[] {
	const lips = sodLip(rim);
	standRock(
		scene,
		geometry.fromArrays(sodArrays(lips)),
		mossyRock(materials, scans, { mossTile: 0.7, ledges: 1 }),
	);
	scene.createMesh({
		mesh: geometry.fromArrays(fringeArrays(lips)),
		material: materials.standard({ vertexColors: true, roughness: 0.9, doubleSided: true }),
		receiveShadows: true,
	});
	return lips;
}
