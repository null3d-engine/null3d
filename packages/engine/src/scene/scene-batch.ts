// Batches one frame's scene API writes into the core's typed-array block. TypeScript records each
// write in order and the core applies the whole block in one call. Any other core call flushes the
// block first, so the core sees the same state in the same order as separate calls would give it.
// Getters that the writes cannot change, such as a texture's layer and a world matrix, read
// directly through the batch. A core without the batch entry points, as the tests use, keeps the
// separate calls.

import {
	SCENE_BATCH_BACKGROUND_SOURCE,
	SCENE_BATCH_CAPACITY,
	SCENE_BATCH_EMIT_PARTICLE_FRAME,
	SCENE_BATCH_MARK_PARTICLE_VALUES,
	SCENE_BATCH_MATERIAL_VALUE,
	SCENE_BATCH_MATERIAL_VALUES,
	SCENE_BATCH_WORDS,
} from '../generated/core';
import type { CoreGlue } from '../shared/core';
import type { ViewHolder } from '../shared/memory-views';
import type { CoreMemory } from './memory';

/** A core function as the batch's proxy holds it, and the forwarding form the wrappers call. */
type CoreFunction = (...args: never[]) => unknown;
type ForwardFunction = (...args: unknown[]) => unknown;

/**
 * The core calls whose result the recorded writes cannot change. They run without a flush, so a
 * getter or a read between writes does not break the batch. The batch still flushes before every
 * other call.
 */
const READ_ONLY = new Set([
	'callValues',
	'textureLayer',
	'textureStat',
	'worldMatrix',
	'worldMatrixAddress',
	'backgroundValues',
	'effectValues',
	'effectTextures',
	'particleRecords',
	'particleValues',
	'particleEmitterBlock',
	'particleSubMatrices',
	'commandRing',
	'sceneCapacity',
	'sceneArrays',
	'arraysMovedAddress',
	'meshMemoryBytes',
	'raycast',
	'raycastBatch',
	'lastErrorCode',
	'lastErrorDetail',
	'sceneBatchAddress',
	'flushSceneBatch',
	'dropMemoryViews',
]);

/** The numbers of one record's values, kept as 64-bit floats in two 32-bit words each. */
const scratchFloat = new Float64Array(4);
const scratchWords = new Uint32Array(scratchFloat.buffer);
/** What a drained callback slot holds, so the queue keeps no callback object. */
const NO_CALLBACK = (): void => undefined;

/** One frame's recorded scene API writes, in the core's block. */
export class SceneBatch implements ViewHolder {
	/** True when the core has the scene batch entry points. */
	readonly enabled: boolean;
	private readonly address: number;
	private view: Uint32Array | undefined;
	private viewGeneration = -1;
	private records = 0;
	private after: (() => void)[] = [];
	private afterCount = 0;
	private afterSpare: (() => void)[] = [];
	/** The layer each texture handle had at the epoch of its last read. */
	private layerEpoch = 1;
	private readonly layers = new Map<number, number>();
	private readonly layerEpochs = new Map<number, number>();
	/** The world matrix of each handle at the epoch of its last read. */
	private matrixEpoch = 1;
	private readonly matrices = new Map<number, Float64Array>();
	private readonly matrixEpochs = new Map<number, number>();
	/** True while a background source record waits for its flush. */
	private backgroundPending = false;
	/** The epoch of the current records, which each particle frame emit joins. */
	private emitEpoch = 1;
	private readonly emittedParticles = new Map<number, number>();

	constructor(
		private readonly core: CoreMemory,
		private readonly raw: CoreGlue,
	) {
		// A core without the batch entry points gives no block address: the fake cores of tests
		// answer every unknown call with 0, so a nonzero address names a core that has the block.
		const address = typeof raw.sceneBatchAddress === 'function' ? raw.sceneBatchAddress() : 0;
		this.enabled = address !== 0 && typeof raw.flushSceneBatch === 'function';
		this.address = address;
		if (this.enabled) core.holdViews(this);
	}

	/** Forgets the block view, which the next write makes again. */
	dropViews(): void {
		this.view = undefined;
		this.viewGeneration = -1;
	}

	/** Discards pending records and callbacks, for an engine that has stopped. */
	stop(): void {
		this.records = 0;
		this.afterCount = 0;
		this.after.length = 0;
		this.afterSpare.length = 0;
		this.backgroundPending = false;
		this.emittedParticles.clear();
		this.layers.clear();
		this.layerEpochs.clear();
		this.matrices.clear();
		this.matrixEpochs.clear();
		this.layerEpoch++;
		this.matrixEpoch++;
		this.dropViews();
	}

	/** Runs `callback` after the pending writes reach the core, or now when none are pending. */
	afterWrites(callback: () => void): void {
		if (!this.enabled || (this.records === 0 && this.afterCount === 0)) {
			callback();
			return;
		}
		// The queue keeps its arrays and counts so a frame's callbacks make no new array or entry.
		this.after[this.afterCount++] = callback;
	}

