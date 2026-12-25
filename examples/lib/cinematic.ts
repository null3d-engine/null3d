// A cinematic camera for the showcase scenes. In Auto, the camera follows a route of shots on a loop
// and shows the scene's best views; in Manual, the user flies the camera with the keyboard and the
// pointer, or with a finger on a touch screen, or drives the scene's vehicle where the scene has
// one. The `c` key toggles the two. The current mode and the
// scene's controls go to the page as a `hud` message, since a sketch runs in a worker and cannot
// touch the page. The camera group of the controls is a row of buttons, so a touch screen, which has
// no `c` key, can switch the mode too.
//
// Switching Auto to Manual is instant: the route's motion stops at once, and the user takes the
// camera exactly where it is, holding that pose, with the controls taking their view from it.
// Switching Manual back to Auto does not snap: the camera finds the nearest point of the route,
// then glides to it over a short interval, easing in and out, and the route carries on from there.
//
// Every key of a showcase scene lives in one table here: the camera's own keys, the keys that the
// page's controls answer, and any key that a scene adds. A scene adds its keys through
// `createCinematic`, which refuses a key that is already taken, so one key never does two things.
// The owner keeps the shortcuts basic: only the camera and the controls have one (D-171).
//
// The route is a function of the sketch time, so a held frame (the image tests' `?hold`) lands on a
// fixed pose and never drifts. A scene whose held frame must not change puts the pose of that frame
// in the route's first shot and holds it still. Consecutive shots must differ: two shots at the same
// pose would stand the camera still for both, which reads as a stall.
import { createOrbitControls } from '@null3d/controls';
import {
	type PerspectiveCamera,
	quat,
	type SketchContext,
	type Vec3Like,
	vec3,
} from '@null3d/engine';
import { CAMERA_KEYS } from './cinematic-keys';
import { createClearance } from './clearance';
import { CAMERA_OPTIONS, type HudGroup, radioGroup } from './controls';
import { type CoveredData, OPENED_MESSAGE } from './progress';

/** One shot of a route: where the camera stands, what it looks at, and how long the shot lasts. */
export interface Shot {
	/** The camera's position, in meters. */
	position: readonly [number, number, number];
	/** The point that the camera looks at, in meters. */
	target: readonly [number, number, number];
	/** How long the shot lasts, in seconds. The loop's length is the sum of its shots. */
	seconds: number;
	/**
	 * `'hold'` keeps the camera still for the shot, and `'ease'` moves it toward the next shot's
	 * pose over the shot, so the route flows. The default is `'ease'`.
	 */
	move?: 'hold' | 'ease';
	/**
	 * True lets the shot pass through an object on purpose, to reveal what is inside it. The
	 * clearance guard holds every other shot out of the scene's geometry. The default is false.
	 */
	through?: boolean;
}

/** One key of a showcase scene: the key's code, as the engine's input names it, and what it does. */
export interface SceneKey {
	code: string;
	/** What the key does, for the help and for the error that names a clash. */
	does: string;
}

/** A key that a scene adds: it runs its action on the frame that the key goes down. */
export interface SceneAction extends SceneKey {
	press(): void;
}

/** The keys that the camera reads. W, S, A and D pan the Manual camera, and R and F raise it. */
const KEY = CAMERA_KEYS;

/** The keys of the Manual camera, which a scene that the user drives replaces with its own. */
const MANUAL_KEYS: readonly SceneKey[] = [
	{ code: KEY.forward, does: 'pan the Manual camera forward' },
	{ code: KEY.back, does: 'pan the Manual camera back' },
	{ code: KEY.left, does: 'pan the Manual camera left' },
	{ code: KEY.right, does: 'pan the Manual camera right' },
	{ code: KEY.rise, does: 'raise the Manual camera' },
	{ code: KEY.fall, does: 'lower the Manual camera' },
];

/** The keys of the controls, which the page reads. */
const CONTROLS_KEYS: readonly SceneKey[] = [
	{ code: 'KeyH', does: 'open and close the controls' },
	{ code: 'Escape', does: 'close the controls' },
];

/** The keys that every showcase scene shares: the camera's, then the controls', which the page reads. */
export const SHOWCASE_KEYS: readonly SceneKey[] = [
	{ code: KEY.mode, does: 'switch the camera between Auto and Manual' },
	...MANUAL_KEYS,
	...CONTROLS_KEYS,
];

/**
 * The whole key table of a scene: the shared keys, then the scene's own. A scene that the user
 * drives in Manual gives its driving keys, which take the Manual camera's place. Throws when two
 * entries take the same key, and names both.
 */
export function keyTable(
	scene: readonly SceneKey[] = [],
	driving?: readonly SceneKey[],
): readonly SceneKey[] {
	const shared = driving
		? [SHOWCASE_KEYS[0] as SceneKey, ...driving, ...CONTROLS_KEYS]
		: SHOWCASE_KEYS;
	const table = [...shared, ...scene];
	const taken = new Map<string, string>();
	for (const key of table) {
		const other = taken.get(key.code);
		if (other !== undefined)
			throw new Error(`The key ${key.code} would ${key.does}, but it already does: ${other}.`);
		taken.set(key.code, key.does);
	}
	return table;
}

/** The timeline of a route: where each shot starts, how long it lasts, and the loop's length. */
export interface Route {
	readonly shots: readonly Shot[];
	readonly starts: readonly number[];
	readonly lengths: readonly number[];
	/** The length of the whole loop, in seconds. */
	readonly total: number;
	/** The spline's step from each shot to the next, in its own parameter, never zero. */
	readonly steps: readonly number[];
	/** The spline's parameter at each shot, plus the loop's own end. */
	readonly knots: readonly number[];
	/**
	 * For each shot, how far along its stretch of the spline's parameter it has traveled, as an even
	 * table of its share of the stretch's distance.
	 */
	readonly distances: readonly Float32Array[];
	/** The rate that each shot starts and ends at, as a share of the stretch per its average rate. */
	readonly ease: readonly (readonly [number, number])[];
}

/**
 * Makes a route's timeline. A shot's length below a millisecond is raised to one, so the phase never
 * divides by zero and never stands still for a whole shot.
 */
