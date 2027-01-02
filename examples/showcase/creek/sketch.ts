// Creek: a showcase scene of a garden on the top of a round cliff that stands in a sea of cloud. A
// clear creek crosses the top from rim to rim, fed by a spring pool near the middle, and leaves over
// a lip at each end. A reflection pass mirrors the sky in it, and the bed shows through it, bent by
// its ripples. Behind the creek a band of raked gravel curves between moss islands, and a hill rises
// to a terrace. Dark volcanic walls of pillars and ledges run down from the rim into the cloud,
// whose billows drift on the wind and take the light of each hour. Leaves float on the current and
// fireflies hover at night. The land, its textures, the walls, the rocks, the water and the clouds
// are made in code.
//
// The controls pick a time of day and turn the effects on and off, among them a "DSLR" lens with
// depth of field, which focuses on the point that the camera looks at. The camera runs a cinematic
// route that is made for this scene (see SHOTS); `c` hands it to the user. For held frames, the
// sketch's address takes the mood too: `?mood=Night&dslr`.
//
// A live page draws the garden first, then downloads every model file at once. Each group joins
// hidden, waits for its pipelines and its textures, and shows in one frame. The models load in a
// later residency group, so their textures upload after the land's, and the bar under the demo's
// title counts them. A held frame, a replay and `?grown` start the downloads with the setup and wait
// for them, so their first frame shows the finished garden.

import {
	type Camera,
	defineSketch,
	math,
	type QualityPreset,
	type SketchContext,
} from '@null3d/engine';
import type { Leaves } from '@null3d/particles';
import {
	createUnderwater,
	createWater,
	createWaterfall,
	foamMap,
	type Water,
	type Waterfall,
} from '@null3d/water';
import { createWind, type WindField } from '@null3d/wind';
import { type BounceGrid, bounceGrid } from '../../lib/bounce-grid';
import {
	type CameraBounds,
	createCinematic,
	routeShots,
	routeStart,
	type Shot,
} from '../../lib/cinematic';
import { collectCreations, withScene } from '../../lib/collected';
import { watchCrawl } from '../../lib/crawl';
import { EFFECT_LAYER, PLANT_LAYER, SUN_LAYERS } from '../../lib/layers';
import { reportLoading } from '../../lib/progress';
import type { ShadowReach } from '../../lib/shadow-range';
import { createShowcaseEffects } from '../../lib/showcase-effects';
import { highShowcaseSettings, keepHighShowcaseSettings } from '../../lib/showcase-high';
import { isMood, type Mood, type MoodMix, moodMix, moodShare } from '../../lib/stage';
import { tierWishes } from '../../lib/tier-wishes';
import { createAir } from './air';
import { createCliff } from './cliff';
import { createClouds } from './clouds';
import { createGrasses, type Grasses } from './cover';
import { createFlora } from './flora';
import { createGarden, GARDEN_FILES, lanternFlames, loadGarden } from './garden';
import {
	CASTER_LAYER,
	CLOUD_TOP,
	cameraFloor,
	createLand,
	FALL,
	LEAF_LAYER,
	LIPS,
	streamHalf,
	streamZ,
	UNREFLECTED_LAYER,
	WATER,
} from './land';
import { createSettledLeaves } from './leaves';
import { createCloseLens } from './lens';
import {
	createLanternFire,
	createMoodSkies,
	LANTERN_STONE,
	leafGlow,
	SPRAY,
	sprayLight as sprayLightOf,
} from './lights';
import { createLips, waterLip } from './lip';
import { createCreekStage, STAGE, shaftsOf } from './look';
import {
	creekPrepass,
	creekTierCuts,
	partsOf,
	SUN_DISC,
	TIER_DETAIL,
	TIER_MIRROR_LAYERS,
	VIGNETTE,
} from './parts';
import { createPlants, loadPlants, PLANT_FILES, type Plants } from './plants';
import { createRainbow } from './rainbow';
import { creekSheet } from './river';
import { SHOTS, WIDE, WIDE_LOOK } from './route';
import { createCreekSound } from './sound';
import { createSteps } from './steps';
import { createStones, FOAM_BOX, lipStones, type Obstacle, stateFoamSources } from './stones';
import { loadScans } from './surfaces';
import { placeValley } from './valley';

// The camera route, which this scene's frames and the shared route check both read.
export { SHOTS };

/**
 * The detail that each preset builds at the start: the land's quads, which also set the walls'
 * columns, texture sizes, the rocks' subdivisions, the water's columns and the foam map's texels
 * along the creek.
 */
const DETAIL: Record<
	QualityPreset,
	{ land: number; texture: number; rock: number; water: number; foam: number }
> = {
	low: { land: 160, texture: 256, rock: 2, water: 160, foam: 1024 },
	medium: { land: 224, texture: 512, rock: 3, water: 240, foam: 1536 },
	high: { land: 256, texture: 512, rock: 3, water: 300, foam: 2048 },
	ultra: { land: 320, texture: 1024, rock: 3, water: 360, foam: 2048 },
};
/** The camera's vertical field of view in degrees, and the DSLR lens's focal length in millimetres. */
const FOV = 45;
const DSLR_FOCAL_LENGTH = 50;
/** The light of the caustics on the stream's bed in each mood: the sun's color, at its strength. */
const CAUSTICS: Record<Mood, [number, number, number]> = {
	Auto: [0.32, 0.3, 0.25],
	Dawn: [0.3, 0.2, 0.12],
	Morning: [0.32, 0.3, 0.25],
	Midday: [0.32, 0.3, 0.25],
	Afternoon: [0.32, 0.3, 0.25],
	Golden: [0.3, 0.18, 0.08],
	Dusk: [0, 0, 0],
	Night: [0, 0, 0],
	Studio: [0.08, 0.08, 0.08],
};
/**
 * The view under the water. The water swallows red first, so the far bed fades into blue green, and
 * the surface's underside mirrors the bed. The bed's own surface draws the ripples' light on it.
 */
const UNDER_WATER = {
	density: 0.24,
	absorption: [2.1, 0.85, 0.75],
	color: [0.1, 0.34, 0.36],
	mirror: 1,
	bedCaustics: 0,
} as const;
/** The blue light that stays in the water when the air is dark, a linear color. */
const DEEP_LIGHT = [0.02, 0.05, 0.1] as const;
/**
 * The stream with the sun low or just gone, when its banks shade it: the light that the water
 * scatters, a linear color, the light that the ripples lay on the bed, and the light that the bed
 * takes from the sky through the surface, as a factor of the scene's.
 */
