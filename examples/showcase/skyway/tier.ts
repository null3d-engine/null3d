// How Skyway turns its lowest quality tier's cuts on and off. The scene gives it the parts that
// change and the HUD that holds the visitor's fog, shaft and rain wishes; the cuts switch on with
// the tier and give those wishes back when the tier leaves, or when the visitor presses a switch
// that the tier keeps off.
import type { DirectionalLight, LocalFogVolumeOptions, Texture } from '@null3d/engine';
import type { Stage } from '../../lib/stage';
import type { City } from './city';
import type { Reflection } from './reflection';
import type { SkywayWet } from './wet';

/** How far from the camera the towers cast shadows, in meters. */
export const SHADOW_DISTANCE = 700;
/** How far the sun's shadows reach in the lowest tier, in meters: near the camera alone. */
export const LOWEST_SHADOW_DISTANCE = 260;
/** The sun's shadow cascades on the four presets. */
export const SHADOW_CASCADES = 3;
/** The sun's shadow cascades in the lowest tier: its single near cascade alone. */
export const LOWEST_SHADOW_CASCADES = 1;
/** The sun's angular size, which softens a shadow as its distance from its caster grows. */
export const SUN_ANGULAR_SIZE = 0.0093;
/** The screen-space reflections' look, which the four presets draw and the tier leaves out. */
export const SSR_LOOK = { maxDistance: 260, thickness: 2, maxRoughness: 0.4, intensity: 1 };
/** The lens marks that the four presets draw, which the lowest tier leaves out. */
export const LENS_MARKS = { aberration: 0.8, streak: 0.45, grain: 0.035 };

/** The sun's shadow settings at a tier start or outside the tier. */
export function skywaySunShadow(lowest: boolean) {
	return {
		distance: lowest ? LOWEST_SHADOW_DISTANCE : SHADOW_DISTANCE,
		cascades: lowest ? LOWEST_SHADOW_CASCADES : SHADOW_CASCADES,
		normalBias: 1.5,
		bias: 1,
		angularSize: lowest ? 0 : SUN_ANGULAR_SIZE,
	};
}

/** The post look that the scene starts with, or the four presets' look through the tier. */
export function skywayPostLook(lowest: boolean, reflections: boolean) {
	return {
		toneMapping: 'agx-punchy' as const,
		ssr: reflections && !lowest ? SSR_LOOK : (false as const),
		bloom: { intensity: 0.55, threshold: 1 },
		ao: { radius: 1.4 },
		// The lanes and the hovering camera move fast, so the traffic smears along its path. The
		// lowest tier leaves the blur out.
		...(lowest ? {} : { motionBlur: { shutter: 0.5 } }),
	};
}

/** The lens marks' values: none in the tier, none with the lens off, else the presets' marks. */
export function skywayLensMarks(lowest: boolean, lensOff: boolean) {
	return {
		aberration: lowest || lensOff ? 0 : LENS_MARKS.aberration,
		streak: lowest || lensOff ? 0 : LENS_MARKS.streak,
		grain: lowest || lensOff ? 0 : LENS_MARKS.grain,
	};
}

/** What the tier's post callback writes to the post settings and the lens marks. */
export function skywayTierPost(lowest: boolean, reflections: boolean, lensOff: boolean) {
	return {
		post: lowest
			? { motionBlur: false as const, localExposure: false as const, ssr: false as const }
			: { motionBlur: { shutter: 0.5 }, ssr: reflections ? SSR_LOOK : (false as const) },
		marks: lowest
			? { aberration: 0, streak: 0, grain: 0, speedBlur: 0 }
			: skywayLensMarks(false, lensOff),
	};
}

/** Writes the local exposure's values unless the tier draws none; true when it wrote them. */
export function updateLocalExposure(
	lowest: boolean,
	share: number,
	local: { shadows: number; highlights: number },
): boolean {
	if (lowest) return false;
	local.shadows = 0.85 - 0.15 * share;
	local.highlights = 1 - 0.15 * share;
	return true;
}

/** The HUD's fog, shaft and rain switches, and how the scene answers them. */
export interface TierHud {
	readonly on: Readonly<Record<string, boolean>>;
	set(id: string, on: boolean): void;
}

