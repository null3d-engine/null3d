// Traffic lanes: instanced vehicles that move along straight lanes in the vertex shader, so tens
// of thousands of cars cost a frame no CPU work at all. Every row carries its start offset, its
// lane's speed and length, and a tint. The vertex offset moves it along the lane from a clock that
// the scene advances, and wraps it at the lane's far end, where the vehicle has shrunk to nothing.
// Each heading's rows are one batch, because a row's heading turns the lights and the movement
// together.
//
// A twin of each batch can draw the same rows from a clock of its own, on the left half of the
// screen only, while the batch itself keeps the right half. A scene shows the same traffic at two
// update rates side by side with it.
//
// From the null3D engine's example add-on traffic-lanes, MIT OR Apache-2.0. This copy lists its
// lanes one by one with a weight each, drives them from a scene clock, and adds the paint, the
// growth at the lane's ends and the twin.
import { math, type MeshGeometry, type QualityPreset, quat, type SketchContext } from '@null3d/engine';
import { VEHICLE_WGSL } from './vehicle.ts';

/** One lane: its heading, where it runs, and its share of the vehicles. */
export interface Lane {
	/** The lane's heading: 0 along +X, 1 along -X, 2 along +Z and 3 along -Z. */
	heading: 0 | 1 | 2 | 3;
	/** The lane's line across the way: its z for a lane along x, and its x for a lane along z. */
	across: number;
	/** The height of the vehicles' bellies, in meters. */
	altitude: number;
	/** The speed of every vehicle in the lane, in meters per second, so the gaps between them hold. */
	speed: number;
	/** The lane's share of the vehicles against the other lanes'. The default is 1. */
	weight?: number;
}

/** The lanes, and where every one of them starts and ends along its way, in meters. */
export interface LaneList {
	from: number;
	to: number;
	lanes: readonly Lane[];
}

/** The colours and the strength of a vehicle's own lights. */
export interface VehicleLook {
	/** The hull's half width, its height and its half length, in meters, for the light areas. */
	size: readonly [number, number, number];
	/** The colour of the tail bars. */
	tail?: string;
	/** The colour of the nose lamps. */
	nose?: string;
	/** The colour of the neon band round the body's lower edge, which a row's tint shifts toward the tail's. */
	skirt?: string;
	/** How brightly the neon band glows; 0 draws none. */
	glow?: number;
	/** How far a vehicle grows or shrinks at each end of its lane, in meters. */
	edge?: number;
	/** How far a vehicle rises and falls as it travels, in meters. */
	bob?: number;
}

export interface TrafficLaneOptions {
	/** The vehicle mesh. Its nose points along local +Z and its belly sits just above y = 0. */
	mesh: MeshGeometry;
	plan: LaneList;
	/** The vehicles that draw at each quality preset. */
	counts: Record<QualityPreset, number>;
	/** The vehicles that draw at each preset on the light scene, which a weak device gets. */
	liteCounts?: Record<QualityPreset, number>;
	look: VehicleLook;
	/** True builds the twin batches. */
	twin?: boolean;
}

export interface TrafficLanes {
	/** Draws the vehicles of a quality preset, or of the light scene when `lite` is true. The batches draw nothing until the first call. */
	fit(preset: QualityPreset, lite?: boolean): void;
	/** Draws a share of the fitted vehicles, from 0 to 1, for a view that must not see every lane. */
	setDensity(share: number): void;
	/** The vehicles that draw now. */
	readonly count: number;
	/**
	 * Sets the main batches' clock and the twins', in seconds of travel, how brightly the lamps
	 * burn (0 to 1) and how far the colours cool toward a calm blue (0 to 1).
	 */
	drive(clock: number, twinClock: number, lamp: number, calm: number): void;
	/**
	 * Splits the screen down its middle: the main batches draw the right half and the twins the
	 * left. Off, the main batches draw everything and the twins nothing.
	 */
	split(on: boolean): void;
	/** The start offsets of lane `lane`'s drawn vehicles, the lane counted in the list's order. */
	offsetsOf(lane: number): Float32Array;
}

/** The four headings, as the yaw that turns a vehicle's nose from +Z onto its lane. */
const HEADINGS = [
	{ yaw: Math.PI / 2, alongX: true, sign: 1 },
	{ yaw: -Math.PI / 2, alongX: true, sign: -1 },
	{ yaw: 0, alongX: false, sign: 1 },
	{ yaw: Math.PI, alongX: false, sign: -1 },
] as const;

interface Row {
	x: number;
	y: number;
	z: number;
	speed: number;
	offset: number;
	tint: number;
	lane: number;
}

