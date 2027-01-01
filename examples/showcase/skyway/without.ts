// The parts of the scene that a cost run leaves out, by the address's `?without=`.

/**
 * The parts that `?without=` takes, with commas between them:
 *
 * - `towers`, `outer` and `roofs`: the near towers, the far towers and the rooftops with the
 *   setbacks above them. `neon` also takes the blade signs and the sparks.
 * - `bridges`: the covered bridges, their lift towers and their roofs in the rain.
 * - `ground`, `lamps`, `beams` and `signs`: the streets, the street lamps, the searchlights and the
 *   signs that the ground carries.
 * - `stains`, `masks`, `softlamps` and `mist`: the oil and water stains on the roads, the steel's
 *   surface masks, the lamps that cast soft shadows and the boxes of local mist over the streets.
 * - `traffic` and `roamers`: the lanes' flow and the cars that roam among them.
 * - `rain`, `lit`, `trails` and `sparks`: the rain with its splashes and vapour, the lit particles
 *   of those two, the hero car's trails and the broken sign's sparks.
 * - `shadows` and `ssr`: the sun's shadows and the screen-space reflections.
 *
 * The sky, the hero car and the lens stay.
 */
export const PARTS = [
	'towers',
	'outer',
	'roofs',
	'neon',
	'bridges',
	'ground',
	'lamps',
	'beams',
	'signs',
	'stains',
	'masks',
	'softlamps',
	'mist',
	'traffic',
	'roamers',
	'rain',
	'lit',
	'trails',
	'sparks',
	'shadows',
	'ssr',
] as const;
export type Part = (typeof PARTS)[number];

/** Reads the parts to leave out. A word that names none throws, so a cost run never times the whole scene by mistake. */
export function partsWithout(words: string | null): ReadonlySet<Part> {
	const out = new Set<Part>();
	for (const word of (words ?? '').split(',').filter(Boolean)) {
		const part = PARTS.find((name) => name === word);
		if (!part) throw new Error(`skyway: ?without= has no part "${word}". Use ${PARTS.join(', ')}.`);
		out.add(part);
	}
	return out;
}
