// The view from under the water. Each pixel whose line of sight starts under the waving surface
// reads as seen through flowing water: the current bends the light in a slow wobble that runs
// downstream, caustics play over the bed and the stones under the surface, and the water swallows
// the light with distance, into its own color. The test is per pixel, from the point where the
// pixel's line of sight leaves the camera's near plane, so a camera half under the water splits the
// picture at the waterline, as a real one does. The effect is added only while the camera is near or
// under the water, so it costs nothing elsewhere.
import {
	type Effect,
	type PerspectiveCamera,
	quat,
	type SketchContext,
	vec3,
} from '@null3d/engine';
import { cameraPlace, cameraTurn } from './camera-world';
import { startWaterMath, waterMath } from './math-wasm';
import underwaterShader from './underwater.wgsl';
import type { Water } from './water';

/** The camera's own axes before it turns: right, up and back. */
const RIGHT: [number, number, number] = [1, 0, 0];
const UP: [number, number, number] = [0, 1, 0];
const BACK: [number, number, number] = [0, 0, 1];

/** How much of the light the water swallows for each meter along the view. */
const DENSITY = 0.07;
/** The water's own color, as a share of the air's color at the horizon in each channel. */
const GREEN = [0.22, 0.42, 0.4] as const;
/**
 * How near above the surface the camera comes before the effect is added, and how far above it the
 * camera goes before the effect is removed, in meters. An effect takes a few frames to start
 * drawing after it is added, so it is added before the camera reaches the water, and the first
 * pixel that dips under the surface already reads as under the water.
 */
const READY = 0.6;
const RELEASE = 1;

/**
 * Options of `createUnderwater`.
 *
 * @category api/water
 */
export interface UnderwaterOptions {
	/** How much of the light the water swallows for each meter along the view. It is 0.07. */
	readonly density?: number;
	/**
	 * The water's own color, as a share of the air's color at the horizon in each channel. It is
	 * `[0.22, 0.42, 0.4]`, the green of clear water.
	 */
	readonly color?: readonly [red: number, green: number, blue: number];
	/**
	 * How fast the water swallows red, green and blue, as factors of `density`. It is `[1, 1, 1]`.
	 * Real water swallows red first, so far things turn blue green: `[2, 0.8, 0.7]`.
	 */
	readonly absorption?: readonly [red: number, green: number, blue: number];
	/**
	 * How strongly the surface's underside mirrors the bed, from 0 to 1. Light leaves the water only
	 * through a round window overhead, and a flatter view meets a mirror. It is 0, which shows the
	 * world above at every angle. The mirror shows only what the picture itself shows, and it fades
	 * into the water's color about 20 m from the surface and 40 m from the camera.
	 */
	readonly mirror?: number;
	/**
	 * The share of the caustics that the effect lays over the bed. It is 1. Give 0 for a bed whose own
	 * material draws them.
	 */
	readonly bedCaustics?: number;
	/** How near above the surface the camera comes before the effect is added. It is 0.6 m. */
	readonly ready?: number;
	/** How far above the surface the camera goes before the effect is removed. It is 1 m. */
	readonly release?: number;
}

/**
 * The view from under the water, which the scene drives in each frame.
 *
 * @category api/water
 */
export interface Underwater {
	/**
	 * Turns the effect on while the camera is under the water's surface at the sketch's time, and
	 * fits it to the frame's light. A camera that no body of water covers stands in air at any height.
	 *
	 * For a camera under a parent, such as one on a boat, call it in `onLateUpdate`, after the boat
	 * moves in `onUpdate`. In `onUpdate` it follows such a camera one frame behind, and the waterline
	 * then stands beside the surface that the frame draws. The parent takes a scale of 1.
	 */
	update(
		air: readonly [red: number, green: number, blue: number],
		caustics: readonly [red: number, green: number, blue: number],
	): void;
	/** Removes the effect, if it draws. */
	destroy(): void;
}

/**
 * Makes the view from under the water whose surface the `water` object draws, for `camera`. The
 * waterline follows the same long waves as the surface, and the effect fades the light at the same
 * current, so a camera that dips under the water sees the world through it.
 *
 * @category api/water
 */
