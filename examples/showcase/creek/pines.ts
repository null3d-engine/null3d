// The pines that stand by hand, apart from the rest of the planting, so the hill's rocks can keep off
// their trunks.

/** How far a pine's trunk reaches about its foot at scale 1, in meters, the widest of the three. */
export const TRUNK = 0.66;

/**
 * The trees, by hand where the concept has them, from the references helper's planting map: each
 * one's label on the map, its place, its kind, its size and its turn about y away from showing its
 * broad side to the opening camera. The map's points come from the concept's pixels moved onto this
 * land by landmarks, then onto the ground through the opening camera. P1 is the tall pine beyond
 * the gravel's west end, P2 the tall narrow pine on the hill's top left, P3 leans over the front
 * lantern, P4 stands at the lower flight's foot with the gate's right lantern above it, its crown
 * over the steps' edge as the concept's is, and P6 at the hill's left foot. P5 stands close behind
 * the statue in the tall pine's flat-topped form, a little larger than the other tall pines and a
 * little left of the head from the opening camera, so its upper pads stand beside the head on both
 * sides and none above it. P7 and P8 are small on the right hillside, a little inside the rim, P7
 * in the tall pine's form, wider than tall; and P10 and P11 are the clipped tiny pines on the
 * gravel's moss islands.
 * A seventh number, where given, narrows the tree across its broad side to that share of its
 * model's width, its height kept: P1 stands a quarter narrower than its form, as the concept's.
 */
export const TREES: readonly (readonly [
	string,
	number,
	number,
	'pine-tall' | 'pine-narrow' | 'pine-low',
	number,
	number,
	number?,
])[] = [
	['P1', -16.2, 0, 'pine-tall', 1.065, 0.2, 0.75],
	['P2', -5.8, -16.6, 'pine-narrow', 1.03, -0.15],
	['P3', 1.6, 22.2, 'pine-low', 0.86, 0.3],
	['P4', 13.7, 8.6, 'pine-low', 0.96, -0.2],
	['P5', 8.1, -24.5, 'pine-tall', 1.12, 0.1],
	['P6', -0.2, -7.6, 'pine-low', 1, -0.25],
	['P7', 18.3, -15.3, 'pine-tall', 0.64, 0.25],
	['P8', 25.4, -1.9, 'pine-narrow', 0.43, -0.3],
	['P10', 2.3, 5.1, 'pine-low', 0.35, 0.4],
	['P11', 6.1, 7.1, 'pine-low', 0.19, -0.4],
];
