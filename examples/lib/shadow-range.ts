// The sun's shadow range of a scene, which follows the camera. Close up it holds the range that the
// scene asks for, so the near shadows stay sharp. As the camera draws back it grows, so the scene's
// core never passes the range's far edge and its shadows never vanish at once.
import { type DirectionalLight, type PerspectiveCamera, quat, vec3 } from '@null3d/engine';

/**
 * The sun's shadow range of a scene. Close up it holds the range the scene asks for, which keeps
 * the near shadows sharp. As the camera draws back it grows, so the scene's core never passes the
 * range's far edge and its shadows never vanish at once.
 */
export interface ShadowReach {
	/** The range close up, in meters, and the least it ever is. */
	distance: number;
	/** The middle of the part of the scene that must always have its shadows. */
	center: readonly [number, number, number];
	/** That part's radius, in meters. */
	radius: number;
}

/** How much longer each step of the shadow range is than the one before, as the engine's own. */
const SHADOW_LADDER = 1.25;

/** The direction a camera looks along, before its rotation. */
const AHEAD: readonly [number, number, number] = [0, 0, -1];

/**
 * The largest move of the camera, in meters, and turn of its view, in radians, in one frame that
 * still counts as the camera standing at rest. A camera that moved more only raises the range.
 */
const REST_MOVE = 1e-3;
const REST_TURN = 1e-4;

/** The shortest step of the ladder up from `base` that reaches `raw`, in meters. */
function ladderStep(raw: number, base: number): number {
	const steps = Math.max(
		0,
		Math.ceil(Math.log(Math.max(raw, base) / base) / Math.log(SHADOW_LADDER) - 1e-9),
	);
	return base * SHADOW_LADDER ** steps;
}

/**
 * The shadow range for a need of `raw` meters, from a held range of `held`: the shortest step of the
 * ladder up from `base` that reaches the need. It rises at once, also while the camera moves, so
 * the scene's core never leaves the range. It falls only once the need is a whole step below the
 * held range and the camera stands at rest: a fall changes the cascade split and the size of their
 * texels in one frame, which reads as the shadows changing as the camera travels. A moving camera
 * therefore keeps the range it has until the need passes it. A need of zero or less is the scene's
 * core behind the camera, which asks for the base range alone.
 */
export function shadowStep(raw: number, held: number, base: number, moving = false): number {
	const up = ladderStep(raw, base);
	if (up > held) return up;
	return !moving && raw < held / SHADOW_LADDER ** 2 ? up : held;
}

/** The sun's shadow range, fitted to the camera's place and direction. */
export interface ShadowRange {
	/** The range now, in meters. */
	readonly distance: number;
	/** Fits the range to where the camera looks now. */
	fit(): void;
}

/** Makes a sun's shadow range, and holds its first range now. */
export function createShadowRange(
	sun: DirectionalLight,
	camera: PerspectiveCamera,
	reach: ShadowReach,
): ShadowRange {
	let distance = reach.distance;
	sun.setShadow({ distance });
	const eye = vec3.create();
	const turn = quat.create();
	const ahead = vec3.create();
	const lastEye = vec3.create();
	const lastAhead = vec3.create();
	let fitted = false;
	return {
		get distance() {
			return distance;
		},
		fit() {
			camera.getPosition(eye);
			camera.getRotation(turn);
			vec3.transformQuat(ahead, AHEAD, turn);
			let moving = false;
			if (fitted) {
				const moved = Math.hypot(
					(eye[0] as number) - (lastEye[0] as number),
					(eye[1] as number) - (lastEye[1] as number),
					(eye[2] as number) - (lastEye[2] as number),
				);
				const turned = Math.hypot(
					(ahead[0] as number) - (lastAhead[0] as number),
					(ahead[1] as number) - (lastAhead[1] as number),
					(ahead[2] as number) - (lastAhead[2] as number),
				);
				moving = moved > REST_MOVE || turned > REST_TURN;
			}
			lastEye[0] = eye[0] as number;
			lastEye[1] = eye[1] as number;
			lastEye[2] = eye[2] as number;
			lastAhead[0] = ahead[0] as number;
			lastAhead[1] = ahead[1] as number;
			lastAhead[2] = ahead[2] as number;
			fitted = true;
			const [cx, cy, cz] = reach.center;
			const along =
				(cx - (eye[0] as number)) * (ahead[0] as number) +
				(cy - (eye[1] as number)) * (ahead[1] as number) +
				(cz - (eye[2] as number)) * (ahead[2] as number);
			const next = shadowStep(along + reach.radius, distance, reach.distance, moving);
			if (next === distance) return;
			distance = next;
			sun.setShadow({ distance: next });
		},
	};
}