const SHADED_WATER = {
	Dawn: { scatter: [0, 0.05, 0.1], ripples: 0.8, bedLight: 2.6 },
	Dusk: { scatter: [0, 0.02, 0.05], ripples: 0, bedLight: 2.4 },
} as const;
/** The sine of the sun's height from which its whole net of light lies on the stream's bed. */
const NET_SUN = 0.045;
/** How strongly the fireflies glow at night, as a share of their glow at dusk. */
const NIGHT_FIREFLIES = 0.75;
/**
 * The angle across the sun's disc and the moon's, in radians, which widens a shadow's edge with the
 * gap to its caster: the real one in clear air, and a wider one through dawn's haze and in the
 * afterglow, whose light comes from a stretch of the sky.
 */

/** How strongly the ripples light the bed under a sun of that color: a low, red sun hardly does. */
const rippleLight = (sun: readonly number[]): number => {
	const total = (color: readonly number[]) => color.reduce((sum, part) => sum + part, 0);
	return (total(sun) / total(CAUSTICS.Midday)) ** 2;
};
/** The least change of a look's share that Auto writes to the scene. */
const LOOK_STEP = 0.005;
/** The point that the camera looks at, over the garden's middle. */
const TARGET = [WIDE_LOOK[0], WIDE_LOOK[1], WIDE_LOOK[2]] as const;
/**
 * The creek's core: the sphere around the cliff's top, which keeps its shadows wherever the camera
 * stands. The sun's shadows reach this far close up, and further as the camera draws back. The
 * range holds while the auto camera moves, so its cascade split and texels do not change mid-move;
 * the route's widest view asks for 97.65625 m, against the 50 m of its low shots.
 */
export const SHADOW_REACH: ShadowReach = {
	distance: 50,
	center: [0, 1, 0],
	radius: 28,
	holdWhileMoving: true,
};
/**
 * Where the Manual camera may go: around the cliff, a little farther back than the opening view
 * stands, over its top and above the cloud's tops past its walls, where the cloud hides every
 * view's edge.
 */
export const BOUNDS: Omit<CameraBounds, 'ground'> = {
	center: [0, 0],
	// The point it turns around reaches well past the garden, beyond every point the route looks at.
	focus: 52,
	// The point it turns around may sink under the water too, as the route's dip along the bed does,
	// and it rises high enough for the Manual camera to look up at the sun and the moon.
	focusHeight: [-0.5, 46],
	distance: 70,
	// The stream's bed is the ground under the water, so the camera may dip under the surface but
	// never through the bed.
	clearance: 0.15,
};

/**
 * The garden's bounce light: the box of its probes, from under the rim to the statue's head, their
 * spacing in meters, and the linear colors that a surface sends back, by how far it faces up. The
 * stream sends back the color of its pale bed. The bake's rays stop at the water, so one layer of
 * the probes stands just over it, and the stones under the water take their light from there.
 */
const BOUNCE = {
	min: [-28, -7.95, -28],
	max: [28, 8.05, 28],
	spacing: 2,
	samples: 128,
	ground: [0.1, 0.085, 0.045],
	rock: [0.12, 0.11, 0.095],
	stream: [0.18, 0.17, 0.125],
} as const;
/**
 * The open sky of the moods whose sun stands in the open: the share of it that clouds cover, its
 * brightness as a factor, below one so its blue stays deep beside the sunlit ground, and how far the
 * afternoon opens toward it, where midday opens the whole way.
 */
const OPEN_SKY = { cloud: 0.12, sky: 0.72, afternoon: 0.8 } as const;

/**
 * How much of its distance from middle gray each dark and each bright place keeps. In the soft hours
 * the shade opens up and the bright foam holds back. Under the open sky the bright places keep all of
 * theirs, so the clouds, the sand and the sunlit stones stand in full sun. The shade there opens for
 * an eye that stands in the garden, among the trees, and stays deep in the view of the whole cliff.
 */
const LOCAL_EXPOSURE = {
	soft: { shadows: 0.7, highlights: 0.85 },
	sunny: { shadows: 0.6, highlights: 1 },
	cliff: 0.85,
} as const;
/** How far from the garden's middle the shade begins to deepen, and where it is deepest, in meters. */
const SHADE_REACH = [20, 50] as const;
/** How far a caster's level of detail may stray from its form, in texels of the shadow map. */
const SHADOW_STRAY = 2;
/** The least change of the shade that is worth a write, a step that no eye sees. */
const SHADE_STEP = 0.004;

/**
 * The share of the sky's own light that shows at night. Night sight lifts a dim blue most of all, so
 * the sky away from the moon takes less, and keeps its deep blue behind the stars.
 */
const NIGHT_SKY = 0.6;
/** The strength of the sharpening, which brings out the leaves, the tiles and the raked sand. */
const SHARPEN = 0.3;
const params = new URL(import.meta.url).searchParams;

/**
 * How the eye adapts along the route in each mood: the middle of its range, in stops of light, and
 * how far it opens and closes about it. Each middle is the mean that the eye asks for over an open
 * view, the garden, a view under the water and one under the trees, so a mood keeps its brightness.
 * It opens less by day, when more would turn the open view pale, and closes less at night, when more
 * would lose the cliff in the dark.
 */
const EYE: Record<Mood, { middle: number; opens: number; closes: number }> = {
	Auto: { middle: -0.85, opens: 1 / 6, closes: 1 / 3 },
	Dawn: { middle: 0.96, opens: 1 / 3, closes: 1 / 3 },
	Morning: { middle: -0.85, opens: 1 / 6, closes: 1 / 3 },
	Midday: { middle: -0.38, opens: 1 / 6, closes: 1 / 3 },
	Afternoon: { middle: -0.39, opens: 1 / 6, closes: 1 / 3 },
	Golden: { middle: 0.04, opens: 1 / 6, closes: 1 / 3 },
	Dusk: { middle: 2.31, opens: 1 / 3, closes: 1 / 3 },
	Night: { middle: 1.66, opens: 1 / 3, closes: 1 / 6 },
	Studio: { middle: 0, opens: 1 / 6, closes: 1 / 3 },
};

/** The effects that the Creek's HUD offers, which its controls answer. */
export const SUPPORTED = {
	atmosphere: ['sky', 'fog', 'shafts', 'fireflies'],
	lighting: ['shadows', 'ao', 'environment'],
	post: ['bloom', 'dof', 'exposure', 'vignette'],
} as const;
/** True draws the water's reflection in every frame, for the bisect of the Apple WebGPU stall. */
const ALWAYS_REFLECT = params.get('reflect') === 'always';
/** The reflection target's share of the render size that the address names, for the same bisect. */
const REFLECT_SCALE = Number(params.get('reflection-scale')) || undefined;
/** What the scene asks for: `?without=` leaves out parts, for a bisect or a measure by difference. */
const PARTS = partsOf(new Set((params.get('without') ?? '').split(',').filter(Boolean)));
/**
 * True draws the first frame with every model standing, as a held frame does, so a cost run on a
 * slow link measures the finished garden.
 */
