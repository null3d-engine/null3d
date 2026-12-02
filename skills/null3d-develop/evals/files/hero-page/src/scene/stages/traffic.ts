// The traffic: cars on every street of the city and flying cars in lanes above the streets, at
// every stop. Each car is a row of an instance batch that the GPU moves along its lane from one
// clock, so tens of thousands of cars cost the sketch no work per frame. A car grows out of
// nothing at one edge of the city and shrinks away at the other; no lane ends anywhere else.
//
// Two stops read from it. The skyway stop shows how busy each of the engine's threads really is:
// the stage reads the engine's own frame figures and posts a short summary to the page a few times
// a second, and the page draws it. The speed stop splits the screen: the right half shows the cars
// as they are, and the left half a twin of every car whose place updates only at three.js's
// measured frame rate in the same benchmark, at the same speed.
import type { QualityPreset } from '@null3d/engine';
import { mulberry32, smooth } from '../../lib/util.ts';
import { createFlyingCarHull, createVehicleHull, type HullDetail } from '../addons/traffic-lanes/hulls.ts';
import { createTrafficLanes, type Lane, type TrafficLanes } from '../addons/traffic-lanes/lanes.ts';
import type { Frame, Stage, StageContext } from '../stage.ts';
import { BEATS, STOP } from '../stops.ts';
import { SPLIT_FPS, streetTraffic, trafficClock } from '../traffic-shared.ts';
import { CELL, CITY_HALF, type Layout, N, SPIRE_C, SPIRE_H, STREET } from '../world.ts';

/** The cars that draw at each preset, and each hull's detail. */
const PRESETS: Record<QualityPreset, { street: number; sky: number; streetHull: HullDetail; skyHull: HullDetail }> = {
	low: { street: 3000, sky: 5000, streetHull: 'light', skyHull: 'light' },
	medium: { street: 5000, sky: 10000, streetHull: 'full', skyHull: 'light' },
	high: { street: 8000, sky: 16000, streetHull: 'full', skyHull: 'full' },
	ultra: { street: 10000, sky: 24000, streetHull: 'full', skyHull: 'full' },
};
const counts = (key: 'street' | 'sky') =>
	Object.fromEntries(Object.entries(PRESETS).map(([preset, p]) => [preset, p[key]])) as Record<QualityPreset, number>;
/** The cars that draw on the light scene, the same at every preset. */
const LITE = { street: 900, sky: 1800 } as const;
const liteCounts = (key: 'street' | 'sky') =>
	Object.fromEntries(Object.keys(PRESETS).map((preset) => [preset, LITE[key]])) as Record<QualityPreset, number>;

/** A road car's half width, height and half length, in metres. */
const CAR: readonly [number, number, number] = [0.9, 1.45, 2.15];
/** A flying car's half width, height and half length, in metres. */
const FLYER: readonly [number, number, number] = [1.0, 1.5, 2.1];
/** How far a lane sits from its road's centre line, and the two lanes of an avenue. */
const ROAD_LANE = [2.9];
const AVENUE_LANES = [1.7, 4.3];
/** How far a flying lane sits from the line of the road below it. */
const SKY_OFFSET = 5;
/** The flying lanes' heights: lanes along x and lanes along z keep apart, so none cross. */
const SKY_ALONG_X = [46, 76, 106, 136, 166];
const SKY_ALONG_Z = [61, 91, 121, 151];
/** How often the page gets the thread figures, in seconds. */
const STATS_EVERY = 0.25;

