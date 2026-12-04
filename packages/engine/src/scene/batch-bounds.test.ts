// A batch's bounding radius is its own. A vertex shader that carries rows far from their origins,
// such as traffic along a lane, widens it for that batch alone, and another batch on the same mesh
// keeps the mesh's own radius.
import { beforeEach, describe, expect, test } from 'bun:test';
import { type EngineError, setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import type { CoreGlue } from '../shared/core';
import { withCallValues } from './fake-call-values';
import { CoreMemory } from './memory';
import { Material, MeshGeometry } from './resources';
import { Scene } from './scene';

beforeEach(() => setErrorFixes(ERROR_FIXES));

/** Scene slots of the fake core, and records of its command ring. */
const CAPACITY = 15;
const RING = 64;
/** Where the fake core keeps its arrays in memory: the scene's fields, then the ring. */
const AT = { fields: 0, records: 2048, write: 4096, read: 4100 };

/** A core that hands out slots, keeps the command ring in memory, and records each bound it sets. */
function fakeCore() {
	const memory = new WebAssembly.Memory({ initial: 1 });
	let slot = 0;
	let batch = 0;
	const bounds: [number, number][] = [];
	/** Each batch id whose draw range the engine set. */
	const drawRanges: number[] = [];
	const glue = {
		sceneCapacity: () => CAPACITY,
		sceneArrays: (field: number) => AT.fields + field * 256,
		commandRing: (field: number) => [AT.records, RING, AT.write, AT.read][field] as number,
		moveMaterialUser: () => 0,
		reserveObject: () => ++slot,
		createBatch: () => ++batch,
		batchArrays: () => 0,
		setBatchActiveCount: () => 0,
		setBatchBounds: (id: number, radius: number) => {
			bounds.push([id, radius]);
			return 0;
		},
		reserveBatchRanges: () => 0,
		meshCenter: () => 0,
		setBatchDrawRange: (id: number) => {
			drawRanges.push(id);
			return 0;
		},
		lastErrorCode: () => 0,
		lastErrorDetail: () => 0,
	};
	const core = new CoreMemory(withCallValues(glue, memory) as unknown as CoreGlue, memory);
	const scene = new Scene(core, { frame: 1 }, false);
	const box = new MeshGeometry(1, 1, core);
	const paint = new Material(1, core, 'materials.standard');
	return { core, scene, bounds, drawRanges, box, paint };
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

describe('a batch bound', () => {
	test('gives every row of its own batch the radius it is set to', () => {
		const { scene, bounds, box, paint } = fakeCore();
		const lanes = scene.createInstances(box, 10, { material: paint });
		scene.createInstances(box, 4, { material: paint });
		lanes.setBoundingRadius(2400);
		// One call, for the batch that asked for it: the other keeps the mesh's own radius.
		expect(bounds).toHaveLength(1);
		expect(bounds[0]?.[1]).toBe(2400);
	});

	test('refuses a radius of 0 or below, or one that is not a finite number', () => {
		const { scene, bounds, box, paint } = fakeCore();
		const lanes = scene.createInstances(box, 10, { material: paint });
		for (const radius of [0, -1]) {
			expect(thrown(() => lanes.setBoundingRadius(radius)).code).toBe('E1108');
		}
		// A value that is not a finite number fails the engine's own check, as every radius does.
		for (const radius of [Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(thrown(() => lanes.setBoundingRadius(radius)).code).toBe('E1203');
		}
		expect(bounds).toEqual([]);
	});
});

describe('a draw range', () => {
	test('refuses a start below 0 or past its end on a mesh and on a batch', () => {
		const { scene, drawRanges, box, paint } = fakeCore();
		const object = scene.createMesh({ mesh: box, material: paint });
		for (const [start, end] of [
			[-1, 10],
			[10, 10],
			[20, 10],
		] as const) {
			expect(thrown(() => object.setDrawRange(start, end)).code).toBe('E1108');
		}
		expect(object.drawRange).toEqual([0, Number.POSITIVE_INFINITY]);
		object.setDrawRange(8, 120);
		expect(object.drawRange).toEqual([8, 120]);
		const batch = scene.createInstances(box, 3, { material: paint });
		for (const [start, end] of [
			[-1, 10],
			[10, 10],
		] as const) {
			expect(thrown(() => batch.setDrawRange(start, end)).code).toBe('E1108');
		}
		batch.setDrawRange(4, 60);
		// The batch and each of its parts take the range.
		expect(drawRanges.length).toBeGreaterThan(0);
	});

	test('an infinite end draws at every distance, as a mesh with no range does', () => {
		const { scene, box, paint } = fakeCore();
		const plain = scene.createMesh({ mesh: box, material: paint });
		const object = scene.createMesh({ mesh: box, material: paint });
		object.setDrawRange(0, Number.POSITIVE_INFINITY);
		// The range is the default one, so the object draws as if it never set a range.
		expect(object.drawRange).toEqual(plain.drawRange);
		// A range with a near edge keeps its edges however far the far edge lies.
		object.setDrawRange(8, Number.POSITIVE_INFINITY);
		expect(object.drawRange).toEqual([8, Number.POSITIVE_INFINITY]);
	});

	test('a batch takes an infinite end, and writes it to the core', () => {
		const { core, scene, box, paint } = fakeCore();
		const batch = scene.createInstances(box, 3, { material: paint });
		batch.setDrawRange(4, Number.POSITIVE_INFINITY);
		// The core's own default range is 0 to infinity, so the batch draws at every distance.
		expect([...core.callValues().slice(0, 2)]).toEqual([4, Number.POSITIVE_INFINITY]);
	});
});
