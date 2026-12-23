// The bougainvillea that climbs some of the island's house fronts: woody stems from the ground, and
// masses of small pointed leaves with clusters of papery flowers, which stand out from the wall and
// thin toward their rims. The plant stands in its own frame, with the wall's face at z = 0.
import { type Build, build } from './kit';

type Color = readonly [number, number, number];

/** A mass of the plant: its middle, its half sizes and its share of flowers. */
interface Mass {
	readonly at: readonly [number, number, number];
	readonly half: readonly [number, number, number];
	readonly flowers: number;
}

const MASSES: readonly Mass[] = [
	{ at: [-0.95, 1.5, 0.1], half: [0.42, 0.7, 0.2], flowers: 0.2 },
	{ at: [-0.75, 2.75, 0.16], half: [0.62, 0.62, 0.32], flowers: 0.5 },
	{ at: [-0.15, 3.55, 0.2], half: [0.85, 0.5, 0.4], flowers: 0.62 },
	{ at: [0.75, 3.9, 0.16], half: [0.72, 0.36, 0.32], flowers: 0.5 },
	{ at: [1.35, 3.45, 0.14], half: [0.36, 0.55, 0.24], flowers: 0.68 },
	{ at: [0.35, 2.9, 0.12], half: [0.4, 0.5, 0.22], flowers: 0.3 },
	{ at: [-1.3, 3.35, 0.12], half: [0.34, 0.45, 0.24], flowers: 0.42 },
];
/** The stems, each as the points that it climbs through and its thickness at the foot, in meters. */
const STEMS: readonly { at: readonly (readonly [number, number, number])[]; thick: number }[] = [
	{
		at: [
			[-1.05, 0, 0.12],
			[-1.0, 0.7, 0.07],
			[-1.08, 1.4, 0.06],
			[-0.8, 2.3, 0.08],
			[-0.3, 3.3, 0.1],
		],
		thick: 0.034,
	},
	{
		at: [
			[-1.0, 0, 0.09],
			[-1.12, 0.8, 0.05],
			[-0.95, 1.7, 0.05],
			[-1.2, 2.6, 0.06],
			[-1.3, 3.3, 0.06],
		],
		thick: 0.022,
	},
	{
		at: [
			[-0.8, 2.3, 0.08],
			[-0.1, 2.8, 0.05],
			[0.6, 3.5, 0.07],
			[1.3, 3.6, 0.08],
		],
		thick: 0.016,
	},
];

const LEAVES: readonly Color[] = [
	[0.075, 0.15, 0.04],
	[0.1, 0.19, 0.05],
	[0.055, 0.115, 0.035],
];
const PETALS: readonly Color[] = [
	[0.5, 0.045, 0.25],
	[0.6, 0.085, 0.32],
	[0.42, 0.035, 0.2],
];
const BARK: Color = [0.16, 0.12, 0.085];

/** A steady run of numbers from 0 to 1. */
function steady(seed: number): () => number {
	let state = seed;
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 4294967296;
	};
}

/**
 * The plant's mesh with `leaves` leaves and flowers, each `size` times its true size. Fewer and larger
 * ones keep the same cover for a far view.
 */
