// The shapes that the page and the scene share: the day and night mode, the camera stops and
// poses, the messages between the page and the sketch, and the globals that the head script and
// the test scripts read.

export type Vec3 = [number, number, number];

// ---- Day and night -------------------------------------------------------------------------

export type ModeChoice = 'system' | 'day' | 'night';
export type DayNight = 'day' | 'night';

export interface ModeChange {
	choice: ModeChoice;
	target: DayNight;
	changed: boolean;
}

export interface Mode {
	readonly choice: ModeChoice;
	readonly target: DayNight;
	/** The eased value, from 0 at night to 1 by day. */
	readonly day: number;
	set(next: ModeChoice): void;
	/** Returns a function that removes the listener. */
	onChange(fn: (change: ModeChange) => void): () => void;
	/** Advances a flip by dt seconds and returns the eased value. */
	step(dt: number): number;
}

// ---- The walk and the camera ---------------------------------------------------------------

/** The camera pose that a stop asks for. The walk blends two of them. */
export interface BeatPose {
	focus: readonly [number, number, number];
	dist: number;
	yaw: number;
	pitch: number;
	fov?: number;
	/** How far the camera lifts in the middle of a move away from this stop. */
	arc?: number;
}

/** A named stop on the walk. `wide` and `phone` are its scroll positions, from 0 to 1. */
export interface Beat {
	key: string;
	wide: number;
	phone?: number;
	pose: BeatPose;
}

/** The blended camera pose for the current scroll position. */
export interface Pose {
	focus: Vec3;
	dist: number;
	yaw: number;
	pitch: number;
	fov: number;
	/** The stop the camera is leaving, and how far it is towards the next one. */
	segment: number;
	s: number;
	/** How far each stop is on screen, from 0 to 1. */
	presence: Float32Array;
}

// ---- Messages between the page and the sketch ----------------------------------------------

/**
 * The view the page sends the sketch when it changes: the scroll position, the drag's offsets and
 * the day and night target. Numbers only, so a message is one small typed array.
 */
export const VIEW = { u: 0, yaw: 1, pitch: 2, day: 3, length: 4 } as const;

/** What the sketch reports to the page once, for the device tests and the start report. */
export interface SceneInfo {
	preset: string;
	tier: string;
	threaded: boolean;
	/** True while the device draws the light scene. */
	lite: boolean;
}

// ---- The start report and the globals -----------------------------------------------------

/** Why the page shows its poster in place of the scene. */
export type SceneOffReason =
	| 'crashed'
	| 'no-webgl2'
	| 'save-data'
	| 'unsupported'
	| 'start-failed'
	| 'failed'
	| 'reduced-data'
	/** The frames stayed under about 12 a second in the lowest tier, so the posters show instead. */
	| 'too-slow';

export type SceneState = 'off' | 'loading' | 'ready' | 'static';

/** The page's own measurements, which the device test script reads. */
export interface SiteReport {
	/** Milliseconds from navigation start. */
	posterShown: number | null;
	engineStarted: number | null;
	firstFrame: number | null;
	canvasShown: number | null;
	sceneOff: SceneOffReason | null;
	errors: string[];
	scene: SceneInfo | null;
	load: Record<string, unknown> | null;
	/** The engine's WebAssembly memory in MiB, measured once the later stages have built. */
	memoryMiB: number | null;
	stages: Record<string, number>;
	/** The park exhibits that have loaded, by key. */
	park: string[];
}

export interface SiteStatus {
	state: SceneState;
	report: SiteReport;
	mode: Mode;
	reducedMotion: () => boolean;
	/** Scrolls to a stop by its key, for the test scripts: `hero`, or `hero@0.5` between stops. */
	stops: readonly string[];
}

/** The reasons the head script turns the scene off before this module loads. */
export type HeadSceneOff = 'crashed' | 'no-webgl2' | 'save-data';

declare global {
	interface Window {
		/** Set by the head script when the scene must not start. */
		__sceneOff?: HeadSceneOff;
		/** Set by the head script: stops its own late-arrival timer. */
		__claimArrival?: () => void;
		/** Set by the head script: points the poster at this colour mode's and screen's picture. */
		__poster?: (img: HTMLImageElement) => void;
		/** For the test scripts. */
		__site?: SiteStatus;
	}
	interface Navigator {
		/** Not in every browser. */
		readonly deviceMemory?: number;
		readonly connection?: { readonly saveData?: boolean; readonly effectiveType?: string };
	}
}