const GROWN = params.has('grown');
/**
 * The load options of a live page's models: a later residency group, whose textures upload after
 * those of the land and the cliff, and whose counts the bar under the demo's title shows. Each
 * model's first map holds back a mip level, so a model that the garden stands after the first frame
 * draws sooner, and its full chain follows.
 */
const LATER = { group: 'detail', progressive: true } as const;
/**
 * True holds the route at its opening shot and draws every cascade in every frame, so a probe can
 * time each cascade's pass on one view.
 */
const CASCADE_PROBE = params.has('cascade-probe');
/**
 * The light's rays at the start: on across the valley, unless the address says `off`. `garden` draws
 * them finely near the camera, for a low view among the trees.
 */
const SHAFTS = params.get('shafts');
/**
 * True holds the route at its opening shot without the cascade probe's extra shadow work, so a
 * governed row can compare one view before and after the governor's steps.
 */
const STILL_ROUTE = params.has('still-route');
/**
 * The render scale that the address fixes, for the picture tests that draw below the whole canvas,
 * or undefined to leave the scale to the governor.
 */
const RENDER_SCALE = Number(params.get('render-scale')) || undefined;
/**
 * The depth prepass that the address fixes, `on` or `off`, for a cost run that compares the tier
 * with and without it; null leaves it to the engine's tier choice.
 */
const PREPASS_SWITCH = params.get('prepass');
/**
 * True draws the sun's contact shadows and the scene's bounce light, at the preset's own settings.
 * `?effects=off` leaves both out, for a cost run or a bisect.
 */
const EFFECTS = params.get('effects') !== 'off';
/**
 * The strength of a gust that the address sends, and the sketch time when it sends it. A held frame
 * runs no update, so a picture test names the send in its address. The place is the camera's, and
 * the route is a function of the sketch time, so both hold still.
 */
const GUST_STRENGTH = Number(params.get('gust')) || 0;
const GUST_SEND_AT = Number(params.get('gust-at')) || 0;
/** The breeze between the long gusts, in meters a second at the field's top. */
const AIR_BREEZE = 2.5;
/** How much a long gust adds to the breeze, in meters a second at the field's top. */
const AIR_GUST = 8;
/**
 * A fixed view that the address names, as six numbers: the camera's place, then the point it looks
 * at. A picture of a part that the route passes only from afar, such as the steps, names one; the
 * route still runs under it.
 */
const VIEW = fixedView(params.get('view'));
/**
 * How the clouds draw for a measurement of their grain: `cloud-clock` holds them and the sky's own
 * clouds at a sketch time, `cloud-reference` marches the reference that a page averages over frames,
 * and `without=clouds` leaves them out and keeps their dome. `cloud-turns` sets the frames that share a
 * round of the sea at High: 2, 4, 8 or 16 whatever the speed, or 1 to march every pixel in every frame.
 */
const CLOUD_OPTIONS = {
	clock: params.has('cloud-clock') ? Number(params.get('cloud-clock')) : undefined,
	reference: params.has('cloud-reference'),
	hidden: !PARTS.clouds,
	turns: seaTurns(params.get('cloud-turns')),
	shafts: shaftsOf(SHAFTS === 'garden').distance,
};

/** The turns of a `cloud-turns` address, or undefined, with a warning, for another number. */
function seaTurns(text: string | null): number | undefined {
	if (text === null) return undefined;
	if (['1', '2', '4', '8', '16'].includes(text)) return Number(text);
	console.warn(`creek: cloud-turns= takes 1, 2, 4, 8 or 16; got ${text}`);
	return undefined;
}

/** The six numbers of a `view` address, or undefined, with a warning, when it is not six numbers. */
function fixedView(text: string | null): readonly number[] | undefined {
	if (text === null) return undefined;
	const values = text.split(',').map(Number);
	if (values.length === 6 && values.every(Number.isFinite)) return values;
	console.warn(`creek: view= takes six numbers, the camera's x,y,z then its target's; got ${text}`);
	return undefined;
}
/**
 * True draws the scene from just above the stream, looking along it, so the picture shows the
 * water's surface close up. The picture tests ask for it; the demo and its route never do.
 */
const WATER_CLOSE = params.has('water-close');
/** The close camera's place, just over the stream, and the point it looks at down the stream. */
const CLOSE_POSITION: readonly [number, number, number] = [-11, 0.55, streamZ(-11) + 0.9];
const CLOSE_TARGET: readonly [number, number, number] = [1, -0.5, streamZ(1)];
/** The shot that holds the close camera, so the picture draws the surface and nothing else moves. */
const CLOSE_SHOT: Shot = {
	position: CLOSE_POSITION,
	target: CLOSE_TARGET,
	seconds: 1,
	move: 'hold',
};
/** How far the foam reaches round each mark of the foam map, in meters. */
const FOAM_REACH = 0.25;

/**
 * The creek's water, drawn by the add-on. One sheet follows the creek from lip to lip: its columns
 * are its own, and its ends lie square across the creek, on the lips' straight edges, so the water
 * ends where the rim does. The shape gives the bed and the current at each point, so every part of
 * the water carries the creek's own flow, out of the pool both ways. The stones that break the
 * surface give it the foam. The reflection draws layer 0 and the plants, which leaves out what lies
 * on or under the water; at a page start in the lowest quality tier it draws the sky alone.
 */