export function routeTimeline(shots: readonly Shot[]): Route {
	const starts: number[] = [];
	const lengths: number[] = [];
	let total = 0;
	for (const shot of shots) {
		starts.push(total);
		const length = Math.max(0.001, Number.isFinite(shot.seconds) ? shot.seconds : 0.001);
		lengths.push(length);
		total += length;
	}
	// The spline's own parameter: one step per shot, the distance to the next shot raised to the
	// centripetal power. A step never reaches zero, so two shots at the same pose, such as a hold,
	// still have a tangent, and the curve passes through every shot.
	const steps: number[] = [];
	for (let i = 0; i < shots.length; i++) {
		const from = shots[i] as Shot;
		const to = shots[(i + 1) % shots.length] as Shot;
		const distance = Math.hypot(
			(to.position[0] as number) - (from.position[0] as number),
			(to.position[1] as number) - (from.position[1] as number),
			(to.position[2] as number) - (from.position[2] as number),
		);
		const step = Math.max(KNOT_FLOOR, distance ** SPLINE_ALPHA);
		steps.push(step);
	}
	const knots: number[] = [0];
	for (let i = 0; i < shots.length; i++) knots.push((knots[i] as number) + (steps[i] as number));
	const timed = { shots, starts, lengths, total, steps, knots };
	const distances = shots.map((shot, index) => stretchDistances(timed, index, shot));
	// Each stretch's average rate, and the rate that it shares with the next at their join: their mean,
	// held near the slower of the two so that the slower stretch keeps its pace. A hold's rate of zero
	// brings the stretches on either side of it to a stop.
	const rates = distances.map(
		(table, index) => (table[DISTANCE_STEPS] as number) / (lengths[index] as number),
	);
	const count = shots.length;
	const joins = rates.map((rate, index) => {
		const next = rates[(index + 1) % count] as number;
		return Math.min((rate + next) / 2, JOIN_SHARE * Math.min(rate, next));
	});
	const ease = rates.map((rate, index): readonly [number, number] => {
		if (rate <= 0) return [0, 0];
		const before = joins[(index + count - 1) % count] as number;
		return [before / rate, (joins[index] as number) / rate];
	});
	return { shots, starts, lengths, total, steps, knots, distances, ease };
}

/**
 * The time in a demo's camera route at which its Auto camera starts, in seconds, from the page
 * address's `?at=<seconds>`. A missing, negative or unreadable value starts at 0.
 */
export function routeStart(params: URLSearchParams): number {
	const at = Number(params.get('at'));
	return Number.isFinite(at) && at > 0 ? at : 0;
}

/**
 * The shots that a demo's Auto camera plays: the ones that the page address gives, or the demo's
 * own. `?route=` lists them as `x,y,z,tx,ty,tz,seconds`, joined by semicolons: the camera's place,
 * the point it looks at and the shot's length. An eighth value of 1 marks a shot that may pass
 * through a surface, such as a dive into water. A recording tool flies its own path this way. An
 * empty or unreadable list keeps the demo's own shots.
 */
export function routeShots(params: URLSearchParams, own: readonly Shot[]): readonly Shot[] {
	const shots = (params.get('route') ?? '').split(';').map((text): Shot | undefined => {
		const values = text.split(',').map(Number);
		if ((values.length !== 7 && values.length !== 8) || !values.every(Number.isFinite))
			return undefined;
		const [x, y, z, tx, ty, tz, seconds, through] = values as [
			...[number, number, number, number, number, number, number],
			number?,
		];
		return {
			position: [x, y, z],
			target: [tx, ty, tz],
			seconds,
			...(through === 1 && { through: true }),
		};
	});
	return shots.length > 1 && shots.every((shot) => shot !== undefined) ? shots : own;
}

/**
 * Writes the route's pose at a phase into `out`: the camera's position, then the point it looks at.
 * The phase wraps around the loop, and a shot that holds keeps its own pose for its whole length.
 * This is the one interpolation of a route, so a test that samples the route checks what the player
 * plays.
 */
export function routePosition(route: Route, phase: number, out: Float32Array): void {
	const { shots, starts, lengths, total, steps, knots } = route;
	const count = shots.length;
	const a = ((phase % total) + total) % total || 0;
	let index = 0;
	for (let k = 0; k < count; k++) if (a >= (starts[k] as number)) index = k;
	const shot = shots[index] as Shot;
	const along = Math.min(
		1,
		Math.max(0, (a - (starts[index] as number)) / (lengths[index] as number)),
	);
	// The shot's own stretch of the spline's parameter, with the step before it and the step after it
	// as its other two knots. A shot that holds stays on its own knot, so a hold is exactly still.
	const t1 = knots[index] as number;
	const t2 = knots[index + 1] as number;
	const before = (index + count - 1) % count;
	const after = (index + 1) % count;
	const then = (index + 2) % count;
	const t0 = t1 - (steps[before] as number);
	const t3 = t2 + (steps[after] as number);
	const [start, end] = route.ease[index] as readonly [number, number];
	const t =
		shot.move === 'hold'
			? t1
			: t1 +
				parameterAt(route.distances[index] as Float32Array, eased(along, start, end)) * (t2 - t1);
	const first = shots[before] as Shot;
	const second = shots[after] as Shot;
	const third = shots[then] as Shot;
	for (let c = 0; c < 3; c++) {
		out[c] = catmullRom(
			first.position[c] as number,
			shot.position[c] as number,
			second.position[c] as number,
			third.position[c] as number,
			t0,
			t1,
			t2,
			t3,
			t,
		);
		out[3 + c] = catmullRom(
			first.target[c] as number,
			shot.target[c] as number,
			second.target[c] as number,
			third.target[c] as number,
			t0,
			t1,
			t2,
			t3,
			t,
		);
	}
}

/** How `createCinematic` is called. */
export interface CinematicOptions {
	/** The shots of the route, in the order that the loop plays them. */
	shots: readonly Shot[];
	/**
	 * The time in the route, in seconds, at which Auto starts; the route plays on from there and
	 * loops as usual. A time past the loop's end wraps. The default is 0, the route's first shot.
	 */
	start?: number;
	/**
	 * True holds the Auto camera at the route's start pose, or at `start` when one is given,
	 * instead of playing the route. Frame-time and cloud probes that need one fixed view use it,
	 * so the camera stays still and the route's clearance guards do not run.
	 */
	holdRoute?: boolean;
	/** The mutable point that the camera looks at, which the depth-of-field lens focuses on. */
	target: [number, number, number];
	/**
	 * The scene's own groups of the HUD, such as its times of day and its effects, read whenever the
	 * model is posted again.
	 */
	groups?: () => readonly HudGroup[];
	/**
	 * False keeps the controls off the page, for a scene that shows no panel: the route plays and the
	 * `c` key still switches the camera. The default is true.
	 */
	hud?: boolean;
	/** How fast the keys pan the manual camera, in canvas pixels per second. The default is 420. */
	speed?: number;
	/**
	 * How much farther the wheel, and a pinch, fly the Manual camera than the default, as a
	 * multiple: 1 flies a meter for every fifty pixels of scroll. A large scene that the user
	 * crosses by flying wants more. The default is 1.
	 */
	wheelSpeed?: number;
	/**
	 * How fast R and F raise and lower the Manual camera, in meters per second. The default is a
	 * sixtieth of `speed`, which suits a small scene.
	 */
	riseSpeed?: number;
	/** The scene's own keys. A key that the table already holds throws. */
	keys?: readonly SceneAction[];
	/** Where the Manual camera may go. Without bounds it goes anywhere. */
	bounds?: CameraBounds;
	/**
	 * Hears the controls model each time the camera sends it to the page, for a scene that shows the
	 * controls in the world too, such as on a vehicle's console.
	 */
	onControls?: (groups: readonly HudGroup[]) => void;
	/**
	 * How fast the camera glides back onto the route after a switch to Auto, in meters per second.
	 * Without it the glide always takes a second and a half. With it a glide from far off takes as
	 * long as that speed needs, so a vehicle that leads the camera flies back rather than jumps.
	 */
	glideSpeed?: number;
	/**
	 * A scene that the user drives in Manual, such as a vehicle. Its keys take the Manual camera's
	 * place, the orbit controls stay off, and it moves the camera itself.
	 */
	driver?: Driver;
	/**
	 * Whether a double press on the canvas focuses the camera on what it hit. A scene that the user
	 * drives may leave it off, since the camera belongs to the vehicle. The default is on.
	 */
	focus?: boolean;
}

