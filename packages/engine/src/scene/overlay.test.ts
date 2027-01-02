import { beforeEach, describe, expect, test } from 'bun:test';
import { type EngineError, setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import * as C from '../generated/core';
import type { CoreGlue } from '../shared/core';
import { withCallValues } from './fake-call-values';
import { CoreMemory } from './memory';
import { Material, MeshGeometry } from './resources';
import { Scene } from './scene';

beforeEach(() => setErrorFixes(ERROR_FIXES));

/** The layer of the menus in these tests. */
const MENU = 1 << 8;
/** Where the fake core keeps its arrays in memory: the scene's fields, then the command ring. */
const AT = { fields: 0, records: 8192, write: 16_384, read: 16_388 };
const [CAPACITY, RING] = [15, 256];

/** A core that takes up to four overlays and records what the overlays' calls ask of it. */
function fakeCore() {
	const memory = new WebAssembly.Memory({ initial: 1 });
	let slot = 0;
	const places = [false, false, false, false];
	const calls: unknown[][] = [];
	const lens = (camera: number, _layers: number, target: number) => {
		calls.push(['lens', camera, target]);
		return 0;
	};
	/** The slots of the objects that an animation or morph targets pose. */
	const posed = new Set<number>();
	const glue = {
		meshCenter: () => 0,
		sceneCapacity: () => CAPACITY,
		sceneArrays: (field: number) => AT.fields + field * 256,
		commandRing: (field: number) => [AT.records, RING, AT.write, AT.read][field] as number,
		moveMaterialUser: () => 0,
		reserveObject: () => ++slot,
		setPerspectiveCamera: lens,
		setOrthographicCamera: lens,
		createBatch: () => 7,
		setBatchActiveCount: () => 0,
		setBatchLayers: () => 0,
		setBatchRenderOrder: (batch: number, ...order: unknown[]) => {
			calls.push(['order', batch, ...order]);
			return 0;
		},
		createOverlay: (layers: number) => {
			calls.push(['create', layers]);
			const free = places.indexOf(false);
			if (free >= 0) places[free] = true;
			return free + 1;
		},
		setOverlayEnabled: (place: number, enabled: boolean) => {
			calls.push(['enabled', place, enabled]);
			return 0;
		},
		clearOverlayCamera: (place: number) => {
			calls.push(['css', place]);
			return 0;
		},
		destroyOverlay: (place: number) => {
			calls.push(['destroy', place]);
			places[place - 1] = false;
			return 0;
		},
		/** The material of place 1 is unlit, and any other takes light. A posed object draws nothing. */
		drawsOnOverlay: (_mesh: number, material: number, slot: number) =>
			material === 1 && !posed.has(slot),
		lastErrorCode: () => 0,
		lastErrorDetail: () => 0,
	};
	const core = new CoreMemory(withCallValues(glue, memory) as unknown as CoreGlue, memory);
	const scene = new Scene(core, { frame: 1 }, false);
	const box = new MeshGeometry(1, 1, core);
	const unlit = new Material(1, core, 'materials.unlit');
	const lit = new Material(2, core, 'materials.standard');
	return { scene, calls, box, unlit, lit, posed };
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

describe('overlays', () => {
	test('an overlay shows, hides and leaves by its place', () => {
		const { scene, calls } = fakeCore();
		const overlay = scene.createOverlay({ layers: MENU });
		expect([overlay.live, overlay.enabled, overlay.camera]).toEqual([true, true, null]);
		overlay.setEnabled(false);
		expect(overlay.enabled).toBe(false);
		overlay.destroy();
		overlay.destroy();
		expect(overlay.live).toBe(false);
		expect(calls).toEqual([
			['create', MENU],
			['enabled', 1, false],
			['destroy', 1],
		]);
		expect(thrown(() => overlay.setEnabled(true)).code).toBe('E1101');
	});

	test('layer 31 reaches the core as an unsigned mask', () => {
		const { scene, calls } = fakeCore();
		scene.createOverlay({ layers: 1 << 31 });
		expect(calls[0]).toEqual(['create', 0x8000_0000]);
	});

	test('a camera of the scene gives the overlay its lens, and a change of the lens follows', () => {
		const { scene, calls } = fakeCore();
		const camera = scene.createOrthographicCamera({ height: 10 });
		const overlay = scene.createOverlay({ layers: MENU, camera });
		const target = C.CAMERA_TARGET_OVERLAYS + 1;
		expect(calls.at(-1)).toEqual(['lens', camera.handle, target]);
		calls.length = 0;
		camera.setOrthoHeight(20);
		expect(calls).toEqual([['lens', camera.handle, target]]);
		overlay.setCamera(null);
		expect(calls.at(-1)).toEqual(['css', 1]);
		calls.length = 0;
		camera.setOrthoHeight(30);
		expect(calls).toEqual([]);
	});

	test('a fifth overlay throws E1501, and a removed one makes room', () => {
		const { scene } = fakeCore();
		const overlays = [1, 2, 3, 4].map((k) => scene.createOverlay({ layers: 1 << k }));
		const full = thrown(() => scene.createOverlay({ layers: MENU }));
		expect(full.code).toBe('E1501');
		expect(full.message).toContain('4 overlays exist already');
		overlays[1]?.destroy();
		expect(scene.createOverlay({ layers: MENU }).live).toBe(true);
	});

	test('layers that name nothing or the scene, and a value that is no camera, throw', () => {
		const { scene, calls } = fakeCore();
		expect(thrown(() => scene.createOverlay({ layers: 0 })).code).toBe('E1213');
		expect(thrown(() => scene.createOverlay({ layers: MENU | 1 })).code).toBe('E1213');
		expect(thrown(() => scene.createOverlay({ layers: 0.5 })).code).toBe('E1207');
		const camera = {} as never;
		expect(thrown(() => scene.createOverlay({ layers: MENU, camera })).code).toBe('E1213');
		expect(calls).toEqual([]);
	});

	test('a development build names each object that an overlay cannot draw, once', () => {
		const { scene, box, unlit, lit } = fakeCore();
		scene.createMesh({ mesh: box, material: lit, name: 'rock' });
		scene.createMesh({ mesh: box, material: unlit, layers: MENU });
		expect(scene.checkOverlays()).toBeUndefined();
		scene.createOverlay({ layers: MENU });
		expect(scene.checkOverlays()).toBeUndefined();
		const title = scene.createMesh({ mesh: box, material: lit, layers: MENU, name: 'title' });
		const rows = scene.createInstances(box, 3, { material: lit, layers: MENU });
		const errors = [scene.checkOverlays(), scene.checkOverlays(), scene.checkOverlays()];
		expect(errors.map((error) => error?.code)).toEqual(['E1227', 'E1227', undefined]);
		expect(errors[0]?.message).toContain(title.describe());
		expect(errors[1]?.message).toContain(rows.describe());
	});

	test('a development build names a batch of lines and a posed mesh, and no destroyed material', () => {
		const { scene, box, unlit, lit, posed } = fakeCore();
		scene.createOverlay({ layers: MENU });
		const figure = scene.createMesh({ mesh: box, material: unlit, layers: MENU, name: 'figure' });
		posed.add(figure.slot);
		expect(scene.checkOverlays()?.message).toContain(figure.describe());
		// A batch of lines lists no material among what it uses.
		const lines = scene.createInstances(box, 3, { material: unlit, layers: MENU });
		(lines.uses.materials as Material[]).length = 0;
		const error = scene.checkOverlays();
		expect(error?.code).toBe('E1227');
		expect(error?.message).toContain(lines.describe());
		scene.createMesh({ mesh: box, material: lit, layers: MENU });
		Object.assign(lit, { liveId: 0 });
		expect(scene.checkOverlays()).toBeUndefined();
	});

	test('a batch takes its draw order, and refuses one that is not finite', () => {
		const { scene, calls, box, unlit } = fakeCore();
		const batch = scene.createInstances(box, 4, { material: unlit, layers: MENU });
		batch.setRenderOrder(2.5);
		expect(calls.filter(([name]) => name === 'order')).toHaveLength(1);
		expect(thrown(() => batch.setRenderOrder(Number.NaN)).code).toBe('E1203');
	});
});
