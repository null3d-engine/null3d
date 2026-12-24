// The sway of a camera that a person holds: a slow drift of the point that the camera looks at, by a
// fraction of a degree, with a slight tremble over it. The camera itself keeps its place, so a route
// that is known to pass clear of every surface still does. The sway is a function of its clock
// alone, so it holds no state and a clock that stands still holds the view.

/**
 * The waves of each axis: the size in radians, the turns a second and the start of each. No two
 * rates share a common beat within a tour, so the sway never reads as a loop.
 */
const ACROSS = [
	[0.0019, 0.13, 0.4],
	[0.0011, 0.29, 2.1],
	[0.00025, 0.83, 4.4],
] as const;
const UP = [
	[0.0013, 0.17, 3.2],
	[0.0008, 0.37, 0.9],
	[0.0002, 1.01, 5.6],
] as const;
/** The seconds over which the sway grows from nothing, so the opening view is the route's own. */
const RISE = 4;

/** The sum of an axis's waves at `seconds`, in radians. */
function wave(waves: typeof ACROSS | typeof UP, seconds: number): number {
	let sum = 0;
	for (const [size, rate, start] of waves)
		sum += size * Math.sin(2 * Math.PI * rate * seconds + start);
	return sum;
}

/**
 * Sways the view of `pose`, a camera's position and then the point it looks at, for a clock of
 * `seconds`. The point moves across and up as the camera sees it, by the same angle at any distance,
 * and the horizon stays level.
 */
export function sway(pose: Float32Array, seconds: number): void {
	const risen = Math.min(1, Math.max(0, seconds / RISE));
	const share = risen * risen * (3 - 2 * risen);
	if (share === 0) return;
	const dx = (pose[3] as number) - (pose[0] as number);
	const dy = (pose[4] as number) - (pose[1] as number);
	const dz = (pose[5] as number) - (pose[2] as number);
	const flat = Math.hypot(dx, dz);
	// A camera that looks straight up or down has no side of its own.
	if (flat < 1e-6) return;
	const distance = Math.hypot(flat, dy);
	const across = share * wave(ACROSS, seconds) * distance;
	const up = share * wave(UP, seconds) * distance;
	// The view's right is level, and its up leans back from the way it looks.
	const lean = (up * dy) / (distance * flat);
	pose[3] = (pose[3] as number) - (dz / flat) * across - dx * lean;
	pose[4] = (pose[4] as number) + (flat / distance) * up;
	pose[5] = (pose[5] as number) + (dx / flat) * across - dz * lean;
}
