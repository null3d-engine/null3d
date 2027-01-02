// The quality presets as one table of the settings that the engine applies, with a value for each
// preset. The page chooses a preset when the engine starts (chooser.ts), and each setting starts
// at that preset's value. Each setting says when it can change and which values it takes. The
// settings of features that are not built yet keep their planned values in preset-docs.ts, with
// every setting's docs text. Only the docs generator and the tests import that file, so the
// engine's files carry neither. A feature moves its row from there into this table when it
// applies the setting. A setting that a sketch reads is also a member of QualitySettings, and a
// test keeps the two lists equal. A sketch changes only the settings that change during play. The
// rows that the asset tool also reads, with the list of presets, live in plain JavaScript
// (quality/settings.js), so that Node runs them as they stand in the asset tool.

import { QUALITY_PRESETS, SHARED_SETTINGS, settingValue } from '../../quality/settings.js';
import { EngineError } from '../errors/engine-error';
import type { Tier } from '../shared/tier';
import type { TargetFps } from './target';

/** Bytes in a mebibyte. */
export const MIB = 1024 * 1024;

/**
 * A quality preset: `low`, `medium`, `high` or `ultra`, from the lightest to the heaviest. Each
 * preset gives every quality setting a value, and the engine starts with the values of the preset
 * it runs.
 *
 * @category api/quality
 */
export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';

export { QUALITY_PRESETS };

/**
 * When a setting can change: `live` during play, `preset` only with the preset, `start` only when
 * the engine starts, and `load` only before the engine loads, as the engine's memory is fixed then.
 */
export type SettingChange = 'live' | 'preset' | 'start' | 'load';

/**
 * The values a setting takes: a range of numbers, `flag` for true or false, or a list of choices
 * from the lightest to the heaviest. A range costs more at higher values, or at lower values with
 * `heavierBelow`, as an update interval does.
 */
export type SettingValues =
	| { min: number; max: number; whole?: boolean; heavierBelow?: boolean }
	| 'flag'
	| readonly (string | number)[];

/** A row of the preset table. */
export interface Setting {
	/** The value on each preset, from Low to Ultra. */
	presets: readonly [unknown, unknown, unknown, unknown];
	/** The value on each preset on WebGL2, from Low to Ultra, where WebGL2 differs. */
	webgl2?: readonly [unknown, unknown, unknown, unknown];
	changes: SettingChange;
	values: SettingValues;
}

/**
 * The settings that the engine applies, with their value on each preset. The values are starting
 * points, which measurements on phones, tablets and desktops tune.
 */
