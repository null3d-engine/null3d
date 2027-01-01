// A camera on a boat, for the unit tests of the add-ons that follow a camera. It keeps the engine's
// timing, which `packages/engine/src/sketch/runner.test.ts` holds: a frame runs `onUpdate`, then
// updates the transforms, then runs `onLateUpdate`. So its world getters give the frame before in
// `onUpdate` and this frame in `onLateUpdate`. Before the first frame they give the world's origin.
import type { PerspectiveCamera } from '@null3d/engine';

type List = { [index: number]: number };

/** What a frame of the sketch runs. */
interface Frame {
	onUpdate?(): void;
	onLateUpdate?(): void;
}

const copy = (out: List, from: readonly number[]): void => {
	for (let k = 0; k < from.length; k++) out[k] = from[k] as number;
};

/** A camera that stands at `[1, 2, 3]` on a boat, and looks ahead on it. */
export function cameraOnBoat() {
	const local = [1, 2, 3] as const;
	const boat = { place: [0, 0, 0], yaw: 0 };
	const world = { place: [0, 0, 0], turn: [0, 0, 0, 1] };
	const camera = {
		fov: 50,
		near: 0.1,
		lensShift: [0, 0],
		isOrthographic: false,
		getParent: () => boat,
		getPosition: (out: List) => copy(out, local),
		getRotation: (out: List) => copy(out, [0, 0, 0, 1]),
		getWorldPosition: (out: List) => copy(out, world.place),
		getWorldQuaternion: (out: List) => copy(out, world.turn),
	};
	return {
		camera: camera as unknown as PerspectiveCamera,
		/** Moves the boat and turns it about +y, as setters do. */
		sail(x: number, y: number, z: number, yaw = 0): void {
			boat.place = [x, y, z];
			boat.yaw = yaw;
		},
		/** Runs one frame in the engine's order. */
		frame({ onUpdate, onLateUpdate }: Frame): void {
			onUpdate?.();
			const [x, y, z] = boat.place as [number, number, number];
			const cos = Math.cos(boat.yaw);
			const sin = Math.sin(boat.yaw);
			world.place = [
				x + local[0] * cos + local[2] * sin,
				y + local[1],
				z - local[0] * sin + local[2] * cos,
			];
			world.turn = [0, Math.sin(boat.yaw / 2), 0, Math.cos(boat.yaw / 2)];
			onLateUpdate?.();
		},
	};
}
