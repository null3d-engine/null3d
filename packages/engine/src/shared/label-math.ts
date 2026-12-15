// Platform-neutral label math shared by the web label loop and the native preview presenter. The
// CSS strings keep the web renderer's exact transform composition; the homography evaluates the
// same composition as a 3x3 projective map from anchor-relative label offsets to scene CSS pixels.

import {
	CAMERA_CENTER_X,
	CAMERA_CENTER_Y,
	CAMERA_FLOATS,
	CAMERA_HALF_HEIGHT,
	CAMERA_ORTHO,
	CAMERA_SHIFT_X,
	CAMERA_SHIFT_Y,
} from './labels.ts';

/** How many times an update reads the labels again when the drawer changed them meanwhile. */
export const LABEL_READ_TRIES = 3;
/** The smallest move, in CSS pixels, that moves a screen label. */
export const LABEL_MIN_MOVE = 0.5;
/** The smallest matrix determinant treated as singular. */
export const LABEL_SINGULAR_EPSILON = 1e-10;
/** The smallest projected denominator a label point keeps in front of the camera plane. */
export const LABEL_PLANE_EPSILON = 1e-6;
/** The smallest number of a matrix that counts as zero in CSS output. */
const CSS_EPSILON = 1e-10;

/** A number as CSS takes it, with the noise of a turn that did not move it set to zero. */
function cssNumber(value: number): string {
	return `${Math.abs(value) < CSS_EPSILON ? 0 : value}`;
}

/**
 * The transform of a 3D label's element, from the twelve numbers of its world matrix. The page's y
 * axis runs down the screen, so the element's own y axis is turned over, as three.js's
 * `CSS3DRenderer` turns it.
 */
export function matrixTransform(m: ArrayLike<number>, at: number): string {
	return (
		'translate(-50%,-50%) matrix3d(' +
		`${cssNumber(m[at] as number)},${cssNumber(m[at + 4] as number)},${cssNumber(m[at + 8] as number)},0,` +
		`${cssNumber(-(m[at + 1] as number))},${cssNumber(-(m[at + 5] as number))},${cssNumber(-(m[at + 9] as number))},0,` +
		`${cssNumber(m[at + 2] as number)},${cssNumber(m[at + 6] as number)},${cssNumber(m[at + 10] as number)},0,` +
		`${cssNumber(m[at + 3] as number)},${cssNumber(m[at + 7] as number)},${cssNumber(m[at + 11] as number)},1)`
	);
}

/**
 * The transform of a container that holds 3D labels, from the presented frame's camera and the
 * canvas's CSS size: the camera's perspective, turn and place, then the canvas's center.
 */
export function cameraTransform(camera: ArrayLike<number>, width: number, height: number): string {
	const halfHeight = camera[CAMERA_HALF_HEIGHT] as number;
	if (!(halfHeight > 0)) return '';
	const focal = height / 2 / halfHeight;
	const px = camera[9] as number;
	const py = camera[10] as number;
	const pz = camera[11] as number;
	const tx = -(
		(camera[0] as number) * px +
		(camera[1] as number) * py +
		(camera[2] as number) * pz
	);
	const ty = -(
		(camera[3] as number) * px +
		(camera[4] as number) * py +
		(camera[5] as number) * pz
	);
	const tz = -(
		(camera[6] as number) * px +
		(camera[7] as number) * py +
		(camera[8] as number) * pz
	);
	const matrix =
		'matrix3d(' +
		`${cssNumber(camera[0] as number)},${cssNumber(-(camera[3] as number))},${cssNumber(camera[6] as number)},0,` +
		`${cssNumber(camera[1] as number)},${cssNumber(-(camera[4] as number))},${cssNumber(camera[7] as number)},0,` +
		`${cssNumber(camera[2] as number)},${cssNumber(-(camera[5] as number))},${cssNumber(camera[8] as number)},0,` +
		`${cssNumber(tx)},${cssNumber(-ty)},${cssNumber(tz)},1)`;
	const lens =
		camera[CAMERA_ORTHO] !== 0
			? `scale(${cssNumber(focal)}) translate(${cssNumber(-(camera[CAMERA_CENTER_X] as number))}px,${cssNumber(
					camera[CAMERA_CENTER_Y] as number,
				)}px) `
			: `perspective(${cssNumber(focal)}px) translateZ(${cssNumber(focal)}px) `;
	const shiftX = (camera[CAMERA_SHIFT_X] as number) * width;
	const shiftY = (camera[CAMERA_SHIFT_Y] as number) * height;
	const shift =
		shiftX === 0 && shiftY === 0
			? ''
			: `translate(${cssNumber(-shiftX)}px,${cssNumber(shiftY)}px) `;
	return `${shift}${lens}${matrix} translate(${cssNumber(width / 2)}px,${cssNumber(height / 2)}px)`;
}

