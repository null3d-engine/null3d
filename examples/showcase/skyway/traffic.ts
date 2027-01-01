// The sky lanes of Skyway, from the traffic-lanes add-on. The add-on owns the lane movement, the
// vehicles' own lights, their bounds and the real lights nearest the camera. This file gives it the
// city's plan, how many cars each preset draws, and the demo's car colours.
import type { MeshGeometry, QualityPreset, SketchContext, Vec3Like } from '@null3d/engine';
import {
	createFlyingCarHull,
	createTrafficLanes,
	type HullDetail,
	type TrafficLanes,
} from '../../addons/traffic-lanes/index';
import { EFFECT_LAYER } from '../../lib/layers';
import { LANE_SPAN, skyLanes } from './layout';

/**
 * How many cars each preset draws. A count spreads over every lane of the plan, about half of which
 * runs past the city into the haze. At High a car in the city follows the one ahead by about 90 m,
 * the gap of a busy road at the lanes' speeds.
 */
export const CARS: Record<QualityPreset, number> = {
	low: 6_000,
	medium: 9_000,
	high: 12_000,
	ultra: 16_000,
};

/**
 * The most cars that the lowest quality tier draws. The lanes' cars are the largest cost of a frame
 * on the weakest devices, so the tier thins them to this count while its own traffic control shows
 * the count that the preset and the visitor asked for.
 */
export const TIER_CARS = 1_500;

/** The vehicles that draw for `full` asked for: capped at [`TIER_CARS`] in the lowest tier. */
export function trafficCount(full: number, lowest: boolean): number {
	return lowest ? Math.min(full, TIER_CARS) : full;
}

/** The vehicle's half width, height and half length, which the hull and the material's lights share. */
const VEHICLE = { halfWidth: 0.96, height: 1.1, halfLength: 2.0 };

/** The colours of the traffic's cars, which the roaming cars share. */
export const CAR_LOOK = {
	body: '#20242c',
	tail: '#ff3a12',
	nose: '#cfe6ff',
	neon: '#22c8ff',
	windows: '#2a5a70',
} as const;

/** The lanes of every street. */
const LANES = skyLanes();

/**
 * The hull each preset draws. Low is the preset that phones run, where the lanes' cars are the
 * largest cost of the frame, so it takes the light hull: the same silhouette and lights from a third
 * of the vertices. The presets above keep the full hull, whose faceted panels the close pictures
 * show.
 */
const detailOf = (preset: QualityPreset, lowest = false): HullDetail =>
	preset === 'low' || lowest ? 'light' : 'full';

/** The lanes' traffic, with the lowest tier's cap and the count that the HUD shows. */
export interface SkywayTraffic extends TrafficLanes {
	/** Draws a preset's traffic, or the lowest tier's capped share of it. */
	fit(preset: QualityPreset, lowest?: boolean): void;
	/** The count that the preset and the visitor picked, before the tier's cap. */
	readonly picked: number;
}

/** Builds the traffic of the sky lanes, with the hull that its preset asks for. */
export function createTraffic(ctx: SketchContext): SkywayTraffic {
	let presetNow = ctx.quality.preset;
	let lowestNow = false;
	let detail = detailOf(presetNow);
	let hull = createFlyingCarHull(ctx, VEHICLE, detail);
	let lanes = build(ctx, hull);
	/** The count that the visitor picked, or undefined for the preset's count. */
	let wanted: number | undefined;
	/** Draws the asked-for count, capped while the lowest tier lasts. */
	const applyCount = (): void => {
		lanes.setCount(trafficCount(wanted ?? CARS[presetNow], lowestNow));
	};

	/** Builds one set of lanes around `mesh`. */
	function build(context: SketchContext, mesh: MeshGeometry): TrafficLanes {
		return createTrafficLanes(context, {
			mesh,
			plan: { from: -LANE_SPAN / 2, to: LANE_SPAN / 2, lanes: LANES },
			counts: CARS,
			look: {
				body: CAR_LOOK.body,
				tail: CAR_LOOK.tail,
				nose: CAR_LOOK.nose,
				skirt: CAR_LOOK.neon,
				glow: 2.2,
				size: [0.96, 1.1, 2.0],
				// Tinted windows, a deep teal, over each car's lit cabin.
				windows: CAR_LOOK.windows,
			},
			layers: EFFECT_LAYER,
			// Six of the nearest cars carry a real light, so the road around the camera catches them.
			realLights: 6,
		});
	}

	return {
		fit(preset, lowest = false) {
			// A preset or tier that changes the hull builds the lanes again around the other one.
			const next = detailOf(preset, lowest);
			if (preset !== presetNow) wanted = undefined;
			presetNow = preset;
			lowestNow = lowest;
			if (next !== detail) {
				lanes.dispose();
				hull.destroy();
				detail = next;
				hull = createFlyingCarHull(ctx, VEHICLE, next);
				lanes = build(ctx, hull);
			}
			applyCount();
		},
		setCount(count) {
			wanted = count;
			applyCount();
		},
		get count() {
			return lanes.count;
		},
		get picked() {
			return wanted ?? CARS[presetNow];
		},
		nearest(out, heard, time) {
			return lanes.nearest(out, heard, time);
		},
		update(eye: Vec3Like, time: number) {
			lanes.update(eye, time);
		},
		dispose() {
			lanes.dispose();
			hull.destroy();
		},
	};
}