function createCreekWater(
	ctx: SketchContext,
	camera: Camera,
	columns: number,
	foamTexels: number,
	obstacles: readonly Obstacle[],
	alwaysReflect: boolean,
	reflectScale: 0.25 | 0.5 | 1 | undefined,
	wind: WindField,
	withState: boolean,
	coarser = false,
): Water {
	return createWater(ctx, {
		shapes: [creekSheet(columns)],
		level: WATER,
		camera,
		layers: coarser ? TIER_MIRROR_LAYERS : 1 | PLANT_LAYER,
		// The creek runs smooth between its foam. Its surface is level, so the water's drawn height and
		// the height where its tint begins are one, and the camera dives through a single waterline.
		// The fine ripples are faint, so a low view along the water shows no even lines of them.
		waveAmplitude: 0,
		ripple: 0.2,
		wind,
		...(reflectScale !== undefined && { reflectionScale: reflectScale }),
		...(alwaysReflect && { reflectionEvery: { low: 1, medium: 1, high: 1, ultra: 1 } }),
		// The water takes its depth from the stream's own bed, so the strip over each lip keeps the
		// creek's color where the ground behind it falls away.
		bed: 'shape',
		// The tint absorbs so little over the creek's depth that the pale bed shows through
		// everywhere, as the concept's shallow creek does.
		material: {
			alphaMode: 'opaque',
			attenuationColor: '#7fb9c0',
			attenuationDistance: 2.8,
		},
		// The stones' own trails carry the foam downstream both ways from the pool, so the map draws
		// round marks with no stretch of its own: a trail as long as the reach adds none. On High its
		// texels are 2 cm, so no step shows in the foam's outline close up.
		// A slow stream carries thin foam, which its bed shows through.
		foamOpacity: 0.85,
		foam: foamMap(ctx, obstacles, {
			origin: FOAM_BOX.origin,
			size: FOAM_BOX.size,
			width: foamTexels,
			height: Math.round((foamTexels * FOAM_BOX.size[1]) / FOAM_BOX.size[0]),
			reach: FOAM_REACH,
			trail: FOAM_REACH,
		}),
		// The state grid holds the ripples and foam that the stones feed, drifting with the creek's
		// own current and thinning downstream, over the box of the foam map.
		...(withState && {
			state: {
				origin: FOAM_BOX.origin,
				size: FOAM_BOX.size,
			},
		}),
	});
}

