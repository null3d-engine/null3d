// The engine's warning codes: each code's title, cause and fix. A warning is a fault that the engine
// reports and draws through, unlike an error, which stops the call. It prints as
// `null3D W1440: <message>`, and the call that raised it lists it as `{ code, message }`, so a test
// asserts the code rather than a phrase of the message. The baked light guide holds the table that
// readers see. The engine's runtime code never imports this file, so no page downloads this text: it
// imports the type alone, and raises a warning through warn.ts.

/**
 * The code of an engine warning: `W` and four digits. The baked light guide lists each code's
 * cause and fix.
 *
 * @category api/engine
 */
export type WarningCode = 'W1440' | 'W1441' | 'W1442' | 'W1443' | 'W1444' | 'W1445';

/**
 * A warning that a call raised: its code, and the message that the console shows after
 * `null3D <code>: `.
 *
 * @category api/engine
 */
export interface EngineWarning {
	/** The warning's code, such as `W1441`. */
	readonly code: WarningCode;
	/** What the engine found, the object it found it in, and how to fix it. */
	readonly message: string;
}

/** One code's text for the docs. */
export interface WarningEntry {
	/** A short name for the warning. */
	title: string;
	/** What the engine found, in one or two sentences. */
	cause: string;
	/** How to fix it. */
	fix: string;
	/** Where the engine raises it. */
	raisedBy: string;
}

/** Each warning code's docs text. */
export const WARNINGS: Readonly<Record<WarningCode, WarningEntry>> = {
	W1440: {
		title: 'Zero radiance texels',
		cause:
			"A light map's radiance holds texels whose three channels are exactly zero after the load's padding. A surface whose light map coordinates land on them draws no baked light. Zero texels in unlit space between charts are normal; a zero texel inside a chart draws a black patch.",
		fix: 'Find where the zero texels lie. Re-bake the charts that hold them, or raise the padding when they lie just outside a chart. Leave zero texels between charts as they are.',
		raisedBy: 'assets.loadLightMap(), in development builds and for a load with `report: true`.',
	},
	W1441: {
		title: 'Missing light map direction',
		cause:
			"A directional light map's direction has zero-length texels under lit radiance, at the direction level that the shader reads, or its direction file holds only zero-length texels. The count includes zero texels that the load's resample makes from opposing directions. A zero-length direction under unlit radiance is normal and does not count.",
		fix: "Re-bake the direction for every lit texel. Write the direction file at half the radiance's sides, so the load does not resample it. Pass `directionCheck: 'error'` in an asset test to refuse such a map.",
		raisedBy:
			"assets.loadLightMap(), in development builds and for a load with `report: true`, unless `directionCheck` is 'off'. `directionCheck: 'error'` refuses the map with E1434 in every build.",
	},
	W1442: {
		title: 'Light map direction not unit length',
		cause:
			"A directional light map's direction file holds texels whose length lies more than 2 steps from 127, so they are not unit vectors. The engine reads the file's own texels for this check, before the load's resample shortens blended texels.",
		fix: 'Write each direction as its unit vector times 127, rounded to the nearest whole number on each axis.',
		raisedBy:
			"assets.loadLightMap(), in development builds and for a load with `report: true`, unless `directionCheck` is 'off'. `directionCheck: 'error'` refuses the map with E1434 in every build.",
	},
	W1443: {
		title: 'Light map on a missing UV set',
		cause:
			'A mesh draws with a material whose light map reads the second set of texture coordinates, and the mesh has only one set. The mesh reads its first set in place of the second, so the light map lands in the wrong place.',
		fix: 'Give the mesh a second set of texture coordinates for the light map, or load the light map with `uvSet: 0` when the first set is the one that the bake used.',
		raisedBy: 'The scene, where a mesh and a material with such a light map join.',
	},
	W1444: {
		title: 'Proof-only light map',
		cause:
			"A light map's metadata sets `proofOnly: true`. A bake marks a map that way while it checks its pipeline, before the final bake: the map does not show the scene's real light.",
		fix: 'Load the final bake, whose metadata leaves `proofOnly` out. Judge the scene only under it.',
		raisedBy: 'assets.loadLightMap(), in every build.',
	},
	W1445: {
		title: 'Light map past a memory limit',
		cause:
			"A light map's projected bytes pass the page's limit. Its two levels, with the engine memory that the page holds when the load starts, pass the memory maximum; or its GPU bytes, with the textures' bytes, pass the texture memory budget. The message names the map, the projected total and the limit.",
		fix: 'Use a smaller map, the `rgb8` encoding, or a tile of the map for each part of the scene. Raise the memory maximum or `textureMemoryMiB` only after a measurement on the device.',
		raisedBy: 'assets.loadLightMap(), in every build.',
	},
};
