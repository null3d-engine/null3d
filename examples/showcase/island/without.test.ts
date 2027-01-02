// The parts that a cost run leaves out: their meshes and batches build and draw nothing, and
// nothing else changes. The scene is the engine's own class over a core that keeps what the calls
// ask of it, so a call that a class of the engine lacks fails here.
import { describe, expect, it } from 'bun:test';
import type { SketchContext } from '@null3d/engine';
import * as C from '../../../packages/engine/src/generated/core';
import { withCallValues } from '../../../packages/engine/src/scene/fake-call-values';
import { ComputeInstances } from '../../../packages/engine/src/scene/feature-instances';
import { CoreMemory } from '../../../packages/engine/src/scene/memory';
import { Material, MeshGeometry } from '../../../packages/engine/src/scene/resources';
import { type InstanceBatch, type Mesh, Scene } from '../../../packages/engine/src/scene/scene';
import type { CoreGlue } from '../../../packages/engine/src/shared/core';
import { contextOf, PARTS, partsWithout } from './without';

/** Where the fake core keeps its arrays in memory: the scene's fields, then the command ring. */
const AT = { fields: 0, records: 8192, write: 12288, read: 12292 };
const RING = 256;

function island() {
	const memory = new WebAssembly.Memory({ initial: 1 });
	let slots = 0;
	let batches = 0;
	/** The layers and the drawn rows of each batch, by its id, as the core last heard them. */
	const layers = new Map<number, number>();
	const active = new Map<number, number>();
	const glue = {
		meshCenter: () => 0,
		sceneCapacity: () => 31,
		sceneArrays: (field: number) => AT.fields + field * 512,
		commandRing: (field: number) => [AT.records, RING, AT.write, AT.read][field] as number,
		moveMaterialUser: () => 0,
		reserveObject: () => ++slots,
		createBatch: () => {
			layers.set(++batches, 1);
			return batches;
		},
		setBatchActiveCount: (batch: number, count: number) => {
			active.set(batch, count);
			return 0;
		},
		setBatchLayers: (batch: number, mask: number) => {
			layers.set(batch, mask);
			return 0;
		},
		setBatchOrigin: () => 0,
		markBatchDirty: () => 0,
		setFeatureInstanceCount: () => 0,
		lastErrorCode: () => 0,
		lastErrorDetail: () => 0,
	};
	const core = new CoreMemory(withCallValues(glue, memory) as unknown as CoreGlue, memory);
	const mesh = new MeshGeometry(1, 1, core);
	const material = new Material(1, core, 'materials.standard');
	/** The engine's scene, whose compute batch stands without the shader that a real one compiles. */
	class IslandScene extends Scene {
		grass(webgl2: boolean): ComputeInstances {
			const placed = webgl2
				? this.createInstances(mesh, 5, { material })
				: this.createMesh({ mesh, material });
			return new ComputeInstances(
				core,
				webgl2 ? 0 : 9,
				placed,
				material as never,
				1,
				mesh,
				{ buffer: 0, bytes: 0 },
				{ buffer: 0, bytes: 0 },
				'addComputeInstances',
				5,
				undefined,
				5,
			);
		}
		// biome-ignore lint/suspicious/noExplicitAny: the options only choose the path here.
		override async addComputeInstances(_: any, options: any): Promise<any> {
			return this.grass(options.webgl2);
		}
	}
	const scene = new IslandScene(core, { frame: 1 }, false);
	/** True unless the scene's last command on the mesh's visibility hid it. */
	const shown = (drawn: Mesh) => {
		const words = new Uint32Array(memory.buffer, AT.records, RING * C.COMMAND_WORDS);
		const count = new Uint32Array(memory.buffer, AT.write, 1)[0] as number;
		let visible = 1;
		for (let k = 0; k < count; k++)
			if (words[k * 4] === C.COMMAND_SET_VISIBLE && words[k * 4 + 1] === drawn.handle)
				visible = words[k * 4 + 2] as number;
		return visible === 1;
	};
	/** True when a view on every layer draws rows of the batch. */
	const draws = (batch: InstanceBatch) =>
		layers.get(batch.id) !== 0 && (active.get(batch.id) as number) > 0;
	const ctx = { scene, time: { now: 4 } } as unknown as SketchContext;
	return { ctx, scene, mesh, material, shown, draws };
}

describe('partsWithout', () => {
	it('reads the parts, and none from an address without the word', () => {
		expect([...partsWithout(null)]).toEqual([]);
		expect([...partsWithout('')]).toEqual([]);
		expect([...partsWithout('town,sea')]).toEqual(['town', 'sea']);
		expect([...partsWithout(PARTS.join())]).toEqual([...PARTS]);
	});

	it('accepts the effects of parts.ts beside the parts', () => {
		expect([...partsWithout('ao')]).toEqual([]);
		expect([...partsWithout('town,ao,sky-fog')]).toEqual(['town']);
	});

	it('refuses a word that names no part', () => {
		expect(() => partsWithout('town,tree')).toThrow('no part "tree"');
	});
});

describe('contextOf', () => {
	it("gives a part that draws the sketch's own context", () => {
		const { ctx } = island();
		expect(contextOf(ctx, 'trees', partsWithout('town,sea'))).toBe(ctx);
	});

	it('leaves a mesh out, also when the scene shows it afterwards', () => {
		const { ctx, scene, mesh, material, shown } = island();
		const out = contextOf(ctx, 'town', partsWithout('town'));
		const wall = out.scene.createMesh({ mesh, material });
		expect(shown(wall)).toBe(false);
		wall.setVisible(true);
		wall.setPosition(1, 2, 3);
		expect(shown(wall)).toBe(false);
		// The sketch's own scene still draws what the other parts make.
		expect(shown(scene.createMesh({ mesh, material }))).toBe(true);
	});

	it('leaves a batch out, also when the scene sets its layers and its rows afterwards', () => {
		const { ctx, scene, mesh, material, draws } = island();
		const out = contextOf(ctx, 'trees', partsWithout('trees'));
		const crowns = out.scene.createInstances(mesh, 3, { material, layers: 4 });
		expect(draws(crowns)).toBe(false);
		crowns.setLayers(2);
		crowns.setActiveCount(0);
		crowns.setActiveCount(3);
		crowns.markDirty();
		expect(draws(crowns)).toBe(false);
		expect(draws(scene.createInstances(mesh, 3, { material, layers: 4 }))).toBe(true);
	});

	it('leaves the copies of a compute pass out, on a mesh and on a batch', async () => {
		const { ctx, shown, draws } = island();
		const out = contextOf(ctx, 'grass', partsWithout('grass'));
		const grow = (webgl2: boolean) =>
			out.scene.addComputeInstances({} as never, { webgl2 } as never);
		const onGpu = await grow(false);
		onGpu.setCount(4);
		onGpu.setVisible(true);
		expect(shown(onGpu.object as Mesh)).toBe(false);
		const onCpu = await grow(true);
		onCpu.setCount(4);
		onCpu.setVisible(true);
		expect(draws(onCpu.object as InstanceBatch)).toBe(false);
	});

	it("keeps the rest of the sketch's context and scene", () => {
		const { ctx, scene } = island();
		const out = contextOf(ctx, 'grass', partsWithout('grass'));
		expect(out.time).toBe(ctx.time);
		expect(out.scene.lightingEdits).toBe(scene.lightingEdits);
	});
});
