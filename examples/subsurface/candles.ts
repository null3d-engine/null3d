// The still life of the subsurface demo, made in code: pillar candles with a sunken pool of wax,
// teardrop flames, a dark room's walnut table and plaster wall, and a jade knot and a soap egg
// beside the candles. The sketch gives the candles their materials and lights.
import {
	type Geometry,
	mat4,
	math,
	type SketchContext,
	type Textures,
	type Vec3Like,
	vec3,
} from '@null3d/engine';
import { lathe, torusKnot } from '@null3d/geometry';

/** Each candle's place on the table, its height and its radius in meters, and whether it burns. */
export const CANDLES = [
	[-0.16, -0.05, 0.3, 0.06, true],
	[0.02, -0.16, 0.42, 0.07, true],
	[0.2, -0.02, 0.22, 0.055, true],
	[0.03, 0.02, 0.15, 0.05, false],
] as const;

/** The jade knot: its curve's radius and its tube's, in meters, and its place and turn on the table. */
export const KNOT = {
	radius: 0.045,
	tube: 0.014,
	position: [0.2, 0.062, 0.14],
	rotation: [0.38, 0.1, 0.05, 0.92],
} as const;

/** The soap egg: its radius in meters, how much taller than wide it is, and its place. */
export const EGG = { radius: 0.042, stretch: 1.3, position: [-0.22, 0.054, 0.105] } as const;

/** The box of the table that the pointer may lead the tea light over: lowest x, y, z, then highest. */
export const POINTER_AREA = [-0.45, 0, -0.1, 0.45, 0, 0.35] as const;

/** The height of the tea light's light above the table, inside its flame. */
export const TEA_LIGHT_HEIGHT = 0.055;
/** The radius of the tea light's cup. */
export const TEA_LIGHT_RADIUS = 0.022;
/**
 * How far the tea light's light keeps from the jade and the soap: a margin, so that a small change
 * to the loop, the light's height or the knot's place does not take the light inside.
 */
export const CLEARANCE = 0.004;

/**
 * The tea light's place on the table at scene time `t`, into `out`: a slow loop past the candles
 * that threads a gap in the jade knot and passes in front of the soap egg. The tea light's light
 * casts shadows, and a light inside a closed mesh that casts them lights nothing outside it, so the
 * room would go dark in the frame the light entered the jade or the soap. Its path keeps clear of
 * both only within a few millimeters of the light's height.
 */
export function teaLightPath(t: number, out: Vec3Like): Vec3Like {
	out[0] = 0.32 * Math.sin(t * 0.25);
	out[1] = 0;
	out[2] = 0.2 + 0.06 * Math.cos(t * 0.25);
	return out;
}

/** The longest move of the tea light between two checks against the closed meshes. */
const STEP = 0.002;
/** Scene seconds between two frames beyond which the tea light starts again from its loop. */
const GAP = 0.25;
/** How fast, in meters per second beyond its goal's own speed, the tea light catches up. */
const CATCH_UP = 0.5;

/** A part of a solid: a tube of `radius` around the segment from `a` along `u`, with its bounds. */
interface Tube {
	a: Vec3Like;
	u: Vec3Like;
	radius: number;
	low: [number, number];
	high: [number, number];
}

/** A solid on the table: its tubes, and the bounds on the table that hold them all. */
interface Solid {
	tubes: Tube[];
	low: [number, number];
	high: [number, number];
}

/** A tube of `radius` around the segment from `a` to `b`. */
function tube(a: Vec3Like, b: Vec3Like, radius: number): Tube {
	const reach = radius + 1e-6;
	return {
		a: vec3.copy(vec3.create(), a),
		u: vec3.sub(vec3.create(), b, a),
		radius,
		low: [Math.min(a[0], b[0]) - reach, Math.min(a[2], b[2]) - reach],
		high: [Math.max(a[0], b[0]) + reach, Math.max(a[2], b[2]) + reach],
	};
}

