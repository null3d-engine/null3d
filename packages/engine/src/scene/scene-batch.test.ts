import { describe, expect, it } from 'bun:test';
import {
	SCENE_BATCH_BACKGROUND_SOURCE,
	SCENE_BATCH_EMIT_PARTICLE_FRAME,
	SCENE_BATCH_MARK_PARTICLE_VALUES,
	SCENE_BATCH_MATERIAL_VALUE,
	SCENE_BATCH_MATERIAL_VALUES,
	SCENE_BATCH_WORDS,
} from '../generated/core';
import type { CoreGlue } from '../shared/core';
import { CoreMemory } from './memory';

const CALL_VALUES = 1024;
const BATCH = 4096;
const WORLD_MATRIX = 8192;

interface Applied {
	readonly kind: string;
	readonly a: number;
	readonly b: number;
	readonly c: number;
	readonly values: readonly number[];
}

/** A core with a small memory and the scene batch entry points, recording the calls it updates. */
function makeCore(withBatch = true) {
	const memory = new WebAssembly.Memory({ initial: 1 });
	const log: string[] = [];
	const direct: Applied[] = [];
	const layers = new Map<number, number>([[9, 2]]);
	const raw = {
		callValues: () => CALL_VALUES,
		setMaterialValue(material: number, param: number) {
			const values = new Float64Array(memory.buffer, CALL_VALUES, 3);
			log.push(`direct materialValue ${material} ${param}`);
			direct.push({ kind: 'materialValue', a: material, b: param, c: 0, values: [...values] });
			return 0;
		},
		setMaterialValues(material: number, at: number, count: number) {
			const values = new Float64Array(memory.buffer, CALL_VALUES, 4);
			log.push(`direct materialValues ${material} ${at} ${count}`);
			direct.push({ kind: 'materialValues', a: material, b: at, c: count, values: [...values] });
			return 0;
		},
		emitParticleFrame(id: number) {
			log.push(`direct emit ${id}`);
			direct.push({ kind: 'emit', a: id, b: 0, c: 0, values: [] });
			return 0;
		},
		markParticleValues(id: number) {
			log.push(`direct mark ${id}`);
			direct.push({ kind: 'mark', a: id, b: 0, c: 0, values: [] });
			return 0;
		},
		textureLayer(handle: number) {
			log.push(`layer ${handle}`);
			return layers.get(handle) ?? 0;
		},
		worldMatrix(handle: number) {
			log.push(`worldMatrix ${handle}`);
			const out = new Float64Array(memory.buffer, WORLD_MATRIX, 12);
			for (let k = 0; k < out.length; k++) out[k] = handle + k;
			return 0;
		},
		worldMatrixAddress: () => WORLD_MATRIX,
		backgroundValues: () => BATCH,
		setBackgroundSource(kind: number, texture: number) {
			log.push(`direct background ${kind} ${texture}`);
			direct.push({ kind: 'background', a: kind, b: texture, c: 0, values: [] });
			return 0;
		},
		raycast: (_kind: number, _layers: number) => {
			log.push('raycast');
			return 0;
		},
		meshMemoryBytes: () => {
			log.push('meshMemoryBytes');
			return 0;
		},
		textureStat: () => 0,
		updateTransforms() {
			log.push('updateTransforms');
			return 0;
		},
		lastErrorCode: () => 0,
		lastErrorDetail: () => 0,
	};
	const batched: Applied[] = [];
	if (withBatch) {
		Object.assign(raw, {
			sceneBatchAddress: () => BATCH,
			flushSceneBatch(records: number) {
				log.push(`flush ${records}`);
				const words = new Uint32Array(memory.buffer, BATCH, records * SCENE_BATCH_WORDS);
				for (let index = 0; index < records; index++) {
					const at = index * SCENE_BATCH_WORDS;
					const values = new Float64Array(memory.buffer, BATCH + (at + 4) * 4, 4);
					const op = words[at] as number;
					const entry: Applied = {
						kind:
							op === SCENE_BATCH_MATERIAL_VALUE
								? 'materialValue'
								: op === SCENE_BATCH_MATERIAL_VALUES
									? 'materialValues'
									: op === SCENE_BATCH_EMIT_PARTICLE_FRAME
										? 'emit'
										: op === SCENE_BATCH_MARK_PARTICLE_VALUES
											? 'mark'
											: op === SCENE_BATCH_BACKGROUND_SOURCE
												? 'background'
												: `unknown ${op}`,
						a: words[at + 1] as number,
						b: words[at + 2] as number,
						c: words[at + 3] as number,
						values: [...values].slice(
							0,
							op === SCENE_BATCH_MATERIAL_VALUE ? 3 : op === SCENE_BATCH_MATERIAL_VALUES ? 4 : 0,
						),
					};
					batched.push(entry);
					direct.push(entry);
				}
				return 0;
			},
		});
	}
	const glue = raw as unknown as CoreGlue;
	const core = new CoreMemory(glue, memory);
	return { core, raw, memory, log, direct, batched };
}