/** The CSS screen placement of a normalized label coordinate on a canvas of width and height. */
export function screenLabelPoint(
	normalizedX: number,
	normalizedY: number,
	width: number,
	height: number,
): { x: number; y: number } {
	return {
		x: ((normalizedX + 1) / 2) * width,
		y: ((1 - normalizedY) / 2) * height,
	};
}

type Mat4 = Float64Array;

function mat4(): Mat4 {
	const m = new Float64Array(16);
	m[0] = 1;
	m[5] = 1;
	m[10] = 1;
	m[15] = 1;
	return m;
}

function multiply4(out: Mat4, a: Mat4, b: Mat4): Mat4 {
	for (let row = 0; row < 4; row++) {
		const r = row * 4;
		const a0 = a[r] as number;
		const a1 = a[r + 1] as number;
		const a2 = a[r + 2] as number;
		const a3 = a[r + 3] as number;
		for (let col = 0; col < 4; col++) {
			out[r + col] =
				a0 * (b[col] as number) +
				a1 * (b[4 + col] as number) +
				a2 * (b[8 + col] as number) +
				a3 * (b[12 + col] as number);
		}
	}
	return out;
}

function setTranslation(out: Mat4, x: number, y: number, z = 0): Mat4 {
	out.fill(0);
	out[0] = 1;
	out[5] = 1;
	out[10] = 1;
	out[15] = 1;
	out[3] = x;
	out[7] = y;
	out[11] = z;
	return out;
}

function setScale(out: Mat4, x: number, y: number, z = 1): Mat4 {
	out.fill(0);
	out[0] = x;
	out[5] = y;
	out[10] = z;
	out[15] = 1;
	return out;
}

function setPerspective(out: Mat4, distance: number): Mat4 {
	out.fill(0);
	out[0] = 1;
	out[5] = 1;
	out[10] = 1;
	out[14] = -1 / distance;
	out[15] = 1;
	return out;
}

function camera4(camera: ArrayLike<number>, out: Mat4): Mat4 {
	const c0 = camera[0] as number;
	const c1 = camera[1] as number;
	const c2 = camera[2] as number;
	const c3 = camera[3] as number;
	const c4 = camera[4] as number;
	const c5 = camera[5] as number;
	const c6 = camera[6] as number;
	const c7 = camera[7] as number;
	const c8 = camera[8] as number;
	const px = camera[9] as number;
	const py = camera[10] as number;
	const pz = camera[11] as number;
	const tx = -(c0 * px + c1 * py + c2 * pz);
	const ty = -(c3 * px + c4 * py + c5 * pz);
	const tz = -(c6 * px + c7 * py + c8 * pz);
	out.fill(0);
	out[0] = c0;
	out[1] = c1;
	out[2] = c2;
	out[3] = tx;
	out[4] = -c3;
	out[5] = -c4;
	out[6] = -c5;
	out[7] = -ty;
	out[8] = c6;
	out[9] = c7;
	out[10] = c8;
	out[11] = tz;
	out[15] = 1;
	return out;
}

const cameraMatrix = /* @__PURE__ */ mat4();
const lensMatrix = /* @__PURE__ */ mat4();
const lensScale = /* @__PURE__ */ mat4();
const lensOffset = /* @__PURE__ */ mat4();
const lensPerspective = /* @__PURE__ */ mat4();
const shiftMatrix = /* @__PURE__ */ mat4();
const centerMatrix = /* @__PURE__ */ mat4();
const containerMatrix = /* @__PURE__ */ mat4();
const worldMatrix = /* @__PURE__ */ mat4();
const combinedMatrix = /* @__PURE__ */ mat4();
const tempMatrix = /* @__PURE__ */ mat4();

/**
 * Computes the 3x3 homography from anchor-relative CSS-pixel offsets of a label view to scene CSS
 * pixels, from the label's twelve-number world matrix and the presented camera. Returns false for
 * an invalid or singular plane; does not check the bound view's box or crossing corners.
 */
