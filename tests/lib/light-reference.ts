// The light reference for tests: a slow path tracer that follows diffuse light through many
// bounces in a box room. The rooms are matte, so the engine shades them with the Lambertian
// diffuse law for ambient light, the probe grid and screen-space bounce. A test compares the
// engine's probe grid and screen-space bounce light with the reference, which shows the light
// that the grid loses after its first bounce.
//
// The room is open at the top under an even sky: every ray that leaves it takes the sky's
// radiance. Its five surfaces are Lambertian with a constant albedo. A path starts at a point of
// the receiver surface, takes a cosine-weighted direction, and follows each hit, multiplying the
// light that escapes by the surfaces' albedos. The paths are grouped by how many surfaces they
// met, so the reference reports the direct light, the first bounce, the second and every later
// bounce as separate figures. A fixed sequence gives the same answer on every run.

export type Vec3 = readonly [number, number, number];
export type Rgb = readonly [number, number, number];

/** A box room open at the top, with one albedo for each of its floor, two x walls and two z walls. */
export interface Room {
	width: number;
	depth: number;
	height: number;
	/** Albedos of the floor, the -x wall, the +x wall, the -z wall and the +z wall. */
	albedos: readonly [Rgb, Rgb, Rgb, Rgb, Rgb];
}

/** The linear light that reaches a floor point, split by the number of surface bounces. */
export interface BounceLight {
	/** Light straight from the sky. */
	direct: Rgb;
	/** Light that left one surface before reaching the floor. */
	once: Rgb;
	/** Light that left two surfaces. */
	twice: Rgb;
	/** Light that left three or more surfaces. */
	later: Rgb;
	/** The sum of all four parts. */
	total: Rgb;
}

const ROOM_PIECES = 5;
const MAX_BOUNCES = 64;
/** How close to a surface a ray starts so that it does not meet it again. */
const LIFT = 1e-4;

interface Hit {
	t: number;
	surface: number;
	point: Vec3;
}

function add(a: Vec3, b: Vec3): Vec3 {
	return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function scale(a: Vec3, s: number): Vec3 {
	return [a[0] * s, a[1] * s, a[2] * s];
}
function multiply(a: Rgb, b: Rgb): Rgb {
	return [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
}

/** The intersection of a ray with a room, or null when it leaves through the open top. */
export function hitRoom(room: Room, origin: Vec3, direction: Vec3): Hit | null {
	const [hw, hd, h] = [room.width / 2, room.depth / 2, room.height];
	let best: Hit | null = null;
	const consider = (surface: number, t: number, x: number, y: number, z: number) => {
		if (!(t > 1e-6) || (best !== null && t >= best.t)) return;
		if (surface === 0) {
			// The floor at y = 0.
			if (x < -hw || x > hw || z < -hd || z > hd) return;
		} else if (surface === 1 || surface === 2) {
			// The walls at x = -hw and x = +hw.
			if (y < 0 || y > h || z < -hd || z > hd) return;
		} else {
			// The walls at z = -hd and z = +hd.
			if (y < 0 || y > h || x < -hw || x > hw) return;
		}
		best = { t, surface, point: [x, y, z] };
	};
	if (Math.abs(direction[1]) > 1e-12) {
		const t = -origin[1] / direction[1];
		consider(0, t, origin[0] + t * direction[0], 0, origin[2] + t * direction[2]);
	}
	if (Math.abs(direction[0]) > 1e-12) {
		const t = (-hw - origin[0]) / direction[0];
		consider(1, t, -hw, origin[1] + t * direction[1], origin[2] + t * direction[2]);
		const t2 = (hw - origin[0]) / direction[0];
		consider(2, t2, hw, origin[1] + t2 * direction[1], origin[2] + t2 * direction[2]);
	}
	if (Math.abs(direction[2]) > 1e-12) {
		const t = (-hd - origin[2]) / direction[2];
		consider(3, t, origin[0] + t * direction[0], origin[1] + t * direction[1], -hd);
		const t2 = (hd - origin[2]) / direction[2];
		consider(4, t2, origin[0] + t2 * direction[0], origin[1] + t2 * direction[1], hd);
	}
	return best;
}

/** The inward unit normal and two unit axes across it for a room surface. */
export function surfaceAxes(surface: number): { normal: Vec3; u: Vec3; v: Vec3 } {
	switch (surface) {
		case 0:
			return { normal: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1] };
		case 1:
			return { normal: [1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] };
		case 2:
			return { normal: [-1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] };
		case 3:
			return { normal: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] };
		default:
			return { normal: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] };
	}
}

