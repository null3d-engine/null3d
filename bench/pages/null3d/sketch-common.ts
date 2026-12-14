// What every null3d benchmark sketch shares: its object count from its own module address, the
// view (background, sun, ambient light and camera) from the shared scene module, a camera that
// follows a path, and the quality reports that a page's trace records. A sketch poses its scene at
// the sketch time, which hold mode steps to the held time.
import {
	type Camera,
	type PerspectiveCamera,
	type Quality,
	quat,
	type SketchContext,
} from '@null3d/engine';
import {
	BACKGROUND,
	CAMERA,
	type OutArray,
	type SceneLights,
	SHADOWS,
	VIEW_LIGHTS,
} from '../../scenes/spec';

/** Reads the object count `n` from the sketch module's address, where the page harness puts it. */
export function readCount(moduleUrl: string): number {
	return Number(new URL(moduleUrl).searchParams.get('n') ?? '0');
}

/**
 * Reads the sun's shadow cascades from the sketch module's address, where the page harness puts
 * them when the page asks for shadows, or 0 for none.
 */
export function readShadows(moduleUrl: string): number {
	return Number(new URL(moduleUrl).searchParams.get('shadows') ?? '0');
}

/** How a benchmark scene's view draws, where it differs from its three.js twin's. */
export interface ViewOptions {
	/** The sun's shadow cascades at the benchmark scenes' shadow size, or 0, the default, for none. */
	cascades?: number;
	/**
	 * True keeps the quality preset's render scale range and the engine's choice of the frame-budget
	 * governor, as an app does, so a phone or tablet holds its frame rate with dynamic resolution.
	 */
	dynamicResolution?: boolean;
	/**
	 * How far a shadow-casting sun's one shadow map reaches, in meters, for a scene with no
	 * cascades. Undefined follows the engine's automatic distance, which reaches the farthest
	 * visible receiver. A scene names it to match its three.js twin, as S6 does.
	 */
	shadowDistance?: number;
}

/**
 * Reads the frames between two draws of a far shadow cascade from the sketch module's address,
 * where the page harness puts them when the page asks, or undefined for the quality preset's.
 */
export function readFarInterval(moduleUrl: string): number | undefined {
	const far = new URL(moduleUrl).searchParams.get('far');
	return far === null ? undefined : Number(far);
}

/**
 * Whether the sketch module's address turns the quality governor on or off, where the page harness
 * puts the page's `?governor=`, or null for the engine's choice for the device.
 */
export function readGovernor(moduleUrl: string): boolean | null {
	const governor = new URL(moduleUrl).searchParams.get('governor');
	return governor === null ? null : governor === 'on';
}

/**
 * The render scale that a sketch holds, where the page harness puts `renderScale` for a page with
 * `?renderScale=`, or null for the preset's range and the governor's steps.
 */
export function readPinnedScale(moduleUrl: string): number | null {
	const scale = new URL(moduleUrl).searchParams.get('renderScale');
	return scale === null ? null : Number(scale);
}

/**
 * Sets the quality switches that a sketch's own address names: the governor, which `?governor=`
 * turns on or off, and a pinned render scale, which holds one scale and turns the governor off so
 * no step can move it. Every benchmark sketch that lets the scale move uses this one path, so none
 * can drop one of the two switches.
 */
export function applyQualitySwitches(quality: Quality, moduleUrl: string): void {
	const governor = readGovernor(moduleUrl);
	if (governor !== null) quality.set({ governor });
	const pinned = readPinnedScale(moduleUrl);
	if (pinned !== null)
		quality.set({ minRenderScale: pinned, maxRenderScale: pinned, governor: false });
}

/**
 * Sets the background, the sun and the ambient light, and makes the active camera. The three.js
 * twins draw with no tone mapping, three.js's default, so the null3D pages turn off the engine's
 * default curve. The twins also draw every pixel of the canvas and never lighten their shadows,
 * so the null3D pages keep the render scale at 1 and turn off the quality governor, unless the
 * scene asks for dynamic resolution.
 */
