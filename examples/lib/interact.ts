// Always-on interaction for the demos. Each demo runs by itself and takes the user's input at any
// moment, with no switch:
//
// - The camera: orbit controls from @null3d/controls. The sketch's own camera motion runs until
//   the user's first camera gesture: a drag with any button or one finger, the wheel, a pinch, or,
//   in a demo that gives the camera the keys, a movement key. From then on, the user owns the
//   camera for the rest of the visit, and the scene goes on moving. Until then, the controls'
//   target follows the point that the scripted camera looks at, so the hand-over never jumps.
// - Steering: in a demo with something to lead, the pointer points at a plane. A mouse points by
//   hovering, with no button held, since a drag turns the camera. A finger points by tapping, since
//   a one-finger drag turns the camera. A click points too. The engine has no signal for a pointer
//   that leaves the canvas, so after a few seconds with no pointer movement the steered object eases
//   back to its scripted path.
//
// With no input, as in hold mode and the image tests, nothing here moves anything: the camera stays
// where the sketch puts it, and `steer` returns the scripted value unchanged.

import {
	createOrbitControls,
	type OrbitControls,
	type OrbitControlsOptions,
} from '@null3d/controls';
import {
	math,
	type OrthographicCamera,
	type PerspectiveCamera,
	quat,
	type RaycastHit,
	type SketchContext,
	type Vec3Like,
	vec3,
} from '@null3d/engine';

/** Seconds with no pointer movement before the steered object eases back to its scripted path. */
export const IDLE = 3;
/** How fast steering eases in and out, for math.damp. */
const EASE = 3;
/** How fast the eased point follows the pointer, for the same share of the gap as math.damp. */
const FOLLOW = 12;
/** How far a press may move, in CSS pixels, and still point: the engine's own limits for a click. */
const MOUSE_SLOP = 2;
const FINGER_SLOP = 10;

/**
 * The pointer's easing: a point that glides after the pointer, and how much the pointer steers. A
 * demo's `Interaction` steps it in each frame, and a test can step it the same way without input.
 */
export class PointerEase {
	/** Where the pointer last pointed, eased so that the steered object glides. */
	readonly point = vec3.create();
	/** How much the pointer steers, from 0 (the scripted path) to 1 (the pointed point). */
	steering = 0;
	/** Seconds since the pointer last pointed. */
	idle = IDLE;

	/**
	 * Moves the easing on by a frame of `dt` seconds. `hit` is the place that the pointer last
	 * pointed at, and `pointed` is true when it pointed there in this frame.
	 */
	step(hit: Vec3Like, pointed: boolean, dt: number): void {
		if (pointed) {
			// The first point of a new steer takes the pointer's place at once; later ones glide.
			if (this.steering < 0.01) vec3.copy(this.point, hit);
			this.idle = 0;
		} else this.idle += dt;
		// Close a share of the gap that suits the frame's step, as math.damp does for one number.
		vec3.lerp(this.point, this.point, hit, 1 - Math.exp(-FOLLOW * dt));
		const goal = this.idle < IDLE ? 1 : 0;
		const steering = math.damp(this.steering, goal, EASE, dt);
		this.steering = goal === 0 && steering < 0.001 ? 0 : steering;
	}

	/** Moves `scripted` in place toward the eased point, by how much the pointer steers. */
	steer<T extends Vec3Like>(scripted: T): T {
		return vec3.lerp(scripted, scripted, this.point, this.steering);
	}
}

/** Options for `interact`: the orbit controls' options, with what the pointer steers. */
export interface InteractOptions extends OrbitControlsOptions {
	/**
	 * The point that the scripted camera looks at. The sketch may change it in place each frame.
	 * The controls orbit it from the user's first gesture.
	 */
	target: Vec3Like;
	/**
	 * The height of the level plane that the pointer points at. A demo with nothing to steer leaves
	 * it and `planeZ` out.
	 */
	groundY?: number;
	/** Or the z of an upright plane that faces +Z, for a demo whose objects face the camera. */
	planeZ?: number;
	/** True to point at the scene's surfaces through a raycast, and at the plane where it hits none. */
	surfaces?: boolean;
	/** The box that keeps the pointed point: its lowest x, y and z, then its highest. */
	bounds?: readonly [number, number, number, number, number, number];
	/** The lowest height that the user's camera may have at a place, as over land with hills. */
	floor?: (x: number, z: number) => number;
	/**
	 * True gives the camera the keys too: W, A, S and D pan it, and turn it while Shift, Control or
	 * Meta is down, and R and F raise and lower it. The default is false, which leaves the keys to
	 * the sketch.
	 */
	keyboard?: boolean;
	/** How fast R and F raise and lower the camera, in meters a second. The default is 7. */
	riseSpeed?: number;
}

