// The shape of the creek's water: one sheet that follows the creek from lip to lip.
import { math } from '@null3d/engine';
import type { WaterShape } from '@null3d/water';
import {
	FALL,
	LIPS,
	POOL,
	streamCurrent,
	streamCurrentInto,
	streamDepth,
	streamHalf,
	streamSlope,
	streamZ,
} from './land';
import { waterLip } from './lip';

const { smoothstep } = math;

/** The rows across the water's sheet. */
const WATER_ROWS = 56;
/** How far the water's sheet reaches past the creek's edge, in half widths: to where the bed rises out. */
const WATER_REACH = 1.36;
/**
 * How far the sheet reaches at each lip, in half widths: as far as the fall, so no edge of the sheet
 * runs on past it over the rim.
 */
const WATER_AT_LIP = FALL.width;
/**
 * How far the sheet's north side draws in at the east lip, in half widths, so its corner ends inside
 * the boulder there and does not stand out of the cliff's face beyond.
 */
const LIP_TUCK = 0.13;
/** The length of the sheet's step before each lip, in meters: longer than the lip's deepest notch. */
const LIP_STEP = 0.4;
/** The water's depth under its middle line, in meters: the mean bed that the creek cuts. */
const STREAM_DEPTH = 0.62;

/**
 * The water's sheet, in columns from lip to lip, even but for the one before each lip. Its columns are
 * its own, and each end lies on the uneven line that the water leaves the lip on.
 */
export function creekSheet(columns: number): WaterShape {
	const [first, last] = [LIPS.west + LIP_STEP, LIPS.east - LIP_STEP];
	const inner = Array.from(
		{ length: columns - 1 },
		(_, k) => first + ((last - first) * k) / (columns - 2),
	);
	const xs = [LIPS.west, ...inner, LIPS.east];
	/** The share of a lip's own shape that the sheet takes at `x`: whole on the edge, none upstream. */
	const atLip = (x: number) => 1 - smoothstep(Math.min(x - LIPS.west, LIPS.east - x), 0.5, 2.5);
	/** Half of what the sheet draws in on its north side at `x`, in half widths. */
	const tuck = (x: number) => (x > POOL.x ? 0.5 * LIP_TUCK * atLip(x) : 0);
	// The middle moves over as one side draws in, square to the creek, so the other side stays.
	const middle = xs.map((x): [number, number] => {
		const slope = streamSlope(x);
		const over = (tuck(x) * streamHalf(x)) / Math.hypot(1, slope);
		return [x - slope * over, streamZ(x) + over];
	});
	// The sheet's end lies square to its last stretch, so that stretch runs straight out over the lip.
	// The end then lies on the edge of the rock, where the fall takes the water.
	for (const [end, before, way] of [
		[0, 1, 1],
		[columns, columns - 1, -1],
	] as const) {
		const [x, z] = middle[end] as [number, number];
		const slope = streamSlope(xs[end] as number);
		const back = Math.abs((middle[before] as [number, number])[0] - x);
		middle[before] = [x + way * back, z + way * back * slope];
	}
	return {
		kind: 'river',
		middle,
		// Near each lip the sheet narrows to the water that shows, so it never runs on past the rim.
		halfWidth: xs.map((x) => {
			const reach = WATER_REACH + (WATER_AT_LIP - WATER_REACH) * atLip(x);
			return streamHalf(x) * (reach - tuck(x));
		}),
		depth: STREAM_DEPTH,
		current: streamCurrent,
		currentInto: streamCurrentInto,
		bed: streamDepth,
		// The columns are the sheet's own, and the bed ends the surface, so the mesh needs no shore band.
		mesh: { step: 1e9, across: WATER_ROWS, reach: 1 },
		// The water leaves on the same line as each fall takes it.
		lips: { start: waterLip(LIPS.west), end: waterLip(LIPS.east) },
	};
}
