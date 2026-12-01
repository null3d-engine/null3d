// What the traffic stage shares: the cars' clock and the cars of the neon street's two lanes, so
// another stage can put lights and taps on the very cars the GPU moves, and the frame rates that the
// speed stop's split shows, which the page's tags read too.

/**
 * The frame rates of the engine's S4 benchmark (a town of 5,000 objects and 200 cars) on an iPad
 * Pro in Safari, from the engine's recorded benchmark results.
 */
export const SPLIT_FPS = { three: 15.5, null3d: 59.9 } as const;

/** The street cars' clock in seconds: the traffic stage advances it each update. It stops under reduced motion. */
export const trafficClock = { t: 0 };

/** One lane of cars along x, as the GPU moves them. */
export interface LaneCars {
	/** The lane's z. */
	z: number;
	/** +1 drives toward +x, -1 toward -x. */
	dir: 1 | -1;
	/** Where the lane starts on x, and its length. */
	start: number;
	span: number;
	/** Every car of the lane shares one speed, in metres per second. */
	speed: number;
	/** Each drawn car's start offset along the lane, in metres. */
	offset: Float32Array;
	count: number;
}

/** The neon street's two lanes. Empty until the traffic stage has built. */
export const streetTraffic: { lanes: LaneCars[] } = { lanes: [] };

/** The x of car `i` of a lane at clock `t`. */
export function laneCarX(lane: LaneCars, i: number, t: number): number {
	const d = lane.offset[i] + t * lane.speed;
	return lane.start + lane.dir * (d - lane.span * Math.floor(d / lane.span));
}