/** A small deterministic generator of numbers in [0, 1). */
export function makeRandom(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** A cosine-weighted direction about the unit vector `normal`, from two random numbers. */
function cosineDirection(normal: Vec3, surface: number, first: number, second: number): Vec3 {
	const { u, v } = surfaceAxes(surface);
	const radius = Math.sqrt(first);
	const angle = 2 * Math.PI * second;
	const x = radius * Math.cos(angle);
	const y = radius * Math.sin(angle);
	const z = Math.sqrt(1 - first);
	return add(add(scale(u, x), scale(v, y)), scale(normal, z));
}

/** True for the room's surface count, which a room with the wrong albedo count would break. */
function roomAlbedos(room: Room): readonly Rgb[] {
	if (room.albedos.length !== ROOM_PIECES)
		throw new Error(`a room needs ${ROOM_PIECES} surface albedos`);
	return room.albedos;
}

/**
 * The light that reaches the floor at world position `(x, z)` in `room`, split by bounce count, or
 * the -x wall at height `x` and depth `z` where `from` is 1.
 * The sky's radiance is `sky`, white unless given. `samples` walks around the floor point and
 * `seed` picks the sequence, so a test's figures repeat.
 */
export function traceRoom(
	room: Room,
	x: number,
	z: number,
	samples = 65_536,
	seed = 1,
	sky: Rgb = [1, 1, 1],
	from: 0 | 1 = 0,
): BounceLight {
	const albedos = roomAlbedos(room);
	const random = makeRandom(seed);
	const sum: [number, number, number, number, number][] = [
		[0, 0, 0, 0, 0],
		[0, 0, 0, 0, 0],
		[0, 0, 0, 0, 0],
		[0, 0, 0, 0, 0],
		[0, 0, 0, 0, 0],
	];
	for (let sample = 0; sample < samples; sample++) {
		let weight: Rgb = albedos[from] as Rgb;
		let point: Vec3 = from === 0 ? [x, LIFT, z] : [LIFT - room.width / 2, x, z];
		let surface: number = from;
		let bounces = 0;
		for (let depth = 0; depth <= MAX_BOUNCES; depth++) {
			const direction = cosineDirection(surfaceAxes(surface).normal, surface, random(), random());
			const hit = hitRoom(room, point, direction);
			if (!hit) {
				const bucket = sum[Math.min(bounces, 4)] as [number, number, number, number, number];
				bucket[0] += weight[0] * sky[0];
				bucket[1] += weight[1] * sky[1];
				bucket[2] += weight[2] * sky[2];
				break;
			}
			bounces++;
			if (bounces > MAX_BOUNCES) break;
			weight = multiply(weight, albedos[hit.surface] as Rgb);
			if (Math.max(weight[0], weight[1], weight[2]) < 1e-9) break;
			surface = hit.surface;
			point = add(hit.point, scale(surfaceAxes(surface).normal, LIFT));
		}
	}
	const scaled = (bucket: number): Rgb => {
		const values = sum[bucket] as [number, number, number, number, number] | undefined;
		if (!values) return [0, 0, 0];
		return [values[0] / samples, values[1] / samples, values[2] / samples];
	};
	const direct = scaled(0);
	const once = scaled(1);
	const twice = scaled(2);
	const later = add(scaled(3), scaled(4));
	const total = add(add(direct, once), add(twice, later));
	return { direct, once, twice, later, total };
}

/** The white room for the light reference: five surfaces of albedo 0.7 under an even sky. */
export const WHITE_ROOM: Room = {
	width: 6,
	depth: 6,
	height: 3,
	albedos: [
		[0.7, 0.7, 0.7],
		[0.7, 0.7, 0.7],
		[0.7, 0.7, 0.7],
		[0.7, 0.7, 0.7],
		[0.7, 0.7, 0.7],
	],
};

/** The red and green room: a red left wall, a green right wall, and white floor and other walls. */
export const COLOURED_ROOM: Room = {
	width: 6,
	depth: 6,
	height: 3,
	albedos: [
		[0.7, 0.7, 0.7],
		[0.8, 0.1, 0.1],
		[0.1, 0.8, 0.15],
		[0.7, 0.7, 0.7],
		[0.7, 0.7, 0.7],
	],
};

/**
 * A lane of the Island's town: a paved lane 4 m wide between two plaster fronts 8 m high, with the
 * mean colors that the town's bake gives them. Its ends are black and lie 20 m away.
 */
export const PALE_LANE: Room = {
	width: 4,
	depth: 40,
	height: 8,
	albedos: [
		[0.21, 0.18, 0.13],
		[0.62, 0.58, 0.5],
		[0.62, 0.58, 0.5],
		[0, 0, 0],
		[0, 0, 0],
	],
};