export const QUALITY_SETTINGS = {
	maxPixelRatio: {
		presets: [1.5, 2, 2, Number.POSITIVE_INFINITY],
		changes: 'live',
		values: { min: 0.5, max: Number.POSITIVE_INFINITY },
	},
	// The fewest device pixels per CSS pixel that the scene draws at, which holds the render scale up
	// on a canvas of a low pixel ratio. 0 sets no floor. A page that caps the pixel ratio below the
	// preset's cap gets a floor of 1 unless it names one (`defaultMinPixelRatio`).
	minPixelRatio: {
		presets: [0, 0, 0, 0],
		changes: 'live',
		values: { min: 0, max: Number.POSITIVE_INFINITY },
	},
	// The range of the render scale, the part of the canvas's width and height that the scene draws
	// at. Dynamic resolution moves the scale within it (resolution.ts).
	minRenderScale: {
		presets: [0.5, 0.6, 0.75, 1],
		changes: 'live',
		values: { min: 0.25, max: 1 },
	},
	maxRenderScale: {
		presets: [1, 1, 1, 1],
		changes: 'live',
		values: { min: 0.25, max: 1 },
	},
	// The highest anisotropy that texture samplers use. WebGPU samplers take at most 16. A change
	// makes the samplers and their bind groups again, and no pipeline.
	maxAnisotropy: {
		presets: [2, 4, 8, 16],
		changes: 'live',
		values: { min: 1, max: 16, whole: true },
	},
	// The four limits (`LIMIT_SETTINGS`). Low, Medium and High hold one number each, the same in
	// every scene: a page or a sketch asks for less, and a larger value counts as the preset's own.
	// Only the page's `raiseLimits` raises one. Ultra has none on desktops (D-553).
	//
	// The GPU memory that textures may take. Past it, the engine drops the largest mip levels of
	// the textures that it can load again, and loads them again once room returns (D-69). Low and
	// Medium stay under half the GPU texture memory at which a tablet's tab died (D-12), and
	// phones and tablets cap every preset at that half (chooser.ts).
	textureMemoryMiB: {
		presets: [256, 512, 1024, Number.POSITIVE_INFINITY],
		changes: 'live',
		values: { min: 64, max: Number.POSITIVE_INFINITY, whole: true },
	},
	// The GPU memory that meshes may take: their vertices, indices and morph deltas. Past it, models
	// draw from their coarser levels of detail, and their finest levels come back with the room.
	geometryMemoryMiB: {
		presets: [128, 256, 512, Number.POSITIVE_INFINITY],
		changes: 'live',
		values: { min: 16, max: Number.POSITIVE_INFINITY, whole: true },
	},
	// The GPU memory that shadow maps may take: the sun's cascades, and the atlas of the spot and
	// point lights. Past it, the maps draw at half their side or less. Each preset's own shadow
	// settings fit with every tile in use, and so does its hero shadow beside two spot lights. A
	// hero gives its size to every tile, so more lights with it pass the limit. High's also holds four
	// cascades of 4,096 texels beside the preset's own atlas, for a page that asks for them (D-553).
	shadowMemoryMiB: {
		presets: [16, 72, 256, Number.POSITIVE_INFINITY],
		changes: 'live',
		values: { min: 1, max: Number.POSITIVE_INFINITY, whole: true },
	},
	// The pixels that the canvas may hold: those of a 2560 x 1440, a 3840 x 2160 and a 6016 x 3384
	// display. High's holds the largest display in wide use, so this limit never lowers the
	// resolution of High on one.
	maxPixels: {
		presets: [2560 * 1440, 3840 * 2160, 6016 * 3384, Number.POSITIVE_INFINITY],
		changes: 'live',
		values: { min: 65536, max: Number.POSITIVE_INFINITY, whole: true },
	},
	// The texel bytes that one frame may upload, so a scene that loads many textures spreads them
	// over frames.
	uploadBytesPerFrame: {
		presets: [2 * MIB, 4 * MIB, 8 * MIB, 16 * MIB],
		changes: 'live',
		values: { min: 64 * 1024, max: 64 * MIB, whole: true },
	},
	// The texels on each side of the square that blends each shadow's edge. The shaders read it
	// from a uniform, so it changes during play with no new pipeline. Tablets draw at a pixel ratio
	// of 2, where the smaller square's edges look jagged, so Medium takes the larger one too. One
	// reads the four texels around the point once, for the lowest quality tier.
	shadowFilter: {
		presets: [3, 5, 5, 5],
		changes: 'live',
		values: [1, 3, 5],
	},
	// The taps of the disc that blends the soft shadow edges of a directional light with an angular
	// size. The radius that the taps fill grows with their count, and a wider edge reads a coarser
	// cascade, so fewer taps keep an edge's width and lose its detail. 0 keeps the fixed filter of
	// `shadowFilter` at any angular size, as phones on Low draw. The taps live in a uniform block, so
	// a change makes no GPU object (D-508).
	softShadowSamples: {
		presets: [0, 16, 24, 32],
		changes: 'live',
		values: [0, 16, 24, 32],
	},
	// The most trace steps of each height-map far sun shadow ray, which reaches the ground past the
	// last shadow cascade. More steps find narrower hills and cost more in the pixels beyond the
	// cascades and in the volumetric fog's cells. 0 draws no such shadow and loads no code for it,
	// as phones on Low draw (D-545).
	landShadowSteps: {
		presets: [0, 20, 24, 32],
		changes: 'live',
		values: [0, 16, 20, 24, 32],
	},
	// The frames between two draws of each far shadow cascade. The nearest cascade draws in every
	// frame, and a far cascade keeps its layer of the shadow map in between.
	farCascadeInterval: {
		presets: [4, 3, 2, 2],
		changes: 'live',
		values: { min: 1, max: 8, whole: true, heavierBelow: true },
	},
	// Whether a far cascade draws out of turn once a caster in it may have moved by a texel.
	// Every preset turns it on: a far cascade that keeps its turns leaves each moving shadow behind
	// its caster until the next turn, and a camera high above a town sees nothing nearer than the
	// far cascades. D-528 gives the rule and the figures.
	followMovingCasters: {
		presets: [true, true, true, true],
		changes: 'live',
		values: 'flag',
	},
	// Whether each shadow cascade keeps the casters that never move in a map of their own, which it
	// copies before it draws the others. A cascade's map takes as much memory as its layer of the
	// shadow map, so phones and tablets on the two lower presets keep none, and the core keeps only
	// those that `shadowMemoryMiB` has room for. WebGL2 cannot copy depth, so the setting does nothing
	// there.
	keepStillShadows: {
		presets: [false, false, true, true],
		changes: 'live',
		values: 'flag',
	},
	// How often a far character's pose updates: once in this many frames. A sketch reads it and
	// gives it to `animator.setUpdateInterval`, which holds out a character near the camera at 1.
	// The job workers then sample, blend and compose a far crowd less often, which is the saving:
	// the vertex shaders still skin every character in every pass, and only a mesh the skinning
	// pass skins skips a held pose. A higher value costs less, with more visible stepping. The
	// governor raises it after every other live step.
	farAnimationInterval: {
		presets: [4, 4, 2, 1],
		changes: 'live',
		values: { min: 1, max: 4, whole: true, heavierBelow: true },
	},
	// The share of each shadow cascade's length, at its far end, over which its shadow blends into
	// the next cascade's, so no line shows where they meet. Only the band's pixels read a second
	// layer of the shadow map. D-73 gives the figures.
	shadowCascadeBlend: {
		presets: [0.1, 0.1, 0.1, 0.1],
		changes: 'live',
		values: { min: 0, max: 0.5 },
	},
	// The sun's cast shadows, which a sketch gives its directional lights' `castShadows` option.
	// Every preset starts them on. The lowest quality tier keeps them on, and takes its savings
	// elsewhere: switching them off and on with the tier read as a flash (D-472).
	castShadows: {
		presets: [true, true, true, true],
		changes: 'live',
		values: 'flag',
	},
	// The texels on the short side of the base of bloom's mip chain. The glow keeps its size at any
	// base: a smaller base drops the chain's narrowest levels, which costs less and softens the
	// glow's core. Low runs on phones at render scales down to 0.5, where a larger base would cost
	// more than the scene's pixels need. Low's 64 costs less than the method before it on Adreno and
	// Mali phones, and has six fewer passes than 512, which matters most on PowerVR GPUs (D-21). A
	// change makes the chain's targets again; the governor's step halves a larger base with no new
	// GPU object.
	bloomSize: {
		presets: [64, 512, 512, 512],
		changes: 'live',
		values: [64, 128, 256, 512],
	},
	// Whether the sketch draws bloom's glow, which it turns on through `post.set`. Every preset
	// starts it on. The lowest quality tier turns it off when the frames still miss with the render
	// scale at the preset's floor (D-382).
	bloom: {
		presets: [true, true, true, true],
		changes: 'live',
		values: 'flag',
	},
	aoScale: SHARED_SETTINGS.aoScale,
	contactShadowSteps: SHARED_SETTINGS.contactShadowSteps,
	// The taps of depth of field's gather at half the render size: a spiral of taps over a disk
	// around a center tap. More taps fill a wide blur more smoothly. 0 draws no depth
	// of field even when the sketch turns it on. The taps live in a uniform block, so a change
	// makes no GPU object; a change to or from 0 adds or removes depth of field's passes (D-119).
	dofSamples: {
		presets: [0, 22, 43, 71],
		changes: 'live',
		values: [0, 16, 22, 43, 71],
	},
	// The taps of motion blur's gather at the render size, half of them on each side of the pixel
	// along its streak. More taps draw a long streak more smoothly. 0 draws no motion blur even when
	// the sketch turns it on. The count lives in a uniform block, so a change makes no GPU object; a
	// change to or from 0 adds or removes motion blur's passes (D-502).
	motionBlurSamples: {
		presets: [6, 10, 16, 24],
		changes: 'live',
		values: [0, 6, 10, 16, 24],
	},
	// The taps of each step of the subsurface blur, which spreads skin's light under its surface:
	// across, then down, each over a line of taps around the pixel. High and Ultra blur; Low and
	// Medium, where phones, tablets, WebGL2 and compatibility mode draw, are 0, which draws no skin
	// pass and no blur even where materials have a scatter radius. At 0 the pre-integrated lookup
	// form draws in the main material shaders instead (D-549). The taps live in a uniform block, so
	// a change makes no GPU object; a change to or from 0 adds or removes the blur's passes.
	subsurfaceSamples: {
		presets: [0, 0, 17, 25],
		changes: 'live',
		values: [0, 11, 17, 25],
	},
	ssrScale: SHARED_SETTINGS.ssrScale,
	// The most steps of each reflected ray's march through the depth pyramid. A step crosses a cell
	// of the pyramid, which grows as the ray finds open space, so rays that travel far need more
	// steps. They live in a uniform block, so a change makes no GPU object (D-134).
	ssrSteps: {
		presets: [16, 24, 48, 64],
		changes: 'live',
		values: [16, 24, 32, 48, 64],
	},
	bounceRays: SHARED_SETTINGS.bounceRays,
	// How automatic exposure meters the scene while a sketch turns it on: `histogram` bins a grid of
	// 128 samples on the short side in compute shaders, on WebGPU; `downsample` draws 16 x 16 cells
	// and meters them in one texel, on every GPU path. WebGL2 has no compute shaders, so it always
	// takes the downsample. Low takes it everywhere, as the cheaper path for phones. A change makes
	// no GPU object it has not made before (D-148).
	exposureMeter: {
		presets: ['downsample', 'histogram', 'histogram', 'histogram'],
		changes: 'live',
		values: ['downsample', 'histogram'],
	},
	// The slices of the volumetric fog's grid along the view. The grid's columns follow: 64, 96 or
	// 128 cells on the canvas's short side for 32, 64 or 96 slices. 0 draws no volumetric fog even
	// when the sketch turns it on: the fog keeps its sun glow, which phones on Low draw at no cost.
	// A change makes the grid's textures again; a change to or from 0 adds or removes its passes
	// (D-133).
	fogSlices: {
		presets: [0, 32, 64, 96],
		changes: 'live',
		values: [0, 32, 64, 96],
	},
	// The size of the textures of reflection passes whose `scale` option names none, as a share of
	// the render size each way. A reflection draws the scene a second time, so its cost follows its
	// pixels: half the size each way draws a quarter of them. A change makes the texture again on
	// the next frame. D-120 gives the figures.
	reflectionScale: {
		presets: [0.25, 0.5, 0.5, 1],
		changes: 'live',
		values: [0.25, 0.5, 1],
	},
	// The texels across the largest level of each reflection probe's map, an octahedral map of the
	// whole sphere. A probe captures the scene through six views of half that size, and costs its
	// pixels only while it captures. 256 keeps a polished floor's reflection sharp on a desktop's
	// screen. Low's 128 takes a quarter of the memory, for phones' small screens. A change makes
	// the maps again and captures every probe again (D-149).
	probeSize: {
		presets: [128, 256, 256, 256],
		changes: 'live',
		values: [128, 256, 512],
	},
	// The most area lights that one frame shades: the ones that give the camera the most light when
	// more are in view, and a light that crosses the cap fades over a few frames. An area light costs
	// a surface several times what a point light costs, so phones shade fewer. A change makes no GPU
	// object (D-145).
	areaLights: {
		presets: [4, 8, 16, 32],
		changes: 'live',
		values: { min: 0, max: 64, whole: true },
	},
	// Soft particles: while a particle system fades near the surfaces behind it, the camera copies
	// its opaque depth once per frame, which splits its opaque and transparent passes. Low, which
	// phones draw, keeps one render pass and draws particles with hard edges (D-131).
	softParticles: {
		presets: [false, true, true, true],
		changes: 'live',
		values: 'flag',
	},
	// The error in pixels under which a mesh's coarser level of detail draws: Godot's rule of one
	// pixel, and two on Low, where phones draw. The render scale counts in the pixels, so a lower
	// scale picks coarser levels too. A bound that covers fewer pixels than this draws nothing, and
	// the levels' hiding fades out with the same band. 0 draws every mesh's base level. D-137 gives
	// the figures.
	lodThreshold: {
		presets: [2, 1, 1, 1],
		changes: 'live',
		values: { min: 0, max: 16, heavierBelow: true },
	},
	// The error in texels of a shadow map under which a caster's coarser level, and its tree's
	// coarser patches, draw in that map: one texel on every preset, as three.js's meshlet pipeline
	// picks. The normal bias moves receivers by up to a texel, so a caster's level never shadows
	// its own surface. Each cascade and tile picks in its own texels, whatever the camera's
	// distance, so a far cascade that keeps its depth between draws stays right. Low's smaller maps
	// have larger texels, which pick coarser levels there already. A caster whose bounds cover fewer
	// texels than this draws nothing in the map. 0 draws every caster's base level. D-137 gives the
	// figures.
	lodShadowThreshold: {
		presets: [1, 1, 1, 1],
		changes: 'live',
		values: { min: 0, max: 16, heavierBelow: true },
	},
	// The size in pixels of a median leaf card at which a mesh of leaf cards starts to draw fewer,
	// larger cards, at a level of detail threshold of one pixel: a larger threshold thins them
	// nearer, in the same ratio, and the governor's raise of the threshold leaves them alone. The
	// sun's shadow cascades thin a plant's cards as the camera sees them, and a spot or point
	// light's shadow, which keeps its depth while the camera moves, draws every card. 0 draws every
	// card. D-470 gives the figures.
	cardThinning: {
		presets: [12, 12, 12, 12],
		changes: 'live',
		values: { min: 0, max: 64, heavierBelow: true },
	},
	// The most device pixels to a CSS pixel that `cardThinning` counts for. A dense screen shows a
	// leaf card at the same angle through more pixels, so counting device pixels alone draws far more
	// cards there than a plain screen shows of the same plant. Medium and High count CSS pixels up to
	// a ratio of 2. Medium takes High's value, or it would draw more cards than High. Low's raised
	// threshold and capped pixel ratio thin its cards at a larger angle already, and Ultra draws the
	// dense screen's own detail. The render scale counts in the ratio, so on a dense screen a lower
	// scale does not thin the plants. D-470 gives the figures.
	cardPixelRatio: {
		presets: [1, 2, 2, 1],
		changes: 'live',
		values: { min: 1, max: 4, heavierBelow: true },
	},
	// Whether a source's distance band fades at each edge, through a short dithered band. A level's
	// own hand-over follows the level, whatever this setting: a hand-set level fades because its
	// switch shows, and a measured one switches at once because it does not. Low cuts distance
	// bands: the dither's discard costs tile GPUs their hidden-surface removal in the band.
	lodFade: {
		presets: [false, true, true, true],
		changes: 'live',
		values: 'flag',
	},
	// Whether the background's physical sky draws from its own tables, or the analytic sky stands
	// in for it, matched in brightness. The coordinator kept the analytic sky on Low, which phones
	// draw; the tables' cost per preset is in D-143. A change makes no GPU object until the other
	// sky first draws.
	physicalSky: {
		presets: [false, true, true, true],
		changes: 'live',
		values: 'flag',
	},
	// The steps of each ray of the sky's volumetric cloud tier, which replaces the flat layer on the
	// presets above 0. Low and Medium draw the flat layer, a few reads of two-dimensional noise;
	// High and Ultra march a cloud volume, so the steps are the tier's cost. The figures are in
	// D-297. 0 draws the flat layer, and a change makes no GPU object until the tier first draws.
	cloudSteps: {
		presets: [0, 0, 32, 48],
		changes: 'live',
		values: { min: 0, max: 64, whole: true },
	},
	// Software occlusion culling on WebGL2: the job workers draw the objects marked as blockers
	// into a small depth buffer, and hide what lies wholly behind them. Off on every preset: on
	// phones and tablets it cost the job workers several times what it saved in drawing (D-22). A
	// scene that measures a gain turns it on.
	softwareOcclusion: {
		presets: [false, false, false, false],
		changes: 'live',
		values: 'flag',
	},
	// Parallax occlusion mapping steps through a displacement map's relief at each pixel of the
	// materials that ask for it, a dozen texture reads or more. Low runs on phones, where those
	// materials draw with their displacement alone (D-136).
	parallax: {
		presets: [false, true, true, true],
		changes: 'live',
		values: 'flag',
	},
	// The frame-budget governor (governor.ts), which lowers the live settings above when frames take
	// too long and raises them again when they have time to spare. No preset turns it on: the page
	// does on phones and tablets, which slow down as they heat up (chooser.ts). A desktop keeps the
	// picture that the calibration settled on, so a busy moment costs frames and not quality (D-474).
	governor: {
		presets: [false, false, false, false],
		changes: 'live',
		values: 'flag',
	},
	// Whether the governor may raise the level threshold as one of its steps, trading model detail
	// for frames. False leaves every model's level where its distance puts it while the governor's
	// other steps still run, for a scene whose models read badly at a coarse level near the camera.
	governorLevels: {
		presets: [true, true, true, true],
		changes: 'live',
		values: 'flag',
	},
	// FXAA on every preset that the engine picks by itself, on every kind of device. MSAA lights a
	// pixel once for each triangle in it, so it multiplies the cost of a scene's light. Ultra, which
	// only a page or a player picks, keeps MSAA for the lines that FXAA breaks (D-556).
	antialias: {
		presets: ['fxaa', 'fxaa', 'fxaa', 'msaa'],
		changes: 'preset',
		values: ['none', 'fxaa', 'msaa'],
	},
	// The cascades of a directional light's shadows, and the texels on each side of each cascade's
	// layer of the shadow map, for each light that names neither. The shadow map's size follows from
	// them. One cascade spreads its texels over the
	// whole shadow distance, which blurs the near shadows, so Low keeps two. Medium keeps three,
	// as two make the near shadows coarser on a tablet's sharp screen.
	shadowCascades: {
		presets: [2, 3, 3, 4],
		changes: 'preset',
		values: { min: 1, max: 4, whole: true },
	},
	shadowMapSize: {
		presets: [1024, 2048, 2048, 4096],
		changes: 'preset',
		values: [512, 1024, 2048, 4096],
	},
	// The tiles of the shadow atlas that spot and point lights cast their shadows into: a spot light
	// takes one, and a point light six. The lights that look largest from the camera get them
	// first. 0 turns their shadows off. The atlas grows to the layers that the lights fill, and
	// keeps them while some light casts.
	shadowTiles: {
		presets: [4, 8, 16, 24],
		changes: 'preset',
		values: { min: 0, max: 24, whole: true },
	},
	// Texels on each side of each tile of the shadow atlas. A tile takes 4 bytes per texel.
	shadowTileSize: {
		presets: [512, 512, 1024, 1024],
		changes: 'preset',
		values: [256, 512, 1024, 2048],
	},
	// Texels on each side of the tile that holds the sun's hero object. The tile is a layer of the
	// atlas, so every layer takes its size: the number that keeps a car's shadow four times finer
	// than the nearest cascade's grows the whole atlas. High takes 2,048 and Ultra 4,096, where the
	// cascades' texels are finer.
	heroTileSize: {
		presets: [1024, 2048, 2048, 4096],
		changes: 'preset',
		values: [1024, 2048, 4096],
	},
	// Point lights cast shadows into six tiles each, so only the heavier presets turn them on.
	pointLightShadows: {
		presets: [false, false, true, true],
		changes: 'preset',
		values: 'flag',
	},
	// Moment transparency: the blended surfaces draw into a store of four depth moments and a
	// colour sum, in any order, and a composite blends them over the scene. It is nearer an exact
	// back-to-front blend than the weighted blending is, and it draws those surfaces twice. Off on
	// every preset: it costs twice the weighted layer's bytes a frame and three full-screen steps
	// of anti-aliasing, so a scene that wants it turns it on and pays for it (D-261).
	momentTransparency: {
		presets: [false, false, false, false],
		changes: 'preset',
		values: 'flag',
	},
	depthPrepass: SHARED_SETTINGS.depthPrepass,
	gpuOcclusion: SHARED_SETTINGS.gpuOcclusion,
	// The light clustering's slices follow the depth that the frame before measured. On WebGPU a
	// fitted slice lists about half the lights per shaded fragment, but every fragment reads the
	// grid's header to find its slice. That read costs more on a weak phone than the shorter light
	// loop saves, so Low keeps the CPU's slicing there. Medium and above fit it (D-264).
	lightFit: {
		presets: [false, true, true, true],
		changes: 'live',
		values: 'flag',
	},
	// The most morph weights of each object that WebGL2 draws. Its vertex shaders morph in every
	// pass that draws a mesh, shadow passes too, and skip a target whose weight is 0, so the cap
	// bounds the reads of each pass. WebGPU morphs once per frame in its skinning pass and draws
	// every weight. Low keeps three.js's old limit of 8 active targets.
	morphTargets: {
		presets: [8, 16, 32, 64],
		changes: 'preset',
		values: { min: 1, max: 256, whole: true },
	},
	memoryMaximumMiB: SHARED_SETTINGS.memoryMaximumMiB,
} as const satisfies Record<string, Setting>;

