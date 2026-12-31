// Heat shimmer: air that wobbles over hot ground, roofs and fire. The scene places boxes of hot air,
// and an effect bends the picture where the view passes through them. The more hot air a line of
// sight crosses, the more it bends, so the shimmer grows with distance by itself. The effect is in
// the chain only while its strength is above 0, so it costs nothing elsewhere.
import {
	type Effect,
	type PerspectiveCamera,
	quat,
	type SketchContext,
	vec3,
} from '@null3d/engine';
import heatShader from './heat.wgsl';
import { BAD_OPTION, DESTROYED, particlesError } from './namespace';

/** The names of a box's two uniforms, for each box that the effect holds. */
const BOXES = [
	{ air: 'air_a', half: 'half_a' },
	{ air: 'air_b', half: 'half_b' },
	{ air: 'air_c', half: 'half_c' },
] as const;

/** The length of a ripple in meters, where the options give none. */
const RIPPLE = 0.1;
/** The ripples' own length in radians, at the coarsest size that the shader draws. */
const COARSEST = 0.27;

/**
 * A box of hot air.
 *
 * @category api/particles
 */
export interface HotAir {
	/** The middle of the box's floor, in meters. The air is hottest there. */
	readonly position: readonly [x: number, y: number, z: number];
	/**
	 * The width, height and depth of the box, in meters. The air cools to nothing at its top. A line
	 * of sight right through a small box bends about as much as one through a wide box, up to a box
	 * that is 200 m wide and deep.
	 */
	readonly size: readonly [width: number, height: number, depth: number];
	/** How strongly this air bends the picture, next to the other boxes. The default is 1. */
	readonly strength?: number;
}

/**
 * Options of `createHeatShimmer`.
 *
 * @category api/particles
 */
export interface HeatShimmerOptions {
	/** The boxes of hot air, from 1 to 3. A band over paving is one wide, low box. */
	readonly air: readonly HotAir[];
	/**
	 * The distance from the camera, in meters, under which no air bends the picture. The default is
	 * 0. Give a scene that people walk through about 20.
	 */
	readonly start?: number;
	/** The length of a ripple in meters, for hot air near the camera. The default is 0.1. */
	readonly ripple?: number;
}

/**
 * Heat shimmer that the scene drives in each frame.
 *
 * @category api/particles
 */
export interface HeatShimmer {
	/**
	 * Fits the shimmer to the camera. For a camera under a parent, call it in `onLateUpdate`: in
	 * `onUpdate` it follows such a camera one frame behind. The parent takes a scale of 1.
	 *
	 * `strength` scales every box, and 1 is a hot day. Lower it with the sun. At 0 the effect leaves
	 * the frame and costs nothing. Without a call the air keeps the camera's last place, so call it
	 * in every frame.
	 */
	update(strength?: number): void;
	/** Removes the effect. */
	destroy(): void;
}

/** Refuses a list that is not `count` numbers above `least` which stay finite as 32-bit floats. */
function check(name: string, list: readonly number[], count: number, least: number): void {
	const fits = (value: number) => Number.isFinite(Math.fround(value)) && Math.fround(value) > least;
	if (list.length !== count || !list.every(fits))
		throw particlesError(
			BAD_OPTION,
			`${name} must be ${count} finite numbers${least === 0 ? ' above 0' : ''}, and it is [${list.join(', ')}]`,
		);
}

/** Refuses a number that is not at least 0 and finite as a 32-bit float. */
function checkShare(name: string, value: number): void {
	if (!(value >= 0 && Number.isFinite(Math.fround(value))))
		throw particlesError(BAD_OPTION, `${name} must be a finite number from 0, and it is ${value}`);
}

