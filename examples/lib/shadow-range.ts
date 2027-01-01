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
	/**
	 * True keeps the range from falling while the camera moves: it rises at once when the need
	 * passes it and falls only while the camera stands at rest. A fall changes the cascade split
	 * and the size of their texels in one frame, which reads as the shadows changing as the camera
	 * travels. Left out, the range follows the former ladder: it also falls while the camera moves
	 * once the need is a whole step below it. Set it where the route already holds its longest
	 * range for much of its loop and the far texels stay fine: a route that never rests keeps its
	 * longest range for the whole loop when this is set, so a route that needs a much longer range
	 * at a few wide views only would keep it everywhere.
	 */
	holdWhileMoving?: boolean;
}

/** How much longer each step of the shadow range is than the one before, as the engine's own. */
const SHADOW_LADDER = 1.25;

/** The direction a camera looks along, before its rotation. */
const AHEAD: readonly [number, number, number] = [0, 0, -1];

/**
 * How fast the camera may move, in meters a second, and turn, in radians a second, and still count
 * as standing at rest. The slowest steady stretch of the showcase routes moves at about 1.07 m/s
 * and turns at about 0.009 rad/s, so both sit well above these. A manual camera's damping, 0.05 a
 * frame at 60 frames a second, slows its remaining motion below both in about two seconds.
 */
const REST_SPEED = 0.05;
const REST_TURN_SPEED = 0.002;

/** The time that one fit covers when a caller gives none: one frame at 60 frames a second. */
const FIT_SECONDS = 1 / 60;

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
 * held range and the camera stands at rest (`moving` false): a fall changes the cascade split and
 * the size of their texels in one frame, which reads as the shadows changing as the camera travels.
 * A moving camera therefore keeps the range it has until the need passes it. A need of zero or less
 * is the scene's core behind the camera, which asks for the base range alone.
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
	/**
	 * Fits the range to where the camera looks now. Call it once a frame, and give the frame's time
	 * in seconds so it can tell how fast the camera moves. Without a time, it takes each fit as one
	 * frame at 60 frames a second.
	 */
	fit(seconds?: number): void;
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
	let lastSeconds: number | undefined;
	return {
		get distance() {
			return distance;
		},
		fit(seconds?: number) {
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
				let elapsed = FIT_SECONDS;
				if (seconds !== undefined && Number.isFinite(seconds)) {
					elapsed = lastSeconds !== undefined && seconds > lastSeconds ? seconds - lastSeconds : 0;
					lastSeconds = seconds;
				} else {
					// An untimed fit leaves no time to measure the next timed one from.
					lastSeconds = undefined;
				}
				// Two fits with no time between them cannot tell how fast the camera moves, so the
				// range holds rather than risk a fall mid-move.
				const still =
					elapsed > 0 && moved <= REST_SPEED * elapsed && turned <= REST_TURN_SPEED * elapsed;
				moving = reach.holdWhileMoving === true && !still;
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