/** The name of a setting that the engine applies. */
export type QualitySettingName = keyof typeof QUALITY_SETTINGS;

/** A setting's value type, from its values on the presets, WebGL2's own among them. */
export type SettingValue<K extends QualitySettingName> =
	| (typeof QUALITY_SETTINGS)[K]['presets'][number]
	| ((typeof QUALITY_SETTINGS)[K] extends { webgl2: readonly (infer V)[] } ? V : never);

/**
 * The quality settings that a sketch reads and changes through `ctx.quality`. Each starts at the
 * value of the preset that the engine runs, or at the value of the page's `createEngine` option
 * for the setting.
 *
 * @category api/quality
 */
export interface QualitySettings {
	/**
	 * The highest device pixel ratio that the engine draws at. The canvas's drawing buffer is its
	 * CSS size times the lower of this and the screen's pixel ratio. `Infinity` draws at the
	 * screen's full ratio. It takes a number from 0.5 up, and changes during play: the canvas takes
	 * its new size within a frame or two.
	 */
	maxPixelRatio: number;
	/**
	 * The fewest device pixels per CSS pixel that the scene draws at, a number from 0 up. Where the
	 * canvas's pixel ratio times the render scale would go below it, the render scale stops. It holds
	 * in the lowest quality tier too, and follows the canvas's pixel ratio as the window changes
	 * screen or zoom. It never draws more pixels than the canvas has at `maxRenderScale`. 0 sets no
	 * floor. It changes during play.
	 *
	 * Every preset's value is 0. Where the page or the sketch sets `maxPixelRatio` below the
	 * preset's value and sets no `minPixelRatio`, it is 1, or that cap where the cap is below 1. A
	 * sketch that sets `minRenderScale` itself takes that default off.
	 */
	minPixelRatio: number;
	/**
	 * The lowest render scale: the smallest part of the canvas's width and height that the scene
	 * draws at when frames take too long. The engine draws the scene at a render scale between this
	 * and `maxRenderScale`, and scales the image up to the canvas. It takes a number from 0.25 to
	 * 1, at most `maxRenderScale`, and changes during play. 1 keeps the whole canvas.
	 */
	minRenderScale: number;
	/**
	 * The highest render scale, where the engine starts. It takes a number from 0.25 to 1, and
	 * changes during play. With `minRenderScale` at the same value, the scene always draws at that
	 * scale.
	 */
	maxRenderScale: number;
	/**
	 * The highest anisotropy that textures sample with. A texture whose own `anisotropy` option is
	 * higher samples at this value. It takes a whole number from 1 to 16, and changes during play.
	 */
	maxAnisotropy: number;
	/**
	 * The GPU memory in MiB that textures may take: 256, 512 or 1,024 on Low, Medium and High, and no
	 * limit (`Infinity`) on Ultra. On phones and tablets it is at most 1,008 on every preset. When the
	 * textures take more, the engine drops the largest mip levels of the textures that it can load
	 * again from their files, and loads those levels again once room returns. A page or a sketch can
	 * ask for less than the preset's limit; a larger value counts as the limit, which only the page's
	 * `raiseLimits` raises. It takes a whole number from 64 up, or `Infinity`, and changes during
	 * play.
	 */
	textureMemoryMiB: number;
	/**
	 * The GPU memory in MiB that meshes may take, with their vertices, indices and morph deltas: 128,
	 * 256 or 512 on Low, Medium and High, and no limit (`Infinity`) on Ultra. When the meshes take
	 * more, models with levels of detail draw from a coarser level, and get their finest levels back
	 * once room returns. A mesh with no coarser level stays as it is. A page or a sketch can ask for
	 * less than the preset's limit; a larger value counts as the limit, which only the page's
	 * `raiseLimits` raises. It takes a whole number from 16 up, or `Infinity`, and changes during
	 * play.
	 */
	geometryMemoryMiB: number;
	/**
	 * The GPU memory in MiB that shadow maps may take, the sun's and those of the spot and point
	 * lights together: 16, 72 or 256 on Low, Medium and High, and no limit (`Infinity`) on Ultra. When
	 * the shadow settings ask for more, the engine halves the side of the maps that take the most
	 * until they fit, and every light keeps its shadow. A page or a sketch can ask for less than the
	 * preset's limit; a larger value counts as the limit, which only the page's `raiseLimits` raises.
	 * It takes a whole number from 1 up, or `Infinity`, and changes during play.
	 */
	shadowMemoryMiB: number;
	/**
	 * The most pixels that the canvas holds: 3,686,400 (2560 x 1440), 8,294,400 (3840 x 2160) or
	 * 20,358,144 (6016 x 3384) on Low, Medium and High, and no limit (`Infinity`) on Ultra. A canvas
	 * of more device pixels keeps its shape and draws at a lower pixel ratio. A page or a sketch can
	 * ask for less than the preset's limit; a larger value counts as the limit, which only the page's
	 * `raiseLimits` raises. It takes a whole number from 65,536 up, or `Infinity`, and changes during
	 * play.
	 */
	maxPixels: number;
	/**
	 * The texel bytes that one frame may upload, so that loading many textures does not make one
	 * frame slow. A larger texture goes up in bands of rows over several frames. Until the scene
	 * first settles, a slow frame may upload more, unless the sketch sets this itself. It takes a
	 * whole number from 65,536 (64 KiB) to 67,108,864 (64 MiB), and changes during play.
	 */
	uploadBytesPerFrame: number;
	/**
	 * The texels on each side of the square of shadow map texels that blend into each point's
	 * shadow: 3 or 5, or 1 to blend only the four texels around the point. A larger square gives
	 * softer shadow edges and costs more per pixel that receives shadows. It changes during play.
	 */
	shadowFilter: 1 | 3 | 5;
	/**
	 * The samples that blend each soft shadow edge of a light with an `angularSize`: 0, 16, 24 or
	 * 32. More samples keep more detail in a wide edge and cost more in the pixels near edges. 0
	 * draws every edge with the fixed square of `shadowFilter`. It changes nothing for a light with
	 * no angular size. It changes during play.
	 */
	softShadowSamples: 0 | 16 | 24 | 32;
	/**
	 * The most trace steps of each height-map far sun shadow ray: 0, 16, 20, 24 or 32. The presets
	 * give 0, 20, 24 and 32 from Low to Ultra. 0 draws no such shadow. The terrain's height map ([`scene.setHeightMap`]) casts the sun's
	 * shadow past the last shadow cascade, on lit surfaces and in the volumetric fog's air. More
	 * steps find narrower hills, and a ray over open ground takes few of them. The trace runs
	 * only beyond the last cascade, so near pixels and scenes without a height map pay nothing. It
	 * changes during play.
	 */
	landShadowSteps: 0 | 16 | 20 | 24 | 32;
	/**
	 * How often each far shadow cascade draws: once in this many frames, a whole number from 1 to
	 * 8. The nearest cascade draws in every frame, and the far ones take turns. A far cascade
	 * draws before its turn once a caster in it may have moved by a texel of its map, so moving
	 * shadows follow their casters. A higher value costs less where far cascades hold still casters
	 * alone. It changes during play.
	 */
	farCascadeInterval: number;
	/**
	 * True when a far shadow cascade draws before its turn once a caster in it may have moved by a
	 * texel of its map since it last drew, so moving shadows stay under their casters. False keeps
	 * each far cascade to its turns of `farCascadeInterval` frames: a moving shadow in a far
	 * cascade then trails its caster by up to that many frames less one, and the frames draw fewer
	 * shadow passes. The governor then leaves `farCascadeInterval` as set, so the trail never
	 * grows. Every preset turns it on. It changes during play.
	 */
	followMovingCasters: boolean;
	/**
	 * True when each shadow cascade keeps the casters that never move in a map of their own. A
	 * cascade that draws copies that map and draws only the moving casters over it, so a scene of
	 * many still casters draws its shadows for less GPU time. Each kept map takes as much GPU memory
	 * as the cascade's own, and a cascade gets one only while all shadow maps together then stay
	 * within `shadowMemoryMiB`. Without one it draws every caster, and the shadows look the same. A cascade draws its still casters again when the light turns, when one of them
	 * changes, and at intervals while the camera moves. It has no effect on WebGL2. High and Ultra
	 * turn it on. It changes during play.
	 */
	keepStillShadows: boolean;
	/**
	 * How often a far character's pose updates: once in this many frames, from 1 to 4. Give it to
	 * `animator.setUpdateInterval` for the characters that the camera sees from far. Give 1 to the
	 * ones near it, so a crowd samples and skins less without a near character stepping. The
	 * governor raises it when frames take too long, after its shadow and effect steps and before
	 * its step of the volumetric fog. It changes during play.
	 */
	farAnimationInterval: number;
	/**
	 * The share of each shadow cascade's length, at its far end, over which its shadow blends into
	 * the next cascade's, from 0 to 0.5. The blend hides the line where a near cascade's sharper
	 * shadows hand over to a far cascade's softer ones. Pixels in the band read both cascades, so a
	 * wider band costs a little more. 0 hands over at once. It changes during play.
	 */
	shadowCascadeBlend: number;
	/**
	 * True while the engine draws the sun's cast shadows, which a sketch gives its directional
	 * lights' `castShadows` option. The engine holds every directional light's own choice to this
	 * setting, so a light draws none while it is false. Every preset starts it on, and the lowest
	 * quality tier keeps it on. It changes during play.
	 */
	castShadows: boolean;
	/**
	 * The texels on the short side of the largest level of bloom's chain: 64, 128, 256 or 512. A
	 * smaller value costs less and keeps the glow's size, with a softer core. The base never takes
	 * more than half the drawn image's short side. It changes during play, which makes bloom's
	 * targets again.
	 */
	bloomSize: 64 | 128 | 256 | 512;
	/**
	 * True while the engine draws bloom's glow, which a sketch turns on through `post.set`. The
	 * engine holds that glow to this setting, so it stays off while the setting is false. Every
	 * preset starts it on. The lowest quality tier turns it off when the frames still miss with
	 * the render scale at the preset's floor. It changes during play.
	 */
	bloom: boolean;
	/**
	 * The size of ambient occlusion's targets, as a share of the render size each way: 0.5, 0.25,
	 * or 0, which draws no ambient occlusion even when `post.set` turns it on. A smaller share costs
	 * less, with softer occlusion. It changes during play: 0.5 and 0.25 make no GPU object, and a
	 * change to or from 0 adds or removes ambient occlusion's passes.
	 */
	aoScale: 0 | 0.25 | 0.5;
	/**
	 * The steps of each search for the sun's contact shadows: 4, 8 or 16, or 0, which draws none.
	 * More steps find thinner contacts and cost more. Contact shadows need a directional light that
	 * casts shadows, with a `contactDistance` above 0. They read the depth of a prepass, which they
	 * turn on where the preset leaves it off. It changes during play.
	 */
	contactShadowSteps: 0 | 4 | 8 | 16;
	/**
	 * The taps of depth of field's gather: 16, 22, 43 or 71, or 0, which draws no depth of field
	 * even when `post.set` turns it on. More taps fill a wide blur more smoothly and cost more. It
	 * changes during play.
	 */
	dofSamples: 0 | 16 | 22 | 43 | 71;
	/**
	 * The taps of motion blur's gather: 6, 10, 16 or 24, or 0, which draws no motion blur even when
	 * `post.set` turns it on. More taps draw a long streak more smoothly and cost more. It changes
	 * during play.
	 */
	motionBlurSamples: 0 | 6 | 10 | 16 | 24;
	/**
	 * The taps of each step of the subsurface blur, which spreads the light under the surface of
	 * materials with a `subsurfaceRadius`, such as skin: 11, 17 or 25, or 0, which draws no blur and
	 * lets the pre-integrated lookup draw in the main material shaders instead. More taps spread a
	 * wide blur more smoothly and cost more. High takes 17 and Ultra 25; Low and Medium take 0.
	 * The blur needs HDR color: a value above 0 that the page or the sketch gives moves
	 * compatibility mode from its 8-bit path to HDR color, as bloom does. The lookup draws on both
	 * paths. It changes during play.
	 */
	subsurfaceSamples: 0 | 11 | 17 | 25;
	/**
	 * The size of screen-space reflections' grid, as a share of the render size each way: 0.5,
	 * 0.25, or 0, which draws no screen-space reflections even when `post.set` turns them on. A
	 * smaller share costs less, with blockier edges where reflections start and stop. The share
	 * holds while ambient occlusion, contact shadows or bounce light draw at half size: each traced
	 * texel then stands for a block of their texels. It changes during play: 0.5 and 0.25 make no
	 * GPU object, and a change to or from 0 adds or removes the reflections' passes.
	 */
	ssrScale: 0 | 0.25 | 0.5;
	/**
	 * The most steps of each reflected ray's march: 16, 24, 32, 48 or 64. More steps let rays reach
	 * farther objects and cost more. It changes during play.
	 */
	ssrSteps: 16 | 24 | 32 | 48 | 64;
	/**
	 * The samples that each texel of screen-space bounce light takes: 0, 4, 8 or 16. 0 draws no
	 * bounce light, which leaves the environment's indirect light alone. Each sample takes the light
	 * that the frame before showed at a screen texel near the surface, so more samples make the
	 * light smoother and cost more. It changes during play.
	 */
	bounceRays: 0 | 4 | 8 | 16;
	/**
	 * How automatic exposure meters the scene's brightness while `post.set` turns it on:
	 * `histogram` bins a grid of samples in compute shaders, on WebGPU, and `downsample` averages
	 * 16 x 16 cells of the image, on every GPU path. WebGL2 always takes the downsample. The
	 * downsample costs less, with a coarser meter. It changes during play.
	 */
	exposureMeter: 'downsample' | 'histogram';
	/**
	 * The slices of the volumetric fog's grid along the view: 32, 64 or 96, with 64, 96 or 128
	 * cells across its short side, or 0, which draws no volumetric fog even when `scene.setFog`
	 * turns it on. The fog then keeps its sun glow. More slices give finer light shafts and cost
	 * more. It changes during play.
	 */
	fogSlices: 0 | 32 | 64 | 96;
	/**
	 * The size of a reflection pass's texture, as a share of the render size each way: 1, 0.5 or
	 * 0.25, for each reflection whose `scale` option names none. A reflection draws the scene again,
	 * so a smaller share costs less, with a softer reflection. It changes during play, which makes
	 * the reflections' textures again.
	 */
	reflectionScale: 0.25 | 0.5 | 1;
	/**
	 * The texels across the largest level of each reflection probe's map: 128, 256 or 512. A larger
	 * map gives sharper reflections on polished surfaces, and takes four times the memory for each
	 * step. It changes during play, which makes the maps again and captures every probe again.
	 */
	probeSize: 128 | 256 | 512;
	/**
	 * The most rectangle and tube lights that one frame shades, a whole number from 0 to 64. When
	 * more are in view, the ones that give the camera the most light shade: the brightest and
	 * largest, for their distance. A light that joins or leaves them fades over a few frames. An area
	 * light costs each surface it reaches several times what a point light costs. It changes during
	 * play.
	 */
	areaLights: number;
	/**
	 * Whether the light clustering fits its depth slices to the depth that the frame before
	 * measured, on WebGPU. A fitted slice lists fewer lights per shaded fragment, and every
	 * fragment reads the grid's header to find its slice. False keeps the CPU's slicing and its
	 * lookup in the frame uniform. It changes during play.
	 */
	lightFit: boolean;
	/**
	 * The error in pixels under which a mesh's coarser level of detail draws (see
	 * `mesh.setLevels`). Each object and instance row draws the coarsest level whose error covers
	 * fewer pixels than this on the screen, at the render scale. A larger number draws coarser
	 * levels nearer the camera, which costs less. 0 draws every mesh's base level. It takes a number
	 * from 0 to 16, and changes during play.
	 */
	lodThreshold: number;
	/**
	 * The error in texels of a shadow map under which a shadow caster's coarser level of detail
	 * draws in that map. Each cascade and each spot or point light's tile picks the level in its
	 * own texels, whatever the camera's distance, so a shadow map that keeps its depth between
	 * draws stays right as the camera moves. A caster whose bounds cover fewer texels than this
	 * draws nothing in the map. A larger number draws coarser casters, which costs less. 0 draws
	 * every caster's base level. It takes a number from 0 to 16, and changes during play.
	 */
	lodShadowThreshold: number;
	/**
	 * The size in pixels of a median leaf card at which a mesh of leaf cards starts to thin them:
	 * past that distance it draws a shrinking share of the crown's card area, each card grown so
	 * the crown keeps its cover, and switches to levels that hold only the cards that still draw
	 * (see `levels: { cards: true }` and the asset tool's `--lod`). The `lodThreshold` setting
	 * scales it, so a larger threshold thins nearer; the governor's raise of that threshold does
	 * not, so no step of the governor thins every plant at once. A larger number thins nearer the
	 * camera, which costs less. 0 draws every card. It takes a number from 0 to 64, and changes
	 * during play.
	 */
	cardThinning: number;
	/**
	 * The most device pixels to a CSS pixel that `cardThinning` counts for. The engine multiplies
	 * `cardThinning` by the pixel ratio of the drawn picture, which is the canvas's pixel ratio times
	 * the render scale, from 1 up to this number. So a plant thins at the same size to the eye on a
	 * plain and on a dense screen. 1 counts device pixels, which keeps more cards on a dense screen
	 * and costs more. It takes a number from 1 to 4, and changes during play.
	 */
	cardPixelRatio: number;
	/**
	 * Whether a mesh's distance band, from `setDrawRange`, fades at each edge over a short band
	 * where a dither pattern drops a growing share of the pixels, so the mesh does not pop. False
	 * cuts each edge at once. A level of detail's own hand-over follows the level: a hand-set
	 * level fades whatever this setting, and a measured one switches at once until the governor
	 * raises the threshold above about one and a half pixels, where it fades. It changes during
	 * play.
	 */
	lodFade: boolean;
	/**
	 * Whether `{ atmosphere }` backgrounds draw the physical sky from its tables. False draws the
	 * analytic `{ sky }` background in its place, with the same sun, moon, air and clouds, matched
	 * to the physical sky's brightness, and keeps the haze on distant objects. It changes during
	 * play.
	 */
	physicalSky: boolean;
	/**
	 * The steps of each ray of the sky's volumetric cloud tier. Above 0 the sky draws volumetric
	 * clouds in place of the flat layer, from the same cloud settings, with this many steps along
	 * each ray; 0 draws the flat layer, as the lighter presets do. It changes during play. The noise
	 * field and the tier's shaders load at its first use. The sky's environment map marches at most
	 * 16 steps, and draws them only from a start above 0, because it picks its tier's shaders then.
	 */
	cloudSteps: number;
	/**
	 * Whether the frame-budget governor runs. When frames take too long, it lowers the settings one
	 * step at a time: a sketch's budget and the render scale in turn, a budget's step first, so a
	 * sketch's system scales down before the render scale reaches `minRenderScale`; once the scale
	 * is at its floor, the budgets' remaining steps come first. Then it raises `lodThreshold` up to
	 * four times while a mesh has levels of detail. Then it lowers how often far shadow cascades
	 * draw, the shadow filter, bloom's size while bloom is on, ambient occlusion's scale while it
	 * draws, the scale of screen-space reflections while they draw, the steps of contact shadows,
	 * how often far characters' poses update, and the volumetric fog's slices while it draws. It
	 * raises them again, in the reverse order, once frames have time to spare.
	 * `quality.governor` reports its steps. False keeps the render scale at `maxRenderScale`, every
	 * budget at full scale and the other settings as set, as benchmarks and captures need. It is on
	 * by default on phones and tablets, and off on desktops, at every preset. It changes during play.
	 */
	governor: boolean;
	/**
	 * Whether the governor may raise `lodThreshold` as one of its steps, trading model detail for
	 * frames. True does, up to two doublings (four times the setting) while a mesh has levels of
	 * detail. False leaves every model's level where its distance puts it, while the governor's
	 * other steps still run, so a model stays whole near the camera on a slow device. It changes
	 * during play.
	 */
	governorLevels: boolean;
	/**
	 * How the engine smooths the edges of what it draws: `msaa` draws 4 samples per pixel, `fxaa`
	 * smooths edges in the final pass, and `none` leaves them sharp. The mode changes with the
	 * preset: `fxaa` on Low, Medium and High, and `msaa` on Ultra. FXAA breaks lines thinner than a
	 * pixel into dots, so a scene of wires, railings or text asks for `msaa`. `engine.quality` reads
	 * the mode that the frames draw with. The page's `antialias` option of `createEngine` fixes it,
	 * and `set` does not take it.
	 */
	antialias: 'none' | 'fxaa' | 'msaa';
	/**
	 * True to blend the camera's blended surfaces in the moment transparency layer, which needs no
	 * sort and is nearer an exact back-to-front blend than `blending: 'weighted'` is, and which
	 * draws those surfaces twice. The page's `momentTransparency` option of `createEngine` sets it,
	 * and `set` does not take it.
	 */
	momentTransparency: boolean;
	/**
	 * The cascades of a directional light's shadows, a whole number from 1 to 4, for each light whose
	 * `shadow` options name none. More cascades keep shadows sharp further from the camera, and each
	 * draws the shadow casters once more. The `shadowCascades` option of `createEngine` sets it, and
	 * `set` does not take it.
	 */
	shadowCascades: number;
	/**
	 * Texels on each side of each cascade's shadow map, for each directional light whose `shadow`
	 * options name no `mapSize`: 512, 1,024, 2,048 or 4,096. A larger map gives sharper shadow edges
	 * and takes more memory, 2 bytes per texel in each cascade. The `shadowMapSize` option of
	 * `createEngine` sets it, and `set` does not take it.
	 */
	shadowMapSize: number;
	/**
	 * The most tiles of the shadow atlas, which spot and point lights cast their shadows into: a
	 * spot light takes one tile. When more lights cast shadows than the tiles hold, the lights that
	 * look largest from the camera get them. It takes a whole number from 0, which turns the
	 * shadows of spot and point lights off, to 24. The `shadowTiles` option of `createEngine` sets
	 * it, and `set` does not take it.
	 */
	shadowTiles: number;
	/**
	 * Texels on each side of each tile of the shadow atlas: 256, 512, 1,024 or 2,048. Larger tiles
	 * give sharper shadows and take more memory, 4 bytes per texel. The `shadowTileSize` option of
	 * `createEngine` sets it, and `set` does not take it.
	 */
	shadowTileSize: number;
	/**
	 * Texels on each side of the tile that holds a directional light's hero shadow, for each light
	 * whose `shadow` options name no `heroTileSize`: 1,024, 2,048 or 4,096. The tile is a layer of
	 * the shadow atlas, so every layer takes its size and a larger one takes more memory, 4 bytes
	 * per texel. Where the
	 * atlas then passes `shadowMemoryMiB`, every tile draws at half its side, the hero's included. The
	 * `heroTileSize` option of `createEngine` sets it, and `set` does not take it.
	 */
	heroTileSize: number;
	/**
	 * True when point lights cast shadows. Each point light that casts them takes six tiles of the
	 * shadow atlas, one for each face of a cube around it, within `shadowTiles`. The
	 * `pointLightShadows` option of `createEngine` sets it, and `set` does not take it.
	 */
	pointLightShadows: boolean;
	/**
	 * True when the engine draws the depth of the opaque objects before it shades them, so it
	 * shades each pixel once, for its nearest surface. Every preset turns it on for WebGL2 and off
	 * for WebGPU. A tablet with 4 GB of memory or less that starts in the lowest quality tier turns
	 * it on. The page's `depthPrepass` option of `createEngine` gives its first value. It
	 * changes during play, and ambient occlusion, contact shadows, capsule shadows, the bounce light
	 * and screen-space reflections still draw the prepass while they run, as they read its depth.
	 */
	depthPrepass: boolean;
	/**
	 * True when GPU occlusion culling runs on WebGPU: each camera view draws the depth of the opaque
	 * objects that showed in the last frame and look large on the screen, and skips every object
	 * that lies wholly behind them. `setOccluder(false)` keeps an object out of them. A check during
	 * play turns the extra passes off while they hide too little or make the GPU's frame longer,
	 * and on again when they pay. High and Ultra turn it on for desktops, and phones and tablets
	 * keep it off unless the page asks for it. The page's `gpuOcclusion` option of `createEngine`
	 * sets it, and `set` does not take it. It is always false on WebGL2. On an Apple GPU in WebKit, a
	 * start-up probe may pick direct draws, where the GPU does not cull, so the setting has no effect
	 * there even while it reads true.
	 */
	gpuOcclusion: boolean;
	/**
	 * The most morph target weights of each object that a WebGL2 device draws, a whole number from
	 * 1 to 256. Each object keeps the weights farthest from 0, and draws the others as 0. WebGPU
	 * draws every weight. The `morphTargets` option of `createEngine` sets it, and `set` does not
	 * take it.
	 */
	morphTargets: number;
	/**
	 * True when software occlusion culling runs on WebGL2: each frame, the job workers draw the
	 * objects that `setOccluder(true)` marks into a small depth buffer, and the engine skips every
	 * object that lies wholly behind them. It costs the job workers time for each blocker, and
	 * saves drawing what they hide. Every preset leaves it off, and the `softwareOcclusion` option
	 * of `createEngine` turns it on. It changes during play. WebGPU ignores it.
	 */
	softwareOcclusion: boolean;
	/**
	 * True when materials with `parallax` draw it. Off, they draw with their displacement map
	 * alone, which saves a dozen texture reads or more at each of their pixels. It changes during
	 * play.
	 */
	parallax: boolean;
	/**
	 * True when particle systems with `softness` fade where they near the surfaces behind them. The
	 * camera then copies its opaque depth once per frame, while such a system draws. False draws
	 * them with hard edges where they cut into the scene. It changes during play.
	 */
	softParticles: boolean;
}

