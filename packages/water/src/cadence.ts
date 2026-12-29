// The reflection cadence and its budget, which the river, the lake and the sea share: one pass
// draws the scene a second time, and how often it draws is a feature setting of the quality preset
// and of the frame-budget governor.
import type { Camera, QualityPreset } from '@null3d/engine';
import { cameraPlace, cameraTurn } from './camera-world';

/** The presets in the order that a setting's row gives them. */
export const PRESETS = ['low', 'medium', 'high', 'ultra'] as const;
/** The frames between two draws of the reflection at each preset, before the governor's steps. */
export const REFLECT_EVERY = [2, 2, 1, 1] as const;
/** The most frames between two reflection draws that the governor may reach. */
export const REFLECT_EVERY_MAX = 16;
/**
 * How far the camera may move, in meters, and turn, in quaternion units, between two frames before
 * the reflection reads the view as moving. A held frame's camera stands exactly still.
 */
const STILL_MOVE = 1e-4;
const STILL_TURN = 2e-5;
/**
 * The frames between two draws of a reflection whose water lies outside the view: more than any
 * page runs. A change of the cadence draws the reflection at once, so it is there when the water is.
 */
const UNSEEN_EVERY = 2 ** 30;
/**
 * The reflection pass's time at full quality, per frame, on each preset: the shared figure from the
 * S25's check of planar reflections, halved where the cadence draws every other frame.
 */
export const REFLECT_MS: readonly [number, number, number, number] = [1.7, 1.7, 3.4, 3.4];

/** The cadence that each preset takes, with the caller's own cadence where it names one. */
export function cadenceRow(
	cadence: Partial<Record<QualityPreset, number>> | undefined,
): [number, number, number, number] {
	const row = PRESETS.map((preset, index) => {
		const given = cadence?.[preset];
		const every = Math.round(given ?? (REFLECT_EVERY[index] as number));
		if (!Number.isFinite(every) || every < 1 || every > REFLECT_EVERY_MAX)
			throw new Error(
				`@null3d/water: a reflection cadence must be from 1 to ${REFLECT_EVERY_MAX} frames, and it is ${given}`,
			);
		return every;
	});
	return row as [number, number, number, number];
}

/**
 * The reflection's cadence while a camera moves: the river, the lake and the sea each give their
 * pass the cadence that the preset and the frame-budget governor settle on, and each draws in every
 * frame while the camera moves or turns, so a moving view never shows a mirror of an older one.
 * `set` is the call that gives the pass its cadence, and the object is made once, at setup.
 *
 * `seen` tells whether the water may show from a camera's place and turn. Its third list holds the
 * camera's last move, in meters, and its last turn, in radians. While it says no, the reflection does not draw.
 *
 * @category api/water
 */
export function reflectionCadence(
	camera: Camera | undefined,
	set: (every: number) => void,
	seen?: (place: Float64Array, turn: Float64Array, motion: Float64Array) => boolean,
): {
	/** The cadence that the preset and the governor give, which a still camera keeps. */
	budget(every: number): void;
	/**
	 * True while the lowest quality tier applies, which draws the reflection in every 16th frame
	 * while the camera is still, whatever the preset and the governor give.
	 */
	lowest(on: boolean): void;
	/**
	 * Follows the camera for this frame: a move or a turn draws the reflection in every frame. In
	 * `onUpdate` it follows a camera under a parent one frame behind, and in `onLateUpdate` at once.
	 */
	follow(): void;
} {
	let every = 1;
	let tier = false;
	let posed = false;
	let moving = false;
	let hidden = false;
	/**
	 * The cadence that this frame draws at: every frame while the view moves, else the budget's, and
	 * no frame while the water lies outside the view.
	 */
	const cadence = (): number =>
		hidden ? UNSEEN_EVERY : moving ? 1 : tier ? REFLECT_EVERY_MAX : every;
	const apply = (): void => set(cadence());
	const pose = new Float64Array(3);
	const turn = new Float64Array(4);
	const held = new Float64Array(7);
	const motion = new Float64Array(2);
	return {
		budget(next) {
			every = next;
			// A camera that moves draws in every frame whatever the budget says, and takes the new
			// cadence when the view settles.
			if (!moving && !hidden) apply();
		},
		lowest(on) {
			if (on === tier) return;
			tier = on;
			if (!hidden) apply();
		},
		follow() {
			if (!camera) return;
			cameraPlace(camera, pose);
			cameraTurn(camera, turn);
			let still = true;
			// The sums stay in the list: a number that is whole in one frame and a fraction in the next
			// becomes an object. The first is the move's square, the second how alike the turns are.
			motion[0] = 0;
			motion[1] = 0;
			if (posed) {
				for (let k = 0; k < 3; k++) {
					const step = (pose[k] as number) - (held[k] as number);
					if (Math.abs(step) > STILL_MOVE) still = false;
					motion[0] = (motion[0] as number) + step * step;
				}
				for (let k = 0; k < 4; k++) {
					const part = turn[k] as number;
					if (Math.abs(part - (held[k + 3] as number)) > STILL_TURN) still = false;
					motion[1] = (motion[1] as number) + part * (held[k + 3] as number);
				}
			}
			motion[0] = Math.sqrt(motion[0] as number);
			if (still) motion[1] = 0;
			else motion[1] = 2 * Math.acos(Math.min(Math.abs(motion[1] as number), 1));
			const unseen = seen !== undefined && !seen(pose, turn, motion);
			// Each cadence that the pass is given draws it once more, so hidden water gives none.
			const changed = unseen !== hidden || (!unseen && !still !== moving);
			moving = !still;
			hidden = unseen;
			if (changed) apply();
			for (let k = 0; k < 3; k++) held[k] = pose[k] as number;
			for (let k = 0; k < 4; k++) held[k + 3] = turn[k] as number;
			posed = true;
		},
	};
}