export default defineSketch(async (ctx) => {
	const { scene, assets, engine, post, quality, page, time } = ctx;
	/** True while the lowest quality tier draws the garden's plainer form. */
	let tier = quality.governor.lowest;
	page.post('loading', 'Shaping the cliff');
	reportLoading(ctx);
	/**
	 * A live page draws the garden first and stands its models as they land, on either GPU path. A
	 * held frame, a replay and `?grown` wait for them, so their first frame shows the finished garden.
	 */
	const grownFirst = ctx.engine.held || GROWN;
	/**
	 * Resolves once a live page's first frame has drawn. Its model files all start to download then:
	 * started with the setup, they take every connection of a server that speaks HTTP/1.1, and the
	 * first frame's own code and shader files wait behind them.
	 */
	const firstFrame = ctx.engine.firstFrame;
	// A first frame that waits for the models starts every download now, beside the build, and each
	// load below takes its bytes from memory. A file that fails is reported by its load.
	if (grownFirst)
		void assets
			.preload([
				...Object.values(GARDEN_FILES),
				...(PARTS.plants ? Object.values(PLANT_FILES) : []),
			])
			.catch(() => {});
	if (!EFFECTS) {
		const still = { contactShadowSteps: 0, bounceRays: 0 } as const;
		await quality.set(still);
		// A preset change gives the settings their preset's values, so the demo sets them again.
		quality.onChange(() => {
			if (quality.settings.contactShadowSteps !== 0 || quality.settings.bounceRays !== 0)
				void quality.set(still);
		});
	}
	// Few shadows here have an edge that shows a level's straying by a texel or two. A preset change
	// gives the setting its preset's value, so the demo sets it again.
	const coarseShadows = async (): Promise<void> => {
		if (quality.settings.lodShadowThreshold < SHADOW_STRAY)
			await quality.set({ lodShadowThreshold: SHADOW_STRAY });
	};
	await coarseShadows();
	quality.onChange(() => void coarseShadows());
	// High fills its frame with its own cheaper values: the sky marches fewer cloud steps and
	// ambient occlusion, with the effects that share its grid, draws on a smaller share of the render
	// size than Ultra's fuller values.
	const high = highShowcaseSettings(quality.preset);
	if (high) await quality.set(high);
	quality.onChange(keepHighShowcaseSettings(quality));
	if (RENDER_SCALE !== undefined)
		await quality.set({
			minRenderScale: RENDER_SCALE,
			maxRenderScale: RENDER_SCALE,
			governor: false,
		});
	// The cascade probe needs each cascade's pass in the frame's report, in every frame, and one
	// frame size for every reading.
	if (CASCADE_PROBE)
		await quality.set({
			farCascadeInterval: 1,
			governor: false,
			minRenderScale: 1,
			maxRenderScale: 1,
		});
	const presetDetail = DETAIL[quality.preset];
	// A page that starts in the lowest quality tier builds its ground, walls, water and rocks at the
	// tier's coarser detail, never finer than its preset's own (D-590).
	const detail = tier
		? {
				...presetDetail,
				land: Math.min(presetDetail.land, TIER_DETAIL.land),
				water: Math.min(presetDetail.water, TIER_DETAIL.water),
				rock: Math.min(presetDetail.rock, TIER_DETAIL.rock),
			}
		: presetDetail;
	// The lowest quality tier's bloom cut and the quality settings' shadow choice reach the scene
	// through the settings while the page plays, so the scene starts them as the settings say.
	const tierCastShadows = quality.settings.castShadows;
	const tierBloom = quality.settings.bloom;
	// On a live page the sky's light map builds on the GPU beside the scene's own build, and the stage
	// takes it as it arrives; the room lights the studio alone, so the stage makes it when the studio
	// is picked. The sky's map that a held frame draws with depends on when the GPU makes it, so a
	// first frame that waits for the models makes both maps here, before the scene.
	const sky = assets.skyEnvironment();
	const maps = grownFirst ? await Promise.all([sky, assets.builtinEnvironment('room')]) : undefined;
	const sun = scene.createDirectionalLight({
		castShadows: tierCastShadows,
		layers: SUN_LAYERS | CASTER_LAYER | LEAF_LAYER,
		// Two cascades over a wider distance: one box fitted to the camera dropped casters at its
		// edge as the camera moved, which made the shadows under the trees change.
		shadow: {
			distance: SHADOW_REACH.distance,
			normalBias: 0.04,
			cascades: 2,
			// Hard edges in the lowest tier, and soft ones with the sun's size above it.
			angularSize: creekTierCuts(tier).angularSize,
		},
	});
	// Each mood sets its own automatic exposure; the HUD's Post buttons turn each effect on or off.
	post.set({
		vignette: PARTS.vignette,
		ao: PARTS.ao,
		bloom: tierBloom ? { blend: 'add', intensity: 0.2, threshold: 1 } : false,
	});
	const camera = scene.createPerspectiveCamera({
		fov: FOV,
		near: 0.05,
		// Past the cloud's dome, which carries the sea of cloud to the horizon.
		far: 2000,
		layers: 1 | UNREFLECTED_LAYER | LEAF_LAYER | EFFECT_LAYER | PLANT_LAYER,
		// The camera takes the route's opening pose at once, so even a frame drawn before the
		// route's first step shows the opening view, never the origin inside the far bank.
		position: WIDE,
		target: WIDE_LOOK,
	});
	scene.setActiveCamera(camera);
	// The garden's one wind field. The plants, the falling leaves, the water and the sound read it.
	// A light breeze blows between long gusts. Each gust blows hard for a few seconds from a heading
	// of its own, so the trees lean with it and swing back as it calms, and the sound swells with it.
	const wind = createWind(ctx, { camera, box: 128, air: { speed: AIR_BREEZE } });
	wind.setSurges({ strength: AIR_GUST });
	const target: [number, number, number] = [TARGET[0], TARGET[1], TARGET[2]];
	/** A scratch place for the camera, which the gust control reads. */
	const here: number[] = [0, 0, 0];

	const scans = await loadScans(ctx);
	const land = createLand(ctx, detail.land, scans);
	const cliff = collectCreations(scene);
	const wall = createCliff(withScene(ctx, cliff.scene), land.rim, scans);
	if (!PARTS.cliff) cliff.hide();
	createLips(ctx, scans, tier);
	page.post('loading', 'Gathering the cloud');
	const clouds = await createClouds(ctx, quality.preset, CLOUD_OPTIONS);
	page.post(
		'loading',
		grownFirst ? 'Setting the statue, the gate and the stones' : 'Setting the stones',
	);
	// On a live page the model groups stand once their group's textures are on the GPU, and the bar
	// under the demo's title counts them.
	const groups = PARTS.plants ? 2 : 1;
	let standing = 0;
	const stood = (): void => page.post('growing', { done: ++standing, total: groups });
	/** Logs the error, and passes it on: a scene without a part must not choose the quality preset. */
	const failed = (error: unknown): never => {
		console.error('creek: a model file did not load, so its part of the garden stays bare', error);
		throw error;
	};
	if (!grownFirst) page.post('growing', { done: 0, total: groups });
	const garden = grownFirst ? loadGarden(ctx) : firstFrame.then(() => loadGarden(ctx, LATER));
	const gardenModels = grownFirst ? await garden : undefined;
	if (gardenModels) createGarden(ctx, gardenModels, scans, PARTS);
	else {
		// The page's loading card waits for the garden to stand, or for its load to fail.
		engine.settleAfter(
			garden.then(async (models) => {
				// The garden joins hidden, so its pipelines and its group's textures are ready before it
				// shows in one frame. The sun's shadow fit takes the garden in when it shows, so its edge
				// can move for a frame or two; the picture references are drawn from the settled scene.
				const collected = collectCreations(scene);
				createGarden(withScene(ctx, collected.scene), models, scans, PARTS);
				collected.hide();
				await Promise.all([scene.warmUp(), engine.resident(LATER.group)]);
				collected.show();
				stood();
			}, failed),
			// Where the browser's builds stall the frames, the garden's builds happen behind the
			// loading screen rather than in play.
			{ beforeFirstFrame: true },
		);
	}
	createSteps(ctx, detail.rock, scans);
	const stones = createStones(
		ctx,
		scans,
		gardenModels?.boulders ?? garden.then((models) => models.boulders),
		PARTS,
	);
	/** The garden's plants, with those that hang on the wall. */
	const planted = () => ({ ...placeValley(), wall });
	let plants: Plants | undefined;
	let grasses: Grasses | undefined;
	const growGrasses = async (valley: ReturnType<typeof planted>) =>
		PARTS.grass ? createGrasses(ctx, valley, wind, camera) : undefined;
	if (PARTS.plants) {
		if (grownFirst) {
			page.post('loading', 'Planting the garden');
			const valley = planted();
			plants = createPlants(
				ctx,
				wind,
				valley,
				await loadPlants(ctx),
				scans,
				PARTS,
				!creekTierCuts(tier).litter,
			);
			grasses = await growGrasses(valley);
		} else
			engine.settleAfter(
				firstFrame
					.then(() => loadPlants(ctx, LATER))
					.then(async (models) => {
						// The plants join hidden, so their pipelines and their group's textures are ready
						// before they show in one frame.
						const collected = collectCreations(scene);
						const valley = planted();
						const made = createPlants(
							withScene(ctx, collected.scene),
							wind,
							valley,
							models,
							scans,
							PARTS,
							!creekTierCuts(tier).litter,
						);
						// The lowest quality tier draws the plants with other pipelines, which the warm-up
						// builds only where the plants ask for them before it.
						plants = made;
						made.fit(quality.governor.lowest);
						collected.hide();
						grasses = await growGrasses(valley);
						await Promise.all([scene.warmUp(), engine.resident(LATER.group)]);
						collected.show();
						plants.setGlow(leafGlow(look));
						stood();
					}, failed),
				{ beforeFirstFrame: true },
			);
	}
	const water = !PARTS.water
		? undefined
		: createCreekWater(
				ctx,
				camera,
				detail.water,
				detail.foam,
				stones.obstacles,
				ALWAYS_REFLECT,
				REFLECT_SCALE as 0.25 | 0.5 | 1 | undefined,
				wind.field,
				PARTS.state,
				tier,
			);
	// The stones in the current that break the surface feed the state grid, one push each.
	const foamSources = stateFoamSources(stones.rocks, FOAM_BOX);
	const foamPush = { x: 0, z: 0, radius: 1, strength: 0, foam: 0 };
	// The maples' leaves lie on the ground and ride the creek. They come with the garden's plants.
	let leaves: Leaves | undefined;
	if (water && PARTS.plants && PARTS.leaves) {
		if (grownFirst)
			leaves = await createSettledLeaves(ctx, placeValley(), water, wind.field, camera);
		else
			engine.settleAfter(
				firstFrame.then(async () => {
					const collected = collectCreations(scene);
					const settled = createSettledLeaves(
						withScene(ctx, collected.scene),
						placeValley(),
						water,
						wind.field,
						camera,
					);
					const made = await settled;
					collected.hide();
					await scene.warmUp();
					collected.show();
					leaves = made;
				}),
			);
	}
	const underwater = water && createUnderwater(ctx, camera, water, UNDER_WATER);
	// A fall at each lip, where the creek's sheet ends: it leaves with the creek's own width, drops
	// close to the rock under the lip and into the cloud. It lies past the water's edge, so the
	// reflection leaves it out.
	page.post('loading', 'Pouring the falls');
	const falls: Waterfall[] = water
		? await Promise.all(
				(['west', 'east'] as const).map((side) => {
					const x = LIPS[side];
					const melt = FALL.melt[side];
					return createWaterfall(ctx, {
						...waterLip(x),
						halfWidth: streamHalf(x) * FALL.width,
						level: WATER,
						speed: FALL.speed,
						drop: FALL.drop,
						spread: FALL.spread,
						narrow: FALL.narrow,
						// Fine enough that the water turns over the lip as a curve.
						mesh: { across: 48, down: 64 },
						// The cloud draws before the falls, so each fall melts over its last third into the
						// spray that climbs round its foot.
						fadeBelow: CLOUD_TOP + melt.above + melt.over,
						fadeDepth: melt.over,
						clearDepth: FALL.clear[side],
						clearColor: FALL.color,
						stones: lipStones(x).map(({ along, size }) => [along, size] as const),
						// The cloud draws the bright mist at each fall's foot, so the fall makes none of its
						// own, which its spray light would draw greyer over the cloud's.
						mist: 0,
						// White water in open shade is a pale grey blue, so its ropes and its froth show.
						// Thick white water sends most light back, so a low sun in front warms it as it warms
						// the rock.
						material: { color: '#dde6ea', diffuseTransmission: 0.3 },
						layers: UNREFLECTED_LAYER,
						wind: wind.field,
					});
				}),
			)
		: [];
	const rainbow = water && PARTS.rainbow ? createRainbow(ctx, camera) : undefined;
	const flora = await createFlora(ctx);
	const air = await createAir(ctx);
	// The creek, the falls, the wind and the leaves, which the page's speaker button starts.
	const sound = createCreekSound(ctx, camera, wind);
	const fit = () => {
		stones.fit(quality.preset);
		land.setRelief(quality.settings.parallax && PARTS.relief);
		clouds.fit(quality.preset);
		grasses?.fit();
		plants?.fit(quality.governor.lowest);
	};
	fit();

	// The mood and the lens: from the address at the start, then from the HUD. The physical sky
	// draws the real sun by day and the moon at night; Auto moves them across the sky.
	const stage = createCreekStage(
		ctx,
		sun,
		maps?.[0] ?? sky,
		maps?.[1] ?? (() => assets.builtinEnvironment('room')),
		Number(params.get('background-fog')) || 0,
		SHAFTS === 'garden',
		CLOUD_OPTIONS.clock,
		PARTS.skyFog,
	);
	/**
	 * The look the scene shows: two moods and the share of the second. An hour's look blends between
	 * the moods on either side, so the fireflies, the air and the caustics change with the light.
	 */
	const look: MoodMix = { from: 'Afternoon', to: 'Afternoon', share: 0 };
	/** The hour's look, which Auto works out in each frame before it compares it with the one shown. */
	const next: MoodMix = { ...look };
	/** The studio's own look. */
	const STUDIO: MoodMix = { from: 'Studio', to: 'Studio', share: 0 };
	/** The light of the caustics on the stream's bed, blended between the look's moods. */
	const caustics: [number, number, number] = [0, 0, 0];
	/** The width of the main light's disc now, kept and written in place. */
	const disc: { angularSize: number } = { angularSize: SUN_DISC.clear };
	/** How open the sky's look is now, from 0 under heavy cloud to 1 in full sun. */
	let sunOpen = 1;
	/** The garden's baked bounce light, or undefined when the tier draws without it. */
	let bounce: BounceGrid | undefined;
	/** The light that the water scatters in the view under it: the air's, and a little of its own. */
	const underAir: [number, number, number] = [0, 0, 0];
	/** The part of that light that the look sets, whatever the air's color. */
	const deepLight: [number, number, number] = [...DEEP_LIGHT];
	quality.onChange(() => {
		fit();
	});
	// The moods' own sky lights, which only dusk, dawn and golden hour turn up.
	const moodSkies = createMoodSkies(scene);
	const lanternFire = createLanternFire(ctx, lanternFlames());
	/** False while the fireflies' switch is off. */
	let fireflies = true;
	/** Lights the fireflies that the hour calls for. */
	const showFireflies = () =>
		flora.nightLights(
			fireflies ? NIGHT_FIREFLIES * moodShare(look, 'Night') + moodShare(look, 'Dusk') : 0,
		);
	/** The local exposure of the look, kept and written in place. */
	const local = { shadows: 0, highlights: 0 };
	const localLook = { localExposure: local };
	/** How far the open sky's look has come, from 0 to 1. */
	let openSky = 0;
	/** The sky's brightness now, as a factor. */
	let skyNow = 1;
	/** The eye's settings, kept and written in place, so a change of look allocates nothing. */
	const eye = { minEv: 0, maxEv: 0, compensation: 0, speedUp: 0.5, speedDown: 0.35 };
	let adapts = PARTS.exposure;
	const showEye = (): void => {
		const from = EYE[look.from];
		const to = EYE[look.to];
		const middle = math.lerp(from.middle, to.middle, look.share);
		// The range counts the scene's light, so a brighter picture stands lower in it.
		eye.minEv = -middle - math.lerp(from.opens, to.opens, look.share);
		eye.maxEv = -middle + math.lerp(from.closes, to.closes, look.share);
		eye.compensation = -middle;
		post.set({ autoExposure: adapts && eye });
	};
	/** Opens the shade for the look and for the camera's place. */
	const showShade = (always: boolean): void => {
		camera.getPosition(here);
		const away = Math.hypot(here[0] as number, here[1] as number, here[2] as number);
		const { soft, sunny, cliff } = LOCAL_EXPOSURE;
		const clear = math.lerp(sunny.shadows, cliff, math.smoothstep(away, ...SHADE_REACH));
		const shadows = math.lerp(soft.shadows, clear, openSky);
		if (!always && Math.abs(shadows - local.shadows) < SHADE_STEP) return;
		local.shadows = shadows;
		local.highlights = math.lerp(soft.highlights, sunny.highlights, openSky);
		post.set(localLook);
	};
	/** The net of light that the look lays on the bed, the bed's sky light, and the net laid now. */
	const bed = { net: 0, sky: 1, laid: -1, under: -1 };
	/** Lights the bed. The net is the sun's own, so it goes out as the sun sets. The studio keeps it. */
	const lightBed = (): void => {
		const risen = math.smoothstep(stage.sunToward[1], 0, NET_SUN);
		const net = bed.net * math.lerp(risen, 1, moodShare(look, 'Studio'));
		if (net === bed.laid && bed.sky === bed.under) return;
		bed.laid = net;
		bed.under = bed.sky;
		stones.setRipples(net);
		land.setBed(net, bed.sky);
	};
	/** Gives the scene a look: its fireflies, its air and the ripples' light on the stream's bed. */
	const showLook = (mix: MoodMix): void => {
		look.from = mix.from;
		look.to = mix.to;
		look.share = mix.share;
		const opened = moodShare(look, 'Midday') + OPEN_SKY.afternoon * moodShare(look, 'Afternoon');
		clouds.setClear(opened);
		const sky =
			math.lerp(1, OPEN_SKY.sky, opened) * math.lerp(1, NIGHT_SKY, moodShare(look, 'Night'));
		if (sky !== skyNow)
			stage.setWeather({ cloud: math.lerp(STAGE.cloudCoverage, OPEN_SKY.cloud, opened), sky });
		skyNow = sky;
		openSky = opened;
		showShade(true);
		moodSkies.setLook(look);
		clouds.setOutdoors(1 - moodShare(look, 'Studio'));
		lanternFire.setLook(look);
		plants?.setGlow(leafGlow(look));
		showFireflies();
		showEye();
		air.setLook(look);
		const a = CAUSTICS[look.from];
		const b = CAUSTICS[look.to];
		for (let c = 0; c < 3; c++) caustics[c] = math.lerp(a[c] as number, b[c] as number, look.share);
		const dawn = moodShare(look, 'Dawn');
		const dusk = moodShare(look, 'Dusk');
		const open = 1 - dawn - dusk;
		// The light comes from a wider stretch of the sky in both, so its shadows blur more.
		disc.angularSize = creekTierCuts(tier, open).angularSize;
		sunOpen = open;
		sun.setShadow(disc);
		// The bed's own surface draws the light that the ripples gather, so real shadows cut it. The
		// water's surface lays none of its own over it.
		const { Dawn, Dusk } = SHADED_WATER;
		bed.net = rippleLight(caustics) * open + Dawn.ripples * dawn + Dusk.ripples * dusk;
		bed.sky = open + Dawn.bedLight * dawn + Dusk.bedLight * dusk;
		lightBed();
		for (let c = 0; c < 3; c++)
			deepLight[c] =
				(DEEP_LIGHT[c] as number) +
				(Dawn.scatter[c] as number) * dawn +
				(Dusk.scatter[c] as number) * dusk;
	};
	const choose = (mood: Mood) => {
		stage.set(mood);
		// A fixed mood shows its own look, and Auto the look of the hour it starts from.
		showLook(mood === 'Studio' ? STUDIO : moodMix(stage.hours, next));
	};
	// The scene's controls: which effects its HUD offers, what each of its own does, and the state each
	// starts in. The shared part, the sky, the fog, the environment light, the shadows and the lens,
	// lives in `createShowcaseEffects`.
	const controls = createShowcaseEffects(ctx, {
		camera,
		sun,
		shadowReach: SHADOW_REACH,
		stage,
		start: {
			sky: true,
			// The haze and the sun's rays through it give the scene its depth, so both start on.
			// `?fog=off` and `?shafts=off` start without them, for a cost run or a bisect.
			fog: params.get('fog') !== 'off',
			shafts: SHAFTS !== 'off',
			fireflies: true,
			shadows: tierCastShadows,
			ao: PARTS.ao !== false,
			environment: true,
			bloom: tierBloom,
			dof: false,
			exposure: adapts,
			vignette: PARTS.vignette !== false,
		},
		supported: SUPPORTED,
		own: ['exposure', 'vignette'],
		apply(id, on) {
			switch (id) {
				case 'exposure':
					adapts = on;
					showEye();
					break;
				case 'vignette':
					post.set({ vignette: on && VIGNETTE });
					break;
				case 'fireflies':
					fireflies = on;
					showFireflies();
					break;
				case 'fog':
					// The lowest tier keeps the air clear, so a press to turn the fog on leaves it off.
					if (tier && on) {
						controls.set('fog', false);
						break;
					}
					// The mist over the water is haze too, so the fog switch hides it with the fog. The
					// cloud stays, since without it the world's edge would show.
					air.setMist(on);
					break;
				case 'shafts':
					if (tier && on) controls.set('shafts', false);
					break;
				case 'ao':
					post.set({ ao: on ? { radius: 0.5 } : false });
					break;
				case 'bloom':
					post.set({ bloom: on ? { blend: 'add', intensity: 0.2, threshold: 1 } : false });
					break;
			}
		},
		mood: choose,
		hour(hours) {
			stage.setHour(hours);
			// The slider holds any hour, so the scene takes the look of that hour.
			showLook(moodMix(hours, next));
		},
		film: () => film,
		fov: FOV,
		focalLength: DSLR_FOCAL_LENGTH,
		focus: target,
		dslr: params.has('dslr'),
	});
	/** The visitor's fog and shaft wishes, which the lowest tier gives back when it ends. */
	const wishes = tierWishes(controls);
	/**
	 * Lightens the garden in the lowest quality tier without touching the four presets: the air goes
	 * clear and the lit shafts leave, the far air loses its haze, the sun's shadows harden, the
	 * probe grid leaves and the litter decals hide; the water add-on,
	 * the plants and the cloud sea have their own tier cuts. Each cut comes back when the tier ends.
	 */
	const applyTier = (): void => {
		const cuts = creekTierCuts(tier, sunOpen);
		disc.angularSize = cuts.angularSize;
		sun.setShadow(disc);
		stage.setAerialPerspective(cuts.aerialPerspective);
		// In the tier the engine chooses the depth prepass: on for a tablet with 4 GB that starts in
		// the tier on WebGPU, and off on WebGL2. Above the tier each GPU path keeps its own value (on
		// for WebGL2, off for WebGPU). `?prepass=on|off` fixes it for a cost run.
		const prepass = creekPrepass(PREPASS_SWITCH, tier, ctx.engine.capabilities.tier);
		if (prepass !== null) void quality.set({ depthPrepass: prepass });
		if (cuts.bounce) {
			bounce ??= makeBounce();
			bounce?.update();
		} else bounce?.clear();
		plants?.setLitter(cuts.litter);
		if (tier) wishes.enter();
		else wishes.leave();
	};
	if (tier) applyTier();
	/** The preset that the scene last saw, so a change chosen in the tier writes its cuts again. */
	let lastPreset = quality.preset;
	// The lowest quality tier's cuts reach the settings while the page plays, so the scene follows
	// them, and its HUD shows what it draws.
	quality.onChange(() => {
		const low = quality.governor.lowest;
		if (low !== tier) {
			tier = low;
			applyTier();
			film.refresh();
		} else if (tier && quality.preset !== lastPreset) {
			// A preset chosen while the tier draws clears the sketch's own settings; write the cuts
			// again so the tier keeps its plainer form.
			applyTier();
		}
		lastPreset = quality.preset;
		const { castShadows, bloom } = quality.settings;
		if (controls.on.shadows !== castShadows) controls.set('shadows', castShadows);
		if (controls.on.bloom !== bloom) controls.set('bloom', bloom);
	});
	const start = params.get('mood');
	choose(isMood(start) ? start : 'Morning');
	// The falls' spray and mist are unlit, so they take the cloud's own tone of the air: its color
	// greyed toward its brightness, with a faint lilac cast. A change too small to see is not written.
	const sprayLight: [number, number, number] = [0, 0, 0];
	const eastLight: [number, number, number] = [0, 0, 0];
	const sprayAir: [number, number, number] = [-1, -1, -1];
	const lightFalls = () => {
		const air = stage.airColor;
		const moved =
			Math.abs(air[0] - sprayAir[0]) +
			Math.abs(air[1] - sprayAir[1]) +
			Math.abs(air[2] - sprayAir[2]);
		if (moved <= SPRAY.step) return;
		for (let c = 0; c < 3; c++) sprayAir[c] = air[c];
		sprayLightOf(air, sprayLight);
		for (let c = 0; c < 3; c++) eastLight[c] = (sprayLight[c] as number) * SPRAY.east;
		// The falls stand in the lips' order, west then east.
		falls[0]?.setLight(sprayLight);
		falls[1]?.setLight(eastLight);
	};
	// The clouds and the falls take the air's color now too, since a held frame runs no update.
	/** The bow follows the eye and the sun. The moon and the afterglow draw none. */
	const bendLight = () =>
		rainbow?.update(stage.light, 1 - moodShare(look, 'Night') - moodShare(look, 'Dusk'));
	clouds.update(stage.airColor, stage.light, stage.sunToward);
	lightFalls();

	const film = createCinematic(ctx, camera, {
		shots: WATER_CLOSE ? [CLOSE_SHOT] : routeShots(params, SHOTS),
		start: routeStart(params),
		target,
		groups: controls.groups,
		bounds: { ...BOUNDS, ground: cameraFloor },
		// The cascade probe times one view, so its route holds the opening pose too.
		still: CASCADE_PROBE || STILL_ROUTE,
	});
	// The camera stands at the route's opening pose now, so the shadows reach as far as it needs.
	controls.fitShadows();
	if (tier) film.refresh();
	post.set({ sharpen: SHARPEN });
	bendLight();
	const closeLens = createCloseLens(ctx, target, WATER);
	/** True once the address's gust has been sent, so one send reaches the field. */
	let gustSent = false;
	// The shade takes the light that the sunlit ground and rock beside it send back, and that of the
	// trees and shrubs over it, whose balls stand in for their leaf cards in a bake. Only a bake loads their code.
	const crowns = params.has('bake-grid')
		? (await import('./crowns')).standCrowns(ctx, placeValley())
		: undefined;
	/** Makes the garden's baked bounce light: no grid is made in the tier, and one loads when it ends. */
	function makeBounce(): BounceGrid | undefined {
		if (!PARTS.bounce) return undefined;
		return bounceGrid(ctx, params, {
			file: new URL('./bounce-light.json', import.meta.url),
			box: { min: BOUNCE.min, max: BOUNCE.max },
			spacing: BOUNCE.spacing,
			samples: BOUNCE.samples,
			layers: 1,
			albedo: (object, instance, normal, fromSky) => {
				const up = normal[1] as number;
				if (crowns && object === crowns.body) return crowns.colorOf(instance, up, fromSky);
				if (up > 0.999 && object !== land.ground) return BOUNCE.stream;
				return up > 0.55 ? BOUNCE.ground : BOUNCE.rock;
			},
			light: lanternFire.light,
			lamps: () => lanternFire.burn,
			lampClearance: LANTERN_STONE,
			emissive: (_, _instance, material) => lanternFire.glow(material),
		});
	}
	// The lowest tier draws without the probe grid: no bake file, no grid samples in each pixel.
	bounce = tier ? undefined : makeBounce();
	if (grownFirst) {
		await bounce?.ready;
		bounce?.update();
	}
	const crawl = watchCrawl(ctx, () => page.post('too-heavy', {}));

	return {
		onUpdate(dt) {
			crawl(dt);
			const t = time.now;
			// The address's gust goes in before the field steps, so the frame that draws carries it
			// and the readers see its settings at once.
			if (GUST_STRENGTH > 0 && !gustSent && t >= GUST_SEND_AT) {
				gustSent = true;
				camera.getPosition(here);
				wind.gust([here[0] as number, here[2] as number], GUST_STRENGTH);
				page.post('gust', {
					at: t,
					strength: GUST_STRENGTH,
					place: [here[0] as number, here[2] as number],
				});
			}
			// The field's box follows the camera, so it steps before anything reads it.
			wind.update();
			plants?.update();
			stage.update(dt);
			clouds.update(stage.airColor, stage.light, stage.sunToward);
			lightFalls();
			lightBed();
			controls.update(t);
			// In Auto the look follows the hour: the fireflies, the mist and the caustics move to the
			// next time of day as the light does. A change too small to see is not written.
			if (stage.auto) {
				moodMix(stage.hours, next);
				if (
					next.from !== look.from ||
					next.to !== look.to ||
					Math.abs(next.share - look.share) > LOOK_STEP
				)
					showLook(next);
			}
			// The lanterns take their look first, since their bounce burns as they do.
			if (bounce && !tier) bounce.update();
			film.update(dt);
			if (VIEW) {
				const [px, py, pz, tx, ty, tz] = VIEW as [number, number, number, number, number, number];
				camera.setPosition(px, py, pz);
				camera.lookAt(tx, ty, tz);
			}
			bendLight();
			// After the camera moves, so the view under the water turns the frame the camera dips.
			for (let c = 0; c < 3; c++)
				underAir[c] = (stage.airColor[c] as number) + (deepLight[c] as number);
			underwater?.update(underAir, caustics);
			const lens = controls.lens();
			camera.getPosition(here);
			// The lens focuses on the tour's own point, which may lie behind a camera that the address fixes.
			closeLens(here, lens === null && film.mode === 'auto' && !VIEW);
			showShade(false);
			if (lens) post.set(lens);
			if (water?.state) {
				for (let index = 0; index < foamSources.length; index++) {
					const source = foamSources[index] as (typeof foamSources)[number];
					foamPush.x = source.x;
					foamPush.z = source.z;
					foamPush.radius = source.radius;
					foamPush.strength = source.strength;
					foamPush.foam = source.foam;
					water.state.push(foamPush);
				}
			}
			water?.update();
			// The grasses' blades are culled by the frame's own view.
			grasses?.update();
		},
		onLateUpdate(dt) {
			// The particles start where the frame's objects stand, after the wind's field has stepped.
			flora.update();
			leaves?.update();
			air.update();
			clouds.step(camera);
			for (const fall of falls) fall.update();
			// Under the surface, only the creek is heard, so the sound needs to know where the eye is.
			camera.getPosition(here);
			sound.update(dt, (here[1] as number) < WATER + 0.05);
		},
	};
});