/** The names of the settings in the preset table that change as `changes` says. */
function settingsThatChange(changes: (change: SettingChange) => boolean): QualitySettingName[] {
	return (Object.keys(QUALITY_SETTINGS) as QualitySettingName[]).filter((name) =>
		changes(QUALITY_SETTINGS[name].changes),
	);
}

/**
 * The settings that a sketch reads: those that are fixed only after the load. `quality.setPreset`
 * gives them the new preset's values.
 */
export const SKETCH_SETTINGS: readonly QualitySettingName[] = settingsThatChange(
	(change) => change !== 'load',
);

/** The settings that a sketch changes: those that change during play. */
export const LIVE_SETTINGS: readonly QualitySettingName[] = settingsThatChange(
	(change) => change === 'live',
);

/** The settings that every preset keeps as the engine started with them. */
export const START_SETTINGS: readonly QualitySettingName[] = settingsThatChange(
	(change) => change === 'start',
);

/** True when `value` names a quality preset. */
export const isPreset = (value: unknown): value is QualityPreset =>
	(QUALITY_PRESETS as readonly unknown[]).includes(value);

/** A preset's place in the order, from 0 for Low to 3 for Ultra. */
export function presetIndex(preset: QualityPreset): number {
	return QUALITY_PRESETS.indexOf(preset);
}