/** What the tier cuts, and what gives the visitor's wishes back. */
export interface TierTargets {
	readonly stage: Pick<Stage, 'show' | 'setShafts' | 'setAerialPerspective' | 'setVolumes'>;
	readonly sun: Pick<DirectionalLight, 'setShadow'>;
	readonly wet: Pick<SkywayWet, 'setRain'>;
	readonly reflection: Pick<Reflection, 'setEnabled'>;
	readonly city: Pick<City, 'setCarMirror'>;
	readonly hud: TierHud;
	/** The aerial perspective factor that the four presets use. */
	readonly aerialPerspective: number;
	/** The sun's angular size that the four presets use, which softens their shadow edges. */
	readonly sunAngularSize: number;
	/** How far the sun's shadows reach on the four presets, in meters. */
	readonly shadowDistance: number;
	/** How far the sun's shadows reach in the tier, in meters. */
	readonly lowestShadowDistance: number;
	/** The sun's shadow cascades on the four presets. */
	readonly shadowCascades: number;
	/** The sun's shadow cascades in the tier. */
	readonly lowestShadowCascades: number;
	/** Shows or hides the weather particles and the hero car's rain. */
	rain?(on: boolean): void;
	/** The local mist boxes that the four presets draw. */
	mist(): readonly LocalFogVolumeOptions[];
	/** Turns the scene's own post effects on or off with the tier. */
	post?(lowest: boolean): void;
	/** Re-posts the HUD after a tier change, so its fog, shaft and rain buttons match the scene. */
	refresh?(): void;
}

/** The scene's lowest-tier cuts and the visitor's saved fog, shaft and rain wishes. */
export class TierCuts {
	private lowestNow: boolean;
	private savedFog = true;
	private savedShafts = true;
	private savedRain = true;
	/** True while the tier gives back the visitor's own settings. */
	private restoring = false;

	constructor(
		private readonly targets: TierTargets,
		lowest: boolean,
	) {
		this.lowestNow = lowest;
	}

	/** True while the lowest quality tier's cuts are on. */
	get lowest(): boolean {
		return this.lowestNow;
	}

	/**
	 * Applies the tier's cuts or gives the visitor's settings back. `rain` is the wetness that the
	 * surfaces have outside the tier, from 0 for dry to 1 for soaked.
	 */
	apply(lowest: boolean, rain: number): void {
		this.lowestNow = lowest;
		const { stage, sun, wet, reflection, city, hud } = this.targets;
		if (lowest) {
			this.savedFog = hud.on.fog === true;
			this.savedShafts = hud.on.shafts === true;
			this.savedRain = hud.on.rain === true;
			if (this.savedFog) hud.set('fog', false);
			if (this.savedShafts) hud.set('shafts', false);
			if (this.savedRain) hud.set('rain', false);
			stage.show('fog', false);
			stage.setShafts(false);
			stage.setAerialPerspective(0);
			stage.setVolumes([]);
			sun.setShadow({
				angularSize: 0,
				distance: this.targets.lowestShadowDistance,
				cascades: this.targets.lowestShadowCascades,
			});
			wet.setRain(0);
			reflection.setEnabled(false);
			this.targets.rain?.(false);
			this.targets.post?.(true);
		} else {
			stage.setAerialPerspective(this.targets.aerialPerspective);
			stage.setVolumes(this.targets.mist());
			sun.setShadow({
				angularSize: this.targets.sunAngularSize,
				distance: this.targets.shadowDistance,
				cascades: this.targets.shadowCascades,
			});
			const mirror: Texture | undefined = reflection.setEnabled(true);
			if (mirror) city.setCarMirror(mirror);
			wet.setRain(rain);
			this.restoring = true;
			try {
				if (this.savedFog) hud.set('fog', true);
				if (this.savedShafts) hud.set('shafts', true);
				if (this.savedRain) hud.set('rain', true);
			} finally {
				this.restoring = false;
			}
			this.targets.rain?.(this.savedRain);
			this.targets.post?.(false);
		}
		this.targets.refresh?.();
	}

	/** Answers the fog button, keeping the air off while the tier lasts. */
	fog(on: boolean): void {
		const { stage, hud } = this.targets;
		if (this.lowestNow) {
			stage.show('fog', false);
			if (on) hud.set('fog', false);
		} else stage.show('fog', on);
	}

	/** Answers the rain button, keeping the weather particles off while the tier lasts. */
	rain(on: boolean): void {
		if (this.lowestNow) {
			this.targets.rain?.(false);
			if (on) this.targets.hud.set('rain', false);
		} else this.targets.rain?.(on);
	}

	/** Answers the shafts button, keeping them off while the tier lasts. */
	shafts(on: boolean): void {
		const { stage, hud } = this.targets;
		if (this.lowestNow) {
			stage.setShafts(false);
			if (on) hud.set('shafts', false);
		} else {
			// A press that turns the shafts on brings the fog back with them, as the shared switch
			// does. A tier exit gives back the visitor's own state instead.
			if (on && !this.restoring && hud.on.fog === false) hud.set('fog', true);
			stage.setShafts(on);
		}
	}
}
