// What the light reference reads from the engine's own pictures before it traces: the color and the
// glow of each surface, and the light of the sky. A scene's materials take their color from maps, vertex
// colors and shaders of their own, which no ray can read. So the page lets the engine draw the
// scene under a plain white light and with every light off, and the tracer looks each surface up in
// these pictures. This module holds the parts that need no engine: the pixels, the store of
// surfaces and the fit of the sky.

export type Rgb = [number, number, number];

/** A picture in linear light, three numbers per pixel, in rows from the top. */
export interface LinearPicture {
	width: number;
	height: number;
	rgb: Float32Array;
}

const DECODED = Float32Array.from({ length: 256 }, (_, value) => {
	const c = value / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
/** A byte from which a pixel may have been cut off at white. */
const NEAR_WHITE = 250;

/** True for a capture in which a pixel may have been cut off at white. */
export const cutsOff = (pixels: Uint8Array): boolean =>
	pixels.some((value, k) => k % 4 !== 3 && value >= NEAR_WHITE);

/**
 * Joins captures of one frame at several exposures, brightest exposure first, into its linear light.
 * Each pixel comes from the brightest capture that did not cut it off, where its steps are finest.
 */
export function joinExposures(
	captures: readonly { exposure: number; pixels: Uint8Array }[],
	width: number,
	height: number,
): LinearPicture {
	const rgb = new Float32Array(width * height * 3);
	for (let pixel = 0; pixel < width * height; pixel++) {
		const kept =
			captures.find(({ pixels }) =>
				[0, 1, 2].every((c) => (pixels[pixel * 4 + c] as number) < NEAR_WHITE),
			) ?? captures[captures.length - 1];
		if (!kept) throw new Error('joinExposures() needs one capture or more.');
		for (let c = 0; c < 3; c++)
			rgb[pixel * 3 + c] =
				(DECODED[kept.pixels[pixel * 4 + c] as number] as number) / kept.exposure;
	}
	return { width, height, rgb };
}

/** A camera as the page places it: its eye, its three unit axes and its vertical field of view. */
export interface Pose {
	eye: readonly [number, number, number];
	right: Rgb;
	up: Rgb;
	forward: Rgb;
	/** The tangent of half the vertical field of view. */
	spread: number;
}

const unit = (x: number, y: number, z: number): Rgb => {
	const length = Math.hypot(x, y, z) || 1;
	return [x / length, y / length, z / length];
};
const cross = (a: Rgb, b: Rgb): Rgb => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];

/** The pose of a camera at `eye` that looks at `target`, with the world's up, as `lookAt` turns it. */
export function poseOf(
	eye: readonly [number, number, number],
	target: readonly [number, number, number],
	fov: number,
): Pose {
	const forward = unit(target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]);
	const right = unit(...cross(forward, Math.abs(forward[1]) > 0.9999 ? [0, 0, -1] : [0, 1, 0]));
	return {
		eye,
		right,
		up: cross(right, forward),
		forward,
		spread: Math.tan((fov * Math.PI) / 360),
	};
}

/** The unit direction from the eye through the middle of a pixel. */
export function pixelDirection(
	pose: Pose,
	x: number,
	y: number,
	width: number,
	height: number,
): Rgb {
	const across = (((x + 0.5) / width) * 2 - 1) * pose.spread * (width / height);
	const above = (1 - ((y + 0.5) / height) * 2) * pose.spread;
	const { right, up, forward } = pose;
	return unit(
		forward[0] + across * right[0] + above * up[0],
		forward[1] + across * right[1] + above * up[1],
		forward[2] + across * right[2] + above * up[2],
	);
}

