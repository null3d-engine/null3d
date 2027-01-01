// The Creek's own lights beside the stage's sun and sky: the light on the falls' spray, which
// follows the air's color, and the moods' own sky lights, which only dusk, dawn and golden hour
// turn up. Each is worked
// out here from the hour's look, so a test can hold it.
import type { Material, SketchContext } from '@null3d/engine';
import { lanternLight } from '../../lib/lantern-light';
import { type MoodMix, moodShare } from '../../lib/stage';

/**
 * The light on the falls' spray and mist: how much of the air's own color it keeps, its faint lilac
 * cast, its strength over the air's, the least change of the air that it follows, and the share of
 * it that the east fall takes, whose white water reads brighter than the concept's at the full light.
 */
export const SPRAY = {
	color: 0.15,
	tint: [1, 0.975, 1.02],
	gain: 5.6,
	step: 0.01,
	east: 0.4,
} as const;

/**
 * The moods' own sky lights on the land: with the sun low or gone, the garden takes most of its
 * light from the sky map, warm at dawn and golden hour and dim at dusk. Each of these moods adds a
 * light from above in its own color and from the ground in its shade, at its strength in that mood
 * and none in any other. Dusk's afterglow is a cool violet blue that lifts the dark land; dawn's and
 * golden hour's are a cool grey that leaves the land some green under the warm sun and sky; the
 * night's is the faint blue of a moonlit sky, which shows the shape of the rock and the ground.
 */
export const MOOD_SKIES = {
	Dusk: { sky: [0.46, 0.5, 1], ground: [0.16, 0.13, 0.24], gain: 1.15 },
	Dawn: { sky: [0.6, 0.85, 0.88], ground: [0.24, 0.3, 0.26], gain: 0.55 },
	Golden: { sky: [0.62, 0.8, 1], ground: [0.4, 0.3, 0.2], gain: 1.1 },
	Night: { sky: [0.5, 0.68, 1], ground: [0.14, 0.18, 0.26], gain: 0.19 },
} as const;

/**
 * Writes the light on the falls' spray for an air color into `out`: the air greyed toward its
 * brightness, with the faint lilac cast, at the spray's strength. The particles take a light of at
 * most one in each part, which the bright noon air passes, so a light past one is scaled down as a
 * whole, by its largest part, and keeps its hue.
 */
export function sprayLight(
	air: readonly [number, number, number],
	out: [number, number, number],
): [number, number, number] {
	const grey = 0.2126 * air[0] + 0.7152 * air[1] + 0.0722 * air[2];
	for (let c = 0; c < 3; c++)
		out[c] = (grey + (air[c] - grey) * SPRAY.color) * (SPRAY.tint[c] as number) * SPRAY.gain;
	const largest = Math.max(out[0], out[1], out[2]);
	if (largest > 1) for (let c = 0; c < 3; c++) out[c] /= largest;
	return out;
}

/** The share of the leaves' daylight glow that a look keeps: little once the sun is down. */
export const leafGlow = (look: MoodMix): number =>
	1 - 0.9 * (moodShare(look, 'Dusk') + moodShare(look, 'Night'));

/** Lights of the scene's own that follow the look that it shows. */
export interface MoodSkies {
	/** Sets the lights for a look: each at its full strength in its mood, eased in and out of it. */
	setLook(look: MoodMix): void;
}

/** Makes the moods' own sky lights in a scene, dark until a look turns one up. */
export function createMoodSkies(
	scene: Pick<SketchContext['scene'], 'createHemisphereLight'>,
): MoodSkies {
	const lights = Object.entries(MOOD_SKIES).map(([mood, { sky, ground, gain }]) => ({
		mood: mood as keyof typeof MOOD_SKIES,
		gain,
		light: scene.createHemisphereLight({ skyColor: sky, groundColor: ground, intensity: 0 }),
	}));
	return {
		setLook: (look) => {
			for (const { mood, gain, light } of lights) light.setIntensity(gain * moodShare(look, mood));
		},
	};
}

/**
 * The stone lanterns' fire: its warm linear color, the light that each casts and how far it reaches,
 * in meters, and how strongly the flame itself glows, which bloom spreads. It burns while the sky is
 * dark, and a little lower at night, when the eye has opened to the dark.
 */
export const LANTERN_FIRE = {
	color: [1, 0.5, 0.17],
	light: 14,
	range: 13,
	flame: 14,
	radius: 0.09,
	burns: { Night: 0.75, Dusk: 0.85, Dawn: 0.2 },
} as const;

/** The lanterns' fire, which follows the look, and which a bake of the bounce light turns up whole. */
export interface LanternFire extends MoodSkies {
	/** How much of its full light the fire gives now, from 0 to 1. */
	readonly burn: number;
	/** Burns at its full light until the next look. */
	light(): void;
	/**
	 * What a bake counts of the flame's own glow: none, since the light at its place holds it, and a
	 * ray that met so small and bright a ball would make its probe far too bright.
	 */
	glow(material: Material | undefined): readonly [number, number, number] | undefined;
}

/**
 * How far around a flame the bake lets its light through, in meters: the lantern's own stone, which
 * casts no shadow of the flame on the screen either.
 */
export const LANTERN_STONE = 0.9;

/** Lights a flame in each lantern, dark until a look calls for them. */
export function createLanternFire(
	{ scene, geometry, materials }: Pick<SketchContext, 'scene' | 'geometry' | 'materials'>,
	flames: readonly (readonly [number, number, number])[],
): LanternFire {
	const { color, range, radius } = LANTERN_FIRE;
	const glow = materials.standard({ color: '#000000', emissive: color, emissiveIntensity: 0 });
	const flame = geometry.sphere({ radius, widthSegments: 12, heightSegments: 8 });
	// The lanterns share one pattern, so they take one of the engine's places for light pictures.
	const { pattern } = lanternLight();
	const lights = flames.map((position) => {
		scene.createMesh({
			mesh: flame,
			material: glow,
			position,
			castShadows: false,
			receiveShadows: false,
		});
		return scene.createPointLight({ position, color, intensity: 0, range, map: pattern });
	});
	let burn = 0;
	const show = (share: number): void => {
		burn = share;
		glow.set({ emissiveIntensity: LANTERN_FIRE.flame * share });
		for (const light of lights) light.setIntensity(LANTERN_FIRE.light * share);
	};
	return {
		get burn() {
			return burn;
		},
		light: () => show(1),
		glow: (material) => (material === glow ? [0, 0, 0] : undefined),
		setLook: (look) => {
			let share = 0;
			for (const [mood, burns] of Object.entries(LANTERN_FIRE.burns))
				share += burns * moodShare(look, mood as keyof typeof LANTERN_FIRE.burns);
			show(share);
		},
	};
}