/** `preset` lowered by `steps`, down to Low at most. */
export function lowered(preset: QualityPreset, steps: number): QualityPreset {
	return QUALITY_PRESETS[Math.max(0, presetIndex(preset) - steps)] ?? 'low';
}

/** A setting's value on a preset, on the GPU path `tier`, or on WebGPU without it. */
export function presetValue<K extends QualitySettingName>(
	name: K,
	preset: QualityPreset,
	tier?: Tier,
): SettingValue<K> {
	const setting: Setting = QUALITY_SETTINGS[name];
	return settingValue(setting, preset, tier === 'webgl2') as SettingValue<K>;
}

/** The settings whose light only HDR color holds. */
type HdrLightSetting = 'bounceRays' | 'subsurfaceSamples';

/** What decides whether the light that only HDR color holds draws in a frame. */
export interface HdrLightFacts {
	settings: Pick<QualitySettings, HdrLightSetting>;
	preset: QualityPreset;
	/** True when the page's options or the sketch give the setting, not the preset. */
	chose: (name: HdrLightSetting) => boolean;
	/** True while the scene sets a light probe grid, which replaces the bounce light. */
	probeGrid: boolean;
	/** False when the page left out the screen's light, so the bounce light never draws. */
	screenLight: boolean;
	/** True while one of the core's debug views replaces the lit picture, without the bounce light. */
	debugView: boolean;
	/** True while a live material has a scatter radius, which the subsurface blur spreads. */
	scatters: boolean;
}

