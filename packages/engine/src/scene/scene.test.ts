import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
	Matrix4,
	Quaternion,
	Raycaster,
	Object3D as ThreeObject,
	OrthographicCamera as ThreeOrthographicCamera,
	PerspectiveCamera as ThreePerspectiveCamera,
	Vector2,
	Vector3,
} from 'three';
import { boxPrimitive, GltfBuilder } from '../../../../tests/pages/lib/gltf-files';
import type { EngineError } from '../errors/engine-error';
import { setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import * as C from '../generated/core';
import { SIZE_MAP_ROWS } from '../generated/gpu';
import { cameraTransform, LabelLoop } from '../page/label-loop';
import { LabelSlots, labelCapacity, labelCapacity3d, PageLabels } from '../page/labels';
import { controlLabels, controlViews, createControlBuffer, Slot } from '../shared/control';
import type { CoreGlue } from '../shared/core';
import { type LabelRegion, labelSequence, presentLabels } from '../shared/labels';
import { Ui } from '../sketch/ui';
import { PropertyPlayer } from './animation';
import { Cubemap } from './background';
import { BRIGHTEST } from './color';
import { Environment } from './environment';
import { withCallValues } from './fake-call-values';
import { defineFeature } from './features';
import { FrameCameras } from './frame-cameras';
import { propertyAnimation } from './gltf';
import { parseGltf, readContainer } from './gltf-parse';
import { CoreMemory } from './memory';
import {
	PROPERTY_LIGHT_COLOR,
	PROPERTY_MATERIAL,
	PropertyAnimation,
	type PropertyBinding,
	type SlotSource,
} from './property-animation';
import { Material, MeshGeometry } from './resources';
import { type Object3D, Scene } from './scene';
import { Texture, type Textures } from './textures';

beforeEach(() => setErrorFixes(ERROR_FIXES));

/** Object slots in the fake core; its arrays have one more row, as the engine core's do. */
const CAPACITY = 7;
/** Records in the fake core's command ring. */
const RING = 16;
/** Where the fake core keeps each array in its memory, in bytes. */
const AT = {
	positions: 0,
	rotations: 128,
	scales: 256,
	radii: 384,
	centers: 448,
	dirty: 576,
	records: 1024,
	write: 1536,
	read: 1540,
	matrix: 1544,
	cells: 2048,
	background: 3072,
};
const SLOT_MASK = (1 << C.HANDLE_SLOT_BITS) - 1;
/** The frame that the fake scene says it runs. */
const FRAME = 5;
/** The handle of a texture that the fake core says was destroyed. */
const DESTROYED_TEXTURE = 13;

/**
 * A core with the scene's arrays and command ring in a memory of its own. Its world matrices are
 * the ones that a test sets for each handle. With `largeWorld`, positions hold whole cells too.
 */
function fakeCore(largeWorld = false) {
	const memory = new WebAssembly.Memory({ initial: 1 });
	const matrices = new Map<number, readonly number[]>();
	let next = 1;
	let failure = { code: 0, details: [0, 0] };
	const fields: Record<number, number> = {
		[C.SCENE_FIELD_POSITIONS]: AT.positions,
		[C.SCENE_FIELD_ROTATIONS]: AT.rotations,
		[C.SCENE_FIELD_SCALES]: AT.scales,
		[C.SCENE_FIELD_LOCAL_RADII]: AT.radii,
		[C.SCENE_FIELD_LOCAL_CENTERS]: AT.centers,
		[C.SCENE_FIELD_DIRTY_WORDS]: AT.dirty,
		[C.SCENE_FIELD_POSITION_CELLS]: largeWorld ? AT.cells : 0,
	};
	const ring: Record<number, number> = {
		[C.RING_FIELD_RECORDS]: AT.records,
		[C.RING_FIELD_CAPACITY]: RING,
		[C.RING_FIELD_WRITE_INDEX]: AT.write,
		[C.RING_FIELD_READ_INDEX]: AT.read,
	};
	const backgrounds: (number | number[])[] = [];
	/** The sky layer calls: the shader's template, the share of the sun it hides and its opacity. */
	const cloudShadows: unknown[][] = [];
	/** Each height map call: the size, resolution, intensity and heights, or null to clear. */
	const heightMaps: unknown[][] = [];
	const skyLayers: number[][] = [];
	const overrides: number[] = [];
	/** The calls that make and change views: the rectangle's numbers, by call. */
	const viewCalls = { added: [] as number[][], rects: [] as number[][], removed: [] as number[] };
	/** The lens that each camera sent: its target, its handle, its layers, then its values. */
	const lenses: number[][] = [];
	/** Each material value that the core received: its material, its parameter and its numbers. */
	const materialValues: number[][] = [];
	let nextView = 1;
	const glue = {
		meshCenter: () => 0,
		sceneCapacity: () => CAPACITY,
		addSceneView: (...values: number[]) => {
			viewCalls.added.push(values);
			return nextView++;
		},
		setSceneViewRect: (place: number, ...values: number[]) => {
			viewCalls.rects.push([place, ...values]);
			return 0;
		},
		removeSceneView: (place: number) => {
			viewCalls.removed.push(place);
			return 0;
		},
		sceneArrays: (field: number) => fields[field],
		commandRing: (field: number) => ring[field],
		worldMatrixAddress: () => AT.matrix,
		reserveObject: () => next++,
		moveMaterialUser: () => 0,
		worldMatrix: (handle: number) => {
			const matrix = matrices.get(handle);
			if (matrix) {
				new Float64Array(memory.buffer, AT.matrix, C.CORE_MATRIX_FLOATS).set(matrix);
				return 0;
			}
			failure = { code: 1101, details: [handle & SLOT_MASK, FRAME] };
			return failure.code;
		},
		setPerspectiveCamera: (handle: number, layers: number, target: number, ...values: number[]) =>
			lenses.push([target, handle, layers, ...values]) - 1,
		setOrthographicCamera: (handle: number, layers: number, target: number, ...values: number[]) =>
			lenses.push([target, handle, layers, ...values]) - 1,
		setBackground: (r: number, g: number, b: number) => backgrounds.push([r, g, b]) && 0,
		backgroundValues: () => AT.background,
		setBackgroundSource: (kind: number, texture: number) => {
			if (texture !== DESTROYED_TEXTURE) return backgrounds.push([kind, texture]) && 0;
			failure = { code: 1101, details: [texture & SLOT_MASK, FRAME] };
			return failure.code;
		},
		setSkyLayer: (template: number, map: number, sun: number, opacity: number) => {
			skyLayers.push([template, sun, opacity, map]);
			return 0;
		},
		setCloudShadows: (own: boolean) => {
			const [intensity, distance, height, time] = f32(
				AT.background + 4 * C.BACKGROUND_VALUE_SHADE,
				4,
			);
			cloudShadows.push([intensity, distance, height, own, time]);
			return 0;
		},
		setHeightMap: (size: number, resolution: number, intensity: number, heights: Float32Array) => {
			heightMaps.push([size, resolution, intensity, [...heights]]);
			return 0;
		},
		clearHeightMap: () => {
			heightMaps.push([]);
			return 0;
		},
		setOverrideMaterial: (material: number) => overrides.push(material) && 0,
		setMaterialValue: (material: number, param: number, x: number, y: number, z: number) =>
			materialValues.push([material, param, x, y, z]) && 0,
		lastErrorCode: () => failure.code,
		lastErrorDetail: (index: number) => failure.details[index] ?? 0,
	};
	const core = new CoreMemory(withCallValues(glue, memory) as unknown as CoreGlue, memory);
	const control = controlViews(createControlBuffer(false));
	/** The frame that the input event at each point names, by "x,y". */
	const eventFrames = new Map<string, number>();
	const frameAt = (x: number, y: number) => eventFrames.get(`${x},${y}`) ?? -1;
	const cameras = new FrameCameras(core, control, { frameAt });
	const scene = new Scene(core, { frame: FRAME }, false, undefined, cameras);
	const box = new MeshGeometry(1, 0.87, core);
	const ball = new MeshGeometry(2, 1.5, core);
	const paint = new Material(1, core, 'materials.standard.set');
	const f32 = (at: number, length: number) => new Float32Array(memory.buffer, at, length);
	const u32 = (at: number, length: number) => new Uint32Array(memory.buffer, at, length);
	return {
		/** An object's whole cells, in large-world mode. */
		cells(object: Object3D) {
			return [...new Int32Array(memory.buffer, AT.cells + object.slot * 12, 3)];
		},
		core,
		scene,
		eventFrames,
		/** Sizes the canvas: device pixels, then CSS pixels. */
		setCanvas(width: number, height: number, cssWidth: number, cssHeight: number) {
			control.slots[Slot.CanvasWidth] = width;
			control.slots[Slot.CanvasHeight] = height;
			control.slotFloats[Slot.CanvasCssWidth] = cssWidth;
			control.slotFloats[Slot.CanvasCssHeight] = cssHeight;
		},
		/**
		 * The background calls: a color's linear components, or a source's kind and its texture's
		 * handle (0 for none).
		 */
		backgrounds,
		/** The sky layer calls: each shader's template, the sun it hides and its opacity. */
		skyLayers,
		/** The cloud shadow calls: intensity, distance, height, whether the layers are its own, time. */
		cloudShadows,
		/** The height map calls: size, resolution, intensity and heights, or empty to clear. */
		heightMaps,
		/** The block of the background's values. */
		backgroundValues: () => [...f32(AT.background, C.BACKGROUND_VALUE_COUNT)],
		/** The calls that make and change views. */
		viewCalls,
		/** The lens that each camera sent: its target, handle, layers, then its values. */
		lenses,
		box,
		ball,
		paint,
		/** Each material value that the core received: its material, its parameter and its numbers. */
		materialValues,
		/** The override material ids that the core received, in order, with 0 for none. */
		overrides,
		/** Sets the world matrix that the core gives an object, from a three.js matrix. */
		setWorld(object: Object3D, matrix: Matrix4) {
			const e = matrix.elements;
			const rows = [0, 1, 2].flatMap((r) => [e[r], e[4 + r], e[8 + r], e[12 + r]]);
			matrices.set(object.handle, rows as number[]);
		},
		/** An object's row of one of the per-slot arrays. */
		row(object: Object3D, array: 'positions' | 'rotations' | 'scales' | 'centers' | 'radii') {
			const width = { positions: 3, rotations: 4, scales: 3, centers: 3, radii: 1 }[array];
			return [...f32(AT[array] + object.slot * width * 4, width)];
		},
		/** The commands written since the last call, as [operation, handle, a, b]. */
		take(): number[][] {
			const [write, read] = [u32(AT.write, 1)[0] as number, u32(AT.read, 1)[0] as number];
			const records = u32(AT.records, RING * 4);
			const out: number[][] = [];
			for (let k = read; k < write; k++) {
				const at = (k % RING) * 4;
				out.push([...records.subarray(at, at + 4)]);
			}
			u32(AT.read, 1)[0] = write;
			return out;
		},
	};
}

/** The error that `call` throws. */
function thrown(call: () => void): EngineError {
	try {
		call();
	} catch (error) {
		return error as EngineError;
	}
	throw new Error('the call did not throw');
}

/** A three.js object's quaternion as four numbers. */
const xyzw = (q: Quaternion) => [q.x, q.y, q.z, q.w];

/** Expects two lists of numbers to match to about the precision of a 32-bit float. */
function expectClose(actual: ArrayLike<number>, expected: ArrayLike<number>, digits = 6): void {
	expect(actual.length).toBe(expected.length);
	for (let k = 0; k < expected.length; k++)
		expect(actual[k] as number).toBeCloseTo(expected[k] as number, digits);
}

describe('object transforms', () => {
	test('rotateX, rotateY and rotateZ turn an object about its own axes, as three.js does', () => {
		const { scene, row } = fakeCore();
		const start = new Quaternion(0.1, 0.4, -0.2, 0.9).normalize();
		const mine = scene.createGroup({ rotation: xyzw(start) as [number, number, number, number] });
		const theirs = new ThreeObject();
		theirs.quaternion.copy(start);
		mine.rotateX(0.3);
		mine.rotateY(-1.1);
		mine.rotateZ(2);
		theirs.rotateX(0.3).rotateY(-1.1).rotateZ(2);
		expectClose(row(mine, 'rotations'), xyzw(theirs.quaternion));
	});

	test('translate moves an object along its own axes and ignores its scale, as three.js does', () => {
		const { scene, row } = fakeCore();
		const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
		const mine = scene.createGroup({
			position: [1, 2, 3],
			rotation: xyzw(turn) as [number, number, number, number],
			scale: [2, 2, 2],
		});
		const theirs = new ThreeObject();
		theirs.position.set(1, 2, 3);
		theirs.quaternion.copy(turn);
		theirs.scale.set(2, 2, 2);
		mine.translate(0.5, -1, 4);
		theirs.translateX(0.5).translateY(-1).translateZ(4);
		expectClose(row(mine, 'positions'), theirs.position.toArray());
		// A quarter turn about Y moves local +Z to world +X.
		expectClose(row(mine, 'positions'), [5, 1, 2.5]);
	});

	test('getPosition and getRotation copy the values relative to the parent', () => {
		const { scene } = fakeCore();
		const object = scene.createGroup({ position: [1, 2, 3], rotation: [0, 0.6, 0, 0.8] });
		const position = [0, 0, 0];
		const rotation = [0, 0, 0, 0];
		object.getPosition(position);
		object.getRotation(rotation);
		expectClose(position, [1, 2, 3]);
		expectClose(rotation, [0, 0.6, 0, 0.8]);
	});

	test('the world getters read the world matrix of the frame that last ran', () => {
		const { scene, setWorld } = fakeCore();
		const object = scene.createGroup();
		const rotation = new Quaternion(0.2, -0.3, 0.1, 0.9).normalize();
		// A translation 1,000 km out that a 32-bit float would round to 6 cm.
		const position = new Vector3(1_000_000.123, 2, -3);
		const world = new Matrix4().compose(position, rotation, new Vector3(2, 0.5, 3));
		setWorld(object, world);
		const matrix = new Array<number>(16).fill(0);
		object.getWorldMatrix(matrix);
		expect(matrix).toEqual(world.elements);
		const where = [0, 0, 0];
		object.getWorldPosition(where);
		expect(where).toEqual([1_000_000.123, 2, -3]);
		const turned = [0, 0, 0, 0];
		object.getWorldQuaternion(turned);
		const three = new ThreeObject();
		three.matrixWorld.copy(world);
		three.matrixAutoUpdate = false;
		three.matrixWorldAutoUpdate = false;
		expectClose(turned, xyzw(three.getWorldQuaternion(new Quaternion())), 12);
	});
});

describe('large-world mode', () => {
	/** A point at the Earth's radius, 0.3 m past a whole meter on the far axis. */
	const FAR: [number, number, number] = [1_234.5678, 6_378_137.3, -98_765.4321];

	/** The largest difference along any axis. */
	const error = (a: ArrayLike<number>, b: ArrayLike<number>) =>
		Math.max(...[0, 1, 2].map((k) => Math.abs((a[k] as number) - (b[k] as number))));

	test('setters split positions into whole cells and a 32-bit rest, at full precision', () => {
		const { scene, row, cells } = fakeCore(true);
		const object = scene.createGroup({ position: FAR });
		expect(cells(object)).toEqual([1, 6229, -96]);
		for (const v of row(object, 'positions')) expect(Math.abs(v)).toBeLessThanOrEqual(512);
		const where = [0, 0, 0];
		object.getPosition(where);
		expect(error(where, FAR)).toBeLessThan(3e-5);
		// Steps of a millimeter, which 32-bit positions there would lose.
		for (let step = 1; step <= 3; step++) {
			object.translate(0, 0.001, 0);
			object.getPosition(where);
			expect(error(where, [FAR[0], FAR[1] + step * 0.001, FAR[2]])).toBeLessThan(1e-4);
		}
		object.setPosition(-3, 0.25, 700);
		expect(cells(object)).toEqual([0, 0, 1]);
		object.getPosition(where);
		expect(where).toEqual([-3, 0.25, 700]);
	});

	test('without the mode, a far position rounds to 32 bits', () => {
		const { scene } = fakeCore();
		const object = scene.createGroup({ position: FAR });
		const where = [0, 0, 0];
		object.getPosition(where);
		expect(error(where, FAR)).toBeGreaterThan(0.1);
	});

	test('lookAt turns a far object toward a near point as three.js does in 64-bit numbers', () => {
		const { scene, row } = fakeCore(true);
		const camera = scene.createPerspectiveCamera({ position: FAR });
		const target = new Vector3(FAR[0] + 3, FAR[1] - 0.25, FAR[2] - 4);
		camera.lookAt(target.x, target.y, target.z);
		const theirs = new ThreePerspectiveCamera();
		theirs.position.set(...FAR);
		theirs.lookAt(target);
		// The stored position is within 0.03 mm, which turns the view by about 1e-6 radians. A
		// 32-bit position would be 0.3 m off, a turn of about 0.06 radians.
		expectClose(row(camera, 'rotations'), xyzw(theirs.quaternion), 5);
	});
});

describe('structural changes', () => {
	test('setParent queues the new parent, with keepWorld when it is asked for', () => {
		const { scene, take } = fakeCore();
		const arm = scene.createGroup();
		const hand = scene.createGroup();
		take();
		hand.setParent(arm);
		hand.setParent(arm, { keepWorld: true });
		hand.setParent(null, { keepWorld: true });
		expect(take()).toEqual([
			[C.COMMAND_SET_PARENT, hand.handle, arm.handle, 0],
			[C.COMMAND_SET_PARENT, hand.handle, arm.handle, C.COMMAND_KEEP_WORLD],
			[C.COMMAND_SET_PARENT, hand.handle, 0, C.COMMAND_KEEP_WORLD],
		]);
	});

	test('getParent names the parent, and null for a root object', () => {
		const { scene } = fakeCore();
		const arm = scene.createGroup();
		const hand = scene.createGroup({ parent: arm });
		expect(hand.getParent()).toBe(arm);
		expect(arm.getParent()).toBeNull();
		hand.setParent(null);
		expect(hand.getParent()).toBeNull();
	});

	test('getLayers reads the mask that the create options and setLayers set', () => {
		const { scene } = fakeCore();
		const object = scene.createGroup({ layers: 1 | (1 << 3) });
		expect(object.getLayers()).toBe(1 | (1 << 3));
		object.setLayers(1 | (1 << 30));
		expect(object.getLayers()).toBe(1 | (1 << 30));
		expect(scene.createGroup().getLayers()).toBe(1);
	});

	test('createMesh passes the shadow options with the create command', () => {
		const { scene, box, paint, take } = fakeCore();
		const plain = scene.createMesh({ mesh: box, material: paint });
		const shadowed = scene.createMesh({
			mesh: box,
			material: paint,
			castShadows: true,
			receiveShadows: true,
		});
		const flagsOf = (op: number) => op >>> 8;
		const creates = take().filter(([op]) => ((op as number) & 0xff) === C.COMMAND_CREATE);
		expect(creates.map(([op, handle]) => [flagsOf(op as number), handle])).toEqual([
			[C.FLAG_VISIBLE, plain.handle],
			[C.FLAG_VISIBLE | C.FLAG_CAST_SHADOWS | C.FLAG_RECEIVE_SHADOWS, shadowed.handle],
		]);
	});

	test('cameras are tracked, so they keep updating below a hidden object', () => {
		const { scene, take } = fakeCore();
		const body = scene.createGroup();
		const eyes = scene.createPerspectiveCamera({ parent: body });
		const map = scene.createOrthographicCamera({ dynamic: false });
		const creates = take().filter(([op]) => ((op as number) & 0xff) === C.COMMAND_CREATE);
		expect(creates.map(([op, handle]) => [(op as number) >>> 8, handle])).toEqual([
			[C.FLAG_VISIBLE, body.handle],
			[C.FLAG_VISIBLE | C.FLAG_DYNAMIC | C.FLAG_TRACKED, eyes.handle],
			[C.FLAG_VISIBLE | C.FLAG_TRACKED, map.handle],
		]);
	});

	test('the mesh calls queue their changes and write the bounds first', () => {
		const { scene, box, ball, paint, row, take } = fakeCore();
		const rock = scene.createMesh({ mesh: box, material: paint });
		expect(row(rock, 'radii')).toEqual([Math.fround(0.87)]);
		take();
		const flags = (flag: number, on: boolean) => [
			C.COMMAND_SET_FLAGS,
			rock.handle,
			flag,
			on ? flag : 0,
		];
		rock.setCastShadows(true);
		rock.setReceiveShadows(true);
		rock.setCastShadows(false);
		rock.setFrustumCulled(false);
		rock.setFrustumCulled(true);
		expect(take()).toEqual([
			flags(C.FLAG_CAST_SHADOWS, true),
			flags(C.FLAG_RECEIVE_SHADOWS, true),
			flags(C.FLAG_CAST_SHADOWS, false),
			flags(C.FLAG_UNCULLED, true),
			flags(C.FLAG_UNCULLED, false),
		]);

		// The order travels as the bits of a 32-bit float.
		rock.setRenderOrder(-2.5);
		const bits = new Uint32Array(new Float32Array([-2.5]).buffer)[0];
		expect(take()).toEqual([[C.COMMAND_SET_RENDER_ORDER, rock.handle, bits as number, 0]]);

		// The bias of the threshold that picks the levels travels the same way.
		rock.setLevelBias(0.5);
		expect(take()).toEqual([[C.COMMAND_SET_LEVEL_BIAS, rock.handle, 0x3f000000, 0]]);
		expect(rock.levelBias).toBe(0.5);
		expect(() => rock.setLevelBias(0)).toThrow(/above 0/);

		rock.setBounds([0, 1.5, -1], 4);
		expect(row(rock, 'centers')).toEqual([0, 1.5, -1]);
		expect(row(rock, 'radii')).toEqual([4]);
		expect(take()).toEqual([flags(C.FLAG_CUSTOM_BOUNDS, true)]);

		// A new mesh brings its own bounds back.
		rock.setMesh(ball);
		expect(row(rock, 'centers')).toEqual([0, 0, 0]);
		expect(row(rock, 'radii')).toEqual([1.5]);
		expect(take()).toEqual([[C.COMMAND_SET_MESH, rock.handle, ball.id, 0]]);
	});
});

describe('scene.find', () => {
	test('bounds belong to every object, so a group can carry the sphere a hero shadow reads', () => {
		const { scene, row, take } = fakeCore();
		const car = scene.createGroup();
		expect(row(car, 'radii')).toEqual([0]);
		take();
		car.setBounds([0, 1, -0.5], 2.5);
		expect(row(car, 'centers')).toEqual([0, 1, -0.5]);
		expect(row(car, 'radii')).toEqual([2.5]);
		expect(take()).toEqual([
			[C.COMMAND_SET_FLAGS, car.handle, C.FLAG_CUSTOM_BOUNDS, C.FLAG_CUSTOM_BOUNDS],
		]);
	});

	test('finds the first live object with a name, in the order of creation', () => {
		const { scene } = fakeCore();
		const first = scene.createGroup({ name: 'crate' });
		const second = scene.createGroup({ name: 'crate' });
		const lamp = scene.createGroup({ name: 'lamp' });
		scene.createGroup();
		expect(scene.find('crate')).toBe(first);
		expect(scene.find('lamp')).toBe(lamp);
		expect(scene.find('')).toBeUndefined();
		expect(scene.find('missing')).toBeUndefined();
		first.destroy();
		expect(scene.find('crate')).toBe(second);
		second.destroy();
		lamp.destroy();
		expect(scene.find('crate')).toBeUndefined();
		expect(scene.find('lamp')).toBeUndefined();
		const third = scene.createGroup({ name: 'crate' });
		expect(scene.find('crate')).toBe(third);
	});
});

describe('hold script property paths', () => {
	test('writes a property that a script sets, and reads it back after the frame', () => {
		const { scene } = fakeCore();
		const car = scene.createGroup({ name: 'car' });
		scene.setScriptPath(car, 'position', [1, 2, 3]);
		scene.setScriptPath(car, 'scale', [2, 2, 2]);
		scene.setScriptPath(car, 'visible', [0]);
		expect(scene.readScriptPath(car, 'position')).toEqual([1, 2, 3]);
		expect(scene.readScriptPath(car, 'scale')).toEqual([2, 2, 2]);
		expect(scene.readScriptPath(car, 'visible')).toEqual([0]);
	});

	test('takes the property paths of animateProperty, and says what a wrong one misses', () => {
		const { scene } = fakeCore();
		const car = scene.createGroup({ name: 'car' });
		expect(() => scene.setScriptPath(car, 'speed', [1])).toThrow('set() got "speed"');
		expect(() => scene.setScriptPath(car, 'position', [1])).toThrow('which takes 3');
		expect(() => scene.readScriptPath(car, 'intensity')).toThrow('which it does not take');
	});

	test("animates a material's maps offset and scale, and keeps their other numbers", () => {
		const { scene, paint, materialValues } = fakeCore();
		scene.animateProperty(paint, 'uvOffset', {
			times: [0, 1],
			values: [0, 0, 0.5, 0.25],
			time: 1,
			loop: false,
		});
		scene.animateProperty(paint, 'uvScale', {
			times: [0, 1],
			values: [1, 1, 2, 3],
			time: 1,
			loop: false,
		});
		const start = materialValues.length;
		scene.propertySystem().step(0);
		const written = materialValues.slice(start);
		// Each write sends one map transform's two rows: their scale and turn, then the offset. A
		// sketch's own animation moves every map of the material together.
		const last = (param: number) => written.filter((values) => values[1] === param).at(-1);
		// A zero turn gives -0 in one row, which is a zero.
		const row = (values: number[] | undefined) => values?.map((value) => value || 0);
		expect(row(last(C.MATERIAL_PARAM_UV_U))).toEqual([1, C.MATERIAL_PARAM_UV_U, 2, 0, 0.5]);
		expect(row(last(C.MATERIAL_PARAM_UV_V))).toEqual([1, C.MATERIAL_PARAM_UV_V, 0, 3, 0.25]);
		// Every map's transform, two rows each, for both animations.
		expect(written).toHaveLength(SIZE_MAP_ROWS * 4);
		// The last map that the material keeps takes both animations, so neither stops short of it.
		const [scaleRow, offsetRow] = written.slice(-2);
		const scaleParam = scaleRow?.[1] ?? 0;
		expect(offsetRow?.[1]).toBe(scaleParam + C.MATERIAL_PARAM_MAP_UV_STRIDE / 2);
		expect(row(scaleRow)).toEqual([1, scaleParam, 2, 0, 0.5]);
		expect(row(offsetRow)).toEqual([
			1,
			scaleParam + C.MATERIAL_PARAM_MAP_UV_STRIDE / 2,
			0,
			3,
			0.25,
		]);
	});

	test('a property track keeps a color of light above 1, and holds a reflectance or light color at 1', () => {
		const { core, scene, paint, materialValues } = fakeCore();
		const system = scene.propertySystem();
		const glow = new Material(2, core, 'materials.unlit.set', C.SHADING_UNLIT);
		// What a light gets from its track, as the light itself reads it.
		const lit: number[][] = [];
		const lamp = { destroyedFrame: -1, setColor: (color: number[]) => lit.push([...color]) };
		const track = (target: Material | Object3D, what: PropertyBinding['what'], name: string) => {
			const values = [0.5, 1, 1.5, 0.5, 1, 1.5];
			const binding: PropertyBinding = {
				what,
				name,
				components: 3,
				base: new Float32Array(3),
				slot: -1,
			};
			system.add(
				new PropertyAnimation(
					system,
					target,
					binding,
					{
						binding: 0,
						interpolation: 'linear',
						times: new Float32Array([0, 1]),
						values: new Float64Array(values) as unknown as Float32Array,
					},
					{ times: [0, 1], values, time: 0.5, loop: false },
				),
			);
		};
		track(paint, PROPERTY_MATERIAL, 'emissive');
		track(paint, PROPERTY_MATERIAL, 'color');
		track(paint, PROPERTY_MATERIAL, 'specularColor');
		track(glow, PROPERTY_MATERIAL, 'color');
		track(lamp as unknown as Object3D, PROPERTY_LIGHT_COLOR, 'color');
		const start = materialValues.length;
		system.step(0);
		expect(lit).toEqual([[0.5, 1, 1]]);
		// A specular color has no upper limit, as in creation, set and setUniform.
		expect(materialValues.slice(start)).toEqual([
			[1, C.MATERIAL_PARAM_EMISSIVE, 0.5, 1, 1.5],
			[1, C.MATERIAL_PARAM_COLOR, 0.5, 1, 1],
			[1, C.MATERIAL_PARAM_SPECULAR_COLOR, 0.5, 1, 1.5],
			[2, C.MATERIAL_PARAM_COLOR, 0.5, 1, 1.5],
		]);
	});

	test('a property track moves only its own map of a material', () => {
		const { scene, paint, materialValues } = fakeCore();
		const system = scene.propertySystem();
		// A file's pointer names one map, so its track writes that map's transform alone.
		const track = (slot: number, name: 'uvOffset' | 'uvScale', values: number[]) => {
			const binding: PropertyBinding = {
				what: PROPERTY_MATERIAL,
				name,
				components: 2,
				base: new Float32Array(2),
				slot,
			};
			system.add(
				new PropertyAnimation(
					system,
					paint,
					binding,
					{
						binding: 0,
						interpolation: 'linear',
						times: new Float32Array([0, 1]),
						values: new Float32Array(values),
					},
					{ times: [0, 1], values, time: 1, loop: false },
				),
			);
		};
		track(C.MAP_SLOT_BASE_COLOR, 'uvOffset', [0, 0, 0.5, 0.25]);
		track(C.MAP_SLOT_EMISSIVE, 'uvScale', [1, 1, 2, 3]);
		const start = materialValues.length;
		system.step(0);
		const written = materialValues.slice(start);
		const rowOf = (param: number) => written.find((values) => values[1] === param);
		const base =
			C.MATERIAL_PARAM_MAP_UV + (C.MAP_SLOT_EMISSIVE - 1) * C.MATERIAL_PARAM_MAP_UV_STRIDE;
		// The base color map's offset reached its own two rows.
		expect(rowOf(C.MATERIAL_PARAM_UV_U)?.map((value) => value || 0)).toEqual([
			1,
			C.MATERIAL_PARAM_UV_U,
			1,
			0,
			0.5,
		]);
		expect(rowOf(C.MATERIAL_PARAM_UV_V)?.map((value) => value || 0)).toEqual([
			1,
			C.MATERIAL_PARAM_UV_V,
			0,
			1,
			0.25,
		]);
		// The emissive map's scale reached the rows of its own slot.
		expect(rowOf(base)?.map((value) => value || 0)).toEqual([1, base, 2, 0, 0]);
		expect(rowOf(base + 4)?.map((value) => value || 0)).toEqual([1, base + 4, 0, 3, 0]);
		// No other map moved.
		expect(written).toHaveLength(4);
	});

	test('reads a camera lens, and names the objects that are close to a name', () => {
		const { scene } = fakeCore();
		scene.createGroup({ name: 'car' });
		scene.createGroup({ name: 'crate' });
		const camera = scene.createPerspectiveCamera({ fov: 60 });
		expect(scene.readScriptPath(camera, 'fov')).toEqual([60]);
		expect(scene.nearNames('cr')).toEqual(['crate']);
		expect(scene.nearNames('zzz')).toEqual(['car', 'crate']);
	});
});

describe("a model's clip that moves two maps", () => {
	/** The animation table's sample slots, which the job workers advance. */
	class Slots implements SlotSource {
		readonly sources = new Uint32Array(C.ANIMATION_MAX_BLEND).fill(C.ANIMATION_NO_SOURCE);
		readonly times = new Float32Array(C.ANIMATION_MAX_BLEND);
		readonly weights = new Float32Array(C.ANIMATION_MAX_BLEND);

		slotSources(): Uint32Array {
			return this.sources;
		}
		slotTimes(): Float32Array {
			return this.times;
		}
		slotWeights(): Float32Array {
			return this.weights;
		}
		/** Plays `clip` in `slot` at `time` seconds, with `weight`. */
		play(slot: number, clip: number, time: number, weight: number): void {
			this.sources[slot] = clip;
			this.times[slot] = time;
			this.weights[slot] = weight;
		}
	}

	/**
	 * A file whose clip moves a base color map's offset from its first key to `base`, and an emissive
	 * map's from its own first key to `emissive`, so a time between the keys gives each a value.
	 */
	function movingFile(base: readonly number[], emissive: readonly number[]): Uint8Array {
		const b = new GltfBuilder().uses('KHR_animation_pointer').uses('KHR_texture_transform');
		b.json.images = [{ uri: 'tex/base.png' }];
		b.json.textures = [{ source: 0 }];
		b.json.materials = [
			{
				pbrMetallicRoughness: { baseColorTexture: { index: 0 } },
				emissiveTexture: { index: 0 },
			},
		];
		b.node({ name: 'Box', mesh: b.mesh([boxPrimitive(b, 0)], 'box') });
		const at = b.accessor(new Float32Array([0, 1]), 1, { min: [0], max: [1] });
		const pairs = (values: readonly number[]) => b.accessor(new Float32Array(values), 2);
		const pointer = (path: string) => ({
			path: 'pointer',
			extensions: { KHR_animation_pointer: { pointer: path } },
		});
		const offset = (texture: string) =>
			pointer(`/materials/0/${texture}/extensions/KHR_texture_transform/offset`);
		b.json.animations = [
			{
				name: 'Move',
				samplers: [
					{ input: at, output: pairs([0, 0, ...base]) },
					{ input: at, output: pairs([2, 2, ...emissive]) },
				],
				channels: [
					{ sampler: 0, target: offset('pbrMetallicRoughness/baseColorTexture') },
					{ sampler: 1, target: offset('emissiveTexture') },
				],
			},
		];
		return b.glb();
	}

	/** The row that the material `id` last sent for parameter `param`, from its offsets on. */
	const writtenRow = (materialValues: number[][], id: number, param: number) =>
		materialValues
			.filter((values) => values[0] === id && values[1] === param)
			.at(-1)
			// A zero turn gives -0 in one row, which is a zero.
			?.slice(2)
			.map((value) => value || 0);

	test("writes each map's own offset to the rows of its own transform", () => {
		const { core, scene, materialValues } = fakeCore();
		const url = 'https://example.com/models/two-maps.glb';
		// The base color map's offset runs from 0 to 1, and the emissive map's from 2 to 4.
		const data = parseGltf(readContainer(movingFile([1, 1], [4, 4]), url), new Map(), url);
		// The material that the file's primitives draw, which both maps' tracks write.
		const both = new Material(2, core, 'materials.standard.set');
		const made = propertyAnimation(
			data,
			{ variants: () => [both] } as unknown as Parameters<typeof propertyAnimation>[1],
			[],
			[],
			{ clips: new Map([['Move', 1]]) } as unknown as Parameters<typeof propertyAnimation>[4],
			data.notes,
		);
		if (!made) throw new Error('the file made no property tracks');
		const slots = new Slots();
		const system = scene.propertySystem();
		system.addPlayer(
			new PropertyPlayer(slots, 0, made.bindings, made.clips, made.targets, made.keys),
		);
		// Halfway between the keys, the base color map sits at 0.5 and the emissive map at 3. The
		// first clip's id is 1, and the sample table names a clip by its id less one.
		slots.play(0, 0, 0.5, 1);
		system.step(0);
		const emissive =
			C.MATERIAL_PARAM_MAP_UV + (C.MAP_SLOT_EMISSIVE - 1) * C.MATERIAL_PARAM_MAP_UV_STRIDE;
		// The base color map's two rows carry its own offset.
		expect(writtenRow(materialValues, 2, C.MATERIAL_PARAM_UV_U)).toEqual([1, 0, 0.5]);
		expect(writtenRow(materialValues, 2, C.MATERIAL_PARAM_UV_V)).toEqual([0, 1, 0.5]);
		// The emissive map's two rows carry its own offset, which differs.
		expect(writtenRow(materialValues, 2, emissive)).toEqual([1, 0, 3]);
		expect(writtenRow(materialValues, 2, emissive + 4)).toEqual([0, 1, 3]);
	});
});

describe('scene.createView', () => {
	/** A camera of the scene, from the fake core. */
	const camera = (scene: Scene) => scene.createPerspectiveCamera({ fov: 60 });

	test('makes a view with a camera and a rectangle, and gives the core the rectangle', () => {
		const { scene, viewCalls, lenses } = fakeCore();
		const view = camera(scene);
		const made = scene.createView({ camera: view, rect: [0.5, 0, 0.5, 1] });
		expect(made.live).toBe(true);
		expect(made.camera).toBe(view);
		expect(made.rect).toEqual([0.5, 0, 0.5, 1]);
		expect(viewCalls.added).toEqual([[0.5, 0, 0.5, 1]]);
		// The view's lens goes to the engine's pass view at its place, with the camera's layers.
		expect(lenses.at(-1)?.slice(0, 4)).toEqual([
			C.CAMERA_TARGET_PASS_VIEWS + made.place,
			view.handle,
			view.layers,
			60,
		]);
	});

	test('setCamera and setRect change the view, and a lens change reaches its place', () => {
		const { scene, viewCalls, lenses } = fakeCore();
		const first = camera(scene);
		const second = scene.createOrthographicCamera({ height: 4 });
		const made = scene.createView({ camera: first, rect: [0, 0, 0.5, 1] });
		made.setCamera(second);
		expect(made.camera).toBe(second);
		expect(lenses.at(-1)?.slice(0, 4)).toEqual([
			C.CAMERA_TARGET_PASS_VIEWS + made.place,
			second.handle,
			second.layers,
			4,
		]);
		second.setOrthoHeight(8);
		expect(lenses.at(-1)?.slice(0, 4)).toEqual([
			C.CAMERA_TARGET_PASS_VIEWS + made.place,
			second.handle,
			second.layers,
			8,
		]);
		made.setRect([0.25, 0.25, 0.5, 0.5]);
		expect(made.rect).toEqual([0.25, 0.25, 0.5, 0.5]);
		expect(viewCalls.rects).toEqual([[made.place, 0.25, 0.25, 0.5, 0.5]]);
	});

	test('destroy removes the view, and its calls then throw', () => {
		const { scene, viewCalls } = fakeCore();
		const made = scene.createView({ camera: camera(scene), rect: [0, 0, 1, 1] });
		const place = made.place;
		made.destroy();
		expect(made.live).toBe(false);
		expect(viewCalls.removed).toEqual([place]);
		expect(thrown(() => made.destroy()).message).toStartWith('E1101: destroy()');
		expect(thrown(() => made.setRect([0, 0, 1, 1])).message).toStartWith('E1101: setRect()');
	});

	test('refuses a rectangle outside the canvas, a missing camera and a number that is not finite', () => {
		const { scene } = fakeCore();
		const view = camera(scene);
		for (const rect of [
			[-0.1, 0, 0.5, 1],
			[0, 0, 0, 1],
			[0.5, 0, 0.6, 1],
			[0, 0.75, 1, 0.5],
		] as const)
			expect(thrown(() => scene.createView({ camera: view, rect })).message).toStartWith(
				'E1213: createView() got the rect',
			);
		expect(
			thrown(() => scene.createView({ camera: view, rect: [0, 0, Number.NaN, 1] })).message,
		).toStartWith('E1203: createView() got NaN');
		expect(
			thrown(() => scene.createView({ camera: {} as never, rect: [0, 0, 1, 1] })).message,
		).toStartWith('E1213: createView() got no camera');
	});
});

describe('scene.setSkyLayer', () => {
	/** Compiled WGSL of a sky layer, as the plugin gives it. */
	const layer = {
		kind: 'skyLayer',
		variants: {},
		map: {},
	} as unknown as Parameters<Scene['setSkyLayer']>[1]['wgsl'];
	/** The description that places a sky layer. */
	const placed = {
		name: 'test-layer',
		frame: 'background',
		kind: 'draw',
		provides: ['sky'],
		views: ['main', 'scenePass', 'reflection'],
	} as const;

	test('a layer takes its values, a later call changes them, and a clear removes it', () => {
		const { scene, skyLayers } = fakeCore();
		const installed = scene.setSkyLayer(placed, { wgsl: layer, sun: 0.25 });
		const first = skyLayers[0] as number[];
		expect(first[0]).toBeGreaterThanOrEqual(C.SHADING_CUSTOM_FIRST);
		expect(first.slice(1, 3)).toEqual([0.25, 1]);
		// The map's build of the layer takes the template after the layer's own.
		expect(first[3]).toBe((first[0] as number) + 1);
		installed.set({ opacity: 0.5 });
		expect((skyLayers[1] as number[]).slice(1, 3)).toEqual([0.25, 0.5]);
		installed.set({ sun: 0.75 });
		expect((skyLayers[2] as number[]).slice(1, 3)).toEqual([0.75, 0.5]);
		scene.clearSkyLayer();
		expect((skyLayers[3] as number[]).slice(0, 3)).toEqual([0, 0, 1]);
		// A second clear sends nothing: no layer is installed.
		scene.clearSkyLayer();
		expect(skyLayers).toHaveLength(4);
	});

	test('a description that defineFeature made places a layer, with its empty reads', () => {
		const { scene, skyLayers } = fakeCore();
		const checked = defineFeature({ ...placed, views: [...placed.views], provides: ['sky'] });
		expect(checked.reads).toEqual([]);
		scene.setSkyLayer(checked, { wgsl: layer });
		expect(skyLayers).toHaveLength(1);
	});

	test('a second install replaces the layer with a template of its own', () => {
		const { scene, skyLayers } = fakeCore();
		scene.setSkyLayer(placed, { wgsl: layer });
		const other = { kind: 'skyLayer', variants: {}, map: {} } as unknown as typeof layer;
		scene.setSkyLayer(placed, { wgsl: other });
		// Each layer takes two templates: its box, and the sky map's draws with it.
		expect((skyLayers[1] as number[])[0]).toBe(((skyLayers[0] as number[])[0] as number) + 2);
		expect((skyLayers[1] as number[]).slice(1, 3)).toEqual([0, 1]);
	});

	test('a description that the engine cannot place throws E1223', () => {
		const { scene } = fakeCore();
		const options = { wgsl: layer };
		for (const [key, value, message] of [
			['frame', 'opaque', 'with the frame "opaque"; a sky layer records at \'background\''],
			['kind', 'fullscreen', 'with the kind "fullscreen"; a sky layer draws'],
			['provides', [], "with the provides []; a sky layer provides 'sky'"],
			['views', ['main'], 'with the views ["main"]; a sky layer draws in'],
			['reads', ['sceneDepth'], 'reading ["sceneDepth"]; a sky layer binds no scene resource.'],
			['reads', ['history'], 'reading ["history"]; a sky layer binds no scene resource.'],
			['writes', ['sceneColor'], 'writing ["sceneColor"]; a sky layer writes no scene resource.'],
			['writes', ['shadowAtlas'], 'writing ["shadowAtlas"]; a sky layer writes no scene resource.'],
		] as const)
			expect(
				thrown(() => scene.setSkyLayer({ ...placed, [key]: value } as never, options)).message,
			).toContain(message);
		expect(thrown(() => scene.setSkyLayer(undefined as never, options)).message).toStartWith(
			'E1223: setSkyLayer() got undefined',
		);
	});

	test('WGSL that the plugin did not compile as a sky layer throws E1215', () => {
		const { scene } = fakeCore();
		expect(
			thrown(() => scene.setSkyLayer(placed, { wgsl: 'fn skyLayer() {}' as never })).message,
		).toStartWith('E1215: setSkyLayer() got WGSL as text');
		expect(
			thrown(() => scene.setSkyLayer(placed, { wgsl: { kind: 'effect' } as never })).message,
		).toStartWith('E1215: setSkyLayer() got "effect", which is not a sky layer');
	});

	test('a value outside 0 to 1 throws E1108', () => {
		const { scene } = fakeCore();
		expect(
			thrown(() => scene.setSkyLayer(placed, { wgsl: layer, opacity: 1.5 })).message,
		).toStartWith('E1108: setSkyLayer() got 1.5 for opacity; it takes 0 to 1');
		const installed = scene.setSkyLayer(placed, { wgsl: layer });
		expect(thrown(() => installed.set({ sun: -0.2 })).message).toStartWith(
			'E1108: SkyLayer.set() got -0.2 for sun; it takes 0 to 1',
		);
		expect(thrown(() => scene.setSkyLayer(placed, undefined as never)).message).toStartWith(
			'E1213: setSkyLayer() got undefined',
		);
	});
});

describe('scene.setBackground', () => {
	/** A texture with `handle` as the engine core's handle. */
	const texture = (handle: number) =>
		new Texture(handle, 4, 4, 1, 'rgba8unorm', 'srgb', 0, undefined as unknown as Textures);

	const none = [C.BACKGROUND_KIND_NONE, 0];

	test('a texture keeps the color, and a color takes the place of a texture', () => {
		const { scene, backgrounds } = fakeCore();
		scene.setBackground('#ff0000');
		scene.setBackground(texture(9));
		expect(backgrounds).toEqual([[1, 0, 0], none, [C.BACKGROUND_KIND_TEXTURE, 9]]);
		scene.setBackground([0, 0, 1]);
		expect(backgrounds.slice(3)).toEqual([[0, 0, 1], none]);
	});

	test('a color is light up to the largest half float, and one outside it throws E1204', () => {
		const { scene, backgrounds } = fakeCore();
		scene.setBackground([0.5, 1, 1.6]);
		scene.setBackground([0, 0, BRIGHTEST]);
		const colors = () =>
			backgrounds.filter((values) => Array.isArray(values) && values.length === 3);
		expect(colors()).toEqual([
			[0.5, 1, 1.6],
			[0, 0, BRIGHTEST],
		]);
		for (const bad of [BRIGHTEST + 1, -0.1, Number.NaN])
			expect(thrown(() => scene.setBackground([0, bad, 0])).message).toContain(
				`Its linear components run from 0 to ${BRIGHTEST}.`,
			);
		expect(colors()).toHaveLength(2);
	});

	test('an environment and a cube map take their options, and a call without them the defaults', () => {
		const { scene, backgrounds, backgroundValues } = fakeCore();
		const sh = new Float32Array(27);
		const env = new Environment(texture(11), 16, 5, 'rgb9e5ufloat', sh);
		scene.setBackground(env, { intensity: 0.5, blur: 0.25, rotation: [0, 1, 2] });
		expect(backgrounds).toEqual([[C.BACKGROUND_KIND_ENVIRONMENT, 11]]);
		const values = backgroundValues();
		expect(values[C.BACKGROUND_VALUE_INTENSITY]).toBe(0.5);
		expect(values[C.BACKGROUND_VALUE_BLUR]).toBe(0.25);
		expect(values.slice(C.BACKGROUND_VALUE_ROTATION, C.BACKGROUND_VALUE_ROTATION + 3)).toEqual([
			0, 1, 2,
		]);
		scene.setBackground(new Cubemap(texture(12), 16));
		expect(backgrounds[1]).toEqual([C.BACKGROUND_KIND_CUBEMAP, 12]);
		const reset = backgroundValues();
		expect(reset[C.BACKGROUND_VALUE_INTENSITY]).toBe(1);
		expect(reset[C.BACKGROUND_VALUE_BLUR]).toBe(0);
		expect(reset.slice(C.BACKGROUND_VALUE_ROTATION, C.BACKGROUND_VALUE_ROTATION + 3)).toEqual([
			0, 0, 0,
		]);
	});

	test("the sky takes three.js's settings and defaults", () => {
		const { scene, backgrounds, backgroundValues } = fakeCore();
		scene.setBackground({ sky: { sunPosition: [1, 2, 3], turbidity: 10, showSunDisc: false } });
		expect(backgrounds).toEqual([[C.BACKGROUND_KIND_SKY, 0]]);
		const values = backgroundValues();
		const at = (place: number) => values[place] as number;
		expect(
			values.slice(C.BACKGROUND_VALUE_SUN_POSITION, C.BACKGROUND_VALUE_SUN_POSITION + 3),
		).toEqual([1, 2, 3]);
		expect(at(C.BACKGROUND_VALUE_TURBIDITY)).toBe(10);
		expect(at(C.BACKGROUND_VALUE_RAYLEIGH)).toBe(1);
		expect(at(C.BACKGROUND_VALUE_MIE_COEFFICIENT)).toBeCloseTo(0.005, 7);
		expect(at(C.BACKGROUND_VALUE_MIE_DIRECTIONAL_G)).toBeCloseTo(0.8, 6);
		expect(at(C.BACKGROUND_VALUE_CLOUD_COVERAGE)).toBeCloseTo(0.4, 6);
		expect(at(C.BACKGROUND_VALUE_CLOUD_SCALE)).toBeCloseTo(0.0002, 9);
		expect(at(C.BACKGROUND_VALUE_TIME)).toBe(0);
		expect(at(C.BACKGROUND_VALUE_SUN_DISC)).toBe(0);
		scene.setBackground({ sky: {} });
		const sun = backgroundValues().slice(
			C.BACKGROUND_VALUE_SUN_POSITION,
			C.BACKGROUND_VALUE_SUN_POSITION + 3,
		);
		expect(sun[1]).toBeCloseTo(0.0349, 6);
		expect(backgroundValues()[C.BACKGROUND_VALUE_SUN_DISC]).toBe(1);
	});

	test("the physical sky's layered clouds take each layer's options and its kind's defaults", () => {
		const { scene, backgroundValues } = fakeCore();
		scene.setBackground({ atmosphere: { cloudCoverage: 0.6 } });
		expect(backgroundValues()[C.BACKGROUND_VALUE_CLOUD_LAYERED]).toBe(0);
		scene.setBackground({
			atmosphere: {
				clouds: {
					layers: [
						{ coverage: 0.8, top: 5000 },
						{ kind: 'cumulonimbus' },
						{ kind: 'cirrus', thickness: 400 },
					],
					wind: 8,
					seed: 3,
				},
			},
		});
		const values = backgroundValues();
		const at = (place: number) => values[place] as number;
		const layer = (k: number, value: number) =>
			at(C.BACKGROUND_VALUE_CLOUD_LAYERS + k * C.CLOUD_LAYER_VALUE_COUNT + value);
		expect(at(C.BACKGROUND_VALUE_CLOUD_LAYERED)).toBe(1);
		expect(at(C.BACKGROUND_VALUE_CLOUD_LAYER_COUNT)).toBe(3);
		expect(at(C.BACKGROUND_VALUE_CLOUD_WIND)).toBe(8);
		expect(at(C.BACKGROUND_VALUE_CLOUD_WIND_DIRECTION)).toBe(90);
		expect(at(C.BACKGROUND_VALUE_CLOUD_SEED)).toBe(3);
		// A layer without a kind is cumulus, with cumulus's heights.
		expect(layer(0, C.CLOUD_LAYER_VALUE_KIND)).toBe(2);
		expect(layer(0, C.CLOUD_LAYER_VALUE_BASE)).toBe(1200);
		expect(layer(0, C.CLOUD_LAYER_VALUE_COVERAGE)).toBeCloseTo(0.8, 6);
		expect(layer(0, C.CLOUD_LAYER_VALUE_TOP)).toBe(5000);
		expect(layer(1, C.CLOUD_LAYER_VALUE_THICKNESS)).toBe(1000);
		expect(layer(1, C.CLOUD_LAYER_VALUE_TOWERS)).toBe(1);
		expect(layer(1, C.CLOUD_LAYER_VALUE_TOP)).toBe(11000);
		// Cirrus is a sheet, and a kind without towers keeps its top at the body's top.
		expect(layer(2, C.CLOUD_LAYER_VALUE_THICKNESS)).toBe(0);
		expect(layer(2, C.CLOUD_LAYER_VALUE_TOP)).toBe(9000);
		expect(layer(2, C.CLOUD_LAYER_VALUE_OPACITY)).toBeCloseTo(0.5, 6);
	});

	test('the shadows of the clouds take their options, and layers of their own', () => {
		const { scene, cloudShadows, backgroundValues } = fakeCore();
		let asked = 0;
		scene.needCloudShadows = () => asked++;
		scene.setCloudShadows(null);
		expect(asked).toBe(0);
		scene.setCloudShadows({});
		scene.setCloudShadows({ intensity: 0.5, distance: 900, height: 400 });
		scene.setCloudShadows({
			clouds: { wind: 9, layers: [{ kind: 'stratus' }, { base: 700, coverage: 0.25 }] },
			time: 12,
		});
		expect(asked).toBe(3);
		expect(cloudShadows).toEqual([
			[-1, 4000, 1500, false, 0],
			[1, 4000, 1500, false, 0],
			[0.5, 900, 400, false, 0],
			[1, 4000, 1500, true, 12],
		]);
		const values = backgroundValues();
		expect(values[C.BACKGROUND_VALUE_CLOUD_LAYER_COUNT]).toBe(2);
		expect(values[C.BACKGROUND_VALUE_CLOUD_WIND]).toBe(9);
		const second = C.BACKGROUND_VALUE_CLOUD_LAYERS + C.CLOUD_LAYER_VALUE_COUNT;
		expect(values[second + C.CLOUD_LAYER_VALUE_BASE]).toBe(700);
		expect(values[second + C.CLOUD_LAYER_VALUE_COVERAGE]).toBe(0.25);
	});

	test('the shadows of the clouds refuse values outside their ranges', () => {
		const { scene, cloudShadows } = fakeCore();
		for (const [options, code] of [
			[{ intensity: 2.5 }, 'E1108'],
			[{ distance: 0 }, 'E1108'],
			[{ height: Number.NaN }, 'E1203'],
			[{ time: Number.POSITIVE_INFINITY }, 'E1203'],
			[{ clouds: null }, 'E1213'],
			[{ clouds: 4 }, 'E1213'],
			[{ clouds: { layers: [{ coverage: 2 }] } }, 'E1108'],
		] as const) {
			let thrown: unknown;
			try {
				scene.setCloudShadows(options as never);
			} catch (error) {
				thrown = error;
			}
			expect((thrown as { code?: string })?.code).toBe(code);
			expect(String(thrown)).toContain('setCloudShadows()');
		}
		expect(cloudShadows).toEqual([]);
	});

	test('a height map gives its samples, downsamples past 256, and clears', () => {
		const { scene, heightMaps } = fakeCore();
		let asked = 0;
		scene.needLandShadows = () => asked++;
		const heights = Float32Array.from({ length: 16 }, (_, k) => k);
		scene.setHeightMap({ size: 120, resolution: 4, heights });
		expect(asked).toBe(1);
		expect(heightMaps).toEqual([[120, 4, 1, [...heights]]]);
		const second = { size: 120, resolution: 4, heights, intensity: 0.5 };
		scene.setHeightMap(second);
		expect(heightMaps.at(-1)).toEqual([120, 4, 0.5, [...heights]]);
		// A terrain clears only the map object it gave, never a later one.
		const before = heightMaps.length;
		scene.clearHeightMapIf({ size: 120, resolution: 4, heights });
		expect(heightMaps).toHaveLength(before);
		scene.clearHeightMapIf(second);
		expect(heightMaps.at(-1)).toEqual([]);
		scene.setHeightMap({ size: 120, resolution: 4, heights, intensity: 0.5 });
		scene.setHeightMap(null);
		expect(heightMaps.at(-1)).toEqual([]);
		// A map past 256 samples a side blends down to 256, holding its corners.
		const side = 257;
		const large = Float32Array.from({ length: side * side }, (_, k) => k % side);
		scene.setHeightMap({ size: 256, resolution: side, heights: large });
		const [, gotSide, , got] = heightMaps.at(-1) as [number, number, number, number[]];
		expect(gotSide).toBe(256);
		expect(got).toHaveLength(256 * 256);
		expect(got[0]).toBe(0);
		expect(got[255]).toBe(256);
		expect(got[256 * 255]).toBe(0);
	});

	test('a height map refuses values outside its ranges and an array of the wrong length', () => {
		const { scene, heightMaps } = fakeCore();
		const heights = new Float32Array(16);
		for (const [options, code] of [
			[{ size: 0, heights }, 'E1108'],
			[{ size: Number.NaN, heights }, 'E1203'],
			[{ size: 100, resolution: 1, heights }, 'E1108'],
			[{ size: 100, resolution: 4.5, heights }, 'E1213'],
			[{ size: 100, resolution: 4, heights, intensity: 2 }, 'E1108'],
			[{ size: 100, resolution: 4, heights, intensity: Number.NaN }, 'E1203'],
			[{ size: 100, resolution: 4, heights: new Float32Array(15) }, 'E1213'],
			[{ size: 100, resolution: 4, heights: [1, 2, 3] }, 'E1213'],
			[
				{
					size: 100,
					resolution: 4,
					heights: new Float32Array(16).fill(Number.POSITIVE_INFINITY, 3, 4),
				},
				'E1203',
			],
		] as const) {
			let thrown: unknown;
			try {
				scene.setHeightMap(options as never);
			} catch (error) {
				thrown = error;
			}
			expect((thrown as { code?: string })?.code).toBe(code);
			expect(String(thrown)).toContain('setHeightMap()');
		}
		expect(heightMaps).toEqual([]);
	});

	test('layered clouds outside their ranges throw before the core sees them', () => {
		const { scene, backgrounds } = fakeCore();
		const clouds = (value: unknown) => () =>
			scene.setBackground({ atmosphere: { clouds: value as never } });
		const cases: [() => void, string][] = [
			[clouds(4), 'E1213'],
			[clouds({ layers: [{}, {}, {}, {}, {}] }), 'E1213'],
			[clouds({ layers: [{ kind: 'nimbus' }] }), 'E1213'],
			[clouds({ layers: [{ coverage: 1.5 }] }), 'E1108'],
			[clouds({ layers: [{ base: -1 }] }), 'E1108'],
			[clouds({ wind: 200 }), 'E1108'],
			[clouds({ seed: 1.5 }), 'E1108'],
		];
		for (const [call, code] of cases) expect(thrown(call).message).toStartWith(`${code}:`);
		expect(backgrounds).toEqual([]);
	});

	test('settings that a background does not take throw before the core sees them', () => {
		const { scene, backgrounds } = fakeCore();
		const cases: [() => void, string][] = [
			[() => scene.setBackground(texture(9), { blur: 0.5 }), 'E1213'],
			[() => scene.setBackground({ sky: {} }, { rotation: [0, 1, 0] }), 'E1213'],
			[() => scene.setBackground({ sky: { sunPosition: [0, 0, 0] } }), 'E1108'],
			[() => scene.setBackground({ sky: { cloudCoverage: 2 } }), 'E1108'],
			[() => scene.setBackground({ sky: { turbidity: Number.NaN } }), 'E1203'],
			[() => scene.setBackground(texture(9), { intensity: -1 }), 'E1108'],
			[() => scene.setBackground({} as never), 'E1204'],
		];
		for (const [call, code] of cases) expect(thrown(call).message).toStartWith(`${code}:`);
		expect(backgrounds).toEqual([]);
	});

	test('a destroyed texture throws E1101', () => {
		const { scene, backgrounds } = fakeCore();
		expect(thrown(() => scene.setBackground(texture(DESTROYED_TEXTURE))).message).toStartWith(
			`E1101: setBackground() was called on a texture (slot ${DESTROYED_TEXTURE}), which was destroyed in frame ${FRAME}.`,
		);
		expect(backgrounds).toEqual([]);
	});
});

describe('development checks', () => {
	test('every call on a destroyed object throws E1101', () => {
		const { scene, box, paint } = fakeCore();
		const rock = scene.createMesh({ name: 'Rock', mesh: box, material: paint });
		const other = scene.createGroup();
		rock.destroy();
		const out = [0, 0, 0, 0];
		const calls: Record<string, () => void> = {
			setPosition: () => rock.setPosition(1, 2, 3),
			setRotation: () => rock.setRotation(0, 0, 0, 1),
			setRotationEuler: () => rock.setRotationEuler(0, 1, 0),
			setScale: () => rock.setScale(2, 2, 2),
			lookAt: () => rock.lookAt(0, 0, 0),
			setVisible: () => rock.setVisible(false),
			setDynamic: () => rock.setDynamic(true),
			destroy: () => rock.destroy(),
			rotateX: () => rock.rotateX(1),
			rotateY: () => rock.rotateY(1),
			rotateZ: () => rock.rotateZ(1),
			translate: () => rock.translate(1, 0, 0),
			getPosition: () => rock.getPosition(out),
			getRotation: () => rock.getRotation(out),
			getWorldPosition: () => rock.getWorldPosition(out),
			getWorldQuaternion: () => rock.getWorldQuaternion(out),
			getWorldMatrix: () => rock.getWorldMatrix([]),
			setParent: () => rock.setParent(other, { keepWorld: true }),
			setMaterial: () => rock.setMaterial(paint),
			setMesh: () => rock.setMesh(box),
			setCastShadows: () => rock.setCastShadows(true),
			setReceiveShadows: () => rock.setReceiveShadows(true),
			setRenderOrder: () => rock.setRenderOrder(1),
			setFrustumCulled: () => rock.setFrustumCulled(false),
			setBounds: () => rock.setBounds([0, 0, 0], 1),
		};
		for (const [name, call] of Object.entries(calls)) {
			const error = thrown(call);
			expect(error.code).toBe('E1101');
			expect(error.message).toStartWith(
				`E1101: ${name}() was called on "Rock" (slot ${rock.slot}), which was destroyed in frame ${FRAME}.`,
			);
		}
		const camera = scene.createPerspectiveCamera();
		camera.destroy();
		expect(thrown(() => camera.setFov(40)).code).toBe('E1101');
		expect(thrown(() => camera.setNearFar(0.5, 50)).code).toBe('E1101');
		expect(thrown(() => camera.setFocalLength(50)).code).toBe('E1101');
	});

	test("a focal length sets the field of view of a full-frame sensor, as three.js's setFocalLength does on a 24 mm film", () => {
		const { scene } = fakeCore();
		const camera = scene.createPerspectiveCamera();
		// three.js's film gauge covers the canvas's longer side; on a square canvas it is the height.
		const theirs = new ThreePerspectiveCamera(50, 1);
		theirs.filmGauge = 24;
		for (const millimetres of [14, 24, 50, 85, 200]) {
			camera.setFocalLength(millimetres);
			theirs.setFocalLength(millimetres);
			expect(camera.fov).toBeCloseTo(theirs.fov, 9);
			expect(camera.focalLength).toBeCloseTo(millimetres, 9);
		}
		// A 50 mm lens sees 27 degrees up and down.
		camera.setFocalLength(50);
		expect(camera.fov).toBeCloseTo(26.99, 2);
		expect(thrown(() => camera.setFocalLength(0)).code).toBe('E1108');
		expect(thrown(() => camera.setFocalLength(Number.NaN)).code).toBe('E1203');
	});

	test('a parent must live, belong to this engine and differ from the object', () => {
		const { scene } = fakeCore();
		const arm = scene.createGroup({ name: 'Arm' });
		const hand = scene.createGroup({ name: 'Hand' });
		const stranger = fakeCore().scene.createGroup({ name: 'Stranger' });
		expect(thrown(() => hand.setParent(hand)).message).toStartWith(
			`E1104: setParent() would put "Hand" (slot ${hand.slot}) under itself.`,
		);
		expect(thrown(() => hand.setParent(stranger)).message).toStartWith(
			`E1103: setParent() got "Stranger" (slot ${stranger.slot}), which is not from this engine.`,
		);
		arm.destroy();
		expect(thrown(() => hand.setParent(arm)).message).toStartWith(
			`E1101: setParent() got "Arm" (slot ${arm.slot}), which was destroyed in frame ${FRAME}.`,
		);
		expect(thrown(() => scene.createGroup({ parent: arm })).code).toBe('E1101');
	});

	test('numbers must be finite, and a radius must not be negative', () => {
		const { scene, box, paint } = fakeCore();
		const rock = scene.createMesh({ name: 'Rock', mesh: box, material: paint });
		const where = `on "Rock" (slot ${rock.slot})`;
		expect(thrown(() => rock.rotateY(Number.NaN)).message).toStartWith(
			`E1203: rotateY() got NaN for angle ${where}.`,
		);
		expect(thrown(() => rock.translate(0, Number.POSITIVE_INFINITY, 0)).message).toStartWith(
			`E1203: translate() got Infinity for y ${where}.`,
		);
		expect(thrown(() => rock.setRenderOrder(Number.NaN)).code).toBe('E1203');
		expect(thrown(() => rock.setBounds([0, Number.NaN, 0], 1)).code).toBe('E1203');
		expect(thrown(() => rock.setBounds([0, 0, 0], Number.NaN)).code).toBe('E1203');
		expect(thrown(() => rock.setBounds([0, 0, 0], -1)).message).toStartWith(
			`E1108: setBounds() got the radius -1 ${where}, below 0.`,
		);
	});

	test('meshes and materials must come from this engine', () => {
		const { scene, box, paint } = fakeCore();
		const other = fakeCore();
		const rock = scene.createMesh({ mesh: box, material: paint });
		expect(thrown(() => rock.setMesh(other.box)).message).toStartWith(
			'E1103: setMesh() got a mesh that is not from this engine.',
		);
		expect(thrown(() => rock.setMaterial(other.paint)).message).toStartWith(
			'E1103: setMaterial() got a material that is not from this engine.',
		);
		expect(thrown(() => scene.createMesh({ mesh: other.box, material: paint })).code).toBe('E1103');
		expect(thrown(() => scene.createMesh({ mesh: box, material: other.paint })).code).toBe('E1103');
	});

	test('a world getter on an object that the frame removed throws in every build', () => {
		const { scene } = fakeCore();
		const gone = scene.createGroup({ name: 'Gone' });
		// The core no longer knows the object, as after the frame that destroyed it.
		expect(thrown(() => gone.getWorldMatrix([])).message).toStartWith(
			`E1101: getWorldMatrix() was called on "Gone" (slot ${gone.slot}), which was destroyed in frame ${FRAME}.`,
		);
	});
});

describe('screenToRay and worldToScreen', () => {
	/** A canvas of 640 x 360 CSS pixels at a pixel ratio of 2. */
	const CSS = [640, 360] as const;
	const setup = () => {
		const core = fakeCore();
		core.setCanvas(CSS[0] * 2, CSS[1] * 2, CSS[0], CSS[1]);
		return core;
	};
	const world = (position: [number, number, number], euler: [number, number, number], scale = 1) =>
		new Matrix4().compose(
			new Vector3(...position),
			new Quaternion().setFromEuler(new ThreeObject().rotation.set(...euler)),
			new Vector3(scale, scale, scale),
		);
	/** three.js's ray through the point, from a camera whose matrices `world` places. */
	const threeRay = (
		camera: ThreePerspectiveCamera | ThreeOrthographicCamera,
		matrix: Matrix4,
		x: number,
		y: number,
	) => {
		camera.matrixWorld.copy(matrix);
		camera.matrixWorldInverse.copy(matrix).invert();
		camera.updateProjectionMatrix();
		const caster = new Raycaster();
		caster.setFromCamera(new Vector2((x / CSS[0]) * 2 - 1, 1 - (y / CSS[1]) * 2), camera);
		return [...caster.ray.origin.toArray(), ...caster.ray.direction.toArray()];
	};
	const rayOf = (ray: { origin: number[]; direction: number[] }) => [
		...ray.origin,
		...ray.direction,
	];
	const newRay = () => ({ origin: [0, 0, 0], direction: [0, 0, 0] });
	const POINTS = [
		[320, 180],
		[0, 0],
		[640, 360],
		[17.5, 301.25],
	] as const;

	test('a perspective ray matches three.js, scaled cameras included', () => {
		const { scene, setWorld } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 60, near: 0.5, far: 300 });
		const theirs = new ThreePerspectiveCamera(60, CSS[0] / CSS[1], 0.5, 300);
		const ray = newRay();
		for (const scale of [1, 2.5]) {
			const matrix = world([3, -2, 7], [0.3, -1.2, 0.1], scale);
			setWorld(camera, matrix);
			for (const [x, y] of POINTS) {
				camera.screenToRay(x, y, ray);
				expectClose(rayOf(ray), threeRay(theirs, matrix, x, y), 9);
			}
		}
	});

	test("an orthographic ray has three.js's direction, and starts on the near plane", () => {
		const { scene, setWorld } = setup();
		const matrix = world([-4, 9, 2], [-0.7, 0.4, 0.2]);
		const ray = newRay();
		// A view made from edges keeps them; a view made from a height follows the canvas.
		const edges = scene.createOrthographicCamera({
			left: -3,
			right: 5,
			top: 2,
			bottom: -4,
			near: -2,
		});
		setWorld(edges, matrix);
		const theirEdges = new ThreeOrthographicCamera(-3, 5, 2, -4, -2, 2000);
		const tall = scene.createOrthographicCamera({ height: 10, near: 1, far: 50 });
		setWorld(tall, matrix);
		const half = (10 * CSS[0]) / CSS[1] / 2;
		const theirTall = new ThreeOrthographicCamera(-half, half, 5, -5, 1, 50);
		// three.js starts the ray on the camera's plane, which misses what a near plane behind the
		// camera shows: the engine starts it `near` further along.
		const onNear = (ray: number[], near: number) => [
			...[0, 1, 2].map((k) => (ray[k] as number) + near * (ray[3 + k] as number)),
			...ray.slice(3),
		];
		for (const [x, y] of POINTS) {
			edges.screenToRay(x, y, ray);
			expectClose(rayOf(ray), onNear(threeRay(theirEdges, matrix, x, y), -2), 9);
			tall.screenToRay(x, y, ray);
			expectClose(rayOf(ray), onNear(threeRay(theirTall, matrix, x, y), 1), 9);
		}
	});

	test('the lens takes the shape of the canvas in device pixels, as the frame draws it', () => {
		const { scene, setWorld, setCanvas } = setup();
		// 401 x 200 device pixels show on 200 x 100 CSS pixels: a shape a little wider than 2.
		setCanvas(401, 200, CSS[0], CSS[1]);
		const camera = scene.createPerspectiveCamera({ fov: 45 });
		const matrix = world([1, 2, 3], [0.2, 0.5, 0]);
		setWorld(camera, matrix);
		const ray = newRay();
		camera.screenToRay(600, 40, ray);
		const theirs = new ThreePerspectiveCamera(45, 401 / 200, 0.1, 2000);
		expectClose(rayOf(ray), threeRay(theirs, matrix, 600, 40), 9);
	});

	test('setFov reaches the core at once, changes the extent as its tangent says, and keeps the last set', () => {
		const { scene, setWorld, lenses } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 50 });
		scene.setActiveCamera(camera);
		setWorld(camera, world([0, 0, 0], [0, 0, 0]));
		const ray = newRay();
		/** The view's half-height at one unit of depth, from a vertical field of view in degrees. */
		const halfHeight = (degrees: number) => Math.tan((degrees * Math.PI) / 360);
		/** The half-height that a ray to the top middle of the canvas measures. */
		const measured = () => {
			camera.screenToRay(CSS[0] / 2, 0, ray);
			return (ray.direction[1] as number) / -(ray.direction[2] as number);
		};

		// Setting the camera active sends its lens, and the ray agrees with the field of view.
		expect(camera.fov).toBe(50);
		expect(lenses.at(-1)?.slice(0, 4)).toEqual([
			C.CAMERA_TARGET_VIEW,
			camera.handle,
			camera.layers,
			50,
		]);
		expect(measured()).toBeCloseTo(halfHeight(50), 9);

		// The setter writes the lens at once, so the next frame draws the new view.
		camera.setFov(90);
		expect(camera.fov).toBe(90);
		expect(lenses.at(-1)?.[3]).toBe(90);
		expect(measured()).toBeCloseTo(halfHeight(90), 9);

		// Several sets before the frame leave the last value, so no frame draws a stale lens.
		for (const degrees of [20, 70, 35]) camera.setFov(degrees);
		expect(lenses.at(-1)?.[3]).toBe(35);
		expect(camera.fov).toBe(35);
		expect(measured()).toBeCloseTo(halfHeight(35), 9);

		// A value outside the range throws, and the last good lens stands.
		for (const degrees of [0, 180, -20])
			expect(thrown(() => camera.setFov(degrees)).code).toBe('E1108');
		expect(thrown(() => camera.setFov(Number.NaN)).code).toBe('E1203');
		expect(camera.fov).toBe(35);
		expect(measured()).toBeCloseTo(halfHeight(35), 9);
	});

	test('worldToScreen matches three.js project, and inverts screenToRay', () => {
		const { scene, setWorld } = setup();
		const matrix = world([2, 1, 10], [-0.2, 0.3, 0.05]);
		const perspective = scene.createPerspectiveCamera({ fov: 50 });
		const orthographic = scene.createOrthographicCamera({ height: 8 });
		setWorld(perspective, matrix);
		setWorld(orthographic, matrix);
		const half = (8 * CSS[0]) / CSS[1] / 2;
		const pairs = [
			[perspective, new ThreePerspectiveCamera(50, CSS[0] / CSS[1], 0.1, 2000)],
			[orthographic, new ThreeOrthographicCamera(-half, half, 4, -4, 0.1, 2000)],
		] as const;
		const out = [0, 0, 0];
		const ray = newRay();
		for (const [mine, theirs] of pairs) {
			theirs.matrixWorld.copy(matrix);
			theirs.matrixWorldInverse.copy(matrix).invert();
			theirs.updateProjectionMatrix();
			for (const point of [
				[1, 2, 3],
				[-2.5, 0.5, -4],
			]) {
				mine.worldToScreen(point, out);
				const ndc = new Vector3(...point).project(theirs);
				const depth = -new Vector3(...point).applyMatrix4(theirs.matrixWorldInverse).z;
				expectClose(out, [((ndc.x + 1) / 2) * CSS[0], ((1 - ndc.y) / 2) * CSS[1], depth], 7);
				// The ray through the point's place on the canvas passes through the point.
				mine.screenToRay(out[0] as number, out[1] as number, ray);
				const along = new Vector3(...point).sub(new Vector3(...ray.origin));
				const across = along.clone().cross(new Vector3(...ray.direction));
				expect(across.length()).toBeLessThan(1e-9);
			}
		}
	});

	test("a lens shift moves rays and screen points as three.js's setViewOffset on a full view does", () => {
		const { scene, setWorld, lenses } = setup();
		const matrix = world([3, -2, 7], [0.3, -1.2, 0.1]);
		const ray = newRay();
		const out = [0, 0, 0];
		// setViewOffset(width, height, x, y, width, height) is a shift of (x / width, -y / height):
		// its y counts down the canvas, and the shift's counts up.
		const [offsetX, offsetY] = [160, -54];
		const shift = [offsetX / CSS[0], -offsetY / CSS[1]] as const;
		const perspective = scene.createPerspectiveCamera({ fov: 60, near: 0.5, far: 300 });
		const tall = scene.createOrthographicCamera({ height: 10, near: 1, far: 50 });
		const edges = scene.createOrthographicCamera({ left: -3, right: 5, top: 2, bottom: -4 });
		const half = (10 * CSS[0]) / CSS[1] / 2;
		const pairs = [
			[perspective, new ThreePerspectiveCamera(60, CSS[0] / CSS[1], 0.5, 300), 0],
			[tall, new ThreeOrthographicCamera(-half, half, 5, -5, 1, 50), 1],
			[edges, new ThreeOrthographicCamera(-3, 5, 2, -4, 0.1, 2000), 0.1],
		] as const;
		for (const [mine, theirs, near] of pairs) {
			setWorld(mine, matrix);
			mine.setLensShift(shift[0], shift[1]);
			expect(mine.lensShift).toEqual(shift);
			// The core gets the shift after the lens's other values.
			scene.setActiveCamera(mine);
			expect(lenses.at(-1)?.slice(-2)).toEqual([...shift]);
			theirs.setViewOffset(CSS[0], CSS[1], offsetX, offsetY, CSS[0], CSS[1]);
			for (const [x, y] of POINTS) {
				mine.screenToRay(x, y, ray);
				const theirRay = threeRay(theirs, matrix, x, y);
				// An orthographic ray starts on the near plane, `near` along three.js's.
				const start = mine.isOrthographic ? near : 0;
				for (let k = 0; k < 3; k++)
					theirRay[k] = (theirRay[k] as number) + start * (theirRay[3 + k] as number);
				expectClose(rayOf(ray), theirRay, 9);
			}
			for (const point of [
				[1, 2, 3],
				[-2.5, 0.5, -4],
			]) {
				mine.worldToScreen(point, out);
				const ndc = new Vector3(...point).project(theirs);
				expectClose(out.slice(0, 2), [((ndc.x + 1) / 2) * CSS[0], ((1 - ndc.y) / 2) * CSS[1]], 7);
			}
		}
		// A copy keeps the shift, and a shift of zero gives the plain lens back.
		const copy = perspective.twin(99) as typeof perspective;
		expect(copy.lensShift).toEqual(shift);
		perspective.setLensShift(0, 0);
		setWorld(perspective, matrix);
		perspective.screenToRay(17.5, 301.25, ray);
		const plain = new ThreePerspectiveCamera(60, CSS[0] / CSS[1], 0.5, 300);
		expectClose(rayOf(ray), threeRay(plain, matrix, 17.5, 301.25), 9);
	});

	test("a shifted view's ray and screen point match three.js's in the view's rectangle", () => {
		const { scene, setWorld } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 50, near: 0.5, far: 300 });
		const matrix = world([3, -2, 7], [0.3, -1.2, 0.1]);
		setWorld(camera, matrix);
		camera.setLensShift(-0.3, 0.2);
		// The right half of the canvas: 320 x 360 CSS pixels, and the shift's share of that.
		const view = scene.createView({ camera, rect: [0.5, 0, 0.5, 1] });
		const theirs = new ThreePerspectiveCamera(50, 320 / 360, 0.5, 300);
		theirs.setViewOffset(320, 360, -0.3 * 320, -0.2 * 360, 320, 360);
		theirs.matrixWorld.copy(matrix);
		theirs.matrixWorldInverse.copy(matrix).invert();
		theirs.updateProjectionMatrix();
		const ray = newRay();
		const out = [0, 0, 0];
		for (const [x, y] of [
			[320, 0],
			[640, 360],
			[401.5, 77.25],
		] as const) {
			view.screenToRay(x, y, ray);
			const caster = new Raycaster();
			caster.setFromCamera(new Vector2(((x - 320) / 320) * 2 - 1, 1 - (y / 360) * 2), theirs);
			expectClose(
				rayOf(ray),
				[...caster.ray.origin.toArray(), ...caster.ray.direction.toArray()],
				9,
			);
		}
		const point = [1, -3, -2];
		view.worldToScreen(point, out);
		const ndc = new Vector3(...point).project(theirs);
		expectClose(out.slice(0, 2), [320 + ((ndc.x + 1) / 2) * 320, ((1 - ndc.y) / 2) * 360], 7);
	});

	test("a view's ray takes the view's rectangle and shape, and its center looks straight ahead", () => {
		const { scene, setWorld } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 50, near: 0.5, far: 300 });
		const matrix = world([3, -2, 7], [0.3, -1.2, 0.1]);
		setWorld(camera, matrix);
		// The right half of the canvas: 320 x 360 CSS pixels, a shape narrower than the canvas's.
		const view = scene.createView({ camera, rect: [0.5, 0, 0.5, 1] });
		const ray = newRay();
		view.screenToRay(480, 180, ray);
		const forward = new Vector3(0, 0, -1).transformDirection(matrix);
		const eye = new Vector3().setFromMatrixPosition(matrix);
		expectClose(rayOf(ray), [...eye.toArray(), ...forward.toArray()], 9);
		// Each point matches three.js's ray through the same point of a canvas of the view's shape.
		const theirs = new ThreePerspectiveCamera(50, 320 / 360, 0.5, 300);
		for (const [x, y] of [
			[320, 0],
			[640, 360],
			[401.5, 77.25],
		] as const) {
			view.screenToRay(x, y, ray);
			const ndc = new Vector2(((x - 320) / 320) * 2 - 1, 1 - (y / 360) * 2);
			theirs.matrixWorld.copy(matrix);
			theirs.matrixWorldInverse.copy(matrix).invert();
			theirs.updateProjectionMatrix();
			const caster = new Raycaster();
			caster.setFromCamera(ndc, theirs);
			expectClose(
				rayOf(ray),
				[...caster.ray.origin.toArray(), ...caster.ray.direction.toArray()],
				9,
			);
		}
	});

	test("a view's worldToScreen places points in its rectangle, and inverts its screenToRay", () => {
		const { scene, setWorld } = setup();
		const matrix = world([2, 1, 10], [-0.2, 0.3, 0.05]);
		const perspective = scene.createPerspectiveCamera({ fov: 50 });
		const orthographic = scene.createOrthographicCamera({ height: 8 });
		setWorld(perspective, matrix);
		setWorld(orthographic, matrix);
		// A picture in picture at the bottom left, wider than the canvas's shape.
		const rect = [0.05, 0.6, 0.5, 0.25] as const;
		const out = [0, 0, 0];
		const ray = newRay();
		for (const camera of [perspective, orthographic]) {
			const view = scene.createView({ camera, rect });
			// The camera's own forward point lands at the rectangle's center.
			const ahead = new Vector3(0, 0, -6).applyMatrix4(matrix);
			view.worldToScreen(ahead.toArray(), out);
			expectClose(out, [(0.05 + 0.25) * 640, (0.6 + 0.125) * 360, 6], 7);
			for (const point of [
				[1, 2, 3],
				[-2.5, 0.5, -4],
			]) {
				view.worldToScreen(point, out);
				view.screenToRay(out[0] as number, out[1] as number, ray);
				const along = new Vector3(...point).sub(new Vector3(...ray.origin));
				const across = along.clone().cross(new Vector3(...ray.direction));
				expect(across.length()).toBeLessThan(1e-9);
			}
			view.destroy();
		}
	});

	test('scene.viewAt finds the view on top under a point, and none outside every view', () => {
		const { scene } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 60 });
		const left = scene.createView({ camera, rect: [0, 0, 0.5, 1] });
		const inset = scene.createView({ camera, rect: [0.25, 0.25, 0.5, 0.5] });
		expect(scene.viewAt(10, 10)).toBe(left);
		expect(scene.viewAt(320, 180)).toBe(inset);
		expect(scene.viewAt(600, 10)).toBeUndefined();
		expect(left.contains(0, 0)).toBe(true);
		expect(left.contains(320, 0)).toBe(false);
		inset.destroy();
		expect(scene.viewAt(320, 180)).toBeUndefined();
		expect(scene.viewAt(200, 180)).toBe(left);
		expect(thrown(() => inset.screenToRay(0, 0, newRay())).message).toStartWith(
			'E1101: screenToRay() was called on a view that was removed',
		);
		expect(thrown(() => left.screenToRay(Number.NaN, 0, newRay())).message).toContain(
			'screenToRay() got NaN for x',
		);
	});

	test('worldToScreen keeps its precision far from the origin', () => {
		const { scene, setWorld } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 90 });
		// 6,378 km out, where a 32-bit float steps by half a meter.
		setWorld(camera, new Matrix4().makeTranslation(6_378_000.25, 0, 0));
		const out = [0, 0, 0];
		camera.worldToScreen([6_378_000.25 + 0.01, 0, -10], out);
		// At 90 degrees, 10 m away the view is 20 m tall and 20 * 16 / 9 m wide.
		expectClose(out, [320 + (0.01 / ((20 * 16) / 9)) * 640, 180, 10], 6);
	});

	test('a ray from an input event uses the camera of the frame that the event names', () => {
		const { scene, setWorld, eventFrames } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 60 });
		const other = scene.createPerspectiveCamera({ fov: 60 });
		scene.setActiveCamera(camera);
		const theirs = new ThreePerspectiveCamera(60, CSS[0] / CSS[1], 0.1, 2000);
		// A fast pan: each frame turns the camera a tenth of a radian further.
		const frameWorld = (frame: number) => world([0, 1, 5], [0, frame * 0.1, 0]);
		for (let frame = 1; frame <= 5; frame++) {
			setWorld(camera, frameWorld(frame));
			scene.keepFrameCamera(frame, CSS[0] * 2, CSS[1] * 2);
		}
		setWorld(camera, frameWorld(6));
		setWorld(other, frameWorld(6));
		const ray = newRay();
		const [x, y] = [100.5, 80.25];
		// An event that came while frame 3 was on screen.
		eventFrames.set(`${x},${y}`, 3);
		camera.screenToRay(x, y, ray);
		expectClose(rayOf(ray), threeRay(theirs, frameWorld(3), x, y), 9);
		// Another point, or another camera, uses the camera as it stands.
		camera.screenToRay(x + 1, y, ray);
		expectClose(rayOf(ray), threeRay(theirs, frameWorld(6), x + 1, y), 9);
		other.screenToRay(x, y, ray);
		expectClose(rayOf(ray), threeRay(theirs, frameWorld(6), x, y), 9);
		// The ring keeps four views: frame 1's place now holds frame 5's.
		eventFrames.set(`${x},${y}`, 1);
		camera.screenToRay(x, y, ray);
		expectClose(rayOf(ray), threeRay(theirs, frameWorld(6), x, y), 9);
		// A frame drawn from another camera does not lend its camera to this one.
		scene.setActiveCamera(other);
		setWorld(other, frameWorld(7));
		scene.keepFrameCamera(7, CSS[0] * 2, CSS[1] * 2);
		eventFrames.set(`${x},${y}`, 7);
		camera.screenToRay(x, y, ray);
		expectClose(rayOf(ray), threeRay(theirs, frameWorld(6), x, y), 9);
		other.screenToRay(x, y, ray);
		expectClose(rayOf(ray), threeRay(theirs, frameWorld(7), x, y), 9);
	});

	test("a pointer event's ray takes its frame's camera and layers, whichever camera is active", () => {
		const { scene, setWorld } = setup();
		const first = scene.createPerspectiveCamera({ fov: 60 });
		const second = scene.createPerspectiveCamera({ fov: 60 });
		first.setLayers(0b101);
		const theirs = new ThreePerspectiveCamera(60, CSS[0] / CSS[1], 0.1, 2000);
		const frameWorld = (frame: number) => world([0, 1, 5], [0, frame * 0.1, 0]);
		scene.setActiveCamera(first);
		setWorld(first, frameWorld(1));
		scene.keepFrameCamera(1, CSS[0] * 2, CSS[1] * 2);
		scene.setActiveCamera(second);
		setWorld(second, frameWorld(2));
		const ray = newRay();
		const point = new Float64Array([100.5, 80.25]);
		const cameras = scene.frameCameras;
		expect(cameras.frameRay(1, point, ray, second)).toBe(0b101);
		expectClose(rayOf(ray), threeRay(theirs, frameWorld(1), 100.5, 80.25), 9);
		// A frame that the ring does not hold takes the active camera as it stands.
		expect(cameras.frameRay(2, point, ray, second)).toBe(1);
		expectClose(rayOf(ray), threeRay(theirs, frameWorld(2), 100.5, 80.25), 9);
		expect(cameras.frameRay(2, point, ray, undefined)).toBe(-1);
	});

	test('each frame of the setup keeps its own camera, and a run of one view shares an entry', () => {
		const { scene, setWorld, eventFrames } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 60 });
		scene.setActiveCamera(camera);
		const theirs = new ThreePerspectiveCamera(60, CSS[0] / CSS[1], 0.1, 2000);
		const frameWorld = (frame: number) => world([0, 1, 5], [0, frame * 0.1, 0]);
		const keep = (frame: number) => scene.keepFrameCamera(frame, CSS[0] * 2, CSS[1] * 2);
		const ray = newRay();
		const [x, y] = [100.5, 80.25];
		const rayAt = (frame: number) => {
			eventFrames.set(`${x},${y}`, frame);
			camera.screenToRay(x, y, ray);
			return rayOf(ray);
		};
		// The setup draws frame 1, then turns its camera and draws frame 2.
		setWorld(camera, frameWorld(1));
		keep(1);
		setWorld(camera, frameWorld(2));
		// The preset check's frames repeat the setup's last view, far more of them than the ring has
		// entries.
		for (let frame = 2; frame <= 20; frame++) keep(frame);
		// The sketch's first frames turn the camera on.
		for (let frame = 21; frame <= 22; frame++) {
			setWorld(camera, frameWorld(frame));
			keep(frame);
		}
		expectClose(rayAt(1), threeRay(theirs, frameWorld(1), x, y), 9);
		expect(scene.frameCameras.frameRay(1, new Float64Array([x, y]), ray, camera)).toBe(1);
		expectClose(rayOf(ray), threeRay(theirs, frameWorld(1), x, y), 9);
		expectClose(rayAt(12), threeRay(theirs, frameWorld(2), x, y), 9);
		expectClose(rayAt(21), threeRay(theirs, frameWorld(21), x, y), 9);
		// Frame 0 means that no frame was on screen yet: the camera as it stands gives the ray.
		expectClose(rayAt(0), threeRay(theirs, frameWorld(22), x, y), 9);
	});

	test('development builds check the point and the camera', () => {
		const { scene, setWorld } = setup();
		const camera = scene.createPerspectiveCamera();
		setWorld(camera, new Matrix4());
		expect(thrown(() => camera.screenToRay(Number.NaN, 0, newRay())).message).toContain(
			'screenToRay() got NaN for x',
		);
		expect(thrown(() => camera.worldToScreen([0, Infinity, 0], [0, 0, 0])).message).toContain(
			'worldToScreen() got Infinity for y',
		);
	});
});