/** A demo's camera controls and pointer steering. `interact` makes one. */
export class Interaction {
	/** The orbit controls, which turn the camera from the user's first gesture. */
	readonly controls: OrbitControls;
	private readonly ease = new PointerEase();
	/** How far, in CSS pixels, the pointer has moved since its last press. */
	private travel = 0;
	/** The corners of the box that keeps the pointed point. */
	private readonly low = vec3.create();
	private readonly high = vec3.create();
	private readonly hit: RaycastHit = {
		object: null,
		instance: -1,
		point: vec3.create(),
		normal: vec3.create(),
		distance: 0,
		triangle: -1,
	};
	private readonly ray = { origin: vec3.create(), direction: vec3.create() };
	/** The camera's position. A plain array keeps the full precision of large-world mode. */
	private readonly position = vec3.create();
	private handedOver = false;
	/** How fast R and F raise and lower the camera, in meters a second. */
	private readonly riseSpeed: number;

	constructor(
		private readonly ctx: SketchContext,
		private readonly camera: PerspectiveCamera | OrthographicCamera,
		private readonly options: InteractOptions,
	) {
		// The controls turn the camera toward the target as they start: put it back where the sketch
		// had it, so that the scripted camera keeps its exact pose.
		const { position } = this;
		const rotation = quat.create();
		camera.getPosition(position);
		camera.getRotation(rotation);
		this.riseSpeed = options.riseSpeed ?? 7;
		this.controls = createOrbitControls(ctx, camera, {
			enableDamping: true,
			...(options.keyboard && !options.keys
				? { keys: { LEFT: 'KeyA', RIGHT: 'KeyD', UP: 'KeyW', BOTTOM: 'KeyS' } }
				: {}),
			...options,
		});
		if (options.keyboard) this.controls.listenToKeyEvents();
		camera.setPosition(position[0], position[1], position[2]);
		camera.setRotation(rotation[0], rotation[1], rotation[2], rotation[3]);
		const bounds = options.bounds ?? [
			-Infinity,
			-Infinity,
			-Infinity,
			Infinity,
			Infinity,
			Infinity,
		];
		vec3.set(this.low, bounds[0], bounds[1], bounds[2]);
		vec3.set(this.high, bounds[3], bounds[4], bounds[5]);
	}

	/** True once the user has taken the camera. Until then the sketch moves it. */
	get userCamera(): boolean {
		return this.handedOver;
	}

	/** Where the pointer last pointed, eased so that the steered object glides. */
	get point() {
		return this.ease.point;
	}

	/** How much the pointer steers, from 0 (the scripted path) to 1 (the pointed point). */
	get steering(): number {
		return this.ease.steering;
	}

	/**
	 * Reads the frame's input: hands the camera over at the user's first gesture, moves it from then
	 * on, and follows the pointer. Call it once per frame, after the scripted camera has moved.
	 */
	update(dt: number): void {
		const { input } = this.ctx;
		const { pointer } = input;
		const { controls, options } = this;
		if (input.wasPressed('Mouse0') || input.wasPressed('Mouse1') || input.wasPressed('Mouse2'))
			this.travel = 0;
		this.travel += Math.abs(pointer.dragDx) + Math.abs(pointer.dragDy);
		const slop = pointer.isTouch ? FINGER_SLOP : MOUSE_SLOP;
		const key = options.keyboard === true && this.keysDown();
		if (!this.handedOver) {
			vec3.copy(controls.target, options.target);
			if (this.travel > slop || pointer.wheel !== 0 || input.touches.length > 1 || key) {
				this.handedOver = true;
				controls.autoRotate = false;
			}
		}
		if (this.handedOver) {
			if (options.keyboard === true) this.rise(dt);
			controls.update(dt);
			this.stayOver();
		} else if (controls.autoRotate) controls.update(dt);
		if (options.groundY === undefined && options.planeZ === undefined) return;

		const hovered =
			!pointer.isTouch && pointer.buttons === 0 && (pointer.dx !== 0 || pointer.dy !== 0);
		const tapped = input.wasReleased('Mouse0') && this.travel <= slop;
		this.ease.step(this.hit.point, (hovered || tapped) && this.aim(pointer.x, pointer.y), dt);
	}