/**
 * True when the frame draws light that only HDR color holds: the screen-space bounce light while
 * it draws (`drawsBounceLight`), and the subsurface blur while a material scatters. A preset gives
 * that light where its values draw it, as High and Ultra do. A page or a sketch that gives the
 * setting itself asks for it at any preset. On a device that keeps to the 8-bit path for MSAA
 * alone, such as compatibility mode, which cannot multisample float targets, this light moves the
 * engine to HDR color with FXAA, as bloom does.
 */
export function drawsHdrLight(facts: HdrLightFacts): boolean {
	return drawsBounceLight(facts) || drawsScatterLight(facts);
}

/**
 * True when the frame draws the screen-space bounce light: the settings ask for it, the page keeps
 * the screen's light, no light probe grid replaces it, and no debug view of the core replaces the
 * lit picture. On a device that keeps to the 8-bit path
 * for MSAA alone, a measure of what the light adds decides whether it keeps HDR color (D-499).
 */
export function drawsBounceLight(facts: HdrLightFacts): boolean {
	return (
		asksHdrLight(facts, 'bounceRays') && facts.screenLight && !facts.probeGrid && !facts.debugView
	);
}

/** True when the frame draws the subsurface blur: the settings ask for it and a material scatters. */
export function drawsScatterLight(facts: HdrLightFacts): boolean {
	return asksHdrLight(facts, 'subsurfaceSamples') && facts.scatters;
}

/** True when the frame's settings ask for `name`'s light, which only HDR color holds. */
function asksHdrLight(facts: HdrLightFacts, name: HdrLightSetting): boolean {
	return (
		facts.settings[name] > 0 && (facts.chose(name) || presetValue(name, facts.preset, 'webgpu') > 0)
	);
}

/**
 * `size`, a shadow map's or tile's texels on a side, within a device whose textures reach
 * `maxTextureSize` texels on a side: the largest power of two that fits where `size` does not. 0
 * stands for a device whose GPU path's limit holds every preset's sizes, as WebGPU's does.
 */
export function fitTextureSize(size: number, maxTextureSize: number): number {
	if (maxTextureSize <= 0 || size <= maxTextureSize) return size;
	return 2 ** Math.floor(Math.log2(maxTextureSize));
}

/** The floor of a page that caps the pixel ratio itself: one device pixel per CSS pixel. */
const CAPPED_MIN_PIXEL_RATIO = 1;

/**
 * The key of the preset that add-on features follow while the engine builds another preset's
 * shaders ahead, apart from the preset that runs. The sketch's own change handlers never hear of
 * it, and nothing draws with it: the frames that build ahead draw nothing. The key is a registered
 * symbol, so every copy of this module that a bundle holds gives the same key: a built page's
 * sketch worker and the code that its add-ons import can each hold one.
 */
export const BUILD_AHEAD = Symbol.for('null3d.buildAhead');