/** A solid of the tubes that reach the light's height: the others can never hold the light. */
function solid(tubes: Tube[]): Solid {
	const near = tubes.filter(
		({ a, u, radius }) =>
			Math.min(a[1], a[1] + u[1]) - radius < TEA_LIGHT_HEIGHT &&
			Math.max(a[1], a[1] + u[1]) + radius > TEA_LIGHT_HEIGHT,
	);
	const low: [number, number] = [Infinity, Infinity];
	const high: [number, number] = [-Infinity, -Infinity];
	for (const part of near)
		for (let k = 0; k < 2; k++) {
			low[k] = Math.min(low[k] as number, part.low[k] as number);
			high[k] = Math.max(high[k] as number, part.high[k] as number);
		}
	return { tubes: near, low, high };
}

/**
 * Keeps the tea light's light out of every closed mesh on the table that casts its shadows, while
 * the pointer leads it: the jade knot and the soap egg by the margin, and the candles by the tea
 * light's own radius, so that its cup rests against their wax. Each solid is made of tubes around
 * segments. The tea light moves toward its goal in short steps and slides along any tube
 * it meets, so it never jumps across a solid and stops against one in its way.
 */
export class TeaLightGuard {
	private readonly solids: Solid[] = [];
	/** The light's place on the table after the frame before, that frame's goal and scene time. */
	private readonly place: [number, number] = [0, 0];
	private readonly goal: [number, number] = [0, 0];
	private time = Number.NaN;

	constructor() {
		for (const [x, z, height, radius] of CANDLES)
			this.solids.push(solid([tube([x, 0, z], [x, height, z], radius + TEA_LIGHT_RADIUS)]));
		// The egg's tube holds the stretched sphere, with the sphere's radius.
		const [ex, ey, ez] = EGG.position;
		const half = EGG.radius * (EGG.stretch - 1);
		this.solids.push(
			solid([tube([ex, ey - half, ez], [ex, ey + half, ez], EGG.radius + CLEARANCE)]),
		);
		const line = knotCenterLine();
		const knot = line.slice(1).map((b, i) => tube(line[i] as Vec3Like, b, KNOT.tube + CLEARANCE));
		this.solids.push(solid(knot));
	}

	/**
	 * Moves `goal` in place to where the light reaches on its way there from its last place. In a
	 * frame it travels as far as the goal moved, and a little more to catch up after a solid held
	 * it, so it glides rather than jumps. The first frame, and a frame after a jump in scene time,
	 * start from the scripted place, which the loop keeps clear.
	 */
	follow(goal: Vec3Like, scripted: Vec3Like, t: number): Vec3Like {
		const { place, goal: last } = this;
		const dt = t - this.time;
		const fresh = !(dt >= 0 && dt < GAP);
		this.time = t;
		if (fresh) {
			place[0] = last[0] = scripted[0];
			place[1] = last[1] = scripted[2];
		}
		let budget = Math.hypot(goal[0] - last[0], goal[2] - last[1]) + (fresh ? 0 : CATCH_UP * dt);
		last[0] = goal[0];
		last[1] = goal[2];
		for (let i = 0; i < 1024 && budget > 0; i++) {
			const dx = goal[0] - place[0];
			const dz = goal[2] - place[1];
			const left = Math.hypot(dx, dz);
			if (left === 0) break;
			const move = Math.min(STEP, left, budget);
			budget -= move;
			const next: [number, number] =
				move === left
					? [goal[0], goal[2]]
					: [place[0] + (dx * move) / left, place[1] + (dz * move) / left];
			for (let round = 0; round < 4 && this.pushOut(next, dx / left, dz / left); round++);
			// A place that the pushes leave inside a solid, as in a narrow corner, is not taken.
			if (!this.pushOut(next, 0, 0, true)) {
				place[0] = next[0];
				place[1] = next[1];
			}
		}
		goal[0] = place[0];
		goal[1] = 0;
		goal[2] = place[1];
		return goal;
	}

