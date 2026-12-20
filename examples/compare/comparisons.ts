// The comparisons with three.js. Each one is a folder of three files: scene.ts, the one description
// that both engines draw, with no engine imports; sketch.ts, the null3D half; and three.ts, the
// three.js half, which runs in a worker of its own. Each entry names its sketch and its worker with
// literal addresses, so a production build ships both, under any address prefix. A page starts a
// comparison with `startComparison` from examples/lib/compare.ts. Each entry's name and title come
// from listing.ts, which a page lists the comparisons from without loading their scenes.

import type { EffectName, ThreePipeline } from '../lib/compare-scene';
import type { DeviceClass, RampPlan } from '../lib/ramp';
import { BATTLE_HOLD, BATTLE_RAMPS, battleObjects } from './battle/scene';
import { FACTORY_HOLD, FACTORY_RAMPS, factoryObjects, SPOT_COUNT } from './factory/scene';
import { COMPARISON_LISTINGS, type ComparisonListing } from './listing';
import { NIGHT_HOLD, NIGHT_RAMPS, nightObjects } from './night-town/scene';

/** A comparison of null3D with three.js on the same scene. */
export interface Comparison extends ComparisonListing {
	/** The folder of its code under the examples folder, for its "View code" link. */
	code: string;
	/** What the comparison shows. */
	summary: string;
	/** What the count counts, for the slider's label. */
	countUnit: string;
	/** The address of the null3D half's sketch. */
	sketch: URL;
	/** Starts the three.js half's worker. */
	startThree(): Worker;
	/**
	 * True runs the three.js half on the page's own thread instead of a worker, as three.js's
	 * official examples run, for a comparison that measures what that costs the page. The page
	 * loads the half's build from examples/compare/three-builds.ts.
	 */
	threeOnPage?: boolean;
	/** The ramp of each device class. Its maximum is also the most the slider and a run reach. */
	ramps: Readonly<Record<DeviceClass, RampPlan>>;
	/** The frame that the image tests hold: its simulation time in seconds and its count. */
	hold: { readonly seconds: number; readonly count: number };
	/**
	 * The count that the image tests hold on SwiftShader, CI's software GPU, where the hold count's
	 * every frame up to the held one would take minutes: hold mode draws each of them on the CPU.
	 */
	swiftShaderHoldCount?: number;
	/**
	 * The image tests' time limit in seconds, for a scene whose held frame takes CI's slower machines
	 * longer than the default limit to build and draw on SwiftShader.
	 */
	holdTimeoutSeconds?: number;
	/** Objects in the null3D scene at a count, which the engine makes room for at its start. */
	objectsAt(count: number): number;
	/** Spot and point light shadow tiles that the scene needs in null3D. */
	shadowTiles: number;
	/** What the scene measures, for the details sheet and the walkthrough. */
	route: string;
	/** How each engine draws the scene, for the details sheet. */
	notes: readonly string[];
	/**
	 * The comparison whose scene this one draws, whose image references its held frames share.
	 */
	sameSceneAs?: string;
	/**
	 * Devices whose browsers draw an engine's held frame another way, by engine, so that engine's
	 * image tests keep references of each such device, as the guide to image tests
	 * (.dev/image-tests.md) says.
	 */
	imageDevices?: { readonly null3d?: readonly string[]; readonly threejs?: readonly string[] };
	/**
	 * What the scene draws, and how the two engines draw each part of it, for the details sheet:
	 * one row per topic, null3D's way and three.js's.
	 */
	differences: readonly { topic: string; null3d: string; threejs: string }[];
	/** The effects that the scene draws, each a switch on the page. */
	effects: readonly EffectName[];
	/** Why the comparison loads files, when it does: the same files in both engines. */
	assets?: string;
	/**
	 * three.js's drawing pipeline on WebGPU: the one that draws this scene fastest with the same
	 * work. The page's `?pipeline=` switch picks another, to compare them.
	 */
	threePipeline: ThreePipeline;
}