export function createUnderwater(
	{ post, time }: SketchContext,
	camera: PerspectiveCamera,
	water: Water,
	options: UnderwaterOptions = {},
): Underwater {
	startWaterMath();
	const out = new Float64Array(15);
	const density = options.density ?? DENSITY;
	const color = options.color ?? GREEN;
	const ready = options.ready ?? READY;
	const release = options.release ?? RELEASE;
	const mirror = options.mirror ?? 0;
	const bedCaustics = options.bedCaustics ?? 1;
	const absorption = options.absorption ?? [1, 1, 1];
	if (!(mirror >= 0 && mirror <= 1))
		throw new Error(`@null3d/water: the mirror must be a number from 0 to 1, and it is ${mirror}`);
	if (!(bedCaustics >= 0 && bedCaustics < Number.POSITIVE_INFINITY))
		throw new Error(
			`@null3d/water: bedCaustics must be a finite number from 0, and it is ${bedCaustics}`,
		);
	if (
		absorption.length !== 3 ||
		!absorption.every((share) => share >= 0 && share < Number.POSITIVE_INFINITY)
	)
		throw new Error(
			`@null3d/water: the absorption must be three finite numbers from 0, and it is [${absorption.join(', ')}]`,
		);
	const [red, green, blue] = absorption;
	const eye = vec3.create();
	const turn = quat.create();
	const right = vec3.create();
	const up = vec3.create();
	const back = vec3.create();
	const tint: [number, number, number] = [0, 0, 0];
	const caustics: [number, number, number] = [0, 0, 0];
	const current: [number, number] = [0, 0];
	const waves: [number, number, number] = [0, 0, 0];
	// The point that the surface is asked about, and its height, current and waves and whether water
	// covers it, in lists, since a call that the browser does not inline boxes each fraction that it passes.
	const place = new Float64Array(3);
	const sample = new Float64Array(7);
	// Where the middle of a shifted view lies, in the view's half sizes.
	const shift: [number, number] = [0, 0];
	let effect: Effect | null = null;
	// The lens from the camera's field of view, worked out again only when that changes.
	let fov = Number.NaN;
	let lens = 0;
	return {
		update(air, light) {
			cameraPlace(camera, eye);
			place[0] = eye[0] as number;
			place[1] = eye[2] as number;
			place[2] = time.now;
			water.sampleAt(place, sample);
			const above = (eye[1] as number) - (sample[0] as number);
			// A camera lower than the water but beside it, as one next to a fall, stands in air.
			if (sample[6] === 0 || above > (effect ? release : ready)) {
				if (effect) post.removeEffect(effect);
				effect = null;
				return;
			}
			cameraTurn(camera, turn);
			const math = waterMath();
			if (math) {
				math.underwaterFrame(turn, air, light, color, out);
				for (let c = 0; c < 3; c++) {
					right[c] = out[c] as number;
					up[c] = out[3 + c] as number;
					back[c] = out[6 + c] as number;
					tint[c] = out[9 + c] as number;
					caustics[c] = out[12 + c] as number;
				}
			} else {
				vec3.transformQuat(right, RIGHT, turn);
				vec3.transformQuat(up, UP, turn);
				vec3.transformQuat(back, BACK, turn);
				for (let c = 0; c < 3; c++) {
					tint[c] = (air[c] as number) * (color[c] as number);
					caustics[c] = light[c] as number;
				}
			}
			for (let c = 0; c < 3; c++) caustics[c] = (caustics[c] as number) * bedCaustics;
			current[0] = sample[1] as number;
			current[1] = sample[2] as number;
			for (let c = 0; c < 3; c++) waves[c] = sample[3 + c] as number;
			// The lens changes with the depth of field's focal length.
			const zoomed = camera.fov !== fov;
			if (zoomed) {
				fov = camera.fov;
				lens = Math.tan((fov * Math.PI) / 360);
			}
			const lensShift = camera.lensShift;
			const shifted = 2 * lensShift[0] !== shift[0] || 2 * lensShift[1] !== shift[1];
			shift[0] = 2 * lensShift[0];
			shift[1] = 2 * lensShift[1];
			if (!effect) {
				effect = post.addEffect({
					wgsl: underwaterShader,
					uniforms: {
						tint,
						caustics,
						level: water.level,
						shift,
						eye,
						current,
						lens,
						up,
						near: camera.near,
						back,
						mirror,
						right,
						waves,
						red: density * red,
						green: density * green,
						blue: density * blue,
					},
				});
				return;
			}
			post.setEffectUniform(effect, 'tint', tint);
			post.setEffectUniform(effect, 'caustics', caustics);
			post.setEffectUniform(effect, 'eye', eye);
			post.setEffectUniform(effect, 'right', right);
			post.setEffectUniform(effect, 'up', up);
			post.setEffectUniform(effect, 'back', back);
			if (zoomed) post.setEffectUniform(effect, 'lens', lens);
			if (shifted) post.setEffectUniform(effect, 'shift', shift);
			post.setEffectUniform(effect, 'current', current);
			post.setEffectUniform(effect, 'waves', waves);
		},
		destroy() {
			if (effect) post.removeEffect(effect);
			effect = null;
		},
	};
}