	/**
	 * Pushes `place` across the table out of each tube that holds the light, straight away from the
	 * tube's axis, or back against the move `dx`, `dz` when the axis lies straight above or below.
	 * True when a tube held it. With `check`, only finds whether one does.
	 */
	private pushOut(place: [number, number], dx: number, dz: number, check = false): boolean {
		let inside = false;
		for (const { tubes, low: l, high: h } of this.solids) {
			if (place[0] < l[0] || place[0] > h[0] || place[1] < l[1] || place[1] > h[1]) continue;
			for (const { a, u, radius, low, high } of tubes) {
				const [x, z] = place;
				if (x < low[0] || x > high[0] || z < low[1] || z > high[1]) continue;
				const ay = TEA_LIGHT_HEIGHT - a[1];
				const length = vec3.squaredLength(u) || 1;
				const along = math.clamp(
					((x - a[0]) * u[0] + ay * u[1] + (z - a[2]) * u[2]) / length,
					0,
					1,
				);
				const vx = x - a[0] - u[0] * along;
				const vz = z - a[2] - u[2] * along;
				const vy = ay - u[1] * along;
				const reach = radius * radius - vy * vy;
				const level = Math.hypot(vx, vz);
				if (reach <= 0 || level * level >= reach * (1 - 1e-9)) continue;
				inside = true;
				if (check) return true;
				const [nx, nz] = level > 1e-9 ? [vx / level, vz / level] : [-dx, -dz];
				const push = Math.sqrt(reach) - (vx * nx + vz * nz);
				place[0] = x + nx * push;
				place[1] = z + nz * push;
			}
		}
		return inside;
	}
}

/** A pillar candle of `height` and `radius`: a rounded lip around a pool of melted wax. */
export function candleMesh(geometry: Geometry, height: number, radius: number) {
	const lip = Math.min(0.012, radius * 0.2);
	const points: [number, number][] = [
		[0, 0],
		[radius * 0.97, 0],
		[radius, 0.004],
		[radius, height - lip],
		[radius - lip * 0.4, height - lip * 0.2],
		[radius - lip, height],
		[radius - lip * 1.6, height - lip * 0.7],
		[radius * 0.55, height - lip],
		[0, height - lip * 1.1],
	];
	return geometry.fromArrays(lathe({ points, segments: 64 }));
}

/** A flame from its base at the origin: a teardrop, widest a fifth of the way up. */
export function flameMesh(geometry: Geometry) {
	const points: [number, number][] = [
		[0, 0],
		[0.007, 0.004],
		[0.011, 0.014],
		[0.009, 0.03],
		[0.004, 0.046],
		[0, 0.058],
	];
	return geometry.fromArrays(lathe({ points, segments: 24 }));
}

/** The wick under each flame: a short dark thread. */
export function wickMesh(geometry: Geometry) {
	return geometry.cylinder({ radiusTop: 0.0012, radiusBottom: 0.0015, height: 0.014 });
}

/** A walnut table's grain in sRGB: dark bands that wander along the planks, and their joints. */
function woodTexture(textures: Textures) {
	const size = 256;
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const plank = Math.floor(x / 64);
			const along = y / size;
			const wave = Math.sin((x * 0.21 + plank * 7 + 3 * Math.sin(along * 9 + plank)) * 1.3);
			const grain = 0.75 + 0.18 * wave + 0.07 * Math.sin(y * 0.9 + x * 0.05);
			const joint = x % 64 < 1 ? 0.45 : 1;
			const at = (y * size + x) * 4;
			const shade = grain * joint;
			data.set([110 * shade, 70 * shade, 44 * shade, 255], at);
		}
	return textures.fromData({
		width: size,
		height: size,
		data,
		colorSpace: 'srgb',
		wrap: 'repeat',
		mipmaps: true,
		anisotropy: 8,
	});
}