export function labelHomography(
	world: ArrayLike<number>,
	worldAt: number,
	camera: ArrayLike<number>,
	width: number,
	height: number,
	out: Float32Array | number[],
): boolean {
	if (!Number.isFinite(width) || !Number.isFinite(height) || !(width > 0) || !(height > 0))
		return false;
	const halfHeight = camera[CAMERA_HALF_HEIGHT] as number;
	if (!(halfHeight > 0)) return false;
	for (let i = 0; i < 12; i++) if (!Number.isFinite(world[worldAt + i] as number)) return false;
	for (let i = 0; i < CAMERA_FLOATS; i++) if (!Number.isFinite(camera[i] as number)) return false;
	const focal = height / 2 / halfHeight;
	camera4(camera, cameraMatrix);
	if (camera[CAMERA_ORTHO] !== 0) {
		setScale(lensScale, focal, focal);
		setTranslation(
			lensOffset,
			-(camera[CAMERA_CENTER_X] as number),
			camera[CAMERA_CENTER_Y] as number,
		);
		multiply4(lensMatrix, lensScale, lensOffset);
	} else {
		setPerspective(lensPerspective, focal);
		setTranslation(lensOffset, 0, 0, focal);
		multiply4(lensMatrix, lensPerspective, lensOffset);
	}
	const shiftX = (camera[CAMERA_SHIFT_X] as number) * width;
	const shiftY = (camera[CAMERA_SHIFT_Y] as number) * height;
	setTranslation(shiftMatrix, -shiftX, shiftY);
	setTranslation(centerMatrix, width / 2, height / 2);
	multiply4(tempMatrix, lensMatrix, cameraMatrix);
	multiply4(combinedMatrix, shiftMatrix, tempMatrix);
	multiply4(containerMatrix, centerMatrix, combinedMatrix);
	// The element matrix maps anchor-relative offsets through the world matrix with the CSS y flip.
	worldMatrix.fill(0);
	worldMatrix[0] = world[worldAt] as number;
	worldMatrix[1] = -(world[worldAt + 1] as number);
	worldMatrix[2] = world[worldAt + 2] as number;
	worldMatrix[3] = world[worldAt + 3] as number;
	worldMatrix[4] = world[worldAt + 4] as number;
	worldMatrix[5] = -(world[worldAt + 5] as number);
	worldMatrix[6] = world[worldAt + 6] as number;
	worldMatrix[7] = world[worldAt + 7] as number;
	worldMatrix[8] = world[worldAt + 8] as number;
	worldMatrix[9] = -(world[worldAt + 9] as number);
	worldMatrix[10] = world[worldAt + 10] as number;
	worldMatrix[11] = world[worldAt + 11] as number;
	worldMatrix[15] = 1;
	multiply4(combinedMatrix, containerMatrix, worldMatrix);
	const h0 = combinedMatrix[0] as number;
	const h1 = combinedMatrix[1] as number;
	const h2 = combinedMatrix[3] as number;
	const h3 = combinedMatrix[4] as number;
	const h4 = combinedMatrix[5] as number;
	const h5 = combinedMatrix[7] as number;
	const h6 = combinedMatrix[12] as number;
	const h7 = combinedMatrix[13] as number;
	const h8 = combinedMatrix[15] as number;
	if (
		!Number.isFinite(h0) ||
		!Number.isFinite(h1) ||
		!Number.isFinite(h2) ||
		!Number.isFinite(h3) ||
		!Number.isFinite(h4) ||
		!Number.isFinite(h5) ||
		!Number.isFinite(h6) ||
		!Number.isFinite(h7) ||
		!Number.isFinite(h8)
	)
		return false;
	const determinant =
		h0 * (h4 * h8 - h5 * h7) - h1 * (h3 * h8 - h5 * h6) + h2 * (h3 * h7 - h4 * h6);
	if (!(Math.abs(determinant) > LABEL_SINGULAR_EPSILON)) return false;
	out[0] = h0;
	out[1] = h1;
	out[2] = h2;
	out[3] = h3;
	out[4] = h4;
	out[5] = h5;
	out[6] = h6;
	out[7] = h7;
	out[8] = h8;
	return true;
}

/** Applies a row-major 3x3 homography to an anchor-relative point, dividing by w. */
export function applyHomography(
	h: ArrayLike<number>,
	dx: number,
	dy: number,
	out: Float64Array | number[] = [0, 0, 0],
): boolean {
	const w = (h[6] as number) * dx + (h[7] as number) * dy + (h[8] as number);
	if (!(w > LABEL_PLANE_EPSILON)) return false;
	out[0] = ((h[0] as number) * dx + (h[1] as number) * dy + (h[2] as number)) / w;
	out[1] = ((h[3] as number) * dx + (h[4] as number) * dy + (h[5] as number)) / w;
	out[2] = w;
	return true;
}
