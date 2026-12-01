// The contract between the homepage sketch and each part of its scene. A stage builds one stop's
// objects and updates them from the frame's values. The sketch builds the first stage before the
// first frame and the others after it, each hidden until its pipelines are ready.
import type { DirectionalLight, FogOptions, PerspectiveCamera, SketchContext } from '@null3d/engine';
import type { Sound } from '@null3d/sound';
import type { Pose } from '../lib/types.ts';
import type { Layout } from './world.ts';

/** What every stage reads each frame. Stages read it; only the sketch writes it. */
export interface Frame {
	/** Scene time in seconds. It stops under reduced motion. */
	t: number;
	/** The frame's step in seconds, 0 under reduced motion. */
	dt: number;
	/** The eased scroll position, from 0 to 1. */
	u: number;
	/** From 0 at night to 1 by day, eased when the visitor flips the mode. */
	day: number;
	/** The hour that the sky draws this frame, from 0 to 24. */
	hour: number;
	pose: Pose;
	/** How far each stop is on screen, from 0 to 1, in the order of `BEATS`. */
	presence: Float32Array;
	/** The camera's world position this frame. */
	eye: Float32Array;
	reducedMotion: boolean;
	/** True on a canvas narrower than the wide layout's breakpoint. */
	narrow: boolean;
}

/** The values a stage shares with the sketch and the stages after it. */
export interface StageContext {
	ctx: SketchContext;
	camera: PerspectiveCamera;
	/** The main directional light: the sun by day and the moon at night. */
	sun: DirectionalLight;
	/** The city's haze, which a stage that changes the fog puts back when the visitor leaves it. */
	fog: Readonly<FogOptions>;
	/** The city's generated layout, made once and kept between visits. */
	layout(): Promise<Layout>;
	/** True while the device gets the light scene: fewer cars, buildings, lamps and park exhibits. */
	readonly lite: boolean;
	/** Data the sketch keeps between visits: made on a miss, returned as bytes on a hit. */
	cached(key: string, make: () => Promise<Uint8Array> | Uint8Array): Promise<Uint8Array>;
	/**
	 * The sketch's one sound system, which hears from the camera. The first call makes it. The page
	 * starts the audio on the visitor's first input, and loads no file before then.
	 */
	sound(): Promise<Sound>;
	/** Tells the page that a stage's objects are showing. */
	shown(name: string): void;
}

export interface Stage {
	readonly name: string;
	/** Shows the stage's objects once their pipelines are built. */
	show(): void;
	/**
	 * Moves the camera's eye out of the stage's solid objects, before the camera aims at its focus.
	 * The eye is a world position that the call may change in place.
	 */
	constrain?(eye: Float32Array): void;
	update?(frame: Frame): void;
	/** After transforms: particle systems and anything that follows the camera. */
	lateUpdate?(frame: Frame): void;
	/**
	 * A tap on the canvas, as a world ray. Returns true when the stage used it, so later stages
	 * do not see it.
	 */
	tap?(origin: Float32Array, direction: Float32Array, frame: Frame): boolean;
	/** A message from the page that names this stage, such as the agent stop's typed code. */
	message?(type: string, data: unknown): void;
}

export type StageFactory = (sc: StageContext) => Promise<Stage>;
