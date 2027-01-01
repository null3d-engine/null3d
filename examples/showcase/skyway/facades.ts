// The towers of Skyway: one instanced batch of boxes, and the facades add-on's material that draws
// every window on them. Each face carries a grid of windows in world units, so one window is the
// same size on every building, and the grid never stretches with a building's scale. A lit window
// looks into a small room, in parallax as the camera passes: a lamp's pool, a floor, a ceiling and
// a block of furniture, with blinds and a curtain in some rooms. Far away, where a window is
// smaller than a pixel, the pattern fades to the wall's average light instead of shimmering, and
// street level is a band of shop fronts.
//
// Every window waits for the city's power-on wave, which runs out from the middle in the first
// second and lights each window on a damped spring, so the skyline comes on as the scene starts.
import type { QualityPreset, SketchContext } from '@null3d/engine';
import { createFacade } from '../../addons/facades/index';
import { createRooftops } from './rooftops';
import { fittings, planSkyline, type Skyline } from './skyline';
import { WET_TARGETS, type WetApply } from './wet';

/** The tint of the towers' walls by day and at night, as linear colors. */
const DAY_WALL = [0.34, 0.35, 0.37] as const;
const NIGHT_WALL = [0.0232, 0.0284, 0.0423] as const;

/** The city's towers. */
export interface Facades {
	/**
	 * Draws the city's towers. While `lowest` is true the city draws its own towers alone, with no
	 * towers beyond them and no roof steel.
	 */
	fit(preset: QualityPreset, lowest?: boolean): void;
	/** Sets the share of the city's own lights that burn, from 0 by day to 1 at night. */
	power(share: number): void;
}

/**
 * Builds the towers from the city plan. `without` names the parts that a measurement leaves out, so
 * it can time one cost of the scene on its own; a visitor's address names none. While `lowest` is
 * true at the start the roof detail stays unmade, so a tier start spends nothing on it.
 */