describe('scene batch', () => {
	it('records material values before later writes overwrite the call values and flushes in order', () => {
		const { core, log, batched } = makeCore();
		const numbers = core.callValues();
		numbers.set([1.5, 2.5, 3.5]);
		core.glue.setMaterialValue(7, 10);
		numbers.set([4.5, 5.5, 6.5]);
		core.glue.setMaterialValues(8, 12, 2);
		numbers.set([9.5, 8.5, 7.5, 6.5]);
		core.glue.updateTransforms();
		expect(log).toEqual(['flush 2', 'updateTransforms']);
		expect(batched).toEqual([
			{ kind: 'materialValue', a: 7, b: 10, c: 0, values: [1.5, 2.5, 3.5] },
			{ kind: 'materialValues', a: 8, b: 12, c: 2, values: [4.5, 5.5, 6.5, 0] },
		]);
	});

	it('keeps direct calls when the core has no scene batch', () => {
		const { core, log, direct } = makeCore(false);
		const numbers = core.callValues();
		numbers.set([1, 2, 3]);
		core.glue.setMaterialValue(4, 5);
		expect(log).toEqual(['direct materialValue 4 5']);
		expect(direct).toEqual([{ kind: 'materialValue', a: 4, b: 5, c: 0, values: [1, 2, 3] }]);
	});

	it('runs emit callbacks after the core applies the emit and before later calls', () => {
		const { core, log, batched } = makeCore();
		core.glue.emitParticleFrame(3);
		core.batches.afterWrites(() => log.push('bounds'));
		core.glue.markParticleValues(3);
		expect(log).toEqual([]);
		core.glue.updateTransforms();
		expect(log).toEqual(['flush 2', 'bounds', 'updateTransforms']);
		expect(batched).toEqual([
			{ kind: 'emit', a: 3, b: 0, c: 0, values: [] },
			{ kind: 'mark', a: 3, b: 0, c: 0, values: [] },
		]);
	});

	it('flushes a pending background before the background block is written again', () => {
		const { core, log, batched } = makeCore();
		core.glue.backgroundValues();
		expect(log).toEqual([]);
		core.glue.setBackgroundSource(3, 7);
		core.prepareBackgroundWrite();
		expect(log).toEqual(['flush 1']);
		expect(batched).toEqual([{ kind: 'background', a: 3, b: 7, c: 0, values: [] }]);
		core.prepareBackgroundWrite();
		expect(log).toEqual(['flush 1']);
		core.glue.setBackgroundSource(4, 8);
		core.glue.updateTransforms();
		expect(log).toEqual(['flush 1', 'flush 1', 'updateTransforms']);
	});

	it('flushes a pending particle emit before the same buffer writes again', () => {
		const { core, log, batched } = makeCore();
		core.glue.emitParticleFrame(3);
		core.prepareParticleWrite(4);
		expect(log).toEqual([]);
		core.prepareParticleWrite(3);
		expect(log).toEqual(['flush 1']);
		expect(batched).toEqual([{ kind: 'emit', a: 3, b: 0, c: 0, values: [] }]);
	});

	it('does not flush reads that the pending writes cannot change', () => {
		const { core, log } = makeCore();
		core.glue.setMaterialValue(1, 2);
		core.glue.raycast(0, 1);
		core.glue.meshMemoryBytes();
		core.glue.textureStat(0, 0);
		expect(log).toEqual(['raycast', 'meshMemoryBytes']);
		core.glue.updateTransforms();
		expect(log).toEqual(['raycast', 'meshMemoryBytes', 'flush 1', 'updateTransforms']);
	});

	it('caches a world matrix until a core call that can change transforms', () => {
		const { core, log } = makeCore();
		const out = new Float64Array(12);
		expect(core.readWorldMatrix(4, out)).toBe(0);
		expect([...out]).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
		out.fill(0);
		expect(core.readWorldMatrix(4, out)).toBe(0);
		expect(out[0]).toBe(4);
		expect(log).toEqual(['worldMatrix 4']);
		core.glue.updateTransforms();
		expect(core.readWorldMatrix(4, out)).toBe(0);
		expect(log).toEqual(['worldMatrix 4', 'updateTransforms', 'worldMatrix 4']);
	});

	it('caches texture layers until a core call that can change them', () => {
		const { core, log } = makeCore();
		expect(core.glue.textureLayer(9)).toBe(2);
		expect(core.glue.textureLayer(9)).toBe(2);
		expect(log).toEqual(['layer 9']);
		core.glue.setMaterialValue(1, 2);
		expect(core.glue.textureLayer(9)).toBe(2);
		expect(log).toEqual(['layer 9']);
		core.glue.updateTransforms();
		expect(log).toEqual(['layer 9', 'flush 1', 'updateTransforms']);
		expect(core.glue.textureLayer(9)).toBe(2);
		expect(log).toEqual(['layer 9', 'flush 1', 'updateTransforms', 'layer 9']);
	});
});
