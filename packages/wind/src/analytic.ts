// The wind's analytic field: the air's velocity at a place and a time, with no state between
// frames. The wind blows along a heading that is slower near the ground, a gust travels through it,
// long gusts blow hard for a few seconds at a time, each from a heading of its own, and a
// noise-built swirl curls the air without making it pile up. The pushes that a page makes add
// short-lived vortices behind a moving body.
//
// The field is incompressible by construction: its swirl is the curl of a stream function, a push is
// a vortex, a gust turns about its own center, and a long gust blows the same at every place. Its
// divergence is therefore zero in the continuum, and the tests check that the discrete form keeps it
// near zero.
//
// The grid's compute shader and its WebGL2 form hold the same formula, and the noise functions
// mirror the engine's `null3d::noise`, so both forms give the same numbers. A test reads the two
// shader copies and fails when they drift apart or when a constant here changes without them.
//
// This form is the mirror of the add-on's WebAssembly: a test, a page's read outside a frame and
// the add-on before its module loads use it. A frame's ask for many places runs the same formula
// in `crates/null3d-wind-wasm` on the engine's job workers, and a frame's sample and solver values
// run its synchronous calls. A test compares the two.

/**
 * The first value of `null3d::noise`'s `pcg3d` hash, as a signed whole number. The library returns
 * three, but value noise reads only the first, and this form makes no tuple and no closure.
 *
 * Each step keeps its number in the 32 bits that a whole number holds. The hash is the same 32 bits
 * either way, and the top 24 come out the same. Read as unsigned, about half of them pass the
 * largest number that the browser keeps in the value itself, and it makes an object of each such
 * number it returns. So the steps wrap with `| 0` rather than `>>> 0`.
 */
export function lattice(x: number, y: number, z: number): number {
	let px = (Math.imul(x, 1664525) + 1013904223) | 0;
	let py = (Math.imul(y, 1664525) + 1013904223) | 0;
	let pz = (Math.imul(z, 1664525) + 1013904223) | 0;
	px = (px + Math.imul(py, pz)) | 0;
	py = (py + Math.imul(pz, px)) | 0;
	pz = (pz + Math.imul(px, py)) | 0;
	px = (px ^ (px >>> 16)) | 0;
	py = (py ^ (py >>> 16)) | 0;
	pz = (pz ^ (pz >>> 16)) | 0;
	px = (px + Math.imul(py, pz)) | 0;
	py = (py + Math.imul(pz, px)) | 0;
	pz = (pz + Math.imul(px, py)) | 0;
	return px;
}

/** A number from 0 up to 1 made from the top 24 bits of a hash. */
function toUnit(hash: number): number {
	return (hash >>> 8) / 16777216;
}

/** Perlin's fade curve, flat at both ends. */
function fade(t: number): number {
	return t * t * t * (t * (t * 6 - 15) + 10);
}