/** Fine grit for a pixel's place, from 0 to 1, in integer math so every machine draws it alike. */
function gritAt(x: number, y: number) {
	let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1);
	h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
	h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
	return ((h ^ (h >>> 15)) >>> 8) / 16777216;
}

/** A plaster wall's texture in sRGB: warm grey with soft blotches and fine grit. */
function plasterTexture(textures: Textures) {
	const size = 256;
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const blotch = Math.sin(x * 0.05 + Math.sin(y * 0.04) * 2) * Math.sin(y * 0.06 + x * 0.01);
			const shade = 0.82 + 0.1 * blotch + 0.06 * gritAt(x, y);
			data.set([150 * shade, 124 * shade, 102 * shade, 255], (y * size + x) * 4);
		}
	return textures.fromData({
		width: size,
		height: size,
		data,
		colorSpace: 'srgb',
		wrap: 'repeat',
		mipmaps: true,
	});
}

/** The room: a walnut table, and a plaster wall behind it that the flames light, fading with distance. */
export function room({ scene, geometry, materials, textures }: SketchContext) {
	scene.createMesh({
		mesh: geometry.plane({ width: 4, height: 4 }),
		material: materials.standard({ map: woodTexture(textures), roughness: 0.55 }),
		rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
		receiveShadows: true,
	});
	scene.createMesh({
		mesh: geometry.plane({ width: 4, height: 2 }),
		material: materials.standard({ map: plasterTexture(textures), roughness: 0.95 }),
		position: [0, 1, -0.45],
		receiveShadows: true,
	});
}

/** How many rings and sides the jade knot's tube has. */
const KNOT_SEGMENTS = { tubularSegments: 200, radialSegments: 28 } as const;

/** The jade knot's mesh arrays. */
export function knotArrays() {
	const { radius, tube } = KNOT;
	return torusKnot({ radius, tube, ...KNOT_SEGMENTS });
}

/** The points of the knot's tube's center line in world space, one for each ring of the tube. */
export function knotCenterLine(): Vec3Like[] {
	const { positions, normals } = knotArrays();
	const world = mat4.compose(mat4.create(), KNOT.position, KNOT.rotation, [1, 1, 1]);
	const line: Vec3Like[] = [];
	for (let i = 0; i <= KNOT_SEGMENTS.tubularSegments; i++) {
		const v = i * (KNOT_SEGMENTS.radialSegments + 1) * 3;
		const point = vec3.create();
		for (let k = 0; k < 3; k++)
			point[k] = (positions[v + k] as number) - (normals[v + k] as number) * KNOT.tube;
		line.push(vec3.transformMat4(point, point, world));
	}
	return line;
}

/** A jade knot and a soap egg in front of the candles, whose light spreads under their surfaces. */
export function ornaments({ scene, geometry, materials }: SketchContext) {
	const shadows = { castShadows: true, receiveShadows: true };
	// Jade: deep green, and its thin tube lets the flames' light through. Green spreads furthest.
	scene.createMesh({
		mesh: geometry.fromArrays(knotArrays()),
		material: materials.standard({
			color: '#0f4a2a',
			roughness: 0.12,
			subsurfaceRadius: 0.02,
			subsurfaceColor: [0.3, 1, 0.55],
			diffuseTransmission: 0.5,
			diffuseTransmissionColor: '#2f9a5a',
		}),
		position: KNOT.position,
		rotation: KNOT.rotation,
		...shadows,
	});
	// Soap: a pale egg whose light spreads warm and wide, and wraps a little round to its dark side.
	scene.createMesh({
		mesh: geometry.sphere({ radius: EGG.radius, widthSegments: 48, heightSegments: 32 }),
		material: materials.standard({
			color: '#f6eee4',
			roughness: 0.35,
			subsurfaceRadius: 0.045,
			subsurfaceColor: [1, 0.78, 0.66],
			diffuseTransmission: 0.35,
			diffuseTransmissionColor: '#ffc89a',
		}),
		position: EGG.position,
		scale: [1, EGG.stretch, 1],
		...shadows,
	});
}
