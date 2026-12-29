/**
 * The light that comes through each plant's leaves, so a crown seen against the sky glows yellow-green
 * rather than standing black: the share that leaves the sunny side, and its linear color. Broad leaves
 * let the most through, and a cypress's scales and a pine's needles the least. The near meshes, the
 * card bake and the far cards all read this table, so they let the same light through.
 */
export const LEAF_LIGHT = {
	cypress: { share: 0.04, color: [0.62, 0.85, 0.25] },
	'stone-pine': { share: 0.08, color: [0.72, 0.9, 0.34] },
	olive: { share: 0.08, color: [0.8, 0.95, 0.5] },
	'holm-oak': { share: 0.1, color: [0.74, 1, 0.28] },
	// The flowers share the leaves' map, so the light keeps nearly all of its colors.
	oleander: { share: 0.06, color: [0.95, 1, 0.8] },
} as const satisfies Record<
	string,
	{ readonly share: number; readonly color: readonly [number, number, number] }
>;
