// The park's pine, from the null3D engine's impostors example (examples/impostors/pine.ts), MIT OR
// Apache-2.0: a trunk and four tiers of needles, 1 high, with vertex colors, at four levels of
// detail. The near pines sway in the wind, and the far forest's cards are baked from its finest level.

/** Each level's segments around a tier, its rings from the tier's base to its tip, and its error. */
const PINE_LEVELS: readonly (readonly [number, number, number])[] = [
	[40, 16, 0],
	[18, 7, 0.0102],
	[9, 3, 0.0361],
	[4, 1, 0.1368],
];
/** The trunk, then the tiers of needles: base height, radius, height and color. */
type Part = readonly [number, number, number, readonly number[]];
const PARTS: readonly Part[] = [
	[0, 0.035, 0.3, [0.16, 0.09, 0.05]],
	...[0.34, 0.27, 0.2, 0.12].map((radius, k): Part => [0.12 + k * 0.2, radius, 0.5 - k * 0.07, [0.05, 0.17, 0.08]]),
];
const TURN = Math.PI * 2;

/** A tier's radius at height `h` from its base to its tip and angle `a`: curved, in three waves. */
const edge = (radius: number, h: number, a: number) => radius * (1 - h) ** 1.5 * (1 + 0.1 * Math.sin(a * 3));

export interface PineArrays {
	positions: number[];
	colors: number[];
	indices: number[];
	computeNormals: true;
}

/** A pine 1 high at `level`, from 0 (finest) to 3 (coarsest), with its vertex colors. */
export function pineArrays(level: number): PineArrays {
	const [segments, rings] = PINE_LEVELS[Math.min(Math.max(level, 0), PINE_LEVELS.length - 1)] as readonly [number, number, number];
	const out: PineArrays = { positions: [], colors: [], indices: [], computeNormals: true };
	for (const [y, radius, height, color] of PARTS) {
		const start = out.positions.length / 3;
		for (let r = 0; r <= rings; r++)
			for (let c = 0; c <= segments; c++) {
				const [u, h] = [c / segments, r / rings];
				const [a, shade] = [u * TURN, 0.65 + 0.35 * h];
				const e = edge(radius, h, a);
				out.positions.push(Math.cos(a) * e, y + height * h, Math.sin(a) * e);
				out.colors.push(...color.map((k) => k * shade));
				const i = start + r * (segments + 1) + c;
				if (r < rings && c < segments) out.indices.push(i, i + segments + 1, i + 1, i + 1, i + segments + 1, i + segments + 2);
			}
	}
	return out;
}

/** The error of each coarser level, for a pine 1 high, which `setLevels` takes. */
export const PINE_ERRORS = PINE_LEVELS.slice(1).map((level) => level[2]);
