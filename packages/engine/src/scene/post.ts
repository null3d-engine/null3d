// The post-processing settings that a sketch sets through `ctx.post`: the exposure and the tone
// mapping, which the engine applies to the scene's color on its way to the canvas, bloom, ambient
// occlusion, which darkens the ambient light of the camera's opaque objects, screen-space
// reflections, which reflect what the screen shows in their shiny surfaces, outlines, the
// vignette, which the final pass applies before the tone mapping, the color grading table, which
// it applies after, the grading controls, whose values a job worker bakes into a table, the
// sharpening, which sharpens display color at the whole canvas's render scale, depth of field,
// which blurs by distance before bloom, automatic exposure,
// which adapts the final pass's exposure to the scene's brightness, and local exposure, which brings
// the dark and the bright places of one picture closer together. The core takes one
// exposure: the sketch's exposure times the camera
// exposure of its EV100. The sketch's custom effects and custom tone curve come through here too
// (see `effects.ts`).

import { DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import { reasonOf } from '../errors/message';
import * as C from '../generated/core';
import { F32_LIMIT, hexValue, invalidColor } from '../math/hex';
import type { Vec3Like } from '../math/types';
import { importOnce } from '../shared/import-once';
import type { Quality } from '../sketch/quality';
import { type ColorInput, isComponent, writeLinearColor } from './color';
import { type Effect, EffectChain, type EffectOptions } from './effects';
import type { FeatureEffect, FeatureEffectOptions } from './feature-effects';
import type { FeatureDescription } from './features';
import type { GradeValues, GradingSettings, Rgb } from './grading';
import { Lut } from './lut';
import type { CoreMemory, ViewHolder } from './memory';
import type { CompiledWgsl } from './resources';
import { ShaderPreloads } from './shader-preloads';
import { ShaderTemplates } from './shader-templates';
import type { UniformValues } from './wgsl-uniforms';

export type {
	GradingSettings,
	SplitToningSettings,
	WhiteBalanceSettings,
} from './grading';

/**
 * How the engine maps the scene's high dynamic range color to the screen. The `'agx'` curve is
 * AgX, the curve of Blender and Filament. The `'agx-punchy'` curve is AgX with Filament's punchy
 * look, which adds contrast and color. The `'neutral'` curve is Khronos PBR Neutral, which keeps
 * base colors as they are until they near white. The `'aces'` curve is a fit of the ACES filmic
 * curve, which first scales the color by 1 / 0.6 and shifts the hues of bright colors.
 *
 * The value `'none'` clips the exposed color at 1.
 *
 * @category api/post
 */
export type ToneMapping = 'agx' | 'agx-punchy' | 'neutral' | 'aces' | 'none';

/**
 * A custom tone curve: WGSL that declares `fn toneCurve(color: vec3f) -> vec3f`, compiled by the
 * null3D Vite plugin. The final pass calls it in place of the built-in curves, with the exposed
 * linear color of each pixel. It clamps what the curve returns to 0 to 1. TypeScript sees a tagged
 * template literal as its text, which names the function.
 *
 * @category api/post
 */
export type ToneCurve = CompiledWgsl | `${string}toneCurve${string}`;

/** Each tone mapping's code, which the engine core and the shaders share. */
const CODES: Readonly<Record<ToneMapping, number>> = {
	aces: C.TONE_MAPPING_ACES,
	agx: C.TONE_MAPPING_AGX,
	'agx-punchy': C.TONE_MAPPING_AGX_PUNCHY,
	neutral: C.TONE_MAPPING_NEUTRAL,
	none: C.TONE_MAPPING_NONE,
};

/** The settings that `post.set` takes, and the text of an error that lists them. */
const SETTINGS = [
	'toneMapping',
	'exposure',
	'ev100',
	'bloom',
	'ao',
	'lut',
	'lutIntensity',
	'grading',
	'vignette',
	'outline',
	'dof',
	'motionBlur',
	'ssr',
	'autoExposure',
	'localExposure',
	'sharpen',
	'taa',
] as const;
const BLOOM_SETTINGS = ['intensity', 'threshold', 'knee', 'blend', 'weights'] as const;
/** Each way of blending bloom's glow, by its code in the core. */
const BLENDS = { mix: 0, add: 1, screen: 2 } as const;
/** The levels of bloom's chain, which take a weight each. */
const BLOOM_LEVELS = 10;
const AO_SETTINGS = [
	'radius',
	'thickness',
	'distanceExponent',
	'distanceFalloff',
	'scale',
	'samples',
	'intensity',
] as const;
/** The most samples of ambient occlusion's horizon search. */
const MAX_AO_SAMPLES = 64;
/**
 * Screen-space reflections' settings, in the order of their places in the core's block from the
 * intensity's on.
 */
const SSR_SETTINGS = ['intensity', 'maxDistance', 'thickness', 'maxRoughness'] as const;
/**
 * The vignette's settings: its intensity and size have places in the core's block from the
 * intensity's on, and its falloff and roundness from the falloff's on.
 */
const VIGNETTE_SETTINGS = ['intensity', 'size', 'falloff', 'roundness'] as const;
const OUTLINE_SETTINGS = ['color', 'hiddenColor', 'width'] as const;
/** Depth of field's number settings. */
const DOF_NUMBERS = ['focusDistance', 'aperture', 'focalLength', 'maxBlur', 'blades'] as const;
/** The most blur that depth of field takes, as a share of the image's height. */
const MAX_DOF_BLUR = 0.1;
const MOTION_BLUR_SETTINGS = ['shutter', 'maxBlur'] as const;
/** The longest time that motion blur's shutter takes, in sixtieths of a second. */
const MAX_SHUTTER = 4;
/** The longest streak that motion blur takes, as a share of the image's height. */
const MAX_MOTION_BLUR = 0.2;
/**
 * Automatic exposure's number settings, in the order of their places in the core's block from its
 * center weight on.
 */
const EXPOSURE_NUMBERS = [
	'centerWeight',
	'speedUp',
	'speedDown',
	'minEv',
	'maxEv',
	'compensation',
] as const;
const EXPOSURE_SETTINGS = [...EXPOSURE_NUMBERS, 'metering', 'percentiles'] as const;
/** Local exposure's settings, in the order of their places in the core's block. */
const LOCAL_EXPOSURE_SETTINGS = ['shadows', 'highlights'] as const;
/** Each metering's code in the core. */
const METERINGS = { mean: 0, percentile: 1 } as const;
/** The most stops that automatic exposure's range and compensation take either way. */
const MAX_EXPOSURE_STOPS = 20;
const TONE_MAPPINGS = "'agx', 'agx-punchy', 'neutral', 'aces' or 'none'";

/** The lowest and highest EV100 that `post.set` takes. */
const EV100_MIN = -20;
const EV100_MAX = 30;

/**
 * The exposure of a camera set to `ev100`: 1 / (1.2 × 2^EV100), the formula of Filament, Bevy,
 * Godot and Unity's HDRP, from the saturation-based sensitivity of ISO 12232. The brightest
 * luminance that the camera shows without clipping is 1.2 × 2^EV100 nits, which becomes 1.
 */
export function exposureOfEv100(ev100: number): number {
	return 1 / (1.2 * 2 ** ev100);
}

/**
 * How bloom's glow meets the scene's color. The `'mix'` blend moves each pixel's color toward the
 * glow by the intensity, which keeps the image's total light. The `'add'` blend adds the glow, so
 * the image gains light. The `'screen'` blend screens it, so the glow adds less where the scene is
 * already bright.
 *
 * @category api/post
 */
export type BloomBlend = 'mix' | 'add' | 'screen';

/**
 * Bloom's settings. Bloom blurs the scene's color through a chain of up to 10 levels, each half
 * the size of the one before. It blends their sum into the image. A setting that a call leaves out keeps its
 * value.
 *
 * @category api/post
 */
export interface BloomSettings {
	/**
	 * How strong the glow is: 0 or more, and 0.15 by default. With the `'mix'` blend it is the
	 * glow's share of each pixel, at most 1. With `'add'` and `'screen'` it multiplies the glow.
	 */
	intensity?: number;
	/**
	 * The luminance from which a pixel glows, in linear color before the exposure: 0 or more, and 0
	 * by default, so all light glows a little. At 1, only colors brighter than white glow, such as
	 * strong emissive light.
	 */
	threshold?: number;
	/**
	 * The width of the threshold's soft edge, in luminance: 0 or more, and 0.1 by default. A pixel
	 * glows more as its luminance rises from the threshold to the threshold plus this width.
	 */
	knee?: number;
	/** How the glow meets the scene's color. It is `'mix'` by default. */
	blend?: BloomBlend;
	/**
	 * Each level's share of the glow, from the narrowest level to the widest: up to 10 numbers of 0
	 * or more, not all 0. The engine divides them by their sum, and a missing level takes 0. Each
	 * level spreads light twice as far as the one before: the eighth over about a quarter of the
	 * canvas's shorter side, and the tenth over all of it. Levels past the last one with a weight
	 * cost nothing. The default gives 8 levels weights, most to the narrow ones, for a soft glow.
	 */
	weights?: readonly number[];
}

/**
 * Ambient occlusion's settings. A setting that a call leaves out keeps its value.
 *
 * @category api/post
 */
export interface AoSettings {
	/**
	 * How far from a surface the search for what hides it reaches, in world units: 0 or more, and
	 * 0.25 by default.
	 */
	radius?: number;
	/**
	 * How deep behind a surface, along the view, a depth sample hides the sky, as a slab, in world
	 * units: 0 or more, and 0.1 by default. A thin slab keeps a thin object from shading the
	 * surface far behind it.
	 */
	thickness?: number;
	/**
	 * How the search's steps spread over the radius: 1 spreads them evenly, the default, and
	 * higher values gather them near the surface. It is above 0.
	 */
	distanceExponent?: number;
	/**
	 * From 0 to 1: how much less the farther samples count. A sample's hidden sky fades over the
	 * outer part of the radius; at 0 it counts in full out to the radius. It is 1 by default.
	 */
	distanceFalloff?: number;
	/** The power that the occlusion is raised to: 0 or more, and 1 by default. Above 1 it darkens. */
	scale?: number;
	/**
	 * The depth samples that each pixel's search reads: a whole number from 1 to 64, and 16 by
	 * default. Below 30 they spread over 3 directions, and from 30 over 5.
	 */
	samples?: number;
	/**
	 * From 0 to 1: how much of the occlusion reaches the ambient light. It is 1 by default.
	 */
	intensity?: number;
}

/**
 * Screen-space reflections' settings. A setting that a call leaves out keeps its value.
 *
 * @category api/post
 */
export interface SsrSettings {
	/**
	 * From 0 to 1: how much of the environment's reflection the screen's reflection replaces where
	 * a ray hits, and 1 by default. The material's Fresnel term, metalness and specular values
	 * still weigh the reflection.
	 */
	intensity?: number;
	/**
	 * How far a reflected ray travels, in world units: above 0, and 100 by default. Reflections
	 * fade out over the last fifth of it.
	 */
	maxDistance?: number;
	/**
	 * How far behind a surface on the screen a ray may pass and still hit it, in world units. It is
	 * 0 or more, and 0.5 by default. Thin objects need a small value, or objects behind them
	 * reflect as if they were solid.
	 */
	thickness?: number;
	/**
	 * The roughest surface that shows screen-space reflections, from 0 to 1, and 0.5 by default.
	 * Rougher surfaces keep the environment's reflection. Reflections fade out from 70% of it, and
	 * blur more on rougher surfaces.
	 */
	maxRoughness?: number;
}

/**
 * The vignette's settings. The vignette multiplies each pixel's light by a factor that falls from
 * 1 at the canvas's center toward its edges. It works before the tone mapping, so bright corners
 * darken as dark ones do. A setting that a call leaves out keeps its value.
 *
 * @category api/post
 */
export interface VignetteSettings {
	/**
	 * How dark the edges turn: 0 or more, and 1 by default. At 0 nothing changes, and at 1 the
	 * edges turn black where the darkening is full. Above 1 they turn black sooner.
	 */
	intensity?: number;
	/**
	 * How much of the picture the darkening covers: 0 or more, and 1 by default. It scales the
	 * distance from the center. From about 1.41 the corners take the full intensity, and higher
	 * values darken more of the picture.
	 */
	size?: number;
	/**
	 * How fast the light falls from the center: the power of the falloff curve, above 0, and 2 by
	 * default. Higher values darken more of the picture, and lower values keep the darkening near
	 * the edges.
	 */
	falloff?: number;
	/**
	 * The vignette's shape, from 0 to 1, and 0 by default. At 0 it follows the canvas's shape, an
	 * ellipse on a wide canvas. At 1 it is a circle.
	 */
	roundness?: number;
}

/**
 * The outline's settings: a sharp line of one width around the objects that `setOutlined(true)`
 * marks. A setting that a call leaves out keeps its value.
 *
 * @category api/post
 */
export interface OutlineSettings {
	/**
	 * The color of the line around the parts that nothing hides. The canvas shows this color
	 * exactly: the exposure and the tone mapping do not change it. It is white by default.
	 */
	color?: ColorInput;
	/**
	 * The color of the line around the parts that other objects hide, or `false` for no line
	 * there. It is `false` by default.
	 */
	hiddenColor?: ColorInput | false;
	/**
	 * The line's width in CSS pixels: 0 or more, and 2 by default. Above about 4 pixels of the
	 * canvas, parts thinner than the line can leave a gap between themselves and their line.
	 */
	width?: number;
}

/**
 * Depth of field's settings: a camera lens's blur, which keeps sharp only what lies near the focus
 * distance. The lens is a photographer's: a focal length in millimeters on a full-frame sensor, 24
 * mm tall, and an aperture as an f-number. World units count as meters. A setting that a call
 * leaves out keeps its value.
 *
 * @category api/post
 */
export interface DofSettings {
	/**
	 * The distance from the camera, along its view, that is sharp, in world units: above 0, and 10
	 * by default. Setting it stops a focus on `focusPoint`.
	 */
	focusDistance?: number;
	/**
	 * A point in the world to focus on in every frame, as a camera's autofocus does: the focus
	 * follows the camera and the point. `false`, the default, focuses at `focusDistance`. The
	 * engine reads the point when `post.set` runs, so a sketch that follows a moving point passes
	 * it again each frame.
	 */
	focusPoint?: Vec3Like | false;
	/**
	 * The aperture as an f-number, above 0, and 2.8 by default. A lower number opens the lens and
	 * blurs more: f/1.4 blurs twice as much as f/2.8.
	 */
	aperture?: number;
	/**
	 * The lens's focal length in millimeters, above 0, or `'camera'`, the default, for the active
	 * camera's: its field of view on a full-frame sensor, which `camera.setFocalLength` sets. A
	 * longer lens blurs more at the same aperture.
	 */
	focalLength?: number | 'camera';
	/**
	 * The largest blur radius, as a share of the image's height: 0 to 0.1, and 0.02 by default. It
	 * caps the blur of things very near the camera, and the gather never reaches further.
	 */
	maxBlur?: number;
	/**
	 * The shape of out-of-focus highlights, the bokeh: 0, the default, for a round aperture, or a
	 * whole number from 3 to 12 for a polygon with that many blades.
	 */
	blades?: number;
}

/**
 * Motion blur's settings: the streaks that things leave while a camera's shutter is open. A setting
 * that a call leaves out keeps its value.
 *
 * @category api/post
 */
export interface MotionBlurSettings {
	/**
	 * How long the shutter stays open, in sixtieths of a second: 0 to 4, and 0.5 by default. Film at
	 * 24 pictures per second is often shot at 1.25, and a sports camera at 0.1. The time is fixed, so
	 * a streak has the same length at every frame rate.
	 */
	shutter?: number;
	/**
	 * The longest streak, as a share of the image's height: 0 to 0.2, and 0.05 by default. It caps
	 * the blur of things that rush past the camera.
	 */
	maxBlur?: number;
}

/**
 * How automatic exposure averages the scene's brightness. `'mean'` takes the weighted mean of
 * every part of the image. `'percentile'` leaves out its darkest and brightest parts, by the
 * `percentiles` setting, so a bright window or a black corner moves the exposure less.
 *
 * @category api/post
 */
export type ExposureMetering = 'mean' | 'percentile';

/**
 * Automatic exposure's settings. The engine meters the scene's brightness on the GPU in each
 * frame, and moves the exposure toward it, as an eye or a camera adapts. Brightness counts in
 * stops from the camera's exposure: at 0 the scene shows as the `exposure` and `ev100` settings
 * show it, and each stop is twice as bright. A setting that a call leaves out keeps its value.
 *
 * @category api/post
 */
export interface AutoExposureSettings {
	/** How the meter averages the scene's brightness. It is `'percentile'` by default. */
	metering?: ExposureMetering;
	/**
	 * For `'percentile'` metering, the shares of the image, from the darkest, that the mean starts
	 * and ends at: two numbers from 0 to 1, the first no larger, and `[0.1, 0.9]` by default.
	 * `[0.5, 0.5]` takes the median.
	 */
	percentiles?: readonly [number, number];
	/**
	 * How much more the center of the image counts than its edges: 0 counts every part the same,
	 * and 1 counts the edges very little. It is 0.5 by default.
	 */
	centerWeight?: number;
	/**
	 * How fast the eye adapts while the scene grows brighter, in stops per second: 0 or more, and
	 * 3 by default. Within one stop of the target it slows down, so it settles smoothly.
	 */
	speedUp?: number;
	/**
	 * How fast the eye adapts while the scene grows darker, in stops per second: 0 or more, and 1
	 * by default. Eyes adapt to the dark more slowly than to the light.
	 */
	speedDown?: number;
	/**
	 * The darkest scene that the eye adapts to, in stops from the camera's exposure: -4 by
	 * default. A darker scene shows darker. With `ev100`, the eye adapts down to a scene of about
	 * `ev100 + minEv`.
	 */
	minEv?: number;
	/**
	 * The brightest scene that the eye adapts to, in stops from the camera's exposure: 4 by
	 * default, and no lower than `minEv`. A brighter scene shows brighter.
	 */
	maxEv?: number;
	/**
	 * Stops added to the adapted exposure: 1 shows the picture twice as bright, and -1 half as
	 * bright. It is 0 by default.
	 */
	compensation?: number;
}

/**
 * Local exposure's settings: how much of its distance from middle gray each kind of place keeps.
 * The engine measures how bright the picture is around each pixel, moves that brightness toward
 * middle gray, and leaves the pixel's own difference from it as it was. A setting that a call
 * leaves out keeps its value.
 *
 * @category api/post
 */
export interface LocalExposureSettings {
	/**
	 * For dark places, from 0 to 1, and 0.7 by default: 1 leaves them as they are, and lower values
	 * lift them more. A place four stops under middle gray shows 1.2 stops lighter at 0.7. A scene
	 * whose black should stay black takes 1.
	 */
	shadows?: number;
	/**
	 * For bright places, from 0 to 1, and 0.85 by default: 1 leaves them as they are, and lower
	 * values darken them more, which shows detail that the tone mapping would turn white.
	 */
	highlights?: number;
}

/**
 * Settings for `post.set`. A setting that the call leaves out keeps its value.
 *
 * @category api/post
 */
export interface PostSettings {
	/**
	 * How the engine maps high dynamic range color to the screen: a built-in curve's name, or a
	 * custom tone curve's WGSL. The default is `'agx-punchy'`, which keeps the hues of bright colors
	 * on their way to white and keeps the picture's contrast. A custom curve needs HDR color, as
	 * bloom does; on a device without an HDR target the built-in curve stays.
	 */
	toneMapping?: ToneMapping | ToneCurve;
	/**
	 * Scales the scene's color before the tone mapping: 2 is one stop brighter, and 0.5 one stop
	 * darker. It is 0 or more, and 1 by default. With `ev100`, it scales the camera's exposure, as
	 * exposure compensation does.
	 */
	exposure?: number;
	/**
	 * The camera's exposure value at ISO 100, for lights in real units: 15 suits a sunny day lit by
	 * a sun of 100,000 lux, 12 an overcast day, and 7 a lit room. It scales the scene's color by
	 * 1 / (1.2 × 2^ev100), as Filament and Bevy do, so each step up is one stop darker. It is a
	 * number from -20 to 30. The default, `false`, turns it off, for scenes whose lights have small
	 * intensities, such as a sun of 3.
	 */
	ev100?: number | false;
	/**
	 * Light that spreads from the bright parts of the scene through a chain of blurred levels.
	 * Settings turn bloom on, `{}` with the values it had, and `false` turns it off. It is off by
	 * default. Its glow keeps its size as a share of the canvas at any pixel ratio and render scale.
	 */
	bloom?: BloomSettings | false;
	/**
	 * Ambient occlusion: darkens the ambient light where nearby surfaces hide a surface from the
	 * sky. It counts the sectors of the sky that the depth samples around a point hide. It darkens
	 * only the light that comes from all around, so direct light keeps its strength. Settings turn
	 * it on, `{}` with the values it had, and `false` turns it off. It is off by default, and
	 * draws only where the quality setting `aoScale` is above 0.
	 */
	ao?: AoSettings | false;
	/**
	 * A color grading table from `assets.loadLut` or `assets.lutFromData`, which maps each pixel's
	 * color after the tone mapping. `false` turns it off. It is off by default.
	 */
	lut?: Lut | false;
	/**
	 * The share of the table's color in each pixel, from 0 for none to 1 for all of it. It is 1 by
	 * default.
	 */
	lutIntensity?: number;
	/**
	 * The grading controls: white balance, lift, gamma, gain, saturation and split toning, which a
	 * job worker bakes into a table of 32 texels a side. The final pass grades each pixel's display
	 * color with the table after the tone mapping, so changing a value costs no frame work. The
	 * picture shows the new grade once the worker has baked the table. Settings turn it on, `{}`
	 * with the values it had, and `false` turns it off. It is off by default.
	 */
	grading?: GradingSettings | false;
	/**
	 * Darkens the picture toward its edges. Settings turn the vignette on, `{}` with the values it
	 * had, and `false` turns it off. It is off by default.
	 */
	vignette?: VignetteSettings | false;
	/**
	 * A sharp line around the objects that `setOutlined(true)` marks. Settings turn outlines on,
	 * `{}` with the values they had, and `false` turns them off. They are off by default.
	 */
	outline?: OutlineSettings | false;
	/**
	 * Depth of field: blurs what lies in front of and behind the focus distance, as a camera lens
	 * does. The near and far fields blur apart. It runs after the custom effects and before bloom.
	 * Settings turn it on, `{}` with the values it had, and `false` turns it off. It is off by
	 * default, and draws only where the quality setting `dofSamples` is above 0.
	 */
	dof?: DofSettings | false;
	/**
	 * Motion blur: the camera's moves and moving objects leave streaks, as they do on film. Its
	 * passes run after depth of field and before bloom, on the scene's HDR color. Settings turn it
	 * on, `{}` with the values it had, and `false` turns it off. It is off by default, and draws only
	 * where the quality setting `motionBlurSamples` is above 0. A frame that jumps to a new camera
	 * or a far place draws none, and `post.cut` says so for a jump that the engine cannot tell from
	 * a move. Turn it off for a visitor who prefers reduced motion. Without float render targets on
	 * WebGL2, only the camera's motion blurs. It needs HDR color, as bloom does.
	 */
	motionBlur?: MotionBlurSettings | false;
	/**
	 * Screen-space reflections: shiny opaque surfaces reflect what the screen shows along their
	 * mirror direction, blurred by their roughness, in place of the environment's reflection. They
	 * fade into the environment's light where the screen holds no hit, as near its edges, so wet
	 * streets, polished floors and metal reflect the scene around them. Settings turn them on, `{}`
	 * with the values they had, and `false` turns them off. They are off by default, and draw only
	 * where the quality setting `ssrScale` is above 0. A planar reflection pass's reflection wins on
	 * its plane.
	 */
	ssr?: SsrSettings | false;
	/**
	 * Automatic exposure: the picture adapts to the scene's brightness over time, as an eye does,
	 * so a dark hall brightens after a sunny street. The engine meters each frame on the GPU, and
	 * the final pass multiplies the color by the adapted exposure before the tone mapping. The
	 * scene draws at the camera's `exposure` and `ev100`, and the eye adapts from there. Settings
	 * turn it on, `{}` with the values it had, and `false` turns it off. It is off by default. It
	 * needs HDR color, as bloom does.
	 */
	autoExposure?: AutoExposureSettings | false;
	/**
	 * Local exposure: dark places in the picture grow lighter and bright places darker, so a dark
	 * room and the street behind its door both show detail. Each place keeps its own contrast.
	 * Settings turn it on, `{}` with the values it had, and `false` turns it off. It is off by
	 * default. It comes after automatic exposure and before bloom's glow and the tone mapping. It
	 * needs HDR color, as bloom does.
	 */
	localExposure?: LocalExposureSettings | false;
	/**
	 * Sharpens edges and fine detail: a share from 0 for none to 1 for the most, or `false` to turn
	 * it off. It is off by default, and 0.5 is a good start. The engine sharpens the display color
	 * after the tone mapping, so bright edges cannot gain rings the way sharpened light does. It
	 * draws at the whole canvas's render scale; below one, the upscale sharpens the image itself.
	 * See the post-processing concepts page.
	 */
	sharpen?: number | false;
	/**
	 * Temporal anti-aliasing: each frame moves the projection by a fraction of a pixel, and a
	 * resolve blends it into a history of earlier frames. Reprojection follows the camera's motion
	 * and each surface's own motion, and the history is clamped to this frame's neighborhood and
	 * dropped where a surface uncovers. A moving camera then draws smoother edges and calmer fine
	 * detail than its samples alone. Settings turn it on, `{}` with the values it had, and `false`
	 * turns it off. It is off by default, and no quality preset turns it on. It needs HDR color and
	 * the motion target, which WebGL2 draws only with float render targets. Without them it stays
	 * off. It turns the still-camera accumulation off while it runs. Its offsets come from the frame
	 * number, so a replay, a held frame and a capture draw the same picture on every run.
	 */
	taa?: TaaSettings | boolean;
}

/**
 * Temporal anti-aliasing's settings, for `post.set`'s `taa`. Each call that leaves a setting out
 * keeps its value.
 *
 * @category api/post
 */
export interface TaaSettings {
	/** The history's share of each pixel, from 0 to 0.99. 0.9 by default. */
	feedback?: number;
	/**
	 * True moves the projection by the sequence's offsets, the default. False keeps it still, so the
	 * resolve only blends frames.
	 */
	jitter?: boolean;
	/**
	 * True for the path that costs less per pixel: one depth sample from the pixel and from each of
	 * its eight neighbors, four taps of the history, and no transparency mask or brightness
	 * weighting. It suits a phone. False is the default.
	 */
	phone?: boolean;
	/**
	 * The transparency signals that lower the history: `'both'` by default, `'alpha'` for the
	 * scene's alpha alone, `'opaque'` for the opaque-only comparison alone, and `'off'` for none.
	 */
	reactive?: 'both' | 'alpha' | 'opaque' | 'off';
	/**
	 * True scales the history by the frame's exposure over the last frame's, the default. False
	 * keeps the history's own exposure.
	 */
	exposure?: boolean;
}

/** The bits that name each transparency signal, as the core takes them. */
const REACTIVE_CODES = { off: 0, alpha: 1, opaque: 2, both: 3 } as const;

/**
 * Writes `value` into the post-processing values at `place` when the call gives it as a number, and
 * leaves the value there when the call leaves the setting out. Callers read each setting by its own
 * name: a read by a key from a list goes through the browser's generic lookup, which copies a
 * fraction into a new number object on every call.
 */
function writeNumber(values: Float32Array, place: number, value: unknown): void {
	if (typeof value === 'number') values[place] = value;
}

/**
 * The post-processing settings, as `ctx.post`. The engine applies them to every pixel of the scene,
 * the background included, after lighting and before the canvas shows it.
 *
 * @category api/post
 */
export class Post implements ViewHolder {
	private toneMapping = C.TONE_MAPPING_AGX_PUNCHY;
	/** The sketch's exposure, before the camera exposure of `ev100` scales it. */
	private exposure = 1;
	private ev100: number | false = false;
	private bloom = false;
	/** False while the lowest quality tier cuts bloom, whatever the sketch asks for. */
	private bloomAllowed = true;
	private warnedNoBloom = false;
	private ao = false;
	private warnedNoAo = false;
	private lut: Lut | false = false;
	/** The grading values, as `post.set` resolved them, or `false` while the sketch grades with none. */
	private gradeValues: GradeValues | false = false;
	/** The bakes asked for so far: an answer that is not the newest one is dropped. */
	private gradeBakes = 0;
	/** Resolves once the bakes asked for so far have written the table, or have failed. */
	private gradeSettled: Promise<void> = Promise.resolve();
	private warnedNoGrade = false;
	private vignette = false;
	private outline = false;
	private dof = false;
	private warnedNoDof = false;
	private motionBlur = false;
	private warnedNoMotionBlur = false;
	private ssr = false;
	private warnedNoSsr = false;
	private autoExposure = false;
	private warnedNoExposure = false;
	private localExposure = false;
	private warnedNoLocalExposure = false;
	/** True while the sketch sharpens the picture. */
	private sharpen = false;
	private taa = false;
	/** Temporal anti-aliasing's settings that the calls gave, which one that leaves one out keeps. */
	private taaSettings: Required<TaaSettings> = {
		feedback: 0.9,
		jitter: true,
		phone: false,
		reactive: 'both',
		exposure: true,
	};
	/** The custom tone curve that maps the scene's color, while the sketch sets one. */
	private toneCurve: ToneCurve | undefined;
	/** True when an effect or a tone curve came since the last frame, with pipelines to build. */
	private newPipelines = false;
	private warnedNoHdr = false;
	/** The sketch's custom effects and its custom tone curve. */
	private readonly effects: EffectChain;
	/**
	 * The core's block of post-processing values, which holds the numbers of every setting. The
	 * calls read it, so no fraction travels as an argument: the browser stores each fraction that
	 * it passes to a call it does not inline in an object of its own.
	 */
	private values: Float32Array | undefined;
	/** The memory's generation that `values` was made in. */
	private generation = -1;

	/**
	 * `hdrEffects` is false on a device that has no HDR target, where effects that need HDR color
	 * stay off. `occlusionTargets` is false on a device that does not draw into the float targets of
	 * ambient occlusion, where it stays off.
	 */
	constructor(
		private readonly core: CoreMemory,
		private readonly hdrEffects = true,
		private readonly occlusionTargets = true,
		/** Asks for bloom's and ambient occlusion's shader files when they turn on. */
		private readonly shaders = new ShaderPreloads(),
		templates = new ShaderTemplates(),
		/** False when each custom effect draws in a pass of its own, as ?join=off asks. */
		joinEffects = true,
		/**
		 * The texture store that holds the baked grading table: it writes the texels and holds the
		 * texture, or `write` takes them.
		 */
		private readonly gradeTable?: { write(texels: Float32Array): number },
		/**
		 * The sketch's quality, whose changes ask a feature again whether it draws. A post object
		 * without it leaves a feature's `ready` callback to the calls that the add-on makes.
		 */
		private readonly featureQuality?: Quality,
	) {
		this.effects = new EffectChain(core, templates, joinEffects);
		core.holdViews(this);
	}

	/** Forgets the view of the block, which the next write makes again. */
	dropViews(): void {
		this.values = undefined;
	}

	/**
	 * Adds a custom effect, which runs from the next frame on, and returns it. An effect is a
	 * full-screen pass of WGSL that declares `fn effect(input: EffectInput) -> vec4f`. It reads the
	 * scene's HDR color after the exposure, before bloom and the tone mapping, and returns the new
	 * color. Effects run from the lowest `order` to the highest. The engine joins an effect that reads
	 * only its own pixel into the pass of the effect before it, so effects take few passes. At most
	 * 8 run at once. An effect needs HDR color, as bloom does; on a device without an HDR target it
	 * stays off, and development builds warn once. Throws E1215 for WGSL that the null3D Vite plugin
	 * did not compile as an effect, E1216 for a uniform that the WGSL does not declare or a value of
	 * the wrong kind, E1203 for an order that is not a number, and E1213 for a ninth effect.
	 */
	addEffect<const Wgsl extends string | CompiledWgsl>(
		options: EffectOptions<Wgsl>,
	): Effect<UniformValues<Wgsl>> {
		const effect = this.effects.add(options as unknown as EffectOptions, 'post.addEffect');
		this.newPipelines = true;
		this.warnWithoutHdr();
		return effect as Effect<UniformValues<Wgsl>>;
	}

	/**
	 * Changes one uniform of an effect, from the next frame on. It allocates nothing, so a sketch can
	 * change a uniform every frame. Keep a vector's values in one array that the sketch changes in
	 * place. Throws E1216 for a uniform
	 * that the effect's WGSL does not declare or a value of the wrong kind, and E1101 for an effect
	 * that `removeEffect` removed.
	 */
	setEffectUniform<Values, Name extends keyof Values & string>(
		effect: Effect<Values>,
		name: Name,
		value: NonNullable<Values[Name]>,
	): void {
		this.effects.setUniform(
			effect as Effect,
			name,
			value as unknown as number | string | readonly number[],
			'post.setEffectUniform',
		);
	}

	/** Removes an effect from the next frame on. Removing an effect twice does nothing. */
	removeEffect<Values>(effect: Effect<Values>): void {
		this.effects.remove(effect as Effect, 'post.removeEffect');
	}

	/**
	 * An add-on's full-screen pass, declared by a feature description with the kind `'fullscreen'`
	 * at the `'resolve'` point. The description gives the place where the pass runs, what it reads
	 * and writes, and whether it draws at all. The options give the WGSL, its first values and its
	 * textures, as `addEffect` takes them. The adapter loads on first use.
	 *
	 * The effect runs while the feature is ready. The adapter asks again when the quality changes,
	 * so a feature that the preset or the sketch switches off costs no pass and no target. Its
	 * values stay, and apply when it draws again.
	 *
	 * Throws E1223 for a description that this adapter cannot place, and the errors of `addEffect`
	 * for WGSL and values that the chain refuses. E1406 when the adapter does not download.
	 */
	async addFeatureEffect<const Wgsl extends string | CompiledWgsl>(
		description: FeatureDescription,
		options: FeatureEffectOptions<Wgsl>,
	): Promise<FeatureEffect<UniformValues<Wgsl>>> {
		const call = 'addFeatureEffect';
		const features = await loadFeatureEffects(call);
		return features.createFeatureEffect(
			description,
			options,
			{
				addEffect: (effectOptions) => this.addEffect(effectOptions as EffectOptions) as Effect,
				removeEffect: (effect) => this.removeEffect(effect),
				setUniform: (effect, name, value) => this.setEffectUniform(effect, name, value),
				watch: (handler) => this.featureQuality?.onChange(() => handler()) ?? (() => {}),
				fail: (detail) => new EngineError('E1223', detail),
			},
			call,
		);
	}

	/**
	 * Changes the settings that `settings` gives, from the next frame on. It allocates nothing
	 * except for a change of `grading`, which bakes a new table. So a sketch can change the
	 * exposure, bloom, the outline, the table's intensity or the vignette every frame. Development
	 * builds throw E1213 for a setting or a tone mapping that it does not know, or a value out of
	 * its range, and E1203 for a value that is not a number. Every build throws E1204 for a color
	 * that it cannot read, and E1101 for a table that was destroyed.
	 */
	set(settings: PostSettings): void {
		if (DEV) checkSettings(settings);
		const {
			toneMapping,
			exposure,
			ev100,
			bloom,
			ao,
			lut,
			lutIntensity,
			grading,
			vignette,
			outline,
			dof,
			ssr,
			autoExposure,
			localExposure,
			sharpen,
		} = settings;
		const { core } = this;
		if (settings.taa !== undefined) this.setTaa(settings.taa);
		const { glue } = core;
		const values = this.block();
		if (settings.motionBlur !== undefined) this.setMotionBlur(settings.motionBlur, values);
		const sketchExposure = exposure ?? this.exposure;
		const cameraEv100 = ev100 ?? this.ev100;
		const exposed =
			cameraEv100 === false ? sketchExposure : sketchExposure * exposureOfEv100(cameraEv100);
		if (DEV) checkNumber('the exposure times the camera exposure of ev100', exposed);
		this.exposure = sketchExposure;
		this.ev100 = cameraEv100;
		values[C.POST_VALUE_EXPOSURE] = exposed;
		if (typeof toneMapping === 'string' && Object.hasOwn(CODES, toneMapping)) {
			this.toneMapping = CODES[toneMapping as ToneMapping];
			if (this.toneCurve !== undefined) {
				this.effects.setToneCurve(undefined, 'post.set');
				this.newPipelines = true;
			}
			this.toneCurve = undefined;
		} else if (toneMapping !== undefined && toneMapping !== this.toneCurve) {
			this.effects.setToneCurve(toneMapping, 'post.set');
			this.toneCurve = toneMapping as ToneCurve;
			this.newPipelines = true;
			this.warnWithoutHdr();
		}
		core.check(glue.setOutput(this.toneMapping), 'post.set', undefined, true);
		if (lut !== undefined || lutIntensity !== undefined) {
			if (lut !== undefined) this.lut = lut;
			if (lutIntensity !== undefined) values[C.POST_VALUE_LUT_INTENSITY] = lutIntensity;
			const table = this.lut;
			if (table) {
				for (let axis = 0; axis < 3; axis++) {
					values[C.POST_VALUE_LUT_DOMAIN_MIN + axis] = table.domainMin[axis] as number;
					values[C.POST_VALUE_LUT_DOMAIN_MAX + axis] = table.domainMax[axis] as number;
				}
			}
			core.check(glue.setLut(table ? table.texture.handle : 0), 'post.set', undefined, true);
		}
		if (grading !== undefined) this.setGrading(grading);
		if (vignette !== undefined) {
			this.vignette = vignette !== false;
			if (vignette !== false) {
				const { intensity, size, falloff, roundness } = vignette;
				writeNumber(values, C.POST_VALUE_VIGNETTE_INTENSITY, intensity);
				writeNumber(values, C.POST_VALUE_VIGNETTE_SIZE, size);
				writeNumber(values, C.POST_VALUE_VIGNETTE_FALLOFF, falloff);
				writeNumber(values, C.POST_VALUE_VIGNETTE_ROUNDNESS, roundness);
			}
			core.check(glue.setVignette(this.vignette), 'post.set', undefined, true);
		}
		if (ao !== undefined) this.setAo(ao, values);
		if (ssr !== undefined) this.setSsr(ssr, values);
		if (dof !== undefined) this.setDof(dof, values);
		if (autoExposure !== undefined) this.setAutoExposure(autoExposure, values);
		if (localExposure !== undefined) this.setLocalExposure(localExposure, values);
		if (sharpen !== undefined) {
			this.sharpen = sharpen !== false && sharpen > 0;
			if (this.sharpen) values[C.POST_VALUE_SHARPEN] = sharpen as number;
			core.check(glue.setSharpen(this.sharpen), 'post.set', undefined, true);
		}
		if (outline !== undefined) {
			this.outline = outline !== false;
			if (outline !== false) {
				const { color, hiddenColor, width } = outline;
				if (color !== undefined)
					writeLinearColor(values, color, 'post.set', C.POST_VALUE_OUTLINE_COLOR);
				if (hiddenColor !== undefined) {
					values[C.POST_VALUE_OUTLINE_HIDDEN] = hiddenColor === false ? 0 : 1;
					if (hiddenColor !== false)
						writeLinearColor(values, hiddenColor, 'post.set', C.POST_VALUE_OUTLINE_HIDDEN_COLOR);
				}
				if (width !== undefined) values[C.POST_VALUE_OUTLINE_WIDTH] = width;
			}
			core.check(glue.setOutline(this.outline), 'post.set', undefined, true);
		}
		if (bloom === undefined) return;
		this.bloom = bloom !== false;
		if (bloom !== false) {
			const { intensity, threshold, knee, blend, weights } = bloom;
			writeNumber(values, C.POST_VALUE_BLOOM_INTENSITY, intensity);
			writeNumber(values, C.POST_VALUE_BLOOM_THRESHOLD, threshold);
			writeNumber(values, C.POST_VALUE_BLOOM_KNEE, knee);
			if (blend !== undefined && Object.hasOwn(BLENDS, blend))
				values[C.POST_VALUE_BLOOM_BLEND] = BLENDS[blend];
			if (weights !== undefined)
				for (let level = 0; level < BLOOM_LEVELS; level++)
					values[C.POST_VALUE_BLOOM_WEIGHTS + level] = weights[level] ?? 0;
		}
		this.applyBloom();
	}

	/**
	 * @internal Cuts bloom while the lowest quality tier applies, or gives the sketch's choice back.
	 * The glow's values stay, so leaving the tier draws the glow that the sketch asked for.
	 */
	setQualityBloom(allowed: boolean): void {
		if (allowed === this.bloomAllowed) return;
		this.bloomAllowed = allowed;
		this.applyBloom();
	}

	/** Applies bloom's effective state: the sketch's choice, cut by the lowest quality tier. */
	private applyBloom(): void {
		const on = this.bloom && this.bloomAllowed;
		if (DEV && on && !this.hdrEffects && !this.warnedNoBloom) {
			this.warnedNoBloom = true;
			console.warn(
				'null3D: bloom stays off on this device: it needs HDR color, and the device has no HDR target. See the post-processing concepts page.',
			);
		}
		if (on && this.hdrEffects) this.shaders.need('bloom');
		this.core.check(this.core.glue.setBloom(on), 'post.set', undefined, true);
	}

	/**
	 * Turns the grading controls on with the values that `grading` gives, or off with `false`. A bake
	 * in a job worker turns the values into the table's texels, and the picture shows the new grade
	 * once the texels reach the GPU. The call itself allocates a few numbers, and the frames do no
	 * work for it.
	 */
	private setGrading(grading: GradingSettings | false): void {
		const { core } = this;
		if (grading === false) {
			this.gradeValues = false;
			this.gradeBakes++;
			core.check(core.glue.setGrade(0), 'post.set', undefined, true);
			return;
		}
		const values = resolveGrading(grading, this.gradeValues);
		this.gradeValues = values;
		this.bakeGrade();
	}

	/** Asks a job worker to bake the newest grading values, and gives the core the table's texture. */
	private bakeGrade(): void {
		const values = this.gradeValues;
		const table = this.gradeTable;
		if (!values || !table) return;
		const bake = ++this.gradeBakes;
		const done = ({ texels }: { texels: Float32Array }): void => {
			if (bake !== this.gradeBakes) return;
			const handle = table.write(texels);
			this.core.check(this.core.glue.setGrade(handle), 'post.set', undefined, true);
		};
		// Bakes run one after another, so a later one replaces an earlier one's table when it lands.
		this.gradeSettled = this.gradeSettled.then(() =>
			import('../shared/tasks')
				.then(({ runTaskWithError }) =>
					runTaskWithError<{ texels: Float32Array }>({ name: 'grade' }, { values }, [], gradeError),
				)
				.then(({ texels }) => {
					done({ texels });
				})
				.catch((thrown: unknown) => {
					if (DEV && !this.warnedNoGrade) {
						this.warnedNoGrade = true;
						console.warn(
							`null3D: the grading values could not bake, so the picture keeps its colors: ${thrown instanceof Error ? thrown.message : String(thrown)}.`,
						);
					}
				}),
		);
	}

	/**
	 * @internal Resolves once the newest grading bake has written the table, or has failed. Hold
	 * mode waits for it before it draws the held frame, so that frame shows the grade.
	 */
	gradingSettled(): Promise<void> {
		return this.gradeSettled;
	}

	/**
	 * @internal Clears the built-in grading table and the color lookup table, which a scene swap
	 * frees with the rest of the setup's textures. The next setup sets its own, and the core grades
	 * with none until then, so no frame binds a texture that is gone.
	 */
	resetSceneResources(): void {
		const { core } = this;
		this.lut = false;
		core.check(core.glue.setLut(0), 'post.set', undefined, true);
		// Turning the grading off also drops a bake that the old scene started with its count.
		this.setGrading(false);
	}

	/** Turns depth of field on with the settings that `dof` gives, or off with `false`. */
	private setDof(dof: DofSettings | false, values: Float32Array): void {
		this.dof = dof !== false;
		if (dof) {
			const { focusDistance, aperture, focalLength, maxBlur, blades } = dof;
			writeNumber(values, C.POST_VALUE_DOF_FOCUS_DISTANCE, focusDistance);
			writeNumber(values, C.POST_VALUE_DOF_APERTURE, aperture);
			writeNumber(values, C.POST_VALUE_DOF_FOCAL_LENGTH, focalLength);
			writeNumber(values, C.POST_VALUE_DOF_MAX_BLUR, maxBlur);
			writeNumber(values, C.POST_VALUE_DOF_BLADES, blades);
			if (focalLength === 'camera') values[C.POST_VALUE_DOF_FOCAL_LENGTH] = 0;
			const point = dof.focusPoint ?? (dof.focusDistance === undefined ? undefined : false);
			if (point !== undefined) {
				values[C.POST_VALUE_DOF_FOCUS_ON_POINT] = point ? 1 : 0;
				if (point)
					for (let axis = 0; axis < 3; axis++)
						values[C.POST_VALUE_DOF_FOCUS_POINT + axis] = point[axis] as number;
			}
		}
		if (DEV && this.dof && !this.hdrEffects && !this.warnedNoDof) {
			this.warnedNoDof = true;
			console.warn(
				'null3D: depth of field stays off on this device: it needs HDR color, and the device has no HDR target. See the post-processing concepts page.',
			);
		}
		if (this.dof && this.hdrEffects) this.shaders.need('dof');
		this.core.check(this.core.glue.setDof(this.dof), 'post.set', undefined, true);
	}

	/** Turns motion blur on with the settings that `blur` gives, or off with `false`. */
	private setMotionBlur(blur: MotionBlurSettings | false, values: Float32Array): void {
		this.motionBlur = blur !== false;
		if (blur) {
			writeNumber(values, C.POST_VALUE_MOTION_BLUR_SHUTTER, blur.shutter);
			writeNumber(values, C.POST_VALUE_MOTION_BLUR_MAX, blur.maxBlur);
		}
		if (DEV && this.motionBlur && !this.hdrEffects && !this.warnedNoMotionBlur) {
			this.warnedNoMotionBlur = true;
			console.warn(
				'null3D: motion blur stays off on this device: it needs HDR color, and the device has no HDR target. See the post-processing concepts page.',
			);
		}
		if (this.motionBlur && this.hdrEffects) {
			this.shaders.need('motion_blur');
			this.shaders.need('motion');
		}
		this.core.check(this.core.glue.setMotionBlur(this.motionBlur), 'post.set', undefined, true);
	}

	/**
	 * Says that the next frame shows a cut: the camera or the scene jumps to a new place. That frame
	 * draws no motion blur, and temporal anti-aliasing starts its history again. The engine finds a
	 * large jump of the camera, a change of the active camera and an object that crosses much of the
	 * image in one frame by itself. Call it in the update that makes a smaller jump, such as a cut to
	 * a camera close by. It does nothing while both effects are off.
	 */
	cut(): void {
		this.core.check(this.core.glue.cutPost(), 'post.cut', undefined, true);
	}

	/** Turns automatic exposure on with the settings that `settings` gives, or off with `false`. */
	private setAutoExposure(settings: AutoExposureSettings | false, values: Float32Array): void {
		this.autoExposure = settings !== false;
		if (settings) {
			writeNumber(values, C.POST_VALUE_AUTO_EXPOSURE_CENTER_WEIGHT, settings.centerWeight);
			writeNumber(values, C.POST_VALUE_AUTO_EXPOSURE_SPEED_UP, settings.speedUp);
			writeNumber(values, C.POST_VALUE_AUTO_EXPOSURE_SPEED_DOWN, settings.speedDown);
			writeNumber(values, C.POST_VALUE_AUTO_EXPOSURE_MIN_EV, settings.minEv);
			writeNumber(values, C.POST_VALUE_AUTO_EXPOSURE_MAX_EV, settings.maxEv);
			writeNumber(values, C.POST_VALUE_AUTO_EXPOSURE_COMPENSATION, settings.compensation);
			const { metering, percentiles } = settings;
			if (metering !== undefined && Object.hasOwn(METERINGS, metering))
				values[C.POST_VALUE_AUTO_EXPOSURE_METERING] = METERINGS[metering];
			if (percentiles !== undefined) {
				values[C.POST_VALUE_AUTO_EXPOSURE_PERCENTILES] = percentiles[0];
				values[C.POST_VALUE_AUTO_EXPOSURE_PERCENTILES + 1] = percentiles[1];
			}
		}
		if (DEV && this.autoExposure && !this.hdrEffects && !this.warnedNoExposure) {
			this.warnedNoExposure = true;
			console.warn(
				'null3D: automatic exposure stays off on this device: it needs HDR color, and the device has no HDR target. See the post-processing concepts page.',
			);
		}
		if (this.autoExposure && this.hdrEffects) this.shaders.need('exposure');
		this.core.check(this.core.glue.setAutoExposure(this.autoExposure), 'post.set', undefined, true);
	}

	/** Turns local exposure on with the settings that `settings` gives, or off with `false`. */
	private setLocalExposure(settings: LocalExposureSettings | false, values: Float32Array): void {
		if (settings) {
			writeNumber(values, C.POST_VALUE_LOCAL_EXPOSURE_SHADOWS, settings.shadows);
			writeNumber(values, C.POST_VALUE_LOCAL_EXPOSURE_HIGHLIGHTS, settings.highlights);
		}
		// Keeping the whole picture on both sides changes nothing, so local exposure stays off.
		const shadows = values[C.POST_VALUE_LOCAL_EXPOSURE_SHADOWS];
		const highlights = values[C.POST_VALUE_LOCAL_EXPOSURE_HIGHLIGHTS];
		this.localExposure = settings !== false && !(shadows === 1 && highlights === 1);
		if (DEV && this.localExposure && !this.hdrEffects && !this.warnedNoLocalExposure) {
			this.warnedNoLocalExposure = true;
			console.warn(
				'null3D: local exposure stays off on this device: it needs HDR color, and the device has no HDR target. See the post-processing concepts page.',
			);
		}
		if (this.localExposure && this.hdrEffects) this.shaders.need('local_exposure');
		this.core.check(
			this.core.glue.setLocalExposure(this.localExposure),
			'post.set',
			undefined,
			true,
		);
	}

	/** Turns temporal anti-aliasing on or off, keeping each setting that a call leaves out. */
	private setTaa(taa: TaaSettings | boolean): void {
		this.taa = taa !== false;
		const given = typeof taa === 'object' ? taa : {};
		const settings = this.taaSettings;
		if (given.feedback !== undefined) settings.feedback = given.feedback;
		if (given.jitter !== undefined) settings.jitter = given.jitter !== false;
		if (given.phone !== undefined) settings.phone = given.phone === true;
		if (given.reactive !== undefined) settings.reactive = given.reactive;
		if (given.exposure !== undefined) settings.exposure = given.exposure !== false;
		const feedback = Math.round(Math.min(settings.feedback, 0.99) * 1000);
		if (this.taa && this.hdrEffects) {
			this.shaders.need('taa');
			// The resolve finds a surface that moved by itself from the motion pass's target.
			this.shaders.need('motion');
		}
		this.core.check(
			this.core.glue.setTaa(
				this.taa ? Math.max(feedback, 1) : 0,
				settings.jitter,
				settings.phone,
				REACTIVE_CODES[settings.reactive],
				settings.exposure,
				0,
			),
			'post.set',
			undefined,
			true,
		);
	}

	/** Turns ambient occlusion on with the settings that `ao` gives, or off with `false`. */
	private setAo(ao: AoSettings | false, values: Float32Array): void {
		if (ao !== false) this.core.useLighting('screen_light', 'post.set');
		// Shaders without the screen's light would never read what the pass draws.
		this.ao = ao !== false && !this.core.leftOut.includes('screen_light');
		if (ao !== false) {
			const { radius, thickness, distanceExponent, distanceFalloff, scale, samples, intensity } =
				ao;
			writeNumber(values, C.POST_VALUE_AO_RADIUS, radius);
			writeNumber(values, C.POST_VALUE_AO_THICKNESS, thickness);
			writeNumber(values, C.POST_VALUE_AO_DISTANCE_EXPONENT, distanceExponent);
			writeNumber(values, C.POST_VALUE_AO_DISTANCE_FALLOFF, distanceFalloff);
			writeNumber(values, C.POST_VALUE_AO_SCALE, scale);
			writeNumber(values, C.POST_VALUE_AO_SAMPLES, samples);
			writeNumber(values, C.POST_VALUE_AO_INTENSITY, intensity);
		}
		const on = this.ao && this.occlusionTargets;
		if (on) this.shaders.need('ao');
		if (DEV && this.ao && !this.occlusionTargets && !this.warnedNoAo) {
			this.warnedNoAo = true;
			console.warn(
				'null3D: ambient occlusion stays off on this device: it needs float render targets, and the device has none. See the post-processing concepts page.',
			);
		}
		this.core.check(this.core.glue.setAo(on), 'post.set', undefined, true);
	}

	/** Turns screen-space reflections on with the settings that `ssr` gives, or off with `false`. */
	private setSsr(ssr: SsrSettings | false, values: Float32Array): void {
		if (ssr !== false) this.core.useLighting('screen_reflections', 'post.set');
		// Shaders without the screen's reflections would never read what the pass draws.
		this.ssr = ssr !== false && !this.core.leftOut.includes('screen_reflections');
		if (ssr !== false) {
			const { intensity, maxDistance, thickness, maxRoughness } = ssr;
			writeNumber(values, C.POST_VALUE_SSR_INTENSITY, intensity);
			writeNumber(values, C.POST_VALUE_SSR_MAX_DISTANCE, maxDistance);
			writeNumber(values, C.POST_VALUE_SSR_THICKNESS, thickness);
			writeNumber(values, C.POST_VALUE_SSR_MAX_ROUGHNESS, maxRoughness);
		}
		const on = this.ssr && this.occlusionTargets;
		if (on) {
			// The reflections draw on ambient occlusion's grid, and read the copy of the opaque color
			// that the frame keeps for the steps that sample it.
			this.shaders.need('ao');
			this.shaders.need('color_copy');
		}
		if (DEV && this.ssr && !this.occlusionTargets && !this.warnedNoSsr) {
			this.warnedNoSsr = true;
			console.warn(
				'null3D: screen-space reflections stay off on this device: they need float render targets, and the device has none. Shiny surfaces keep the environment light. See the post-processing concepts page.',
			);
		}
		this.core.check(this.core.glue.setSsr(on), 'post.set', undefined, true);
	}

	/** The core's block of post-processing values, through a view made again after the memory grew. */
	private block(): Float32Array {
		const { core } = this;
		if (!this.values || this.generation !== core.generation) {
			this.values = core.f32(core.glue.postValues(), C.POST_VALUE_COUNT);
			this.generation = core.generation;
		}
		return this.values;
	}

	/** @internal True while the engine draws bloom's glow, which the tier's cut can turn off. */
	get bloomOn(): boolean {
		return this.bloom && this.bloomAllowed;
	}

	/**
	 * @internal True while the engine uses something that needs HDR color: bloom, depth of field,
	 * motion blur, temporal anti-aliasing, automatic or local exposure, a custom effect or a custom tone curve.
	 */
	get needsHdr(): boolean {
		return (
			(this.bloom && this.bloomAllowed) ||
			this.dof ||
			this.motionBlur ||
			this.taa ||
			this.autoExposure ||
			this.localExposure ||
			this.toneCurve !== undefined ||
			this.effects.any
		);
	}

	/**
	 * @internal Draws the effects of the joined shader of template `template` one pass each from now
	 * on, after the thread that draws found that its pipeline failed to build.
	 */
	dropJoin(template: number): void {
		this.effects.dropJoin(template);
	}

	/**
	 * @internal True once after an effect or a tone curve came: the frame draws with pipelines that
	 * may still build, so the thread that draws holds it until they are built. A frame that drew
	 * an effect's pass with no pipeline would show its blank target.
	 */
	takeNewPipelines(): boolean {
		const taken = this.newPipelines;
		this.newPipelines = false;
		return taken;
	}

	/** Warns once in development builds that effects and tone curves stay off on this device. */
	private warnWithoutHdr(): void {
		if (!DEV || this.hdrEffects || this.warnedNoHdr) return;
		this.warnedNoHdr = true;
		console.warn(
			'null3D: custom effects and custom tone curves stay off on this device: they need HDR color, and the device has no HDR target. See the post-processing concepts page.',
		);
	}

	/** @internal True while the sketch has ambient occlusion on, on a device that draws it. */
	get aoOn(): boolean {
		return this.ao && this.occlusionTargets;
	}

	/** @internal True while the sketch has screen-space reflections on, on a device that draws them. */
	get ssrOn(): boolean {
		return this.ssr && this.occlusionTargets;
	}
}

/**
 * Throws E1203 for a value that is not a finite number, and E1213 for one out of its range. The
 * core keeps each post-processing value in 32 bits, so a value that rounds past the largest 32-bit
 * float would become infinite there, and an infinite exposure turns black pixels into NaN.
 */
function checkNumber(name: string, value: number | undefined, max = F32_LIMIT) {
	if (value === undefined) return;
	if (!Number.isFinite(value))
		throw new EngineError('E1203', `post.set() got ${value} for ${name}.`);
	if (value < 0 || value > max) {
		const range =
			max === F32_LIMIT
				? 'outside 0 to the largest 32-bit float, about 3.4e38'
				: `outside 0 to ${max}`;
		throw new EngineError('E1213', `post.set() got ${value} for ${name}, ${range}.`);
	}
}

/** Throws the error of the first setting that `post.set` cannot take. */
function checkSettings(settings: PostSettings): void {
	for (const key in settings)
		if (!(SETTINGS as readonly string[]).includes(key))
			throw new EngineError(
				'E1213',
				`post.set() got the setting ${key}, and this version has only toneMapping, exposure, ev100, bloom, ao, lut, lutIntensity, grading, vignette, outline, dof, motionBlur, ssr, autoExposure, localExposure and sharpen.`,
			);
	const {
		toneMapping,
		exposure,
		ev100,
		bloom,
		ao,
		lut,
		lutIntensity,
		grading,
		vignette,
		outline,
		dof,
		ssr,
		sharpen,
	} = settings;
	checkDof(dof);
	checkMotionBlur(settings.motionBlur);
	checkGrading(grading);
	if (sharpen !== undefined && sharpen !== false) checkNumber('sharpen', sharpen, 1);
	checkGroup('ssr', ssr, SSR_SETTINGS, 'intensity, maxDistance, thickness and maxRoughness');
	if (ssr) {
		checkNumber('ssr.intensity', ssr.intensity, 1);
		checkNumber('ssr.maxDistance', ssr.maxDistance);
		if (ssr.maxDistance === 0)
			throw new EngineError('E1213', 'post.set() got 0 for ssr.maxDistance, which is above 0.');
		checkNumber('ssr.thickness', ssr.thickness);
		checkNumber('ssr.maxRoughness', ssr.maxRoughness, 1);
	}
	checkAutoExposure(settings.autoExposure);
	const { localExposure } = settings;
	checkGroup('localExposure', localExposure, LOCAL_EXPOSURE_SETTINGS, 'shadows and highlights');
	if (localExposure) {
		checkNumber('localExposure.shadows', localExposure.shadows, 1);
		checkNumber('localExposure.highlights', localExposure.highlights, 1);
	}
	checkGroup(
		'ao',
		ao,
		AO_SETTINGS,
		'radius, thickness, distanceExponent, distanceFalloff, scale, samples and intensity',
	);
	if (ao) {
		checkNumber('ao.radius', ao.radius);
		checkNumber('ao.thickness', ao.thickness);
		checkNumber('ao.distanceExponent', ao.distanceExponent);
		if (ao.distanceExponent === 0)
			throw new EngineError('E1213', 'post.set() got 0 for ao.distanceExponent, which is above 0.');
		checkNumber('ao.distanceFalloff', ao.distanceFalloff, 1);
		checkNumber('ao.scale', ao.scale);
		checkNumber('ao.intensity', ao.intensity, 1);
		checkNumber('ao.samples', ao.samples, MAX_AO_SAMPLES);
		if (ao.samples !== undefined && (ao.samples < 1 || !Number.isInteger(ao.samples)))
			throw new EngineError(
				'E1213',
				`post.set() got ${ao.samples} for ao.samples, which takes a whole number from 1 to ${MAX_AO_SAMPLES}.`,
			);
	}
	if (lut !== undefined && lut !== false && !(lut instanceof Lut))
		throw new EngineError(
			'E1213',
			`post.set() got ${String(lut)} for lut, which takes a table from assets.loadLut() or assets.lutFromData(), or false.`,
		);
	checkNumber('lutIntensity', lutIntensity, 1);
	if (
		typeof vignette === 'object' &&
		vignette !== null &&
		('offset' in vignette || 'darkness' in vignette)
	)
		throw new EngineError(
			'E1213',
			"post.set() got three.js's vignette settings offset and darkness. Set size to the offset and intensity to the darkness. Under AgX, keep intensity at 1 or less and set falloff to 3.",
		);
	checkGroup('vignette', vignette, VIGNETTE_SETTINGS, 'intensity, size, falloff and roundness');
	if (vignette) {
		checkNumber('vignette.intensity', vignette.intensity);
		checkNumber('vignette.size', vignette.size);
		checkNumber('vignette.falloff', vignette.falloff);
		if (vignette.falloff === 0)
			throw new EngineError('E1213', 'post.set() got 0 for vignette.falloff, which is above 0.');
		checkNumber('vignette.roundness', vignette.roundness, 1);
	}
	checkGroup('outline', outline, OUTLINE_SETTINGS, 'color, hiddenColor and width');
	if (outline) checkNumber('outline.width', outline.width);
	if (
		typeof toneMapping === 'string' &&
		!Object.hasOwn(CODES, toneMapping) &&
		!toneMapping.includes('toneCurve')
	)
		throw new EngineError(
			'E1213',
			`post.set() got the tone mapping ${JSON.stringify(toneMapping)}, which is not ${TONE_MAPPINGS}.`,
		);
	checkNumber('exposure', exposure);
	checkEv100(ev100);
	checkGroup('bloom', bloom, BLOOM_SETTINGS, 'intensity, threshold, knee, blend and weights');
	if (!bloom) return;
	checkNumber('bloom.intensity', bloom.intensity);
	checkNumber('bloom.threshold', bloom.threshold);
	checkNumber('bloom.knee', bloom.knee);
	if (bloom.blend !== undefined && !Object.hasOwn(BLENDS, bloom.blend))
		throw new EngineError(
			'E1213',
			`post.set() got the bloom blend ${JSON.stringify(bloom.blend)}, which is not 'mix', 'add' or 'screen'.`,
		);
	const { weights } = bloom;
	if (weights === undefined) return;
	if (!Array.isArray(weights) || weights.length < 1 || weights.length > BLOOM_LEVELS)
		throw new EngineError(
			'E1213',
			`post.set() got ${String(weights)} for bloom.weights, which takes a list of 1 to ${BLOOM_LEVELS} numbers.`,
		);
	for (const weight of weights) checkNumber('a bloom weight', weight);
	if (!weights.some((weight) => weight > 0))
		throw new EngineError(
			'E1213',
			'post.set() got bloom weights that are all 0. Give at least one level a weight above 0.',
		);
}

/** Throws E1213 for a value that is not above 0, after `checkNumber`'s checks. */
function checkPositive(name: string, value: number | undefined): void {
	checkNumber(name, value);
	if (value === 0)
		throw new EngineError('E1213', `post.set() got 0 for ${name}, which is above 0.`);
}

/** Throws the error of the first depth of field setting that `post.set` cannot take. */
function checkDof(dof: DofSettings | false | undefined): void {
	checkGroup(
		'dof',
		dof,
		[...DOF_NUMBERS, 'focusPoint'],
		'focusDistance, focusPoint, aperture, focalLength, maxBlur and blades',
	);
	if (!dof) return;
	const { focusDistance, focusPoint, aperture, focalLength, maxBlur, blades } = dof;
	checkPositive('dof.focusDistance', focusDistance);
	checkPositive('dof.aperture', aperture);
	if (focalLength !== 'camera') checkPositive('dof.focalLength', focalLength);
	checkNumber('dof.maxBlur', maxBlur, MAX_DOF_BLUR);
	if (
		blades !== undefined &&
		blades !== 0 &&
		!(Number.isInteger(blades) && blades >= 3 && blades <= 12)
	)
		throw new EngineError(
			'E1213',
			`post.set() got ${blades} for dof.blades, which takes 0 for a round aperture or a whole number from 3 to 12.`,
		);
	if (
		focusPoint !== undefined &&
		focusPoint !== false &&
		!(
			typeof focusPoint === 'object' &&
			focusPoint !== null &&
			[0, 1, 2].every((axis) => Number.isFinite(focusPoint[axis]))
		)
	)
		throw new EngineError(
			'E1213',
			`post.set() got ${String(focusPoint)} for dof.focusPoint, which takes a point of three finite numbers, such as [0, 1, -5], or false.`,
		);
}

/** Throws the error of the first motion blur setting that `post.set` cannot take. */
function checkMotionBlur(blur: MotionBlurSettings | false | undefined): void {
	checkGroup('motionBlur', blur, MOTION_BLUR_SETTINGS, 'shutter and maxBlur');
	if (!blur) return;
	checkNumber('motionBlur.shutter', blur.shutter, MAX_SHUTTER);
	checkNumber('motionBlur.maxBlur', blur.maxBlur, MAX_MOTION_BLUR);
}

/** Throws the error of the first automatic exposure setting that `post.set` cannot take. */
function checkAutoExposure(settings: AutoExposureSettings | false | undefined): void {
	checkGroup(
		'autoExposure',
		settings,
		EXPOSURE_SETTINGS,
		'metering, percentiles, centerWeight, speedUp, speedDown, minEv, maxEv and compensation',
	);
	if (!settings) return;
	const { metering, percentiles, centerWeight, speedUp, speedDown, minEv, maxEv, compensation } =
		settings;
	if (metering !== undefined && !Object.hasOwn(METERINGS, metering))
		throw new EngineError(
			'E1213',
			`post.set() got the metering ${JSON.stringify(metering)}, which is not 'mean' or 'percentile'.`,
		);
	if (percentiles !== undefined) {
		if (!Array.isArray(percentiles) || percentiles.length !== 2)
			throw new EngineError(
				'E1213',
				`post.set() got ${String(percentiles)} for autoExposure.percentiles, which takes two numbers from 0 to 1, such as [0.1, 0.9].`,
			);
		checkNumber('the first of autoExposure.percentiles', percentiles[0], 1);
		checkNumber('the second of autoExposure.percentiles', percentiles[1], 1);
		if (percentiles[0] > percentiles[1])
			throw new EngineError(
				'E1213',
				`post.set() got [${percentiles[0]}, ${percentiles[1]}] for autoExposure.percentiles. Give the lower share first.`,
			);
	}
	checkNumber('autoExposure.centerWeight', centerWeight, 1);
	checkNumber('autoExposure.speedUp', speedUp);
	checkNumber('autoExposure.speedDown', speedDown);
	checkStops('autoExposure.minEv', minEv);
	checkStops('autoExposure.maxEv', maxEv);
	checkStops('autoExposure.compensation', compensation);
	if (minEv !== undefined && maxEv !== undefined && minEv > maxEv)
		throw new EngineError(
			'E1213',
			`post.set() got ${minEv} for autoExposure.minEv and ${maxEv} for maxEv. Give minEv no higher than maxEv.`,
		);
}

/** Throws E1203 for stops that are not a finite number, and E1213 for stops out of their range. */
function checkStops(name: string, value: number | undefined): void {
	if (value === undefined) return;
	if (typeof value !== 'number' || !Number.isFinite(value))
		throw new EngineError('E1203', `post.set() got ${String(value)} for ${name}.`);
	if (Math.abs(value) > MAX_EXPOSURE_STOPS)
		throw new EngineError(
			'E1213',
			`post.set() got ${value} for ${name}, outside ${-MAX_EXPOSURE_STOPS} to ${MAX_EXPOSURE_STOPS} stops.`,
		);
}

/** Throws E1203 for an EV100 that is not a number or `false`, and E1213 for one out of its range. */

function checkEv100(ev100: number | false | undefined): void {
	if (ev100 === undefined || ev100 === false) return;
	if (typeof ev100 !== 'number' || !Number.isFinite(ev100))
		throw new EngineError('E1203', `post.set() got ${String(ev100)} for ev100.`);
	if (ev100 < EV100_MIN || ev100 > EV100_MAX)
		throw new EngineError(
			'E1213',
			`post.set() got ${ev100} for ev100, outside ${EV100_MIN} to ${EV100_MAX}.`,
		);
}

/**
 * Throws E1213 unless a group of settings, such as bloom's, is undefined, false, or an object of
 * only the keys in `keys`, which `listed` names for the error.
 */
function checkGroup(
	name: string,
	group: object | false | undefined,
	keys: readonly string[],
	listed: string,
): void {
	if (group === undefined || group === false) return;
	if (typeof group !== 'object' || group === null)
		throw new EngineError(
			'E1213',
			`post.set() got ${String(group)} for ${name}, which takes ${name} settings or false.`,
		);
	for (const key in group)
		if (!keys.includes(key))
			throw new EngineError(
				'E1213',
				`post.set() got the ${name} setting ${key}, and ${name} has only ${listed}.`,
			);
}

/** The grading values of a picture that the sketch grades with none. */
const NEUTRAL_GRADE: GradeValues = {
	whiteBalance: [6500, 0],
	lift: [0, 0, 0],
	gamma: [1, 1, 1],
	gain: [1, 1, 1],
	saturation: 1,
	shadows: [0.5, 0.5, 0.5],
	highlights: [0.5, 0.5, 0.5],
	balance: 0,
	strength: 0,
};

/** The grading's setting names, and each group's. */
const GRADING_SETTINGS = [
	'whiteBalance',
	'lift',
	'gamma',
	'gain',
	'saturation',
	'splitToning',
] as const;
const WHITE_BALANCE_SETTINGS = ['temperature', 'tint'] as const;
const SPLIT_TONING_SETTINGS = ['shadows', 'highlights', 'balance', 'strength'] as const;

/** Keeps `value` within `low` and `high`. */
const within = (value: number, low: number, high: number): number =>
	Number.isFinite(value) ? Math.min(Math.max(value, low), high) : low;

/** The display color of an input: a color's channels as the canvas holds them, from 0 to 1. */
function displayColor(color: ColorInput, call: string): Rgb {
	if (typeof color === 'string' || typeof color === 'number') {
		const value = hexValue(color);
		if (value < 0) throw invalidColor(color, call, 1);
		return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
	}
	if (color?.length !== 3 || !color.every(isComponent)) throw invalidColor(color, call, 1);
	return [color[0], color[1], color[2]];
}

/** Three clamped numbers of a channel setting, or the values that `previous` holds. */
function channels(given: Rgb | undefined, previous: Rgb, low: number, high: number): Rgb {
	if (!given) return [previous[0], previous[1], previous[2]];
	return [
		within(given[0] as number, low, high),
		within(given[1] as number, low, high),
		within(given[2] as number, low, high),
	];
}

/**
 * The grading values that `settings` names, with the values that `previous` holds where the call
 * leaves a setting out. A value that the call gives out of its range is clamped: development builds
 * refuse it in `checkSettings` first.
 */
function resolveGrading(settings: GradingSettings, previous: GradeValues | false): GradeValues {
	const base = previous || NEUTRAL_GRADE;
	const whiteBalance = settings.whiteBalance === false ? undefined : settings.whiteBalance;
	const split = settings.splitToning === false ? undefined : settings.splitToning;
	const temperature = whiteBalance?.temperature;
	const tint = whiteBalance?.tint;
	return {
		whiteBalance: [
			within(temperature ?? base.whiteBalance[0], 1667, 25000),
			within(tint ?? base.whiteBalance[1], -1, 1),
		],
		lift: channels(settings.lift, base.lift, -1, 1),
		gamma: channels(settings.gamma, base.gamma, 1e-4, 1000),
		gain: channels(settings.gain, base.gain, 0, 1000),
		saturation: within(settings.saturation ?? base.saturation, 0, 100),
		shadows:
			split?.shadows === undefined
				? ([...base.shadows] as Rgb)
				: displayColor(split.shadows, 'post.set'),
		highlights:
			split?.highlights === undefined
				? ([...base.highlights] as Rgb)
				: displayColor(split.highlights, 'post.set'),
		balance: within(split?.balance ?? base.balance, -1, 1),
		strength: within(split?.strength ?? base.strength, 0, 1),
	};
}

/**
 * The error that a bake's task fails with: the codes that a task's load or run failure reports,
 * with its message.
 */
function gradeError(
	code: 'E1405' | 'E1406' | 'E1418' | 'E1422' | 'E1423',
	message: string,
): EngineError {
	return new EngineError(code, message);
}

/** Throws E1203 for a value that is not a finite number, and E1213 for one outside `low` to `high`. */
function checkRange(name: string, value: number | undefined, low: number, high: number): void {
	if (value === undefined) return;
	if (typeof value !== 'number' || !Number.isFinite(value))
		throw new EngineError('E1203', `post.set() got ${String(value)} for ${name}.`);
	if (value < low || value > high)
		throw new EngineError(
			'E1213',
			`post.set() got ${value} for ${name}, outside ${low} to ${high}.`,
		);
}

/**
 * Throws E1213 unless `value`, a setting of three channels, is three numbers in `low` to `high`.
 * With `aboveZero`, each channel must be above 0 instead.
 */
function checkChannels(
	name: string,
	value: Rgb | undefined,
	low: number,
	high: number,
	aboveZero = false,
): void {
	if (value === undefined) return;
	if (!Array.isArray(value) || value.length !== 3)
		throw new EngineError(
			'E1213',
			`post.set() got ${String(value)} for grading.${name}, which takes three numbers, one for each channel.`,
		);
	for (const channel of value) {
		if (aboveZero) {
			if (typeof channel !== 'number' || !Number.isFinite(channel))
				throw new EngineError(
					'E1203',
					`post.set() got ${String(channel)} for a grading.${name} channel.`,
				);
			if (channel <= 0)
				throw new EngineError(
					'E1213',
					`post.set() got ${String(value)} for grading.${name}, which takes each channel above 0.`,
				);
		} else {
			checkRange(`a grading.${name} channel`, channel, low, high);
		}
	}
}

/** Throws the error of the first grading setting that `post.set` cannot take. */
function checkGrading(grading: GradingSettings | false | undefined): void {
	checkGroup(
		'grading',
		grading,
		GRADING_SETTINGS,
		'whiteBalance, lift, gamma, gain, saturation and splitToning',
	);
	if (!grading) return;
	checkGroup(
		'grading.whiteBalance',
		grading.whiteBalance,
		WHITE_BALANCE_SETTINGS,
		'temperature and tint',
	);
	const whiteBalance = grading.whiteBalance;
	if (whiteBalance) {
		checkRange('grading.whiteBalance.temperature', whiteBalance.temperature, 1667, 25000);
		checkRange('grading.whiteBalance.tint', whiteBalance.tint, -1, 1);
	}
	checkChannels('lift', grading.lift, -1, 1);
	checkChannels('gamma', grading.gamma, 0, 0, true);
	checkChannels('gain', grading.gain, 0, Number.MAX_VALUE);
	checkNumber('grading.saturation', grading.saturation);
	checkGroup(
		'grading.splitToning',
		grading.splitToning,
		SPLIT_TONING_SETTINGS,
		'shadows, highlights, balance and strength',
	);
	const split = grading.splitToning;
	if (!split) return;
	checkRange('grading.splitToning.balance', split.balance, -1, 1);
	checkRange('grading.splitToning.strength', split.strength, 0, 1);
}

/** The full-screen feature adapter's module, shared by every call that waits for it. */
const featureEffectCode = importOnce(() => import('./feature-effects'));

/**
 * The full-screen feature adapter, which loads at the first call that places a feature, so a page
 * that places none downloads none of it. Throws E1406 when its code does not download.
 */
async function loadFeatureEffects(call: string): Promise<typeof import('./feature-effects')> {
	try {
		return await featureEffectCode();
	} catch (error) {
		throw new EngineError(
			'E1406',
			`the feature effect code did not download for ${call}(): ${reasonOf(error)}.`,
		);
	}
}
