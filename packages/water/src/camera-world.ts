// Where a camera stands in the world and how it is turned there. A camera on a boat has the boat as
// its parent, and its own position and rotation are relative to that parent. The world getters give
// this frame's place in `onLateUpdate`, and the frame before's in `onUpdate`. A camera with no
// parent, whose own values are the world's, gives those, so it is right in both.
import type { Camera, QuatLike, Vec3Like } from '@null3d/engine';

/** Copies the camera's place in the world into `out`. */
export function cameraPlace(camera: Camera, out: Vec3Like): void {
	if (camera.getParent()) camera.getWorldPosition(out);
	else camera.getPosition(out);
}

/** Copies the camera's turn in the world into `out`, as a quaternion (x, y, z, w). */
export function cameraTurn(camera: Camera, out: QuatLike): void {
	if (camera.getParent()) camera.getWorldQuaternion(out);
	else camera.getRotation(out);
}