describe('labels', () => {
	/** A canvas of 640 x 360 CSS pixels at a pixel ratio of 2. */
	const CSS = [640, 360] as const;
	const DEVICE = [1280, 720] as const;
	/** A stand-in for an element: the engine writes only its style. */
	const element = () => ({ style: {} as Record<string, string> }) as unknown as HTMLElement;
	/** Where an element's center sits, from its transform, or null while it is hidden. */
	const placeOf = (el: HTMLElement) => {
		if (el.style.visibility === 'hidden') return null;
		const match = /^translate3d\(([^p]+)px,([^p]+)px,0\) translate\(-50%,-50%\)$/.exec(
			el.style.transform,
		);
		if (!match) throw new Error(`unexpected transform ${el.style.transform}`);
		return [Number(match[1]), Number(match[2])];
	};
	/** Frame callbacks that the page labels asked for, which a test runs by hand. */
	let callbacks: FrameRequestCallback[] = [];
	const realFrame = globalThis.requestAnimationFrame;
	beforeEach(() => {
		callbacks = [];
		globalThis.requestAnimationFrame = (callback) => callbacks.push(callback);
	});
	afterEach(() => {
		globalThis.requestAnimationFrame = realFrame;
	});

	/**
	 * A sketch's labels and a page's, joined as the engine joins them: the sketch's slots reach the
	 * page at once, and `show` presents a frame as the thread that draws does.
	 */
	const setup = (capacity = 8, capacity3d = 8, drawsHere = true) => {
		const fake = fakeCore();
		fake.setCanvas(DEVICE[0], DEVICE[1], CSS[0], CSS[1]);
		const buffer = createControlBuffer(false, capacity, capacity3d);
		const views = controlViews(buffer);
		views.slots[Slot.Running] = 1;
		views.slotFloats[Slot.CanvasCssWidth] = CSS[0];
		views.slotFloats[Slot.CanvasCssHeight] = CSS[1];
		const region = controlLabels(buffer) as LabelRegion;
		const page = new LabelLoop(views, drawsHere, new LabelSlots());
		const sent: [string, number, number, number][] = [];
		const ui = new Ui(
			region,
			fake.scene,
			fake.core,
			fake.scene.frameCameras,
			(id, table, slot, gen) => {
				sent.push([id, table, slot, gen]);
				page.setSlot(id, table, slot, gen);
			},
		);
		return {
			...fake,
			ui,
			page,
			region,
			sent,
			/** Records frame `frame`'s labels, as the sketch thread does after the frame records. */
			record: (frame: number) => ui.project(frame, DEVICE[0], DEVICE[1]),
			/** Presents frame `frame`, and lets the page move its elements. */
			show: (frame: number) => {
				presentLabels(region, frame);
				page.update();
			},
		};
	};
	const world = (position: [number, number, number], euler: [number, number, number], scale = 1) =>
		new Matrix4().compose(
			new Vector3(...position),
			new Quaternion().setFromEuler(new ThreeObject().rotation.set(...euler)),
			new Vector3(scale, scale, scale),
		);
	/**
	 * Where three.js's CSS2DRenderer puts the center of a CSS2DObject at `offset` under an object
	 * with world matrix `parent`, or null where it hides it.
	 */
	const css2d = (
		camera: ThreePerspectiveCamera | ThreeOrthographicCamera,
		parent: Matrix4,
		offset: [number, number, number],
	) => {
		const viewProjection = new Matrix4().multiplyMatrices(
			camera.projectionMatrix,
			camera.matrixWorldInverse,
		);
		const v = new Vector3(...offset).applyMatrix4(parent).applyMatrix4(viewProjection);
		if (v.z < -1 || v.z > 1) return null;
		return [v.x * (CSS[0] / 2) + CSS[0] / 2, -v.y * (CSS[1] / 2) + CSS[1] / 2];
	};

	test("labels sit where three.js's CSS2DRenderer puts them, with both lenses", () => {
		const { scene, setWorld, ui, page, record, show } = setup();
		const cameraMatrix = world([2, 1, 10], [-0.2, 0.3, 0.05]);
		const perspective = scene.createPerspectiveCamera({ fov: 50, near: 0.5, far: 30 });
		const half = (8 * CSS[0]) / CSS[1] / 2;
		const orthographic = scene.createOrthographicCamera({ height: 8, near: 0.5, far: 30 });
		setWorld(perspective, cameraMatrix);
		setWorld(orthographic, cameraMatrix);
		const pairs = [
			[perspective, new ThreePerspectiveCamera(50, CSS[0] / CSS[1], 0.5, 30)],
			[orthographic, new ThreeOrthographicCamera(-half, half, 4, -4, 0.5, 30)],
		] as const;
		// A turned and scaled object, whose offset turns and scales with it, and one past the far plane.
		const near = scene.createGroup();
		const nearMatrix = world([1, 2, 3], [0.4, -0.7, 0.2], 1.5);
		setWorld(near, nearMatrix);
		const far = scene.createGroup();
		const farMatrix = world([0, 0, -40], [0, 0, 0]);
		setWorld(far, farMatrix);
		const offset: [number, number, number] = [0, 2, 0.5];
		ui.trackLabel(near, 'near', { offset });
		ui.trackLabel(far, 'far');
		const nearElement = element();
		const farElement = element();
		page.bind('near', nearElement);
		page.bind('far', farElement);
		let frame = 0;
		// Each lens plain, then shifted, as three.js's setViewOffset on a full view shifts it.
		for (const shift of [
			[0, 0],
			[0.3, -0.2],
		] as const) {
			for (const [mine, theirs] of pairs) {
				mine.setLensShift(shift[0], shift[1]);
				if (shift[0] !== 0)
					theirs.setViewOffset(
						CSS[0],
						CSS[1],
						shift[0] * CSS[0],
						-shift[1] * CSS[1],
						CSS[0],
						CSS[1],
					);
				theirs.matrixWorld.copy(cameraMatrix);
				theirs.matrixWorldInverse.copy(cameraMatrix).invert();
				theirs.updateProjectionMatrix();
				scene.setActiveCamera(mine);
				record(++frame);
				show(frame);
				expectClose(
					placeOf(nearElement) as number[],
					css2d(theirs, nearMatrix, offset) as number[],
					3,
				);
				expect(css2d(theirs, farMatrix, [0, 0, 0])).toBeNull();
				expect(placeOf(farElement)).toBeNull();
			}
		}
	});

	test('a label hides with its object, its ancestors, outside the layers the camera draws, and behind it', () => {
		const { scene, setWorld, ui, page, record, show, take } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 60 });
		setWorld(camera, world([0, 0, 10], [0, 0, 0]));
		scene.setActiveCamera(camera);
		const parent = scene.createGroup();
		const object = scene.createGroup({ parent });
		setWorld(object, world([0, 0, 0], [0, 0, 0]));
		ui.trackLabel(object, 'a');
		const el = element();
		page.bind('a', el);
		let frame = 0;
		const placed = () => {
			take();
			record(++frame);
			show(frame);
			return placeOf(el);
		};
		expectClose(placed() as number[], [320, 180], 4);
		object.setVisible(false);
		expect(placed()).toBeNull();
		object.setVisible(true);
		parent.setVisible(false);
		expect(placed()).toBeNull();
		parent.setVisible(true);
		object.setLayers(1 << 3);
		expect(placed()).toBeNull();
		object.setLayers(1);
		setWorld(object, world([0, 0, 20], [0, 0, 0]));
		expect(placed()).toBeNull();
		setWorld(object, world([1, 0, 0], [0, 0, 0]));
		expect(placed()).not.toBeNull();
	});

	test('the page shows the labels of the frame on screen, not of the frame being recorded', () => {
		const { scene, setWorld, ui, page, record, show } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 60 });
		setWorld(camera, world([0, 0, 10], [0, 0, 0]));
		scene.setActiveCamera(camera);
		const box = scene.createGroup();
		setWorld(box, world([0, 0, 0], [0, 0, 0]));
		ui.trackLabel(box, 'box');
		const el = element();
		page.bind('box', el);
		// A fast pan: each frame turns the camera further, so each frame has its own place.
		const places: number[][] = [];
		for (let frame = 1; frame <= 3; frame++) {
			setWorld(camera, world([0, 0, 10], [0, frame * 0.1, 0]));
			record(frame);
			const out = [0, 0, 0];
			camera.worldToScreen([0, 0, 0], out);
			places[frame] = out.slice(0, 2);
		}
		// Frame 3 is recorded, but the thread that draws presents frame 2 from its own table.
		show(2);
		expectClose(placeOf(el) as number[], places[2] as number[], 4);
		expect(Math.abs((places[3]?.[0] as number) - (places[2]?.[0] as number))).toBeGreaterThan(20);
	});

	test("a slot that passes to another label never shows the first label's element there", () => {
		const { scene, setWorld, ui, page, record, show, sent } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 60 });
		setWorld(camera, world([0, 0, 10], [0, 0, 0]));
		scene.setActiveCamera(camera);
		const first = scene.createGroup();
		setWorld(first, world([0, 0, 0], [0, 0, 0]));
		const second = scene.createGroup();
		setWorld(second, world([2, 0, 0], [0, 0, 0]));
		ui.trackLabel(first, 'a');
		const a = element();
		page.bind('a', a);
		record(1);
		show(1);
		expect(placeOf(a)).not.toBeNull();
		ui.untrackLabel('a');
		ui.trackLabel(second, 'b');
		expect(sent).toEqual([
			['a', 0, 0, 0],
			['a', 0, -1, 0],
			// The freed slot passes to 'b' under a new generation.
			['b', 0, 0, 1],
		]);
		// The page still binds 'a', which now has no slot, while 'b' takes slot 0.
		const b = element();
		page.bind('b', b);
		record(2);
		show(2);
		expect(placeOf(a)).toBeNull();
		expect(placeOf(b)).not.toBeNull();
		// A label whose object the sketch destroys stops, and gives its slot back.
		second.destroy();
		record(3);
		show(3);
		expect(sent.at(-1)).toEqual(['b', 0, -1, 0]);
		expect(placeOf(b)).toBeNull();
	});

	test('a full table and an id that is not a string fail with E1219', () => {
		const { scene, ui } = setup(2);
		const object = scene.createGroup();
		ui.trackLabel(object, 'one');
		ui.trackLabel(object, 'two');
		ui.trackLabel(object, 'two', { offset: [0, 1, 0] });
		expect(thrown(() => ui.trackLabel(object, 'three')).message).toStartWith(
			'E1219: trackLabel() could not track "three": the engine already tracks 2 labels.',
		);
		ui.untrackLabel('one');
		ui.trackLabel(object, 'three');
		expect(thrown(() => ui.trackLabel(object, '')).message).toStartWith(
			"E1219: trackLabel() got an empty string as a label's id.",
		);
		expect(thrown(() => ui.untrackLabel(7 as unknown as string)).message).toStartWith(
			"E1219: untrackLabel() got 7 as a label's id.",
		);
	});

	test('the page runs a frame loop only while an element is bound, where a worker draws', () => {
		const { scene, ui, page } = setup(8, 0, false);
		ui.trackLabel(scene.createGroup(), 'a');
		expect(callbacks).toHaveLength(0);
		const a = element();
		page.bind('a', a);
		expect(callbacks).toHaveLength(1);
		const b = element();
		page.bind('b', b);
		page.unbind('b', b);
		expect(callbacks).toHaveLength(1);
		(callbacks.shift() as FrameRequestCallback)(0);
		expect(callbacks).toHaveLength(1);
		page.unbind('a', a);
		(callbacks.shift() as FrameRequestCallback)(0);
		expect(callbacks).toHaveLength(0);
	});

	test('an element moves only by half a pixel or more, and never from a table being copied', () => {
		const { scene, setWorld, ui, page, record, show, region } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 60 });
		setWorld(camera, world([0, 0, 10], [0, 0, 0]));
		scene.setActiveCamera(camera);
		const object = scene.createGroup();
		setWorld(object, world([0, 0, 0], [0, 0, 0]));
		ui.trackLabel(object, 'a');
		const el = element();
		page.bind('a', el);
		record(1);
		show(1);
		const first = el.style.transform;
		// About 0.2 CSS pixels to the right: too little to move the element.
		setWorld(object, world([0.004, 0, 0], [0, 0, 0]));
		record(2);
		show(2);
		expect(el.style.transform).toBe(first);
		setWorld(object, world([0.5, 0, 0], [0, 0, 0]));
		record(3);
		presentLabels(region, 3);
		// The thread that draws is in the middle of another copy: the counter is odd.
		Atomics.add(region.ints, 0, 1);
		expect(labelSequence(region) & 1).toBe(1);
		page.update();
		expect(el.style.transform).toBe(first);
		Atomics.add(region.ints, 0, 1);
		page.update();
		expect(el.style.transform).not.toBe(first);
	});

	test('the first bind loads the element loop, and binds made meanwhile wait for it', async () => {
		const buffer = createControlBuffer(false, 4);
		const views = controlViews(buffer);
		const page = new PageLabels(views, true);
		page.setSlot('a', 0, 2, 5);
		const a = element();
		const b = element();
		page.bind('a', a);
		page.bind('b', b)();
		expect(a.style.visibility).toBe('hidden');
		expect(page.frame).toBe(0);
		// The loop loads in a later task; once it has, its bind of 'a' has set the element up.
		for (let k = 0; k < 20 && a.style.position !== 'absolute'; k++)
			await new Promise((resolve) => setTimeout(resolve, 5));
		expect(a.style.position).toBe('absolute');
		expect(b.style.position).toBeUndefined();
	});

	/** The numbers of a CSS matrix3d, in the order that CSS takes them. */
	const matrixOf = (transform: string) => {
		const match = /matrix3d\(([^)]+)\)/.exec(transform);
		if (!match) throw new Error(`unexpected transform ${transform}`);
		return (match[1] as string).split(',').map(Number);
	};
	/** The numbers that three.js's CSS3DRenderer writes for an object's world matrix. */
	const css3dObject = (matrix: Matrix4) => {
		const e = matrix.elements;
		return [
			e[0],
			e[1],
			e[2],
			e[3],
			-(e[4] as number),
			-(e[5] as number),
			-(e[6] as number),
			-(e[7] as number),
			e[8],
			e[9],
			e[10],
			e[11],
			e[12],
			e[13],
			e[14],
			e[15],
		] as number[];
	};
	/** The numbers that three.js's CSS3DRenderer writes for a camera's view matrix. */
	const css3dCamera = (inverse: Matrix4) => {
		const e = inverse.elements;
		return [
			e[0],
			-(e[1] as number),
			e[2],
			e[3],
			e[4],
			-(e[5] as number),
			e[6],
			e[7],
			e[8],
			-(e[9] as number),
			e[10],
			e[11],
			e[12],
			-(e[13] as number),
			e[14],
			e[15],
		] as number[];
	};

	test("a 3D label's element takes the matrix that three.js's CSS3DRenderer gives it", () => {
		const { scene, setWorld, ui, page, record, show } = setup();
		const cameraMatrix = world([2, 1, 10], [-0.2, 0.3, 0.05]);
		const perspective = scene.createPerspectiveCamera({ fov: 50, near: 0.5, far: 30 });
		const half = (8 * CSS[0]) / CSS[1] / 2;
		const orthographic = scene.createOrthographicCamera({ height: 8, near: 0.5, far: 30 });
		setWorld(perspective, cameraMatrix);
		setWorld(orthographic, cameraMatrix);
		const pairs = [
			[perspective, new ThreePerspectiveCamera(50, CSS[0] / CSS[1], 0.5, 30)],
			[orthographic, new ThreeOrthographicCamera(-half, half, 4, -4, 0.5, 30)],
		] as const;
		// A turned and scaled object, whose offset turns and scales with it.
		const objectMatrix = world([1, 2, 3], [0.4, -0.7, 0.2], 1.5);
		const object = scene.createGroup();
		setWorld(object, objectMatrix);
		const offset: [number, number, number] = [0, 2, 0.5];
		ui.trackLabel(object, 'plate', { transform: 'world', offset });
		const plate = element();
		page.bind('plate', plate);
		let frame = 0;
		for (const [mine, theirs] of pairs) {
			theirs.matrixWorld.copy(cameraMatrix);
			theirs.matrixWorldInverse.copy(cameraMatrix).invert();
			theirs.updateProjectionMatrix();
			scene.setActiveCamera(mine);
			record(++frame);
			show(frame);
			// The element's center sits at the label's anchor, and it turns with the object.
			const expected = new Matrix4().copy(objectMatrix);
			const anchor = new Vector3(...offset).applyMatrix4(objectMatrix);
			expected.setPosition(anchor);
			expectClose(matrixOf(plate.style.transform as string), css3dObject(expected), 4);
		}
	});

	test("a billboard label's element faces the camera, as three.js's CSS3DSprite does", () => {
		const { scene, setWorld, ui, page, record, show } = setup();
		const cameraMatrix = world([2, 1, 10], [-0.2, 0.3, 0.05]);
		const camera = scene.createPerspectiveCamera({ fov: 50, near: 0.5, far: 30 });
		const theirs = new ThreePerspectiveCamera(50, CSS[0] / CSS[1], 0.5, 30);
		setWorld(camera, cameraMatrix);
		theirs.matrixWorld.copy(cameraMatrix);
		theirs.matrixWorldInverse.copy(cameraMatrix).invert();
		theirs.updateProjectionMatrix();
		scene.setActiveCamera(camera);
		const objectMatrix = world([1, 2, 3], [0.4, -0.7, 0.2], 1.5);
		const object = scene.createGroup();
		setWorld(object, objectMatrix);
		const offset: [number, number, number] = [0.5, 1, 0];
		const turn = 0.4;
		ui.trackLabel(object, 'face', { transform: 'billboard', rotation: turn, offset });
		const face = element();
		page.bind('face', face);
		record(1);
		show(1);
		// three.js's CSS3DSprite takes the camera's own turn, turns it in the element's plane, and
		// places and scales it as the object is.
		const expected = new Matrix4().copy(theirs.matrixWorldInverse).transpose();
		expected.multiply(new Matrix4().makeRotationZ(turn));
		const scale = new Vector3();
		objectMatrix.decompose(new Vector3(), new Quaternion(), scale);
		expected.setPosition(new Vector3(...offset).applyMatrix4(objectMatrix));
		expected.scale(scale);
		// three.js clears the view's turn from the element's last row, which makes the matrix affine.
		for (const k of [3, 7, 11]) expected.elements[k] = 0;
		expected.elements[15] = 1;
		expectClose(matrixOf(face.style.transform as string), css3dObject(expected), 4);
	});

	test('a 3D label hides with its object, the layers the camera draws and beyond the far plane', () => {
		const { scene, setWorld, ui, page, record, show, take } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 60, near: 0.5, far: 30 });
		setWorld(camera, world([0, 0, 10], [0, 0, 0]));
		scene.setActiveCamera(camera);
		const object = scene.createGroup();
		setWorld(object, world([0, 0, 0], [0, 0, 0]));
		ui.trackLabel(object, 'plate', { transform: 'world' });
		const plate = element();
		page.bind('plate', plate);
		let frame = 0;
		const placed = () => {
			take();
			record(++frame);
			show(frame);
			return plate.style.visibility === 'hidden' ? null : plate.style.transform;
		};
		expect(placed()).toContain('matrix3d(');
		object.setVisible(false);
		expect(placed()).toBeNull();
		object.setVisible(true);
		object.setLayers(1 << 3);
		expect(placed()).toBeNull();
		object.setLayers(1);
		setWorld(object, world([0, 0, -40], [0, 0, 0]));
		expect(placed()).toBeNull();
		setWorld(object, world([1, 0, 0], [0, 0, 0]));
		expect(placed()).toContain('matrix3d(');
	});

	test("the containers take the frame's camera, as three.js's CSS3DRenderer builds it", () => {
		const { scene, setWorld, ui, record, region, page } = setup();
		const cameraMatrix = world([2, 1, 10], [-0.2, 0.3, 0.05]);
		const camera = scene.createPerspectiveCamera({ fov: 50, near: 0.5, far: 30 });
		const half = (8 * CSS[0]) / CSS[1] / 2;
		const orthographic = scene.createOrthographicCamera({ height: 8, near: 0.5, far: 30 });
		// A view whose centre is off the camera's axis, as three.js's edges give it.
		const offset = scene.createOrthographicCamera({
			left: -3,
			right: 5,
			top: 2,
			bottom: -4,
			near: 0.5,
			far: 30,
		});
		setWorld(camera, cameraMatrix);
		setWorld(orthographic, cameraMatrix);
		setWorld(offset, cameraMatrix);
		const object = scene.createGroup();
		setWorld(object, world([0, 0, 0], [0, 0, 0]));
		ui.trackLabel(object, 'plate', { transform: 'world' });
		page.bind('plate', element());
		const pairs = [
			[camera, new ThreePerspectiveCamera(50, CSS[0] / CSS[1], 0.5, 30), undefined],
			[orthographic, new ThreeOrthographicCamera(-half, half, 4, -4, 0.5, 30), undefined],
			// three.js puts the view's centre back before its turn, as (-1, -1) for these edges.
			[offset, new ThreeOrthographicCamera(-3, 5, 2, -4, 0.5, 30), [-1, -1]],
		] as const;
		let frame = 0;
		for (const [mine, theirs, center] of pairs) {
			theirs.matrixWorld.copy(cameraMatrix);
			theirs.matrixWorldInverse.copy(cameraMatrix).invert();
			theirs.updateProjectionMatrix();
			scene.setActiveCamera(mine);
			record(++frame);
			presentLabels(region, frame);
			const text = cameraTransform(region.presentedCamera, CSS[0], CSS[1]);
			// The focal length is the projection matrix's scale across half the view's height.
			const focal = (theirs.projectionMatrix.elements[5] as number) * (CSS[1] / 2);
			const focalText = /^(?:perspective|scale)\(([-\d.e+]+)/.exec(text)?.[1];
			expect(Number(focalText)).toBeCloseTo(focal, 3);
			expectClose(matrixOf(text), css3dCamera(theirs.matrixWorldInverse), 4);
			// An orthographic view's centre comes before the turn.
			if (center) expect(text).toContain(`translate(${center[0]}px,${center[1]}px)`);
			// The view's center on the canvas comes last.
			expect(text).toEndWith(`translate(${CSS[0] / 2}px,${CSS[1] / 2}px)`);
			// A lens shift moves the whole image first, as three.js's CSS3DRenderer moves its view
			// element by the view offset of a camera whose offset view is the full view.
			expect(text).not.toStartWith('translate');
			// The record holds 32-bit floats, so the shift is one that they keep exactly.
			mine.setLensShift(0.25, -0.125);
			record(++frame);
			presentLabels(region, frame);
			const shifted = cameraTransform(region.presentedCamera, CSS[0], CSS[1]);
			const [offsetX, offsetY] = [0.25 * CSS[0], 0.125 * CSS[1]];
			expect(shifted).toBe(`translate(${-offsetX}px,${-offsetY}px) ${text}`);
			mine.setLensShift(0, 0);
		}
	});

	test('the containers show the camera of the frame whose labels the elements show', () => {
		const { scene, setWorld, ui, page, record, show, take, region } = setup();
		const camera = scene.createPerspectiveCamera({ fov: 60, near: 0.5, far: 30 });
		setWorld(camera, world([0, 0, 10], [0, 0, 0]));
		scene.setActiveCamera(camera);
		const object = scene.createGroup();
		setWorld(object, world([1, 0, 0], [0, 0, 0]));
		ui.trackLabel(object, 'face', { transform: 'billboard' });
		// Page elements, whose parent takes the container that holds the camera's view.
		type Node = {
			style: Record<string, string>;
			parentElement: Node | null;
			append(...c: Node[]): void;
		};
		const node = (): Node => {
			const made: Node = {
				style: {},
				parentElement: null,
				append: (...children) => {
					for (const child of children) child.parentElement = made;
				},
			};
			return made;
		};
		const realDocument = globalThis.document;
		Object.assign(globalThis, { document: { createElement: node } });
		try {
			const face = node();
			node().append(face);
			page.bind('face', face as unknown as HTMLElement);
			take();
			record(1);
			show(1);
			const container = face.parentElement as Node;
			const cameraOf = (frame: number) =>
				cameraTransform(region.parityCameras[frame & 1] as Float32Array, CSS[0], CSS[1]);
			expect(container.style.transform).toBe(cameraOf(1));
			const first = face.style.transform;
			// The camera rolls a step in each later frame.
			const roll = (frame: number) => {
				setWorld(camera, world([0, 0, 10], [0, 0, 0.1 * (frame - 1)]));
				take();
				record(frame);
			};
			roll(2);
			presentLabels(region, 2);
			roll(3);
			// The thread that draws presents frame 3 after the page read frame 2's tables, as the page
			// comes to the camera.
			const own = (page as unknown as { region: LabelRegion }).region;
			const presented = own.presentedCamera;
			let presents = 1;
			Object.defineProperty(own, 'presentedCamera', {
				get: () => {
					if (presents-- > 0) presentLabels(region, 3);
					return presented;
				},
			});
			page.update();
			expect(container.style.transform).toBe(cameraOf(page.frame));
			// The next update shows frame 3 whole: its camera and the element's turn to face it.
			page.update();
			expect(page.frame).toBe(3);
			expect(container.style.transform).toBe(cameraOf(3));
			expect(face.style.transform).not.toBe(first);
		} finally {
			Object.assign(globalThis, { document: realDocument });
		}
	});

	test('a label that becomes a plane of the scene takes a slot in the other table', () => {
		const { scene, setWorld, ui, sent } = setup(4, 2);
		const object = scene.createGroup();
		setWorld(object, world([0, 0, 0], [0, 0, 0]));
		ui.trackLabel(object, 'a');
		ui.trackLabel(object, 'a', { transform: 'world' });
		expect(sent).toEqual([
			['a', 0, 0, 0],
			['a', 0, -1, 0],
			['a', 1, 0, 0],
		]);
		ui.trackLabel(object, 'a');
		expect(sent.at(-2)).toEqual(['a', 1, -1, 0]);
		expect(sent.at(-1)).toEqual(['a', 0, 0, 1]);
	});

	test('a full table of 3D labels fails with E1219, which names maxLabels3d', () => {
		const { scene, ui } = setup(4, 2);
		const object = scene.createGroup();
		ui.trackLabel(object, 'one', { transform: 'world' });
		ui.trackLabel(object, 'two', { transform: 'billboard' });
		expect(
			thrown(() => ui.trackLabel(object, 'three', { transform: 'world' })).message,
		).toStartWith(
			'E1219: trackLabel() could not track "three": the engine already tracks 2 labels of the scene. Raise createEngine()\'s maxLabels3d option for more.',
		);
		ui.untrackLabel('two');
		ui.trackLabel(object, 'three', { transform: 'world' });
	});

	test('createEngine takes from 0 to 65,536 3D labels, 256 by default', () => {
		expect(labelCapacity3d(undefined)).toBe(256);
		expect(labelCapacity3d(0)).toBe(0);
		expect(labelCapacity3d(65_536)).toBe(65_536);
		for (const bad of [-1, 1.5, 65_537, Number.NaN])
			expect(thrown(() => labelCapacity3d(bad)).message).toStartWith(
				`E1213: createEngine() got ${bad} for maxLabels3d`,
			);
	});

	test('createEngine takes from 1 to 65,536 labels, 4,096 by default', () => {
		expect(labelCapacity(undefined)).toBe(4096);
		expect(labelCapacity(65_536)).toBe(65_536);
		for (const bad of [0, 1.5, 65_537, Number.NaN])
			expect(thrown(() => labelCapacity(bad)).message).toStartWith(
				`E1213: createEngine() got ${bad} for maxLabels`,
			);
	});
});