/** What a scene that the user drives gives the cinematic camera. */
export interface Driver {
	/** The keys that drive, in the place of the Manual camera's. */
	keys: readonly SceneKey[];
	/** Hands the vehicle and the camera to the user, from where the route left them. */
	take(): void;
	/**
	 * Moves the vehicle and places the camera, once per Manual frame. `held` answers whether one of
	 * the driver's own keys is down, so a scene reads no key outside the table.
	 */
	update(dt: number, held: (code: string) => boolean): void;
}

/**
 * Where the Manual camera may go: inside a scene's edge, below its ceiling and above the ground, so
 * the view never reaches the plain background. The camera's height stays under
 * the highest that its focus may stand plus its farthest distance, and its reach across the ground
 * under the focus's reach plus that distance.
 */
export interface CameraBounds {
	/** The middle of the scene, x and z, around which the point the camera turns around stays. */
	center: readonly [number, number];
	/** How far that point may move from the middle, in meters. */
	focus: number;
	/** The lowest and highest that point may stand, in meters above y = 0. */
	focusHeight: readonly [number, number];
	/** The farthest the camera goes from that point, in meters. */
	distance: number;
	/** The ground's height at a point, which the camera and the point it turns around keep above. */
	ground: (x: number, z: number) => number;
	/**
	 * How far above the ground the camera keeps, in meters. A stream's bed is ground too, so a small
	 * clearance lets the camera dip under the water. The default is `GROUND_CLEARANCE`.
	 */
	clearance?: number;
}

/** How far above the ground the bounded camera keeps by default, in meters. */
export const GROUND_CLEARANCE = 1.5;

/**
 * The farthest that a bounded camera swings below the level of the point it turns around, as the
 * orbit's angle from straight up, in radians: a little past level, so a shot that looks up at a
 * tower is still in reach, while the ground stops anything lower.
 */
export const BOUNDED_POLAR_ANGLE = 2.65;

/**
 * Keeps a Manual camera at `position`, turning around `target`, inside `bounds`. The point it turns
 * around goes back into its disc and its heights, and the camera moves with it, so a pan stops at
 * the edge without turning the view. A camera under the ground rises along its orbit: it keeps its
 * distance and its bearing, so pushing against the ground never draws it closer. Returns true when
 * anything moved.
 */
export function keepInside(bounds: CameraBounds, target: Vec3Like, position: Vec3Like): boolean {
	const { center, focus, focusHeight, ground, clearance = GROUND_CLEARANCE } = bounds;
	let tx = target[0] as number;
	let ty = target[1] as number;
	let tz = target[2] as number;
	let px = position[0] as number;
	let py = position[1] as number;
	let pz = position[2] as number;
	let moved = false;
	const dx = tx - center[0];
	const dz = tz - center[1];
	const reach = Math.hypot(dx, dz);
	const pull = reach > focus ? focus / reach - 1 : 0;
	const lowest = Math.max(focusHeight[0], ground(tx + dx * pull, tz + dz * pull));
	const shift = [
		dx * pull,
		Math.max(lowest, Math.min(focusHeight[1], ty)) - ty,
		dz * pull,
	] as const;
	if (shift[0] !== 0 || shift[1] !== 0 || shift[2] !== 0) {
		tx += shift[0];
		ty += shift[1];
		tz += shift[2];
		px += shift[0];
		py += shift[1];
		pz += shift[2];
		moved = true;
	}
	let floor = ground(px, pz) + clearance;
	if (py < floor) {
		const ox = px - tx;
		const oz = pz - tz;
		const distance = Math.hypot(ox, py - ty, oz);
		const across = Math.hypot(ox, oz);
		const ux = across > 1e-6 ? ox / across : 1;
		const uz = across > 1e-6 ? oz / across : 0;
		// Lifting the camera along its orbit draws it in across the ground, where the ground may
		// stand higher, so the lift settles over a few steps.
		for (let step = 0; step < 3; step++) {
			const rise = Math.min(distance, Math.max(-distance, floor - ty));
			const out = Math.sqrt(Math.max(0, distance * distance - rise * rise));
			px = tx + ux * out;
			py = ty + rise;
			pz = tz + uz * out;
			const next = ground(px, pz) + clearance;
			if (next <= floor) break;
			floor = next;
		}
		moved = true;
	}
	if (moved) {
		target[0] = tx;
		target[1] = ty;
		target[2] = tz;
		position[0] = px;
		position[1] = py;
		position[2] = pz;
	}
	return moved;
}

/**
 * Keeps a Manual camera at `position`, turning around `target`, inside `bounds`, without lifting it
 * with its target: the camera stops at the ground under itself, where the owner wants a scroll to
 * reach the turf and the sea. The target stays inside its disc, and a horizontal pull moves the
 * camera across with it, so a pan stops at the edge without turning the view. The target keeps
 * above the ground where it stands, so a look at an object on a hill meets the hill's surface.
 * Returns true when anything moved.
 */
export function keepClear(bounds: CameraBounds, target: Vec3Like, position: Vec3Like): boolean {
	const { center, focus, focusHeight, ground, clearance = GROUND_CLEARANCE } = bounds;
	let moved = false;
	const dx = (target[0] as number) - center[0];
	const dz = (target[2] as number) - center[1];
	const reach = Math.hypot(dx, dz);
	const pull = reach > focus ? focus / reach - 1 : 0;
	if (pull !== 0) {
		target[0] = (target[0] as number) + dx * pull;
		target[2] = (target[2] as number) + dz * pull;
		position[0] = (position[0] as number) + dx * pull;
		position[2] = (position[2] as number) + dz * pull;
		moved = true;
	}
	const over = ground(target[0] as number, target[2] as number);
	const ty = Math.min(focusHeight[1], Math.max(focusHeight[0], over, target[1] as number));
	if (ty !== target[1]) {
		target[1] = ty;
		moved = true;
	}
	const floor = ground(position[0] as number, position[2] as number) + clearance;
	if ((position[1] as number) < floor) {
		position[1] = floor;
		moved = true;
	}
	return moved;
}

/** The cinematic camera of a showcase scene. */
export interface Cinematic {
	/** The mode now: `'auto'` follows the route, `'manual'` answers the user. */
	readonly mode: 'auto' | 'manual';
	/**
	 * The clock that the route runs on, in seconds. It stands at 0 under the page's loading overlay
	 * and runs in both modes after that. Move an object that the route follows by this clock.
	 */
	readonly clock: number;
	/** Reads the frame's keys and, in Auto, moves the camera along the route. Call once per frame. */
	update(dt: number): void;
	/** Sends the controls model again, for a button or key that the scene answered itself. */
	refresh(): void;
	/** Switches between the route and the user's camera, as the `c` key does. */
	toggle(): void;
	/** Sets the camera mode from the HUD: `Auto` follows the route, `Manual` hands it to the user. */
	select(id: string): void;
}

