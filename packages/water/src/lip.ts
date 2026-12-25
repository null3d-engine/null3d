// The line of a river's lip: how far its edge stands out at each place across the water. The river's
// mesh ends on this line and the fall's mesh turns down on it. Both put a vertex at every point of the
// line, so the two edges stay one line between their vertices as well.
import type { WaterPoint } from './shape';

/**
 * One point of a lip's line: how far across the water it lies, to the right of the way the water
 * runs from the lip's middle, and how far the lip stands out there past its straight line. Both are
 * in meters, and a notch in the rock stands out by less than 0.
 *
 * @category api/water
 */
export type LipPoint = readonly [across: number, out: number];

/**
 * A lip where a river ends and a fall starts. Give the same object to the river's `lips` and to
 * `createWaterfall`, so the river ends where the fall begins.
 *
 * @category api/water
 */
export interface WaterLip {
	/** The middle of the lip, where the river's surface ends and the water falls, as [x, z] in meters. */
	readonly lip: WaterPoint;
	/** The way the water runs over the lip, as [x, z]. Its length does not matter. */
	readonly direction: WaterPoint;
	/**
	 * The lip's line, as points in order across the water, joined by straight lines. The first and the
	 * last value hold on past the ends. The lip is one straight line by default.
	 */
	readonly lipForm?: readonly LipPoint[];
}

/** An error of the water add-on's own. */
function error(message: string): Error {
	const error = new Error(`@null3d/water: ${message}`);
	error.name = 'WaterError';
	return error;
}

/** Checks a lip's line: finite numbers, in order across the water. */
export function checkLipForm(form: readonly LipPoint[] = []): void {
	form.forEach(([across, out], k) => {
		if (!Number.isFinite(across) || !Number.isFinite(out))
			throw error("a lipForm's points must be finite numbers");
		if (k > 0 && across <= (form[k - 1] as LipPoint)[0])
			throw error("a lipForm's points must lie in order across the water");
	});
}

/** How far the lip stands out at a place across it, in meters. */
export function lipOut(form: readonly LipPoint[] | undefined, across: number): number {
	const last = form?.[form.length - 1];
	if (!form || !last) return 0;
	if (across >= last[0]) return last[1];
	let before = form[0] as LipPoint;
	for (const point of form) {
		if (across < point[0]) {
			if (point === before) return point[1];
			const share = (across - before[0]) / (point[0] - before[0]);
			return before[1] + (point[1] - before[1]) * share;
		}
		before = point;
	}
	return last[1];
}