/**
 * The preset that add-on features build ahead for, and the feature hosts that follow it and each
 * step of the calibration.
 */
export interface BuildAhead {
	/** The other preset, or undefined while the features follow the preset that runs. */
	preset: QualityPreset | undefined;
	readonly hosts: Set<() => void>;
}

/** Each meter of automatic exposure, by its code in the core. */
export const EXPOSURE_METERS = { downsample: 0, histogram: 1 } as const;

/**
 * The `minPixelRatio` of a page or a sketch that names none, where it set the pixel ratio cap to
 * `cap`, or to no cap of its own with undefined. A cap below the preset's has already taken the
 * pixels that the author means to give up. A render scale on top of it would draw fewer than one
 * device pixel per CSS pixel, where thin lines break up.
 */
export function defaultMinPixelRatio(
	preset: QualityPreset,
	cap: number | undefined,
	tier?: Tier,
): number {
	return cap !== undefined && cap < presetValue('maxPixelRatio', preset, tier)
		? Math.min(CAPPED_MIN_PIXEL_RATIO, cap)
		: presetValue('minPixelRatio', preset, tier);
}

/** The most device pixels per CSS pixel of the canvas at Low on a tablet with 4 GB or less. */
export const SMALL_TABLET_PIXEL_RATIO = 1;

/**
 * The fewest device pixels per CSS pixel that such a tablet draws the scene at. Low's own render
 * scale floor keeps the scene at half of one, so only the lowest quality tier goes down to this.
 */
export const SMALL_TABLET_MIN_PIXEL_RATIO = 1 / 3;

/**
 * The frame time, as a percentage of the budget, from which a miss counts as far: a quarter of the
 * target's rate. A quarter of the pixels, which Low's lowest render scale draws, cannot make up for
 * it. The governor then takes the scale to its floor in one step, and a start that runs a stored
 * calibration with such a miss at Low begins in the lowest quality tier. It is here, and not with
 * the frame rates (target.ts), because every page loads this file already: the bundler would split
 * the rates into one more file for a page to ask for.
 */
export const FAR_MISS_PERCENT = 400;

/** The render scale that such a tablet starts the lowest quality tier at, on its smaller canvas. */
export const SMALL_TABLET_TIER_SCALE = 0.5;

/**
 * The lowest quality tier's render scale floor: a third of the canvas's width and height, below
 * Low's half. The governor enters the tier when the render scale has held at the preset's floor
 * through its sustained window and the judged frames still miss (D-382).
 */
export const LOWEST_TIER_SCALE = 1 / 3;

/**
 * The lowest quality tier's share of the render size for a reflection pass's texture each way: a
 * quarter, which draws a sixteenth of the pixels of a full-size reflection.
 */
export const LOWEST_TIER_REFLECTION = 0.25;

/**
 * The lowest quality tier's shadow settings: the short lookup that reads the shadow map once a
 * pixel, and far cascades that draw every 8th frame, also while a moving caster touches them. Wind
 * moves plants in every frame, so a garden's far cascade would otherwise draw in each.
 */
export const LOWEST_TIER_SHADOWS = {
	shadowFilter: 1,
	farCascadeInterval: 8,
	followMovingCasters: false,
} as const satisfies Partial<QualitySettings>;

/**
 * The lowest quality tier's detail settings: coarser mesh levels nearer the camera, leaf cards that
 * thin at a smaller angle, and coarser shadow casters, so the tier draws fewer triangles, fewer
 * leaves and fewer draws on the weak GPUs it exists for. The values apply while the tier draws, even
 * over a value that a sketch set itself, and the tier's end gives the sketch's own values back.
 * `cardThinning` counts times `lodThreshold`, so the tier thins a leaf card whose median stands
 * under many times the size it thins at above the tier. D-590 records the owner's ruling and the tablet figures.
 */
export const LOWEST_TIER_DETAIL = {
	lodThreshold: 16,
	cardThinning: 64,
	lodShadowThreshold: 16,
} as const satisfies Partial<QualitySettings>;

/**
 * The cuts that the lowest quality tier applies, on the GPU path `tier`: the render scale's floor
 * at the tier's, unless the settings' floor is lower, bloom off, the reflection passes' textures
 * at a quarter of the render size, a shorter shadow lookup with fewer draws of far cascades, the
 * coarser detail settings of `LOWEST_TIER_DETAIL`, and WebGL2's depth prepass off. The sun's cast
 * shadows stay on: switching them off and on with the tier read as a flash in the picture (D-472).
 * A sketch that reads the settings sees the cuts while the tier applies (D-382).
 */
export function lowestTierCuts(
	tier: Tier,
	min: number = LOWEST_TIER_SCALE,
): Partial<QualitySettings> {
	return {
		minRenderScale: Math.min(min, LOWEST_TIER_SCALE),
		bloom: false,
		reflectionScale: LOWEST_TIER_REFLECTION,
		...LOWEST_TIER_SHADOWS,
		...LOWEST_TIER_DETAIL,
		...(tier === 'webgl2' ? { depthPrepass: false } : {}),
	};
}

/**
 * The settings that a start in the lowest quality tier takes on the GPU path `tier`: the cuts,
 * with the render scale fixed at the tier's floor. The four presets keep their own values, and the
 * governor applies the same cuts when it enters the tier during play (D-382). On a tablet with 4 GB
 * or less, where `small` is true, the canvas at Low is smaller already (`capPixels`), so the scale
 * starts at the one that keeps the same picture, and the governor takes it down to the floor for a
 * scene that still misses. Such a tablet also draws the depth prepass on WebGPU: its GPU shades so
 * slowly that shading each pixel once saves more than drawing the objects twice costs. The page's
 * `options` win over both: its own `maxPixelRatio` leaves the canvas as large as any other device's,
 * so the scale starts at the floor, and its own `depthPrepass` stays.
 */
export function lowestTierSettings(
	tier: Tier,
	small = false,
	options: Partial<QualitySettings> = {},
): Partial<QualitySettings> {
	const capped = small && options.maxPixelRatio === undefined;
	const prepass = small && tier !== 'webgl2' && options.depthPrepass === undefined;
	return {
		...lowestTierCuts(tier),
		maxRenderScale: capped ? SMALL_TABLET_TIER_SCALE : LOWEST_TIER_SCALE,
		...(prepass ? { depthPrepass: true } : {}),
	};
}

/**
 * The settings that the lowest quality tier replaces, for a frame loop to give back when it
 * leaves: the render scale's range, bloom, the reflection passes' share, the shadow settings, the
 * detail settings and the depth prepass.
 */
export function tierRestoreSettings(settings: QualitySettings): Partial<QualitySettings> {
	return {
		minRenderScale: settings.minRenderScale,
		maxRenderScale: settings.maxRenderScale,
		bloom: settings.bloom,
		reflectionScale: settings.reflectionScale,
		shadowFilter: settings.shadowFilter,
		farCascadeInterval: settings.farCascadeInterval,
		followMovingCasters: settings.followMovingCasters,
		lodThreshold: settings.lodThreshold,
		cardThinning: settings.cardThinning,
		lodShadowThreshold: settings.lodShadowThreshold,
		depthPrepass: settings.depthPrepass,
	};
}

/**
 * The settings that a sketch starts with on `preset` and the GPU path `tier`: the preset's values,
 * and the values in `options` where the page's options give them.
 */
export function presetSettings(
	preset: QualityPreset,
	options: Partial<QualitySettings> = {},
	tier?: Tier,
): QualitySettings {
	const settings: Record<string, unknown> = {};
	for (const name of SKETCH_SETTINGS)
		settings[name] = (options as Record<string, unknown>)[name] ?? presetValue(name, preset, tier);
	settings.minPixelRatio =
		options.minPixelRatio ?? defaultMinPixelRatio(preset, options.maxPixelRatio, tier);
	return settings as unknown as QualitySettings;
}

/**
 * The settings that are limits: one number on each preset, which a page or a sketch can lower. Only
 * the page raises one, with `raiseLimits` (D-553).
 */
export const LIMIT_SETTINGS = [
	'textureMemoryMiB',
	'geometryMemoryMiB',
	'shadowMemoryMiB',
	'maxPixels',
] as const satisfies readonly QualitySettingName[];

/** The name of a setting that is a limit. */
export type LimitSetting = (typeof LIMIT_SETTINGS)[number];

/**
 * New numbers for the fixed limits of the quality presets, which only the page that creates the
 * engine gives: `raiseLimits` of `createEngine`, or `engine.raiseLimits` during play. Each number
 * holds on every preset whose own limit is lower, and a preset with a larger limit keeps its own. A
 * limit without a number here stays as each preset has it.
 *
 * @category api/engine
 */
export interface RaisedLimits {
	/**
	 * The GPU memory in MiB that textures may take: a whole number from 64 up, or `Infinity`. Phones
	 * and tablets take at most 1,008 all the same.
	 */
	textureMemoryMiB?: number;
	/** The GPU memory in MiB that meshes may take: a whole number from 16 up, or `Infinity`. */
	geometryMemoryMiB?: number;
	/** The GPU memory in MiB that shadow maps may take: a whole number from 1 up, or `Infinity`. */
	shadowMemoryMiB?: number;
	/** The most pixels that the canvas holds: a whole number from 65,536 up, or `Infinity`. */
	maxPixels?: number;
}

/**
 * The limit of `name` on `preset`: the preset's own number, or the page's where that is larger, and
 * for textures at most what the kind of device takes.
 */
export function presetLimit(
	name: LimitSetting,
	preset: QualityPreset,
	{ textureCapMiB = Number.POSITIVE_INFINITY, raised }: DeviceCaps = {},
): number {
	const limit = Math.max(presetValue(name, preset), raised?.[name] ?? 0);
	return name === 'textureMemoryMiB' ? Math.min(limit, textureCapMiB) : limit;
}

