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
export type WarningCode =
	| 'W1440'
	| 'W1441'
	| 'W1442'
	| 'W1443'
	| 'W1444'
	| 'W1445'
	| 'W1446'
	| 'W1447'
	| 'W1450';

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
			"A light map's radiance holds texels whose three channels are exactly zero in holes that lit texels enclose, after the load's padding. A surface whose light map coordinates land on them draws no baked light. A hole that no mesh samples, such as gutter that charts close off, does no harm. Zero texels joined to the page's edge are gutter between charts, which is normal and raises nothing.",
		fix: "Run `bunx @null3d/cli assets lightmap-report` with a `--mesh` for each of the scene's models: it names the holes that a mesh samples. Re-bake the charts that hold them, or raise the padding when they lie just outside a chart. Leave zero texels between charts as they are.",
		raisedBy: 'assets.loadLightMap(), in development builds and for a load with `report: true`.',
	},
	W1441: {
		title: 'Missing light map direction',
		cause:
			"A directional light map's direction has zero-length texels under lit radiance, at the direction level that the shader reads, or its direction file holds only zero-length texels. A surface on such texels lights as if the light fell straight onto it, and loses the normal map's relief. The count includes zero texels that the load's resample makes from opposing directions. A zero-length direction under unlit radiance is normal and does not count.",
		fix: "Check that the bake wrote the direction for every lit texel. Write the direction file at half the radiance's sides, so the load does not resample it. Pass `directionCheck: 'error'` in an asset test to refuse such a map.",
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
			'A mesh draws with a material whose light map reads texture coordinates that the mesh lacks. A mesh with only its first set reads that set in place of the second, so the light map lands in the wrong place. A mesh with no texture coordinates draws without the light map, so the map is no light path for it.',
		fix: 'Give the mesh the set of texture coordinates that the bake used, or load the light map with `uvSet: 0` when the first set is the one that the bake used.',
		raisedBy:
			"The scene's lighting check, once for each visible mesh whose light map reads texture coordinates that the mesh lacks, on a material with a diffuse color. It runs when the setup ends and before the next frame after a change. A development build warns by default, a release build checks only with `lightingCheck: 'error'` in the options of `defineSketch()`, which throws E1439 instead, and `lightingCheck: 'off'` turns it off. `scene.lightingReport()` lists the warning in every build.",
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
			"A light map would not fit in the page's memory. Its two levels, with those of other light-map loads in progress, need more engine memory than the engine core has left under the memory maximum; or its levels, with those of other light-map loads in progress and the textures that the engine holds, take more GPU memory than the texture memory budget. The held textures count at the fewest levels that the budget can leave them, and it drops no level of a light map or of a texture made from data. An engine without a memory maximum checks the budget alone. The message names the map, the bytes it needs and the limit, and the most that the load's own arrays take on the page's JavaScript heap. These are the engine's figures: they leave out what the browser and the device hold besides, such as a driver's copy of an upload.",
		fix: 'Use a smaller map or the `rgb8` encoding, load a tile of the map for each part of the scene in turn, and destroy the light maps and data textures that the scene no longer draws. A page whose devices hold more can name a heavier quality preset, which has a larger texture memory budget. Raise the memory maximum only after a measurement on the device.',
		raisedBy: 'assets.loadLightMap(), in every build.',
	},
	W1446: {
		title: 'Mesh with no light',
		cause:
			'A visible mesh has no light path, so it draws black. Its material is not unlit, lets no light through, and has no emissive color and no light map that it can use. No environment, probe or scene light reaches a part of it that carries its color. A metal takes nothing from a light map, and a dielectric with `environmentDiffuse: false` takes nothing from the environment, the probes or the probe grid.',
		fix: 'Give the mesh a light path: an environment and a material `envIntensity` above 0, a probe grid or reflection probe, a scene light whose layers share a camera with the mesh, a light map on a material with a diffuse color, or an emissive or unlit material. `await scene.lightingReport()` lists the paths of every mesh.',
		raisedBy:
			"The scene's lighting check, once for each visible mesh with no light path. It runs when the setup ends and before the next frame after a change. A development build warns by default, a release build checks only with `lightingCheck: 'error'` in the options of `defineSketch()`, which throws E1439 instead, and `lightingCheck: 'off'` turns it off. `scene.lightingReport()` lists the warning and each mesh's paths in every build. A shadow catcher draws no color of its own, and a material whose color is black carries none, so neither raises it.",
	},
	W1447: {
		title: 'Shadow-casting light close to a large surface',
		cause:
			"A spot or point light that casts shadows stands within 1 world unit of a large mesh that receives shadows, and the mesh's bounds reach at least as far as the light stands from them. The gap is measured to the mesh's world bounding sphere, so a light that lies inside those bounds has no measured gap and is not named. The light's shadow tile then covers the surface at a scale where the surface's own shadow can show as rings or speckles, which is called shadow acne. A surface that no other geometry shadows, such as a double-sided or concave one, shows them most plainly.",
		fix: "Raise the light's `bias` and `normalBias`, or move the light further from the surface. `?view=shadows-local` and `debug.view('shadows-local')` show the surface's shadow coverage.",
		raisedBy:
			"The scene's lighting check, once for each shadow-casting spot or point light that stands within 1 world unit of a large mesh that receives shadows. It runs when the setup ends and before the next frame after a change. A development build warns by default, `lightingCheck: 'error'` throws E1439 in every build, and `lightingCheck: 'off'` turns it off. `scene.lightingReport()` lists the warning in every build.",
	},
	W1450: {
		title: 'Empty probe bake',
		cause:
			'No ray of a light probe bake met a surface, so the grid holds no bounce light and every probe sees the whole sky. The box lies away from the scene, `distance` is too short, `layers` names no layer that holds an object, or the bake ran before the scene had its objects.',
		fix: 'Create the objects before the bake. Check that `box` is in the world where they stand, that `distance` reaches them, and that `layers` holds their layers.',
		raisedBy: '`bakeProbes`, when its last probe is baked, in development builds.',
	},
};
