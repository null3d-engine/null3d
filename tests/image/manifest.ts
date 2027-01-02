// The image test manifest: every image test, which one harness (tests/lib/images.ts) runs in every
// environment. Playwright runs each test in Chrome, on SwiftShader in CI and on the real GPU
// elsewhere, and the device runner's checks plan runs it in the other browsers on the team's devices.
//
// A sketch test names a sketch module and a hold time. The image page draws the sketch in the
// engine's hold mode, at 320 x 180 pixels unless the entry gives a size. A page test names a test
// page that draws and publishes its image itself. Each test draws on all three GPU tiers unless it
// lists fewer, and a sketch draws in the pipelined thread mode unless it lists others.
//
// To add a test, add its entry and run it: bun run test:images -g <name>. Its first run has no
// reference, so it saves its image as a candidate. Look at it with bun run images:review, and make it
// the reference with bun run images:review --accept. Then do the same with CI=1 for the SwiftShader
// reference: on a Mac, Playwright's Chromium draws CI's SwiftShader images byte for byte.
// bun run check fails until the test has both references.
import { BENCH_SCENES, type FeatureScene } from '../../bench/lib/parity.ts';
import { MASK_IMAGE } from '../../bench/scenes/alpha-mask.ts';
import { AO_IMAGE } from '../../bench/scenes/ao.ts';
import { BACKGROUND_SCENES, BACKGROUNDS_IMAGE } from '../../bench/scenes/backgrounds.ts';
import { BLOOM_IMAGE } from '../../bench/scenes/bloom.ts';
import { FOG_IMAGE, FOG_SETTINGS, type FogName } from '../../bench/scenes/fog.ts';
import {
	MODEL_NAMES,
	MODEL_SCENES,
	MODELS_IMAGE,
	type ModelScene,
} from '../../bench/scenes/gltf-models.ts';
import { GRADING_IMAGE } from '../../bench/scenes/grading.ts';
import { LIGHTS_IMAGE } from '../../bench/scenes/lights.ts';
import { LINE_IMAGE } from '../../bench/scenes/lines.ts';
import { MAPS_IMAGE } from '../../bench/scenes/material-maps.ts';
import { MORPH_IMAGE } from '../../bench/scenes/morph.ts';
import { ORTHO_IMAGE } from '../../bench/scenes/ortho-camera.ts';
import { OUTLINE_IMAGE } from '../../bench/scenes/outline.ts';
import { POINT_IMAGE } from '../../bench/scenes/points.ts';
import { RELIEF_IMAGE } from '../../bench/scenes/relief.ts';
import { ROOM_IMAGE } from '../../bench/scenes/room.ts';
import { SHADOW_CATCHER_IMAGE } from '../../bench/scenes/shadow-catcher.ts';
import { SHADOW_IMAGE } from '../../bench/scenes/shadows.ts';
import { SKINNING_HOLD, SKINNING_IMAGE } from '../../bench/scenes/skinning.ts';
import { HOLD_TIME, PARITY_CANVAS } from '../../bench/scenes/spec.ts';
import { SPRITE_IMAGE } from '../../bench/scenes/sprites.ts';
import { GRID_IMAGE } from '../../bench/scenes/standard-grid.ts';
import { BACKGROUND_IMAGE } from '../../bench/scenes/texture-background.ts';
import { TRANSMISSION_IMAGE } from '../../bench/scenes/transmission.ts';
import { GLASS_IMAGE } from '../../bench/scenes/transparency.ts';
import { COMPARISONS } from '../../examples/compare/comparisons.ts';
import { DEMOS, sketchPath } from '../../examples/demos.ts';
import type { DepthMode } from '../../packages/engine/src/page/switches.ts';
import { EXAMPLES_WORD_LIST } from '../../tools/example-record-targets.ts';
import type { EngineModeName } from '../lib/engine-checks.ts';
import {
	ALL_MODES,
	type ImageRun,
	type ImageTest,
	imageRuns,
	type Tier,
	tiersOf,
} from '../lib/images.ts';
import { plannedRuns } from '../lib/picture-plan.ts';
import {
	ADDON_TONE_MAPPINGS,
	STOPS,
	TONE_MAPPINGS,
	toneMappingTest,
} from '../pages/lib/bright-scene.ts';
import { PRECISION } from '../pages/lib/depth-precision.ts';
import { MOTION_HOLD } from '../pages/lib/motion-vectors.ts';

/**
 * The tolerance of a scene drawn about 1,000 km out against its image at the origin: any change of
 * color counts, and a few pixels may change. The final pass dithers after the tone mapping, so a
 * rounding difference of the GPU below the last bit can still move a pixel by one step, as CI's
 * software GPU did in one pixel of a whole image. A world matrix relative to the origin, instead of
 * to its cell, changes many times more.
 */
const FAR_OUT_TOLERANCE = { threshold: 0, maxDiffRatio: 0.00005 };

/**
 * The tolerance of other devices against the real-GPU references of the debug lines. A frame of
 * thin lines puts a larger share of its pixels on slanted edges, which GPUs rasterize a pixel apart.
 */
const LINE_EDGE_TOLERANCE = { maxDiffRatio: 0.0075 };

/**
 * The tolerance of a wall that casts a soft lamp's shadow against the same wall without shadows. A
 * wall that shadows itself changes few levels, so the default threshold would not see it.
 */
const LAMP_WALL_TOLERANCE = { threshold: 0.02, maxDiffRatio: 0.001 };

/**
 * The switch that pins the scene color to 16-bit floats, so a page draws one image on every path.
 * The tests that compare pages which must draw a scene's image take it: the packed small float
 * format's dither turns the tiny numeric differences those pages allow into a step on many pixels,
 * which the image comparison then counts.
 */
const HDR_SCENE_COLOR = 'scene-format=rgba16f';

/** The sketch of the tone mapping tests: tiles whose linear colors run from about 0.2 to 16. */
export const BRIGHT_SKETCH = 'tests/pages/sketches/bright-sketch.ts';

/** The sketch of the tone mapping flag's test: one bright color on two panels, with the flag and without. */
export const TONE_MAPPED_SKETCH = 'tests/pages/sketches/tone-mapped-sketch.ts';

/** The name of the test that draws a tone mapping test at an exposure of 1 on the 8-bit path. */
export const eightBitTest = (tone: string) => `tone-${tone}-8-bit`;

/**
 * How far the 8-bit path's image may stray from the HDR path's. Tile colors match, but the 8-bit
 * path averages the samples of an antialiased edge after the tone mapping, and the HDR path before
 * it, so a bright tile's edge against the dark background differs. On a Mac up to 1.5% of the
 * pixels differ, all at edges. Dithering keeps pixelmatch from counting them as antialiasing. The
 * path's tone mapping and quantization also move the whole picture: the tone tests' mean difference
 * from the HDR reference measured 2.2 to 3.2 levels on a Mac's GPU, so the bound takes 4.
 */
const EIGHT_BIT_TOLERANCE = { maxDiffRatio: 0.03, maxMeanDifference: 4 };

/**
 * The bright scene under each tone mapping, at an exposure of 1 and of 0.5. The 8-bit path, whose
 * shaders tone map themselves, must draw the HDR path's image at an exposure of 1. AgX's punchy
 * look, which three.js lacks, joins the curves that three.js shares here. The two curves of
 * `@null3d/three-compat` draw on every tier, as the effects do: compatibility mode moves to HDR
 * color with FXAA for a custom curve.
 */
function toneMappingTests(): ImageTest[] {
	const builtIn = [...TONE_MAPPINGS, 'agx-punchy'].flatMap((tone): ImageTest[] => [
		...STOPS.map(
			(stops): ImageTest => ({
				name: toneMappingTest(tone, stops),
				sketch: `${BRIGHT_SKETCH}?tone=${tone}&stops=${stops}`,
				hold: 0,
			}),
		),
		{
			name: eightBitTest(tone),
			sketch: `${BRIGHT_SKETCH}?tone=${tone}&stops=0`,
			hold: 0,
			tiers: ['webgpu', 'webgl2'],
			switches: ['hdr=off'],
			reference: toneMappingTest(tone, 0),
			expect: { hdr: false },
			tolerance: EIGHT_BIT_TOLERANCE,
			deviceTolerance: EIGHT_BIT_TOLERANCE,
		},
	]);
	const curves = ADDON_TONE_MAPPINGS.flatMap((tone): ImageTest[] =>
		STOPS.map((stops) => ({
			name: toneMappingTest(tone, stops),
			sketch: `${BRIGHT_SKETCH}?tone=${tone}&stops=${stops}`,
			hold: 0,
		})),
	);
	return [...builtIn, ...curves];
}

/**
 * How far the asset tool's output may stray from its source's image. On a Mac's GPU and on
 * SwiftShader, 1.07% to 1.08% of the pixels differ on each tier, all at the edges of the floor's
 * stripes, where the color map is resized and encoded in ETC1S, and in the ball's highlight. Moved
 * or missing geometry changes far more. The compressed maps also tint the whole picture: the mean
 * difference measured 2.7 levels on a Mac's GPU, so the bound takes 4.
 */
const OPTIMIZED_TOLERANCE = { threshold: 0.1, maxDiffRatio: 0.02, maxMeanDifference: 4 };

/**
 * How far a level stored over its base mesh's vertices may stray from the same level stored as a
 * mesh of its own, on CI's software GPU. Both draw the same vertices and indices, from another
 * place in the buffer, and SwiftShader's rasterizer rounds a few pixels of the frame by one step
 * of 255 there. A Mac draws both pictures identically, on its GPU and on its software GPU, so it
 * keeps the exact tolerance. A device keeps the default one on the real-GPU references.
 */
const LEVEL_ROUNDING_TOLERANCE = {
	maxDiffRatio: 16 / (MODELS_IMAGE.width * MODELS_IMAGE.height),
};

/** The sketch of the bloom tests: glowing shapes on a dark ground (bench/scenes/bloom.ts). */
const BLOOM_SKETCH = 'tests/pages/sketches/bloom-sketch.ts';

/** The bloom tests' image size: the parity images' size, as the parity test compares them. */
const BLOOM_SIZE = [BLOOM_IMAGE.width, BLOOM_IMAGE.height] as const;

/**
 * Bloom at two strengths, and the scene without it, on every tier. Compatibility mode starts on
 * the 8-bit path for MSAA, and bloom moves it to HDR color with FXAA, at the start or during play.
 * Both must draw the same image. A device with no HDR target draws no bloom: the page's switch
 * that turns HDR off stands in for one, and must draw the scene without bloom. Bloom at half the
 * render scale draws its levels into the corners of the same targets. The parity test compares
 * the soft and strong images with three.js's UnrealBloomPass.
 */
function bloomTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${BLOOM_SKETCH}${query}`,
		hold: 1,
		size: BLOOM_SIZE,
	});
	return [
		test('bloom-off', ''),
		test('bloom-soft', '?bloom=soft'),
		test('bloom-strong', '?bloom=strong'),
		{ ...test('bloom-later', '?bloom=strong&later'), reference: 'bloom-strong' },
		test('bloom-scale-50', '?scale=0.5&bloom=strong'),
		{
			...test('bloom-8-bit', '?bloom=strong'),
			tiers: ['webgpu', 'webgl2'],
			switches: ['hdr=off'],
			reference: 'bloom-off',
			expect: { hdr: false },
			tolerance: EIGHT_BIT_TOLERANCE,
			deviceTolerance: EIGHT_BIT_TOLERANCE,
		},
	];
}

/** The sketch of the capsule shadow tests: a floor in ambient light, and a capsule standing on it. */
const CAPSULE_SKETCH = 'tests/pages/sketches/capsule-shadows-sketch.ts';

/**
 * Capsule shadows: the patch on a plain floor in ambient light, and the floor without it. The patch
 * runs without ambient occlusion on High and on Low, and beside it at a wall's foot. The slab at the
 * capsule's feet keeps its light, and the sheet beside the capsule blends as in a scene without
 * one. The camera may stand in the capsule's reach, and its far plane may cut that reach. A floor
 * past the reach, and a scene in the sun alone with its contact shadows, draw as without the
 * capsule.
 *
 * The usual tolerance would pass a picture without the patch, which takes about 9 of 255 levels from
 * the floor. These tests count each pixel that moves by any level, and on other devices by more than
 * five. A wall between the camera and the capsule takes no patch: its face faces the camera, away
 * from the capsule, and the floor in front takes a faint leak from the capsule's reach behind the
 * wall. That case uses a threshold of 0.004, which ignores moves of one level in any number of
 * pixels, and allows at most 0.05% of pixels (65) to move by two levels or more; a patch on the wall
 * fails. The bounce pair draws a room of coloured walls and the screen-space
 * bounce light they send onto the floor, without and with a capsule, so the capsule's patch
 * darkens the bounce light too.
 */
function capsuleShadowTests(): ImageTest[] {
	const test = (name: string, query: string, reference?: string): ImageTest => ({
		name: `capsule-shadows${name}`,
		sketch: `${CAPSULE_SKETCH}${query}`,
		hold: 0,
		size: [480, 270],
		tolerance: { threshold: 0, maxDiffRatio: 0.0005 },
		deviceTolerance: { threshold: 0.02, maxDiffRatio: 0.002 },
		...(reference !== undefined && { reference: `capsule-shadows${reference}` }),
	});
	return [
		test('', '?capsules'),
		test('-off', ''),
		{ ...test('-low', '?capsules'), switches: ['preset=low'] },
		test('-ao', '?wall&near=1.35&ao&capsules'),
		test('-objects', '?objects&capsules'),
		test('-inside', '?near=2.3&radius=0.5&far=4.5&capsules'),
		test('-wall-off', '?wall'),
		{
			...test('-wall', '?wall&capsules', '-wall-off'),
			// The floor in front of the wall may take a one-level leak from the capsule behind it;
			// the wall face takes none. Threshold 0.004 ignores one-level moves and allows at most
			// 0.05% of pixels to move by two levels or more.
			tolerance: { threshold: 0.004, maxDiffRatio: 0.0005 },
		},
		test('-bounce-off', '?bounce'),
		test('-bounce', '?bounce&capsules'),
		test('-past-reach', '?at=2.6&radius=1&capsules', '-off'),
		test('-sun-off', '?sun'),
		test('-sun', '?sun&capsules', '-sun-off'),
	];
}

/** The sketch of the volumetric fog tests: a low sun behind pillars, or street lamps at night. */
const FOG_VOLUME_SKETCH = 'tests/pages/sketches/fog-volume-sketch.ts';

/** The volumetric fog tests' image size: wide enough for the rays between the pillars to show. */
const FOG_VOLUME_SIZE = [480, 270] as const;
/** The hero shadow's picture size, large enough to see the tile's texels on the car's shadow. */
const HERO_SIZE = [640, 360] as const;
/** The switch that leaves out what the hero demo does, for its two other pictures. */
const HERO_LEAVES_OUT = `leave-out=${DEMOS.find(({ name }) => name === 'hero-shadow')?.leaveOut?.join(',')}`;
/**
 * The volumetric fog: the sun's rays between the pillars, and the street lamps' cones at night with
 * the shadow of the box under the middle lamp, each beside the same fog with its sun glow alone, on
 * every tier. With Medium's coarse grid, which compatibility mode draws at most, every tier must
 * draw the first tier's image, with no cell's edge showing. Turned on during play, it draws the
 * image of turning it on in the setup. At half the render scale the apply step draws into the
 * corner of its target. With no slices, as on Low, and on a device with no HDR target, which the
 * page's switch that turns HDR off stands in for, the fog
 * keeps its glow and draws the image without the volumetric fog.
 */
function fogVolumeTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${FOG_VOLUME_SKETCH}${query}`,
		hold: 1,
		size: FOG_VOLUME_SIZE,
	});
	return [
		test('fog-volume-off', ''),
		test('fog-volume-sun', '?fog=on'),
		test('fog-volume-night-off', '?night'),
		test('fog-volume-night', '?night&fog=on'),
		{ ...test('fog-volume-later', '?fog=on&later'), reference: 'fog-volume-sun' },
		{
			...test('fog-volume-medium', '?fog=on&slices=32'),
			sameOnEveryTier: true,
			tolerance: { maxDiffRatio: 0.005 },
		},
		test('fog-volume-scale-50', '?scale=0.5&fog=on'),
		{ ...test('fog-volume-no-slices', '?fog=on&slices=0'), reference: 'fog-volume-off' },
		{
			...test('fog-volume-8-bit', '?fog=on'),
			tiers: ['webgpu', 'webgl2'],
			switches: ['hdr=off'],
			reference: 'fog-volume-off',
			expect: { hdr: false },
			tolerance: EIGHT_BIT_TOLERANCE,
			deviceTolerance: EIGHT_BIT_TOLERANCE,
		},
	];
}

/** The sketch of the depth of field tests: posts, shapes and lights at three distances. */
const DOF_SKETCH = 'tests/pages/sketches/dof-sketch.ts';

/** The depth of field tests' image size: wide enough for the blur's disks to show. */
const DOF_SIZE = [480, 270] as const;

/**
 * Depth of field focused on the post near the camera, so the far field blurs; on the lights far
 * behind, so the near field blurs; and on the box between them, so both blur; and the scene without
 * it, on every tier. A six-bladed aperture draws the far lights as hexagons. A focus on a point at the box's distance,
 * and depth of field turned on during play, draw the both-fields image. At half the render scale
 * the steps draw into the corners of the same targets. A device with no HDR target draws no depth
 * of field: the page's switch that turns HDR off stands in for one, and must draw the scene without
 * it.
 */
function dofTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${DOF_SKETCH}${query}`,
		hold: 1,
		size: DOF_SIZE,
	});
	return [
		test('dof-off', ''),
		test('dof-far-field', '?dof=near'),
		test('dof-near-field', '?dof=far'),
		test('dof-both', '?dof=both'),
		test('dof-hexagon', '?dof=near&blades=6'),
		{ ...test('dof-point', '?dof=both&point'), reference: 'dof-both' },
		{ ...test('dof-later', '?dof=both&later'), reference: 'dof-both' },
		test('dof-scale-50', '?scale=0.5&dof=both'),
		{
			...test('dof-8-bit', '?dof=both'),
			tiers: ['webgpu', 'webgl2'],
			switches: ['hdr=off'],
			reference: 'dof-off',
			expect: { hdr: false },
			tolerance: EIGHT_BIT_TOLERANCE,
			deviceTolerance: EIGHT_BIT_TOLERANCE,
		},
	];
}

/** The sketch of the motion blur tests: a ball, a lamp and a turning bar behind a still post. */
const MOTION_BLUR_SKETCH = 'tests/pages/sketches/motion-blur-sketch.ts';

/**
 * Motion blur on every tier: things that move past a still camera, a camera that turns, and long
 * streaks of a ball that comes out from behind the still post, whose edge stays sharp. A camera cut
 * and a small jump that `post.cut()` tells of draw the scene where nothing moves. That scene is the
 * one without blur, except in compatibility mode, where blur moves the engine to HDR color with
 * another edge smoothing. A device with no HDR target draws no blur: the page's switch that turns
 * HDR off stands in for one. At half the render scale the steps draw into the corners of the same
 * targets.
 */
function motionBlurTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name: `motion-blur-${name}`,
		sketch: `${MOTION_BLUR_SKETCH}${query}`,
		hold: 1,
		size: DOF_SIZE,
	});
	return [
		test('off', ''),
		test('objects', '?blur'),
		test('pan', '?blur&pan'),
		test('follow', '?blur&chase=50'),
		test('rotor', '?blur&spin=80'),
		test('jump', '?blur&jump'),
		test('weapon', '?blur&weapon&shutter=2&max=0.2'),
		test('inset', '?blur&pan&inset&shutter=2&max=0.2'),
		{ ...test('behind', '?blur&shutter=2&max=0.2'), hold: 0.97 },
		{ ...test('cut', '?blur&cut'), reference: 'motion-blur-still' },
		{ ...test('told-cut', '?blur&nudge'), reference: 'motion-blur-still' },
		{ ...test('swap', '?blur&swap'), reference: 'motion-blur-still' },
		{ ...test('still', '?blur&still'), samePicture: 'motion-blur-off' },
		test('scale-50', '?scale=0.5&blur'),
		{
			...test('8-bit', '?blur'),
			// Compatibility mode moves blur to HDR color with FXAA, so hdr=off has no 8-bit path there.
			tiers: ['webgpu', 'webgl2'],
			switches: ['hdr=off'],
			reference: 'motion-blur-off',
			expect: { hdr: false },
			tolerance: EIGHT_BIT_TOLERANCE,
			deviceTolerance: EIGHT_BIT_TOLERANCE,
		},
	];
}

/** The sketch of the automatic exposure tests: boxes and a lamp under a sun. */
const EXPOSURE_SKETCH = 'tests/pages/sketches/exposure-sketch.ts';

/** The automatic exposure tests' image size. */
const EXPOSURE_SIZE = [320, 180] as const;

/**
 * Automatic exposure in hold mode, which meters the held frame and takes its stops at once, on
 * every tier. A dark hall and a sunny street both adapt toward middle gray, with the percentile
 * and the mean meters, a center weight, a compensation and a range that stops the eye short. The
 * eye adapts with bloom and AgX too, and at half the render scale. Turning it on during play draws
 * the image of turning it on at the start, as the meter's first frame takes its stops at once. The
 * dark hall needs more stops than the eye's default range gives, so the meter tests open its dark
 * end, and the meters then move the eye each by its own amount: the mean meter, the center weight
 * and the downsample meter each draw their own picture beside the percentile meter's. WebGL2 has
 * no compute, so it always meters with the downsample meter, which draws the percentile meter's
 * picture there. The compensation, bloom and half-scale tests keep the default range, and a
 * range that stops the eye short has a test of its own. A device with no HDR target keeps the
 * camera's exposure.
 */
function exposureTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${EXPOSURE_SKETCH}${query}`,
		hold: 1,
		size: EXPOSURE_SIZE,
	});
	return [
		test('exposure-off', '?light=dark'),
		test('exposure-dark', '?light=dark&auto&min=-6'),
		test('exposure-bright', '?light=bright&auto'),
		test('exposure-mean', '?light=dark&auto&min=-6&metering=mean'),
		test('exposure-center', '?light=dark&auto&min=-6&center=1'),
		test('exposure-compensation', '?light=dark&auto&comp=1'),
		test('exposure-range', '?light=dark&auto&min=-2'),
		test('exposure-bloom', '?light=dark&auto&bloom'),
		{ ...test('exposure-later', '?light=dark&auto&min=-6&later'), reference: 'exposure-dark' },
		test('exposure-scale-50', '?scale=0.5&light=dark&auto'),
		{
			...test('exposure-downsample', '?light=dark&auto&min=-6&meter=downsample'),
			tiers: ['webgpu', 'compat'],
		},
		{
			...test('exposure-8-bit', '?light=dark&auto'),
			tiers: ['webgpu', 'webgl2'],
			switches: ['hdr=off'],
			reference: 'exposure-off',
			expect: { hdr: false },
			tolerance: EIGHT_BIT_TOLERANCE,
			deviceTolerance: EIGHT_BIT_TOLERANCE,
		},
	];
}

/** The sketch of the local exposure tests: a dark room that opens onto a bright street. */
const LOCAL_EXPOSURE_SKETCH = 'tests/pages/sketches/local-exposure-sketch.ts';

/**
 * Local exposure on every tier: with its default shares and with strong ones, after automatic
 * exposure, with bloom, after a custom effect, after depth of field, in a picture taller than it is
 * wide, over two views, and at half the render scale, where the scene draws a corner of its target.
 * Shares of 1 draw the picture without it. A device with no HDR target draws none: the page's switch
 * that turns HDR off stands in for one.
 */
function localExposureTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name: `local-exposure-${name}`,
		sketch: `${LOCAL_EXPOSURE_SKETCH}${query}`,
		hold: 0,
		size: DOF_SIZE,
	});
	return [
		test('off', ''),
		test('on', '?local'),
		test('strong', '?local&shadows=0.4&highlights=0.5'),
		{
			...test('whole-shares', '?local&shadows=1&highlights=1'),
			reference: 'local-exposure-off',
		},
		test('auto', '?local&auto'),
		test('bloom', '?local&bloom'),
		test('effect', '?local&effect'),
		test('dof', '?local&dof'),
		test('inset', '?local&inset'),
		{ ...test('tall', '?local'), size: [DOF_SIZE[1], DOF_SIZE[0]] },
		test('scale-50', '?local&scale=0.5'),
		{
			...test('8-bit', '?local'),
			// Compatibility mode moves local exposure to HDR color with FXAA, so hdr=off has no 8-bit path there.
			tiers: ['webgpu', 'webgl2'],
			switches: ['hdr=off'],
			reference: 'local-exposure-off',
			expect: { hdr: false },
			tolerance: EIGHT_BIT_TOLERANCE,
			deviceTolerance: EIGHT_BIT_TOLERANCE,
		},
	];
}

/** The sketch of the custom effects' tests. */
const EFFECTS_SKETCH = 'tests/pages/sketches/effects-sketch.ts';

/**
 * Two custom effects, one that reads the pixels beside each pixel and one that reads the scene's
 * depth, and a custom tone curve, on every tier. Effects added in the other order with orders that
 * restore it, and effects added during play, draw the same image. Compatibility mode starts on the
 * 8-bit path for MSAA, and the effects move it to HDR color with FXAA, as bloom does. A device with
 * no HDR target runs no effects: the page's switch that turns HDR off stands in for one, and must
 * draw the scene without them. At half the render scale the effects draw into the corners of the
 * same targets.
 *
 * The effects join (D-71): the fog reads only its own pixel, so it joins the color split's pass,
 * and the group folds into the final pass, or draws as a group where bloom reads it. Each `-separate`
 * test turns joining off with ?join=off and must draw its joined twin's image. With the fog first,
 * the split reads the pixels beside each pixel of the fog's output, so it must not join the fog:
 * `effects-fog-first` draws separate passes, and `effects-fog-first-joined` must draw its image.
 */
function effectsTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${EFFECTS_SKETCH}${query}`,
		hold: 1,
	});
	return [
		test('effects-off', ''),
		test('effects', '?effects'),
		{ ...test('effects-reversed', '?effects&reversed'), reference: 'effects' },
		{ ...test('effects-later', '?effects&later'), reference: 'effects' },
		test('effects-curve', '?curve'),
		test('effects-bloom-curve', '?effects&bloom&curve'),
		test('effects-scale-50', '?scale=0.5&effects'),
		...(
			[
				['effects', '?effects'],
				['effects-bloom-curve', '?effects&bloom&curve'],
				['effects-scale-50', '?scale=0.5&effects'],
			] as const
		).map(
			([name, query]): ImageTest => ({
				...test(`${name}-separate`, query),
				switches: ['join=off'],
				reference: name,
			}),
		),
		// The separate passes make this reference, and the joined effects must draw it.
		{ ...test('effects-fog-first', '?effects&fogfirst'), switches: ['join=off'] },
		{ ...test('effects-fog-first-joined', '?effects&fogfirst'), reference: 'effects-fog-first' },
		{
			...test('effects-8-bit', '?effects&curve'),
			tiers: ['webgpu', 'webgl2'],
			switches: ['hdr=off'],
			reference: 'effects-off',
			expect: { hdr: false },
			tolerance: EIGHT_BIT_TOLERANCE,
			deviceTolerance: EIGHT_BIT_TOLERANCE,
		},
	];
}

/** The sketch of the lens kit's looks: a wall of fine detail under bloom, with bright bars. */
const LENS_KIT_SKETCH = 'tests/pages/sketches/lens-kit-sketch.ts';

/**
 * The lens kit's looks, one picture each: the grade, the vignette and the sharpening that the kit
 * takes from the core, and the add-on's own color fringes, anamorphic streak, grain and speed blur.
 * Each picture turns one part of the look on and leaves the others off. The marks are custom
 * effects, which the 8-bit path does not draw, so those four keep the two HDR tiers; the core's
 * parts draw on every tier.
 */
function lensKitTests(): ImageTest[] {
	const test = (name: string, look: string, tiers?: readonly Tier[]): ImageTest => ({
		name: `lens-${name}`,
		sketch: `${LENS_KIT_SKETCH}?look=${look}`,
		hold: 0,
		...(tiers && { tiers }),
	});
	return [
		test('grade', 'grade'),
		test('vignette', 'vignette'),
		// The sharpening moves an edge by about 10 steps, which the default threshold would not
		// count: a picture that lost it must fail. CI's software GPU rounds the same edge another
		// way, so there a step of 10 may move more pixels than the tight limit allows.
		{
			...test('sharpen', 'sharpen'),
			tolerance: { threshold: 0.02, maxDiffRatio: 0.002 },
			swiftShaderTolerance: { threshold: 0.1, maxDiffRatio: 0.005 },
		},
		test('aberration', 'aberration', ['webgpu', 'webgl2']),
		// The streak and the grain move a pixel by a few steps, which the default threshold does
		// not count: a picture that lost either mark would still match. The threshold is tight
		// enough to count the mark, and the software GPU rounds the same pixels within a step.
		{
			...test('streak', 'streak', ['webgpu', 'webgl2']),
			tolerance: { threshold: 0.02, maxDiffRatio: 0.005 },
		},
		{
			...test('grain', 'grain', ['webgpu', 'webgl2']),
			tolerance: { threshold: 0.02, maxDiffRatio: 0.005 },
		},
		test('speed-blur', 'speed', ['webgpu', 'webgl2']),
	];
}

/** The sketch of the HDR limit tests: light past the largest 16-bit float. */
export const HDR_LIMIT_SKETCH = 'tests/pages/sketches/hdr-limit-sketch.ts';
/** The canvas of the HDR limit's Low picture: large enough that Low's base texels span several pixels. */
export const HDR_LIMIT_LOW_SIZE = [640, 360] as const;

/**
 * Light far past the largest 16-bit float, without bloom and with it, on every tier: an emissive
 * sphere and the sun's highlight on a smooth metal floor. Both must draw white, and the sphere must
 * glow with bloom. The same scene with ?nan adds a plate that gives off light, whose upper half
 * writes a NaN in every channel: it must draw black on every path, and with bloom it must not
 * spread through the blur. The HDR limit spec checks those pixels too, so CI's software GPU, which
 * stores such light as infinity without the limit, fails even where a reference would match.
 */
function hdrLimitTests(): ImageTest[] {
	return [
		{ name: 'hdr-limit', sketch: HDR_LIMIT_SKETCH, hold: 0 },
		{ name: 'hdr-limit-bloom', sketch: `${HDR_LIMIT_SKETCH}?bloom`, hold: 0 },
		{ name: 'hdr-limit-nan', sketch: `${HDR_LIMIT_SKETCH}?nan`, hold: 0 },
		{ name: 'hdr-limit-nan-bloom', sketch: `${HDR_LIMIT_SKETCH}?nan&bloom`, hold: 0 },
		// Low's bloom base is so coarse that each of its texels spans several pixels here, more than
		// the sphere. The final pass reads such a base with a B-spline, and a linear read would draw
		// the sphere in a hard-edged block of white, as it would a moon's disc.
		{
			name: 'hdr-limit-bloom-low',
			sketch: `${HDR_LIMIT_SKETCH}?bloom`,
			size: HDR_LIMIT_LOW_SIZE,
			switches: ['preset=low'],
			hold: 0,
		},
		{
			name: 'hdr-limit-nan-8-bit',
			sketch: `${HDR_LIMIT_SKETCH}?nan`,
			hold: 0,
			tiers: ['webgpu', 'webgl2'],
			switches: ['hdr=off'],
			reference: 'hdr-limit-nan',
			expect: { hdr: false },
			tolerance: EIGHT_BIT_TOLERANCE,
			deviceTolerance: EIGHT_BIT_TOLERANCE,
		},
	];
}

/** The sketch of the real-units tests: a sun of 100,000 lux at EV100 15, with bloom. */
export const REAL_UNITS_SKETCH = 'tests/pages/sketches/real-units-sketch.ts';

/**
 * How far the real-units scene in three.js's units may stray from its image in real units. The
 * lights take the same exposed values either way, and only the rounding of a 32-bit float apart.
 */
const REAL_UNITS_TOLERANCE = { maxDiffRatio: 0.001 };

/**
 * A scene in real units at EV100 15 with bloom, and the same scene in three.js's units with the
 * exposure set as a number, which must draw the same image. The engine multiplies the exposure into
 * the lights, so the sun's highlight stays white and glows on every tier. The real-units spec
 * checks those pixels too, so the fault of an exposure at the end fails even where a reference
 * would match.
 */
function realUnitsTests(): ImageTest[] {
	return [
		{ name: 'real-units', sketch: REAL_UNITS_SKETCH, hold: 0 },
		{
			name: 'real-units-exposure',
			sketch: `${REAL_UNITS_SKETCH}?exposure`,
			hold: 0,
			reference: 'real-units',
			tolerance: REAL_UNITS_TOLERANCE,
			deviceTolerance: REAL_UNITS_TOLERANCE,
		},
	];
}

/** The sketch of the ambient occlusion tests: a floor, a wall and shapes on them (bench/scenes/ao.ts). */
const AO_SKETCH = 'tests/pages/sketches/ao-sketch.ts';

/**
 * Ambient occlusion with the engine's defaults and with a wider search, and the scene without it,
 * on every tier. The sun's test shows that the occlusion darkens only the ambient light, beside the
 * sun's shadows. Ambient occlusion at half
 * the render scale draws into the corners of the same targets, and a quarter-size scale into a
 * smaller corner. A custom effect that returns each pixel as it reads it must leave the occlusion's
 * image as it was. Compatibility mode starts on the 8-bit path with MSAA, and the effect moves it to
 * HDR color with FXAA, which smooths edges differently, so that test leaves it out.
 */
function aoTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${AO_SKETCH}${query}`,
		hold: 1,
		size: [AO_IMAGE.width, AO_IMAGE.height],
	});
	return [
		test('ao-off', ''),
		test('ao-default', '?ao=default'),
		test('ao-wide', '?ao=wide'),
		test('ao-sun', '?ao=wide&sun'),
		test('ao-scale-50', '?scale=0.5&ao=wide'),
		test('ao-quarter', '?ao=wide&aoscale=0.25'),
		test('ao-custom', '?ao=wide&custom'),
		{
			...test('ao-identity-effect', '?ao=wide&identity'),
			tiers: ['webgpu', 'webgl2'],
			reference: 'ao-wide',
		},
		// The ways of starting the prepass's stand-in color draw the same image, since no pass reads
		// it: the engine's default gives the prepass a depth-only framebuffer, and `clear` keeps a
		// color and clears it (D-269). Only WebGL2 takes the switch. The default needs no test of its
		// own, since `ao-wide` draws it already, and that reference was drawn before the change, so an
		// unchanged match shows that the image did not move.
		{
			...test('ao-prepass-color-clear', '?ao=wide'),
			tiers: ['webgl2'],
			switches: ['prepass-color=clear'],
			reference: 'ao-wide',
		},
	];
}