export function bougainvillea(leaves: number, size = 1): Build {
	const b = build();
	const next = steady(97);
	const total = MASSES.reduce((sum, { half }) => sum + half[0] * half[1], 0);
	/** Adds one leaf from its foot along `way`, bent about its middle rib, facing `face`. */
	const leaf = (
		foot: readonly number[],
		way: readonly number[],
		face: readonly number[],
		long: number,
		wide: number,
		color: Color,
	): void => {
		const [fx, fy, fz] = foot as [number, number, number];
		const [wx, wy, wz] = way as [number, number, number];
		const [nx, ny, nz] = face as [number, number, number];
		const [sx, sy, sz] = [wy * nz - wz * ny, wz * nx - wx * nz, wx * ny - wy * nx];
		const at = b.positions.length / 3;
		const bend = wide * 0.3;
		const [m, w] = [long * 0.42, wide / 2];
		b.positions.push(
			fx,
			fy,
			fz,
			fx + wx * m + sx * w + nx * bend,
			fy + wy * m + sy * w + ny * bend,
			fz + wz * m + sz * w + nz * bend,
			fx + wx * long,
			fy + wy * long,
			fz + wz * long,
			fx + wx * m - sx * w + nx * bend,
			fy + wy * m - sy * w + ny * bend,
			fz + wz * m - sz * w + nz * bend,
		);
		for (let k = 0; k < 4; k++) {
			b.colors.push(color[0], color[1], color[2]);
			b.uvs.push(0, 0);
		}
		b.indices.push(at, at + 2, at + 1, at, at + 3, at + 2);
	};
	const unit = (x: number, y: number, z: number): [number, number, number] => {
		const l = Math.hypot(x, y, z) || 1;
		return [x / l, y / l, z / l];
	};
	for (const { at, half, flowers } of MASSES) {
		const count = Math.round((leaves * half[0] * half[1]) / total);
		for (let k = 0; k < count; k++) {
			// Most leaves stand near the mass's skin, where the light is, and none behind the wall.
			const a = next() * Math.PI * 2;
			const up = next() * 2 - 1;
			const flat = Math.sqrt(1 - up * up);
			const out = [flat * Math.cos(a), up, Math.abs(flat * Math.sin(a))] as const;
			const deep = 0.45 + 0.6 * next() ** 0.6;
			const lump = 0.82 + 0.3 * Math.sin(out[0] * 5 + at[0] * 9) * Math.sin(out[1] * 6 + at[1] * 5);
			const foot = [
				at[0] + out[0] * half[0] * deep * lump,
				at[1] + out[1] * half[1] * deep * lump,
				Math.max(0.02, at[2] * 0.4 + out[2] * half[2] * deep * lump),
			];
			const face = unit(
				out[0] + next() - 0.5,
				out[1] + 0.35 + next() - 0.5,
				out[2] + 0.5 + next() * 0.5,
			);
			const lean = unit(next() - 0.5, -0.45 + next() * 0.5, next() * 0.5);
			const dot = lean[0] * face[0] + lean[1] * face[1] + lean[2] * face[2];
			const way = unit(lean[0] - face[0] * dot, lean[1] - face[1] * dot, lean[2] - face[2] * dot);
			// Leaves deep in the mass get less light, and flowers open only at its skin.
			const light = 0.5 + 0.5 * Math.min(1, deep);
			const pick = (from: readonly Color[]): Color => {
				const c = from[Math.floor(next() * from.length)] as Color;
				return [c[0] * light, c[1] * light, c[2] * light];
			};
			const gathered =
				0.5 + 0.5 * Math.sin((foot[0] as number) * 7.3 + 1) * Math.sin((foot[1] as number) * 6.1);
			if (deep > 0.72 && next() < flowers * 1.7 * gathered) {
				// Three papery petals stand around each small flower.
				const color = pick(PETALS);
				const side = unit(
					way[1] * face[2] - way[2] * face[1],
					way[2] * face[0] - way[0] * face[2],
					way[0] * face[1] - way[1] * face[0],
				);
				for (let petal = 0; petal < 3; petal++) {
					const t = (petal / 3) * Math.PI * 2;
					const [c, s] = [Math.cos(t), Math.sin(t)];
					const along = unit(
						way[0] * c + side[0] * s + face[0] * 0.5,
						way[1] * c + side[1] * s + face[1] * 0.5,
						way[2] * c + side[2] * s + face[2] * 0.5,
					);
					leaf(foot, along, face, 0.045 * size, 0.036 * size, color);
				}
			} else
				leaf(
					foot,
					way,
					face,
					(0.05 + next() * 0.03) * size,
					(0.03 + next() * 0.016) * size,
					pick(LEAVES),
				);
		}
	}
	for (const { at, thick } of STEMS) {
		const sides = 6;
		const first = b.positions.length / 3;
		at.forEach(([x, y, z], k) => {
			const r = thick * (1 - (0.65 * k) / (at.length - 1));
			for (let j = 0; j < sides; j++) {
				const a = (j / sides) * Math.PI * 2;
				b.positions.push(x + Math.cos(a) * r, y, z + Math.sin(a) * r);
				b.colors.push(BARK[0], BARK[1], BARK[2]);
				b.uvs.push(0, 0);
			}
			if (k === 0) return;
			for (let j = 0; j < sides; j++) {
				const n = (j + 1) % sides;
				const [p, q] = [first + (k - 1) * sides + j, first + (k - 1) * sides + n];
				b.indices.push(p, p + sides, q, q, p + sides, q + sides);
			}
		});
	}
	return b;
}