/** The effects of a scene with no reflections, particles, lens grade or decals. */
const PLAIN_EFFECTS: readonly EffectName[] = ['shadows', 'fog', 'bloom', 'ao', 'grade'];
/** A scene with the lens grade on its light. */
const LENS_EFFECTS: readonly EffectName[] = [...PLAIN_EFFECTS, 'lens'];
/**
 * Night town's effects: every one it draws. The comparison leaves out box-projected reflection
 * probes, which three.js has no form of: the town shows the engine's reflection pass instead, as
 * the three.js half draws the reflector node, and the reflection-probes example demonstrates the probes.
 */
const NIGHT_EFFECTS: readonly EffectName[] = [...PLAIN_EFFECTS, 'lens', 'reflections', 'particles'];

/** The listing of the comparison in the folder `name`, which gives its entry a name and a title. */
function listed(name: string): ComparisonListing {
	const listing = COMPARISON_LISTINGS.find((entry) => entry.name === name);
	if (!listing) throw new Error(`examples/compare/listing.ts lists no comparison named ${name}`);
	return listing;
}

/** Every comparison, in the order of its listing. */
export const COMPARISONS: readonly Comparison[] = [
	{
		...listed('battle'),
		code: 'compare/battle/',
		summary:
			'Two armies of animated soldiers and mechs, rifles in hand, with tanks behind each line, meet on a cratered field at dusk under tracers, shell fire and smoke. Each soldier and mech has its own skeleton and animation, built the usual way in both engines.',
		countUnit: 'soldiers and mechs',
		sketch: new URL('./battle/sketch.ts', import.meta.url),
		startThree: () =>
			new Worker(new URL('./battle/three.ts', import.meta.url), {
				type: 'module',
				name: 'three.js',
			}),
		threePipeline: 'meshlets',
		ramps: BATTLE_RAMPS,
		hold: BATTLE_HOLD,
		swiftShaderHoldCount: 120,
		holdTimeoutSeconds: 600,
		objectsAt: battleObjects,
		shadowTiles: 0,
		route:
			"The scene graph route measures characters built the usual way: each soldier and mech is its own copy of the model, with its own skeleton and animation, as each engine's examples load characters. null3D animates the copies on its job workers and draws those of one model together. three.js gives each copy its own AnimationMixer, poses its bones on the worker's thread and draws each copy on its own. Each tank is a tree of three parts.",
		notes: [
			"Both engines load the same soldier and mech files. The rifle is a mesh of its own on the soldier's right hand, and follows its joint in both engines.",
			"Each engine draws each effect its own way: null3D's generated sky and its environment light, cascaded sun shadows, height fog, bloom chain, ambient occlusion and grading table; three.js's Sky with its light through PMREMGenerator, the CSM shadow node, the same fog formula in a fog node, the bloom node, the GTAO node and the 3D LUT node.",
			'On WebGPU, three.js draws the rocks, trunks, walls, traps, poles, shells and tanks through its meshlet pipeline, at full detail with occlusion culling. The pipeline takes no skinned, double-sided or vertex-colored part, so the soldiers and mechs, the ground, the foliage, the grass, the flags and the tracers draw the standard way. On WebGL2 every part draws the standard way.',
			'Smoke, fire, sparks and muzzle flashes are sprites: a sprite batch in null3D, which sorts the smoke from back to front, and an instanced quad that faces the camera in three.js, which does not sort it.',
			"Grass and flags sway, and the wrecks' embers glow, through custom materials: WGSL surface and vertex functions in null3D, and node materials in three.js.",
			'Smoke takes the firelight at its base, and each tracer carries a bright glint, in the shared sprite rows that both engines draw.',
			'A lens grade splays the colors at the edges, streaks the brightest light sideways and adds film grain. It runs on the light before bloom and tone mapping in both engines.',
			'Scorch marks lie over the craters and the burnt wrecks: null3D projects them with its decal material, and three.js with DecalGeometry, over the same terrain and the same maps.',
		],
		assets:
			'Shows both engines loading and animating the same ready-made character files: a soldier with a rifle on his hand, and a mech.',
		differences: [
			{
				topic: 'Characters',
				null3d: 'Copies animate on job workers; every copy of one model draws in one batch.',
				threejs: 'Scene graph draws each copy on its own, with its own mixer.',
			},
			{
				topic: 'Sky and light',
				null3d: 'Generated sky, and its light as an environment.',
				threejs: 'Sky through PMREMGenerator, with the environment from it.',
			},
			{
				topic: 'Sun shadows',
				null3d: 'Cascaded sun shadows.',
				threejs: 'The CSM shadow node.',
			},
			{
				topic: 'Fog, bloom, AO',
				null3d: 'Height fog, a bloom chain, GTAO and a grading table.',
				threejs: 'The same fog in a fog node, the bloom node, the GTAO node and the 3D LUT node.',
			},
			{
				topic: 'Smoke and fire',
				null3d: 'One sprite batch, sorted from back to front.',
				threejs: 'Instanced quads that face the camera, unsorted.',
			},
			{
				topic: 'Materials',
				null3d: 'WGSL surface and vertex functions.',
				threejs: 'Node materials.',
			},
			{
				topic: 'Decals',
				null3d: 'Projected by the decal material.',
				threejs: 'DecalGeometry.',
			},
		],
		effects: [...LENS_EFFECTS, 'decals'],
	},
	{
		...listed('factory'),
		code: 'compare/factory/',
		summary:
			'Rows of robot arms, each a tree of seven parts, pick crates off belts and stack them on pallets, under spot lights in a hazy hall.',
		countUnit: 'moving parts',
		sketch: new URL('./factory/sketch.ts', import.meta.url),
		startThree: () =>
			new Worker(new URL('./factory/three.ts', import.meta.url), {
				type: 'module',
				name: 'three.js',
			}),
		threePipeline: 'meshlets',
		ramps: FACTORY_RAMPS,
		hold: FACTORY_HOLD,
		holdTimeoutSeconds: 600,
		objectsAt: factoryObjects,
		shadowTiles: SPOT_COUNT,
		route:
			"The scene graph route measures a scene built the usual way: each arm is a tree of objects, one per part, as each engine's own examples build jointed models. The code writes each joint that moved, and each engine works out the world transforms of the trees. null3D does it on its job workers and draws parts that share a mesh and a material together. three.js walks its scene graph and draws each part on its own.",
		notes: [
			"Each engine draws each effect its own way: null3D's shadow atlas, height fog, bloom chain, ambient occlusion and grading table, and three.js's spot light shadow maps, the same fog formula in a fog node, the bloom node, the GTAO node and the 3D LUT node.",
			'On WebGPU, three.js draws every part but the haze cones through its meshlet pipeline, at full detail with occlusion culling. The pipeline takes no blended material, so the additive cones draw the standard way. On WebGL2 every part draws the standard way.',
			"Bloom is set once, as UnrealBloomPass's settings. The bloom node takes three times the strength, and null3D's bloom chain takes the mapped settings for the same glow.",
			'Ambient occlusion darkens only the ambient light in both engines.',
			'A lens grade splays the colors at the edges, streaks the brightest light sideways and adds film grain. It runs on the light before bloom and tone mapping in both engines.',
			'The hall powers up in a wave from its middle. The spot lights, lenses, cones of haze, floor lines, warning lamps and status screens follow one shared function in both engines.',
			'The status screens under the spot lights show one texture drawn in code, as an emissive map in both engines.',
			'Each spot light shows a cone of haze: one vertex-colored mesh drawn with additive blending in both engines. Three pooled point lights flash where the arms grip and release; three.js shades them in every pixel, and null3D clusters them.',
		],
		differences: [
			{
				topic: 'Arms and parts',
				null3d:
					'Job workers work out the transforms; parts that share a mesh and material draw together.',
				threejs: 'Scene graph walks each arm and draws each part.',
			},
			{
				topic: 'Spot shadows',
				null3d: 'One shadow atlas holds every spot light.',
				threejs: 'One shadow map per spot light.',
			},
			{
				topic: 'Haze cones',
				null3d: 'One vertex-colored cone per light, additive.',
				threejs: 'The same cone mesh, additive.',
			},
			{
				topic: 'Bloom',
				null3d: 'Its bloom chain, with the mapped settings.',
				threejs: 'The bloom node at three times the strength.',
			},
			{
				topic: 'Ambient occlusion',
				null3d: 'Darkens only the ambient light.',
				threejs: 'The GTAO node darkens only the ambient light.',
			},
			{
				topic: 'Grade',
				null3d: 'Grading table on the light before bloom.',
				threejs: 'The 3D LUT node on the light before bloom.',
			},
			{
				topic: 'Screens',
				null3d: 'One texture drawn in code, as an emissive map.',
				threejs: 'The same texture and emissive map.',
			},
		],
		effects: LENS_EFFECTS,
	},
	{
		...listed('night-town'),
		code: 'compare/night-town/',
		summary:
			'A rainy downtown under the moon: lit windows, neon signs over shops, street lamps and cars with their headlights on, mirrored in wet streets. Each block adds 12 lights.',
		countUnit: 'lights',
		sketch: new URL('./night-town/sketch.ts', import.meta.url),
		startThree: () =>
			new Worker(new URL('./night-town/three.ts', import.meta.url), {
				type: 'module',
				name: 'three.js',
			}),
		threePipeline: 'standard',
		ramps: NIGHT_RAMPS,
		hold: NIGHT_HOLD,
		swiftShaderHoldCount: NIGHT_HOLD.softwareCount,
		holdTimeoutSeconds: NIGHT_HOLD.timeoutSeconds,
		// Firefox on Linux filters three.js's facade textures with its own anisotropic samples.
		// null3D's windows come from the facades add-on, and Firefox draws them as a Mac does.
		imageDevices: { threejs: ['linux'] },
		objectsAt: nightObjects,
		shadowTiles: 0,
		route:
			"The scene graph route measures a town built the usual way: each building, lamp, sign and car is an object of its own, and each moving car is a tree whose cabin, lamps and lights follow its body. The code moves each car's body, and each engine moves the rest.",
		notes: [
			'Both engines list the point and spot lights near each part of the view in clusters, on WebGPU and WebGL2: null3D in its own clusters, and three.js through its ClusteredLighting add-on.',
			"three.js draws the town the standard way on both paths. On a Mac, its meshlet pipeline held the same 1,020 lights at fewer frames a second, so the comparison leaves it off; the page's ?pipeline=meshlets turns it on.",
			"Each engine draws each effect its own way: null3D's shadow cascades, height fog, reflection pass, bloom chain, ambient occlusion, grading table and sprite batches, and three.js's CSM shadow node, the same fog formula in a fog node, the reflector node, the bloom node, the GTAO node, the 3D LUT node and an instanced quad that faces the camera.",
			"Both mirrors draw the town with its lights. null3D's reflection pass lists the lights that it sees in clusters of its own, and three.js's reflector node draws the scene again, with the lights in clusters of the mirrored view.",
			'A lens grade splays the colors at the edges, streaks the brightest light sideways and adds film grain. It runs on the light before bloom and tone mapping in both engines.',
			"Every lit window shows a room behind its glass. The view ray reaches the room's back wall and side walls, so a window shows more of its room from the side of the street. null3D draws each window as a pane through the facades example add-on, and three.js in the shader of its wall material. Both take the window boxes and the room depth from the same scene description.",
			'Flying cars cross the sky above the streets, on four lanes at two heights, as batches in both engines. Their lights are emissive strips, so they add no lights to the count.',
		],
		differences: [
			{
				topic: 'Lights',
				null3d: 'Clusters the point and spot lights near each part of the view.',
				threejs: 'ClusteredLighting clusters the point and spot lights.',
			},
			{
				topic: 'Mirrors',
				null3d: 'The reflection pass lists only the lights it sees.',
				threejs: 'The reflector node draws the scene again, with its lights in clusters.',
			},
			{
				topic: 'Shadows',
				null3d: 'Shadow cascades.',
				threejs: 'The CSM shadow node.',
			},
			{
				topic: 'Fog, bloom, AO',
				null3d: 'Height fog, a bloom chain, GTAO and a grading table.',
				threejs: 'The same fog in a fog node, the bloom node, the GTAO node and the 3D LUT node.',
			},
			{
				topic: 'Sprites',
				null3d: 'Sprite batches.',
				threejs: 'An instanced quad that faces the camera.',
			},
			{
				topic: 'Windows',
				null3d: 'One pane on each opening, from the facades add-on, with a room behind its glass.',
				threejs: 'The same boxes and room depth, in its wall material.',
			},
		],
		effects: NIGHT_EFFECTS,
	},
];