const smooth = (t: number) => t * t * (3 - 2 * t);
/** The power that the route's spline raises each shot's distance to: the centripetal form. */
const SPLINE_ALPHA = 0.5;
/** The shortest step between two knots, so two shots at one pose still have a tangent. */
const KNOT_FLOOR = 1e-3;

/**
 * One component of the centripetal Catmull-Rom spline through `v0` to `v3`, at the parameter `t`
 * between the knots `t1` and `t2`. The curve passes through `v1` at `t1` and `v2` at `t2`, and its
 * speed never falls to zero at a knot, so a route through the shots never stops at one.
 */
function catmullRom(
	v0: number,
	v1: number,
	v2: number,
	v3: number,
	t0: number,
	t1: number,
	t2: number,
	t3: number,
	t: number,
): number {
	const a1 = ((t1 - t) * v0 + (t - t0) * v1) / (t1 - t0);
	const a2 = ((t2 - t) * v1 + (t - t1) * v2) / (t2 - t1);
	const a3 = ((t3 - t) * v2 + (t - t2) * v3) / (t3 - t2);
	const b1 = ((t2 - t) * a1 + (t - t0) * a2) / (t2 - t0);
	const b2 = ((t3 - t) * a2 + (t - t1) * a3) / (t3 - t1);
	return ((t2 - t) * b1 + (t - t1) * b2) / (t2 - t1);
}
/** The even steps of a shot's table of distance along its stretch of the spline. */
const DISTANCE_STEPS = 512;
/** How many times its own average rate the slower of two stretches may reach at their join. */
const JOIN_SHARE = 1.5;
/** How much a meter that the camera's aim travels counts against a meter that the camera travels. */
const AIM_SHARE = 0.25;

/**
 * The distance that a shot travels along its stretch of the spline, at even steps of the spline's
 * parameter, from 0: the camera's own and a share of its aim's, so a shot that only turns still
 * travels. A shot that holds travels nothing.
 */
function stretchDistances(route: Omit<Route, 'distances' | 'ease'>, index: number, shot: Shot) {
	const table = new Float32Array(DISTANCE_STEPS + 1);
	if (shot.move === 'hold') return table;
	const { shots, steps, knots } = route;
	const count = shots.length;
	const [t1, t2] = [knots[index] as number, knots[index + 1] as number];
	const [first, second, third] = [
		shots[(index + count - 1) % count] as Shot,
		shots[(index + 1) % count] as Shot,
		shots[(index + 2) % count] as Shot,
	];
	const [t0, t3] = [
		t1 - (steps[(index + count - 1) % count] as number),
		t2 + (steps[(index + 1) % count] as number),
	];
	const sample = (u: number, c: number, pick: 'position' | 'target') =>
		catmullRom(
			first[pick][c] as number,
			shot[pick][c] as number,
			second[pick][c] as number,
			third[pick][c] as number,
			t0,
			t1,
			t2,
			t3,
			u,
		);
	for (let k = 1; k <= DISTANCE_STEPS; k++) {
		const [a, b] = [
			t1 + ((k - 1) / DISTANCE_STEPS) * (t2 - t1),
			t1 + (k / DISTANCE_STEPS) * (t2 - t1),
		];
		let moved = 0;
		let aimed = 0;
		for (let c = 0; c < 3; c++) {
			moved += (sample(b, c, 'position') - sample(a, c, 'position')) ** 2;
			aimed += (sample(b, c, 'target') - sample(a, c, 'target')) ** 2;
		}
		table[k] = (table[k - 1] as number) + Math.sqrt(moved) + AIM_SHARE * Math.sqrt(aimed);
	}
	return table;
}

/**
 * The share of a shot's distance traveled at the share `x` of its time, when it starts and ends at
 * `start` and `end` times its average rate: a quintic whose rate takes those values at its ends and
 * whose rate of change is zero there, so two shots meet with the same speed and no step in their
 * acceleration. The rate stays above zero for ends of up to twice the average.
 */
function eased(x: number, start: number, end: number): number {
	const [x2, x3, x4] = [x * x, x * x * x, x * x * x * x];
	// The rate of the ends' blend is `rise`'s, whose own integral is `held`.
	const rise = x3 * (10 - 15 * x + 6 * x2);
	const held = x4 * (2.5 - 3 * x + x2);
	return start * (x - held) + end * held + (1 - (start + end) / 2) * rise;
}

/** The share of a stretch's parameter at the share `traveled` of its distance. */
function parameterAt(table: Float32Array, traveled: number): number {
	const whole = table[DISTANCE_STEPS] as number;
	if (whole <= 0) return traveled;
	const wanted = traveled * whole;
	let low = 0;
	let high = DISTANCE_STEPS;
	while (high - low > 1) {
		const mid = (low + high) >> 1;
		if ((table[mid] as number) <= wanted) low = mid;
		else high = mid;
	}
	const [a, b] = [table[low] as number, table[high] as number];
	return (low + (b > a ? (wanted - a) / (b - a) : 0)) / DISTANCE_STEPS;
}

/** Seconds to glide from the user's camera onto the route, after a switch back to Auto. */
const GLIDE = 1.5;
/**
 * How many frames of the route one clearance query judges, and how many of them are given up, so
 * the stretch that a later frame travels always lies inside the stretch that was judged. A scene's
 * query costs far more than the step it guards, and a query over the next frames costs the same as
 * one over the next step, so the guard runs on about one frame in this many.
 */
const GUARD_FRAMES = 16;
const GUARD_SLACK = 2;
/** How long a double-click's focus takes to ease the camera there, in seconds. */
const FOCUS_SECONDS = 0.7;
/** How often, in seconds, the page's route slider follows the camera along the route in Auto. */
const ROUTE_SLIDER_EVERY = 0.15;
/** The route slider's step, in seconds of the route. */
const ROUTE_SLIDER_STEP = 0.1;

