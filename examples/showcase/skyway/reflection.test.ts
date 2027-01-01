// The road's mirror turns the camera about the road's plane, and draws its image upside down, which
// the ground's texture coordinates undo. These checks hold the turn to that: the mirror looks where
// the camera's view reflects to, keeps the camera's right on the right, and turns the camera's up
// over, so an image that the ground reads with its height turned about the middle lands upright.
import { expect, test } from 'bun:test';
import { type QuatLike, quat, type Texture, type Vec3Like, vec3 } from '@null3d/engine';
import { createReflection, mirrorTurn } from './reflection';

/** Turns to try: level, pitched, and rolled, as the flight and a drag on the seat's view give them. */
const TURNS = [
	[0, 0, 0],
	[0, 1.2, 0],
	[0.4, 0.7, 0],
	[0.2, -2.1, 0.6],
	[-0.9, 3.4, -1.1],
] as const;

/** The camera's own forward, right and up, as directions. */
const FORWARD = { x: 0, y: 0, z: -1 } as const;
const RIGHT = { x: 1, y: 0, z: 0 } as const;
const UP = { x: 0, y: 1, z: 0 } as const;

/** Writes the direction that a turn gives one of the camera's own axes into `out`. */
function along(out: Vec3Like, turn: QuatLike, axis: { x: number; y: number; z: number }): void {
	vec3.transformQuat(out, vec3.set(scratch, axis.x, axis.y, axis.z), turn);
}
const scratch = vec3.create();

/** True when two directions agree to within a millionth on each axis. */
function same(a: Vec3Like, b: readonly [number, number, number]): boolean {
	return [0, 1, 2].every((k) => Math.abs((a[k] as number) - b[k]) < 1e-6);
}

test("a mirrored turn reflects the camera's view and right, and turns its up over", () => {
	const turn = quat.create();
	const mirrored = quat.create();
	const [forward, right, up] = [vec3.create(), vec3.create(), vec3.create()];
	const [mirrorForward, mirrorRight, mirrorUp] = [vec3.create(), vec3.create(), vec3.create()];
	for (const [pitch, yaw, roll] of TURNS) {
		quat.fromEuler(turn, pitch, yaw, roll, 'YXZ');
		mirrorTurn(mirrored, turn);
		along(forward, turn, FORWARD);
		along(right, turn, RIGHT);
		along(up, turn, UP);
		along(mirrorForward, mirrored, FORWARD);
		along(mirrorRight, mirrored, RIGHT);
		along(mirrorUp, mirrored, UP);
		// The mirror looks down the reflected view, so the road shows what stands over it.
		expect(
			same(mirrorForward, [forward[0] as number, -(forward[1] as number), forward[2] as number]),
		).toBe(true);
		// Its right stays the reflected right, so the image reads the same way round.
		expect(same(mirrorRight, [right[0] as number, -(right[1] as number), right[2] as number])).toBe(
			true,
		);
		// Its up is the reflected up turned over, so the image stands upside down until the ground
		// turns its texture coordinates about both axes.
		expect(same(mirrorUp, [-(up[0] as number), up[1] as number, -(up[2] as number)])).toBe(true);
	}
});

test('a turn mirrored twice gives the turn again', () => {
	const turn = quat.create();
	const once = quat.create();
	const twice = quat.create();
	for (const [pitch, yaw, roll] of TURNS) {
		quat.fromEuler(turn, pitch, yaw, roll, 'YXZ');
		mirrorTurn(once, turn);
		mirrorTurn(twice, once);
		for (let k = 0; k < 4; k++) expect(twice[k] as number).toBeCloseTo(turn[k] as number, 6);
	}
});

test('makes the mirror pass only when it first turns on, and gives back its texture', () => {
	const pass = { name: 'car mirror pass' };
	const mirror = { name: 'mirror texture' } as unknown as Texture;
	const black = { name: 'black stand-in' } as unknown as Texture;
	const passes: unknown[] = [];
	const enabled: [unknown, boolean][] = [];
	const under = {
		fov: 60,
		near: 0.1,
		far: 1000,
		setPosition() {},
		setRotation() {},
		setFov() {},
		setNearFar() {},
	};
	const camera = {
		fov: 60,
		near: 0.1,
		far: 1000,
		getPosition(out: Float32Array) {
			out.set([0, 10, 0]);
		},
		getRotation(out: Float32Array) {
			out.set([0, 0, 0, 1]);
		},
	};
	const context = {
		scene: { createPerspectiveCamera: () => under },
		render: {
			addPass: (options: unknown) => {
				passes.push(options);
				return pass;
			},
			setPassEnabled: (which: unknown, on: boolean) => {
				enabled.push([which, on]);
			},
		},
		textures: {
			fromPass: () => mirror,
			fromData: () => black,
		},
	};
	const lazy = createReflection(context as never, camera as never, false);
	expect(passes).toEqual([]);
	expect(lazy.mirror).toBe(black);
	expect(lazy.setEnabled(true)).toBe(mirror);
	expect(passes).toEqual([
		{
			kind: 'scene',
			camera: under,
			writes: 'carMirror',
			scale: 1,
			layers: 4,
			clearColor: [0, 0, 0],
			clearAlpha: 0,
		},
	]);
	expect(lazy.mirror).toBe(mirror);
	expect(enabled).toEqual([[pass, true]]);
	lazy.setEnabled(false);
	expect(lazy.setEnabled(true)).toBeUndefined();
	expect(passes).toHaveLength(1);
	expect(enabled).toEqual([
		[pass, true],
		[pass, false],
		[pass, true],
	]);

	// The ordinary start makes the pass at once.
	const direct: unknown[] = [];
	const made = createReflection(
		{
			...context,
			render: {
				...context.render,
				addPass: (options: unknown) => {
					direct.push(options);
					return pass;
				},
			},
		} as never,
		camera as never,
	);
	expect(direct).toHaveLength(1);
	expect(made.mirror).toBe(mirror);
});