/** Builds the traffic of a list of lanes. */
export function createTrafficLanes(ctx: SketchContext, options: TrafficLaneOptions): TrafficLanes {
	const { scene, materials } = ctx;
	const { mesh, plan, counts, liteCounts, look, twin = false } = options;
	const span = plan.to - plan.from;
	const largest = Math.max(...Object.values(counts));
	const weight = plan.lanes.reduce((sum, lane) => sum + (lane.weight ?? 1), 0);
	const turn = quat.create();
	math.seed(77);

	const makeMaterial = (yaw: number, side: number) =>
		materials.shader({
			wgsl: VEHICLE_WGSL,
			alphaMode: 'mask',
			roughness: 0.32,
			metalness: 0.6,
			contactShadows: false,
			uniforms: {
				heading: yaw,
				clock: 0,
				lamp: 1,
				calm: 0,
				size: [look.size[0], look.size[1], look.size[2]],
				glow: look.glow ?? 0,
				tail: look.tail ?? '#ff2a10',
				side,
				nose: look.nose ?? '#fff1d6',
				edge: look.edge ?? 8,
				skirt: look.skirt ?? '#22c8ff',
				bob: look.bob ?? 0,
			},
		});

	/** One batch of rows with its material. Its rows start empty; `fit` sets how many draw. */
	const makeBatch = (rows: readonly Row[], yaw: number, side: number) => {
		const material = makeMaterial(yaw, side);
		const batch = scene.createInstances(mesh, Math.max(1, rows.length), { material, values: true, receiveShadows: true, occluder: false });
		// The arrays are read once, before the loop.
		const positions = batch.positions;
		const rotations = batch.rotations;
		const scales = batch.scales;
		const values = batch.values as Float32Array;
		for (let k = 0; k < rows.length; k++) {
			const car = rows[k];
			positions[k * 3] = car.x;
			positions[k * 3 + 1] = car.y;
			positions[k * 3 + 2] = car.z;
			rotations.set(turn, k * 4);
			scales.fill(1, k * 3, k * 3 + 3);
			values[k * 4] = car.offset;
			values[k * 4 + 1] = car.speed;
			values[k * 4 + 2] = span;
			values[k * 4 + 3] = car.tint;
		}
		batch.markDirty(0, rows.length);
		// A row travels the whole lane from its origin, so its sphere must cover the lane, or the
		// engine culls it while it is still on the screen.
		batch.setBoundingRadius(span);
		batch.setActiveCount(0);
		return { material, batch };
	};

	const headings = HEADINGS.map((heading, index) => {
		quat.setAxisAngle(turn, [0, 1, 0], heading.yaw);
		// A lane's rows start where its heading says, so every row travels into the city.
		const start = heading.sign > 0 ? plan.from : plan.to;
		const rows: Row[] = [];
		plan.lanes.forEach((lane, laneIndex) => {
			if (lane.heading !== index) return;
			const n = Math.max(1, Math.round((largest * (lane.weight ?? 1)) / weight));
			for (let slot = 0; slot < n; slot++) {
				rows.push({
					x: heading.alongX ? start : lane.across,
					y: lane.altitude,
					z: heading.alongX ? lane.across : start,
					speed: lane.speed,
					offset: ((slot + math.randFloatSpread(0.6)) / n) * span,
					tint: math.random(),
					lane: laneIndex,
				});
			}
		});
		// Shuffle the rows, so a preset that draws a share of them thins every lane alike.
		for (let k = rows.length - 1; k > 0; k--) {
			const pick = math.randInt(0, k);
			const swap = rows[k];
			rows[k] = rows[pick];
			rows[pick] = swap;
		}
		return {
			main: makeBatch(rows, heading.yaw, 0),
			twin: twin ? makeBatch(rows, heading.yaw, -1) : null,
			total: rows.length,
			active: 0,
			offsets: Float32Array.from(rows, (r) => r.offset),
			lanes: Int32Array.from(rows, (r) => r.lane),
		};
	});

	let drawn = 0;
	let splitOn = false;
	let density = 1;
	let lastLamp = -1;
	let lastCalm = -1;

	/** Sets each batch's active rows from the fitted count and the density. */
	const applyDensity = () => {
		for (const h of headings) {
			const n = Math.round(h.active * density);
			h.main.batch.setActiveCount(n);
			h.twin?.batch.setActiveCount(splitOn ? n : 0);
		}
	};

	return {
		fit(preset, lite = false) {
			const budget = lite && liteCounts ? liteCounts[preset] : counts[preset];
			const share = Math.round(budget / headings.length);
			drawn = 0;
			for (const h of headings) {
				h.active = Math.min(h.total, share);
				drawn += h.active;
			}
			applyDensity();
		},
		setDensity(share) {
			const next = Math.min(1, Math.max(0, share));
			if (next === density) return;
			// A whole hide or a full show always applies, so no lane stays a few cars short.
			if (next !== 0 && next !== 1 && Math.abs(next - density) < 0.01) return;
			density = next;
			applyDensity();
		},
		get count() {
			return drawn;
		},
		drive(clock, twinClock, lamp, calm) {
			// The look changes only while the colour mode turns or a stop comes in, so it is set only then.
			const look = lamp !== lastLamp || calm !== lastCalm;
			lastLamp = lamp;
			lastCalm = calm;
			for (const h of headings) {
				h.main.material.setUniform('clock', clock);
				if (h.twin && splitOn) h.twin.material.setUniform('clock', twinClock);
				if (!look) continue;
				h.main.material.setUniform('lamp', lamp);
				h.main.material.setUniform('calm', calm);
				h.twin?.material.setUniform('lamp', lamp);
				h.twin?.material.setUniform('calm', calm);
			}
		},
		split(on) {
			if (on === splitOn || !twin) return;
			splitOn = on;
			for (const h of headings) {
				h.main.material.setUniform('side', on ? 1 : 0);
				h.twin?.batch.setActiveCount(on ? Math.round(h.active * density) : 0);
			}
		},
		offsetsOf(lane) {
			const out: number[] = [];
			for (const h of headings) for (let k = 0; k < h.active; k++) if (h.lanes[k] === lane) out.push(h.offsets[k]);
			return Float32Array.from(out);
		},
	};
}