/** The warning that a scene met the limit `name`: `message` says what the limit did to it. */
export function limitWarning(name: LimitSetting, message: string): string {
	return `null3D: ${message}. The limit is the quality setting ${name}: each preset has one number, which only the page's raiseLimits option raises. engine.measure() gives each cost beside its limit.`;
}

/** `settings` with each limit at most that of `preset`, whoever chose the larger value. */
export function holdLimits<T extends Partial<QualitySettings>>(
	settings: T,
	preset: QualityPreset,
	caps?: DeviceCaps,
): T {
	for (const name of LIMIT_SETTINGS) {
		const value = settings[name];
		if (value !== undefined) settings[name] = Math.min(value, presetLimit(name, preset, caps));
	}
	return settings;
}

/**
 * A limit in MiB as the core takes it: whole KiB, with 0 for no limit. A limit past what 32 bits of
 * KiB hold is past any GPU, so it is none too.
 */
export function limitKiB(mib: number): number {
	const kib = mib * 1024;
	return kib > 0xffffffff ? 0 : kib;
}

/** A limit in bytes as the core reports it, where 0 is no limit. */
export function limitBytes(bytes: number): number {
	return bytes === 0 ? Number.POSITIVE_INFINITY : bytes;
}

/**
 * `settings` for `preset` on a tablet with 4 GB or less, where `small` is true. Every render target
 * has the canvas's size, whatever the render scale, so a tablet's canvas costs such a device more
 * memory than its textures do. Low then draws the canvas at no more than one device pixel per CSS
 * pixel. The scene keeps at least half of one there, and a third in the lowest quality tier. A
 * page's own pixel ratio settings in `options` stay as they are, and every other preset keeps its
 * values: a scene that a calibration raises above Low has shown room for them.
 */
export function capPixels(
	settings: QualitySettings,
	options: Partial<QualitySettings>,
	preset: QualityPreset,
	small: boolean,
): QualitySettings {
	if (!small || preset !== 'low' || options.maxPixelRatio !== undefined) return settings;
	settings.maxPixelRatio = Math.min(settings.maxPixelRatio, SMALL_TABLET_PIXEL_RATIO);
	if (options.minPixelRatio === undefined)
		settings.minPixelRatio = Math.max(settings.minPixelRatio, SMALL_TABLET_MIN_PIXEL_RATIO);
	return settings;
}

/** What the kind of device and the page change of the preset's limits. */
export interface DeviceCaps {
	/** The most texture memory in MiB, on every preset. Without it, there is no cap. */
	textureCapMiB?: number;
	/** True on a tablet with 4 GB or less, where Low draws fewer pixels (`capPixels`). */
	smallTablet?: boolean;
	/** The limits that the page raised, for every preset. */
	raised?: RaisedLimits;
}

/**
 * `settings` under the limits of `preset` and the caps of the device. `options` are the settings
 * that the page or the sketch chose, and a limit that neither chose is the whole of it. The page's
 * start and every later preset go through it.
 */
export function heldSettings(
	settings: QualitySettings,
	options: Partial<QualitySettings>,
	preset: QualityPreset,
	caps: DeviceCaps,
): QualitySettings {
	for (const name of LIMIT_SETTINGS) settings[name] = options[name] ?? Number.POSITIVE_INFINITY;
	return capPixels(holdLimits(settings, preset, caps), options, preset, caps.smallTablet === true);
}

/** The settings in `settings` that are fixed when the engine starts, so every preset keeps them. */
export function startValues(settings: QualitySettings): Partial<QualitySettings> {
	const values: Record<string, unknown> = {};
	const all = settings as unknown as Record<string, unknown>;
	for (const name of START_SETTINGS) values[name] = all[name];
	return values as Partial<QualitySettings>;
}

/**
 * The settings of a start on `from` that the calibration moved to `to`: `to`'s values, with
 * `from`'s for the settings fixed at the start, and the values in `options` where the page's
 * options give them. These are the settings that the check's steps leave, so a start that reuses
 * an earlier check runs them from its first frame. The limits of `to` and the device's `caps` hold
 * them, whatever the options ask for.
 */
export function checkedSettings(
	from: QualityPreset,
	to: QualityPreset,
	options: Partial<QualitySettings> = {},
	tier?: Tier,
	caps: DeviceCaps = {},
): QualitySettings {
	const start = presetSettings(from, options, tier);
	const settings =
		to === from ? start : presetSettings(to, { ...options, ...startValues(start) }, tier);
	return heldSettings(settings, options, to, caps);
}

/** "a, b or c", for the choices in an error message. */
function listOf(items: readonly string[]): string {
	return items.length < 2
		? (items[0] ?? '')
		: `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}

/** A value as an error message quotes it. */
const quoted = (value: unknown) => (typeof value === 'string' ? `"${value}"` : String(value));

/** The values a setting takes, in words: "a number from 0.5 up", "'none', 'fxaa' or 'msaa'". */
export function describeValues(values: SettingValues): string {
	if (values === 'flag') return 'true or false';
	if ('min' in values) {
		const kind = values.whole ? 'a whole number' : 'a number';
		return values.max === Number.POSITIVE_INFINITY
			? `${kind} from ${values.min} up`
			: `${kind} from ${values.min} to ${values.max}`;
	}
	return listOf(values.map((value) => (typeof value === 'string' ? `'${value}'` : String(value))));
}

/** True when a setting with these values takes `value`. */
export function takesValue(values: SettingValues, value: unknown): boolean {
	if (values === 'flag') return typeof value === 'boolean';
	if ('min' in values)
		return (
			typeof value === 'number' &&
			value >= values.min &&
			value <= values.max &&
			(!values.whole || Number.isInteger(value) || value === Number.POSITIVE_INFINITY)
		);
	return (values as readonly unknown[]).includes(value);
}

/**
 * Checks the settings that `call` got, which takes the settings in `names`. Each must be one of
 * them, with a value that the setting takes. Throws E1213 at the first that is not. A setting given
 * as undefined counts as absent.
 */
export function checkSettings(
	call: string,
	settings: object,
	names: readonly QualitySettingName[] = SKETCH_SETTINGS,
): void {
	if (typeof settings !== 'object' || settings === null)
		throw new EngineError(
			'E1213',
			`${call} got ${quoted(settings)}, which is not an object of settings.`,
		);
	for (const [name, value] of Object.entries(settings)) {
		if (value === undefined) continue;
		if (!(names as readonly string[]).includes(name))
			throw new EngineError(
				'E1213',
				SKETCH_SETTINGS.includes(name as QualitySettingName)
					? `${call} got ${name}, which ${START_SETTINGS.includes(name as QualitySettingName) ? 'is fixed when the engine starts' : 'changes only with the preset'}. Set it with the ${name} option of createEngine().`
					: `${call} got "${name}", which is not a setting it takes. It takes ${listOf(names)}.`,
			);
		const { values } = QUALITY_SETTINGS[name as QualitySettingName];
		if (!takesValue(values, value))
			throw new EngineError(
				'E1213',
				`${call} got ${name} ${quoted(value)}, which is not ${describeValues(values)}.`,
			);
	}
}

/**
 * A copy of the limits that `call` raises, or undefined for none. Throws E1213 for a name that is no
 * limit, and for a value that the setting does not take.
 */
export function checkRaisedLimits(call: string, limits: unknown): RaisedLimits | undefined {
	if (limits === undefined) return undefined;
	if (typeof limits === 'object' && limits !== null)
		for (const name of Object.keys(limits))
			if (!(LIMIT_SETTINGS as readonly string[]).includes(name))
				throw new EngineError(
					'E1213',
					`${call} got "${name}", which is not a limit. It takes ${listOf(LIMIT_SETTINGS)}.`,
				);
	checkSettings(call, limits as object, LIMIT_SETTINGS);
	return { ...(limits as RaisedLimits) };
}

/** The names that a page's option and `quality.setPreset` take. */
const PRESET_OPTIONS = ['auto', ...QUALITY_PRESETS] as const;

/** `value` when it is one of `names`; otherwise throws E1213, which names the `call` that got it. */
function namedPreset<T extends string>(call: string, value: unknown, names: readonly T[]): T {
	if ((names as readonly unknown[]).includes(value)) return value as T;
	throw new EngineError(
		'E1213',
		`${call} got the preset ${quoted(value)}, which is not ${listOf(names.map((name) => `'${name}'`))}.`,
	);
}

/**
 * The preset that `createEngine`'s option names, `auto` when it names none. Throws E1213 when it
 * names no preset.
 */
export function presetOption(value: unknown): QualityPreset | 'auto' {
	return value === undefined ? 'auto' : namedPreset('createEngine()', value, PRESET_OPTIONS);
}

/**
 * The target frame rate setting that `createEngine`'s `targetFps` option names, or undefined for
 * none. Throws E1213 for a value other than `display` or a whole number from 1 up.
 */
export function targetFpsOption(value: unknown): TargetFps | undefined {
	if (value === undefined || value === 'display') return value;
	if (Number.isInteger(value) && (value as number) >= 1) return value as number;
	throw new EngineError(
		'E1213',
		`createEngine() got ${quoted(value)} for targetFps, which is not 'display' or a whole number from 1 up.`,
	);
}

/** The preset or `'auto'` that `quality.setPreset` got. Throws E1213 for another name. */
export function presetArgument(value: unknown): QualityPreset | 'auto' {
	return namedPreset('quality.setPreset()', value, PRESET_OPTIONS);
}