/** The pixel that shows a point, as fractions of pixels, or undefined for one behind the eye. */
export function pixelOf(
	pose: Pose,
	point: readonly [number, number, number],
	width: number,
	height: number,
): [number, number] | undefined {
	const away: Rgb = [point[0] - pose.eye[0], point[1] - pose.eye[1], point[2] - pose.eye[2]];
	const along = (axis: Rgb) => away[0] * axis[0] + away[1] * axis[1] + away[2] * axis[2];
	const depth = along(pose.forward);
	if (!(depth > 0)) return undefined;
	const across = along(pose.right) / (depth * pose.spread * (width / height));
	const above = along(pose.up) / (depth * pose.spread);
	return [((across + 1) / 2) * width, ((1 - above) / 2) * height];
}

/** The side of the store's cells, in meters. */
const CELL = 0.25;
/** The ways that a lookup finds a surface: its own cell, the same object, or surfaces that face its way. */
const RUNGS = 3;

/** What a picture shows of a surface. */
export interface Seen {
	/** The diffuse color. */
	color: Rgb;
	/** The light that the surface gives off. */
	glow: Rgb;
	/** The mirror's reflectance straight on, and the grazing one. */
	mirror: Rgb;
	grazing: number;
}
interface Mean extends Seen {
	pixels: number;
}

/** The mean colors and glows of the scene's surfaces, by place, by object and by the way they face. */
export class SurfaceStore {
	private readonly means = new Map<string, Mean>();
	/** The lookups that each rung answered: the cell, the object and the facing. */
	readonly found = new Array<number>(RUNGS).fill(0);

	/** The world axis that a normal leans to most, with its sign. */
	private static facing(normal: ArrayLike<number>, at: number): number {
		let axis = 0;
		for (let k = 1; k < 3; k++)
			if (Math.abs(normal[at + k] as number) > Math.abs(normal[at + axis] as number)) axis = k;
		return axis * 2 + ((normal[at + axis] as number) < 0 ? 1 : 0);
	}

	private static keys(
		object: number,
		points: ArrayLike<number>,
		normals: ArrayLike<number>,
		at: number,
	): [string, string, string] {
		const facing = SurfaceStore.facing(normals, at);
		const cell = [0, 1, 2].map((k) => Math.floor((points[at + k] as number) / CELL)).join(',');
		return [`${object}|${facing}|${cell}`, `${object}|${facing}`, `${facing}`];
	}

	/** Adds a pixel of a surface to its means. */
	add(
		object: number,
		points: ArrayLike<number>,
		normals: ArrayLike<number>,
		at: number,
		seen: Readonly<Seen>,
	): void {
		for (const key of SurfaceStore.keys(object, points, normals, at)) {
			let mean = this.means.get(key);
			if (!mean) {
				mean = { color: [0, 0, 0], glow: [0, 0, 0], mirror: [0, 0, 0], grazing: 0, pixels: 0 };
				this.means.set(key, mean);
			}
			const share = 1 / ++mean.pixels;
			for (const what of ['color', 'glow', 'mirror'] as const)
				for (let c = 0; c < 3; c++)
					mean[what][c] =
						(mean[what][c] as number) * (1 - share) + (seen[what][c] as number) * share;
			mean.grazing = mean.grazing * (1 - share) + seen.grazing * share;
		}
	}

	/**
	 * The color and glow of a surface, from the closest rung that has any, or undefined from none.
	 * Surfaces that only face the same way say nothing of a glow, so the last rung gives none.
	 */
	look(
		object: number,
		points: ArrayLike<number>,
		normals: ArrayLike<number>,
		at: number,
	): Readonly<Seen> | undefined {
		for (const [rung, key] of SurfaceStore.keys(object, points, normals, at).entries()) {
			const mean = this.means.get(key);
			if (!mean) continue;
			this.found[rung] = (this.found[rung] as number) + 1;
			return rung < RUNGS - 1 ? mean : { ...mean, glow: [0, 0, 0] };
		}
		return undefined;
	}
}

