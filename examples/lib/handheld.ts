// The sway of a camera that a person holds: a slow drift of the point that the camera looks at, by a
// fraction of a degree, with a slight tremble over it. The camera itself keeps its place, so a route
// that is known to pass clear of every surface still does. The sway is a function of its clock
// alone, so it holds no state and a clock that stands still holds the view.

/**
 * The waves of each axis: the size in radians, the turns a second and the start of each. The rates
 * meet again only after hours, so the sway never reads as a loop.
 */
const ACROSS = [
	[0.0019, 0.1307, 0.4],
	[0.0011, 0.2893, 2.1],
	[0.00025, 0.8311, 4.4],
] as const;
const UP = [
	[0.0013, 0.1709, 3.2],
	[0.0008, 0.3697, 0.9],
	[0.0002, 1.0103, 5.6],
] as const;
/** The seconds over which the sway grows from nothing, so the opening view is the route's own. */
const RISE = 4;
/**
 * Half the height that a normal lens sees, over the distance: that of 50 mm on a full-frame sensor.
 * It is the narrowest view that takes the whole sway.
 */
const NORMAL_LENS = 0.24;

/** The sum of an axis's waves at `seconds`, in radians. */
function wave(waves: typeof ACROSS | typeof UP, seconds: number): number {
	let sum = 0;
	for (const [size, rate, start] of waves)
		sum += size * Math.sin(2 * Math.PI * rate * seconds + start);
	return sum;
}

/**
 * Sways the view of `pose`, a camera's position and then the point it looks at, for a clock of
 * `seconds`, by a share of the whole sway from 0 to 1. The point moves across and up as the camera
 * sees it, by the same angle at any distance, and the horizon stays level. A lens longer than a
 * normal one, by its vertical field of view of `fov` degrees, turns less, so the picture moves no
 * further on the screen.
 */
export function sway(pose: Float32Array, seconds: number, fov: number, amount = 1): void {
	const risen = Math.min(1, Math.max(0, seconds / RISE));
	const lens = Math.min(1, Math.tan((fov * Math.PI) / 360) / NORMAL_LENS);
	const share = risen * risen * (3 - 2 * risen) * lens * amount;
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