	/** Applies the pending records in order and then runs the callbacks that waited for them. */
	flush(): void {
		if (!this.enabled) return;
		const records = this.records;
		if (records !== 0) {
			this.records = 0;
			this.backgroundPending = false;
			this.emitEpoch++;
			const status = this.raw.flushSceneBatch(records);
			if (status !== 0) {
				this.afterCount = 0;
				this.after.length = 0;
				this.afterSpare.length = 0;
				this.core.check(status, 'the scene batch', undefined, true);
			}
		}
		if (this.afterCount !== 0) {
			const pending = this.after;
			const count = this.afterCount;
			this.after = this.afterSpare;
			this.afterSpare = pending;
			this.afterCount = 0;
			for (let i = 0; i < count; i++) {
				const callback = pending[i];
				pending[i] = NO_CALLBACK;
				callback?.();
			}
		}
	}

	/** Wraps a core's functions so the recorded writes wait for the batch. */
	wrap(raw: CoreGlue): CoreGlue {
		if (!this.enabled) return raw;
		const wrappers = new Map<string, unknown>();
		return new Proxy(raw, {
			get: (target, property) => {
				if (typeof property !== 'string') return Reflect.get(target, property, target);
				const value = Reflect.get(target, property, target) as unknown;
				if (typeof value !== 'function') return value;
				let wrapped = wrappers.get(property);
				if (wrapped === undefined) {
					wrapped = this.wrapper(property, value as CoreFunction, target);
					wrappers.set(property, wrapped);
				}
				return wrapped;
			},
		}) as CoreGlue;
	}

	/** The world matrix of `handle` read since the last core call that can change transforms. */
	cachedWorldMatrix(handle: number): Float64Array | undefined {
		if (this.matrixEpochs.get(handle) !== this.matrixEpoch) return undefined;
		return this.matrices.get(handle);
	}

	/** Keeps a copy of the world matrix that `worldMatrix` just wrote, until a call can change it. */
	rememberWorldMatrix(handle: number, matrix: Float64Array): void {
		let held = this.matrices.get(handle);
		if (held === undefined) {
			held = new Float64Array(matrix.length);
			this.matrices.set(handle, held);
		}
		held.set(matrix);
		this.matrixEpochs.set(handle, this.matrixEpoch);
	}

	/** Flushes a pending background write before its values block is written again. */
	prepareBackgroundWrite(): void {
		if (this.backgroundPending) this.flush();
	}

	/** Flushes a pending emit of `id` before its emitter block or records are written again. */
	prepareParticleWrite(id: number): void {
		if (this.emittedParticles.get(id) === this.emitEpoch) this.flush();
	}

	/** Forgets cached texture layers after a core call that can change them. */
	invalidateLayers(): void {
		this.layerEpoch++;
	}

	/** Forgets cached world matrices after a core call that can change transforms. */
	invalidateMatrices(): void {
		this.matrixEpoch++;
	}

	/** Forgets the cached core readings after a core call outside this batch. */
	invalidateReads(): void {
		this.clearReads();
	}

	/** Forgets every value read from core state that a later core call can change. */
	private clearReads(): void {
		this.layerEpoch++;
		this.matrixEpoch++;
	}

	private wrapper(property: string, fn: CoreFunction, target: CoreGlue): CoreFunction {
		switch (property) {
			case 'setMaterialValue':
				return (material: number, param: number) => this.recordMaterialValue(material, param);
			case 'setMaterialValues':
				return (material: number, at: number, count: number) =>
					this.recordMaterialValues(material, at, count);
			case 'emitParticleFrame':
				return (id: number) => this.recordParticleFrame(id);
			case 'markParticleValues':
				return (id: number) => this.recordParticleValues(id);
			case 'setBackgroundSource':
				return (kind: number, texture: number) => this.recordBackgroundSource(kind, texture);
			case 'textureLayer':
				return (handle: unknown) => {
					const id = handle as number;
					if (this.layerEpochs.get(id) === this.layerEpoch) return this.layers.get(id);
					const value = (fn as ForwardFunction).call(target, id) as number;
					this.layers.set(id, value);
					this.layerEpochs.set(id, this.layerEpoch);
					return value;
				};
		}
		return this.forward(fn as ForwardFunction, target, !READ_ONLY.has(property));
	}