/** The first nine real spherical harmonics of a unit direction. */
function harmonics(x: number, y: number, z: number, out: number[]): void {
	out[0] = 0.282095;
	out[1] = 0.488603 * y;
	out[2] = 0.488603 * z;
	out[3] = 0.488603 * x;
	out[4] = 1.092548 * x * y;
	out[5] = 1.092548 * y * z;
	out[6] = 0.315392 * (3 * z * z - 1);
	out[7] = 1.092548 * x * z;
	out[8] = 0.546274 * (x * x - y * y);
}
/** What a matte surface makes of each band of the radiance around it. */
const BANDS = [Math.PI, (2 * Math.PI) / 3, Math.PI / 4] as const;
const bandOf = (k: number) => BANDS[k === 0 ? 0 : k < 4 ? 1 : 2] as number;

/**
 * The radiance of the light around a scene, as nine harmonics of three numbers, from the light that
 * a white, matte ball shows. `normals` and `light` hold three numbers per pixel of the ball, and a
 * pixel's light is the irradiance over pi. Least squares over every pixel find the harmonics.
 */
export function fitSky(normals: ArrayLike<number>, light: ArrayLike<number>): Float64Array {
	const count = normals.length / 3;
	const rows = Array.from({ length: 9 }, () => new Float64Array(12));
	const basis: number[] = [];
	for (let i = 0; i < count; i++) {
		harmonics(
			normals[i * 3] as number,
			normals[i * 3 + 1] as number,
			normals[i * 3 + 2] as number,
			basis,
		);
		for (let k = 0; k < 9; k++) basis[k] = ((basis[k] as number) * bandOf(k)) / Math.PI;
		for (const [k, row] of rows.entries()) {
			for (let j = 0; j < 9; j++)
				row[j] = (row[j] as number) + (basis[k] as number) * (basis[j] as number);
			for (let c = 0; c < 3; c++)
				row[9 + c] = (row[9 + c] as number) + (basis[k] as number) * (light[i * 3 + c] as number);
		}
	}
	for (const [k, row] of rows.entries()) {
		const pivot = row[k] as number;
		if (!(pivot > 1e-9 * count))
			throw new Error('fitSky() needs pixels of the ball from every side.');
		for (let j = 0; j < 12; j++) row[j] = (row[j] as number) / pivot;
		for (const [other, line] of rows.entries()) {
			if (other === k) continue;
			const share = line[k] as number;
			for (let j = 0; j < 12; j++) line[j] = (line[j] as number) - share * (row[j] as number);
		}
	}
	const sky = new Float64Array(27);
	for (const [k, row] of rows.entries())
		for (let c = 0; c < 3; c++) sky[k * 3 + c] = row[9 + c] as number;
	return sky;
}

const LOOKED: number[] = [];

/**
 * Writes the radiance that `fitSky`'s harmonics give in a unit direction. Nine smooth waves cannot
 * hold a sharp horizon, so they fall below zero in places. The engine's light sums them as they
 * are, and so does the tracer: cut off at zero, the sky would be too bright.
 */
export function skyRadiance(
	sky: Float64Array,
	x: number,
	y: number,
	z: number,
	out: Float64Array,
): void {
	harmonics(x, y, z, LOOKED);
	for (let c = 0; c < 3; c++) {
		let sum = 0;
		for (let k = 0; k < 9; k++) sum += (LOOKED[k] as number) * (sky[k * 3 + c] as number);
		out[c] = sum;
	}
}

/**
 * The share of a leaf card that its leaves cover, from what a picture shows: `crossed` counts the cards behind
 * each pixel, and `covered` holds the share of the pixel that shows leaves. Each card lets light through by
 * the same share, so a pixel behind n cards is free by that share to the power of n.
 */
export function coverOf(crossed: ArrayLike<number>, covered: ArrayLike<number>): number {
	let seen = 0;
	for (let i = 0; i < covered.length; i++) seen += covered[i] as number;
	let [low, high] = [0, 1];
	for (let step = 0; step < 30; step++) {
		const cover = (low + high) / 2;
		let expected = 0;
		for (let i = 0; i < crossed.length; i++) expected += 1 - (1 - cover) ** (crossed[i] as number);
		if (expected < seen) low = cover;
		else high = cover;
	}
	return (low + high) / 2;
}