export function createFacades(
	ctx: SketchContext,
	without: ReadonlySet<string>,
	skyline: Skyline = planSkyline(),
	wet?: WetApply,
	lowest = false,
): Facades {
	const { scene, geometry, materials } = ctx;
	// The plan is made once, and every building keeps its place in the batch, so a preset only
	// changes how many rows draw.
	const { buildings: planned, outer } = skyline;
	const upper = without.has('roofs') ? [] : skyline.upper;
	const parts = fittings(planned, upper);
	const byDistance = (a: { x: number; z: number; height: number }, b: typeof a): number =>
		Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z) || b.height - a.height;
	// The city's own towers come first, then their setbacks and the far towers, so the lowest tier
	// draws the city's own towers alone and leaves the setbacks and far towers out.
	const near = [...planned].sort(byDistance);
	const setbacks = [...upper].sort(byDistance);
	const far = without.has('outer') ? [] : [...outer].sort(byDistance);
	const buildings = [...near, ...setbacks, ...far];
	// A bay holds a window of a fixed size in world units, with the frame around it and the pier
	// between two windows, so one window is the same size on every tower.
	const facades = createFacade(ctx, {
		// The wall finish takes the finish's own colour times this dark, cool tint, so a tower
		// reads as dark stone and metal at night and its lit rooms carry the picture.
		color: '#2a2f3a',
		window: { width: 1.66, height: 1.63, spacing: 1.3, floorHeight: 3.7, frame: 0.12, sill: 1.4 },
		room: { depth: 2.6, light: 2.2, litShare: 0.42, flicker: 0.45 },
		power: { origin: [0, 0], speed: 2600, rise: 12, damping: 6 },
		shops: { height: 7 },
	});
	// Rain darkens the walls and lays a satin film over them, so the wet towers take the city's
	// lights and the sky in their stripes and faces.
	wet?.(facades.material, WET_TARGETS.facades);
	const batch = scene.createInstances(geometry.box(), buildings.length, {
		material: facades.material,
		values: true,
		castShadows: !without.has('shadows'),
		receiveShadows: !without.has('shadows'),
	});
	for (let k = 0; k < buildings.length; k++) {
		const building = buildings[k] as (typeof buildings)[number];
		batch.positions.set([building.x, building.height / 2, building.z], k * 3);
		batch.scales.set([building.width, building.height, building.depth], k * 3);
		(batch.values as Float32Array)[k * 4] = building.seed;
	}
	batch.markDirty(0, buildings.length);

	// The masts on the tallest roofs, and the red lights that blink at their tips. Both are rows of
	// one batch each, so a skyline of masts costs two draw calls. Each mast remembers the roof of its
	// tower and the crown of its setbacks, so a tier without the setbacks stands it on the drawn roof.
	const masts = planned
		.map((building, k) => ({
			...building,
			base: building.height,
			crown: parts.tops[k] ?? building.height,
		}))
		.filter((building) => building.crown > 96)
		.slice(0, 220);
	const mastBatch = scene.createInstances(geometry.box(), masts.length, {
		material: materials.shader({
			wgsl: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.02, 0.022, 0.026);
    s.roughness = 0.7;
    s.metalness = 0.4;
    return s;
}`,
			contactShadows: false,
		}),
	});
	const beaconBatch = scene.createInstances(
		geometry.sphere({ radius: 0.5, widthSegments: 8, heightSegments: 6 }),
		masts.length,
		{
			material: materials.shader({
				wgsl: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    // Each light blinks at its own pace, out of step with its neighbours.
    let phase = object.values.x * 6.28318;
    let blink = smoothstep(0.55, 1.0, sin(frame.time * 1.6 + phase) * 0.5 + 0.5);
    s.baseColor = vec3f(0.0);
    s.emissive = vec3f(1.0, 0.06, 0.03) * (0.4 + 5.0 * blink);
    return s;
}`,
				fog: false,
				contactShadows: false,
			}),
			values: true,
		},
	);
	/** Places each mast and its beacon on the crown outside the tier and on the drawn roof in it. */
	const placeMasts = (lowest: boolean): void => {
		for (let k = 0; k < masts.length; k++) {
			const building = masts[k] as (typeof masts)[number];
			const mast = 6 + ((building.seed * 17) % 14);
			const roof = lowest ? building.base : building.crown;
			mastBatch.positions.set([building.x, roof + mast / 2, building.z], k * 3);
			mastBatch.scales.set([0.5, mast, 0.5], k * 3);
			beaconBatch.positions.set([building.x, roof + mast, building.z], k * 3);
			(beaconBatch.values as Float32Array)[k * 4] = building.seed;
		}
		mastBatch.markDirty(0, masts.length);
		beaconBatch.markDirty(0, masts.length);
	};
	placeMasts(lowest);

	const rooftops = createRooftops(ctx, skyline, parts, without, wet, lowest);

	// The city lights up as the scene starts: the wave runs out from its middle.
	facades.start(0);

	/** The walls' color now, kept in one array so a change of hour makes none. */
	const wall: [number, number, number] = [...NIGHT_WALL];
	return {
		fit(_preset, lowest = false) {
			// Every tower draws at every preset. The lowest tier draws the city's own towers alone,
			// since its setbacks and far towers cost draws and shadow casters for a skyline seen
			// through haze.
			batch.setActiveCount(without.has('towers') ? 0 : lowest ? near.length : buildings.length);
			// The tier's walls take no sun shadow: its shadow lookup is the largest cost of the
			// wall's pixels, and its shadows still fall on the streets and the car.
			batch.setReceiveShadows(!lowest && !without.has('shadows'));
			mastBatch.setActiveCount(masts.length);
			beaconBatch.setActiveCount(masts.length);
			placeMasts(lowest);
			rooftops.setLowest(lowest);
		},
		power(share) {
			facades.setPower(share);
			rooftops.power(share);
			// The walls are pale stone by day and dark glass at night, when their windows carry the
			// picture.
			for (let c = 0; c < 3; c++)
				wall[c] =
					(DAY_WALL[c] as number) + ((NIGHT_WALL[c] as number) - (DAY_WALL[c] as number)) * share;
			facades.material.set({ color: wall });
		},
	};
}