/** A time in the route as minutes and seconds, such as `2:06`. */
export function routeClock(seconds: number): string {
	const whole = Math.max(0, Math.floor(seconds));
	return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
/** The largest object a focus takes: the sky, the dome and the far cloud are no subject. */
const FOCUS_RADIUS_MAX = 60;
/** The most time between the presses of a double press, in seconds, and the most they may move. */
const DOUBLE_CLICK_SECONDS = 0.32;
const DOUBLE_CLICK_PIXELS = 8;
/** How far the wheel moves the camera, in meters a pixel of scroll, and the most in one frame. */
const WHEEL_MOVE = 0.02;
const WHEEL_STEP_MAX = 4;
/** How fast the right gamepad stick turns the Manual camera, in radians a second. */
const GAMEPAD_TURN_SPEED = 1.8;
/** A pinch, from a trackpad or two fingers on a screen, flies this many times the wheel's reach. */
const PINCH_BOOST = 10;
/** The least distance a zoom leaves between the camera and the point it turns around, in meters. */
const MIN_ZOOM_DISTANCE = 1;
/** The least change in two fingers' spread that counts as a pinch, in pixels. */
const PINCH_DEADZONE = 1;
/** How finely the nearest point of the route is searched, in samples around the loop. */
const SAMPLES = 240;
/** How much the look-at target counts against the camera's position, in the search. */
const TARGET_WEIGHT = 0.6;

/**
 * Flies a small demo's camera along the route that the page address gives. The result poses the
 * camera at a scene time in seconds. It is undefined without a route, and the demo then keeps its
 * own camera.
 */
export function addressFlight(
	params: URLSearchParams,
): ((seconds: number, camera: PerspectiveCamera) => void) | undefined {
	const shots = routeShots(params, []);
	if (shots.length === 0) return undefined;
	const route = routeTimeline(shots);
	const pose = new Float32Array(6);
	return (seconds, camera) => {
		routePosition(route, seconds, pose);
		const [x, y, z, tx, ty, tz] = pose as unknown as [
			number,
			number,
			number,
			number,
			number,
			number,
		];
		camera.setPosition(x, y, z);
		camera.lookAt(tx, ty, tz);
	};
}

/**
 * Makes a cinematic camera. The scene gives the shots of its route and the point its lens focuses
 * on. In Manual the user turns, zooms and pans the camera around the point the shot was looking at,
 * with the engine's orbit controls, and the keys pan it too.
 */
export function createCinematic(
	ctx: SketchContext,
	camera: PerspectiveCamera,
	options: CinematicOptions,
): Cinematic {
	const { input, time, page } = ctx;
	const { shots, keys = [], driver } = options;
	/** How far a pixel of scroll flies, and the most one frame may fly, at the scene's speed. */
	const wheelSpeed = options.wheelSpeed ?? 1;
	const wheelMove = WHEEL_MOVE * wheelSpeed;
	const wheelStepMax = WHEEL_STEP_MAX * wheelSpeed;
	keyTable(keys, driver?.keys);
	const driving = new Set(driver?.keys.map((key) => key.code));
	/** Whether one of the driver's keys is down. Any other key reads as up. */
	const driverKey = (code: string): boolean => driving.has(code) && input.isDown(code);
	const route = routeTimeline(shots);
	const { starts, total } = route;
	// The pose of the route at a phase: camera position, then the point it looks at.
	const sample = new Float32Array(6);
	const pose = new Float32Array(6);
	const from = new Float32Array(6);
	/** The time at which a glide started, so the glide can follow the route as it runs. */
	let glideStart = 0;
	let mode: 'auto' | 'manual' = 'auto';
	/** The shift that keeps the route's phase, from its start and after a glide has landed on it. */
	let phaseShift = options.start ?? 0;
	/** True holds the Auto camera on one route pose, with no route step and no clearance guard. */
	const holdRoute = options.holdRoute === true;
	/** The route phase of that held pose. */
	const heldPhase = options.start ?? 0;
	/** How far the glide has gone, from 0 to 1; 1 means the route drives the camera. */
	let glide = 1;
	/** The phase that a glide resumes from. */
	let glideFrom = 0;
	/** How long the glide lasts, in seconds. */
	let glideSeconds = GLIDE;
	let announced = false;
	/** When the controls model last went to the page, so the route slider follows at its own pace. */
	let postedAt = Number.NEGATIVE_INFINITY;
	/** The route's length rounded to the slider's step, and its start and end labels. */
	const sliderEnd = Math.round(total / ROUTE_SLIDER_STEP) * ROUTE_SLIDER_STEP;
	const sliderMarks = [
		{ at: 0, label: routeClock(0) },
		{ at: sliderEnd, label: routeClock(sliderEnd) },
	];
	/**
	 * True while the page's loading overlay covers the scene. The route stands still under it, so
	 * the scene settles at the view that the overlay opens on. A page without an overlay never says
	 * that it covers the scene.
	 */
	let covered = (ctx.data as CoveredData | undefined)?.covered === true;
	/** The scene's time at which the overlay opened, in seconds. */
	let openedAt = 0;
	/** The clock that the route runs on, in seconds. */
	const clock = (): number => (covered ? 0 : time.now - openedAt);
	page.onMessage((type) => {
		if (type !== OPENED_MESSAGE || !covered) return;
		covered = false;
		openedAt = time.now;
	});
	/** Where the camera is in the route now, in seconds from its start, within one loop. */
	const routeNow = (): number => {
		if (holdRoute) return ((heldPhase % total) + total) % total || 0;
		const at = glide < 1 ? glideFrom + (clock() - glideStart) : clock() + phaseShift;
		return ((at % total) + total) % total || 0;
	};
	/**
	 * Moves the camera to `seconds` into the route at once, and the route plays on from there. A
	 * glide back onto the route ends, and the guard against passing through objects starts afresh
	 * from the new place.
	 */
	const seek = (seconds: number): void => {
		phaseShift = Math.min(Math.max(seconds, 0), total) - clock();
		glide = 1;
		primed = false;
		certifiedUntil = Number.NEGATIVE_INFINITY;
		routePose(clock() + phaseShift, pose);
		apply(pose);
	};

	// The manual camera: the engine's orbit controls. A left drag or one finger turns the camera
	// around its target, the wheel or a pinch zooms, and a right drag or two fingers pan. The keys
	// pan as well.
	const held = vec3.create();
	/** The Manual camera's position as its bounds keep it. */
	const inside = vec3.create();
	const heldRotation = quat.create();
	camera.getPosition(held);
	camera.getRotation(heldRotation);
	const { bounds } = options;
	const controls = createOrbitControls(ctx, camera, {
		// The Orbit preset: left turns, the middle zooms and the right pans; one finger turns and
		// two fingers dolly and pan. A scene's bounds keep the camera inside its edge and above its
		// ground; without them the limits are wide.
		enableDamping: true,
		screenSpacePanning: false,
		// The wheel and a pinch are not a dolly toward the point the camera turns around: the frame
		// moves the camera along the way it faces instead, which reads as flying, not as zooming.
		enableZoom: false,
		minDistance: 0.5,
		maxDistance: bounds ? bounds.distance : Number.POSITIVE_INFINITY,
		minPolarAngle: 0.05,
		maxPolarAngle: bounds ? BOUNDED_POLAR_ANGLE : 3,
	});
	controls.enabled = false;
	// The controls turn the camera toward their target as they start: put it back where the route
	// left it.
	camera.setPosition(held[0] as number, held[1] as number, held[2] as number);
	camera.setRotation(
		heldRotation[0] as number,
		heldRotation[1] as number,
		heldRotation[2] as number,
		heldRotation[3] as number,
	);

	// The clearance guard of the Auto route: the camera never passes through the scene's solid
	// geometry there. The Manual camera is free and may pass through anything, so this runs only for
	// the route. A scene marks what fills the air with `markEffect`, so a snowflake is not a wall,
	// and an object whose inside shows with `markInterior`.
	const clearance = createClearance(ctx);
	const previousCamera = vec3.create();
	const allowed = vec3.create();
	let primed = false;

	/** Stops the Auto camera short of a surface, so it slides along it instead of passing through. */
	const guardRoute = (): void => {
		camera.getPosition(allowed);
		if (!primed) {
			vec3.set(previousCamera, allowed[0] as number, allowed[1] as number, allowed[2] as number);
			primed = true;
		}
		if (clearance.move(previousCamera, allowed, allowed))
			camera.setPosition(allowed[0] as number, allowed[1] as number, allowed[2] as number);
		camera.getPosition(previousCamera);
	};

	/** Writes the route's pose at a phase into `out`. */
	const routePose = (phase: number, out: Float32Array): void => routePosition(route, phase, out);

	/** The shot that a phase falls in. */
	const shotAt = (phase: number): Shot => {
		const a = ((phase % total) + total) % total || 0;
		let index = 0;
		for (let k = 0; k < shots.length; k++) if (a >= (starts[k] as number)) index = k;
		return shots[index] as Shot;
	};

	/**
	 * The route time up to which the path ahead is known to keep clear of every surface, so the
	 * frames before it need no cast of their own. A scene's query of its geometry costs far more
	 * than the step it guards, and one query can judge a whole stretch of the route: the camera
	 * follows the route between the two poses that the stretch was judged over.
	 */
	let certifiedUntil = Number.NEGATIVE_INFINITY;
	const fanPose = new Float32Array(6);
	const fanFrom = vec3.create();
	const fanTo = vec3.create();
	/** Judges the stretch of the route ahead, and answers whether it keeps clear. */
	const certifyAhead = (phase: number, dt: number): boolean => {
		for (let k = 1; k <= GUARD_FRAMES; k++)
			// A shot that reveals an inside is never guarded, so no stretch may cross one.
			if (shotAt(phase + k * dt).through) return false;
		// The stretch starts where the camera stood after the last frame, which is the step that
		// the guard tests: a pose already clamped may lie past a surface that this frame crossed.
		if (!primed) {
			camera.getPosition(previousCamera);
			primed = true;
		}
		vec3.set(
			fanFrom,
			previousCamera[0] as number,
			previousCamera[1] as number,
			previousCamera[2] as number,
		);
		for (let k = 1; k <= GUARD_FRAMES; k++) {
			routePose(phase + k * dt, fanPose);
			fanTo[0] = fanPose[0] as number;
			fanTo[1] = fanPose[1] as number;
			fanTo[2] = fanPose[2] as number;
			if (!clearance.clear(fanFrom, fanTo)) return false;
			fanFrom[0] = fanTo[0] as number;
			fanFrom[1] = fanTo[1] as number;
			fanFrom[2] = fanTo[2] as number;
		}
		return true;
	};

	// The controls orbit the route's opening look-at until a takeover gives them their own target,
	// so their first update never turns the camera around the origin. The camera also takes the
	// opening pose now, so a frame drawn before the route's first step shows the opening view and
	// never the pose the camera was created at.
	routePose(0, sample);
	controls.target[0] = sample[3] as number;
	controls.target[1] = sample[4] as number;
	controls.target[2] = sample[5] as number;
	camera.setPosition(sample[0] as number, sample[1] as number, sample[2] as number);
	camera.lookAt(sample[3] as number, sample[4] as number, sample[5] as number);
	options.target[0] = sample[3] as number;
	options.target[1] = sample[4] as number;
	options.target[2] = sample[5] as number;

	/** The phase of the route whose pose is nearest to `at`, weighing the position and the target. */
	const nearestPhase = (at: Float32Array): number => {
		let best = 0;
		let bestCost = Infinity;
		for (let k = 0; k < SAMPLES; k++) {
			const phase = (k / SAMPLES) * total;
			routePose(phase, sample);
			let cost = 0;
			for (let c = 0; c < 3; c++) {
				cost += ((sample[c] as number) - (at[c] as number)) ** 2;
				cost += TARGET_WEIGHT * ((sample[3 + c] as number) - (at[3 + c] as number)) ** 2;
			}
			if (cost < bestCost) {
				bestCost = cost;
				best = phase;
			}
		}
		return best;
	};

	/** Moves the camera to a pose, and points the lens at what it looks at. */
	const apply = (p: Float32Array): void => {
		const px = p[0] as number;
		const py = p[1] as number;
		const pz = p[2] as number;
		const tx = p[3] as number;
		const ty = p[4] as number;
		const tz = p[5] as number;
		camera.setPosition(px, py, pz);
		camera.lookAt(tx, ty, tz);
		options.target[0] = tx;
		options.target[1] = ty;
		options.target[2] = tz;
	};

	/** Sends the whole controls model to the page, with the camera group first. */
	const postControls = (): void => {
		if (options.hud === false) return;
		const cameraGroup = radioGroup(
			'camera',
			'Camera',
			CAMERA_OPTIONS,
			mode === 'manual' ? 'Manual' : 'Auto',
		);
		// In Auto a slider shows where the camera is in its route, and a drag moves it there.
		if (mode === 'auto' && total > 0) {
			const now = routeNow();
			cameraGroup.slider = {
				min: 0,
				max: sliderEnd,
				step: ROUTE_SLIDER_STEP,
				value: Math.round(now / ROUTE_SLIDER_STEP) * ROUTE_SLIDER_STEP,
				live: true,
				marks: sliderMarks,
				tip: 'Drag to move the camera to any point of its route. It flies on from there.',
				readout: routeClock(now),
			};
		}
		const groups: HudGroup[] = [cameraGroup, ...(options.groups?.() ?? [])];
		postedAt = time.now;
		page.post('hud', { groups, visible: true });
		options.onControls?.(groups);
	};

	// A double press on an object focuses the camera on it: the camera eases there over a moment,
	// keeping the way it already looks at the object, and what it hit stands at the middle.
	let focus: {
		readonly fromPosition: readonly [number, number, number];
		readonly fromTarget: readonly [number, number, number];
		readonly position: readonly [number, number, number];
		readonly target: readonly [number, number, number];
		t: number;
	} | null = null;
	let lastClick = { at: Number.NEGATIVE_INFINITY, x: 0, y: 0 };
	/** The distance between two fingers last frame, so a pinch is the change of it. */
	let lastSpread = 0;

	/** What a pick's object gives the focus: where it stands, how far it reaches and its middle. */
	interface Focusable {
		getWorldPosition?(out: number[]): void;
		getRotation?(out: number[]): void;
		mesh?: { radius?: number; readonly center?: readonly [number, number, number] };
		meshes?: readonly { radius?: number; readonly center?: readonly [number, number, number] }[];
		positions?: Float32Array;
		rotations?: Float32Array;
	}
	/** Turns `v` by the unit quaternion `q`, whose parts are x, y, z and w. */
	const turned = (
		q: readonly number[],
		v: readonly [number, number, number],
	): [number, number, number] => {
		const [x, y, z, w] = [q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 1];
		const tx = 2 * (y * v[2] - z * v[1]);
		const ty = 2 * (z * v[0] - x * v[2]);
		const tz = 2 * (x * v[1] - y * v[0]);
		return [
			v[0] + w * tx + (y * tz - z * ty),
			v[1] + w * ty + (z * tx - x * tz),
			v[2] + w * tz + (x * ty - y * tx),
		];
	};
	const spin = [0, 0, 0, 1];
	/** Starts a focus on what the canvas shows under a point, or nothing on a miss. */
	const focusOn = (x: number, y: number): void => {
		void ctx.scene.pick(x, y).then((hit) => {
			if (!hit) return;
			const picked = hit.object as unknown as Focusable;
			const centre: [number, number, number] = [0, 0, 0];
			let radius = 2;
			// The flight aims at the object's middle, not its origin: a house's or a tower's origin
			// stands at its foot, and a point at the foot sits in the hill the scene's bounds hold it
			// above. The mesh's own bounding centre is turned by the object's rotation into the world.
			let local: readonly [number, number, number] = [0, 0, 0];
			if (typeof picked.getWorldPosition === 'function') {
				picked.getWorldPosition(centre);
				radius = picked.mesh?.radius ?? radius;
				local = picked.mesh?.center ?? local;
				picked.getRotation?.(spin);
			} else if (picked.positions !== undefined) {
				const row = Math.max(0, hit.instance) * 3;
				for (let c = 0; c < 3; c++) centre[c] = picked.positions[row + c] ?? 0;
				radius = picked.meshes?.[0]?.radius ?? radius;
				local = picked.meshes?.[0]?.center ?? local;
				const turn = (hit.instance ?? 0) * 4;
				for (let c = 0; c < 4; c++) spin[c] = picked.rotations?.[turn + c] ?? (c === 3 ? 1 : 0);
			} else return;
			const middle = turned(spin, local);
			centre[0] += middle[0];
			centre[1] += middle[1];
			centre[2] += middle[2];
			// The sky, the dome and the far cloud reach too far to be a subject, so a miss on them
			// changes nothing.
			if (!(radius > 0) || radius > FOCUS_RADIUS_MAX) return;
			camera.getPosition(from);
			const away = Math.hypot(
				(from[0] as number) - centre[0],
				(from[1] as number) - centre[1],
				(from[2] as number) - centre[2],
			);
			if (away < 1e-3) return;
			// Focusing takes the camera from the route, as any takeover does.
			if (mode === 'auto') toggleMode();
			// The camera stays where it is and the object becomes the point it turns around: the view
			// turns to it in place, and the wheel or a pinch then flies the camera to it.
			const aimed = [centre[0], centre[1], centre[2]] as [number, number, number];
			if (bounds) keepClear(bounds, aimed, [from[0], from[1], from[2]] as [number, number, number]);
			focus = {
				fromPosition: [from[0] as number, from[1] as number, from[2] as number],
				fromTarget: [options.target[0], options.target[1], options.target[2]],
				position: [from[0] as number, from[1] as number, from[2] as number],
				target: aimed,
				t: 0,
			};
			controls.stop();
			controls.enabled = false;
		});
	};

	/** Switches the camera between the route and the user, as the `c` key and the button do. */
	const toggleMode = (): void => {
		if (mode === 'auto') {
			// The route's motion stops at once, and the user takes the camera exactly where it is:
			// never a snap to a shot. A takeover during the glide back onto the route keeps the
			// mid-glide pose, so the camera never jumps either. The controls take their target from
			// what the shot was looking at, so the camera holds still until the user moves it.
			if (glide < 1) {
				camera.getPosition(pose);
				pose[3] = options.target[0];
				pose[4] = options.target[1];
				pose[5] = options.target[2];
			} else {
				routePose(clock() + phaseShift, pose);
				apply(pose);
			}
			// A fling that damping still carries is dropped, so the camera is still from the first
			// frame of the switch.
			controls.stop();
			controls.target[0] = pose[3] as number;
			controls.target[1] = pose[4] as number;
			controls.target[2] = pose[5] as number;
			mode = 'manual';
			glide = 1;
			certifiedUntil = Number.NEGATIVE_INFINITY;
			// A scene that the user drives moves the camera itself, so the orbit controls stay off.
			if (driver) driver.take();
			else controls.enabled = true;
		} else glidesToRoute(nearestPhase(from));
		postControls();
	};

	/**
	 * Hands the camera back to the route and eases it there from the pose it holds: the nearest
	 * point by default, or `at`, the phase of a shot such as the route's opening. The motion the
	 * controls still carry is dropped, so no fling resumes when the user takes over again.
	 */
	const glidesToRoute = (at: number): void => {
		mode = 'auto';
		controls.stop();
		controls.enabled = false;
		primed = false;
		camera.getPosition(from);
		from[3] = options.target[0];
		from[4] = options.target[1];
		from[5] = options.target[2];
		glideFrom = at;
		// A glide from far off takes as long as the scene's glide speed needs.
		routePose(glideFrom, sample);
		const away = Math.hypot(
			(sample[0] as number) - (from[0] as number),
			(sample[1] as number) - (from[1] as number),
			(sample[2] as number) - (from[2] as number),
		);
		glideSeconds = options.glideSpeed ? Math.max(GLIDE, away / options.glideSpeed) : GLIDE;
		// The glide measures the route from the moment it starts, so it lands on the moving route
		// and takes its speed, rather than setting off from a standstill.
		glideStart = clock();
		glide = 0;
		certifiedUntil = Number.NEGATIVE_INFINITY;
		postControls();
	};

	// Send the model once, so the HUD shows before the first change.
	postControls();

	return {
		get mode() {
			return mode;
		},
		get clock() {
			return clock();
		},
		refresh() {
			postControls();
		},
		toggle() {
			toggleMode();
		},
		select(id) {
			// The route slider posts a time in the route, which moves the camera there in Auto.
			const seconds = id.trim() === '' ? Number.NaN : Number(id);
			if (Number.isFinite(seconds)) {
				if (mode === 'auto') seek(seconds);
				return;
			}
			// Reset brings the camera back to the route's opening shot from wherever it is.
			if (id === 'Reset') {
				glidesToRoute(0);
				return;
			}
			const wanted = id === 'Manual' ? 'manual' : 'auto';
			if (wanted !== mode) toggleMode();
		},
		update(dt) {
			// Send the model again on the first frame, since the page binds its listener after the
			// sketch's setup runs.
			if (!announced) {
				announced = true;
				postControls();
			} else if (mode === 'auto' && time.now - postedAt >= ROUTE_SLIDER_EVERY) postControls();
			if (input.wasPressed(KEY.mode)) toggleMode();
			for (const key of keys) if (input.wasPressed(key.code)) key.press();
			// A double press on the canvas focuses the camera on what it hit.
			if (options.focus !== false && input.wasPressed('Mouse0')) {
				const { x, y } = input.pointer;
				const quick =
					time.now - lastClick.at < DOUBLE_CLICK_SECONDS &&
					Math.hypot(x - lastClick.x, y - lastClick.y) < DOUBLE_CLICK_PIXELS;
				if (quick) focusOn(x, y);
				lastClick = { at: time.now, x, y };
			}
			if (focus) {
				// The focus eases the camera to the object and hands it back to the user afterwards.
				focus.t = Math.min(1, focus.t + dt / FOCUS_SECONDS);
				const b = smooth(focus.t);
				const fromP = focus.fromPosition;
				const toP = focus.position;
				const fromT = focus.fromTarget;
				const toT = focus.target;
				camera.setPosition(
					(fromP[0] as number) + ((toP[0] as number) - (fromP[0] as number)) * b,
					(fromP[1] as number) + ((toP[1] as number) - (fromP[1] as number)) * b,
					(fromP[2] as number) + ((toP[2] as number) - (fromP[2] as number)) * b,
				);
				const tx = (fromT[0] as number) + ((toT[0] as number) - (fromT[0] as number)) * b;
				const ty = (fromT[1] as number) + ((toT[1] as number) - (fromT[1] as number)) * b;
				const tz = (fromT[2] as number) + ((toT[2] as number) - (fromT[2] as number)) * b;
				camera.lookAt(tx, ty, tz);
				options.target[0] = tx;
				options.target[1] = ty;
				options.target[2] = tz;
				if (focus.t >= 1) {
					controls.target[0] = toT[0] as number;
					controls.target[1] = toT[1] as number;
					controls.target[2] = toT[2] as number;
					focus = null;
					if (!driver) controls.enabled = true;
				}
				return;
			}
			if (mode === 'manual' && driver) {
				driver.update(dt, driverKey);
				return;
			}
			if (mode === 'manual') {
				// The keys pan: W and S see forward and back, A and D move across, R and F rise and
				// fall. The controls take screen pixels, so the frame's step scales the speed.
				const step = (options.speed ?? 420) * dt;
				const riseStep = (options.riseSpeed ?? (options.speed ?? 420) / 60) * dt;
				let across = 0;
				let along = 0;
				if (input.isDown(KEY.left)) across += step;
				if (input.isDown(KEY.right)) across -= step;
				if (input.isDown(KEY.forward)) along += step;
				if (input.isDown(KEY.back)) along -= step;
				const pad = (name: string): number =>
					typeof input.value === 'function' ? input.value(name) : 0;
				// The left stick pans like the keys, and the right stick turns the view.
				across += (pad('GamepadLeftStickLeft') - pad('GamepadLeftStickRight')) * step;
				along += (pad('GamepadLeftStickUp') - pad('GamepadLeftStickDown')) * step;
				if (across !== 0 || along !== 0) controls.pan(across, along);
				const turn = pad('GamepadRightStickRight') - pad('GamepadRightStickLeft');
				const tilt = pad('GamepadRightStickUp') - pad('GamepadRightStickDown');
				if (turn !== 0) controls.rotateLeft(-turn * GAMEPAD_TURN_SPEED * dt);
				if (tilt !== 0) controls.rotateUp(tilt * GAMEPAD_TURN_SPEED * dt);
				let rise = 0;
				if (input.isDown(KEY.rise)) rise += riseStep;
				if (input.isDown(KEY.fall)) rise -= riseStep;
				if (rise !== 0) {
					controls.target[1] = (controls.target[1] as number) + rise;
					camera.getPosition(from);
					camera.setPosition(from[0] as number, (from[1] as number) + rise, from[2] as number);
				}
				controls.update(dt);
				// The wheel and a pinch zoom: the camera moves along the line to the point it turns
				// around, which stays where it is, so a zoom in and back out returns to the same
				// frame. A trackpad folds its pinch into the wheel, and two fingers spreading on a
				// screen is a pinch too, so both move the camera farther than the same scroll alone.
				let spread = 0;
				if (input.touches.length === 2) {
					const [first, second] = input.touches;
					spread = Math.hypot(
						(second?.x ?? 0) - (first?.x ?? 0),
						(second?.y ?? 0) - (first?.y ?? 0),
					);
				}
				const opening = spread > 0 && lastSpread > 0 ? spread - lastSpread : 0;
				lastSpread = spread;
				const pinch =
					-input.pointer.pinch * (PINCH_BOOST - 1) * wheelMove +
					(Math.abs(opening) > PINCH_DEADZONE ? opening * wheelMove * PINCH_BOOST : 0);
				const flight = -input.pointer.wheel * wheelMove + pinch;
				if (flight !== 0) {
					camera.getPosition(from);
					const forward = [
						(controls.target[0] as number) - (from[0] as number),
						(controls.target[1] as number) - (from[1] as number),
						(controls.target[2] as number) - (from[2] as number),
					];
					const length = Math.hypot(
						forward[0] as number,
						forward[1] as number,
						forward[2] as number,
					);
					if (length > 1e-6) {
						// The step stops short of the point, so a zoom in never passes through it, and
						// short of the farthest the camera may stand from it.
						const room = Math.max(0, length - MIN_ZOOM_DISTANCE);
						const out = bounds ? Math.max(0, bounds.distance - length) : wheelStepMax;
						const move = Math.max(
							Math.max(-wheelStepMax, -out),
							Math.min(wheelStepMax, flight, room),
						);
						const keptX = from[0] as number;
						const keptY = from[1] as number;
						const keptZ = from[2] as number;
						// A forward flight stops at the ground: a step that would take the camera under
						// the ground's clearance is not taken. The point the camera turns around may ride
						// the ground or a hill, and that never stops the flight.
						const clear = (): boolean =>
							!bounds ||
							(from[1] as number) >=
								bounds.ground(from[0] as number, from[2] as number) +
									(bounds.clearance ?? GROUND_CLEARANCE) -
									0.01;
						// Only the camera moves: the point it turns around stays put, so the zoom in
						// and out returns to the same view.
						for (let c = 0; c < 3; c++)
							from[c] = (from[c] as number) + ((forward[c] as number) / length) * move;
						if (!clear()) {
							from[0] = keptX;
							from[1] = keptY;
							from[2] = keptZ;
						}
						camera.setPosition(from[0] as number, from[1] as number, from[2] as number);
					}
				}
				if (bounds) {
					camera.getPosition(inside);
					if (keepInside(bounds, controls.target, inside)) {
						camera.setPosition(inside[0] as number, inside[1] as number, inside[2] as number);
						camera.lookAt(controls.target[0], controls.target[1], controls.target[2]);
					}
				}
				// The lens focuses on the point that the camera turns around.
				options.target[0] = controls.target[0] as number;
				options.target[1] = controls.target[1] as number;
				options.target[2] = controls.target[2] as number;
				return;
			}
			if (holdRoute) {
				routePose(heldPhase, pose);
				apply(pose);
				return;
			}
			if (glide < 1) {
				// Ease from the user's pose onto the route, which carries on while the glide runs: the
				// blend reaches the route's own pose at the route's own speed.
				glide = Math.min(1, glide + dt / glideSeconds);
				const b = smooth(glide);
				routePose(glideFrom + (clock() - glideStart), sample);
				for (let c = 0; c < 6; c++)
					pose[c] = (from[c] as number) + ((sample[c] as number) - (from[c] as number)) * b;
				if (glide >= 1) phaseShift = glideFrom - glideStart;
			} else {
				routePose(clock() + phaseShift, pose);
			}
			apply(pose);
			// The route never passes through an object, unless its shot asks to reveal an inside.
			// A stretch that one query judged clear needs no cast of its own: the camera holds the
			// route's pose, which the stretch was judged over, until the certificate runs out.
			const at = glide < 1 ? glideFrom : clock() + phaseShift;
			if (shotAt(at).through) return;
			if (glide >= 1) {
				if (at >= certifiedUntil) {
					const clearAhead = certifyAhead(at, dt);
					certifiedUntil = clearAhead
						? at + (GUARD_FRAMES - GUARD_SLACK) * dt
						: Number.NEGATIVE_INFINITY;
					if (!clearAhead) {
						guardRoute();
						return;
					}
				}
				camera.getPosition(previousCamera);
				return;
			}
			// A blended glide pose is not the route's own, so it is guarded as it moves.
			guardRoute();
		},
	};
}
