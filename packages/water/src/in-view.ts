// Whether a camera may see any of a water's boxes, for a mirror that need not draw while its water
// lies outside the view. The test may keep a box that the view misses, and never drops one that it
// shows.
import type { Camera, PerspectiveCamera, SketchContext } from '@null3d/engine';

/** The numbers of one box: its least x, y and z, then its greatest. */
export const BOX = 6;
/** The least room round the view, in radians. */
const ROOM = 0.02;
/** How many times the last frame's turn and move the room round the view grows by. */
const AHEAD = 2;

/**
 * Makes the test of `boxes`, `BOX` numbers each, against the view of `camera` on the sketch's
 * canvas. The answer is always true for a camera whose view the test cannot tell: one that the
 * canvas does not show, or one without perspective, with a shifted lens or under a parent. The test makes its lists once, so a call
 * makes no object.
 *
 * It takes the camera's place, its turn as a quaternion, and a list of its last move, in meters, and
 * its last turn, in radians. The room round the view grows with both, so water that
 * comes into view has its mirror before it shows.
 */
export function boxesInView(
	camera: Camera,
	{ scene, engine }: Pick<SketchContext, 'scene' | 'engine'>,
	boxes: Float64Array,
): (place: Float64Array, turn: Float64Array, motion: Float64Array) => boolean {
	/** The inward normals of the view's four sides, in the camera's space, then in the world's. */
	const sides = new Float64Array(12);
	return (place, turn, motion) => {
		// The mirror draws for the camera that the canvas shows, whichever one this follows.
		if (scene.shownCamera !== camera) return true;
		if (camera.isOrthographic || camera.parentObject) return true;
		const shift = camera.lensShift;
		const { width, height } = engine.viewport;
		if (shift[0] !== 0 || shift[1] !== 0 || !(width > 0 && height > 0)) return true;
		const up = ((camera as PerspectiveCamera).fov * Math.PI) / 360;
		const room = ROOM + AHEAD * (motion[1] as number);
		const across = Math.atan((Math.tan(up) * width) / height) + room;
		const above = up + room;
		// Past a half turn a side's plane would cut into the view from behind.
		if (across >= Math.PI / 2 || above >= Math.PI / 2) return true;
		const x = turn[0] as number;
		const y = turn[1] as number;
		const z = turn[2] as number;
		const w = turn[3] as number;
		for (let side = 0; side < 4; side++) {
			// A side's normal leans from the side's own axis toward the view, which looks down minus z.
			const angle = side < 2 ? across : above;
			const lean = (side & 1 ? -1 : 1) * Math.cos(angle);
			const a = side < 2 ? lean : 0;
			const b = side < 2 ? 0 : lean;
			const c = -Math.sin(angle);
			// The quaternion turns it into the world.
			const tx = 2 * (y * c - z * b);
			const ty = 2 * (z * a - x * c);
			const tz = 2 * (x * b - y * a);
			sides[side * 3] = a + w * tx + y * tz - z * ty;
			sides[side * 3 + 1] = b + w * ty + z * tx - x * tz;
			sides[side * 3 + 2] = c + w * tz + x * ty - y * tx;
		}
		const reach = -AHEAD * (motion[0] as number);
		for (let box = 0; box < boxes.length; box += BOX) {
			let seen = true;
			for (let side = 0; side < 12 && seen; side += 3) {
				// The box's corner that lies furthest inside this side.
				let inside = 0;
				for (let k = 0; k < 3; k++) {
					const normal = sides[side + k] as number;
					const corner = boxes[box + k + (normal > 0 ? 3 : 0)] as number;
					inside += normal * (corner - (place[k] as number));
				}
				seen = inside >= reach;
			}
			if (seen) return true;
		}
		return false;
	};
}
