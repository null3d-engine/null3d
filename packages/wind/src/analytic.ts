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
 * The top 24 bits of the first value of `null3d::noise`'s `pcg3d` hash. The library returns three
 * values, but value noise reads only the first, and this form makes no tuple and no closure.
 *
 * The browser keeps a whole number of up to 30 bits in the value itself, and makes an object of a
 * larger one that a function returns. The noise reads the top 24 bits alone, so the hash returns
 * those, and no call makes an object.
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
	return px >>> 8;
}

/** One more than the largest number that `lattice` returns. */
const LATTICE_END = 16777216;

/** A hash as a number from 0 up to 1. */
function toUnit(hash: number): number {
	return hash / LATTICE_END;
}

/** Perlin's fade curve, flat at both ends. */
function fade(t: number): number {
	return t * t * t * (t * (t * 6 - 15) + 10);
}

/** A blend of two numbers, written out so that a sample makes no closure. */
function blend(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

/**
 * `null3d::noise`'s value noise in 3D at the point that the first three numbers of `at` hold, written
 * into the fourth, from 0 to 1. The list carries the fractions, since the browser makes an object of
 * each fraction that passes into or out of a call that it does not inline.
 */
function noise(at: Float64Array): void {
	const px = at[0] as number;
	const py = at[1] as number;
	const pz = at[2] as number;
	const fx = Math.floor(px);
	const fy = Math.floor(py);
	const fz = Math.floor(pz);
	const u = fade(px - fx);
	const v = fade(py - fy);
	const w = fade(pz - fz);
	const near = blend(
		blend(
			blend(lattice(fx, fy, fz), lattice(fx + 1, fy, fz), u),
			blend(lattice(fx, fy + 1, fz), lattice(fx + 1, fy + 1, fz), u),
			v,
		),
		blend(
			blend(lattice(fx, fy, fz + 1), lattice(fx + 1, fy, fz + 1), u),
			blend(lattice(fx, fy + 1, fz + 1), lattice(fx + 1, fy + 1, fz + 1), u),
			v,
		),
		w,
	);
	at[3] = near / LATTICE_END;
}

/** The point that the noise reads, and the value that it answers with. */
const noiseAt = new Float64Array(4);

/** `null3d::noise`'s value noise in 3D, from 0 to 1. */
export function value3(px: number, py: number, pz: number): number {
	noiseAt[0] = px;
	noiseAt[1] = py;
	noiseAt[2] = pz;
	noise(noiseAt);
	return noiseAt[3] as number;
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
/** The height that the grid and the readers sample the air at, where it moves at its full speed. */
const FULL_HEIGHT = 100;
/** How long a gust that a page sent keeps its strength for a reader without a grid, in seconds. */
const SENT_LIFE = 8;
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
 * The place and the time that a call asks about: x, y, z, the time, and the share of its full speed
 * that the air has at that height.
 */
const scratchPlace = new Float64Array(5);

/** Writes the share of its full speed that the air has at the height in `place` into its last number. */
function slow(state: FieldState, place: Float64Array): void {
	place[4] = 1 - state.ground * Math.exp(-Math.max(place[1] as number, 0) / GROUND_HEIGHT);
}

/** The share of its full speed that the air has at a height, slower near the ground. */
export function profile(state: FieldState, y: number): number {
	scratchPlace[1] = y;
	slow(state, scratchPlace);
	return scratchPlace[4] as number;
}

/**
 * The long gust's air at the time in `place`, in meters a second, written into `out` as x and z.
 *
 * Time falls into slots, and each slot holds one gust with its calm. A slot lasts the set time, or as
 * long as the longest gust when that is longer, so a gust ends before the next slot starts, and only
 * the gust of the time's own slot blows. Its start within the slot, its hold and its heading come
 * from integer hashes of the slot and the seed, which the shaders hash in the same way. The gusts
 * blow from the two sides of the wind in turn, each at least about a third of the turn from it, so
 * each gust comes from a new direction. It rises straight, holds, and falls straight, while a slow
 * noise makes its strength pulse.
 */
function surgeAir(state: FieldState, place: Float64Array, out: Float64Array): void {
	out[0] = 0;
	out[1] = 0;
	if (state.surgeStrength <= 0) return;
	const t = place[3] as number;
	const longest = SURGE_RISE + state.surgeHold * (1 + SURGE_SPREAD) + SURGE_FALL + SURGE_REST;
	const cycle = Math.max(state.surgeEvery, longest);
	const slot = Math.floor(t / cycle);
	const seed = Math.floor(state.seed);
	const age = t - slot * cycle - toUnit(lattice(slot, 1, seed)) * (cycle - longest);
	const stretch = 2 * toUnit(lattice(slot, 2, seed)) - 1;
	const lasts = SURGE_RISE + state.surgeHold * (1 + SURGE_SPREAD * stretch) + SURGE_FALL;
	const level = Math.min(1, age / SURGE_RISE, (lasts - age) / SURGE_FALL);
	if (level <= 0) return;
	const side = (slot & 1) === 0 ? 1 : -1;
	const veer = SURGE_LEAST_TURN + (1 - SURGE_LEAST_TURN) * toUnit(lattice(slot, 3, seed));
	const heading = state.heading + state.surgeTurn * side * veer;
	const beat = Math.floor(t * 1.3);
	const f = t * 1.3 - beat;
	const pulse = blend(
		toUnit(lattice(beat, 4, seed)),
		toUnit(lattice(beat + 1, 4, seed)),
		f * f * (3 - 2 * f),
	);
	const strength = level * state.surgeStrength * (0.8 + 0.4 * pulse);
	out[0] = Math.cos(heading) * strength;
	out[1] = Math.sin(heading) * strength;
}

/**
 * The slopes of the swirl's stream function across the ground at a place and a time, each over one
 * short step in noise cells, written into `out`: the slope along z, then the one along x.
 */
function swirlSlopes(state: FieldState, place: Float64Array, out: Float64Array): void {
	const scale = state.swirlScale;
	const drift = state.swirlDrift * (place[3] as number);
	const x = (place[0] as number) * scale + drift + state.seed;
	const z = (place[2] as number) * scale + drift * 0.5;
	noiseAt[1] = (place[1] as number) * scale;
	noiseAt[0] = x;
	noiseAt[2] = z + CURL_STEP;
	noise(noiseAt);
	const front = noiseAt[3] as number;
	noiseAt[2] = z - CURL_STEP;
	noise(noiseAt);
	const back = noiseAt[3] as number;
	noiseAt[2] = z;
	noiseAt[0] = x + CURL_STEP;
	noise(noiseAt);
	const right = noiseAt[3] as number;
	noiseAt[0] = x - CURL_STEP;
	noise(noiseAt);
	const left = noiseAt[3] as number;
	const across = (2 * CURL_STEP) / scale;
	out[0] = (front - back) / across;
	out[1] = (right - left) / across;
}

/** The long gust's air, then the swirl's two slopes, kept so that a sample allocates nothing. */
const scratchPair = new Float64Array(2);

/**
 * The air's velocity at a world place and a sketch time, in meters a second, written into `out` as
 * `[x, y, z]`. It reads no state that a frame changes. A caller that asks in every frame gives its
 * numbers in a list, through `steadyVelocity`.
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
	scratchPlace[0] = x;
	scratchPlace[1] = y;
	scratchPlace[2] = z;
	scratchPlace[3] = t;
	velocityAt(state, pushes, scratchPlace, out);
	return out;
}

/**
 * The air's velocity at `place`, which holds x, y, z and the time, written into `out` as x, y and z.
 * It takes a fifth number in `place` for its own use, and allocates nothing.
 */
function velocityAt(
	state: FieldState,
	pushes: readonly (Push | undefined)[],
	place: Float64Array,
	out: { [index: number]: number },
): void {
	const x = place[0] as number;
	const z = place[2] as number;
	const t = place[3] as number;
	slow(state, place);
	const height = place[4] as number;
	const cos = Math.cos(state.heading);
	const sin = Math.sin(state.heading);
	let vx = cos * state.speed * height;
	let vz = sin * state.speed * height;

	// The long gust blows the same at every place.
	surgeAir(state, place, scratchPair);
	vx += (scratchPair[0] as number) * height;
	vz += (scratchPair[1] as number) * height;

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
	swirlSlopes(state, place, scratchPair);
	vx += (scratchPair[0] as number) * state.swirl * height;
	vz -= (scratchPair[1] as number) * state.swirl * height;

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
}

/** No pushes, for the air that a reader works out from the settings alone. */
const NO_PUSHES: readonly Push[] = [];
/** The air at the asked place, kept so that a call allocates nothing. */
const scratchAir = new Float64Array(3);

/**
 * The steady air over the ground at a place and a time, in meters a second, written into `out` as x
 * and z. `place` holds x, z and the time. It is the air that the shaders' steady field gives a reader
 * from the settings alone: the base wind, the traveling gust, the long gusts, the swirl, and the gust
 * that a page sent, but no push and no wake, which only the grid holds.
 */
export function steadyVelocity(
	state: FieldState,
	sent: WindReading['sent'],
	place: ArrayLike<number>,
	out: { [index: number]: number },
): void {
	const x = place[0] as number;
	const z = place[1] as number;
	const t = place[2] as number;
	scratchPlace[0] = x;
	scratchPlace[1] = FULL_HEIGHT;
	scratchPlace[2] = z;
	scratchPlace[3] = t;
	velocityAt(state, NO_PUSHES, scratchPlace, scratchAir);
	let vx = scratchAir[0] as number;
	let vz = scratchAir[2] as number;
	const strength = sent[2];
	const age = t - sent[3];
	if (strength !== 0 && age >= 0 && age < SENT_LIFE) {
		// The sent gust: the traveling gust's wave from the place where it was sent, which wanes.
		const travel = state.gustSpeed * age;
		const gx = (x - sent[0] - Math.cos(state.heading) * travel) / state.gustRadius;
		const gz = (z - sent[1] - Math.sin(state.heading) * travel) / state.gustRadius;
		const reach = gx * gx + gz * gz;
		if (reach < 9) {
			const wave =
				Math.exp(-reach) *
				Math.cos(Math.sqrt(reach) * state.gustWave) *
				strength *
				(1 - age / SENT_LIFE) *
				(scratchPlace[4] as number);
			vx += gz * wave;
			vz -= gx * wave;
		}
	}
	out[0] = vx;
	out[1] = vz;
}

/**
 * The most that a turning wave's air moves, as a share of its strength: a vortex whose speed grows
 * with the distance from its center and falls off as a bell is fastest a little way out.
 */
const WAVE_PEAK = 0.43;
/** The most that the swirl's noise slopes across the ground, in shares of its strength. */
const SWIRL_PEAK = 1.6;
/** The most that the swirl's slope changes for each noise cell that its pattern drifts. */
const SWIRL_BEND = 6;
/** The time over which the grid takes a new push or gust in, in seconds. */
const ARRIVAL = 0.25;
/** The most that a long gust's pulse changes in a second, as a share of the gust's strength. */
const PULSE_SLOPE = 0.4 * 1.5 * 1.3;
/** The most of a long gust's strength that its pulse gives. */
const PULSE_TOP = 1.2;

/**
 * The most that the air may do now at any place: its top speed in meters a second, and how fast it
 * may change in meters a second each second, written into `out` in that order.
 *
 * A plant that springs about the long gusts moves by the spring's swing too, so `frequency`, in
 * hertz, and `damping`, as a share of the damping that stops a swing at once, add the most that the
 * swing may give. A frequency of zero follows the air alone. The numbers bound every place, since
 * they read no place: a caller turns them into how far its vertices may move in a time, and so
 * allocates nothing and samples nothing.
 */
export function airPace(
	state: FieldState,
	pushes: readonly (Push | undefined)[],
	t: number,
	frequency: number,
	damping: number,
	out: { [index: number]: number },
): void {
	let speed = Math.abs(state.speed) + SWIRL_PEAK * Math.abs(state.swirl);
	let change = SWIRL_BEND * Math.abs(state.swirl * state.swirlScale * state.swirlDrift);
	const wave = Math.abs(state.gustStrength);
	const passing = Math.abs(state.gustSpeed) / state.gustRadius;
	speed += WAVE_PEAK * wave;
	change += wave * passing;
	for (let i = 0; i < pushes.length; i++) {
		const slot = pushes[i];
		if (!slot || slot.strength === 0) continue;
		const age = t - slot.born;
		const gust = i === GUST_SLOT;
		const life = gust ? SENT_LIFE : PUSH_LIFE;
		if (age < 0 || age >= life) continue;
		const strength = Math.abs(slot.strength);
		speed += WAVE_PEAK * strength;
		change += strength * (WAVE_PEAK / (age < ARRIVAL ? ARRIVAL : life) + (gust ? passing : 0));
	}
	if (state.surgeStrength > 0) {
		surgePace(state, t, frequency, damping);
		speed += scratchPair[0] as number;
		change += scratchPair[1] as number;
	}
	out[0] = speed;
	out[1] = change;
}

/**
 * The most that the long gusts and the swing about them may give at the time `t`, written into the
 * scratch pair as `airPace` gives them. Each time that a gust starts or stops rising or falling sets
 * a swing going, which dies away by the spring's damping, whatever the copy's own rate.
 */
function surgePace(state: FieldState, t: number, frequency: number, damping: number): void {
	const longest = SURGE_RISE + state.surgeHold * (1 + SURGE_SPREAD) + SURGE_FALL + SURGE_REST;
	const cycle = Math.max(state.surgeEvery, longest);
	const seed = Math.floor(state.seed);
	const omega = 2 * Math.PI * frequency;
	const now = Math.floor(t / cycle);
	let speed = 0;
	let change = 0;
	for (let slot = now - 1; slot <= now; slot++) {
		const age = t - slot * cycle - toUnit(lattice(slot, 1, seed)) * (cycle - longest);
		if (age < 0) continue;
		const stretch = 2 * toUnit(lattice(slot, 2, seed)) - 1;
		const top = SURGE_RISE + state.surgeHold * (1 + SURGE_SPREAD * stretch);
		const level = Math.min(1, age / SURGE_RISE, (top + SURGE_FALL - age) / SURGE_FALL);
		if (level > 0) {
			speed += PULSE_TOP * level;
			change += PULSE_SLOPE * level;
			if (age < SURGE_RISE) change += PULSE_TOP / SURGE_RISE;
			else if (age > top) change += PULSE_TOP / SURGE_FALL;
		}
		if (omega <= 0) continue;
		let swing = 0;
		for (let corner = 0; corner < 4; corner++) {
			const since = age - (corner & 1 ? SURGE_RISE : 0) - (corner & 2 ? top : 0);
			if (since >= 0) swing += Math.exp(-damping * omega * since);
		}
		change += swing / SURGE_RISE;
		speed += swing / (SURGE_RISE * omega);
	}
	scratchPair[0] = speed * state.surgeStrength;
	scratchPair[1] = change * state.surgeStrength;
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