/** The prototype AO comparison page (tests/pages/proto-s3.ts), not an engine page. */
const PROTO_AO_PAGE = 'tests/pages/proto-s3.html';

/**
 * The bitmask ambient occlusion prototype's own pictures, which keep the figures in its decision
 * record reproducible. Each draws the prototype page's fixed scene on both GPU paths and publishes
 * one picture of the occlusion alone: the current technique and the bitmask variant, each at half
 * and at a quarter size. These entries and the page serve the prototype alone. The engine's own AO
 * tests do not draw them.
 */
function protoAoTests(): ImageTest[] {
	const test = (name: string, ao: string, aoscale: string): ImageTest => ({
		name,
		page: PROTO_AO_PAGE,
		size: [960, 540],
		tiers: ['webgpu', 'webgl2'],
		switches: [
			`aos=${ao}`,
			`aoscale=${aoscale}`,
			`picture=copy-${ao}-bilinear-ao`,
			'imagesize=960x540',
			'measure=0',
		],
		// The software set is this machine's SwiftShader drawing, and CI's Linux SwiftShader is the
		// judge. A wider tolerance covers the two renderers' rounding until a CI run draws the set.
		swiftShaderTolerance: { maxDiffRatio: 0.01 },
		timeoutSeconds: 180,
	});
	return [
		test('proto-ao-current-half', 'three', '0.5'),
		test('proto-ao-current-quarter', 'three', '0.25'),
		test('proto-ao-bitmask-half', 'bitmask', '0.5'),
		test('proto-ao-bitmask-quarter', 'bitmask', '0.25'),
	];
}

/** The sketch of the occlusion tests: a city whose buildings block the view from its streets. */
const OCCLUSION_SKETCH = 'tests/pages/sketches/occlusion-sketch.ts';

/**
 * The city with software occlusion culling off, and on, which must match the same references: the
 * culling skips only what the buildings hide. WebGPU ignores the setting, so the second test runs
 * on WebGL2 alone. The references allow the usual tolerance, since a software GPU on another kind
 * of processor can round a pixel otherwise. The occlusion spec checks that the culling hid objects
 * and draws the same image to the pixel as without it, both drawn on one machine.
 */
function occlusionTests(): ImageTest[] {
	const test = (name: string, side: 'on' | 'off'): ImageTest => ({
		name,
		sketch: `${OCCLUSION_SKETCH}?light`,
		hold: 2.5,
		switches: [`occlusion=${side}`],
	});
	return [
		test('occlusion-off', 'off'),
		{
			...test('occlusion-on', 'on'),
			tiers: ['webgl2'],
			reference: 'occlusion-off',
		},
	];
}

/** The sketch of the color grading tests: hues and grays on a light ground (bench/scenes/grading.ts). */
const GRADING_SKETCH = 'tests/pages/sketches/grading-sketch.ts';

/**
 * Color grading on every tier: a table from a .cube file, a table from a .3dl file, the vignette,
 * and a table at part of its intensity with the vignette. A table made from the .cube file's
 * numbers must draw the file's image. Compatibility mode keeps the 8-bit path
 * with MSAA, where grading runs the final pass in place of the resolve pass. The page's switch that
 * turns HDR off puts the other tiers on that path too, which must draw the HDR path's image. At
 * half the render scale, the final pass grades the scaled image. The parity test compares the
 * .cube and the mixed images with three.js's LUTPass and VignetteShader.
 */
function gradingTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${GRADING_SKETCH}${query}`,
		hold: 0,
		size: [GRADING_IMAGE.width, GRADING_IMAGE.height],
	});
	return [
		test('lut-cube', '?lut=warm'),
		{ ...test('lut-numbers', '?lut=warm-numbers'), reference: 'lut-cube' },
		test('lut-3dl', '?lut=cool'),
		test('vignette', '?vignette'),
		test('lut-vignette', '?lut=warm&mix&vignette'),
		{
			...test('lut-vignette-8-bit', '?lut=warm&mix&vignette'),
			tiers: ['webgpu', 'webgl2'],
			switches: ['hdr=off'],
			reference: 'lut-vignette',
			expect: { hdr: false },
			tolerance: EIGHT_BIT_TOLERANCE,
			deviceTolerance: EIGHT_BIT_TOLERANCE,
		},
		test('lut-vignette-scale-50', '?lut=warm&mix&vignette&scale=0.5'),
	];
}

/** The sketch of the dark tone tests, where an 8-bit canvas shows bands first. */
const DARK_TONES_SKETCH = 'tests/pages/sketches/dark-tones-sketch.ts';

/**
 * Dark tones on every tier. A strong vignette over a flat dark background: the dither runs last,
 * after the vignette, so its noise keeps one step of depth in the dark corners. The 8-bit path
 * darkens the linear value of display color instead of HDR color, and must still draw the HDR
 * path's image, with no pixel past the threshold. A point light's
 * falloff over a dark floor: a long dark gradient. On WebGL2 the packed small float format must
 * draw the gradient as 16-bit floats do, with no bands. Core WebGPU draws in that format already
 * where the device can.
 */
function darkToneTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${DARK_TONES_SKETCH}${query}`,
		hold: 0,
	});
	return [
		test('dark-vignette', '?vignette'),
		{
			...test('dark-vignette-8-bit', '?vignette'),
			tiers: ['webgpu', 'webgl2'],
			switches: ['hdr=off'],
			reference: 'dark-vignette',
			expect: { hdr: false },
			tolerance: EIGHT_BIT_TOLERANCE,
			deviceTolerance: EIGHT_BIT_TOLERANCE,
		},
		test('dark-gradient', '?gradient'),
		{
			...test('dark-gradient-small-float', '?gradient'),
			tiers: ['webgl2'],
			switches: ['scene-format=rg11b10'],
			reference: 'dark-gradient',
		},
	];
}

/** The sketch of the outline tests: a sphere half behind a wall and a box (bench/scenes/outline.ts). */
const OUTLINE_SKETCH = 'tests/pages/sketches/outline-sketch.ts';

/**
 * Outlines on every tier: the default white line around the parts that nothing hides, and a wider
 * orange line with a blue line around hidden parts, around a sphere half behind a wall and a box
 * in the open. At half the render scale, the mask draws into the corner of its target, and the
 * line keeps its width on the canvas. Compatibility mode keeps the 8-bit path with MSAA. The
 * page's switch that turns HDR off puts the other tiers on that path too. The parity test compares
 * both outlines with the same line drawn from the mask of three.js's OutlinePass. The two
 * compatibility tests draw the soft outline of `@null3d/three-compat`: one with its glow, and one
 * with its pulse held half a period in, where the edge shows the pulse's dimmest point.
 */
function outlineTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${OUTLINE_SKETCH}${query}`,
		hold: 0,
		size: [OUTLINE_IMAGE.width, OUTLINE_IMAGE.height],
	});
	return [
		test('outline-plain', '?outline=plain'),
		test('outline-hidden', '?outline=hidden'),
		test('outline-scale-50', '?outline=hidden&scale=0.5'),
		{
			...test('outline-8-bit', '?outline=hidden'),
			tiers: ['webgpu', 'webgl2'],
			switches: ['hdr=off'],
			expect: { hdr: false },
		},
		{ ...test('outline-compat-glow', '?compat=glow'), hold: 0.1 },
		{ ...test('outline-compat-pulse', '?compat=pulse'), hold: 0.5 },
	];
}

/** The sketch of the scene pass tests: a minimap that a screen in the scene shows. */
export const MINIMAP_SKETCH = 'tests/pages/sketches/minimap-sketch.ts';

/**
 * A scene pass draws the scene from an orthographic camera high above it into a texture, and a
 * screen in the scene shows it, on every tier. Four boxes at the map's corners show that the map
 * stands upright and unmirrored on both GPU paths: WebGPU turns the image over in a copy, and
 * WebGL2 draws it in that order. The map camera sees the screen, which the pass leaves out. With
 * ?clear the map clears to a color of its own, and with ?layers it draws only the boxes. With
 * ?lamps a point light and a spot light light the map as they light the main view, and the map
 * draws the sun's and the spot light's shadows where the main view draws them.
 * Compatibility mode draws the 8-bit path with MSAA, where the copy turns the pass's display color
 * back to linear. The scene pass spec checks the boxes' colors in the screen's corners.
 */
function minimapTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${MINIMAP_SKETCH}${query}`,
		hold: 0,
	});
	return [
		test('minimap', ''),
		test('minimap-clear', '?clear'),
		test('minimap-layers', '?layers'),
		test('minimap-lamps', '?lamps'),
	];
}

/** The sketch of the full-screen pass tests. */
export const FULLSCREEN_SKETCH = 'tests/pages/sketches/fullscreen-sketch.ts';

/**
 * Full-screen passes on every tier. The first test chains a scene pass at a quarter of the
 * render size into a full-screen pass that posterizes it, and paints a second texture from
 * nothing, which shows upright: red at its top. The glow test blurs the outline mask at half size
 * and adds it to the scene's color through an effect's texture. The echo test reads the scene
 * color at a quarter size in a full-screen pass, and an effect shows it as an inset. The scale-50
 * tests draw the glow and the echo at a render scale of 0.5, where each pass's texture takes its
 * share of the smaller render size and the pass fills it whole.
 */
function fullscreenTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${FULLSCREEN_SKETCH}${query}`,
		hold: 0,
	});
	return [
		test('fullscreen-passes', ''),
		test('fullscreen-glow', '?glow'),
		test('fullscreen-echo', '?echo'),
		test('fullscreen-glow-scale-50', '?glow&half'),
		test('fullscreen-echo-scale-50', '?echo&half'),
	];
}

/** The sketch of the reflection tests: boxes on a mirror floor or on water, under the sky. */
export const REFLECTION_SKETCH = 'tests/pages/sketches/reflection-sketch.ts';

/**
 * A reflection pass mirrors the camera's view across a floor at height 0, on every tier. The floor
 * is a smooth metal mirror, so a red box at the left and a green box at the right each hang upside
 * down below themselves, with the sky around them, which the pass draws as the camera's view
 * draws it. A magenta box lies wholly below the floor, and a yellow post stands half below it; the
 * pass clips both at the plane, so no magenta shows. The water test ripples the plane with sine
 * waves, which bend where it reads the texture, and gives it water's dark color and reflectance.
 * The quarter test draws the reflection at a quarter of the render size. The lamps test lights the
 * boxes with a point light and a spot light, which their reflections show too. The scale-50 test
 * draws the frame at a render scale of 0.5, where the reflection's texture takes the smaller size
 * and the pass fills it whole. The batches test builds each box from an instance batch, the red one
 * with a custom material, so the pass draws both kinds of batch. The reflection spec checks where
 * the boxes' reflections land, and that no magenta shows.
 */
function reflectionTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${REFLECTION_SKETCH}${query}`,
		hold: 0,
	});
	return [
		test('reflection-mirror', ''),
		test('reflection-water', '?water'),
		test('reflection-quarter', '?quarter'),
		test('reflection-lamps', '?lamps'),
		test('reflection-scale-50', '?half'),
		test('reflection-batches', '?batches'),
	];
}

/** The sketch of the sky layer scene pass test: a green layer over a lake, drawn in two views. */
export const SKY_LAYER_SCENE_PASS_SKETCH = 'tests/pages/sketches/sky-layer-scene-pass-sketch.ts';

/**
 * A sky layer in the main view, in a scene pass and in a reflection, on every tier. A green layer
 * covers the sky over a lake. The main camera shows the layer in the sky and in the water, which a
 * reflection pass mirrors it into. A second camera looks across the same water from the left, and
 * a scene pass draws its view into a texture that a screen on the right of the main view shows. So
 * one frame holds the layer three times, and the screen's sky is the layer only because the scene
 * pass draws the scene's background. ?layer=off is the control, where the core sky and its own
 * reflection stand in the layer's place, so the screen's sky falls away with the layer.
 */
function skyLayerScenePassTests(): ImageTest[] {
	return [
		{
			name: 'sky-layer-scene-pass',
			sketch: SKY_LAYER_SCENE_PASS_SKETCH,
			size: [640, 360],
			hold: 0,
			// A reflection pass and a scene pass, each drawing the scene again, take longer on a
			// software GPU than one view does.
			timeoutSeconds: 120,
		},
	];
}

/** The sketch of the screen-space reflection tests: boxes, a ball and a lamp on a shiny floor. */
export const SSR_SKETCH = 'tests/pages/sketches/ssr-sketch.ts';

/** The screen-space reflection tests' image size: wide enough for the reflections' edges to show. */
const SSR_SIZE = [480, 270] as const;

/**
 * Screen-space reflections on a smooth steel floor, which reflects no environment, so it shows only
 * what the reflections find on the screen, on every tier: off, on, on a rough floor, which blurs
 * them, on a wet plastic floor, which reflects most at a low angle, at a quarter of the render
 * size, at half the render scale, with ambient occlusion on the same grid, with a planar reflection
 * on the floor's left half, which wins there, and with a glass ball that draws through the color
 * copy that the reflections read too. The held frame draws twice, so the reflections read the frame
 * before it. The reflection spec checks where the boxes' reflections land.
 */
function ssrTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${SSR_SKETCH}${query}`,
		hold: 0,
		size: SSR_SIZE,
	});
	return [
		test('ssr-off', ''),
		test('ssr-floor', '?ssr'),
		test('ssr-rough', '?ssr&rough'),
		test('ssr-wet', '?ssr&wet'),
		test('ssr-quarter', '?ssr&ssrscale=0.25'),
		test('ssr-scale-50', '?ssr&scale=0.5'),
		test('ssr-ao', '?ssr&ao'),
		test('ssr-planar', '?ssr&planar'),
		test('ssr-glass', '?ssr&glass'),
	];
}

/** The sketch of weighted blending's crossing panes and overlapping puffs. */
const WEIGHTED_SKETCH = 'tests/pages/sketches/weighted-sketch.ts';
/** The sketch of moment transparency's five panes at different depths (the test `moment-*`). */
export const MOMENT_SKETCH = 'tests/pages/sketches/moment-sketch.ts';
/** The sketch of the reflection probe tests: a room of glowing walls over a mirror floor. */
export const PROBE_SKETCH = 'tests/pages/sketches/probe-sketch.ts';

/**
 * Reflection probes on every tier. A probe fills a room whose walls glow a color each, so the
 * mirror floor and a chrome ball reflect each wall on its own side, where it stands: the probe spec
 * checks the colors there. The rough test blurs the floor's reflections, from the probe's rougher
 * levels. The flat test turns box projection off, so the floor reflects the walls as if they lay
 * far away. The blend test splits the room into two probes that fade into each other. The probe
 * captures in the held frame, whose filter runs before the camera's passes.
 *
 * The capture test runs the engine live, because a held frame captures a probe once whatever the
 * sketch calls. A glowing sphere on a dark floor moves twice: once with probe.capture() after it,
 * and once without. The page reports the column of the floor's reflection after each move, so the
 * test proves that a call captures what moved, and that a probe which captures once keeps its map
 * until one comes.
 */
function probeTests(): ImageTest[] {
	const test = (name: string, query: string): ImageTest => ({
		name,
		sketch: `${PROBE_SKETCH}${query}`,
		hold: 0,
	});
	return [
		test('probe-room', ''),
		test('probe-rough', '?rough'),
		test('probe-flat', '?flat'),
		test('probe-blend', '?two'),
		// The room with a bright lamp, at Medium in compatibility mode, which keeps the 8-bit path
		// there: the probe's captures store the light encoded and its filter decodes it, so the
		// mirror floor reflects the lamp and the walls as HDR color does. The lamp is far brighter
		// than the other probe tests' light, so this one holds the encoding's range to a picture.
		{
			name: 'probe-lamp-compat',
			sketch: `${PROBE_SKETCH}?lamp=5000`,
			hold: 0,
			tiers: ['compat'],
			switches: ['preset=medium'],
			expect: { hdr: false },
		},
		{
			name: 'probe-capture',
			page: 'tests/pages/probe-capture.html',
			size: [320, 180],
			// ?target-fps=1 keeps the frame-budget governor from lowering the render scale while a
			// slow GPU draws the scene, which would draw the settled frame upscaled. A frame that
			// takes over a second still misses that target, so the sketch pins the governor as well.
			switches: ['target-fps=1'],
			// A frame that the thread that draws skipped whole loses the work in it, and the page
			// reports the count so that a failure names a skip as its cause. A capture cannot survive
			// such a skip, and no frame of a working engine skips as stale here (D-206's addendum).
			expect: { beforeLeft: true, refreshed: true, stale: true, framesSkipped: 0 },
			// Every step waits for the floor's reflection to settle, which a software GPU's slow
			// frames stretch out.
			timeoutSeconds: 120,
		},
	];
}

/** The sketch of the glass scene, which three.js's transmission draws too. */
const TRANSMISSION_SKETCH = 'tests/pages/sketches/transmission-sketch.ts';
/** The sketch of clear water over a bed of stones. */
const TRANSMISSION_WATER_SKETCH = 'tests/pages/sketches/transmission-water-sketch.ts';
/** Panels and leaf cards that let the light behind them through to the camera's side. */
const TRANSLUCENCY_SKETCH = 'tests/pages/sketches/translucency-sketch.ts';
const SUBSURFACE_SKETCH = 'tests/pages/sketches/subsurface-sketch.ts';
/** The sketch of the clear coats and sheens. */
const COAT_SHEEN_SKETCH = 'tests/pages/sketches/coat-sheen-sketch.ts';
/** The sketch of the facades add-on: a wall of rooms, far away, and through the power-on wave. */
const FACADES_SKETCH = 'tests/pages/sketches/facades-sketch.ts';

/** The sketch of the car paint, its flakes, its seams and its carbon weave. */
const CAR_PAINT_SKETCH = 'tests/pages/sketches/car-paint-sketch.ts';
/** The sketch of decals on a stone yard. */
const DECALS_SKETCH = 'tests/pages/sketches/decals-sketch.ts';

/** The sketch of the anti-aliasing tests: thin bars and a bright box on a black background. */
const EDGES_SKETCH = 'tests/pages/sketches/edges-sketch.ts';

/** The anti-aliasing modes, as the page's option names them. */
const ANTIALIAS_MODES = ['msaa', 'fxaa', 'none'] as const;

/**
 * The edges scene in each anti-aliasing mode on each tier, then in the one-sample modes on the
 * 8-bit path. There the final pass reads color that the scene shaders tone mapped already, and it
 * must draw the HDR path's image. FXAA judges edges by the brightness after tone mapping on both
 * paths, but the 8-bit path blends the tone mapped colors, so a few edge pixels differ.
 */
function antialiasTests(): ImageTest[] {
	return [
		...ANTIALIAS_MODES.map(
			(mode): ImageTest => ({
				name: `antialias-${mode}`,
				sketch: EDGES_SKETCH,
				hold: 0,
				switches: [`antialias=${mode}`],
			}),
		),
		...(['fxaa', 'none'] as const).map(
			(mode): ImageTest => ({
				name: `antialias-${mode}-8-bit`,
				sketch: EDGES_SKETCH,
				hold: 0,
				tiers: ['webgpu', 'webgl2'],
				switches: [`antialias=${mode}`, 'hdr=off'],
				reference: `antialias-${mode}`,
				expect: { hdr: false },
				tolerance: EIGHT_BIT_TOLERANCE,
				deviceTolerance: EIGHT_BIT_TOLERANCE,
			}),
		),
	];
}

/** The picture test of one demo, held at the demo's time. */
function demoTest(demo: (typeof DEMOS)[number]): ImageTest {
	const switches = [
		...(demo.largeWorld ? ['largeWorld'] : []),
		// A demo with a backdrop draws over a page, so the image page starts the engine on the
		// see-through canvas that the demo's own start asks for.
		...(demo.backdrop ? ['transparent'] : []),
		// The engine reads the page's switch, but not the demo's option, which a sketch test has no
		// page to pass. Both take the 8-bit path that the demo's own start takes.
		...(demo.hdr === false ? ['hdr=off'] : []),
		...(demo.momentTransparency ? ['moments=on'] : []),
		...(demo.leaveOut ? [`leave-out=${demo.leaveOut.join(',')}`] : []),
	];
	return {
		name: `demo-${demo.name}`,
		sketch: `examples/${sketchPath(demo)}`,
		hold: demo.hold,
		// The website ships every demo with the examples' list, so each word that the held frame
		// asks for must be in it.
		wordList: EXAMPLES_WORD_LIST,
		...(switches.length > 0 && { switches }),
		...(demo.hdr === false && { expect: { hdr: false } }),
		...(demo.timeoutSeconds !== undefined && { timeoutSeconds: demo.timeoutSeconds }),
		// The screens draw their readings into a 2D canvas, and each browser rasterises that
		// text its own way. The readings, the bars, the chart and the layout match
		// everywhere, while the glyphs of the digits differ. Firefox drew 2.615 per cent of
		// the pixels differently from a Mac's picture, and 2.342 from the one CI's
		// software GPU drew, while those two pictures agreed within 0.760. Its 1,506
		// differing pixels fall in 30 regions, the largest 527 pixels at the left reading's
		// glyphs, and the four largest hold 81 per cent of them. Every region lies inside a
		// reading or a small label. The limit sits a third above the highest figure, and it
		// applies only where a browser or a device compares with a Mac's pictures.
		...(demo.name === 'canvas-screen' && {
			deviceTolerance: { threshold: 0.1, maxDiffRatio: 0.035 },
		}),
		...(demo.swiftShaderSwitches && { swiftShaderSwitches: demo.swiftShaderSwitches }),
		// The hero shadow is fine detail on one object, so its demo draws larger than the
		// other demos, where the tile size's difference shows.
		...(demo.name === 'hero-shadow' && { size: HERO_SIZE }),
		// A projected picture's detail is fine, so its demo draws larger too, where the fine
		// lines of the stained glass and the window's bars show at their own size.
		// The hall is dark, so a shadow on its floor moves a pixel by 10 to 30 levels, which the
		// default threshold does not count: pictures with no shadow at all passed at 0.039 to
		// 0.051 per cent. This threshold counts them at about 0.9 per cent, while the software GPU
		// and a Mac's GPU draw today's picture within 0.010 per cent of each other.
		...(demo.name === 'spot-cookies' && {
			size: [640, 360] as const,
			tolerance: { threshold: 0.05 },
		}),
		// The window bars' shadows in the baked sun are a few texels of the light map wide, so the
		// baked light demo draws at that size too.
		...(demo.name === 'baked-light' && { size: [640, 360] as const }),
	};
}

/** The demos whose pictures also show the preset's own anti-aliasing. */
const PRESET_MODE_DEMOS: readonly string[] = [
	'vegetation-wind',
	'contact-shadows',
	'impostors',
	'sprites-lines',
];

/**
 * The pictures of the mode that a page gets when it names none: FXAA below Ultra (D-556), where every
 * other test asks for the references' MSAA. The edges scene draws at each preset, and the others at
 * High. The scenes are those whose looks the mode decides: thin
 * lines, leaves cut out of cards, a see-through canvas, and glass over the copied scene. The demos
 * among them also check the shader words of the preset's mode against the examples' list. A visitor's
 * page asks for the same words, unless the demo names a mode of its own, as the plants and the lines
 * do.
 * The edges, the room and the scaled boxes draw a scene whose picture in the preset's mode the
 * references hold already, so they fail when the preset's mode changes.
 */
function presetModeTests(): ImageTest[] {
	const own = ['antialias=preset'];
	const lineSize = [LINE_IMAGE.width, LINE_IMAGE.height] as const;
	// A test's scene in the preset's mode, where the scene blends or has an effect that needs HDR
	// color. That moves compatibility mode to HDR color with FXAA even when the page asks for MSAA,
	// so both pages draw one picture there, and the test's own reference holds it. `compat` gives
	// the compatibility test its own entry when its SwiftShader switches differ from the others'.
	const hdrInCompat = (test: ImageTest, compat: ImageTest = test): ImageTest[] => {
		const name = `preset-mode-${test.name}`;
		const switches = [...(test.switches ?? []), ...own];
		return [
			{ ...test, name, switches, tiers: ['webgpu', 'webgl2'] },
			{ ...compat, name: `${name}-compat`, switches, tiers: ['compat'], reference: test.name },
		];
	};
	return [
		{
			name: 'preset-mode-edges',
			sketch: EDGES_SKETCH,
			hold: 0,
			switches: own,
			reference: 'antialias-fxaa',
		},
		...(['low', 'medium', 'ultra'] as const).map(
			(preset): ImageTest => ({
				name: `preset-mode-edges-${preset}`,
				sketch: EDGES_SKETCH,
				hold: 0,
				// Compatibility mode stops at Medium, so it draws no Ultra.
				...(preset === 'ultra' && { tiers: ['webgpu', 'webgl2'] }),
				switches: [`preset=${preset}`, ...own],
				reference: preset === 'ultra' ? 'antialias-msaa' : 'antialias-fxaa',
			}),
		),
		{
			name: 'preset-mode-room',
			sketch: ROOM_SKETCH,
			hold: 0,
			size: [ROOM_IMAGE.width, ROOM_IMAGE.height],
			switches: ['occlusion=off', ...own],
			reference: 'room-fxaa',
		},
		{
			name: 'preset-mode-render-scale-75',
			sketch: 'tests/pages/sketches/boxes-sketch.ts?scale=0.75&edge',
			hold: 0,
			switches: own,
			reference: 'render-scale-75-fxaa',
		},
		...hdrInCompat({
			name: 'lines',
			sketch: 'tests/pages/sketches/lines-sketch.ts',
			hold: 0,
			size: lineSize,
		}),
		{
			name: 'preset-mode-lines-basic',
			sketch: 'tests/pages/sketches/lines-basic-sketch.ts',
			hold: 0,
			size: lineSize,
			switches: own,
		},
		{
			name: 'preset-mode-alpha-coverage',
			sketch: 'tests/pages/sketches/alpha-mask-sketch.ts?mode=coverage',
			hold: 0,
			size: [MASK_IMAGE.width, MASK_IMAGE.height],
			switches: own,
		},
		{
			name: 'preset-mode-lod-fade-coverage',
			sketch: 'tests/pages/sketches/lod-sketch.ts?mask',
			hold: 0,
			size: [480, 270],
			switches: own,
		},
		{
			name: 'preset-mode-transparent',
			sketch: `${BRIGHT_SKETCH}?background=none`,
			hold: 0,
			switches: ['transparent', ...own],
		},
		...hdrInCompat({
			name: 'transmission',
			sketch: TRANSMISSION_SKETCH,
			hold: 0,
			size: [TRANSMISSION_IMAGE.width, TRANSMISSION_IMAGE.height],
		}),
		...DEMOS.filter((demo) => PRESET_MODE_DEMOS.includes(demo.name)).flatMap((demo) => {
			const test = demoTest(demo);
			// A demo whose own picture draws Low on SwiftShader (D-592) would give its preset-mode
			// test Low too, where `antialias=preset` and the demo's page both draw Low's FXAA and the
			// two pictures would be the same. The WebGPU and WebGL2 preset-mode picture takes Medium
			// instead, which keeps the preset's own FXAA and draws a different picture from the
			// demo's Low, still lighter than High. The compatibility variant keeps the demo's Low
			// switches, so it draws and shares the demo's compatibility picture.
			const swiftShaderSwitches = test.swiftShaderSwitches?.map((entry) =>
				entry === 'preset=low' ? 'preset=medium' : entry,
			);
			return hdrInCompat({ ...test, ...(swiftShaderSwitches && { swiftShaderSwitches }) }, test);
		}),
	];
}

/** The vertex formats sketch, and how its tests draw it. */
const VERTEX_FORMATS = {
	sketch: 'tests/pages/sketches/vertex-formats-sketch.ts',
	hold: 0,
	size: [400, 300],
	modes: ['pipelined', 'single-threaded'],
} as const;

/** The vertex types sketch, and how its tests draw it. */
const VERTEX_TYPES = {
	sketch: 'tests/pages/sketches/vertex-types-sketch.ts',
	hold: 0,
	size: [480, 270],
} as const;

/**
 * How far the image of meshes with integer attributes may stray from their float twins' image: a
 * change of at most one step of 255 in each channel. Pixelmatch's color distance of such a change
 * is at most 0.54, and this threshold allows 0.56. A change of two steps in red or green goes past
 * it. Anti-aliased edges, where a GPU's rounding of a vertex can cover a sample or not, do not
 * count.
 */
const ONE_STEP = { threshold: 0.004, maxDiffRatio: 0 };

/** The geometry generators sketch, and how its tests draw it. */
const GENERATORS = {
	sketch: 'tests/pages/sketches/generators-sketch.ts',
	hold: 0,
	size: [480, 270],
} as const;

/** The orthographic camera's sketch, and the size of its image. */
const ORTHO = {
	sketch: 'tests/pages/sketches/ortho-camera-sketch.ts',
	size: [ORTHO_IMAGE.width, ORTHO_IMAGE.height] as const,
	hold: 0,
};

/** The tolerance of the heat shimmer's pictures: 5 of their 57,600 pixels may change. */
const HEAT_SHIMMER_TOLERANCE = { maxDiffRatio: 0.0001 };

/** The page of the depth precision tests, and its image's size. */
const DEPTH_PAGE = { page: 'tests/pages/depth-precision.html', size: PRECISION.size, hold: 0 };

/**
 * S1-cells' tolerance on other devices: about half the share of its frame that its boxes cover, so a
 * frame that lost most of the scene fails.
 */
const S1_CELLS_DEVICE_TOLERANCE = { maxDiffRatio: 0.003 };

/**
 * S5's characters on SwiftShader. Its time grows with the crowd, and the software GPU on CI's
 * slowest machines took nearly all of the run's limit for the full crowd. A smaller crowd still
 * skins, blends and shadows every character in rings that fill the frame. The real GPU, Safari and
 * Firefox draw the full crowd. .dev/decisions/D-88-software-gpu-loads.md gives the figures.
 */
const S5_SWIFTSHADER_COUNT = 100;

/**
 * S5's characters in the test that every thread mode draws the crowd alike without multisampling.
 * Two characters in one draw are enough to change its order. A few dozen change it at thousands of
 * pixels on Apple's GPU when the culling's order shows, and keep the test quick on SwiftShader.
 */
const S5_REPEAT_COUNT = 24;

/**
 * The small S5 crowd's bound of free pixel grouping without anti-aliasing. Its thread modes
 * differed in 9 of 12 runs on WebGPU and 7 of 12 in compatibility mode on an M3 Max, by up to 219
 * pixels and 20 levels; WebGL2 matched in 12 of 12 (D-499).
 */
const S5_SINGLE_SAMPLE_FREE_GROUPING = {
	webgpu: { none: { pixels: 250, levels: 24 } },
	compat: { none: { pixels: 250, levels: 24 } },
};

/**
 * S6's objects on SwiftShader: the ones nearest the camera's start, which fill the held view's
 * street. The whole city's 3.85 million triangles would take the software GPU minutes per frame.
 */
const S6_SWIFTSHADER_COUNT = 4_000;

/**
 * The seconds that S6's held frame may take. The first load on a machine builds and optimizes the
 * city's model files, about two minutes on a Mac, while the page waits for its import.
 */
const S6_TIMEOUT_SECONDS = 600;

/**
 * The seconds that S5's held frame may take. A browser on software graphics draws the full
 * crowd: Firefox measured 178 s from its start to its result on a contended runner, and the figure
 * rises with the host's calibration. The page reports at once when it has stopped, so a larger
 * budget only covers a slower machine. After the shader set grew, a run's first frame arrived at
 * 81 s and its result after the old 240 s wait, so the budget is 400 s.
 */
const S5_TIMEOUT_SECONDS = 400;

/**
 * The seconds that the runner waits for S5's and S6's first result. The runner gives a silent page
 * 90 s unless the page sets its own limit, and a software browser draws these two far past that: on
 * llvmpipe, S5's first frame arrived at 65 s and its result at 178 s, once the GPU finished,
 * and it passed when the wait covered it.
 */
const BENCH_QUIET_SECONDS = 600;

/**
 * S6's thread modes: the first alone. Copies of one mesh meet in many places of the city, and a
 * pixel where two meet can hold both at the same depth. On WebGPU the culling shader keeps the
 * copies of a mesh in an order that changes from frame to frame, so either copy can win such a
 * pixel. The streets' tiles stand a step apart for that, yet held frames in two thread modes still
 * differed in up to 3 pixels on a Mac, by one step of color. WebGL2, which culls in a fixed
 * order, never differed. A second mode would fail at random. The reference's tolerance covers
 * those pixels, and the other benchmark scenes check that every mode draws the same image.
 */
const S6_MODES = ['pipelined'] as const;

/** The WebGL2 depth modes that ?depth= forces. */
const DEPTH_MODES: readonly DepthMode[] = ['standard', 'reversed-gl', 'reversed'];

/** The sketch of the room scene's tests. */
const ROOM_SKETCH = 'tests/pages/sketches/room-sketch.ts';

/** The tests of every feature, before the depth prepass draws some again. */
const FEATURE_TESTS: readonly ImageTest[] = [
	// A clear color, read back through the engine's readback on each GPU interface.
	{ name: 'clear', page: 'tests/pages/clear.html', size: [64, 64], tiers: ['webgpu', 'webgl2'] },
	// Every texture command of the GPU layer, replayed on each path, which must all draw one image,
	// and release every image they had.
	{
		name: 'replay-textures',
		page: 'tests/pages/replay-textures.html',
		size: [320, 256],
		sameOnEveryTier: true,
		expect: { released: true },
	},
	// Cube, 3D and high dynamic range textures through every texture command, replayed on each
	// path, which must all draw one image. Each path filters 32-bit floats exactly when it offers
	// to, which the page reports apart from the image.
	{
		name: 'replay-cube-3d',
		page: 'tests/pages/replay-cube-3d.html',
		size: [320, 200],
		sameOnEveryTier: true,
		expect: { released: true, float32AsOffered: true },
	},
	// A hand-built draw list: GPU culling, then indirect draws from a render bundle with MSAA.
	{
		name: 'replay-instanced',
		page: 'tests/pages/replay.html',
		size: [256, 256],
		tiers: ['webgpu'],
		// 13 red and 12 blue boxes are in view. The 26th box sits behind the camera, and the 27th
		// above the grid on a layer that the view leaves out.
		expect: { visible: [13, 12] },
	},
	// An animated scene held at 1.5 seconds: the same steps and seeded random numbers in every mode.
	{
		name: 'held',
		sketch: 'tests/pages/sketches/animated-sketch.ts',
		hold: 1.5,
		modes: ALL_MODES,
	},
	// Textures from PNG, JPEG, WebP and AVIF files, sRGB and linear textures, each wrap mode, and
	// magnified texels with each filter. Every thread mode sends the images to the thread that draws
	// its own way, and must draw the same image.
	{
		name: 'textures',
		sketch: 'tests/pages/sketches/textures-sketch.ts',
		hold: 0,
		size: [480, 270],
		modes: ALL_MODES,
	},
	// Mip levels that the GPU makes: a checkerboard that shrinks and a floor that recedes, with and
	// without mip levels, and with anisotropic filtering. Each GPU picks its own samples for
	// anisotropic filtering, and a software renderer's differ most from a GPU's: Firefox on Linux
	// draws the far squares of the anisotropic floor in another pattern. So other devices get a
	// wider tolerance here.
	{
		name: 'texture-mipmaps',
		sketch: 'tests/pages/sketches/texture-mipmaps-sketch.ts',
		hold: 0,
		size: [480, 270],
		deviceTolerance: { maxDiffRatio: 0.01 },
	},
	// The texture calls of a sketch: loadTexture with and without the flip, loadImageBitmap with
	// fromImageBitmap, data in bytes, half floats and layers, updates that bring new texels and a new
	// size, a destroyed map, and colors multiplied by alpha. Every thread mode must draw one image.
	{
		name: 'texture-api',
		sketch: 'tests/pages/sketches/texture-api-sketch.ts',
		hold: 0,
		size: [480, 270],
		modes: ALL_MODES,
	},
	// KTX2 files of ETC1S and UASTC data, which the transcoder turns into the compressed format that
	// each device supports, with the files' mip levels, beside the same picture from a PNG file. A
	// ramp whose size takes no compressed format becomes RGBA8. Every thread mode starts the
	// transcoder from its own thread, and must draw the same image.
	{
		name: 'ktx2',
		sketch: 'tests/pages/sketches/ktx2-sketch.ts',
		hold: 0,
		size: [480, 270],
		modes: ALL_MODES,
	},
	// The same files where the device keeps to one family of compressed formats, or has none, as
	// ?compression= makes it: BC7 as on a desktop GPU, ASTC alone, ETC2 alone as on a device with
	// only that family, and RGBA8. Every format draws the image of the device's own formats, so
	// each borrows its references.
	...(
		[
			['ktx2-bc7', 'bc'],
			['ktx2-astc', 'astc'],
			['ktx2-etc2', 'etc2'],
			['ktx2-rgba8', 'none'],
		] as const
	).map(([name, family]) => ({
		name,
		sketch: 'tests/pages/sketches/ktx2-sketch.ts',
		hold: 0,
		size: [480, 270] as const,
		switches: [`compression=${family}`],
		reference: 'ktx2',
	})),
	// A KTX2 file of UASTC HDR data beside the same values as half floats made in code: BC6H where
	// the device has BC formats, and shared-exponent floats without them, as ?compression=none
	// makes it. Both draw the half floats' image, so the second borrows the first's references.
	{
		name: 'ktx2-hdr',
		sketch: 'tests/pages/sketches/ktx2-hdr-sketch.ts',
		hold: 0,
		size: [480, 270],
	},
	{
		name: 'ktx2-hdr-rgb9e5',
		sketch: 'tests/pages/sketches/ktx2-hdr-sketch.ts',
		hold: 0,
		size: [480, 270],
		switches: ['compression=none'],
		reference: 'ktx2-hdr',
	},
	// glTF files whose texture is the same picture as PNG, as WebP and as AVIF through their
	// extensions, as AVIF with a PNG fallback, and as AVIF named by address. Every square draws the
	// PNG's picture.
	{
		name: 'gltf-image-formats',
		sketch: 'tests/pages/sketches/gltf-image-formats-sketch.ts',
		hold: 0,
		size: [480, 270],
	},
	// glTF sample models that assets.loadGltf loads and scene.instantiate copies, one for each feature
	// of the loader: materials with their maps, texture transforms, unlit and emissive strength,
	// lights, instancing, KTX2 textures, alpha modes, vertex colors, the second texture coordinates,
	// meshopt compression and morph targets. The parity test compares each with three.js's
	// GLTFLoader. A model compressed with meshopt must draw as its uncompressed scene does. A model
	// with a clip holds the clip's time.
	...MODEL_NAMES.map((model): ImageTest => {
		const { uncompressed, clip, timeoutSeconds } = MODEL_SCENES[model] as ModelScene;
		return {
			name: `gltf-${model}`,
			// The interpolation model's row runs the probe that posts its maps' upload facts, so a
			// browser that loses the maps says so in the run's record; every other model frames as usual.
			sketch:
				model === 'texture-linear-interpolation'
					? 'tests/pages/sketches/probe-gltf-maps-sketch.ts'
					: `tests/pages/sketches/gltf-sketch.ts?model=${model}`,
			size: [MODELS_IMAGE.width, MODELS_IMAGE.height],
			hold: clip?.time ?? 0,
			...(uncompressed ? { reference: `gltf-${uncompressed}` } : {}),
			...(timeoutSeconds ? { timeoutSeconds } : {}),
		};
	}),
	// The asset tool's test scene, then the tool's output, which must draw the source's image: its
	// positions and coordinates in 16-bit integers, normals in bytes, a mesh moved to a child node,
	// instances that carry the dequantizing transform, meshopt compression and KTX2 textures.
	// Compressed textures and 8-bit normals change some pixels a little, so the output takes a
	// tolerance of its own.
	{
		name: 'asset-scene',
		sketch: 'tests/pages/sketches/asset-scene-sketch.ts',
		size: [MODELS_IMAGE.width, MODELS_IMAGE.height],
		hold: 0,
	},
	{
		name: 'asset-scene-optimized',
		sketch: 'tests/pages/sketches/asset-scene-sketch.ts?file=optimized',
		size: [MODELS_IMAGE.width, MODELS_IMAGE.height],
		hold: 0,
		reference: 'asset-scene',
		tolerance: OPTIMIZED_TOLERANCE,
		deviceTolerance: OPTIMIZED_TOLERANCE,
	},
	// The same scene with levels of detail, whose ball is biased to draw its first level: the file
	// gives each level the base mesh's vertex accessors, so the loader stores it over the base
	// mesh's own vertices. The ball's silhouette moves by its level's error, so the picture keeps
	// its own reference.
	{
		name: 'asset-scene-lod',
		sketch: 'tests/pages/sketches/asset-scene-sketch.ts?file=lod',
		size: [MODELS_IMAGE.width, MODELS_IMAGE.height],
		hold: 0,
		switches: [HDR_SCENE_COLOR],
	},
	// A lightmap scene made for Needle's viewer, reduced from a real export: its `NEEDLE_lightmaps`
	// extension registers an RGBM light map in linear color, and each node's Needle MeshRenderer
	// places its own bake with a scale and an offset on the second texture coordinates. The
	// picture holds the decode and the placement still.
	{
		name: 'needle-lightmap',
		sketch: 'tests/pages/sketches/needle-lightmap-sketch.ts',
		size: [MODELS_IMAGE.width, MODELS_IMAGE.height],
		hold: 0.2,
	},
	// A skinned box built in code, bent by a joint, whose level names two of its twelve triangles
	// and the box's own vertex accessors: the engine stores that level over the base's vertices, and
	// the joint bends it too.
	{
		name: 'skinned-lod',
		sketch: 'tests/pages/sketches/skinned-lod-sketch.ts',
		size: [MODELS_IMAGE.width, MODELS_IMAGE.height],
		hold: 0,
	},
	// The same file with each level's vertices copied into accessors of its own, which the loader
	// stores as a separate mesh: a level stored over its base mesh's vertices must draw what the
	// same level drawn from its own vertex stream drew. Both carry the same arrays and indices, and
	// a Mac draws the two frames alike, so the exact tolerance holds there. CI's software GPU
	// rounds a pixel or three of the two buffer layouts by one step, which the SwiftShader
	// tolerance allows. The test keeps the device tolerance of `asset-scene-lod`, whose picture it
	// borrows: narrowing it to zero asked a device for a Mac picture bit for bit.
	{
		name: 'asset-scene-lod-copied',
		sketch: 'tests/pages/sketches/asset-scene-sketch.ts?file=lod&copied',
		size: [MODELS_IMAGE.width, MODELS_IMAGE.height],
		hold: 0,
		reference: 'asset-scene-lod',
		switches: [HDR_SCENE_COLOR],
		tolerance: { threshold: 0, maxDiffRatio: 0 },
		swiftShaderTolerance: LEVEL_ROUNDING_TOLERANCE,
	},
	// The asset tool's leaf-card step: a tree from a file whose crown is a cut-out list of separate
	// leaf cards. A low threshold thins the crown near the camera to about two fifths of its cards,
	// which its first lower level draws, and the cards that stay grow to keep the crown's cover.
	// Without the step the tool plans no level for the crown, because every card's edges are
	// borders, which stay.
	{
		name: 'asset-card-level',
		sketch: 'tests/pages/sketches/asset-levels-sketch.ts?scene=tree',
		size: [MODELS_IMAGE.width, MODELS_IMAGE.height],
		hold: 0,
	},
	// The asset tool's texture-coordinate weight: a flat grid whose texture repeats across it. Its
	// coarsest level reports the slide of those coordinates, and that error holds the level out at
	// a distance, so a finer level draws here and the checker stays square. Without the weight the
	// coarsest level reports almost no error, draws here, and scrambles the checker.
	{
		name: 'asset-bent-grid',
		sketch: 'tests/pages/sketches/asset-levels-sketch.ts?scene=grid',
		size: [MODELS_IMAGE.width, MODELS_IMAGE.height],
		hold: 0,
	},
	// The outputs of assets convert: a skinned, morphed column from FBX halfway through its clip,
	// the same column from OBJ, a pyramid from STL with face colors and a cube from PLY with corner
	// colors. Each must load and draw alike on every tier.
	{
		name: 'converted-models',
		sketch: 'tests/pages/sketches/converted-models-sketch.ts',
		size: [MODELS_IMAGE.width, MODELS_IMAGE.height],
		hold: 0.5,
	},
	// Copies of a glTF model made in code: scene.instantiate, scene.clone, a model with 16-bit
	// positions, and an instance batch from scene.createInstances whose rows move every part of the
	// model. Each tier must place every part the same way.
	{
		name: 'gltf-copies',
		sketch: 'tests/pages/sketches/gltf-copies-sketch.ts',
		size: [MODELS_IMAGE.width, MODELS_IMAGE.height],
		hold: 0,
	},
	// The skeletons of two animated glTF models, drawn with debug.skeleton at a held time: the Fox
	// sample model running, and an arm made in code waving, with a cubic spline clip. Their meshes are
	// hidden, so the image shows the joints alone, where the animation step posed them. The
	// single-threaded mode has no job workers, so the loader resamples the clips itself.
	{
		name: 'gltf-skeleton',
		sketch: 'tests/pages/sketches/gltf-skeleton-sketch.ts',
		hold: 0.6,
		size: [400, 225],
		modes: ['pipelined', 'single-threaded'],
	},
	// Animated glTF sample characters at a held time: the KayKit Knight walking, its sword and
	// shield following its joints, and the Fox running, on every tier.
	{
		name: 'gltf-animated',
		sketch: 'tests/pages/sketches/gltf-animated-sketch.ts',
		hold: 0.6,
		size: [400, 225],
	},
	// A picture behind a lit box and an unlit box, as three.js draws a texture background: it fills
	// the view, upright, and every object draws over it. The parity test compares it with its
	// three.js twin.
	{
		name: 'texture-background',
		sketch: 'tests/pages/sketches/texture-background-sketch.ts',
		size: [BACKGROUND_IMAGE.width, BACKGROUND_IMAGE.height],
		hold: 0,
	},
	// The same scene on the 8-bit path, where the background's own shader tone maps its color. It
	// must draw the HDR path's image.
	{
		name: 'texture-background-8-bit',
		sketch: 'tests/pages/sketches/texture-background-sketch.ts',
		size: [BACKGROUND_IMAGE.width, BACKGROUND_IMAGE.height],
		hold: 0,
		tiers: ['webgpu', 'webgl2'],
		switches: ['hdr=off'],
		reference: 'texture-background',
		expect: { hdr: false },
	},
	// A KTX2 file as the background, in the compressed format the device takes, and as RGBA8 where
	// the device has no compressed format, as ?compression=none makes it. Both draw the same image,
	// so the second borrows the first's references.
	{
		name: 'ktx2-background',
		sketch: 'tests/pages/sketches/ktx2-background-sketch.ts',
		size: [BACKGROUND_IMAGE.width, BACKGROUND_IMAGE.height],
		hold: 0,
	},
	{
		name: 'ktx2-background-rgba8',
		sketch: 'tests/pages/sketches/ktx2-background-sketch.ts',
		size: [BACKGROUND_IMAGE.width, BACKGROUND_IMAGE.height],
		hold: 0,
		switches: ['compression=none'],
		reference: 'ktx2-background',
	},
	// The other backgrounds: three.js's sky with clouds, an environment that blurs, dims and turns
	// behind spheres it lights, and a cube map of six pictures. The parity test compares each with
	// three.js.
	// The sky names High's step count, so the software renderer marches its clouds too and does not
	// draw the flat layer of `background-sky-flat`.
	...BACKGROUND_SCENES.map(
		(bg): ImageTest => ({
			name: `background-${bg}`,
			sketch: `tests/pages/sketches/backgrounds-sketch.ts?bg=${bg}`,
			size: [BACKGROUNDS_IMAGE.width, BACKGROUNDS_IMAGE.height],
			hold: 0,
			...(bg === 'sky' && { switches: ['cloudSteps=32'], timeoutSeconds: 120 }),
		}),
	),
	// The sky with the flat layer, a picture of its own for the pair below: the tier's march blends
	// after the 8-bit path tone maps each fragment, so a partly covered sky draws differently on
	// the two paths, as every surface that blends on that path does.
	{
		name: 'background-sky-flat',
		sketch: 'tests/pages/sketches/backgrounds-sketch.ts?bg=sky',
		size: [BACKGROUNDS_IMAGE.width, BACKGROUNDS_IMAGE.height],
		hold: 0,
		switches: ['cloudSteps=0'],
	},
	// The sky on the 8-bit path, where the sky's own shader tone maps its color. It must draw the
	// HDR path's image of the same flat sky.
	{
		name: 'background-sky-8-bit',
		sketch: 'tests/pages/sketches/backgrounds-sketch.ts?bg=sky',
		size: [BACKGROUNDS_IMAGE.width, BACKGROUNDS_IMAGE.height],
		hold: 0,
		tiers: ['webgpu', 'webgl2'],
		switches: ['hdr=off', 'cloudSteps=0'],
		reference: 'background-sky-flat',
		expect: { hdr: false },
	},
	// The sky's volumetric cloud tier: the flat layer that the lighter presets draw, the High
	// tier's march and the Ultra tier's, then the sky's environment map with the clouds on spheres
	// from mirror to rough, for the analytic sky and for the physical sky. Each test sets the step
	// count itself, so compatibility mode, whose preset stops at Medium, draws the tier too.
	{
		name: 'clouds-flat',
		sketch: 'tests/pages/sketches/clouds-sketch.ts?mode=sky',
		hold: 0,
		switches: ['cloudSteps=0'],
		timeoutSeconds: 60,
	},
	{
		name: 'clouds-volume',
		sketch: 'tests/pages/sketches/clouds-sketch.ts?mode=sky',
		hold: 0,
		switches: ['cloudSteps=32'],
		timeoutSeconds: 120,
	},
	{
		name: 'clouds-ultra',
		sketch: 'tests/pages/sketches/clouds-sketch.ts?mode=sky',
		hold: 0,
		switches: ['cloudSteps=48'],
		timeoutSeconds: 180,
	},
	{
		name: 'clouds-environment',
		sketch: 'tests/pages/sketches/clouds-sketch.ts?mode=environment',
		hold: 0,
		switches: ['cloudSteps=32'],
		timeoutSeconds: 180,
	},
	{
		name: 'clouds-environment-flat',
		sketch: 'tests/pages/sketches/clouds-sketch.ts?mode=environment',
		hold: 0,
		switches: ['cloudSteps=0'],
		timeoutSeconds: 120,
	},
	{
		name: 'clouds-physical',
		sketch: 'tests/pages/sketches/clouds-sketch.ts?mode=physical',
		hold: 0,
		switches: ['cloudSteps=32'],
		timeoutSeconds: 180,
	},
	// The physical sky's layered clouds, from the ground, with towers, a storm tower's layer and a
	// cirrus sheet, and from 3 km up, over a deck. The march draws them where the page marches
	// clouds, and each layer draws as a plane at its height where it does not, as on Medium.
	{
		name: 'clouds-layers',
		sketch: 'tests/pages/sketches/clouds-sketch.ts?mode=layers',
		hold: 0,
		switches: ['cloudSteps=32'],
		timeoutSeconds: 600,
	},
	// The sea view marches fewer cloud steps on the software GPU, which draws the same sky.
	{
		name: 'clouds-layers-sea',
		sketch: 'tests/pages/sketches/clouds-sketch.ts?mode=sea',
		hold: 0,
		switches: ['cloudSteps=32'],
		swiftShaderSwitches: ['cloudSteps=16'],
		timeoutSeconds: 240,
	},
	{
		name: 'clouds-layers-planes',
		sketch: 'tests/pages/sketches/clouds-sketch.ts?mode=sea',
		hold: 0,
		switches: ['cloudSteps=0'],
		timeoutSeconds: 120,
	},
	{
		name: 'clouds-layers-planes-ground',
		sketch: 'tests/pages/sketches/clouds-sketch.ts?mode=layers',
		hold: 0,
		switches: ['cloudSteps=0'],
		timeoutSeconds: 120,
	},
	// The shape and the light of cloud towers that stand near the camera. The software GPU marches
	// fewer steps of the same tower.
	{
		name: 'clouds-near-tower',
		sketch: 'tests/pages/sketches/clouds-near-tower-sketch.ts',
		hold: 0,
		switches: ['cloudSteps=32'],
		swiftShaderSwitches: ['cloudSteps=8'],
		timeoutSeconds: 240,
	},
	// The layered clouds in a planar mirror, behind a tower and a thin post: a flat mirror and rippled
	// water under a still sky, then with the clouds adrift, and while the camera turns too. The
	// software GPU marches fewer steps of the same layers. Every frame marches every pixel here, so no
	// case shows clouds that wait for their turn. On core WebGPU and WebGL2 at High, the bounce light
	// makes the page draw a second frame at the same time, and each case averages the two, in the
	// mirror as in the sky. Compatibility mode draws one.
	{
		name: 'mirror-clouds',
		sketch: 'tests/pages/sketches/mirror-clouds-sketch.ts',
		hold: 0,
		switches: ['cloudSteps=32'],
		swiftShaderSwitches: ['cloudSteps=4'],
		timeoutSeconds: 240,
	},
	{
		name: 'mirror-clouds-water',
		sketch: 'tests/pages/sketches/mirror-clouds-sketch.ts?water',
		hold: 0,
		switches: ['cloudSteps=32'],
		swiftShaderSwitches: ['cloudSteps=4'],
		timeoutSeconds: 240,
	},
	{
		name: 'mirror-clouds-drift',
		sketch: 'tests/pages/sketches/mirror-clouds-sketch.ts?water&drift',
		hold: 1,
		switches: ['cloudSteps=32'],
		swiftShaderSwitches: ['cloudSteps=8'],
		timeoutSeconds: 240,
	},
	{
		name: 'mirror-clouds-turn',
		sketch: 'tests/pages/sketches/mirror-clouds-sketch.ts?turn=6',
		hold: 1,
		switches: ['cloudSteps=32'],
		swiftShaderSwitches: ['cloudSteps=8'],
		timeoutSeconds: 240,
	},
	// The sky of a report of grain at the soft edges of distant clouds, low toward a sun just below
	// the horizon, in a live engine whose cloud history settles before the capture
	// (tests/pages/cloud-grain.ts). ?target-fps=1 keeps the preset at the references' one.
	{
		name: 'cloud-grain',
		page: 'tests/pages/cloud-grain.html',
		size: [320, 180],
		switches: ['target-fps=1'],
		expect: { settled: true },
		timeoutSeconds: 240,
	},
	// The cube map through an orthographic camera, whose parallel rays all look toward one point
	// of the cube: the view shows that point's color.
	{
		name: 'background-cubemap-ortho',
		sketch: 'tests/pages/sketches/backgrounds-sketch.ts?bg=cubemap&ortho',
		size: [BACKGROUNDS_IMAGE.width, BACKGROUNDS_IMAGE.height],
		hold: 0,
	},
	// Fifty textures that load in waves in a live engine, a band of rows per frame under a small
	// upload budget, while their array grows twice, to 64 layers. No frame may upload more than the
	// budget, and the GPU memory count must match the array.
	// The budget is half a texture, so the page must draw about 120 frames before every image is on
	// the GPU. CI's software GPU drew them at about half a second each and published no result
	// within 60 seconds in any thread mode, its trail still counting frames down to the last few
	// images. The limit therefore allows about twice what CI's slowest mode needs. The test's worst
	// case, a page that stalls in every mode, grows to 11 minutes of a shard.
	{
		name: 'texture-arrays',
		page: 'tests/pages/texture-arrays.html',
		size: [400, 240],
		modes: ALL_MODES,
		expect: { withinBudget: true, memoryCounted: true },
		timeoutSeconds: 120,
	},
	// A screen that follows a 1024 x 1024 OffscreenCanvas in the sketch and refreshes a 256 x 256
	// rectangle of it at most 30 times a second. A refresh uploads only the rectangle, so every
	// measured frame keeps within the preset's upload budget, and the screen shows the canvas
	// upright: each corner has its own color.
	{
		name: 'canvas-texture',
		page: 'tests/pages/canvas-texture.html',
		size: [400, 240],
		modes: ALL_MODES,
		expect: { withinBudget: true, partial: true, rateKept: true, refreshed: true },
		timeoutSeconds: 120,
	},
	// Two 512 x 512 textures and a small one past a texture memory budget of 1 MiB in a live engine.
	// The large ones drop their largest mip level, so each quarter draws one flat color where the
	// full texture holds a checker. Then the levels load again from the file once room returns, and
	// a compressed texture from a KTX2 file drops a level by loading the file again.
	{
		name: 'texture-budget',
		page: 'tests/pages/texture-budget.html',
		size: [400, 240],
		modes: ALL_MODES,
		expect: {
			withinBudget: true,
			largestDropped: true,
			smallKept: true,
			restored: true,
			mostDropped: true,
			compressedDropped: true,
		},
	},
	// A small static scene: lit and unlit meshes, a hierarchy and an instance batch.
	{ name: 'scene', sketch: 'tests/pages/sketches/boxes-sketch.ts', hold: 0, modes: ALL_MODES },
	// A water sheet whose custom material reads the copy of the opaque scene's depth: shallow
	// edges stay pale, deep water darkens, and foam shows where a box nearly touches the sheet.
	// Both GPU paths and every thread mode must bind the copy the same way.
	{
		name: 'scene-depth',
		page: 'tests/pages/scene-depth.html',
		size: [320, 180],
		hold: 0,
		tiers: ['webgpu', 'webgl2'],
		modes: ALL_MODES,
	},
	// The materials recipe's own page with the render scale fixed at 0.75, the floor at High. The
	// recipe builds its place from the pixel and reads the scene's depth there, so it shows the same
	// wrong-place fault when the engine maps the place through the depth copy's size.
	{
		name: 'scene-depth-render-scale',
		page: 'tests/pages/scene-depth.html',
		size: [320, 180],
		hold: 0,
		tiers: ['webgpu', 'webgl2'],
		switches: ['renderScale=0.75'],
	},
	// A beach and a pond whose water meets a bed that rises to the surface, an island and two stones.
	// The surface function reads the copy of the opaque scene's depth and fades the water over a band
	// at the end of its gap to the geometry behind it, so each shoreline is soft rather than a hard
	// polygon edge. Without the copy the water draws its deep color with no foam line. Every GPU tier
	// must bind the copy the same way.
	{
		name: 'water-shores',
		sketch: 'tests/pages/sketches/water-shores-sketch.ts',
		hold: 0,
		modes: ALL_MODES,
	},
	// The same shoreline, with the water's own textures beside the depth: a sheet of ripple rings and
	// a field of foam flecks. A material that reads the copy of the opaque scene's depth takes a maps'
	// group with one slot fewer, so both the copy and the textures fit the fragment stage. Every GPU
	// tier must bind all three groups, so a tier that drops one shows a different shore.
	// The same shore, with the water add-on's bounds view on: the view draws each body's outline and
	// its shore width over the water it describes. The view is a debug view that the add-on adds, and
	// nothing but a unit test has ever turned it on, so this picture is the only thing that draws it.
	// The boxes are the picture: the test keeps references of its own, because its image is the
	// shore's with the bodies' bounds drawn over it.
	{
		name: 'water-bounds',
		sketch: 'tests/pages/sketches/water-stats-sketch.ts',
		hold: 0,
		switches: ['view=water-bounds'],
		modes: ALL_MODES,
	},
	// Rain on a lake, seen low across the water: each drop rings the surface where it lands, and the
	// rings bend the mirror of the sky, a pale post and a dark stone. The add-on's surface draws the
	// rings only while rain falls, so this is the one picture that draws its rain, on every tier.
	{
		name: 'water-rain',
		sketch: 'tests/pages/sketches/water-rain-sketch.ts?rain',
		hold: 1,
		size: [480, 270],
	},
	// A lake and the open sea among dark hills, seen from just above the water. The waves bend the
	// mirror by more rows than the far water covers, so a lookup that passes the horizon finds the sky
	// past the shore and draws it as a pale band along the water's edge. Every tier must keep it dark.
	...['', '?sea'].map(
		(search): ImageTest => ({
			name: search === '' ? 'water-edge' : 'water-edge-sea',
			sketch: `tests/pages/sketches/water-edge-sketch.ts${search}`,
			hold: 0,
		}),
	),
	// Thin foam round a ball. Close up, a correct picture shows lace with clear water in its holes, and
	// from further off an even, faint white in its place.
	{
		name: 'water-foam-lace',
		sketch: 'tests/pages/sketches/water-options-sketch.ts?view=lace',
		hold: 1,
	},
	{
		name: 'water-foam-thin',
		sketch: 'tests/pages/sketches/water-options-sketch.ts?view=thin',
		hold: 1,
	},
	// Three balls whose foam has three strengths: scattered flecks, broken foam and a full ring.
	{
		name: 'water-foam-strength',
		sketch: 'tests/pages/sketches/water-options-sketch.ts?view=strength',
		hold: 1,
	},
	// A box of local mist over a lit floor in the volumetric fog, which dims the bright wall behind it
	// and hides behind the one in front. Its noise moves with the box. Without slices, as on the Low
	// preset, the box draws nothing.
	...(
		[
			['local-fog-off', '?volumes=off'],
			['local-fog-mist', ''],
			['local-fog-tint', '?tint'],
			['local-fog-wall-front', '?wall=front'],
			['local-fog-wall-behind', '?wall=behind'],
			// The same in fog of the scene's own, which must dim the wall once.
			['local-fog-in-fog', '?wall=behind&fog'],
			['local-fog-shadow', '?shadow=1'],
			['local-fog-soft', '?softness=6&slices=32'],
			['local-fog-noise', '?noise=1'],
			['local-fog-noise-moved', '?noise=1&shift=1'],
			['local-fog-no-slices', '?slices=0'],
		] as const
	).map(
		([name, query]): ImageTest => ({
			name,
			sketch: `tests/pages/sketches/local-fog-sketch.ts${query}`,
			hold: 0,
			size: [480, 270],
			...(name === 'local-fog-no-slices' && { reference: 'local-fog-off' }),
		}),
	),
	// A tiled stone wall and a sphere whose maps hex tiling turns in each cell, so the repeat hides:
	// off, on, at half strength and with smaller cells. A strength of 0 reads each map once, as off.
	...(
		[
			['hex-tiling', ''],
			['hex-tiling-off', '?hex=off'],
			['hex-tiling-zero', '?strength=0'],
			['hex-tiling-half', '?strength=0.5'],
			['hex-tiling-double', '?scale=2'],
			// One map alone, so a shader that turns only the color map fails.
			['hex-tiling-normal', '?maps=normal'],
			['hex-tiling-roughness', '?maps=roughness'],
			// The occlusion map's cracks are darkened, so the shade it gives direct light shows the turn.
			['hex-tiling-occlusion', '?maps=ao'],
			// One direction everywhere, which turns in each cell and back before the blend.
			['hex-tiling-anisotropy', '?maps=anisotropy'],
			// The materials whose height or light map is fixed to the mesh ignore the setting, and so
			// does a card that its color map's alpha cuts, whose holes match its shadow's.
			['hex-tiling-fixed-off', '?maps=fixed&hex=off'],
			['hex-tiling-fixed', '?maps=fixed'],
		] as const
	).map(
		([name, query]): ImageTest => ({
			name,
			sketch: `tests/pages/sketches/hex-tiling-sketch.ts${query}`,
			hold: 0,
			size: [320, 180],
			...(name === 'hex-tiling-zero' && { reference: 'hex-tiling-off' }),
			...(name === 'hex-tiling-fixed' && { reference: 'hex-tiling-fixed-off' }),
		}),
	),
	// The sea on a sloping beach: breakers stand up and break in the shallows, and the wash leaves a
	// wet film on the sand that dries. The second picture looks down at the band where the sea's own
	// mesh hands the shallow water to the finer surf mesh: a depth fight or a gap in their cover shows
	// the sand there.
	...(
		[
			['water-shore', ''],
			['water-shore-band', '&view=band'],
		] as const
	).map(([name, query]) => ({
		name,
		sketch: `tests/pages/sketches/water-shore-sketch.ts?shore=on&dry=12${query}`,
		hold: 2,
		size: [480, 270] as const,
	})),
	// A lake and a sea with a state grid that a small steady push feeds, whose ripples and foam lie
	// about the middle. A grid that nothing pushes draws the water without one.
	...(['lake', 'sea'] as const).flatMap((body): ImageTest[] => {
		const test = (state: string): ImageTest => ({
			name: `water-state-${body}-${state}`,
			sketch: `tests/pages/sketches/water-state-surface-sketch.ts?state=${state}${body === 'sea' ? '&ocean=1' : ''}`,
			hold: 1,
			size: [480, 270],
		});
		return [test('off'), { ...test('grid'), reference: `water-state-${body}-off` }, test('push')];
	}),
	// Far balls seen from just above the water, each with its own color in the water under it.
	{
		name: 'water-ball',
		sketch: 'tests/pages/sketches/water-options-sketch.ts?view=ball',
		hold: 1,
	},
	// The bed and the balls in the underside of the surface, and the same without the mirror, where the
	// surface over the water shows none of the light that lies on the bed.
	{
		name: 'water-mirror',
		sketch: 'tests/pages/sketches/water-options-sketch.ts?view=mirror',
		hold: 1,
	},
	{
		name: 'water-mirror-off',
		sketch: 'tests/pages/sketches/water-options-sketch.ts?view=mirror&plain',
		hold: 1,
	},
	// The mirror with the camera half in the water, and with the camera above the still level but under
	// the crest of a wave: the bed shows in both, and never one flat color.
	{
		name: 'water-mirror-line',
		sketch: 'tests/pages/sketches/water-options-sketch.ts?view=waterline',
		hold: 1,
	},
	// The same view from a camera on a turned boat that rises at 0.5 m/s, which must draw the same
	// picture. An effect that takes the boat's place of the frame before draws the waterline 32 rows
	// away, and one that takes the camera's place on the boat draws no water over the lens.
	{
		name: 'water-boat-line',
		sketch: 'tests/pages/sketches/water-options-sketch.ts?view=waterline&boat',
		hold: 1,
		reference: 'water-mirror-line',
	},
	{
		name: 'water-mirror-crest',
		sketch: 'tests/pages/sketches/water-options-sketch.ts?view=crest',
		hold: 4,
	},
	// Water that swallows red first over a bed that keeps its own light.
	{
		name: 'water-absorption',
		sketch: 'tests/pages/sketches/water-options-sketch.ts?view=absorption',
		hold: 1,
	},
	// A creek that falls 18 m off the edge of a cliff, drawn by the water add-on's waterfall: glassy
	// at the lip, then white ropes of streaks with ragged edges that thin into mist, with spray at the
	// lip, mist down the fall and a plume at its foot. The sheet's material moves its streaks from
	// the time alone, and the spray's systems start full, so the held frame shows the running fall.
	// Every tier must draw the sheet's material, its fade against the cliff, and the particles.
	{
		name: 'water-fall',
		sketch: 'tests/pages/sketches/waterfall-sketch.ts',
		hold: 2,
		size: [640, 360],
	},
	{
		name: 'depth-textures',
		sketch: 'tests/pages/sketches/depth-textures-sketch.ts',
		hold: 0,
		modes: ALL_MODES,
	},
	// A box that fixed steps move at 50 steps per second, and a camera that follows it from the late
	// update, held at 1.5 seconds: the box stays at the center, and every mode runs the same steps.
	{
		name: 'follow',
		sketch: 'tests/pages/sketches/follow-sketch.ts',
		hold: 1.5,
		modes: ALL_MODES,
	},
	// The sketch of the project that the command-line tool's tests run in, held at 1.5 seconds. The
	// shot command draws the project's own page, and its images must match these references.
	{ name: 'project', sketch: 'tests/fixtures/project/sketch.ts', hold: 1.5 },
	// The same scene on WebGL2 with each upload copied out of shared memory first.
	{
		name: 'scene-copied-uploads',
		sketch: 'tests/pages/sketches/boxes-sketch.ts',
		hold: 0,
		tiers: ['webgl2'],
		switches: ['uploads=copy'],
		reference: 'scene',
	},
	// The same scene at render scales of 1, 0.75 and 0.5. Each range reaches down to 0.5, so the
	// final pass scales the image up on every GPU path, even the 8-bit one, and hold mode draws at
	// the range's highest scale. At 1 each pixel shows its own texel, so the image is the scene's.
	{
		name: 'render-scale-100',
		sketch: 'tests/pages/sketches/boxes-sketch.ts?scale=1',
		hold: 0,
		reference: 'scene',
	},
	{ name: 'render-scale-75', sketch: 'tests/pages/sketches/boxes-sketch.ts?scale=0.75', hold: 0 },
	// The same at 0.75 with FXAA, which below render scale 1 smooths the edges as the first of the
	// two steps writes the render-size corner of the scene color (D-167). Its taps must stay
	// inside that corner: a tap past it reads the clear color, which leaves a fringe at the
	// image's last rows and columns.
	{
		name: 'render-scale-75-fxaa',
		sketch: 'tests/pages/sketches/boxes-sketch.ts?scale=0.75&edge',
		hold: 0,
		switches: ['antialias=fxaa'],
	},
	{
		name: 'render-scale-50',
		sketch: 'tests/pages/sketches/boxes-sketch.ts?scale=0.5',
		hold: 0,
		modes: ALL_MODES,
	},
	// The 8-bit path's final pass only copies the colors that it scales up, so it draws the HDR
	// path's image, apart from the edges that it resolves after the tone mapping.
	{
		name: 'render-scale-50-8-bit',
		sketch: 'tests/pages/sketches/boxes-sketch.ts?scale=0.5',
		hold: 0,
		tiers: ['webgpu', 'webgl2'],
		switches: ['hdr=off'],
		reference: 'render-scale-50',
		expect: { hdr: false },
		tolerance: EIGHT_BIT_TOLERANCE,
		deviceTolerance: EIGHT_BIT_TOLERANCE,
	},
	// The sharpening at the whole canvas's render scale: a wall of small boxes whose edges fill the
	// image, at the most that the value takes, on the HDR path and on the 8-bit path. Both paths
	// sharpen display color, in the second step of the two-step pass, which sharpening draws at the
	// whole scale. Each path keeps its own references: the sharpening widens the one-step difference
	// of the tones that the two paths resolve at an edge. The threshold is tighter than the default,
	// because the sharpening moves an edge by about 10 steps, which the default would not count: a
	// picture that lost it must fail.
	{
		name: 'sharpen',
		sketch: 'tests/pages/sketches/sharpen-sketch.ts?sharpen=1',
		hold: 0,
		tolerance: { threshold: 0.02, maxDiffRatio: 0.002 },
		// The sharpening widens a one-step difference at an edge to about 10 steps, so CI's software
		// GPU on another machine may count more pixels than the tight threshold allows. Its threshold
		// is tighter than the default for the same reason as the real GPU's: a picture that lost the
		// sharpening moves about 7 per cent of the image, and the default would not count it.
		swiftShaderTolerance: { threshold: 0.05, maxDiffRatio: 0.005 },
	},
	{
		name: 'sharpen-8-bit',
		sketch: 'tests/pages/sketches/sharpen-sketch.ts?sharpen=1',
		hold: 0,
		tiers: ['webgpu', 'webgl2'],
		switches: ['hdr=off'],
		expect: { hdr: false },
		tolerance: { threshold: 0.02, maxDiffRatio: 0.002 },
		swiftShaderTolerance: { threshold: 0.05, maxDiffRatio: 0.005 },
	},
	...toneMappingTests(),
	// One bright unlit color on two panels, the left with toneMapped: false. The 8-bit path applies
	// the output transform in each material's shader. The HDR path's final pass reads the mask of the
	// surfaces that keep their display color and skips the curve for those pixels. So each path keeps
	// that panel's color as the display shows it and tone maps the other: the panels differ. The spec
	// reads the panels on every tier and checks each path's promise.
	{ name: 'tone-mapped', sketch: TONE_MAPPED_SKETCH, hold: 0 },
	// The same scene forced onto the 8-bit path on both backends. Compatibility mode covers the
	// WebGPU build of the material shaders, and WebGL2 uses the build that naga writes instead, so
	// each must keep the flagged panel's color.
	{
		name: 'tone-mapped-8-bit',
		sketch: TONE_MAPPED_SKETCH,
		hold: 0,
		tiers: ['webgpu', 'webgl2'],
		switches: ['hdr=off'],
		expect: { hdr: false },
	},
	...antialiasTests(),
	...presetModeTests(),
	// The edges scene in a live engine with the still-camera accumulation on, captured once the
	// view has blended its frames and rests (tests/pages/still.ts). Its edges come out smoother
	// than any single frame's.
	{
		name: 'still',
		page: 'tests/pages/still.html',
		size: [320, 180],
		// The page waits for the view to rest, which takes tens of seconds on a slow software GPU.
		// ?target-fps=1 keeps the frame-budget governor from lowering the render scale meanwhile: a
		// lower scale resets the accumulation and draws the converged picture upscaled, so its
		// edges no longer match the reference. It also keeps the preset at the references' one.
		// The page draws no anti-aliasing of its own, since the blended frames smooth the edges, and
		// the switch keeps the references' mode from taking its place.
		switches: ['still-camera=on', 'image', 'target-fps=1', 'aa=none'],
		expect: { rested: true },
		timeoutSeconds: 120,
	},
	...bloomTests(),
	...dofTests(),
	...motionBlurTests(),
	...exposureTests(),
	...localExposureTests(),
	...fogVolumeTests(),
	...effectsTests(),
	...lensKitTests(),
	...hdrLimitTests(),
	...realUnitsTests(),
	...aoTests(),
	...protoAoTests(),
	...outlineTests(),
	...minimapTests(),
	...reflectionTests(),
	...skyLayerScenePassTests(),
	...ssrTests(),
	...probeTests(),
	...fullscreenTests(),
	...occlusionTests(),
	...gradingTests(),
	...darkToneTests(),
	// The bright scene without a background on a transparent canvas, which keeps premultiplied
	// alpha: the output spec checks the alpha of the captured pixels.
	{
		name: 'transparent',
		sketch: `${BRIGHT_SKETCH}?background=none`,
		hold: 0,
		switches: ['transparent'],
	},
	// Object calls: turns about an object's own axes, a move along them, a hand moved under a turned
	// and scaled arm with keepWorld, which then swings with the arm, and bounds that culling tests:
	// one box that its bounds hide, and one that is never culled.
	{ name: 'objects', sketch: 'tests/pages/sketches/objects-sketch.ts', hold: 1 },
	// The room scene: a room whose walls hide most of a field of detailed spheres, but for a few
	// seen through a doorway. Drawn without occlusion culling, as the references of its culled
	// copies, with MSAA and with FXAA, whose depth has one sample.
	{
		name: 'room',
		sketch: ROOM_SKETCH,
		hold: 0,
		size: [ROOM_IMAGE.width, ROOM_IMAGE.height],
		switches: ['occlusion=off'],
	},
	{
		name: 'room-fxaa',
		sketch: ROOM_SKETCH,
		hold: 0,
		size: [ROOM_IMAGE.width, ROOM_IMAGE.height],
		switches: ['occlusion=off', 'antialias=fxaa'],
	},
	// A scene that spans grid cells, with a turned tree and a camera on a turned rig.
	{
		name: 'cells',
		sketch: 'tests/pages/sketches/cells-sketch.ts',
		hold: 1,
		switches: [HDR_SCENE_COLOR],
	},
	// The same scene 100 km out, away from a cell's center, and about 1,000 km out at the center of a
	// cell, 977 cells of 1,024 m along x. Each must draw the scene's image. 100 km out, the tree's
	// children and the camera round below a hundredth of a millimeter, which changes a pixel or so;
	// at a cell's center the engine computes the same numbers as at the origin. With threshold 0,
	// any change of color counts, except on anti-aliased edges. With world matrices relative to the
	// origin instead of to cells, 60 such pixels change 100 km out and 124 at 1,000 km, while the
	// default tolerance would count at most one of them.
	{
		name: 'cells-100km',
		sketch: 'tests/pages/sketches/cells-sketch.ts?x=100000',
		hold: 1,
		reference: 'cells',
		switches: [HDR_SCENE_COLOR],
		tolerance: { threshold: 0, maxDiffRatio: 0.0003 },
	},
	{
		name: 'cells-1000km',
		sketch: `tests/pages/sketches/cells-sketch.ts?x=${977 * 1024}`,
		hold: 1,
		reference: 'cells',
		switches: [HDR_SCENE_COLOR],
		tolerance: FAR_OUT_TOLERANCE,
	},
	// The same scene at the Earth's radius, 0.3 m past a whole meter, in large-world mode: root
	// positions keep 64-bit precision through the setters, and each batch's rows sit around its
	// origin. 32-bit positions there move in steps of 0.5 m. The scene's own sums stay off any
	// cell's center, as 100 km out, and keep the same tolerance.
	{
		name: 'cells-6378km',
		sketch: 'tests/pages/sketches/cells-sketch.ts?x=6378137.3&origin',
		hold: 1,
		reference: 'cells',
		switches: ['largeWorld', HDR_SCENE_COLOR],
		tolerance: { threshold: 0, maxDiffRatio: 0.0003 },
	},
	// Debug drawing: every shape of ctx.debug over a small scene, the axes of a spinning box and the
	// frustum of a second camera. The single-threaded mode runs the sketch on the page, which draws
	// the same lines. The S24+'s GPU puts some lines one pixel off, in 1.6% of the pixels, so it
	// keeps its own references, which the S24 shares and the test 1,000 km out compares with too.
	// Other GPUs, such as the Galaxy Tab A9 Plus's Adreno 619, put single pixels along the edges of
	// slanted lines a pixel off too. This frame of thin lines has a larger share of such pixels than
	// a scene has, so other devices get a wider tolerance here. SwiftShader on a Mac and on CI's
	// runners rounds one gray pixel a step apart, so one pixel of its frame may differ. The real GPU
	// must match exactly.
	{
		name: 'debug',
		sketch: 'tests/pages/sketches/debug-sketch.ts',
		hold: 1,
		size: [400, 225],
		modes: ['pipelined', 'single-threaded'],
		switches: [HDR_SCENE_COLOR],
		tolerance: { threshold: 0, maxDiffRatio: 0 },
		swiftShaderTolerance: { maxDiffRatio: 1 / (400 * 225) },
		deviceTolerance: LINE_EDGE_TOLERANCE,
		devices: ['sm-s926b', 'sm-s921b'],
	},
	// The same scene about 1,000 km out, at the center of a cell: the lines keep 64-bit positions,
	// which the engine draws relative to the camera, so the frame must match. In 32-bit floats from
	// the origin, the lines would move in steps of 6 cm there.
	{
		name: 'debug-1000km',
		sketch: `tests/pages/sketches/debug-sketch.ts?x=${977 * 1024}`,
		hold: 1,
		size: [400, 225],
		reference: 'debug',
		switches: [HDR_SCENE_COLOR],
		tolerance: FAR_OUT_TOLERANCE,
		deviceTolerance: LINE_EDGE_TOLERANCE,
	},
	// Each debug view of a scene with lit, unlit, see-through and instanced objects, on every tier.
	...(['normals', 'depth', 'overdraw', 'wireframe', 'shadows'] as const).map(
		(view): ImageTest => ({
			name: `debug-view-${view}`,
			sketch: `tests/pages/sketches/debug-view-sketch.ts?view=${view}`,
			hold: 0,
		}),
	),
	// The shadows view of a sun of angular size under still clouds: its shadow edges soften with the
	// gap to the caster, and the clouds' shade shows. The joined soft edges read tables that the
	// view's own shader does not name, and a refused join would keep hard edges with only a warning.
	// Compatibility mode runs Medium, whose clouds draw as sheets and whose shadow map takes them as
	// sheets (D-513, D-468); its layer's size keeps cloud patches over this small floor there too.
	{
		name: 'debug-view-shadows-soft',
		sketch: 'tests/pages/sketches/debug-view-sketch.ts?view=shadows&soft',
		hold: 0,
	},
	// A small scene of lit, unlit and blended objects and an instance batch, drawn with each object's
	// own materials and with one material over every mesh and batch row of the main pass: the
	// override shades the unlit sphere, makes the blended box opaque and keeps the batch's rows.
	{
		name: 'override-material-off',
		sketch: 'tests/pages/sketches/override-material-sketch.ts',
		hold: 0,
	},
	{
		name: 'override-material',
		sketch: 'tests/pages/sketches/override-material-sketch.ts?override=1',
		hold: 0,
	},
	// The motion debug view (D-140) of a scene where most things move: a drifting camera, a sliding
	// box, a spinning box, a dynamic batch, grass that a custom material sways, a skinned tube, a
	// morphed sphere and a masked pane. The motion spec checks exact cases pixel by pixel.
	{
		name: 'motion-vectors',
		sketch: 'tests/pages/sketches/motion-vectors-sketch.ts',
		hold: MOTION_HOLD,
	},
	// Objects, a parent and its child, and instance batches on three layers, some of them moved to
	// other layers after they were created, and a camera that draws two of the layers. A child keeps
	// its own layers, so the child of a parent that the camera leaves out still draws.
	{ name: 'layers', sketch: 'tests/pages/sketches/layers-sketch.ts', hold: 0.1 },
	// The main directional light's shadows with 1 to 4 cascades, near the camera and far from it:
	// casters that receive shadows, a receiver that casts none, a caster that receives none, and an
	// unlit box in a shadow. Both GPU paths draw the same shadows, so every tier must draw the
	// WebGPU image. WebGL2 takes the 8-bit path, which averages antialiased edges after the tone
	// mapping, so about 0.16% of the pixels differ, all at edges, on a Mac and with SwiftShader.
	// A shadow drawn wrong changes several percent. The parity test compares the three cascades with
	// three.js.
	...[3, 1, 2, 4].map((cascades) => ({
		name: cascades === 3 ? 'shadows' : `shadows-cascades-${cascades}`,
		sketch: `tests/pages/sketches/shadows-sketch.ts?cascades=${cascades}`,
		hold: 0,
		size: [SHADOW_IMAGE.width, SHADOW_IMAGE.height] as const,
		sameOnEveryTier: true,
		tolerance: { maxDiffRatio: 0.005 },
	})),
	// The same scene with the 5 x 5 shadow filter of the High and Ultra presets, whose edges are
	// softer than the 3 x 3 filter's.
	{
		name: 'shadows-filter-5',
		sketch: 'tests/pages/sketches/shadows-sketch.ts?filter=5',
		hold: 0,
		size: [480, 270],
		sameOnEveryTier: true,
		tolerance: { maxDiffRatio: 0.005 },
	},
	// Tinted shadows: panes of glass, cloth and other kinds of casters each color the shadow that
	// they cast, and an opaque and a black one cast a gray shadow. The lamps' spot light and the soft
	// sun blur the edges, clouds shade the tinted light as the floor around it, and the far view
	// takes the shadows from a far cascade and from the hero's tile. The lamps scene casts shadows
	// from a point light too, which the presets below High leave off; the switch turns it on so
	// that compatibility mode, which runs Medium, draws the picture that the others do (its eight
	// tiles hold one point light).
	//
	// On SwiftShader the soft sun's edge and the soft lamps are drawn at Medium without MSAA, at a
	// quarter of the pixels, and with the lighting kinds that draw nothing there left out of their
	// shaders: the leave-out stops the preset's contact shadows, which draw nothing here because
	// the casters write no depth, beside area lights, probes, the environment light, screen
	// reflections and the shadow catcher; the lamps scene keeps local lights. CI's Linux
	// SwiftShader lost its WebGL2 context on both scenes at High with MSAA (run 53030001239), at
	// Medium without MSAA (run 53062631453) and with fewer caster templates (run 53079092639),
	// each time while it worked on the frame. Medium keeps the 16 taps of each soft edge, the
	// point light's tiles, the tint and the clouds, draws FXAA as the presets below Ultra do
	// (D-556), and takes 512-texel tiles (D-587).
	...(
		[
			['colored-shadows', ''],
			['colored-shadows-low', '', 'preset=low'],
			['colored-shadows-lamps', '?light=lamps', 'pointLightShadows'],
			['colored-shadows-soft', '?soft'],
			['colored-shadows-far', '?far'],
		] as const
	).map(
		([name, query, ...switches]): ImageTest => ({
			name,
			sketch: `tests/pages/sketches/colored-shadow-casters-sketch.ts${query}`,
			switches,
			...(name === 'colored-shadows-soft' || name === 'colored-shadows-lamps'
				? {
						swiftShaderSwitches: [
							'preset=medium',
							'antialias=preset',
							'size=240x135',
							name === 'colored-shadows-soft'
								? 'leave-out=area_lights,local_lights,environment,probes,screen_light,screen_reflections,shadow_catcher'
								: 'leave-out=area_lights,environment,probes,screen_light,screen_reflections,shadow_catcher',
						],
					}
				: {}),
			hold: 0,
			size: [480, 270],
			sameOnEveryTier: true,
			tolerance: { maxDiffRatio: 0.005 },
			timeoutSeconds: 60,
		}),
	),
	// The still shadow scene, whose wall throws one long shadow edge across the seam between the
	// first two cascades. Over the band at the first cascade's far end, its shadow blends into the
	// second cascade's, so the edge shows no line where they meet.
	{
		name: 'shadows-seam',
		sketch: 'tests/pages/sketches/shadow-scene-sketch.ts',
		hold: 0,
		size: [480, 270],
		sameOnEveryTier: true,
		tolerance: { maxDiffRatio: 0.005 },
	},
	// The same scene with the sun's shadow thinned, at each of the three values of its intensity:
	// none, half and all of it. The shadows lighten toward no shadow as the value falls, and the
	// lit surfaces around them do not change. All of it is the default, so that picture borrows the
	// still scene's reference.
	...(
		[
			['none', 0, undefined],
			['half', 0.5, undefined],
			['full', 1, 'shadows-seam'],
		] as const
	).map(
		([name, intensity, reference]): ImageTest => ({
			name: `shadows-intensity-${name}`,
			sketch: `tests/pages/sketches/shadow-scene-sketch.ts?intensity=${intensity}`,
			hold: 0,
			size: [480, 270],
			sameOnEveryTier: true,
			tolerance: { maxDiffRatio: 0.005 },
			...(reference && { reference }),
		}),
	),
	// Car-sized boxes standing on a street, in the last cascade from above, and from a low angle in
	// the first cascade and in the last. Each box's shadow must meet its base with no lit line
	// between them. The bounce light draws on WebGPU and WebGL2 but not on compatibility mode's
	// 8-bit path at Medium (D-284), so every tier keeps a picture of its own.
	...['', 'near', 'far'].map(
		(view): ImageTest => ({
			name: view === '' ? 'shadows-contact' : `shadows-contact-${view}`,
			sketch: `tests/pages/sketches/shadow-contact-sketch.ts${view === '' ? '' : `?view=${view}`}`,
			hold: 0,
			size: [480, 270],
			tolerance: { maxDiffRatio: 0.005 },
		}),
	),
	// Contact shadows: pebbles, a thin pole, a crate and an upright tyre under a low sun, with a
	// coarse shadow map. The march runs in the step after the depth copy alone, in ambient
	// occlusion's last step with it on, and with 4 steps. Off, the cascades draw alone.
	...(
		[
			['contact-shadows', ''],
			['contact-shadows-ao', '?ao'],
			['contact-shadows-steps-4', '?steps=4'],
			['contact-shadows-off', '?off'],
		] as const
	).map(
		([name, query]): ImageTest => ({
			name,
			sketch: `tests/pages/sketches/contact-shadows-sketch.ts${query}`,
			hold: 0,
			size: [480, 270],
			sameOnEveryTier: true,
			tolerance: { maxDiffRatio: 0.005 },
		}),
	),
	// The same scene with contact shadows on, and every material leaving them out: it must match
	// the frame with contact shadows off.
	{
		name: 'contact-shadows-opted-out',
		sketch: 'tests/pages/sketches/contact-shadows-sketch.ts?opted-out',
		reference: 'contact-shadows-off',
		hold: 0,
		size: [480, 270],
		tolerance: { maxDiffRatio: 0.005 },
	},
	...capsuleShadowTests(),
	// A shadow-catcher plane: it shows the main directional light's shadow in its color, and draws
	// nothing where the light reaches it, so the background shows through. The shadow edges take the
	// tolerance of the other shadow tests. The parity test compares it with three.js's ShadowMaterial.
	{
		name: 'shadow-catcher',
		sketch: 'tests/pages/sketches/shadow-catcher-sketch.ts',
		hold: 0,
		size: [SHADOW_CATCHER_IMAGE.width, SHADOW_CATCHER_IMAGE.height] as const,
		tolerance: { maxDiffRatio: 0.005 },
	},
	// The same scene with custom materials on the ground and the red boxes, whose surface function
	// keeps the standard look: they cast and receive shadows as the standard material does, so the
	// references are copies of the shadows test's, with its tolerance for WebGL2's edges.
	{
		name: 'shadows-custom',
		sketch: 'tests/pages/sketches/shadows-sketch.ts?custom',
		hold: 0,
		size: [SHADOW_IMAGE.width, SHADOW_IMAGE.height],
		sameOnEveryTier: true,
		samePicture: 'shadows',
		tolerance: { maxDiffRatio: 0.005 },
	},
	// The same scene with the kept maps of still casters, which the lower presets leave off, and with
	// every second object dynamic: each cascade copies the depth of the still objects and draws the
	// dynamic ones over it. The shadows must look as they do without the maps, so the test borrows
	// the shadows test's reference. The kept maps make each cascade's texels a thirty-second part
	// larger, which moves the shadows' soft edges by a part of a pixel.
	{
		name: 'shadows-kept-still',
		sketch: 'tests/pages/sketches/shadows-sketch.ts?still',
		hold: 0,
		size: [SHADOW_IMAGE.width, SHADOW_IMAGE.height],
		sameOnEveryTier: true,
		reference: 'shadows',
		tolerance: { maxDiffRatio: 0.01 },
	},
	// The same scene with every object a row of an instance batch, static or dynamic: batch rows cast
	// and receive shadows as objects do, so they borrow the shadows test's references.
	...['', 'dynamic'].map(
		(kind): ImageTest => ({
			name: kind === '' ? 'shadows-batches' : `shadows-batches-${kind}`,
			sketch: `tests/pages/sketches/shadows-sketch.ts?batches=${kind}`,
			hold: 0,
			size: [SHADOW_IMAGE.width, SHADOW_IMAGE.height],
			sameOnEveryTier: true,
			tolerance: { maxDiffRatio: 0.005 },
			reference: 'shadows',
		}),
	),
	// Spot light shadows: two spot lights, each with a tile of the shadow atlas, over casters that
	// receive shadows, a receiver that casts none, a caster that receives none, and an unlit box.
	// The tile size is fixed, as the presets of the GPU tiers differ. Both GPU paths draw the same
	// shadows; WebGL2's 8-bit path differs at edges, as in the shadows test.
	{
		name: 'spot-shadows',
		sketch: 'tests/pages/sketches/spot-shadows-sketch.ts',
		hold: 0,
		size: [480, 270],
		switches: ['shadowTileSize=1024'],
		sameOnEveryTier: true,
		tolerance: { maxDiffRatio: 0.005 },
	},
	// The same scene with the objects on the ground as rows of instance batches: rows cast into and
	// receive the lights' tiles as objects do, so they borrow the spot shadows test's references.
	{
		name: 'spot-shadows-batches',
		sketch: 'tests/pages/sketches/spot-shadows-sketch.ts?batches',
		hold: 0,
		size: [480, 270],
		switches: ['shadowTileSize=1024'],
		sameOnEveryTier: true,
		tolerance: { maxDiffRatio: 0.005 },
		reference: 'spot-shadows',
	},
	// The same scene with the two spot lights' shadows thinned at each of their intensity values:
	// none, half and all of it. The tile each light casts into carries the value beside its tile
	// count, so these pictures are the test that a point or spot light reads its shadow strength
	// where the shader expects it. All of it is the default, so that picture borrows the spot
	// shadows test's reference.
	...(
		[
			['none', 0, undefined],
			['half', 0.5, undefined],
			['full', 1, 'spot-shadows'],
		] as const
	).map(
		([name, intensity, reference]): ImageTest => ({
			name: `spot-shadows-intensity-${name}`,
			sketch: `tests/pages/sketches/spot-shadows-sketch.ts?intensity=${intensity}`,
			hold: 0,
			size: [480, 270],
			switches: ['shadowTileSize=1024'],
			sameOnEveryTier: true,
			tolerance: { maxDiffRatio: 0.005 },
			...(reference && { reference }),
		}),
	),
	// Point light shadows: one point light among casters on every side, whose shadows fall across
	// the six tiles of its cube onto the ground and a wall. The switch turns point light shadows
	// on, as compatibility mode's presets, which stop at Medium, leave them off.
	{
		name: 'point-shadows',
		sketch: 'tests/pages/sketches/point-shadows-sketch.ts',
		hold: 0,
		size: [480, 270],
		switches: ['shadowTileSize=1024', 'pointLightShadows'],
		sameOnEveryTier: true,
		tolerance: { maxDiffRatio: 0.005 },
	},
	// The same scene with the 5 x 5 filter, whose reads reach 3 texels past each point. Each tile
	// keeps that reach inside its edges, so no seam shows where two faces' shadows meet.
	{
		name: 'point-shadows-wide',
		sketch: 'tests/pages/sketches/point-shadows-sketch.ts?wide',
		hold: 0,
		size: [480, 270],
		switches: ['shadowTileSize=1024', 'pointLightShadows'],
		sameOnEveryTier: true,
		tolerance: { maxDiffRatio: 0.005 },
	},
	// Two unseen plates over a floor under a spot or point light with an angular size: the low plate's
	// shadow has a sharp edge and the high plate's a wide one.
	...(['spot', 'point'] as const).map(
		(lamp): ImageTest => ({
			name: `lamp-soft-${lamp}`,
			sketch: `tests/pages/sketches/lamp-soft-sketch.ts?lamp=${lamp}`,
			hold: 0,
			size: [480, 270],
			switches: ['shadowTileSize=1024', 'pointLightShadows'],
		}),
	),
	// A wall lit from its side by a light with soft edges. The wall is the only caster, so it must look
	// the same whether it casts or not: a search without the receiver's plane finds the wall itself.
	{
		name: 'lamp-soft-wall-off',
		sketch: 'tests/pages/sketches/lamp-soft-receiver-sketch.ts?case=wall&cast=off',
		hold: 0,
		size: [480, 270],
		switches: ['shadowTileSize=1024'],
	},
	{
		name: 'lamp-soft-wall',
		sketch: 'tests/pages/sketches/lamp-soft-receiver-sketch.ts?case=wall',
		hold: 0,
		size: [480, 270],
		switches: ['shadowTileSize=1024'],
		tolerance: LAMP_WALL_TOLERANCE,
		reference: 'lamp-soft-wall-off',
	},
	// WebGL2's `standard` depth mode, which no other path has, holds depths the other way round, so
	// it draws no shadows and keeps the wall lit.
	{
		name: 'lamp-soft-wall-standard',
		sketch: 'tests/pages/sketches/lamp-soft-receiver-sketch.ts?case=wall',
		hold: 0,
		size: [480, 270],
		tiers: ['webgl2'],
		switches: ['shadowTileSize=1024', 'depth=standard'],
		tolerance: LAMP_WALL_TOLERANCE,
		reference: 'lamp-soft-wall-off',
	},
	// A post about four texels across in the light's tile. A search whose taps miss it would find no
	// caster and leave the ground under it fully lit.
	{
		name: 'lamp-soft-post',
		sketch: 'tests/pages/sketches/lamp-soft-receiver-sketch.ts?case=post',
		hold: 0,
		size: [480, 270],
		switches: ['shadowTileSize=1024'],
	},
	// Coarse smooth-shaded rings 2 cm from shadowed point lights: one lit through from behind, one
	// lit from the front. The side that a light shines through is what the light's shadow holds, and
	// must not shadow itself face by face. The coarse-shadows spec measures it against the scene
	// without shadows. The two lights take 12 tiles, which the switch gives every tier.
	{
		name: 'coarse-shadows',
		sketch: 'tests/pages/sketches/coarse-shadows-sketch.ts',
		hold: 0,
		size: [640, 360],
		switches: ['shadowTiles=12', 'shadowTileSize=1024', 'pointLightShadows'],
	},
	// Sun shadows whose edges soften with the distance to the caster. The first scene holds posts,
	// slabs and leaves at rising heights, whose edges must widen and stay free of specks. The second
	// draws one shadow across every kind of material, whose shaders each join the soft edges in turn,
	// so a kind that misses them breaks the shadow at its seam. The third is terrain under a low sun,
	// where neither stripes nor sunlit triangles may show in the shade.
	{
		name: 'soft-shadows',
		sketch: 'tests/pages/sketches/soft-shadows-sketch.ts?angle=0.02',
		hold: 0,
		size: [640, 360],
	},
	{
		name: 'soft-shadow-materials',
		sketch: 'tests/pages/sketches/soft-shadow-materials-sketch.ts',
		hold: 0,
		size: [640, 360],
	},
	{
		name: 'low-sun',
		sketch: 'tests/pages/sketches/low-sun-sketch.ts?sun=8&angle=0.0093',
		hold: 0,
		size: [640, 360],
	},
	// The shadows of the sky's clouds: of a layer that the sky marches, of one that it draws as a
	// plane, of the five flat keys' clouds, and of layers that a scene names under a plain color.
	...(
		[
			['layers', 32],
			['layers', 0],
			['flat', 0],
			['own', 0],
		] as const
	).map(
		([mode, steps]): ImageTest => ({
			name: mode === 'layers' && steps === 0 ? 'cloud-shadows-planes' : `cloud-shadows-${mode}`,
			sketch: `tests/pages/sketches/cloud-shadows-sketch.ts?mode=${mode}`,
			hold: 0,
			switches: [`cloudSteps=${steps}`],
			size: [640, 360],
			// The 32-step layer is slow on SwiftShader, so a setting of 4 marches the fewest steps
			// that the layers take, which must still find every cloud beside the ground. The other
			// modes finish within 180 s.
			...(steps === 32 && { swiftShaderSwitches: ['cloudSteps=4'] }),
			timeoutSeconds: steps === 32 ? 240 : 180,
		}),
	),
	// The same land under a layer of full cover, lit by the sky's own light, which holds what the clouds
	// scatter down: the wall casts a faint shadow there, the posts hardly any, and no bright spot
	// shows a gap in the clouds.
	{
		name: 'cloud-shadows-overcast',
		sketch: 'tests/pages/sketches/cloud-shadows-sketch.ts?mode=layers&overcast',
		hold: 1,
		switches: ['cloudSteps=0'],
		size: [640, 360],
		timeoutSeconds: 180,
	},
	// The same layer under a sun 5 degrees high: no wall or post casts a clear shadow, and none of the
	// sun's beam reaches the ground.
	{
		name: 'cloud-shadows-overcast-low-sun',
		sketch: 'tests/pages/sketches/cloud-shadows-sketch.ts?mode=layers&overcast&sun=5',
		hold: 1,
		switches: ['cloudSteps=0'],
		size: [640, 360],
		timeoutSeconds: 180,
	},
	// The same land in volumetric fog, whose sunlight the cloud shadow map dims at each cell, so the
	// clouds cast rays and shade patches through the haze.
	{
		name: 'cloud-shadows-fog',
		sketch: 'tests/pages/sketches/cloud-shadows-sketch.ts?mode=layers&fog=0.012',
		hold: 1,
		switches: ['cloudSteps=0'],
		size: [640, 360],
		timeoutSeconds: 180,
	},
	// The skinned characters' own shadows, with soft edges.
	{
		name: 'skinning-soft-shadows',
		sketch: 'tests/pages/sketches/skinning-sketch.ts?shadows&soft',
		hold: SKINNING_HOLD,
		size: [SKINNING_IMAGE.width, SKINNING_IMAGE.height],
	},
	// Skinning: three characters skinned to chains of joints, each in another pose of one clip. The
	// parity test compares the image with three.js's SkinnedMesh. Every tier skins them in the
	// vertex shader of each pass. ?shadows stands them on a ground under a sun whose shadows must
	// follow each pose. Every tier draws the same image.
	...(['', 'shadows'] as const).map(
		(variant): ImageTest => ({
			name: variant ? `skinning-${variant}` : 'skinning',
			sketch: `tests/pages/sketches/skinning-sketch.ts${variant ? `?${variant}` : ''}`,
			hold: SKINNING_HOLD,
			size: [SKINNING_IMAGE.width, SKINNING_IMAGE.height],
			sameOnEveryTier: true,
		}),
	),
	// The characters with a custom material that samples a texture. WebGPU has no skinned builds of
	// custom materials, so its skinning pass skins them, and WebGL2 skins them in the vertex shader
	// of the material's own skinned builds.
	{
		name: 'skinning-custom-textures',
		sketch: 'tests/pages/sketches/skinning-sketch.ts?textured',
		hold: SKINNING_HOLD,
		size: [SKINNING_IMAGE.width, SKINNING_IMAGE.height],
		sameOnEveryTier: true,
	},
	// The characters with a full shader that shows their world normals. The skinning pass moves their
	// vertices on WebGPU, and the instance's matrix holds each vertex's skin on WebGL2. Edges in
	// compatibility mode differ from WebGPU's in a little more than the default share of the pixels.
	{
		name: 'skinning-full-shader',
		sketch: 'tests/pages/sketches/skinning-sketch.ts?full&shadows',
		hold: SKINNING_HOLD,
		size: [SKINNING_IMAGE.width, SKINNING_IMAGE.height],
		sameOnEveryTier: true,
		tolerance: { maxDiffRatio: 0.002 },
	},
	// The characters with joints turned on top of the clip: rotations set and added, and look-ats
	// of chains at full and half weight, which the job workers apply before the skinning matrices.
	{
		name: 'skinning-joints',
		sketch: 'tests/pages/sketches/skinning-sketch.ts?joints',
		hold: SKINNING_HOLD,
		size: [SKINNING_IMAGE.width, SKINNING_IMAGE.height],
		sameOnEveryTier: true,
	},
	// The characters with tangents and a normal map of grooves, which light alike only when every
	// way to skin turns the tangents alike: the vertex shaders turn them in floats, and the
	// skinning pass stores them in 8 bits, or in 32-bit floats with ?skinning=full.
	...(['', '-compute', '-full'] as const).map(
		(way): ImageTest => ({
			name: `skinning-normal-map${way}`,
			sketch: 'tests/pages/sketches/skinning-sketch.ts?normalmap',
			hold: SKINNING_HOLD,
			size: [SKINNING_IMAGE.width, SKINNING_IMAGE.height],
			...(way
				? {
						tiers: ['webgpu', 'compat'],
						switches: [`skinning=${way.slice(1)}`],
						reference: 'skinning-normal-map',
					}
				: { sameOnEveryTier: true }),
		}),
	),
	// The same characters from a quantized mesh, whose joints, weights and normals both paths
	// read in their own types: it draws the image of floats, within the steps of 8-bit normals.
	{
		name: 'skinning-quantized',
		sketch: 'tests/pages/sketches/skinning-sketch.ts?quantized',
		hold: SKINNING_HOLD,
		size: [SKINNING_IMAGE.width, SKINNING_IMAGE.height],
		reference: 'skinning',
	},
	// The middle character sees through, so the transparent pass draws it skinned, in front of its
	// shadow, with each way to skin, and on WebGL2 in the vertex shader. Compatibility mode blends
	// on the 8-bit path, which differs in the see-through pixels, so each tier has its own image.
	...(['', '-compute'] as const).map(
		(way): ImageTest => ({
			name: `skinning-blend${way}`,
			sketch: 'tests/pages/sketches/skinning-sketch.ts?shadows&blend',
			hold: SKINNING_HOLD,
			size: [SKINNING_IMAGE.width, SKINNING_IMAGE.height],
			...(way
				? {
						tiers: ['webgpu', 'compat'],
						switches: ['skinning=compute'],
						reference: 'skinning-blend',
					}
				: {}),
		}),
	),
	// The same scenes skinned in the skinning pass, which ?skinning=compute picks and which D-20
	// measured against the vertex shaders: they must draw the same images.
	...(['', 'shadows'] as const).map(
		(variant): ImageTest => ({
			name: variant ? `skinning-${variant}-compute` : 'skinning-compute',
			sketch: `tests/pages/sketches/skinning-sketch.ts${variant ? `?${variant}` : ''}`,
			hold: SKINNING_HOLD,
			size: [SKINNING_IMAGE.width, SKINNING_IMAGE.height],
			tiers: ['webgpu', 'compat'],
			switches: ['skinning=compute'],
			reference: variant ? `skinning-${variant}` : 'skinning',
		}),
	),
	// The same scenes from the skinning pass with neither of its savings: normals as 32-bit floats,
	// and every character skinned in every frame. The pass's default writes 8-bit normals, which
	// must draw the same images.
	...(['', 'shadows'] as const).map(
		(variant): ImageTest => ({
			name: variant ? `skinning-${variant}-full` : 'skinning-full',
			sketch: `tests/pages/sketches/skinning-sketch.ts${variant ? `?${variant}` : ''}`,
			hold: SKINNING_HOLD,
			size: [SKINNING_IMAGE.width, SKINNING_IMAGE.height],
			tiers: ['webgpu', 'compat'],
			switches: ['skinning=full'],
			reference: variant ? `skinning-${variant}` : 'skinning',
		}),
	),
	// The middle character outlined: the outline's mask skins it in its pose, in the vertex shader
	// or from the skinning pass's vertices, and on WebGL2 always in the vertex shader. Each tier
	// draws the scene in its own way, so each has its own image.
	...(['', '-compute'] as const).map(
		(way): ImageTest => ({
			name: `skinning-outline${way}`,
			sketch: 'tests/pages/sketches/skinning-sketch.ts?outline',
			hold: SKINNING_HOLD,
			size: [SKINNING_IMAGE.width, SKINNING_IMAGE.height],
			...(way
				? {
						tiers: ['webgpu', 'compat'],
						switches: ['skinning=compute'],
						reference: 'skinning-outline',
					}
				: {}),
		}),
	),
	// Morph targets: three spheres of one mesh, each at its own weights of three targets, one of
	// them below 0. The parity test compares the image with three.js's morphTargetInfluences. WebGPU
	// morphs them in the skinning pass, and WebGL2 in the vertex shader of each pass. ?shadows
	// stands them on a ground under a sun whose shadows must follow each shape. Every tier draws the
	// same image, and weights set by the targets' names draw it too. On SwiftShader, the outlines'
	// edge pixels differ between tiers: compatibility mode's in 0.103% of the pixels and WebGL2's in
	// 0.060%. With the ground, WebGL2 differs in 0.113% of the pixels on a Mac's GPU.
	...(['', 'shadows'] as const).map(
		(variant): ImageTest => ({
			name: variant ? `morph-${variant}` : 'morph',
			sketch: `tests/pages/sketches/morph-sketch.ts${variant ? `?${variant}` : ''}`,
			hold: 0,
			size: [MORPH_IMAGE.width, MORPH_IMAGE.height],
			sameOnEveryTier: true,
			tolerance: { maxDiffRatio: 0.002 },
		}),
	),
	// The third sphere from close by, where a step of the half floats that hold the deltas would
	// show. The parity test compares it with three.js's deltas in 32-bit floats. Compatibility
	// mode's 8-bit path averages the samples of antialiased edges after the tone mapping, so the
	// sphere's outline differs from WebGPU's in 0.107% of the pixels on a Mac's GPU; WebGL2 differs
	// in 0.044%, and every differing pixel sits on an outline edge.
	{
		name: 'morph-closeup',
		sketch: 'tests/pages/sketches/morph-sketch.ts?closeup',
		hold: 0,
		size: [MORPH_IMAGE.width, MORPH_IMAGE.height],
		sameOnEveryTier: true,
		tolerance: { maxDiffRatio: 0.002 },
	},
	{
		name: 'morph-names',
		sketch: 'tests/pages/sketches/morph-sketch.ts?names',
		hold: 0,
		size: [MORPH_IMAGE.width, MORPH_IMAGE.height],
		reference: 'morph',
		tolerance: { maxDiffRatio: 0.002 },
	},
	// WebGL2 keeps a preset's count of each object's weights, the largest. With two kept, the third
	// sphere draws without its smallest weight, as the scene with that weight set to 0 draws it.
	{
		name: 'morph-capped',
		sketch: 'tests/pages/sketches/morph-sketch.ts?capped',
		hold: 0,
		size: [MORPH_IMAGE.width, MORPH_IMAGE.height],
		tiers: ['webgl2'],
	},
	{
		name: 'morph-cap',
		sketch: 'tests/pages/sketches/morph-sketch.ts',
		hold: 0,
		size: [MORPH_IMAGE.width, MORPH_IMAGE.height],
		tiers: ['webgl2'],
		switches: ['morphTargets=2'],
		reference: 'morph-capped',
	},
	// The orthographic camera: towers seen from above at an angle, with the near plane cutting the
	// slab's front corner and the far plane cutting the bar at the back. The parity test compares
	// the image with three.js's OrthographicCamera.
	{ name: 'ortho-camera', ...ORTHO, switches: [HDR_SCENE_COLOR] },
	// The same view from four edges that setOrthoHeight then halves.
	{
		name: 'ortho-camera-edges',
		...ORTHO,
		sketch: `${ORTHO.sketch}?edges`,
		reference: 'ortho-camera',
		switches: [HDR_SCENE_COLOR],
	},
	// The same scene 1,000 km out, at the center of a cell, where each cell's offset moves the
	// view's box. It must draw exactly the scene's image, as the cells test does there.
	{
		name: 'ortho-camera-1000km',
		...ORTHO,
		sketch: `${ORTHO.sketch}?x=${977 * 1024}`,
		reference: 'ortho-camera',
		switches: [HDR_SCENE_COLOR],
		tolerance: FAR_OUT_TOLERANCE,
	},
	// Moss, dirt, rust and wear by the rules of a surface mask, each beside the surface without the
	// rules and beside a face that the rule must leave alone. The page also turns the rules off and
	// on while it runs and says what is wrong with the colors, so it is not held: a held page
	// returns the held frame to every capture, which would show the rules on in the off state.
	{
		name: 'surface-masks',
		page: 'tests/pages/surface-masks.html',
		size: [512, 288],
		sameOnEveryTier: true,
		expect: { failures: [], faults: [] },
	},
	// Wetness on standard materials: rain, porosity, a waterline and its damp band, the weather
	// add-on, a custom surface and a smooth one with a normal map. The page checks the darkening in
	// the sky's light, and the gloss under a sun at the mirror angle.
	...['sky', 'sun'].map(
		(light): ImageTest => ({
			name: `wetness-${light}`,
			page: 'tests/pages/wetness.html',
			switches: [`light=${light}`],
			size: [512, 288],
			hold: 0,
			sameOnEveryTier: true,
			expect: { failures: [], faults: [] },
		}),
	),
	// Each depth mode that ?depth= forces on WebGL2 must cut the scene at the same near and far
	// planes, and draw its image.
	...DEPTH_MODES.map(
		(depth): ImageTest => ({
			name: `ortho-camera-${depth}`,
			...ORTHO,
			tiers: ['webgl2'],
			switches: [`depth=${depth}`],
			reference: 'ortho-camera',
			expect: { drewAsked: true },
		}),
	),
	// Meshes from arrays in every vertex format, a mesh too big for 16-bit indices that splits into
	// parts, and normals and tangents that the engine computes: on job workers in the threaded build,
	// and on the page in the single-threaded build, which must compute the same values. WebGL2 lays
	// out each vertex format in its own code, and must draw the WebGPU image. Dithering keeps
	// pixelmatch from passing over antialiased edges, where the two differ in 0.14% of the pixels on
	// a Mac and in 0.34% with SwiftShader. A quad drawn wrong changes over 1%.
	{
		name: 'vertex-formats',
		...VERTEX_FORMATS,
		tiers: ['webgpu', 'webgl2'],
		sameOnEveryTier: true,
		tolerance: { maxDiffRatio: 0.005 },
	},
	// Compatibility mode takes the 8-bit path, which averages the samples of antialiased edges after
	// the tone mapping, so its edges differ from the HDR path's and it keeps references of its own.
	{ name: 'vertex-formats-compat', ...VERTEX_FORMATS, tiers: ['compat'], expect: { hdr: false } },
	// Meshes whose positions, normals, tangents, texture coordinates, colors, joints and weights
	// are 8-bit and 16-bit integers, normalized and plain, and their float twins, which hold the
	// values that shaders read from the integers. Each tier must draw the integers as it draws the
	// twins. WebGL2 reads plain integers as whole numbers itself, WebGPU reads them as fractions
	// that the shader scales back, and joints take WebGL2's integer attributes.
	{
		name: 'vertex-types-float',
		...VERTEX_TYPES,
		sketch: `${VERTEX_TYPES.sketch}?float`,
		switches: [HDR_SCENE_COLOR],
	},
	{
		name: 'vertex-types',
		...VERTEX_TYPES,
		reference: 'vertex-types-float',
		switches: [HDR_SCENE_COLOR],
		tolerance: ONE_STEP,
	},
	// The nine geometry generators, each lit and with its texture coordinates shown as colors.
	// WebGL2 must draw the WebGPU image, apart from the antialiased edges that dithering keeps
	// pixelmatch from passing over.
	{
		name: 'generators',
		...GENERATORS,
		tiers: ['webgpu', 'webgl2'],
		sameOnEveryTier: true,
		tolerance: { maxDiffRatio: 0.005 },
	},
	// Compatibility mode's 8-bit path averages antialiased edges after the tone mapping, so it keeps
	// references of its own.
	{ name: 'generators-compat', ...GENERATORS, tiers: ['compat'], expect: { hdr: false } },
	// Towers on a floor that runs into fog, lit and unlit, and two towers whose materials turn fog
	// off: each fog curve, fog that thins with height, and fog that glows toward a low sun. The
	// parity test compares the linear and exponential squared images with three.js's `Fog` and
	// `FogExp2`.
	...(Object.keys(FOG_SETTINGS) as FogName[]).map(
		(fog): ImageTest => ({
			name: `fog-${fog}`,
			sketch: `tests/pages/sketches/fog-sketch.ts?fog=${fog}`,
			hold: 0,
			size: [FOG_IMAGE.width, FOG_IMAGE.height],
		}),
	),
	// The standard material's spheres over metalness and roughness, and each option that a
	// material fixes when it is created: emissive color, flat shading, double-sided faces, and
	// vertex colors with the standard and the unlit material.
	{
		name: 'standard-grid',
		sketch: 'tests/pages/sketches/standard-sketch.ts?scene=grid',
		hold: 0,
		size: [GRID_IMAGE.width, GRID_IMAGE.height],
	},
	{
		name: 'standard-features',
		sketch: 'tests/pages/sketches/standard-sketch.ts?scene=features',
		hold: 0,
		size: [480, 270],
	},
	// The same spheres lit by an environment alone: the built-in room, which three.js's
	// RoomEnvironment builds, and Poly Haven's Venice Sunset through the asset tool, whose low sun
	// shows in the smooth spheres. The last turns the sunset a quarter turn about +Y, which moves the
	// sun's reflection. The GPU makes the room, and its generator reaches the thread that draws in
	// each thread mode's own way, so the room draws in every mode. A held frame makes the whole room
	// at once, which a software GPU on a busy machine does slowly, so the room's runs take a longer
	// limit (D-19).
	...(['room', 'venice', 'venice&rotate'] as const).map(
		(env): ImageTest => ({
			name: `environment-${env.replace('&rotate', '-rotated')}`,
			sketch: `tests/pages/sketches/standard-sketch.ts?scene=grid&env=${env}`,
			hold: 0,
			size: [GRID_IMAGE.width, GRID_IMAGE.height],
			...(env === 'room' && { modes: ALL_MODES, timeoutSeconds: 60 }),
		}),
	),
	// A light probe grid that the sketch bakes in the browser, in a room with a red wall at the left
	// and a green wall at the right (D-146): the grey spheres take red light at the left and green
	// at the right. The same room without the grid, and with a mirror on the floor, whose reflection
	// pass reads the grid at each reflected sphere's own place. ?wall adds a partition thick enough
	// to hold a row of probes, whose light the validity mask stops; ?wall-leak draws the same bake
	// with every probe valid, which shows the leak beside it; and ?wall-night turns the environment
	// after the bake, which lights the grid again with no new bake. The room's environment makes its
	// map in the held frame, so the runs take the room's longer limit.
	...(['', 'off', 'mirror', 'wall', 'wall-leak', 'wall-night'] as const).map(
		(variant): ImageTest => ({
			name: variant ? `probe-grid-${variant}` : 'probe-grid',
			sketch: `tests/pages/sketches/probe-grid-sketch.ts${variant ? `?${variant}` : ''}`,
			hold: 0,
			size: [320, 180],
			timeoutSeconds: 60,
		}),
	),
	// The same room with a sun through its open top and a bounce that follows it. The high sun lights
	// the red wall, which sends red light into the shade. ?live-low draws the same bake under a low
	// sun from the other side, and ?live-file draws the grid from its file, as the same picture.
	...(['live', 'live-low', 'live-file'] as const).map(
		(variant): ImageTest => ({
			name: `probe-grid-${variant}`,
			sketch: `tests/pages/sketches/probe-grid-sketch.ts?${variant}`,
			hold: 0,
			size: [320, 180],
			timeoutSeconds: 60,
			...(variant === 'live-file' && { reference: 'probe-grid-live' }),
		}),
	),
	// The same bake with the light of every bounce (D-565), on walls with an occlusion map: the grid's
	// light takes that occlusion as it is, without the fit that warms pale corners.
	{
		name: 'probe-grid-live-later',
		sketch: 'tests/pages/sketches/probe-grid-sketch.ts?live-later',
		hold: 0,
		size: [320, 180],
		timeoutSeconds: 60,
	},
	// Screen-space bounce light in the room that the light probe grid's tests use (D-284): the
	// neutral floor takes red light at the red wall and green at the green one, which the
	// environment's uniform light cannot show. ?bounce draws the bounce light from the camera's view,
	// ?grid bakes a light probe grid instead, and neither draws the room's environment alone. The
	// bounce reads the frame before's color, so the held frame draws twice, and the room's
	// environment makes its map in it, so the runs take the room's longer limit.
	...(['off', 'bounce', 'grid'] as const).map(
		(variant): ImageTest => ({
			name: `bounce-${variant}`,
			sketch: `tests/pages/sketches/bounce-sketch.ts${variant === 'off' ? '' : `?${variant}`}`,
			hold: 0,
			size: [480, 270],
			timeoutSeconds: 60,
		}),
	),
	// The same room with a polished metal floor and a white diffuse box on it. The metal floor's
	// screen color is almost all specular, so a diffuse gather that read it would bounce the red
	// and green walls onto the box; the bake, whose metal albedo is black, never does. The
	// `bounce-gloss` spec measures the box against the bake.
	...(['off', 'bounce', 'grid'] as const).map(
		(variant): ImageTest => ({
			name: `bounce-gloss-${variant}`,
			sketch:
				variant === 'off'
					? 'tests/pages/sketches/bounce-sketch.ts?gloss'
					: `tests/pages/sketches/bounce-sketch.ts?gloss&${variant}`,
			hold: 0,
			size: [480, 270],
			timeoutSeconds: 60,
		}),
	),
	// A lit window behind the camera lights a white wall through the probe grid alone. A live grid
	// keeps this light in a block of its own, which the hour does not change, so it draws the plain
	// grid's picture. The window and the wall as two parts of one batch light it through the
	// batch's own materials, and that batch draws the plain grid's picture too.
	...(['plain', 'live', 'instanced'] as const).map(
		(variant): ImageTest => ({
			name: `probe-grid-lamps-${variant}`,
			sketch: `tests/pages/sketches/probe-grid-lamps-sketch.ts${variant === 'plain' ? '' : `?${variant}`}`,
			hold: 0,
			size: [480, 270],
			timeoutSeconds: 90,
			...(variant !== 'plain' && { reference: 'probe-grid-lamps-plain' }),
		}),
	),
	// The same live grid with its lamps at a quarter of their baked light (D-565).
	{
		name: 'probe-grid-lamps-dim',
		sketch: 'tests/pages/sketches/probe-grid-lamps-sketch.ts?live&dim',
		hold: 0,
		size: [480, 270],
		timeoutSeconds: 90,
	},
	// A floor outside that grid's box takes the lit wall's light from the screen's bounce light alone.
	// The light lifts the floor by about 6 of 255 levels, which the default threshold does not count.
	// Compatibility mode draws no screen-space bounce light.
	{
		name: 'probe-grid-lamps-bounce',
		sketch: 'tests/pages/sketches/probe-grid-lamps-sketch.ts?live&later&bounce',
		hold: 0,
		size: [480, 270],
		tiers: ['webgpu', 'webgl2'],
		timeoutSeconds: 90,
		tolerance: { threshold: 0.01, maxDiffRatio: 0.005 },
	},
	// The room's light with a hemisphere light added, which the parity test compares with three.js:
	// the hemisphere light adds to the environment's light, and the environment's intensity does
	// not scale it.
	{
		name: 'environment-room-hemisphere',
		sketch: 'tests/pages/sketches/standard-sketch.ts?scene=grid&env=room&hemisphere',
		hold: 0,
		size: [GRID_IMAGE.width, GRID_IMAGE.height],
		timeoutSeconds: 60,
	},
	// The same spheres lit by HDR files that the engine reads and filters itself at load. The
	// sunset's Radiance file must draw as the tool's map of it does, so it borrows that test's
	// references: the scene lights the same from either source. The studio's OpenEXR file has its
	// own. A worker reads each file, and its panorama reaches the thread that draws in each thread
	// mode's own way, so the sunset draws in every mode. The GPU filters the panorama in the held
	// frame, which takes a software GPU as long as the room.
	{
		name: 'environment-venice-hdr',
		sketch: 'tests/pages/sketches/standard-sketch.ts?scene=grid&env=venice&hdr',
		hold: 0,
		size: [GRID_IMAGE.width, GRID_IMAGE.height],
		reference: 'environment-venice',
		modes: ALL_MODES,
		timeoutSeconds: 60,
	},
	{
		name: 'environment-studio-exr',
		sketch: 'tests/pages/sketches/standard-sketch.ts?scene=grid&env=studio&hdr',
		hold: 0,
		size: [GRID_IMAGE.width, GRID_IMAGE.height],
		timeoutSeconds: 60,
	},
	// Four times of day from `timeOfDay`: the sky background, the sky's environment, the main
	// light, the fog and the exposure together, over spheres from mirror to rough. The sky's
	// environment must show the sky behind it in the smooth spheres at each time. A held frame
	// makes the whole map at once, which a software GPU does slowly (D-118).
	...(['afternoon', 'goldenHour', 'blueHour', 'night'] as const).map(
		(time): ImageTest => ({
			name: `time-of-day-${time.replace(/[A-Z]/, (c) => `-${c.toLowerCase()}`)}`,
			sketch: `tests/pages/sketches/time-of-day-sketch.ts?time=${time}`,
			hold: 0,
			size: [480, 270],
			timeoutSeconds: 60,
		}),
	),
	// The physical sky at four times of day from `timeOfDay` with the physical model: its tables,
	// its background with clouds, the moon and the stars, its environment, and the aerial
	// perspective on a row of pillars out to 20 kilometres. Then the afternoon with the analytic sky
	// standing in, as on Low, the afternoon without the aerial perspective, and the night on the
	// 8-bit path, where the sky's own shader tone maps its color (D-143).
	...(['afternoon', 'goldenHour', 'blueHour', 'night'] as const).map(
		(time): ImageTest => ({
			name: `physical-sky-${time.replace(/[A-Z]/, (c) => `-${c.toLowerCase()}`)}`,
			sketch: `tests/pages/sketches/physical-sky-sketch.ts?time=${time}`,
			hold: 0,
			size: [480, 270],
			timeoutSeconds: 60,
		}),
	),
	...(
		[
			['physical-sky-analytic', 'analytic'],
			['physical-sky-no-haze', 'haze=0'],
		] as const
	).map(
		([name, query]): ImageTest => ({
			name,
			sketch: `tests/pages/sketches/physical-sky-sketch.ts?time=afternoon&${query}`,
			hold: 0,
			size: [480, 270],
			timeoutSeconds: 60,
		}),
	),
	{
		name: 'physical-sky-night-8-bit',
		sketch: 'tests/pages/sketches/physical-sky-sketch.ts?time=night',
		hold: 0,
		size: [480, 270],
		tiers: ['webgpu', 'webgl2'],
		switches: ['hdr=off'],
		expect: { hdr: false },
		timeoutSeconds: 60,
	},
	// Clustered point and spot lights over a floor of shapes, with no directional light: one point
	// light, a grid of 16 and a grid of 256, three spot lights of different cones, and 16 point
	// lights through an orthographic camera. Then the same floor under three directional lights,
	// under a hemisphere light, under three rectangle lights, under the same lights showing an
	// image, and under three tube lights. The parity test compares the grid of 16, the three
	// directional lights, the spot lights, the hemisphere light and the rectangle lights with
	// three.js.
	...(
		[
			['lights-1', 'lights=1'],
			['lights-16', 'lights=16'],
			['lights-256', 'lights=256'],
			['lights-fills', 'scene=fills'],
			['lights-spot', 'scene=spot'],
			['lights-ortho', 'lights=16&camera=ortho'],
			['lights-hemisphere', 'scene=hemisphere'],
			['lights-rect', 'scene=rect'],
			['lights-rect-image', 'scene=rect-image'],
			['lights-tube', 'scene=tube'],
		] as const
	).map(([name, query]) => ({
		name,
		sketch: `tests/pages/sketches/lights-sketch.ts?${query}`,
		hold: 0,
		size: [LIGHTS_IMAGE.width, LIGHTS_IMAGE.height] as const,
	})),
	// The rectangle lights again with a cap of one area light a frame: the one that gives the camera
	// the most light shades, which here is the wide warm panel over the left of the floor. The bright
	// pink strip is the narrowest of the three, so the cap leaves it out.
	{
		name: 'lights-rect-capped',
		sketch: 'tests/pages/sketches/lights-sketch.ts?scene=rect&areaLights=1',
		hold: 0,
		size: [LIGHTS_IMAGE.width, LIGHTS_IMAGE.height],
	},
	// Rough floors under rectangle and tube lights. A light on the camera's side lights a rough floor
	// more than a smooth one, and a light on the far side less, so Lambert's rule moves the first two
	// pictures by a quarter and an eighth of their light. The third floor is smooth and shiny at a low
	// camera: its diffuse light leaves out the share that the shine reflects.
	...(
		[
			['area-rough-rect-near', 'rough=1&kind=rect&side=near'],
			['area-rough-tube-far', 'rough=1&kind=tube&side=far'],
			['area-rough-shine', 'rough=0&kind=rect&side=overhead&view=grazing&spec=1'],
		] as const
	).map(([name, query]) => ({
		name,
		sketch: `tests/pages/sketches/area-rough-sketch.ts?${query}`,
		hold: 0,
	})),
	// A spot light that projects a picture over its cone: a gobo with a dark cross and border and
	// colored squares, over a floor, a wall and a sphere in the beam. The map's colors tint the
	// light, and its pattern shows the projection on both GPU paths and in compatibility mode. The
	// bounce light adds the beam's reflected light to the wall beside the sphere and to the sphere's
	// lower edge on WebGPU and WebGL2, but not on compatibility mode's 8-bit path at Medium (D-284), so
	// every tier keeps a picture of its own.
	{
		name: 'spot-map',
		sketch: 'tests/pages/sketches/spot-map-sketch.ts',
		hold: 0,
		size: [480, 270],
		tolerance: { maxDiffRatio: 0.005 },
	},
	// The same light with a larger picture, and a reflection probe made after the picture is in the
	// light tables. The probe's layers come before the pictures', so the picture moves along the
	// array: a picture or a light record that stays behind reads a probe's map instead, and the
	// grid below breaks into a reflection.
	{
		name: 'spot-map-probe',
		sketch: 'tests/pages/sketches/spot-map-probe-sketch.ts',
		hold: 0,
		size: [480, 270],
		tolerance: { maxDiffRatio: 0.005 },
	},
	// The same light and picture as `spot-map-probe`, given as an engine texture instead of pixels.
	// The frame copies the texture into the light's image, so a wrong corner, a turned row order,
	// or a copy that stays in a moved layer draws another picture. It borrows that test's
	// references, because the two forms of the same picture must draw the same image.
	{
		name: 'spot-map-texture',
		sketch: 'tests/pages/sketches/spot-map-texture-sketch.ts',
		// A frame copies the texture into the light's image, and the light shows it from the frame
		// after. Hold mode draws that frame too, as it does for a reflection probe's capture.
		hold: 0,
		size: [480, 270],
		tolerance: { maxDiffRatio: 0.005 },
		reference: 'spot-map-probe',
	},
	// Point lights that throw the patterns of lamp files on a floor, a wall and a ceiling, one of
	// them turned, two of them with one pattern, and a spot light with a lamp file's flat picture. A
	// wrong axis turns or mirrors a pattern, and a wrong edge of its map draws a line through it. Such
	// faults move soft light by a few levels, which the default threshold passes. At this one, a
	// pattern that ends half a texel past its folds moves 0.7% of the pixels, one read two levels too
	// coarse 2.7%, and a mirrored one 20%.
	{
		name: 'lamp-pattern',
		sketch: 'tests/pages/sketches/lamp-pattern-sketch.ts',
		hold: 0,
		size: [480, 270],
		tolerance: { threshold: 0.03, maxDiffRatio: 0.003 },
	},
	// The hemisphere light as two halves, one turned upside down with its colors swapped, which take
	// their intensities and colors in every frame. The frame sums them to the single light, so the
	// test borrows its references.
	{
		name: 'lights-hemisphere-split',
		sketch: 'tests/pages/sketches/lights-sketch.ts?scene=hemisphere-split',
		hold: 0.1,
		size: [LIGHTS_IMAGE.width, LIGHTS_IMAGE.height],
		reference: 'lights-hemisphere',
	},
	// Custom materials with surface functions: pairs of a standard material and a surface function
	// that keeps its look, which must match, then surface functions that change the look. Each
	// thread mode sends the shaders to the thread that draws in its own way.
	{
		name: 'custom-surface',
		sketch: 'tests/pages/sketches/custom-material-sketch.ts',
		hold: 0,
		size: [480, 270],
		modes: ALL_MODES,
	},
	// Custom materials with uniforms: one WGSL whose uniforms take their first values, or change
	// through set() after creation, with a standard value beside them.
	{
		name: 'custom-uniforms',
		sketch: 'tests/pages/sketches/custom-uniforms-sketch.ts',
		hold: 0,
		size: [480, 270],
	},
	// Custom materials with vertex offsets: waves that uniforms shape, a swelling with a surface
	// function from the same WGSL, and a twist beside the same torus with the standard material.
	{
		name: 'custom-vertex-offset',
		sketch: 'tests/pages/sketches/custom-vertex-offset-sketch.ts',
		hold: 0,
		size: [480, 270],
	},
	// Custom materials with cut-out features: a batch of masked leaf cards whose own WGSL cuts each
	// leaf, sways it from the mesh's vertex colors and its rows' values, casts leaf-shaped shadows
	// that sway with it, and fades between levels and at the far edge of a distance band. The image
	// page asks for the references' MSAA, so alpha to coverage smooths the cut edges.
	{
		name: 'custom-cutout',
		sketch: 'tests/pages/sketches/custom-cutout-sketch.ts',
		hold: 0.4,
		size: [480, 270],
	},
	// The same cards cut hard at the cutoff, without alpha to coverage, with the level's switch placed
	// so that a card in view lies in the middle of its hand-over band: the mask drops whole fragments
	// outside the leaf, and the fade dithers the card's pixels between its two levels.
	{
		name: 'custom-cutout-hard',
		sketch: 'tests/pages/sketches/custom-cutout-sketch.ts?hard',
		hold: 0.4,
		size: [480, 270],
	},
	// The same cards drawn by the motion debug view: each leaf shows its own motion, and the holes
	// that its alpha cuts show the still scene behind, so the motion build tests the same alpha.
	{
		name: 'custom-cutout-motion',
		sketch: 'tests/pages/sketches/custom-cutout-sketch.ts?motion',
		hold: 0.4,
		size: [480, 270],
	},
	// Instance batches whose rows bring colors: lit, unlit, mapped, masked and blended rows, from
	// static and dynamic batches, beside rows of the same pairs without colors.
	{
		name: 'row-colors',
		sketch: 'tests/pages/sketches/row-colors-sketch.ts',
		hold: 0,
		size: [480, 270],
	},
	// Instance batches whose rows bring values: grass that sways out of step and takes a tint per
	// blade, from a static and a dynamic batch, with shadows that sway with it, at two moments of
	// the wind.
	...(
		[
			['row-values', 1],
			['row-values-later', 1.4],
		] as const
	).map(([name, hold]) => ({
		name,
		sketch: 'tests/pages/sketches/row-values-sketch.ts',
		hold,
		size: [480, 270] as const,
	})),
	// Cluster levels: a heightfield of 32,768 triangles that the asset tool cut into a tree of
	// patches. The camera looks along the ground, so the near edge draws fine patches and the far
	// edge coarse ones. The second test stands farther back, where every patch that draws is
	// coarser. The cluster pass runs on WebGPU's indirect path, so the tests force it: the start-up
	// probe may pick the direct path, which draws the whole levels, and the picture then depends on
	// which path the probe measured. WebGL2 picks the patches on the job workers, where the device
	// has `WEBGL_multi_draw`.
	{
		name: 'cluster',
		sketch: 'tests/pages/sketches/cluster-sketch.ts',
		hold: 0,
		size: [480, 270] as const,
		switches: ['direct=off'],
	},
	{
		name: 'cluster-far',
		sketch: 'tests/pages/sketches/cluster-sketch.ts?d=70',
		hold: 0,
		size: [480, 270] as const,
		switches: ['direct=off'],
	},
	{
		// A threshold of 16 pixels draws patches far coarser than the mesh, so the picture shows
		// the near ground fine and the far ground simplified. Firefox has no `WEBGL_multi_draw`, so
		// there WebGL2 draws the whole level that the nearest ground needs, which is `cluster`'s
		// picture: 0.501% of the pixels differ from the patched picture, just past the device
		// tolerance. So other browsers and devices get a wider one here.
		name: 'cluster-coarse',
		sketch: 'tests/pages/sketches/cluster-sketch.ts?coarse',
		hold: 0,
		size: [480, 270] as const,
		switches: ['direct=off'],
		deviceTolerance: { maxDiffRatio: 0.007 },
	},
	// The ground casts its hills' shadows onto itself from a low sun, in three cascades. Each
	// cascade draws the patches that its own texels pick, and the camera draws its own. The second
	// test draws the finest patches in every cascade, and must match the first: a cascade's
	// patches never shadow the ground that the camera's patches draw by more than the normal bias
	// hides. Firefox has no `WEBGL_multi_draw`, so there WebGL2 draws whole levels, and the low
	// sun's shading shows their facets: 0.33% of the pixels differ from the patched picture, within
	// the device tolerance.
	{
		name: 'cluster-shadows',
		sketch: 'tests/pages/sketches/cluster-sketch.ts?shadows',
		hold: 0,
		size: [480, 270] as const,
		switches: ['direct=off'],
	},
	{
		name: 'cluster-shadows-fine',
		sketch: 'tests/pages/sketches/cluster-sketch.ts?shadows&fine',
		hold: 0,
		size: [480, 270] as const,
		switches: ['direct=off'],
		reference: 'cluster-shadows',
	},
	{
		// The whole-level fallback: the switch hides `WEBGL_multi_draw`, so WebGL2 draws the mesh's
		// whole levels, as a browser without the extension does. Each level errs by less than a
		// pixel where it draws, so the picture stays within the test's tolerance of the patched
		// path's. The probe's answer alone cannot tell the two pictures apart, so the page also
		// reports the ranges that the frame builder's walk chose: the fallback draws none, and a
		// renderer that took the patch path reports a count even where the probe withheld the
		// extension.
		name: 'cluster-no-multi-draw',
		sketch: 'tests/pages/sketches/cluster-sketch.ts',
		hold: 0,
		size: [480, 270] as const,
		switches: ['direct=off', 'multidraw=off'],
		tiers: ['webgl2'],
		reference: 'cluster',
		expect: { multiDraw: false, clusterPatches: false },
	},
	// Levels of detail: copies of a sphere whose levels each take a color, just before and just past
	// each of three switch distances. Every GPU path must draw the first path's image, so each
	// switches at the same distances. The copies draw as objects and as the rows of a batch, with
	// the levels switching at once and in their fading bands, opaque and as a mask smoothed by alpha
	// to coverage, and one copy casts a coarser level's shadow onto a wall.
	//
	// The sketch places each copy along its own ray at the distance the rule measures, so a copy
	// sits at the share of its switch that the test means: at 95 percent of a 9.27 m switch it
	// draws the base level with one copy, and at 103 percent the first lower level. The bias test
	// halves that switch once: 4.63 m, and the same shares of it draw the same levels.
	{
		name: 'lod',
		sketch: 'tests/pages/sketches/lod-sketch.ts?crisp',
		hold: 0,
		size: [480, 270],
		sameOnEveryTier: true,
		// The third row's two copies cover 564 pixels. A tolerance below that fails when both draw
		// the wrong level together, which the old 0.5 per cent could not see.
		tolerance: { maxDiffRatio: 0.004 },
	},
	// The same copies and the same levels, with each level picked by its distance on this canvas
	// rather than by its measured error, and then by the share of the screen its bounds cover. All
	// three measures work out to the same switch distances here, so all three pictures must match
	// the base one, and each entry points at it rather than holding a reference of its own.
	{
		name: 'lod-switch-distance',
		sketch: 'tests/pages/sketches/lod-sketch.ts?crisp&switch=distance',
		hold: 0,
		size: [480, 270],
		reference: 'lod',
		tolerance: { maxDiffRatio: 0.005 },
	},
	{
		name: 'lod-switch-coverage',
		sketch: 'tests/pages/sketches/lod-sketch.ts?crisp&switch=coverage',
		hold: 0,
		size: [480, 270],
		reference: 'lod',
		tolerance: { maxDiffRatio: 0.005 },
	},
	{
		name: 'lod-batch',
		sketch: 'tests/pages/sketches/lod-sketch.ts?crisp&batch',
		hold: 0,
		size: [480, 270],
		reference: 'lod',
		tolerance: { maxDiffRatio: 0.005 },
	},
	{
		// Each object takes a bias of 2, which halves its switch once, so each copy is placed at half
		// the distance of the first test's and draws the same level there. The copies are then
		// twice the size on screen, so this test keeps a picture of its own rather than the first
		// test's: a bias moves the switches, not the sizes.
		name: 'lod-bias',
		sketch: 'tests/pages/sketches/lod-sketch.ts?crisp&bias',
		hold: 0,
		size: [480, 270],
		tolerance: { maxDiffRatio: 0.005 },
	},
	{
		// Each level draws with a material of its own, in the level's color, instead of the base
		// mesh's material with its vertex colors: the image must match the first test's.
		name: 'lod-material',
		sketch: 'tests/pages/sketches/lod-sketch.ts?crisp&material',
		hold: 0,
		size: [480, 270],
		reference: 'lod',
		tolerance: { maxDiffRatio: 0.005 },
	},
	{
		name: 'lod-fade',
		sketch: 'tests/pages/sketches/lod-sketch.ts',
		hold: 0,
		size: [480, 270],
	},
	// The fading bands of a mask smoothed by alpha to coverage, whose alpha passes every pixel, must
	// draw the opaque bands' image.
	{
		name: 'lod-fade-coverage',
		sketch: 'tests/pages/sketches/lod-sketch.ts?mask',
		hold: 0,
		size: [480, 270],
		reference: 'lod-fade',
	},
	{
		name: 'lod-shadows',
		sketch: 'tests/pages/sketches/lod-sketch.ts?shadows',
		hold: 0,
		size: [480, 270],
	},
	// A distance band hides a copy outside it and fades it at each edge. Two rows of copies stand
	// around the band's start and its end: one outside, one inside the fade band, and one past it.
	// The fade dither's phase follows each copy's number in its draw, which each GPU path numbers
	// its own way, so every path keeps a picture of its own, as the level fade's test does.
	{
		name: 'lod-range',
		sketch: 'tests/pages/sketches/lod-sketch.ts?range',
		hold: 0,
		size: [480, 270],
		tolerance: { maxDiffRatio: 0.005 },
	},
	{
		name: 'lod-range-batch',
		sketch: 'tests/pages/sketches/lod-sketch.ts?range&batch',
		hold: 0,
		size: [480, 270],
		reference: 'lod-range',
		tolerance: { maxDiffRatio: 0.005 },
	},
	// Each row's band goes into the batch's own range array, with no batch-wide call, so the image
	// holds only when the engine reads every row's two floats.
	{
		name: 'lod-range-rows',
		sketch: 'tests/pages/sketches/lod-sketch.ts?range&rows',
		hold: 0,
		size: [480, 270],
		reference: 'lod-range',
		tolerance: { maxDiffRatio: 0.005 },
	},
	// A bound that covers fewer pixels than the threshold draws nothing: the last level holds no
	// geometry. Three copies stand at 95%, 103% and 109% of that distance, the second inside the
	// band that thins the last level out with the dither. Every GPU path must draw the first's
	// image, so both pickers hide at the same distance.
	{
		name: 'lod-hide',
		sketch: 'tests/pages/sketches/lod-sketch.ts?hide',
		hold: 0,
		size: [480, 270],
		sameOnEveryTier: true,
		// The copies cover 199 pixels. A tolerance below that fails on an empty frame, which the
		// old 0.5 per cent let pass.
		tolerance: { maxDiffRatio: 0.0015 },
	},
	// The levels view: each copy draws its level in the level's color, at the same places as the
	// first test's copies. A crisp level switches at once, so the picture holds on every path.
	{
		name: 'lod-levels',
		sketch: 'tests/pages/sketches/lod-sketch.ts?crisp',
		hold: 0,
		size: [480, 270],
		switches: ['view=levels', 'compile=wait'],
		sameOnEveryTier: true,
		tolerance: { maxDiffRatio: 0.005 },
	},
	// The fade band dithers two level colors, and the dither's phase follows each copy, which each
	// GPU path numbers its own way, so every path keeps a picture of its own, as `lod-fade` does.
	{
		name: 'lod-levels-fade',
		sketch: 'tests/pages/sketches/lod-sketch.ts',
		hold: 0,
		size: [480, 270],
		switches: ['view=levels', 'compile=wait'],
		tolerance: { maxDiffRatio: 0.005 },
	},
	// A copy that the size rule hides draws at its base level in the view's striped marker color,
	// so the picture shows what the rule dropped rather than a hole. The marker's squares follow
	// the pixel position, which each path numbers its own way, so every path keeps its own picture.
	{
		name: 'lod-levels-hide',
		sketch: 'tests/pages/sketches/lod-sketch.ts?hide',
		hold: 0,
		size: [480, 270],
		switches: ['view=levels', 'compile=wait'],
		// The markers cover 474 pixels. A tolerance below that fails on an empty frame.
		tolerance: { maxDiffRatio: 0.003 },
	},
	// The built-in values of custom materials, at a held time: frame, camera and object, and the
	// surface's world position, in a surface function and a vertex offset.
	// A full shader as a custom material, at a held time: a hologram on meshes and instances, and a
	// shader that reads vertex colors, which a mesh without colors does not draw.
	{
		name: 'custom-full-shader',
		sketch: 'tests/pages/sketches/custom-full-shader-sketch.ts',
		hold: 1,
		size: [480, 270],
		modes: ALL_MODES,
		reports: 'lacks the vertex list colors, which the shader of',
	},
	{
		name: 'custom-builtins',
		sketch: 'tests/pages/sketches/custom-builtins-sketch.ts',
		hold: 1.5,
		size: [480, 270],
		modes: ALL_MODES,
		// This sketch carries three custom shaders, and its first run pays for the compile that the
		// dev server does of them and for the build sets that go with them. On a busy runner that
		// start is slow beside the page's own work, so the runs take a longer limit, as the room's
		// environment and the clear coat's page do. A passing run is unaffected.
		timeoutSeconds: 60,
	},
	// The inputs that three.js's ShaderMaterial gives its shaders: the instance's row and the
	// object's id in static and dynamic batches and on meshes, the camera's and the object's
	// matrices, which green patches check, the second texture coordinates with and without a second
	// set, and the pixel's position and depth.
	{
		name: 'custom-inputs',
		sketch: 'tests/pages/sketches/custom-inputs-sketch.ts',
		hold: 1,
		size: [480, 270],
		timeoutSeconds: 120,
	},
	// The README's dissolve: a surface function with uniforms and the mask alpha mode, at four
	// stages of its progress.
	{
		name: 'custom-dissolve',
		sketch: 'tests/pages/sketches/custom-dissolve-sketch.ts',
		hold: 0,
		size: [480, 270],
		timeoutSeconds: 120,
	},
	// Custom materials with textures: two textures that a surface function samples, the same WGSL
	// without them, which samples white, a vertex offset that reads a height in the vertex stage,
	// and a texture with a nearest filter. The thread modes send textures and shaders apart.
	{
		name: 'custom-textures',
		sketch: 'tests/pages/sketches/custom-textures-sketch.ts',
		hold: 0,
		size: [480, 270],
		modes: ALL_MODES,
	},
	// A custom material that samples layers of one texture array, which its shader picks: a plane
	// whose bands sample a layer each, a sphere that loads two layers in one surface function, and
	// a plane that samples with a bias from a layer that its height picks.
	{
		name: 'custom-texture-array',
		sketch: 'tests/pages/sketches/custom-texture-array-sketch.ts',
		hold: 0,
		size: [480, 270],
		modes: ALL_MODES,
	},
	// Each texture map of the standard material, made in code: base color, metal-rough, normal maps
	// on quads with and without tangents, occlusion, emissive, a light map on the second texture
	// coordinates, and base color maps through a texture coordinate transform, standard and unlit.
	// The parity test draws the same scene with three.js.
	{
		name: 'standard-maps',
		sketch: 'tests/pages/sketches/standard-maps-sketch.ts',
		hold: 0,
		size: [MAPS_IMAGE.width, MAPS_IMAGE.height],
		timeoutSeconds: 60,
	},
	// Bump maps, displacement maps with the normal or bump map of their heights, and wireframes of
	// the standard and unlit materials. The parity test draws the same scene with three.js. A
	// software GPU takes about half a minute for the relief scenes' first frame on WebGL2, so they
	// take a longer limit.
	{
		name: 'relief',
		sketch: 'tests/pages/sketches/relief-sketch.ts',
		hold: 0,
		size: [RELIEF_IMAGE.width, RELIEF_IMAGE.height],
		timeoutSeconds: 60,
	},
	// Relief that null3D draws its own way (D-136): displaced terrain and rocks without normal maps,
	// whose normals follow the map's slope, casting and taking the sun's shadows, a wireframe's line
	// shadows, and parallax on a brick wall beside the same wall without it.
	{
		name: 'relief-heights',
		sketch: 'tests/pages/sketches/relief-heights-sketch.ts',
		hold: 0,
		timeoutSeconds: 60,
	},
	// The same scene with the quality setting that turns parallax off, as the Low preset does: the
	// materials with parallax draw their displacement alone.
	{
		name: 'relief-heights-no-parallax',
		sketch: 'tests/pages/sketches/relief-heights-sketch.ts?parallax=off',
		hold: 0,
		timeoutSeconds: 60,
	},
	// A masked card with relief at a grazing view: parallax shifts where the card reads its maps, the
	// alpha among them, so the holes' edges move with the view. Its prepass copies hold the depth
	// prepass's cut to the shading's, pixel for pixel.
	{
		name: 'relief-mask',
		sketch: 'tests/pages/sketches/relief-mask-sketch.ts',
		hold: 0,
		size: [480, 270],
	},
	// Masked materials under MSAA: cards cut by vertex alpha at three cutoffs, with the standard and
	// the unlit material, crossing each other, and a batch of tilted cards. The parity test compares
	// it with three.js's alphaTest.
	{
		name: 'alpha-mask',
		sketch: 'tests/pages/sketches/alpha-mask-sketch.ts',
		hold: 0,
		size: [MASK_IMAGE.width, MASK_IMAGE.height],
	},
	// The same cards with alpha to coverage, whose cut edges MSAA smooths as it smooths their outer
	// edges: in the pipeline where the scene color has alpha, and in the shader's own sample mask on
	// WebGPU's rg11b10ufloat. The parity test compares it with three.js's alphaToCoverage.
	{
		name: 'alpha-coverage',
		sketch: 'tests/pages/sketches/alpha-mask-sketch.ts?mode=coverage',
		hold: 0,
		size: [MASK_IMAGE.width, MASK_IMAGE.height],
	},
	// Alpha to coverage without MSAA, as every preset but Ultra draws: a plain alpha test.
	{
		name: 'alpha-coverage-no-msaa',
		sketch: 'tests/pages/sketches/alpha-mask-sketch.ts?mode=coverage',
		hold: 0,
		size: [MASK_IMAGE.width, MASK_IMAGE.height],
		switches: ['antialias=none'],
	},
	// The cards under a sun that casts shadows, with two more cards cut by their base color map's
	// alpha: each card cuts the holes of its mask into its shadow, at its cutoff. The parity test
	// compares it with three.js's alphaTest shadows.
	{
		name: 'alpha-mask-shadows',
		sketch: 'tests/pages/sketches/alpha-mask-sketch.ts?shadows',
		hold: 0,
		size: [MASK_IMAGE.width, MASK_IMAGE.height],
	},
	// The same with alpha to coverage, whose shadows cut at the cutoff too, and with the alpha hash,
	// whose shadows take the hash's pattern in the light's pixels. three.js casts a hashed
	// surface's whole shape, so the hash has no twin.
	...(['coverage', 'hash'] as const).map(
		(mode): ImageTest => ({
			name: `alpha-${mode}-shadows`,
			sketch: `tests/pages/sketches/alpha-mask-sketch.ts?mode=${mode}&shadows`,
			hold: 0,
			size: [MASK_IMAGE.width, MASK_IMAGE.height],
		}),
	),
	// The same cards with the alpha hash: each ring draws the share of its points that its alpha
	// sets, in a pattern that stays on each card. The parity test compares it with three.js's
	// alphaHash.
	{
		name: 'alpha-hash',
		sketch: 'tests/pages/sketches/alpha-mask-sketch.ts?mode=hash',
		hold: 0,
		size: [MASK_IMAGE.width, MASK_IMAGE.height],
	},
	// A masked card 0.3 m in front of thin blades, with ambient occlusion and contact shadows on.
	// The depth prepass cuts the card with its mask, so the screen texture holds the blades through
	// its holes, and the card must take none of their darkening: no blocks on it.
	{ name: 'alpha-mask-ao', sketch: 'tests/pages/sketches/alpha-mask-screen-sketch.ts', hold: 0 },
	// Wide lines: widths in pixels and in world units, round joins, colors at each point, dashes, a
	// loop and a blended line, over a floor and in front of a wall. The parity test compares it with
	// three.js's Line2 and LineSegments2 with a LineMaterial.
	{
		name: 'lines',
		sketch: 'tests/pages/sketches/lines-sketch.ts',
		hold: 0,
		size: [LINE_IMAGE.width, LINE_IMAGE.height],
	},
	// Lit lines: helixes that the sun, a point light and the ambient light shade, a line that gives
	// off light, and a dashed line whose width is in world units, in fog beside an unlit line.
	{
		name: 'lines-lit',
		sketch: 'tests/pages/sketches/lines-lit-sketch.ts',
		hold: 0,
	},
	// The same kinds of line one pixel wide, which the parity test compares with three.js's Line,
	// LineSegments and LineLoop with a LineBasicMaterial, and its LineDashedMaterial.
	{
		name: 'lines-basic',
		sketch: 'tests/pages/sketches/lines-basic-sketch.ts',
		hold: 0,
		size: [LINE_IMAGE.width, LINE_IMAGE.height],
	},
	// Sprites: blended ones that show frames of an atlas at several sizes, rotations, colors and
	// depths, sorted back to front, and opaque ones that keep their size in pixels and stand on their
	// positions. The parity test compares it with three.js's Sprite and SpriteMaterial.
	{
		name: 'sprites',
		sketch: 'tests/pages/sketches/sprites-sketch.ts',
		hold: 0,
		size: [SPRITE_IMAGE.width, SPRITE_IMAGE.height],
	},
	// Particles of the particles add-on: soft dots that bounce, smoke from a flipbook made in code,
	// sparks along their velocity, and tumbling leaves, each moved by the GPU in closed form.
	{
		name: 'particles',
		sketch: 'tests/pages/sketches/particles-sketch.ts',
		hold: 2,
	},
	// Particles that take the scene's light: puffs in the sun and in a wall's shadow, one beside a
	// lamp, smoke with a lit side, and haze that glows. With the sun behind it, the haze
	// glows. In thick fog and a dark exposure, the puffs fade into the color that the floor takes. The
	// picture of many lamps gives a system more than it takes.
	{
		name: 'lit-particles',
		sketch: 'tests/pages/sketches/lit-particles-sketch.ts',
		hold: 1,
	},
	// Particles that join into strips: a light trail with a gap, whose ring of records has wrapped
	// around, a vapor trail that takes the light and a wall's shadow, and a flat mark on the floor.
	{
		name: 'joined-particles',
		sketch: 'tests/pages/sketches/joined-particles-sketch.ts',
		hold: 0,
	},
	// Sparks whose point lights light a wall and a floor, warm beside a young burst and dim red beside
	// an old one.
	{
		name: 'particle-lights',
		sketch: 'tests/pages/sketches/particle-lights-sketch.ts',
		hold: 0,
	},
	// Rain that stays out from under a low roof and a high walkway.
	{
		name: 'rain-roof',
		sketch: 'tests/pages/sketches/rain-roof-sketch.ts',
		hold: 1,
	},
	{
		name: 'lit-particles-sun-behind',
		sketch: 'tests/pages/sketches/lit-particles-sketch.ts?sun=behind',
		hold: 1,
	},
	{
		name: 'lit-particles-fog',
		sketch: 'tests/pages/sketches/lit-particles-sketch.ts?fog=on',
		hold: 1,
	},
	{
		name: 'lit-particles-many-lamps',
		sketch: 'tests/pages/sketches/lit-particles-sketch.ts?lamps=many',
		hold: 1,
	},
	// The same scene with a steady field on, which carries a row of dust across the frame. With the
	// field off the dust would fall at its emitter. The field keeps no grid, so the held frame is
	// the analytic air on every device.
	{
		name: 'particles-wind',
		sketch: 'tests/pages/sketches/particles-sketch.ts?wind=on',
		hold: 2,
	},
	// Hot air over a far road from the particles add-on: the road and the wall bend, while the near
	// road, the posts before the air, the mirror and the picture's edge keep their pixels. The second
	// picture looks down on three boxes of hot air from a camera under a turned parent, with a shifted
	// lens and temporal anti-aliasing, at a time when the ripples have moved on. A lost
	// fade at the picture's edge moves 30 pixels or more, and a lost check beside the posts 19 or
	// more, which the default limit of 57 would let pass. One machine draws each picture alike twice.
	//
	// In compatibility mode the scene's reflection pass moves the page from MSAA to HDR color with
	// FXAA. FXAA blends along an edge, and where a square's border meets a post it blends some of the
	// post's red into the squares. So short pale red lines stand beside the posts there, without hot
	// air too, and WebGPU draws the same ones with `?aa=fxaa`.
	{
		name: 'heat-shimmer',
		sketch: 'tests/pages/sketches/heat-shimmer-sketch.ts?heat=3',
		hold: 1,
		tolerance: HEAT_SHIMMER_TOLERANCE,
	},
	{
		name: 'heat-shimmer-taa',
		sketch: 'tests/pages/sketches/heat-shimmer-sketch.ts?heat=8&taa=on&view=down',
		hold: 1.5,
		tolerance: HEAT_SHIMMER_TOLERANCE,
	},
	// Leaves of the particles add-on that settle on a bank, drift down a stream and go over a fall.
	// The held frame runs every step up to its time, so it shows the leaves where the live scene has
	// them. The close view shows leaves at rest with their shadows, the view at the lip those that
	// ride the waves and fall in front of the sheet, and the gust those that it has lifted.
	//
	// In compatibility mode, a load of the wide view can round the color of a few far leaves one level
	// up or down, also from load to load of one thread mode. On a Mac's GPU, 6 of 90 loads did, by one
	// to four pixels each. It happens with a standard material as well, and never without the leaves.
	// WebGPU and WebGL2 drew the same bytes in 60 loads each. The cause is likely the culling shader,
	// which keeps the rows in an order that changes.
	// The software GPU compiles and draws the scene's full lighting slowly in all five thread modes,
	// so on SwiftShader it takes the light preset and leaves out the lighting kinds that this scene
	// does not use: area lights, local lights, probes, screen-space light and reflections, and the
	// shadow catcher. The sky environment and the sun stay, so the leaves, water and ground draw as
	// they do elsewhere. Its references show the scene with these switches.
	{
		name: 'settling-leaves',
		sketch: 'tests/pages/sketches/settling-leaves-sketch.ts',
		hold: 4,
		size: [480, 270],
		modes: ALL_MODES,
		modeRounding: { compat: 8 },
		swiftShaderSwitches: [
			'preset=low',
			'leave-out=area_lights,local_lights,probes,screen_light,screen_reflections,shadow_catcher',
		],
		timeoutSeconds: 180,
	},
	{
		name: 'settling-leaves-close',
		sketch: 'tests/pages/sketches/settling-leaves-sketch.ts?view=close',
		hold: 4,
		size: [480, 270],
		timeoutSeconds: 180,
	},
	{
		name: 'settling-leaves-lip',
		sketch: 'tests/pages/sketches/settling-leaves-sketch.ts?view=lip',
		hold: 4,
		size: [480, 270],
		timeoutSeconds: 180,
	},
	{
		name: 'settling-leaves-gust',
		sketch: 'tests/pages/sketches/settling-leaves-sketch.ts?view=close&gust=2',
		hold: 3.2,
		size: [480, 270],
		timeoutSeconds: 180,
	},
	// The veins of the settling leaves and the light through them, from close by and from far away.
	{
		name: 'leaf-look-near',
		sketch: 'tests/pages/sketches/leaf-look-sketch.ts?view=near',
		hold: 3,
		size: [480, 270],
		modes: ALL_MODES,
		timeoutSeconds: 180,
	},
	{
		name: 'leaf-look-far',
		sketch: 'tests/pages/sketches/leaf-look-sketch.ts?view=far',
		hold: 3,
		size: [480, 270],
		timeoutSeconds: 180,
	},
	// Terrain of the terrain add-on: a height field drawn as a camera-centred quadtree of blocks,
	// lit per pixel from normals baked over the ground, with grass, soil, rock and snow blended by
	// a splat map and each layer's own height, and stones seated with heightAt.
	{
		name: 'terrain',
		sketch: 'tests/pages/sketches/terrain-sketch.ts',
		hold: 1,
	},
	// The same hills under clouds with gaps, whose shade lies on the ground and the stones in patches
	// without a step between the blocks of the ground.
	{
		name: 'cloud-shadows-terrain',
		sketch: 'tests/pages/sketches/terrain-sketch.ts?clouds=broken',
		hold: 1,
		size: [640, 360],
	},
	// The terrain demo's valley under deep cumulus clouds, for the docs. A correct picture shows the
	// green slope in the middle in a cloud's shade and the shore in the sun.
	{
		name: 'cloud-shadows-valley',
		sketch: 'tests/pages/sketches/cloud-shadows-valley-sketch.ts',
		hold: 1,
		// Its stored references exist on WebGPU alone; the other paths draw cloud shadows in cloud-shadows-terrain.
		tiers: ['webgpu'],
		timeoutSeconds: 180,
	},
	// The same add-on with full material maps: grass, soil, rock and sand that each carry a normal, a
	// roughness and an occlusion beside their color, on a shore under a cliff. A correct picture shows
	// lit relief on the ground, rock without streaks on the cliff, patches of other tints on the
	// slopes, and a dark, smooth band at the water line.
	{
		name: 'terrain-maps',
		sketch: 'tests/pages/sketches/terrain-maps-sketch.ts',
		hold: 1,
	},
	// The same ground from higher up at the Low preset, whose reads are fewer: slopes that show several
	// layers and sides at once keep soft joins, with no edge where a small layer or side drops out.
	{
		name: 'terrain-maps-low',
		sketch: 'tests/pages/sketches/terrain-maps-sketch.ts?view=high',
		switches: ['preset=low'],
		hold: 1,
	},
	// Layers packed from texels that the page gives: rows of studs whose normals and occlusion the
	// add-on makes from their height, beside two layers that it makes in code.
	{
		name: 'terrain-maps-own',
		sketch: 'tests/pages/sketches/terrain-maps-sketch.ts?layers=files&variation=off&wetness=off',
		hold: 1,
	},
	// Stones, a wall and the root of a tree that wear the ground's own maps near their feet. A correct
	// picture shows grass that climbs each foot with an uneven edge and soil where soil lies, with no
	// hard line along the ground, and with bare stone, brick and bark above.
	{
		name: 'grounded',
		sketch: 'tests/pages/sketches/grounded-sketch.ts',
		hold: 0,
		// A terrain, its shadows and the objects' longer shader take a software GPU over a minute.
		timeoutSeconds: 150,
	},
	// The same stones close up in a low sun, whose steep feet must not catch more light than the ground
	// beside them.
	{
		name: 'grounded-low-sun',
		sketch: 'tests/pages/sketches/grounded-sketch.ts?view=stone&sun=low',
		hold: 0,
		// A terrain, its shadows and the objects' longer shader take a software GPU over a minute.
		timeoutSeconds: 150,
	},
	// Bricks and paving whose joints have depth from a height map alone, under a low sun, drawn by a
	// surface function through the shader library's relief module, head on, from the side and nearly
	// along the wall. A correct picture shows sunk joints with soft shade on the side away from the
	// sun, and the post's shadow keeps one tone where it crosses a joint.
	{
		name: 'relief-march-front',
		sketch: 'tests/pages/sketches/relief-march-sketch.ts?view=front',
		hold: 0,
		size: [640, 360],
	},
	{
		name: 'relief-march-side',
		sketch: 'tests/pages/sketches/relief-march-sketch.ts?view=side',
		hold: 0,
		size: [640, 360],
	},
	{
		name: 'relief-march-graze',
		sketch: 'tests/pages/sketches/relief-march-sketch.ts?view=graze',
		hold: 0,
		size: [640, 360],
	},
	// The same wall with its texture coordinates turned by a quarter: the light must still fall into the
	// joints from the sun's side.
	{
		name: 'relief-march-turned',
		sketch: 'tests/pages/sketches/relief-march-sketch.ts?view=side&turn=on',
		hold: 0,
		size: [640, 360],
	},
	// The same maps on the standard material, whose parallax marches in the same way.
	{
		name: 'relief-march-standard',
		sketch: 'tests/pages/sketches/relief-march-sketch.ts?view=side&surface=standard',
		hold: 0,
		size: [640, 360],
	},
	// The same seen nearly along the wall. The view ray's steps meet the edge of a brick a little
	// below its face, and the march to the sun must start at the face. A march that starts lower puts
	// dotted black lines on the bricks, in about 0.12% of the pixels.
	{
		name: 'relief-march-standard-graze',
		sketch: 'tests/pages/sketches/relief-march-sketch.ts?view=graze&surface=standard',
		hold: 0,
		size: [640, 360],
		tolerance: { threshold: 0.02, maxDiffRatio: 0.0005 },
	},
	// Rounded stones with a normal map, under a sun nearly in the wall's plane. The relief's own shade
	// fades out there, so the stones' sides that face the sun stay lit.
	{
		name: 'relief-march-standard-low',
		sketch:
			'tests/pages/sketches/relief-march-sketch.ts?view=side&surface=standard&stones=round&sun=low',
		hold: 0,
		size: [640, 360],
		tolerance: { threshold: 0.02, maxDiffRatio: 0.002 },
	},
	// Bands of floor that let a part of the sun's light through, under a wall's wide soft shadow. A
	// correct picture takes the smaller of the two at each place.
	{
		name: 'surface-sunlight',
		sketch: 'tests/pages/sketches/surface-sunlight-sketch.ts',
		hold: 0,
		size: [480, 270],
		tolerance: { threshold: 0.03, maxDiffRatio: 0.002 },
	},
	// Far hills at the Low preset's split, lit from the normal map baked over the ground: a block's
	// cells there span the ground's small folds, so the block's own vertices lose them. A correct
	// picture carries those folds as bands of light and shade across each coarse block, on the
	// slopes that face the sun and the slopes that turn from it. A bake that stores the slope on the
	// wrong axis, or with the wrong sign, lights the hills from another direction and cannot match
	// this picture, while a comparison with the same scene in vertex normals still passes because
	// either bake moves the picture. The bake moves many pixels by a few steps, which the default
	// threshold does not count: at a threshold that counts them, a wrong bake moves about 1.8 per
	// cent of the frame, and the default bar would pass it.
	{
		name: 'terrain-baked-normals',
		sketch: 'tests/pages/sketches/terrain-sketch.ts?normals=baked&coarse=on',
		switches: ['preset=low'],
		hold: 1,
		tolerance: { threshold: 0.02, maxDiffRatio: 0.002 },
		// The software GPU rounds the same pixels a step apart on another machine, so it may count
		// more of them. A wrong bake still moves about 1.8 per cent of the frame.
		swiftShaderTolerance: { threshold: 0.02, maxDiffRatio: 0.005 },
	},
	// The first grass picture: a hill of tufts grown by the add-on, placed and tinted by integer
	// hash, drawn as one band. The blades read the wind add-on's field, which this picture holds
	// still; the camera and the light are fixed, so two runs draw the same frame.
	{
		name: 'vegetation-grass',
		sketch: 'tests/pages/sketches/vegetation-grass-sketch.ts',
		hold: 1,
		size: [1280, 720],
		// The software GPU draws the hill's shadow pass slowly, so it takes the thinner preset.
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 300,
	},
	// Clouds shade the hill: the grass, whose own material moves its vertices, and the ground under it
	// must show the same patches with no step between them.
	{
		name: 'cloud-shadows-grass',
		sketch: 'tests/pages/sketches/vegetation-grass-sketch.ts?clouds',
		hold: 1,
		size: [1280, 720],
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 180,
	},
	// The hill with the casting sun, for the pair that measures what the sun's contact shadows and
	// screen-space bounce light buy: both keep ambient occlusion's three passes, which cost about
	// 43 ms of the base frame on the Tab A9 Plus. The two entries differ only in `contact=off` and
	// `bounce=off`, and on a Mac their drawings are pixel for pixel the same.
	{
		name: 'vegetation-grass-contact',
		sketch: 'tests/pages/sketches/vegetation-grass-sketch.ts',
		switches: ['shadows'],
		// The casting sun changes nothing in this picture, so it draws the base hill's image.
		reference: 'vegetation-grass',
		hold: 1,
		size: [1280, 720],
		// The software GPU draws the hill's shadow pass slowly, so it takes the thinner preset.
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 300,
	},
	{
		name: 'vegetation-grass-contact-bounce-off',
		sketch: 'tests/pages/sketches/vegetation-grass-sketch.ts',
		switches: ['shadows', 'contact=off', 'bounce=off'],
		// The two effects change nothing in this picture, so it draws the base hill's image.
		reference: 'vegetation-grass',
		hold: 1,
		size: [1280, 720],
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 300,
	},
	// The same hill at a low sun, where the near cascades take the grass's shadows. The blade list
	// writes the count that the engine copies into each shadow view, so a shadow view that drew the
	// capacity, or none of it, changes the picture.
	{
		name: 'vegetation-grass-shadow',
		sketch: 'tests/pages/sketches/vegetation-grass-shadow-sketch.ts',
		hold: 1,
		size: [1280, 720],
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 300,
	},
	// Light through the blades: a low sun stands behind a small field on black ground, so the picture
	// is the glow and almost nothing else. The blades are one saturated blue, so a glow of another
	// color shows. A wall between the sun and the field takes the glow from the right half, so light
	// that skips the sun's shadow shows too. The sun in front leaves the field's light, and one tuft
	// from close by shows the glow at its tips more than at its roots. The nearest blades shine by
	// their own side, and the thin far ones by one direction for them all.
	{
		name: 'grass-backlight',
		sketch: 'tests/pages/sketches/grass-backlight-sketch.ts?side=behind',
		hold: 0.2,
		size: [640, 360],
		// Smoothed edges would blend the thin blades with the black behind them.
		switches: ['aa=none'],
	},
	{
		name: 'grass-backlight-wall',
		sketch: 'tests/pages/sketches/grass-backlight-sketch.ts?side=behind&wall',
		hold: 0.2,
		size: [640, 360],
		switches: ['aa=none'],
	},
	{
		name: 'grass-backlight-front',
		sketch: 'tests/pages/sketches/grass-backlight-sketch.ts?side=front',
		hold: 0.2,
		size: [640, 360],
		switches: ['aa=none'],
	},
	{
		name: 'grass-backlight-tuft',
		sketch: 'tests/pages/sketches/grass-backlight-sketch.ts?side=behind&view=tuft',
		hold: 0.2,
		size: [640, 360],
		switches: ['aa=none'],
	},
	// The wind add-on's own page: a field of cards that reads the air at each vertex. A gust
	// crosses the field between the first hold and the second, so the pairs change where the gust
	// has reached. The part test draws the same page with the gust and the swirl taken out, from the
	// drawings it makes itself. The wake has no reference picture here: its trail is only meaningful
	// against a control, so `tests/image/wind-wake.spec.ts` holds two pages at the same time and
	// compares the one that pushes the air with the one that turns `?push=0`.
	{
		name: 'wind-cards',
		sketch: 'packages/wind/page/sketch.ts?camera=still',
		hold: 1,
		size: [480, 270],
		// The cards cast shadows that sway with them, and the software GPU takes its time with them.
		timeoutSeconds: 180,
	},
	// The page's look witness: the same cards held at 1.2 s with the body stopped, so they stand
	// turned along the solved field. It replaces the wake's six pictures, which said nothing without
	// a control; the wake is measured against its own control instead.
	{
		name: 'wind-page',
		sketch: 'packages/wind/page/sketch.ts?camera=still&still=1',
		hold: 1.2,
		size: [480, 270],
		timeoutSeconds: 180,
	},
	{
		name: 'wind-cards-later',
		sketch: 'packages/wind/page/sketch.ts?camera=still',
		hold: 1.6,
		size: [480, 270],
		timeoutSeconds: 180,
	},
	// The cloth add-on's five kinds of piece. The solver moves the near ones, and the wind bend the far
	// ones. A camera that goes out hands each piece from the solver to the bend, so the picture is the
	// one of a camera that stood far from the start. A camera that comes back hands them over the
	// other way, and each piece has had two seconds in the solver.
	{
		name: 'cloth-near',
		sketch: 'packages/cloth/page/sketch.ts',
		hold: 2,
		size: [480, 270],
		modes: ALL_MODES,
		timeoutSeconds: 180,
	},
	{
		name: 'cloth-far',
		sketch: 'packages/cloth/page/sketch.ts?camera=far',
		hold: 3,
		size: [480, 270],
		timeoutSeconds: 180,
	},
	{
		name: 'cloth-near-to-far',
		sketch: 'packages/cloth/page/sketch.ts?camera=out',
		hold: 3,
		size: [480, 270],
		timeoutSeconds: 180,
		reference: 'cloth-far',
	},
	{
		name: 'cloth-far-to-near',
		sketch: 'packages/cloth/page/sketch.ts?camera=back',
		hold: 3,
		size: [480, 270],
		timeoutSeconds: 180,
	},
	// The solved and the bent shape both give the frame before, so the cloth moves in the motion view.
	{
		name: 'cloth-motion',
		sketch: 'packages/cloth/page/sketch.ts?view=motion&only=flag&speed=14',
		hold: 2,
		size: [480, 270],
		timeoutSeconds: 180,
	},
	// Impostors of the impostors add-on: cards far from the world's origin, each blending the three
	// atlas views nearest its direction to the eye and lit by the sun from the normal the surface
	// atlas stores, and a merged row of a plain, a turned and a mirrored panel, which draws only
	// when the merge reverses the mirrored copy's winding. The colours run around the direction
	// their views were drawn from, so a card's colour shows the views it blends.
	{
		name: 'impostors',
		sketch: 'tests/pages/sketches/impostors-sketch.ts',
		hold: 0,
	},
	// A turned pine beside its own card, three times: the near mesh and the card that a bake made
	// from it, turned by the same angle. The two must show the same side of the crown and the same
	// light, which is the card's turn and its normal's frame working. The second test moves the sun
	// behind the row, so a lit pair turns dark, which a card baked with its own light could not do.
	{
		name: 'impostor-turn',
		sketch: 'tests/pages/sketches/impostor-turn-sketch.ts',
		hold: 0,
		size: [480, 270],
	},
	{
		name: 'impostor-turn-sun-back',
		sketch: 'tests/pages/sketches/impostor-turn-sketch.ts?sun=back',
		hold: 0,
		size: [480, 270],
	},
	// The same pairs with the camera on a ring 65 degrees around the row, so every card sees the eye
	// far from the world's forward. A card that turned its stored normal and its view by the
	// camera's frame would light a different side of the crown here than its own mesh does.
	{
		name: 'impostor-turn-azimuth',
		sketch: 'tests/pages/sketches/impostor-turn-sketch.ts?azimuth=65',
		hold: 0,
		size: [480, 270],
	},
	// One leaned pine beside its own card, whose crown is not symmetric, seen from 90 degrees around
	// the pair. The tree and its card are turned by the same angle, so the pair must show the same
	// lit and dark sides. A card that turned its stored normal with the camera's own frame lights
	// the opposite side here, where the camera's azimuth and the tree's turn add up.
	{
		name: 'impostor-turn-lean-azimuth',
		sketch: 'tests/pages/sketches/impostor-turn-lean-sketch.ts?azimuth=90',
		hold: 0,
		size: [480, 270],
	},
	// A row of turned pines inside the hand-over band: each draws as its mesh and as its card at the
	// same place, the card shows the turn that its tree has, the mesh's pixels dither out over the
	// card's full crown, and the background must not show through the crown where both could drop a
	// pixel.
	{
		name: 'impostor-handover',
		sketch: 'tests/pages/sketches/impostor-handover-sketch.ts',
		hold: 0,
		size: [480, 270],
	},
	// A row of cards beside their shadows: the cards stand on a ground plane and cast the sun's
	// shadow through a batch that only the light draws. The shadow has the crown's shape, and each
	// card is lit where the sun reaches it, because its shadow lookup reads the surface that its
	// stored depth shows rather than its own plane.
	{
		name: 'impostor-shadow',
		sketch: 'tests/pages/sketches/impostor-shadow-sketch.ts',
		hold: 0,
		size: [480, 270],
	},
	// A sprite batch with an origin: eight cards, one per frame of a four column, two row atlas of
	// flat colors, standing around an origin far from the world's. Each card must draw its own cell,
	// so the picture holds eight cell colors in order. The second test draws the same cards at their
	// world positions with no origin, which must change nothing but the precision of the positions.
	{
		name: 'sprite-origin',
		page: 'tests/pages/sprite-origin.html',
		size: [320, 180],
		hold: 0,
	},
	{
		name: 'sprite-origin-no-origin',
		page: 'tests/pages/sprite-origin.html',
		switches: ['origin=off'],
		size: [320, 180],
		hold: 0,
		// The origin only changes the precision of the positions, so this draws the same picture.
		reference: 'sprite-origin',
	},
	// Points: opaque squares sized in world units at several depths, cut-out and see-through discs
	// of a map, and squares sized in pixels. The parity test compares it with three.js's Points and
	// PointsMaterial.
	{
		name: 'points',
		sketch: 'tests/pages/sketches/points-sketch.ts',
		hold: 0,
		size: [POINT_IMAGE.width, POINT_IMAGE.height],
	},
	// A point cloud that an add-on declares with a feature description: an opaque cloud of discs
	// behind a blended cloud of soft discs. Each draw gives its WGSL, its vertex format, its uniforms
	// and the description's frame point and order, so every thread mode must draw the same picture.
	{
		name: 'feature-draw',
		sketch: 'tests/pages/sketches/feature-draw-sketch.ts',
		hold: 0,
		modes: ALL_MODES,
	},
	// An add-on's draw whose instance count the GPU writes: a field of quads that the page fills,
	// which every GPU path and thread mode must draw the same. WebGPU takes the count through the
	// engine's copy into the indirect draw; WebGL2 draws an instance batch of the same rows.
	{
		name: 'feature-instances',
		sketch: 'tests/pages/sketches/feature-instances-sketch.ts',
		hold: 0,
		modes: ALL_MODES,
	},
	// The compute-side proof of an instance draw: the page fills nothing, and a compute shader
	// writes 42 instance rows and the draw's count. The picture shows exactly those 42 quads, so
	// the count and the rows that the GPU wrote are the ones drawn. WebGL2 has no compute pass.
	{
		name: 'feature-instances-compute',
		sketch: 'tests/pages/sketches/feature-instances-compute-sketch.ts',
		hold: 0,
		tiers: ['webgpu', 'compat'],
	},
	// The shadow-side proof of an instance draw: the compute shader fills the whole capacity of
	// discs and counts 42, the page sets the count to the capacity, and the ground's shadows show
	// 42 discs. A shadow view that drew the page's count would fill the empty corner too.
	{
		name: 'feature-instances-shadow',
		sketch: 'tests/pages/sketches/feature-instances-shadow-sketch.ts',
		hold: 0,
		tiers: ['webgpu', 'compat'],
	},
	// A compute pass's storage texture, which a material samples in the same frame: four colored
	// quadrants. WebGPU runs the compute shader, and WebGL2 its fragment form, so the two paths
	// must draw the same picture.
	{
		name: 'compute-pass',
		sketch: 'tests/pages/sketches/compute-pass-sketch.ts',
		hold: 0,
		tiers: ['webgpu', 'webgl2'],
	},
	// A custom material's vertex offset that reads the texture of a compute pass, in the main view
	// and in its shadow: the pass steps from its old value to its held one at the hold time, so a
	// pass that ran after the shadow pass leaves the shadow a metre behind the box. WebGL2 runs the
	// pass's fragment form, which writes the same texture.
	{
		name: 'compute-vertex-offset',
		sketch: 'tests/pages/sketches/compute-vertex-offset-sketch.ts',
		hold: 0.5,
		tiers: ['webgpu', 'webgl2'],
	},
	// Gaussian splats from an SPZ file that the sketch makes: a knot of splats above a ground, with a
	// bar in front of part of it, so the picture shows the splats hiding behind a mesh and fading where
	// they meet the ground. The selection runs on a job worker before the held frame draws. The
	// software GPU captures this whole cloud slowly: its page publishes the image past the default
	// minute while other builds run, so the run waits three minutes.
	{
		name: 'splats',
		sketch: 'tests/pages/sketches/splats-sketch.ts',
		hold: 0,
		timeoutSeconds: 180,
		modes: ALL_MODES,
	},
	// The same cloud with the budget capped, so fewer splats draw: the worker keeps the most
	// important prefix of each chunk, and the picture must differ from the whole cloud's.
	{
		name: 'splats-budget',
		sketch: 'tests/pages/sketches/splats-sketch.ts?budget=9000',
		hold: 0,
		modes: ALL_MODES,
	},
	// The same add-on's glTF reader: a model that carries KHR_gaussian_splatting, which the add-on
	// reads as its module loads. Its splats draw in the file's order inside each part.
	{
		name: 'splats-gltf',
		sketch: 'tests/pages/sketches/splats-gltf-sketch.ts',
		hold: 0,
		modes: ALL_MODES,
	},
	// 100,000 sprites of a dynamic batch in one draw: a field of them seen from above, and a row of
	// sprites sized in pixels whose centers lie outside the view. It holds its first frame, and takes
	// S1's limit: SwiftShader draws 100,000 rows on WebGPU in tens of seconds.
	{
		name: 'sprites-100k',
		sketch: 'tests/pages/sketches/sprites-many-sketch.ts',
		hold: 0,
		timeoutSeconds: 90,
	},
	// Decals on a wall and on the floor, whose depth bias makes them win the depth test everywhere.
	// WebGL2's other depth modes store depth another way round, and must draw the same image.
	{
		name: 'depth-bias',
		sketch: 'tests/pages/sketches/depth-bias-sketch.ts',
		hold: 0,
		size: [480, 270],
	},
	...(['standard', 'reversed-gl'] as const).map(
		(depth): ImageTest => ({
			name: `depth-bias-${depth}`,
			sketch: 'tests/pages/sketches/depth-bias-sketch.ts',
			hold: 0,
			size: [480, 270],
			tiers: ['webgl2'],
			switches: [`depth=${depth}`],
			reference: 'depth-bias',
		}),
	),
	// See-through planes and a sphere, created nearest first, which must draw farthest first with
	// normal blending. The parity test compares it with three.js's transparent materials.
	{
		name: 'transparency',
		sketch: 'tests/pages/sketches/transparency-sketch.ts',
		hold: 0,
		size: [GLASS_IMAGE.width, GLASS_IMAGE.height],
	},
	// Double-sided see-through solids: each draws its back faces before its front faces, and an
	// open tube draws both in one draw with forceSinglePass. The parity test compares it with
	// three.js's DoubleSide materials.
	{
		name: 'transparency-solids',
		sketch: 'tests/pages/sketches/transparency-solids-sketch.ts',
		hold: 0,
		size: [GLASS_IMAGE.width, GLASS_IMAGE.height],
	},
	// The same scene with custom materials on the lit planes and the sphere, whose surface function
	// keeps the standard look: they blend as the standard material does, so the references are
	// copies of the transparency test's.
	{
		name: 'transparency-custom',
		sketch: 'tests/pages/sketches/transparency-sketch.ts?custom',
		hold: 0,
		size: [GLASS_IMAGE.width, GLASS_IMAGE.height],
		samePicture: 'transparency',
	},
	// A smooth, a rough and a tinted glass ball let the striped wall behind them through, from the
	// copy of the opaque objects' color. The parity test compares it with three.js's
	// MeshPhysicalMaterial transmission, and the transmission spec checks how each ball bends and
	// blurs the stripes.
	{
		name: 'transmission',
		sketch: TRANSMISSION_SKETCH,
		hold: 0,
		size: [TRANSMISSION_IMAGE.width, TRANSMISSION_IMAGE.height],
	},
	// The same balls with a custom material whose surface function sets the transmission: they
	// draw as the standard material does, so the references are copies of the transmission test's.
	{
		name: 'transmission-custom',
		sketch: `${TRANSMISSION_SKETCH}?custom`,
		hold: 0,
		size: [TRANSMISSION_IMAGE.width, TRANSMISSION_IMAGE.height],
		reference: 'transmission',
	},
	// A blended pane in front of the balls draws over them in the same pass, sorted back to front.
	{
		name: 'transmission-blend',
		sketch: `${TRANSMISSION_SKETCH}?blend`,
		hold: 0,
		size: [TRANSMISSION_IMAGE.width, TRANSMISSION_IMAGE.height],
	},
	// The balls' transmission and thickness vary across them, from the two maps that keep row slots
	// beside the specular maps: bands of the transmission map's red and bands of the thickness
	// map's green. A software GPU builds these shaders slowly.
	{
		name: 'transmission-maps',
		sketch: `${TRANSMISSION_SKETCH}?maps`,
		hold: 0,
		size: [TRANSMISSION_IMAGE.width, TRANSMISSION_IMAGE.height],
		timeoutSeconds: 60,
	},
	// The same balls with a specular intensity map in the same texture array, lit by the built-in
	// room whose reflection its bands vary: each map keeps its own row slot, so a build that drops
	// either one draws a different picture. A software GPU builds these shaders slowly.
	{
		name: 'transmission-specular',
		sketch: `${TRANSMISSION_SKETCH}?maps&specular&env`,
		hold: 0,
		size: [TRANSMISSION_IMAGE.width, TRANSMISSION_IMAGE.height],
		timeoutSeconds: 60,
	},
	// Clear water over a bed of stones: the bed shows through the water, bent by its ripples.
	{ name: 'transmission-water', sketch: TRANSMISSION_WATER_SKETCH, hold: 0 },
	// A post in front of thick clear water, where the water's bent rays land on the post: the post's
	// color must not show in the water beyond it.
	{
		name: 'transmission-in-front',
		sketch: 'tests/pages/sketches/transmission-in-front-sketch.ts',
		hold: 0,
	},
	// Objects at scale -1 beside the same surfaces with their vertices mirrored at scale 1: sheets,
	// a normal map, a mask, a custom material, spheres, batches of both signs, blended boxes, a
	// shadow and a mirror. The two of each pair look the same, and a lost mirror darkens the left
	// one, shows its inside or hides it.
	{
		name: 'negative-scale',
		sketch: 'tests/pages/sketches/negative-scale-sketch.ts',
		hold: 0,
		size: [640, 360],
		timeoutSeconds: 60,
	},
	// Four panels with a low sun behind them let 0, 1/3, 2/3 and all of their diffuse light through
	// to the camera's side (glTF's diffuse transmission). A box's shadow shows through the last
	// panel, and an orange lamp lights the second from behind. The translucency spec measures each.
	// The first use of these shaders compiles slowly on SwiftShader: on a Mac, with six tests at
	// once, four of eighteen runs passed 30 s, so the tests take 60 s.
	{
		name: 'translucency',
		sketch: TRANSLUCENCY_SKETCH,
		hold: 0,
		size: [640, 360],
		timeoutSeconds: 60,
	},
	// The same panels with a custom material whose surface function sets the diffuse transmission:
	// they draw as the standard material does, so the references are copies of the first test's.
	{
		name: 'translucency-custom',
		sketch: `${TRANSLUCENCY_SKETCH}?custom`,
		hold: 0,
		size: [640, 360],
		timeoutSeconds: 60,
		reference: 'translucency',
	},
	// The last panel's diffuse transmission map and color map in stripes, a thick red volume that
	// tints the light through every panel, and masked leaf cards with alpha to coverage, whose cut
	// outlines cast shadows.
	{
		name: 'translucency-maps',
		sketch: `${TRANSLUCENCY_SKETCH}?maps`,
		hold: 0,
		size: [640, 360],
		timeoutSeconds: 60,
	},
	{
		name: 'translucency-volume',
		sketch: `${TRANSLUCENCY_SKETCH}?volume`,
		hold: 0,
		size: [640, 360],
		timeoutSeconds: 60,
	},
	{
		name: 'translucency-leaves',
		sketch: `${TRANSLUCENCY_SKETCH}?leaves`,
		hold: 0,
		size: [640, 360],
		timeoutSeconds: 60,
	},
	// The subsurface blur of skin: two panels of one skin tone in a low sun, plain on the left and
	// with a scatter radius on the right, crossed by a bar's shadow. The right panel's light spreads
	// into the shadow, redder, and a box in front of it takes no blur. The sketch gives the blur 17
	// taps on every tier. The subsurface spec measures each effect.
	{ name: 'subsurface', sketch: SUBSURFACE_SKETCH, hold: 0, size: [640, 360], timeoutSeconds: 60 },
	// The same scene without taps: neither panel blurs.
	{
		name: 'subsurface-off',
		sketch: `${SUBSURFACE_SKETCH}?off`,
		hold: 0,
		size: [640, 360],
		timeoutSeconds: 60,
	},
	// Both panels with a base color map of fine stripes, which the skin's blur softens: the skin
	// pass's builds with maps.
	{
		name: 'subsurface-maps',
		sketch: `${SUBSURFACE_SKETCH}?maps`,
		hold: 0,
		size: [640, 360],
		timeoutSeconds: 60,
	},
	// The lookup form, which draws light under the surface where the blur has no taps: a plain and a
	// scattering sphere, and an opaque and a back-lit panel, under a sun and a point light. The
	// lookup spec measures them, and compares the lookup with the blur.
	{
		name: 'subsurface-lookup',
		sketch: 'tests/pages/sketches/subsurface-lut-sketch.ts?cluster=1&maps=1',
		switches: ['preset=low'],
		hold: 0,
		size: [640, 360],
		timeoutSeconds: 60,
	},
	// Half the render size, which the skin pass and the blur draw into the corner of their targets.
	{
		name: 'subsurface-scale-50',
		sketch: `${SUBSURFACE_SKETCH}?scale=0.5`,
		hold: 0,
		size: [640, 360],
		timeoutSeconds: 60,
	},
	// Clear coats over car paint and sheens over velvet, their maps, and a wet stone whose surface
	// function sets its coat, in the room's light. The layers spec checks that layers turned off
	// draw as no layers do. A software GPU builds the layers' shaders and the room slowly, which
	// took this page past sixty seconds on seven runs in a row, so it has the time car paint has.
	{ name: 'coat-sheen', sketch: COAT_SHEEN_SKETCH, hold: 0, timeoutSeconds: 120 },
	// The coated and sheened balls with a custom material that keeps the default surface: they
	// draw as the standard material does, so the references are copies of the coat-sheen test's.
	{
		name: 'coat-sheen-custom',
		sketch: `${COAT_SHEEN_SKETCH}?custom`,
		hold: 0,
		reference: 'coat-sheen',
		timeoutSeconds: 120,
	},
	// Car paint: a metallic body with filtered flakes and panel seams, and the same body with each
	// part left out or with a carbon weave whose tows stretch their highlight. The paint spec
	// checks that each part changes the image. A software GPU builds a custom shader and the room
	// slowly.
	{ name: 'car-paint', sketch: CAR_PAINT_SKETCH, hold: 0, timeoutSeconds: 120 },
	// The facades add-on: a wall of lit rooms seen close and in parallax, the same wall from far
	// enough that the far fallback takes over, and a held frame partway through the power-on wave.
	// The facades spec checks that the rooms' furniture, the blinds and the wave each change the
	// image. A software GPU builds a custom shader and the wall pages slowly.
	{ name: 'facades', sketch: FACADES_SKETCH, hold: 1, timeoutSeconds: 120 },
	{ name: 'facades-far', sketch: `${FACADES_SKETCH}?far`, hold: 1, timeoutSeconds: 120 },
	{ name: 'facades-wave', sketch: `${FACADES_SKETCH}?wave`, hold: 0.35, timeoutSeconds: 120 },
	{ name: 'facades-close', sketch: `${FACADES_SKETCH}?close`, hold: 1, timeoutSeconds: 120 },
	{
		name: 'car-paint-no-flakes',
		sketch: `${CAR_PAINT_SKETCH}?flakes=off`,
		hold: 0,
		timeoutSeconds: 120,
	},
	{
		name: 'car-paint-no-seams',
		sketch: `${CAR_PAINT_SKETCH}?seams=off`,
		hold: 0,
		timeoutSeconds: 120,
	},
	{
		name: 'car-paint-weave',
		sketch: `${CAR_PAINT_SKETCH}?weave=on`,
		hold: 0,
		timeoutSeconds: 120,
	},
	// The paint lit by a spot where its point light stood. The spot's lobe must light the body and
	// its flakes as the point light's does, so the image is the first test's within a step.
	{
		name: 'car-paint-spot',
		sketch: `${CAR_PAINT_SKETCH}?spot=on`,
		hold: 0,
		timeoutSeconds: 120,
		reference: 'car-paint',
		tolerance: { maxDiffRatio: 0.005 },
	},
	// The weather add-on: the wet ground with its puddles, ripple rings and planar mirror, the
	// windshield drops on a canopy in front, and the splashes and steam from the particles add-on.
	// The scene is small and fixed, so the software GPU draws it quickly.
	{
		name: 'weather',
		sketch: 'tests/pages/sketches/weather-cost-sketch.ts?mirror=1&show=1',
		hold: 1,
		size: [640, 360],
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 120,
	},
	// Weighted blending: crossing panes of glass and overlapping puffs blend in any order in the
	// camera's weighted layer, over a pane of normal blending.
	{ name: 'weighted', sketch: WEIGHTED_SKETCH, hold: 0, size: [480, 270] },
	// The same surfaces in the reverse render order draw the same image, so the references are
	// copies of the weighted test's.
	{
		name: 'weighted-reverse',
		sketch: `${WEIGHTED_SKETCH}?reverse`,
		hold: 0,
		size: [480, 270],
		reference: 'weighted',
	},
	// Moment transparency: the same five panes at different depths, blended back to front by the
	// sorted pass, by the weighted blending, and by the moment layer. The spec compares both
	// approximations with the sorted image.
	{
		name: 'moment-sorted',
		sketch: `${MOMENT_SKETCH}?mode=sorted`,
		switches: ['antialias=none'],
		hold: 0,
		size: [480, 270],
	},
	{
		name: 'moment-weighted',
		sketch: `${MOMENT_SKETCH}?mode=weighted`,
		switches: ['antialias=none'],
		hold: 0,
		size: [480, 270],
	},
	{
		name: 'moment-layer',
		sketch: `${MOMENT_SKETCH}?mode=moment`,
		switches: ['antialias=none', 'moments=on'],
		hold: 0,
		size: [480, 270],
	},
	// The model's range: the same five panes spread from one to thirty metres from the camera, each
	// sized to keep its place on screen.
	{
		name: 'moment-spread-sorted',
		sketch: `${MOMENT_SKETCH}?mode=sorted&spread=1`,
		switches: ['antialias=none'],
		hold: 0,
		size: [480, 270],
	},
	{
		name: 'moment-spread-weighted',
		sketch: `${MOMENT_SKETCH}?mode=weighted&spread=1`,
		switches: ['antialias=none'],
		hold: 0,
		size: [480, 270],
	},
	{
		name: 'moment-spread-layer',
		sketch: `${MOMENT_SKETCH}?mode=moment&spread=1`,
		switches: ['antialias=none', 'moments=on'],
		hold: 0,
		size: [480, 270],
	},
	// The same layer with the panes added in the opposite order: the moment layer's draws depend on
	// no order, so the two images agree.
	{
		name: 'moment-layer-reverse',
		sketch: `${MOMENT_SKETCH}?mode=moment&order=reverse`,
		switches: ['antialias=none', 'moments=on'],
		hold: 0,
		size: [480, 270],
		// The panes added in the opposite order draw the layer's own picture: the store sums
		// without regard to the order, which is the property that the test proves.
		samePicture: 'moment-layer',
	},
	// Decals on a stone yard: a scorch mark, road paint through a ball's shadow, a puddle under a
	// point light, cracks on a wall, moss that fades up the ball's side, and a batch of mud
	// splashes that row colors tint and fade. The decals spec compares places with the bare yard.
	{ name: 'decals', sketch: DECALS_SKETCH, hold: 0, size: [640, 360] },
	// Decals that change the surface under them, on a checker wall in light fog: a multiply decal, a
	// gloss decal and a stain, beside bare wall. The film must not add the fog's light once more.
	{
		name: 'decal-modes',
		sketch: 'tests/pages/sketches/decal-modes-sketch.ts',
		hold: 0,
		size: [640, 360],
	},
	// The shadow of a hill past the last shadow cascade, which only the terrain's height map can cast:
	// across the valley floor, and through volumetric fog. Each has a view whose cascades end inside
	// that shadow, where a hidden box shades the same place in the shadow maps. The dark must not
	// lighten where the cascades hand over to the height map.
	...['floor', 'floor-band', 'air', 'air-band'].map(
		(view): ImageTest => ({
			name: `far-hill-${view}`,
			sketch: `tests/pages/sketches/far-hill-sketch.ts?view=${view}`,
			hold: 0,
			size: [640, 360],
		}),
	),
	// Fog without a color over walls at 12, 35, 80 and 300 m, against a sun 6 degrees up. The near walls
	// stay dark: the haze over them holds to the sky's mean light. The far wall meets the bright sky.
	{
		name: 'fog-sky-steps',
		sketch: 'tests/pages/sketches/fog-sky-sketch.ts?fog=on&steps=1&elev=6',
		hold: 0,
		size: [640, 360],
	},
	// Additive and multiply blending, a batch of blended quads sorted row by row, render order,
	// a surface without the depth test, and a glow map with straight and premultiplied colors.
	{
		name: 'blending',
		sketch: 'tests/pages/sketches/blending-sketch.ts',
		hold: 0,
		size: [480, 270],
	},
	// Orbit controls after the controls test's drags, made through the controls' own calls. The
	// controls test must draw this image after it makes the drags with Playwright.
	{ name: 'controls', sketch: 'tests/pages/sketches/controls-sketch.ts?moved', hold: 0 },
	// Two surfaces 1 cm apart at each distance from 1 m to 10 km, in each GPU path's own depth mode.
	// The page paints each pixel where the farther surface shows through as the nearer one, and
	// publishes their count. The engine must draw the depth it chose, no mode may fight up to 40 m,
	// and the farther surface must win the ties of the tie tile.
	{
		name: 'depth-precision',
		...DEPTH_PAGE,
		expect: { drewAsked: true, tiesWon: true, apartNear: true },
	},
	// The same scene in each depth mode that ?depth= forces on WebGL2, which paints to the same image.
	// A browser without EXT_clip_control draws reversed depth in WebGL2's range. Standard depth and
	// reversed depth in that range lose the surfaces somewhere farther than 40 m on every GPU.
	...DEPTH_MODES.map(
		(depth): ImageTest => ({
			name: `depth-precision-${depth}`,
			...DEPTH_PAGE,
			tiers: ['webgl2'],
			switches: [`depth=${depth}`],
			reference: 'depth-precision',
			expect: {
				drewAsked: true,
				tiesWon: true,
				apartNear: true,
				...(depth !== 'reversed' && { fights: true }),
			},
		}),
	),
	// Each demo in examples/, held at the demo's time. The showcase demos (Creek, Island and
	// Skyway) have no picture test: the owner ruled them out of the tests on 29 Dec, since their
	// scenes are too heavy and the smaller demos cover the engine's features.
	...DEMOS.filter((demo) => demo.group !== 'Showcase').map(demoTest),
	// The hero demo at both tile sizes. The car stands in the same place and its shadow falls the
	// same way; the larger tile draws its edge sharper, which shows that the detail the preset pays
	// for is kept, not smeared. The demo's own test, `demo-hero-shadow`, draws High at the preset's
	// 2,048-texel tile and its three cascades of 2,048 texels on the real GPU. `demo-hero-shadow-ultra`
	// names the largest tile and the Ultra preset's four cascades of 4,096 texels on the real GPU.
	// Compatibility mode runs Medium at most, where the demo's own test draws the 2,048-texel hero
	// tile and three cascades of 2,048 texels. The ultra test raises the page's shadow memory to
	// 96 MiB on every tier, so there its 4,096-texel hero tile draws whole beside Medium's three
	// cascades, 88 MiB in all; Medium's own 72 MiB would halve the tile to 2,048 and repeat the
	// demo's picture. Ultra's own limit is none, so the raise changes nothing there.
	// On the software GPU the three draw different tiles at different presets: the demo's own test
	// takes Medium without MSAA, with its 2,048-texel hero tile and three cascades of 2,048 texels
	// (D-592); `demo-hero-shadow-tile-1024` takes Low, with the 1,024-texel tile and two cascades of
	// 1,024; and the ultra test takes Low with the page's shadow memory limit raised to 72 MiB, so
	// that its 4,096-texel hero tile draws whole beside Low's 4 MiB of cascades. The tile's one atlas
	// layer takes 64 MiB, and Low's own limit of 16 MiB would halve it to 1,024, which would repeat
	// the 1,024 test's picture (D-591).
	{
		name: 'demo-hero-shadow-tile-1024',
		sketch: 'examples/hero-shadow/sketch.ts?heroTile=1024',
		switches: [HERO_LEAVES_OUT],
		size: HERO_SIZE,
		hold: 1,
		swiftShaderSwitches: ['preset=low'],
		timeoutSeconds: 60,
	},
	{
		name: 'demo-hero-shadow-ultra',
		sketch: 'examples/hero-shadow/sketch.ts?heroTile=4096',
		switches: ['preset=ultra', 'shadowMemoryMiB=96', HERO_LEAVES_OUT],
		size: HERO_SIZE,
		hold: 1,
		swiftShaderSwitches: ['preset=low', 'shadowMemoryMiB=72'],
		timeoutSeconds: 60,
	},
	// The objects demo's Look button, which a held frame cannot press: the same stage and time with
	// one material over every mesh of the main pass, so each crate keeps its shape and its place.
	{
		name: 'demo-objects-one-material',
		sketch: 'examples/objects/sketch.ts?look=one',
		hold: 2.5,
		timeoutSeconds: 60,
	},
	// Each comparison with three.js, held at its time and count, in each engine. Each engine draws its
	// own references: the owner reviews the two frames side by side, as each draws each effect with
	// its own technique for the same look.
	...COMPARISONS.flatMap((comparison) =>
		(['null3d', 'threejs'] as const).map((engine): ImageTest => {
			const name = `compare-${comparison.name}-${engine}`;
			const test: ImageTest = {
				name,
				page: 'tests/pages/compare.html',
				switches: [`compare=${comparison.name}`, `engine=${engine}`],
				size: [640, 360],
				hold: comparison.hold.seconds,
				tiers: ['webgpu', 'webgl2'],
				timeoutSeconds: comparison.holdTimeoutSeconds ?? 90,
				...(comparison.swiftShaderHoldCount !== undefined && {
					swiftShaderSwitches: [`count=${comparison.swiftShaderHoldCount}`],
				}),
			};
			// A comparison that draws another's scene holds the same frame: its test shares that
			// comparison's references.
			if (comparison.sameSceneAs)
				return { ...test, reference: `compare-${comparison.sameSceneAs}-${engine}` };
			return test;
		}),
	),
	// The benchmark scenes' hold frames, which the parity command also compares with three.js once
	// null3D draws every feature of the scene. S2's trees and S1-cells' boxes each cover under 1% of
	// their frame, so other devices may differ in fewer of their pixels. S5 draws a smaller crowd on
	// SwiftShader, and S6 the part of the city nearest its camera, in one thread mode.
	...BENCH_SCENES.map(
		(scene): ImageTest => ({
			name: scene,
			page: `bench/pages/null3d/${scene}.html`,
			size: [PARITY_CANVAS.width, PARITY_CANVAS.height],
			hold: HOLD_TIME,
			modes: scene === 's6' ? S6_MODES : ['pipelined', 'low latency'],
			timeoutSeconds:
				scene === 's6' ? S6_TIMEOUT_SECONDS : scene === 's5' ? S5_TIMEOUT_SECONDS : 90,
			// A software browser draws these two heavy scenes after the runner's 90 s silence cap, so
			// each names its own wait, which the runner keeps for the page's whole budget.
			...(scene === 's5' || scene === 's6' ? { quietSeconds: BENCH_QUIET_SECONDS } : {}),
			// S5 holds every character at every frame, so its crowd's pose is repeatable: the
			// update rates are its default, and a held frame otherwise catches far characters
			// between two of their poses.
			...(scene === 's5' && {
				switches: ['anim=every'],
				swiftShaderSwitches: [`n=${S5_SWIFTSHADER_COUNT}`],
			}),
			...(scene === 's6' && { swiftShaderSwitches: [`n=${S6_SWIFTSHADER_COUNT}`] }),
			...(scene === 's2' && { deviceTolerance: { maxDiffRatio: 0.002 } }),
			...(scene === 's1-cells' && { deviceTolerance: S1_CELLS_DEVICE_TOLERANCE }),
		}),
	),
	// A small S5 crowd without multisampling, whose thread modes must hand the GPU the same bytes and
	// draw alike. The culling on the GPU claims each draw's copies in a new order every frame, and a
	// GPU may pack the fragments of neighboring triangles into one 2x2 group in the order the copies
	// arrive, so without the order pass the texture slopes, and the mip levels they pick, move. On
	// Apple's GPU the pictures still fall into a few exact states, which the test's bound of free
	// pixel grouping holds; every other GPU must draw the modes exactly alike.
	{
		name: 's5-single-sample',
		page: 'bench/pages/null3d/s5.html',
		size: [PARITY_CANVAS.width, PARITY_CANVAS.height],
		hold: HOLD_TIME,
		modes: ['pipelined', 'low latency'],
		switches: ['anim=every', 'aa=none', `n=${S5_REPEAT_COUNT}`],
		timeoutSeconds: 90,
		freeGrouping: S5_SINGLE_SAMPLE_FREE_GROUPING,
	},
	// S1-cells culled without grid cells, which must draw what skipping whole cells draws.
	{
		name: 's1-cells-off',
		deviceTolerance: S1_CELLS_DEVICE_TOLERANCE,
		page: 'bench/pages/null3d/s1-cells.html',
		size: [PARITY_CANVAS.width, PARITY_CANVAS.height],
		hold: HOLD_TIME,
		switches: ['cells=off'],
		reference: 's1-cells',
		timeoutSeconds: 90,
	},
];

/**
/**
 * A copy of a feature test that draws with one more switch, against the references of the test it
 * copies.
 */
function copyWithSwitch(name: string, suffix: string, extra: string): ImageTest {
	const test = FEATURE_TESTS.find((t) => t.name === name);
	if (!test) throw new Error(`the manifest has no ${name} test to draw again with ?${extra}`);
	const { sameOnEveryTier: _, ...rest } = test;
	return {
		...rest,
		name: `${name}-${suffix}`,
		reference: test.reference ?? name,
		switches: [...(test.switches ?? []), extra],
	};
}

/**
 * The scenes that draw again with the depth prepass switched the other way from their GPU path's
 * presets, which must match their images: with it on the WebGPU tiers, and without it on WebGL2,
 * whose presets draw it. The scenes are shadows, masked cards that the prepass cuts, decals
 * whose depth bias the prepass keeps, see-through objects that draw after it, an orthographic
 * camera whose near plane cuts a slab, S2, and skinned characters with shadows. The depth debug
 * view replaces every material, and a background texture and the sky draw after the prepass,
 * behind its depth, in its render pass. On WebGPU custom materials without a vertex offset draw
 * their prepass depth with the depth template, on the shadows test's ground and boxes and in the
 * custom surfaces' scene. A vertex offset that samples a texture draws with its own vertex shader,
 * and masked materials with their own mask and fade, which must drop the same fragments as the
 * pass that shades them. A masked card with relief at a grazing view holds the prepass to the
 * parallax's shifted reads. The shadows test's ground, which the near plane cuts, caught WebGL2's
 * prepass when it drew with a program of its own (D-43).
 */
const PREPASS_SCENES = [
	'shadows',
	'alpha-mask',
	'depth-bias',
	'transparency',
	'ortho-camera',
	's2',
	'skinning-shadows',
	'debug-view-depth',
	'texture-background',
	'background-sky',
	'shadows-custom',
	'custom-surface',
	'custom-textures',
	'custom-cutout',
	'custom-cutout-hard',
	'relief-mask',
];

/**
 * The scenes that GPU occlusion culling draws again on the WebGPU tiers, with ?occlusion=on, which
 * must match their images without it. In the room scene, with MSAA and with FXAA, the walls hide
 * most of the spheres: hold mode's frame keeps no occluder from a frame before, but the frame read
 * back draws again, and its first phase draws the walls, which the culling chose itself. The other
 * scenes check shadows, custom materials whose occluders draw with the depth template, see-through
 * objects, an orthographic camera and S2. The High and Ultra
 * presets turn GPU occlusion culling on, so on a real GPU every other test on WebGPU at those
 * presets draws with it too, against the same references. CI's software GPU keeps it in one test of
 * each scene (tests/lib/picture-plan.ts).
 */
const GPU_OCCLUSION_SCENES = [
	'room',
	'room-fxaa',
	'shadows',
	'shadows-custom',
	'transparency',
	'ortho-camera',
	's2',
];

/** An occlusion scene's test again with ?occlusion=on, in its first thread mode. */
function withGpuOcclusion(name: string): ImageTest {
	const test = copyWithSwitch(name, 'culled', 'occlusion=on');
	return {
		...test,
		switches: test.switches?.filter((entry) => entry !== 'occlusion=off'),
		tiers: tiersOf(test).filter((tier) => tier !== 'webgl2'),
		...(test.modes && { modes: test.modes.slice(0, 1) }),
	};
}

/**
 * A prepass scene's test again in its first thread mode: with ?prepass=on on the WebGPU tiers, and
 * with ?prepass=off on WebGL2.
 */
function prepassCopies(name: string): ImageTest[] {
	const on = copyWithSwitch(name, 'prepass', 'prepass=on');
	const off = copyWithSwitch(name, 'no-prepass', 'prepass=off');
	const modes = on.modes && { modes: on.modes.slice(0, 1) };
	const tiers = tiersOf(on);
	return [
		{ ...on, ...modes, tiers: tiers.filter((tier) => tier !== 'webgl2') },
		{ ...off, ...modes, tiers: tiers.filter((tier) => tier === 'webgl2') },
	].filter((test) => test.tiers.length > 0);
}

/**
 * The tests that draw again with vertex shaders that read each culled instance by index from
 * storage buffers, as `?instances=index` asks on core WebGPU (decision record D-23): objects with an
 * instance batch, cells far from the origin, the standard material's maps, cascaded shadows, point
 * light shadows, skinned characters skinned in the vertex shader and from the skinning pass,
 * outlines, see-through objects beside culled ones, custom materials, which keep the culling
 * shader's copies, S1-cells and S4. Each copy must draw its test's image. Compatibility mode and
 * WebGL2 ignore the switch, so the copies draw on core WebGPU only, in their test's first thread
 * mode.
 */
const INDEX_INSTANCE_TESTS = [
	'scene',
	'cells-1000km',
	'standard-maps',
	'shadows',
	'point-shadows',
	'skinning-shadows',
	'skinning-compute',
	'outline-hidden',
	'transparency',
	'custom-textures',
	's1-cells',
	's4',
];

/** A test again with `?instances=index`, on core WebGPU, in its first thread mode. */
function withIndexInstances(name: string): ImageTest {
	const test = copyWithSwitch(name, 'index', 'instances=index');
	return {
		...test,
		tiers: ['webgpu'],
		...(test.modes && { modes: test.modes.slice(0, 1) }),
	};
}

/** The manifest's tests. */
export const IMAGE_TESTS: readonly ImageTest[] = [
	...FEATURE_TESTS,
	...PREPASS_SCENES.flatMap(prepassCopies),
	...GPU_OCCLUSION_SCENES.map(withGpuOcclusion),
	...INDEX_INSTANCE_TESTS.map(withIndexInstances),
];

/**
 * Every run of the manifest's tests: each test on each of its tiers, in each of its thread modes. The
 * picture plan marks the runs that CI's software GPU leaves out.
 */
export const IMAGE_RUNS = plannedRuns(IMAGE_TESTS);

/**
 * The page of a feature scene's image test on a tier, in the pipelined mode, with the sketch
 * switches that the scene's parity comparison gives the test's sketch module.
 */
export function featureImagePath({ test, sketchSwitches }: FeatureScene, tier: Tier): string {
	const own = IMAGE_TESTS.find((candidate) => candidate.name === test);
	if (!own) throw new Error(`the manifest has no test ${test}`);
	const drawn =
		sketchSwitches && 'sketch' in own
			? { ...own, sketch: `${own.sketch}${own.sketch.includes('?') ? '&' : '?'}${sketchSwitches}` }
			: own;
	// The page's address depends on the test alone, so a test that shares another test's references
	// runs here without them.
	const { reference: _shared, ...alone } = drawn;
	const run = imageRuns([alone]).find(
		(candidate) => candidate.tier === tier && candidate.mode?.name === 'pipelined',
	);
	if (!run) throw new Error(`the manifest has no pipelined run of ${test} on ${tier}`);
	return run.path;
}

/** The run of a manifest test on a tier, in a thread mode for a page that starts the engine. */
export function manifestRun(test: string, tier: Tier, mode?: EngineModeName): ImageRun {
	const run = IMAGE_RUNS.find(
		(candidate) =>
			candidate.test === test && candidate.tier === tier && candidate.mode?.name === mode,
	);
	if (!run)
		throw new Error(`the manifest has no run of ${test} on ${tier}${mode ? `, ${mode}` : ''}`);
	return run;
}