export async function createTraffic(sc: StageContext): Promise<Stage> {
	const { ctx } = sc;
	const { quality, debug, page, time } = ctx;
	const preset = quality.preset;
	const layout = await sc.layout();
	const clear = clearance(layout);

	// ---- The street cars ----------------------------------------------------------------------
	const rand = mulberry32(0xca75);
	const streetLanes: Lane[] = [];
	const streetLaneIndex: number[] = [];
	for (let k = 0; k <= N; k++) {
		const coord = -CITY_HALF + k * CELL;
		// The roads into the crown's plaza carry no through traffic.
		if (coord === 0) continue;
		const avenue = k % 4 === 0;
		for (const alongX of [true, false]) {
			for (const dir of [1, -1] as const) {
				for (const off of avenue ? AVENUE_LANES : ROAD_LANE) {
					// Traffic keeps to the right of the road's line.
					const across = coord + dir * off * (alongX ? -1 : 1);
					if (!clear(alongX, across, 0)) continue;
					// The neon street carries lighter traffic, so its signs and wet road show.
					const neon = alongX && coord === STREET.z;
					if (neon) streetLaneIndex.push(streetLanes.length);
					streetLanes.push({
						heading: headingOf(alongX, dir),
						across,
						altitude: 0,
						speed: 9 + rand() * 7 + (avenue ? 4 : 0),
						weight: avenue ? 1.6 : neon ? 0.35 : 1,
					});
				}
			}
		}
	}
	const street = createTrafficLanes(ctx, {
		mesh: createVehicleHull(ctx, { halfWidth: CAR[0], height: CAR[1], halfLength: CAR[2] }, PRESETS[preset].streetHull),
		plan: { from: -CITY_HALF, to: CITY_HALF, lanes: streetLanes },
		counts: counts('street'),
		liteCounts: liteCounts('street'),
		look: { size: CAR, edge: 6 },
		twin: true,
	});

	// ---- The flying cars ------------------------------------------------------------------------
	const skyRand = mulberry32(0xf17e);
	const eyes = BEATS.map((b) => eyeOf(b.pose));
	const skyLanes: Lane[] = [];
	for (let line = -CITY_HALF + CELL; line < CITY_HALF; line += CELL) {
		if (line === 0) continue;
		for (const alongX of [true, false]) {
			// Two heights per line, and three round the skyway stop, where the camera flies among them.
			const near = line >= -300 && line <= -50;
			const heights = pick(alongX ? SKY_ALONG_X : SKY_ALONG_Z, near ? 3 : 2, skyRand);
			for (const base of heights) {
				const altitude = base + (skyRand() - 0.5) * 6;
				for (const dir of [1, -1] as const) {
					const across = line + dir * SKY_OFFSET * (alongX ? -1 : 1);
					if (!clear(alongX, across, altitude) || eyes.some((eye) => nearLane(eye, alongX, across, altitude))) continue;
					skyLanes.push({
						heading: headingOf(alongX, dir),
						across,
						altitude,
						speed: 22 + skyRand() * 16,
					});
				}
			}
		}
	}
	const sky = createTrafficLanes(ctx, {
		mesh: createFlyingCarHull(ctx, { halfWidth: FLYER[0], height: FLYER[1], halfLength: FLYER[2] }, PRESETS[preset].skyHull),
		plan: { from: -CITY_HALF, to: CITY_HALF, lanes: skyLanes },
		counts: counts('sky'),
		liteCounts: liteCounts('sky'),
		look: { size: FLYER, edge: 14, bob: 1.2, glow: 2.4, skirt: '#7c6bff', tail: '#ff3a2a' },
		twin: true,
	});
	const traffic: readonly TrafficLanes[] = [street, sky];

	/** Draws the running preset's cars, or the light scene's, and tells the other stages which cars ride the neon street. */
	function fit() {
		for (const t of traffic) t.fit(quality.preset, sc.lite);
		streetTraffic.lanes = streetLaneIndex.map((index) => {
			const lane = streetLanes[index];
			const dir = lane.heading === 0 ? 1 : -1;
			const offset = street.offsetsOf(index);
			return { z: lane.across, dir, start: dir > 0 ? -CITY_HALF : CITY_HALF, span: CITY_HALF * 2, speed: lane.speed, offset, count: offset.length };
		});
	}

	// ---- The thread figures for the skyway stop's strip ------------------------------------------
	// One post: the frame rate, the thread count, then each thread's busy time per frame. The
	// threads' names go in a post of their own when their count changes.
	const figures = new Float32Array(48);
	let named = 0;
	let statsAt = 0;
	function postFigures(t: number) {
		if (t < statsAt) return;
		statsAt = t + STATS_EVERY;
		const stats = debug.frameStats();
		if (stats.frames === 0) return;
		const threads = stats.threads;
		const n = Math.min(threads.length, figures.length - 2);
		if (n !== named) {
			named = n;
			page.post('threads:names', threads.map((thread) => thread.name).slice(0, n));
		}
		figures[0] = stats.presentedFps;
		figures[1] = n;
		for (let i = 0; i < n; i++) figures[2 + i] = threads[i].busyMs;
		page.post('threads', figures);
	}

	let shown = false;
	let clock = 0;
	quality.onChange(() => {
		if (shown) fit();
	});

	return {
		name: 'traffic',
		show() {
			shown = true;
			fit();
		},
		update(frame: Frame) {
			const P = frame.presence;
			clock += frame.dt;
			trafficClock.t = clock;
			// three.js's half moves its cars only at its own frame rate.
			const stepped = Math.floor(clock * SPLIT_FPS.three) / SPLIT_FPS.three;
			const splitOn = P[STOP.speed] > 0.35;
			const calm = smooth(0.3, 0.9, P[STOP.agents]);
			// The flying cars give the avenue back when the view looks down on the split.
			sky.setDensity(1 - smooth(0.15, 0.7, P[STOP.speed] ?? 0));
			for (const t of traffic) {
				t.split(splitOn);
				t.drive(clock, stepped, 1 - frame.day, calm);
			}
			if (P[STOP.skyway] > 0.01) postFigures(time.now);
		},
	};
}