export function setUpView(
	{ scene, post, quality }: SketchContext,
	{ sun, ambient }: SceneLights = VIEW_LIGHTS,
	background: string = BACKGROUND,
	{ cascades = 0, dynamicResolution = false, shadowDistance }: ViewOptions = {},
): PerspectiveCamera {
	post.set({ toneMapping: 'none' });
	if (!dynamicResolution) quality.set({ minRenderScale: 1, governor: false });
	scene.setBackground(background);
	const { mapSize, distance } = SHADOWS;
	const shadow =
		cascades > 0
			? { cascades, mapSize, distance }
			: shadowDistance !== undefined
				? { distance: shadowDistance }
				: undefined;
	scene.createDirectionalLight({
		direction: sun.direction,
		color: sun.color,
		intensity: sun.intensity,
		castShadows: sun.castShadows === true || cascades > 0,
		...(shadow ? { shadow } : {}),
	});
	scene.createAmbientLight({ color: ambient.color, intensity: ambient.intensity });
	const camera = scene.createPerspectiveCamera({
		fov: CAMERA.fov,
		near: CAMERA.near,
		far: CAMERA.far,
	});
	scene.setActiveCamera(camera);
	return camera;
}

/**
 * Moves a camera along a path of the shared scene module. It allocates nothing per call, and it
 * copies the path's position into `copyTo` when the caller gives an array, so a step that reads the
 * camera's position takes no fraction. The browser
 * boxes each fraction passed to a call that it does not inline, and it may never inline `lookAt`
 * into a function that runs once per frame. So the rotation comes from the quaternion helper, which
 * reads arrays, and goes to `setRotation`, which is as small as `setPosition`. A camera looks down
 * its -Z axis, so the helper gets the target as its eye.
 */
export function followPath(
	camera: Camera,
	path: (t: number, outPosition: OutArray, outTarget: OutArray) => void,
	copyTo?: Float64Array,
): (t: number) => void {
	const position = new Float64Array(3);
	const target = new Float64Array(3);
	const rotation = quat.create();
	return (t) => {
		path(t, position, target);
		// A step that reads the camera's position takes it here, where no fraction crosses a call.
		copyTo?.set(position);
		quat.lookAt(rotation, target, position);
		camera.setPosition(position[0] as number, position[1] as number, position[2] as number);
		camera.setRotation(
			rotation[0] as number,
			rotation[1] as number,
			rotation[2] as number,
			rotation[3] as number,
		);
	};
}

/** The name of the message in which a sketch hands its page the count of the frames it stepped. */
export const FRAMES_MESSAGE = 'bench-frames';

/**
 * With the `frames` switch in the sketch module's address, hands the page a shared count of the
 * frames the sketch steps, and returns the count to raise once per frame, or undefined without the
 * switch. A tool reads the count on the page: on a software GPU the display's frames outrun the
 * frames the engine computes and draws, so only this count divides the workers' work by frame.
 * Raising it allocates nothing.
 */
export function frameCount({ page }: SketchContext, moduleUrl: string): Int32Array | undefined {
	if (!new URL(moduleUrl).searchParams.has('frames')) return undefined;
	const count = new Int32Array(new SharedArrayBuffer(4));
	page.post(FRAMES_MESSAGE, count);
	return count;
}

/**
 * The name of the message in which a sketch tells its page the render scale and how many quality
 * steps it has seen, for the page's trace of each second.
 */
export const QUALITY_MESSAGE = 'bench-quality';

/**
 * Tells the page the render scale and the count of quality steps, now and after each change. It
 * returns a function to call once per frame, which allocates nothing unless the scale changed.
 */
export function watchQuality({ quality, page }: SketchContext): () => void {
	// Dynamic resolution: the render scale, where the engine has one. Without it, every frame draws
	// the whole canvas, at scale 1.
	const scaled = quality as Quality & { readonly renderScale?: number };
	let scale = scaled.renderScale ?? 1;
	// The quality governor's steps: each step of the render scale, and each change of a live setting
	// that `quality.onChange` reports.
	let steps = 0;
	const report = () => page.post(QUALITY_MESSAGE, [scale, steps]);
	quality.onChange(() => {
		steps++;
		report();
	});
	report();
	return () => {
		const now = scaled.renderScale ?? 1;
		if (now === scale) return;
		scale = now;
		steps++;
		report();
	};
}