/** A blend of two numbers, written out so that a sample makes no closure. */
function blend(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

/** A value noise corner's number: the hash's first value, from 0 up to 1. */
function corner(x: number, y: number, z: number): number {
	return toUnit(lattice(x, y, z));
}

/** `null3d::noise`'s value noise in 3D, from 0 to 1. */
export function value3(px: number, py: number, pz: number): number {
	const fx = Math.floor(px);
	const fy = Math.floor(py);
	const fz = Math.floor(pz);
	const u = fade(px - fx);
	const v = fade(py - fy);
	const w = fade(pz - fz);
	const near = blend(
		blend(
			blend(corner(fx, fy, fz), corner(fx + 1, fy, fz), u),
			blend(corner(fx, fy + 1, fz), corner(fx + 1, fy + 1, fz), u),
			v,
		),
		blend(
			blend(corner(fx, fy, fz + 1), corner(fx + 1, fy, fz + 1), u),
			blend(corner(fx, fy + 1, fz + 1), corner(fx + 1, fy + 1, fz + 1), u),
			v,
		),
		w,
	);
	return near;
}

/**
 * One slot of the ring: a push or a gust, each of which turns the air about a center. A push turns
 * about the place it names and fades over its life. A gust turns as a wave about a center that
 * travels along the heading from that place, for as long as the wave's reach holds it. The slot's
 * place in the ring tells the two apart: the gust keeps the last slot, after the pushes.
 */
export interface Push {
	x: number;
	z: number;
	/** How hard the body shoved the air: a positive number turns it one way, a negative the other. */
	strength: number;
	/** The sketch time in seconds when the page sent the push or the gust. */
	born: number;
}

/** The pushes that a page made, which the field reads in place. */
export interface PushRing {
	/** The slots, which the field reads: the pushes first, then the newest gust. A slot that holds no
	 * strength turns nothing. */
	readonly slots: readonly Push[];
	/**
	 * Answers the slot that a push or a gust takes, without writing its numbers. The caller writes
	 * them in place, so a frame passes no freshly worked-out fraction into a call, where the browser
	 * would make a number object of it.
	 */
	take(gust: boolean): number;
	/**
	 * Writes a push or a gust sent at the time `born`, and answers the slot that it wrote. A push
	 * takes the oldest push slot, so the newest three pushes turn the air. A gust takes the gust's
	 * own slot, so a page's pushes never push its gust out. A call replaces the slot's numbers, so a
	 * page may call it in every frame and the call allocates nothing.
	 */
	add(x: number, z: number, strength: number, born: number, gust: boolean): number;
}

/** Makes the empty ring that a page's pushes go into. The slots are made once, here. */
export function createPushRing(): PushRing {
	const slots: Push[] = Array.from({ length: RING_SLOTS }, () => ({
		x: 0,
		z: 0,
		strength: 0,
		born: 0,
	}));
	let next = 0;
	const take = (gust: boolean): number => {
		const index = gust ? GUST_SLOT : next;
		if (!gust) next = (next + 1) % PUSH_SLOTS;
		return index;
	};
	return {
		slots,
		take,
		add(x, z, strength, born, gust) {
			const index = take(gust);
			const slot = slots[index] as Push;
			slot.x = x;
			slot.z = z;
			slot.strength = strength;
			slot.born = born;
			return index;
		},
	};
}

/**
 * The steady settings that a reader works out beyond the box, as the five vectors that its shader
 * takes: the base wind, the gust, the swirl, the gust that a page sent, and the long gusts. A page gives them to a material once, and again
 * when `setBase` or one of the air's settings changes; a frame changes nothing here.
 *
 * @category api/wind
 */
export interface WindReading {
	/** The speed, the heading in radians, how much slower the air is at the ground, and the seed. */
	readonly base: [number, number, number, number];
	/** The gust's strength, its radius in meters, its wave number and how fast it travels. */
	readonly gust: [number, number, number, number];
	/** The swirl's strength, its size, how fast its pattern drifts, and a number it does not use. */
	readonly swirl: [number, number, number, number];
	/** The gust a page sent: its ground place in x and z, its strength, and the time it was sent. */
	readonly sent: [number, number, number, number];
	/**
	 * The long gusts: their strength in meters a second, the time from one to the next, how long
	 * each holds, and how far each one's heading may turn from the wind's, in radians.
	 */
	readonly surge: [number, number, number, number];
}

/** Makes the five vectors of a reading from the field's settings. */
export function createReading(state: FieldState): WindReading {
	return {
		base: [state.speed, state.heading, state.ground, state.seed],
		gust: [state.gustStrength, state.gustRadius, state.gustWave, state.gustSpeed],
		swirl: [state.swirl, state.swirlScale, state.swirlDrift, 0],
		sent: [0, 0, 0, SENT_NONE],
		surge: [state.surgeStrength, state.surgeEvery, state.surgeHold, state.surgeTurn],
	};
}

/**
 * The time that a reading holds when no page has sent a gust: a born time that no frame reaches, so
 * the sent gust's life is over at every frame time.
 */
export const SENT_NONE = -1e9;

/** Writes the field's settings into a reading's vectors, in place, so a reader re-reads them. */
export function writeReading(state: FieldState, reading: WindReading): void {
	reading.base[0] = state.speed;
	reading.base[1] = state.heading;
	reading.base[2] = state.ground;
	reading.base[3] = state.seed;
	reading.gust[0] = state.gustStrength;
	reading.gust[1] = state.gustRadius;
	reading.gust[2] = state.gustWave;
	reading.gust[3] = state.gustSpeed;
	reading.swirl[0] = state.swirl;
	reading.swirl[1] = state.swirlScale;
	reading.swirl[2] = state.swirlDrift;
	reading.surge[0] = state.surgeStrength;
	reading.surge[1] = state.surgeEvery;
	reading.surge[2] = state.surgeHold;
	reading.surge[3] = state.surgeTurn;
}

/**
 * The field's settings, which a page sets once or changes at any time.
 *
 * @category api/wind
 */
export interface FieldState {
	/** The wind's speed in meters a second, at the top of the profile. */
	speed: number;
	/** The heading that the wind blows toward, in radians: 0 blows toward +x, pi/2 toward +z. */
	heading: number;
	/** How much slower the air is at the ground, from 0 to 1, over `GROUND_HEIGHT` meters. */
	ground: number;
	/** The strength of the gust's turn, in meters a second. */
	gustStrength: number;
	/** How wide the gust is, in meters. */
	gustRadius: number;
	/** How far apart the gust's turns sit, so the gust arrives as a wave rather than one eddy. */
	gustWave: number;
	/** How fast the gust travels, in meters a second. */
	gustSpeed: number;
	/** How wide a push turns the air, in meters. */
	pushRadius: number;
	/** The strength of the noise-built swirl, in meters a second. */
	swirl: number;
	/** The swirl's size: larger makes wider, slower eddies. */
	swirlScale: number;
	/** How fast the swirl's pattern drifts, in meters a second. */
	swirlDrift: number;
	/** The seed of the swirl's pattern and of the long gusts' times, so two pages may look different. */
	seed: number;
	/**
	 * The long gusts' strength, in meters a second, which adds to the wind while a gust blows. Zero
	 * sends none.
	 */
	surgeStrength: number;
	/**
	 * The time from one long gust to the next, in seconds. Each gust starts at a random moment of
	 * its own slot of this length, so the calm between two gusts varies. A time shorter than the
	 * longest gust and its calm stretches to them.
	 */
	surgeEvery: number;
	/** How long a long gust holds its strength, in seconds; each gust holds up to 30% more or less. */
	surgeHold: number;
	/**
	 * How far a long gust's heading may turn from the wind's, in radians. The gusts turn to the two
	 * sides of the wind in turn, each by a random share of this from about a third to all of it.
	 */
	surgeTurn: number;
}

/** The height over which the air slows to the ground, in meters. */
export const GROUND_HEIGHT = 2;
/** How long a push lasts before it has faded away, in seconds. */
export const PUSH_LIFE = 3;
/** The pushes that the field holds: the newest replaces the oldest. */
export const PUSH_SLOTS = 3;
/** The slot that holds the newest gust, after the pushes, so a page's pushes never push it out. */
export const GUST_SLOT = PUSH_SLOTS;
/** The slots of the ring: the pushes, then the gust. */
export const RING_SLOTS = PUSH_SLOTS + 1;
/** The distance over which the noise's curl is measured, in noise cells. */
export const CURL_STEP = 0.02;
/** How long a long gust takes to rise to its strength, in seconds. */
export const SURGE_RISE = 1.2;
/** How long a long gust takes to fall back to the steady wind, in seconds. */
export const SURGE_FALL = 1.2;
/** The least calm between two long gusts, in seconds. */
export const SURGE_REST = 2;
/** The share of the set hold by which one long gust's hold may differ, either way. */
export const SURGE_SPREAD = 0.3;
/** The least share of the turn by which a long gust's heading leaves the wind's. */
export const SURGE_LEAST_TURN = 0.35;

/** The settings that a page gets when it names none. */
export function defaultFieldState(): FieldState {
	return {
		speed: 4,
		heading: 0,
		ground: 0.65,
		gustStrength: 3.5,
		gustRadius: 14,
		gustWave: 2,
		gustSpeed: 6,
		pushRadius: 6,
		swirl: 1.6,
		swirlScale: 0.06,
		swirlDrift: 0.5,
		seed: 0,
		surgeStrength: 0,
		surgeEvery: 13,
		surgeHold: 4.5,
		surgeTurn: 1.2,
	};
}

/**
 * The height's factor of the wind, from 1 at the top to `1 - ground` at the ground, so a plant's
 * crown moves more than its base.
 */
export function profile(state: FieldState, y: number): number {
	return 1 - state.ground * Math.exp(-Math.max(y, 0) / GROUND_HEIGHT);
}

/** The longest that one long gust and the calm after it last, in seconds. */
function surgeLongest(state: FieldState): number {
	return SURGE_RISE + state.surgeHold * (1 + SURGE_SPREAD) + SURGE_FALL + SURGE_REST;
}

/**
 * The time from one long gust's slot to the next, in seconds: the set time, or the longest gust and
 * its calm when the set time is shorter. Each slot holds one gust.
 */
export function surgeCycle(state: FieldState): number {
	return Math.max(state.surgeEvery, surgeLongest(state));
}

/**
 * One long gust of the schedule, which `surgeOf` writes in place: the time it starts, how long it
 * holds, and its heading in radians.
 */
export interface Surge {
	start: number;
	hold: number;
	heading: number;
}

/**
 * Writes the long gust of slot `k` into `out`. Its start within the slot, its hold and its heading
 * come from integer hashes of the slot and the seed, which the shaders hash in the same way. The
 * gusts blow from the two sides of the wind in turn, each at least about a third of the turn from
 * it, so each gust comes from a new direction.
 */
export function surgeOf(state: FieldState, cycle: number, k: number, out: Surge): Surge {
	const seed = Math.floor(state.seed);
	const offset = toUnit(lattice(k, 1, seed));
	const stretch = toUnit(lattice(k, 2, seed));
	const veer = toUnit(lattice(k, 3, seed));
	out.start = k * cycle + offset * (cycle - surgeLongest(state));
	out.hold = state.surgeHold * (1 + SURGE_SPREAD * (2 * stretch - 1));
	const side = (k & 1) === 0 ? 1 : -1;
	out.heading =
		state.heading + state.surgeTurn * side * (SURGE_LEAST_TURN + (1 - SURGE_LEAST_TURN) * veer);
	return out;
}

/**
 * How far a long gust has risen `age` seconds after it starts, from 0 to 1: a straight rise, the
 * hold and a straight fall.
 */
export function surgeLevel(age: number, hold: number): number {
	const rise = Math.min(1, Math.max(0, age / SURGE_RISE));
	const fall = Math.min(1, Math.max(0, (SURGE_RISE + hold + SURGE_FALL - age) / SURGE_FALL));
	return Math.min(rise, fall);
}

/** The long gust's pulse at time `t`: a slow noise from 0.8 to 1.2. */
function surgeFlicker(state: FieldState, t: number): number {
	const at = t * 1.3;
	const whole = Math.floor(at);
	const f = at - whole;
	const seed = Math.floor(state.seed);
	const a = toUnit(lattice(whole, 4, seed));
	const b = toUnit(lattice(whole + 1, 4, seed));
	return 0.8 + 0.4 * blend(a, b, f * f * (3 - 2 * f));
}

/** The gust that the velocity works out, kept so that a sample allocates nothing. */
const scratchSurge: Surge = { start: 0, hold: 0, heading: 0 };

/**
 * The long gust's strength at time `t` in meters a second, with its heading written into
 * `scratchSurge`. A slot's gust ends before the next slot starts, so only the gust of the time's
 * own slot blows.
 */
function surgeStrengthAt(state: FieldState, t: number): number {
	if (state.surgeStrength <= 0) return 0;
	const cycle = surgeCycle(state);
	const surge = surgeOf(state, cycle, Math.floor(t / cycle), scratchSurge);
	const level = surgeLevel(t - surge.start, surge.hold);
	if (level <= 0) return 0;
	return level * state.surgeStrength * surgeFlicker(state, t);
}

/** The stream function of the swirl, in noise cells, at a place and a time. */
function stream(state: FieldState, x: number, y: number, z: number, t: number): number {
	const drift = state.swirlDrift * t;
	return value3(
		x * state.swirlScale + drift + state.seed,
		y * state.swirlScale,
		z * state.swirlScale + drift * 0.5,
	);
}

/**
 * The air's velocity at a world place and a sketch time, in meters a second, written into `out` as
 * `[x, y, z]`. It allocates nothing and reads no state that a frame changes.
 */
export function analyticVelocity(
	state: FieldState,
	pushes: readonly (Push | undefined)[],
	x: number,
	y: number,
	z: number,
	t: number,
	out: [number, number, number],
): [number, number, number] {
	const height = profile(state, y);
	const cos = Math.cos(state.heading);
	const sin = Math.sin(state.heading);
	let vx = cos * state.speed * height;
	let vz = sin * state.speed * height;

	// The long gust blows the same at every place.
	const surge = surgeStrengthAt(state, t) * height;
	if (surge !== 0) {
		vx += Math.cos(scratchSurge.heading) * surge;
		vz += Math.sin(scratchSurge.heading) * surge;
	}

	// The gust: a wave of turns that travels along the heading, so the air curls as it passes. The
	// turns are rings about the gust's center and depend only on the distance to it, so a ring of
	// air turns without piling up.
	const travel = state.gustSpeed * t;
	const gx = x - cos * travel;
	const gz = z - sin * travel;
	const radius = state.gustRadius;
	const distance = Math.sqrt(gx * gx + gz * gz) / radius;
	const reach = distance * distance;
	if (reach < 9) {
		const envelope =
			Math.exp(-reach) * Math.cos(distance * state.gustWave) * state.gustStrength * height;
		vx += (gz / radius) * envelope;
		vz -= (gx / radius) * envelope;
	}

	// The swirl: the curl of one stream function in the ground plane, so the air turns without
	// piling up. `psi` varies slowly, so a short step measures the slope.
	const step = CURL_STEP / state.swirlScale;
	const front = stream(state, x, y, z + step, t);
	const back = stream(state, x, y, z - step, t);
	const right = stream(state, x + step, y, z, t);
	const left = stream(state, x - step, y, z, t);
	vx += ((front - back) / (2 * step)) * state.swirl * height;
	vz -= ((right - left) / (2 * step)) * state.swirl * height;

	// The pushes and the gust: a vortex around each push, which fades as it ages, or a wave about a
	// center that travels along the heading for the gust. The walk over the ring is the mirror of
	// the loop that the field's WebAssembly runs, and a test holds the two equal.
	for (let i = 0; i < pushes.length; i++) {
		const slot = pushes[i];
		if (!slot || slot.strength === 0) continue;
		let dx = x - slot.x;
		let dz = z - slot.z;
		let radius = state.pushRadius;
		let turn = 0;
		if (i === GUST_SLOT) {
			// A gust: its wave's center has traveled along the heading since it was sent.
			const age = t - slot.born;
			const travel = state.gustSpeed * age;
			dx -= cos * travel;
			dz -= sin * travel;
			radius = state.gustRadius;
			const distance = Math.sqrt(dx * dx + dz * dz) / radius;
			const reach = distance * distance;
			if (reach < 9) turn = Math.exp(-reach) * Math.cos(distance * state.gustWave);
		} else {
			const age = t - slot.born;
			if (age >= 0 && age <= PUSH_LIFE) {
				const fadeOut = 1 - age / PUSH_LIFE;
				const reach = radius * radius;
				turn = Math.exp(-(dx * dx + dz * dz) / reach) * fadeOut;
			}
		}
		if (turn === 0) continue;
		const strength = slot.strength * turn * height;
		vx += (dz / radius) * strength;
		vz -= (dx / radius) * strength;
	}

	out[0] = vx;
	out[1] = 0;
	out[2] = vz;
	return out;
}

/** The divergence of the field at a place and a time, in a second, measured over a short step. */
export function divergence(
	state: FieldState,
	pushes: readonly (Push | undefined)[],
	x: number,
	y: number,
	z: number,
	t: number,
	step = 0.25,
): number {
	const a: [number, number, number] = [0, 0, 0];
	const b: [number, number, number] = [0, 0, 0];
	analyticVelocity(state, pushes, x + step, y, z, t, a);
	analyticVelocity(state, pushes, x - step, y, z, t, b);
	let sum = (a[0] - b[0]) / (2 * step);
	analyticVelocity(state, pushes, x, y, z + step, t, a);
	analyticVelocity(state, pushes, x, y, z - step, t, b);
	sum += (a[2] - b[2]) / (2 * step);
	return sum;
}