/**
 * A test of whether a lane runs clear of every building, the crown's tower and the spire: false
 * when any of them stands across its line at or above its height.
 */
function clearance(layout: Layout) {
	const b = layout.buildings;
	const half = CAR[0] + 0.6;
	return (alongX: boolean, across: number, altitude: number) => {
		for (let i = 0; i < layout.count; i++) {
			if (b[i * 6 + 4] < altitude - 1) continue;
			const centre = alongX ? b[i * 6 + 1] : b[i * 6];
			const size = (alongX ? b[i * 6 + 3] : b[i * 6 + 2]) / 2;
			if (Math.abs(across - centre) < size + half) return false;
		}
		const spire = alongX ? SPIRE_C[1] : SPIRE_C[0];
		if (altitude < SPIRE_H && Math.abs(across - spire) < 22) return false;
		return Math.abs(across) > 36;
	};
}

/** The camera's place at a stop, from its pose. */
function eyeOf(pose: { focus: readonly number[]; dist: number; yaw: number; pitch: number }): [number, number, number] {
	const { focus: f, dist: d, yaw, pitch } = pose;
	return [f[0] + d * Math.cos(pitch) * Math.sin(yaw), f[1] + d * Math.sin(pitch), f[2] + d * Math.cos(pitch) * Math.cos(yaw)];
}

/** True when a lane passes close to a stop's camera, so no car flies through the lens. */
function nearLane(eye: readonly number[], alongX: boolean, across: number, altitude: number) {
	const sideways = Math.abs((alongX ? eye[2] : eye[0]) - across);
	return sideways < 14 && Math.abs(eye[1] - altitude) < 10;
}

/** A lane's heading from its axis and its direction of travel. */
const headingOf = (alongX: boolean, dir: 1 | -1): Lane['heading'] => (alongX ? (dir > 0 ? 0 : 1) : dir > 0 ? 2 : 3);

/** `n` different values from `list`. */
function pick(list: readonly number[], n: number, rand: () => number): number[] {
	const left = [...list];
	const out: number[] = [];
	while (out.length < n && left.length) out.push(left.splice(Math.floor(rand() * left.length), 1)[0]);
	return out;
}
