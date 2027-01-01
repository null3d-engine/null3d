// Skyway's rain wetness: the weather add-on's water look for the ground, and the standard and
// shader materials across the city whose wetness follows the same rain. The ground's own surface
// function reads the look's three vectors and its mirror stand-in; every other material takes the
// add-on's standard wetness, which darkens and glosses it while the rain falls.
import type { Material, SketchContext, StandardValues } from '@null3d/engine';
import {
	createWetSurface,
	type WetLook,
	type WetStandardOptions,
	type WetSurface,
} from '../../addons/weather/index';

/** The rain's strength on the ground and the walls when the sky is clear, and at its storm. */
export const WET_RAIN = { clear: 0.85, storm: 1 } as const;

/**
 * The scene's wet materials, by the surface that takes the wetness. Walls, roof steel, bridge
 * casings and the hero car's paint are custom surface functions, which the engine wets after the
 * function returns; the lamp steel and the hero car's hoops are standard materials. A surface that
 * is polished or glazed takes a low porosity, so it darkens little while the film still glosses it.
 */
export const WET_TARGETS = {
	/** The towers' walls, with their windows and shop fronts, in the rain. */
	facades: { porosity: 0.35, roughness: 0.2 },
	/** The roof edges, stair houses, machines and plates. */
	roofSteel: { porosity: 0.45, roughness: 0.2 },
	/** The bridges' glass cases and their halls. */
	bridgeCasings: { porosity: 0.35, roughness: 0.2 },
	/** The street lamps' poles and arms. */
	lampSteel: { porosity: 0.2, roughness: 0.2 },
	/** The hero car's paint and clear coat. */
	heroPaint: { porosity: 0.12, roughness: 0.14 },
	/** The hoops that hold the hero car's canopy. */
	heroHoops: { porosity: 0.2, roughness: 0.18 },
} as const satisfies Record<string, WetStandardOptions>;

/** Writes the add-on's standard wetness into one material, for the rain now, and keeps it for later. */
export type WetApply = (material: Material<StandardValues>, options?: WetStandardOptions) => void;

/** The scene's wetness: the surface look for the ground and the materials that follow its rain. */
export interface SkywayWet {
	/** The wash of water on the ground, whose vectors and mirror the ground's material reads. */
	readonly surface: WetSurface;
	/** Adds a material to those wet in the rain, and wets it now. */
	readonly apply: WetApply;
	/** Sets how heavy the rain is, from 0 for dry to 1, and wets every material again. */
	setRain(value: number): void;
}

/** The water on the ground: puddles over the road, rings where the drops land, and no planar mirror. */
const WET_LOOK: WetLook = {
	coverage: 0.55,
	softness: 0.06,
	rippleSize: 0.9,
	rippleRate: 0.7,
	darken: 0.45,
	mirrorShare: 0,
	wetRoughness: 0.03,
	rippleStrength: 0.3,
	rain: WET_RAIN.clear,
	grainScale: 1.6,
	roadMirror: 0,
};

/** One material whose wetness follows the rain, with the wetness it asked for. */
interface Target {
	readonly material: Material<StandardValues>;
	readonly options: WetStandardOptions | undefined;
}

/**
 * Makes the scene's wet ground look and the list of the materials that follow its rain. `rain` is
 * how heavy the rain starts, from 0 for dry ground to 1, before the controls set the weather.
 */
export function createSkywayWet(ctx: SketchContext, rain: number = WET_RAIN.clear): SkywayWet {
	const surface = createWetSurface(ctx, { ...WET_LOOK, rain });
	const targets: Target[] = [];
	return {
		surface,
		apply(material, options) {
			targets.push({ material, options });
			surface.apply(material, options);
		},
		setRain(value) {
			surface.set({ rain: value });
			for (const { material, options } of targets) surface.apply(material, options);
		},
	};
}