	/** Core calls through the batch's wrapper, by the function's own argument count. */
	private forward(fn: ForwardFunction, target: CoreGlue, raw: boolean): CoreFunction {
		switch (fn.length) {
			case 0:
				return () => {
					if (!raw) return fn.call(target);
					this.flush();
					this.clearReads();
					const result = fn.call(target);
					this.clearReads();
					return result;
				};
			case 1:
				return (a0: unknown) => {
					if (!raw) return fn.call(target, a0);
					this.flush();
					this.clearReads();
					const result = fn.call(target, a0);
					this.clearReads();
					return result;
				};
			case 2:
				return (a0: unknown, a1: unknown) => {
					if (!raw) return fn.call(target, a0, a1);
					this.flush();
					this.clearReads();
					const result = fn.call(target, a0, a1);
					this.clearReads();
					return result;
				};
			case 3:
				return (a0: unknown, a1: unknown, a2: unknown) => {
					if (!raw) return fn.call(target, a0, a1, a2);
					this.flush();
					this.clearReads();
					const result = fn.call(target, a0, a1, a2);
					this.clearReads();
					return result;
				};
			case 4:
				return (a0: unknown, a1: unknown, a2: unknown, a3: unknown) => {
					if (!raw) return fn.call(target, a0, a1, a2, a3);
					this.flush();
					this.clearReads();
					const result = fn.call(target, a0, a1, a2, a3);
					this.clearReads();
					return result;
				};
			case 5:
				return (a0: unknown, a1: unknown, a2: unknown, a3: unknown, a4: unknown) => {
					if (!raw) return fn.call(target, a0, a1, a2, a3, a4);
					this.flush();
					this.clearReads();
					const result = fn.call(target, a0, a1, a2, a3, a4);
					this.clearReads();
					return result;
				};
			case 6:
				return (a0: unknown, a1: unknown, a2: unknown, a3: unknown, a4: unknown, a5: unknown) => {
					if (!raw) return fn.call(target, a0, a1, a2, a3, a4, a5);
					this.flush();
					this.clearReads();
					const result = fn.call(target, a0, a1, a2, a3, a4, a5);
					this.clearReads();
					return result;
				};
			default:
				// Calls with more arguments are setup calls, which may allocate their argument list.
				return (...args: unknown[]) => {
					if (!raw) return fn.apply(target, args);
					this.flush();
					this.clearReads();
					const result = fn.apply(target, args);
					this.clearReads();
					return result;
				};
		}
	}
	/** The record index that the next write uses after making room in the block. */
	private nextRecord(): number {
		if (this.records >= SCENE_BATCH_CAPACITY) this.flush();
		return this.records;
	}

	private recordMaterialValue(material: number, param: number): number {
		const index = this.nextRecord();
		const values = this.core.callValues();
		const view = this.words();
		const at = index * SCENE_BATCH_WORDS;
		view[at] = SCENE_BATCH_MATERIAL_VALUE;
		view[at + 1] = material;
		view[at + 2] = param;
		view[at + 3] = 0;
		this.writeValues(view, at, values, 3);
		this.records = index + 1;
		return 0;
	}

	private recordMaterialValues(material: number, at: number, count: number): number {
		const index = this.nextRecord();
		const values = this.core.callValues();
		const view = this.words();
		const start = index * SCENE_BATCH_WORDS;
		view[start] = SCENE_BATCH_MATERIAL_VALUES;
		view[start + 1] = material;
		view[start + 2] = at;
		view[start + 3] = count;
		this.writeValues(view, start, values, 4);
		this.records = index + 1;
		return 0;
	}

	private recordParticleFrame(id: number): number {
		const index = this.nextRecord();
		const view = this.words();
		const at = index * SCENE_BATCH_WORDS;
		view[at] = SCENE_BATCH_EMIT_PARTICLE_FRAME;
		view[at + 1] = id;
		this.emittedParticles.set(id, this.emitEpoch);
		this.records = index + 1;
		return 0;
	}

	private recordParticleValues(id: number): number {
		const index = this.nextRecord();
		const view = this.words();
		const at = index * SCENE_BATCH_WORDS;
		view[at] = SCENE_BATCH_MARK_PARTICLE_VALUES;
		view[at + 1] = id;
		this.records = index + 1;
		return 0;
	}

	private recordBackgroundSource(kind: number, texture: number): number {
		const index = this.nextRecord();
		const view = this.words();
		const at = index * SCENE_BATCH_WORDS;
		view[at] = SCENE_BATCH_BACKGROUND_SOURCE;
		view[at + 1] = kind;
		view[at + 2] = texture;
		this.backgroundPending = true;
		this.records = index + 1;
		return 0;
	}

	private writeValues(view: Uint32Array, at: number, values: Float64Array, count: number): void {
		for (let k = 0; k < count; k++) {
			scratchFloat[0] = values[k] as number;
			view[at + 4 + k * 2] = scratchWords[0] as number;
			view[at + 5 + k * 2] = scratchWords[1] as number;
		}
	}

	private words(): Uint32Array {
		if (this.view === undefined || this.viewGeneration !== this.core.generation) {
			this.view = this.core.view(
				Uint32Array,
				this.address,
				SCENE_BATCH_CAPACITY * SCENE_BATCH_WORDS,
			);
			this.viewGeneration = this.core.generation;
		}
		return this.view;
	}
}