/** Refuses options that the effect cannot draw. */
function checkOptions({ air, start = 0, ripple = RIPPLE }: HeatShimmerOptions): void {
	if (air.length < 1 || air.length > BOXES.length)
		throw particlesError(
			BAD_OPTION,
			`createHeatShimmer takes 1 to ${BOXES.length} boxes of hot air, and it has ${air.length}`,
		);
	for (const { position, size, strength = 1 } of air) {
		check('the position of hot air', position, 3, Number.NEGATIVE_INFINITY);
		check('the size of hot air', size, 3, 0);
		checkShare('the strength of hot air', strength);
	}
	checkShare('start', start);
	check('ripple', [ripple], 1, 0);
}

/**
 * Makes air wobble over hot ground, roofs and fire, in the view of `camera`. The scene places the
 * boxes of hot air, and calls `update` in each frame. A later change of the options changes nothing.
 *
 * @category api/particles
 */
export function createHeatShimmer(
	{ post }: SketchContext,
	camera: PerspectiveCamera,
	options: HeatShimmerOptions,
): HeatShimmer {
	checkOptions(options);
	const { start = 0, ripple = RIPPLE } = options;
	// Copies, so that a scene which changes its own lists later cannot bend a box half way.
	const count = options.air.length;
	const middles = Float64Array.from(
		options.air.flatMap(({ position: [x, y, z], size }) => [x, y + size[1] / 2, z]),
	);
	const halves = options.air.map(({ size: [w, h, d] }) => [w / 2, h / 2, d / 2] as const);
	const weights = Float64Array.from(options.air, (box) => box.strength ?? 1);
	const strongest = Math.max(...weights);
	const eye = vec3.create();
	const turn = quat.create();
	// Lists that every frame fills again, so that a frame makes no garbage.
	const boxes = BOXES.map((): [number, number, number, number] => [0, 0, 0, 0]);
	const lens: [number, number, number] = [0, 0, 0];
	let effect: Effect | null = null;
	let destroyed = false;
	const remove = () => {
		if (effect) post.removeEffect(effect);
		effect = null;
	};
	/** Adds the effect with the values that stay the same from frame to frame. */
	const add = (): Effect => {
		const uniforms: Record<string, number | readonly number[]> = {
			start,
			ripples: Math.log2(COARSEST / ripple),
		};
		for (const [at, box] of BOXES.entries()) {
			uniforms[box.half] = halves[at] ?? [1, 1, 1];
		}
		return post.addEffect({ wgsl: heatShader, uniforms });
	};
	/**
	 * Reads where the camera stands in the world and how it is turned. The world getters give
	 * this frame's place in `onLateUpdate`, and the frame before's in `onUpdate`. So a camera with no
	 * parent, whose own values are the world's, reads those.
	 */
	const readCamera = () => {
		if (camera.getParent()) {
			camera.getWorldPosition(eye);
			camera.getWorldQuaternion(turn);
		} else {
			camera.getPosition(eye);
			camera.getRotation(turn);
		}
	};
	return {
		update(strength = 1) {
			if (destroyed) throw particlesError(DESTROYED, 'this heat shimmer was destroyed');
			checkShare('the strength', strength);
			if (strength * strongest === 0) {
				remove();
				return;
			}
			effect ??= add();
			readCamera();
			for (let at = 0; at < count; at++) {
				const box = boxes[at] as [number, number, number, number];
				for (let axis = 0; axis < 3; axis++)
					box[axis] = (middles[3 * at + axis] as number) - (eye[axis] as number);
				box[3] = (weights[at] as number) * strength;
				post.setEffectUniform(effect, (BOXES[at] as (typeof BOXES)[number]).air, box);
			}
			post.setEffectUniform(effect, 'turn', turn);
			const { fov, lensShift } = camera;
			lens[0] = Math.tan((fov * Math.PI) / 360);
			lens[1] = 2 * lensShift[0];
			lens[2] = 2 * lensShift[1];
			post.setEffectUniform(effect, 'lens', lens);
		},
		destroy() {
			remove();
			destroyed = true;
		},
	};
}