describe('overrideMaterial', () => {
	test('sets and clears the material that every mesh of the main pass draws with', () => {
		const { scene, paint, overrides } = fakeCore();
		expect(scene.overrideMaterial).toBeNull();
		scene.overrideMaterial = paint;
		expect(scene.overrideMaterial).toBe(paint);
		expect(overrides).toEqual([1]);
		// The same material again reaches no core call.
		scene.overrideMaterial = paint;
		expect(overrides).toEqual([1]);
		scene.overrideMaterial = null;
		expect(scene.overrideMaterial).toBeNull();
		expect(overrides).toEqual([1, 0]);
	});

	test('refuses a sprite, point or line material with E1224 and keeps the override as it was', () => {
		const { scene, paint, core, overrides } = fakeCore();
		scene.overrideMaterial = paint;
		for (const [shading, kind] of [
			[C.SHADING_SPRITE, 'sprite'],
			[C.SHADING_PARTICLE, 'particle'],
			[C.SHADING_PARTICLE_LIT, 'particle'],
			[C.SHADING_PARTICLE_STRIP, 'particle'],
			[C.SHADING_PARTICLE_STRIP_LIT, 'particle'],
			[C.SHADING_LINE, 'line'],
			[C.SHADING_LINE_LIT, 'line'],
		] as const) {
			const material = new Material(2, core, 'materials.standard.set', shading);
			expect(thrown(() => (scene.overrideMaterial = material)).message).toStartWith(
				`E1224: scene.overrideMaterial got a ${kind} material.`,
			);
			expect(scene.overrideMaterial).toBe(paint);
		}
		expect(overrides).toEqual([1]);
	});

	test('refuses a material of another engine with E1103', () => {
		const { scene } = fakeCore();
		const foreign = new Material(2, {} as unknown as CoreMemory, 'materials.standard.set');
		expect(thrown(() => (scene.overrideMaterial = foreign)).code).toBe('E1103');
		expect(scene.overrideMaterial).toBeNull();
	});
});