	/** Moves `scripted` in place toward the pointed point, by how much the pointer steers. */
	steer<T extends Vec3Like>(scripted: T): T {
		return this.ease.steer(scripted);
	}

	/**
	 * Moves the user's camera and its target together, for a target that travels on, such as a car.
	 * Before the hand-over the sketch moves the camera, and this does nothing.
	 */
	shift(dx: number, dy: number, dz: number): void {
		if (!this.handedOver) return;
		const { target } = this.controls;
		vec3.set(target, target[0] + dx, target[1] + dy, target[2] + dz);
		const { position } = this;
		this.camera.getPosition(position);
		this.camera.setPosition(position[0] + dx, position[1] + dy, position[2] + dz);
	}

	/** True while a key that moves the camera is down. */
	private keysDown(): boolean {
		const { input } = this.ctx;
		const { keys } = this.controls;
		return (
			input.isDown(keys.LEFT) ||
			input.isDown(keys.RIGHT) ||
			input.isDown(keys.UP) ||
			input.isDown(keys.BOTTOM) ||
			input.isDown('KeyR') ||
			input.isDown('KeyF')
		);
	}

	/** Raises or lowers the camera and its target with R and F. */
	private rise(dt: number): void {
		const { input } = this.ctx;
		let rise = 0;
		if (input.isDown('KeyR')) rise += 1;
		if (input.isDown('KeyF')) rise -= 1;
		if (rise !== 0) this.shift(0, rise * this.riseSpeed * dt, 0);
	}

	/** Lifts the user's camera to the floor where it went under it, and looks at the target again. */
	private stayOver(): void {
		const { camera, position, options } = this;
		if (!options.floor) return;
		camera.getPosition(position);
		const [x, y, z] = position as unknown as readonly [number, number, number];
		const floor = options.floor(x, z);
		if (y >= floor) return;
		const { target } = this.controls;
		camera.setPosition(x, floor, z);
		camera.lookAt(target[0], target[1], target[2]);
	}

	/** Finds the point under the canvas point, into the hit's point. False when there is none. */
	private aim(x: number, y: number): boolean {
		const { ray, hit, options } = this;
		const { origin, direction } = ray;
		this.camera.screenToRay(x, y, ray);
		if (!(options.surfaces && this.ctx.scene.raycast(origin, direction, undefined, hit))) {
			const axis = options.planeZ === undefined ? 1 : 2;
			const along = ((options.planeZ ?? options.groundY ?? 0) - origin[axis]) / direction[axis];
			if (!(along > 0 && Number.isFinite(along))) return false;
			vec3.scaleAndAdd(hit.point, origin, direction, along);
		}
		vec3.max(hit.point, vec3.min(hit.point, hit.point, this.high), this.low);
		return true;
	}
}

/**
 * Limits for a demo that stands on level ground round the world's origin: the camera stays over the
 * ground, a pan slides along it and never sinks under it, and the view stays near the origin.
 */
export const grounded = (maxDistance: number) =>
	({
		maxPolarAngle: Math.PI * 0.49,
		screenSpacePanning: false,
		maxDistance,
		maxTargetRadius: maxDistance / 2,
	}) as const;

/**
 * Limits for a demo whose scripted camera travels over land with hills: the user's camera stays 1 m
 * over the land, a pan slides along the land, and the target stays within `reach` of the origin.
 */
export const overLand = (
	land: (x: number, z: number) => number,
	maxDistance: number,
	reach: number,
) =>
	({
		floor: (x: number, z: number) => land(x, z) + 1,
		screenSpacePanning: false,
		maxDistance,
		maxTargetRadius: reach,
	}) as const;

/**
 * Gives a demo's camera orbit controls that take over at the user's first gesture, and, with a
 * plane, a point that the pointer steers. Call `update(dt)` in each frame.
 */
export const interact = (
	ctx: SketchContext,
	camera: PerspectiveCamera | OrthographicCamera,
	options: InteractOptions,
): Interaction => new Interaction(ctx, camera, options);
