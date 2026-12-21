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

/** The core calls that the batch records instead of running at once. */
const BATCHED = new Set([
	'setMaterialValue',
	'setMaterialValues',
	'emitParticleFrame',
	'markParticleValues',
	'setBackgroundSource',
]);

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

/** One frame's recorded scene API writes, in the core's block. */
export class SceneBatch implements ViewHolder {
	/** True when the core has the scene batch entry points. */
	readonly enabled: boolean;
	private readonly address: number;
	private view: Uint32Array | undefined;
	private viewGeneration = -1;
	private records = 0;
	private after: (() => void)[] = [];
	/** The layer each texture handle had when this batch last read it, until another core call. */
	private readonly layers = new Map<number, number>();
	/** The world matrix of each handle read since the last core call that can change transforms. */
	private readonly matrices = new Map<number, Float64Array>();
	/** True while a background source record waits for its flush. */
	private backgroundPending = false;
	/** The particle systems whose frame emits wait in the batch. */
	private readonly emittedParticles = new Set<number>();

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
		this.after = [];
		this.backgroundPending = false;
		this.emittedParticles.clear();
		this.clearReads();
		this.dropViews();
	}

	/** Runs `callback` after the pending writes reach the core, or now when none are pending. */
	afterWrites(callback: () => void): void {
		if (!this.enabled || (this.records === 0 && this.after.length === 0)) {
			callback();
			return;
		}
		this.after.push(callback);
	}

	/** Applies the pending records in order and then runs the callbacks that waited for them. */
	flush(): void {
		if (!this.enabled) return;
		const records = this.records;
		if (records !== 0) {
			this.records = 0;
			this.backgroundPending = false;
			this.emittedParticles.clear();
			const status = this.raw.flushSceneBatch(records);
			if (status !== 0) {
				this.after = [];
				this.core.check(status, 'the scene batch', undefined, true);
			}
		}
		if (this.after.length !== 0) {
			const callbacks = this.after;
			this.after = [];
			for (const callback of callbacks) callback();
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
					wrapped = this.wrapper(property, value as (...args: unknown[]) => unknown, target);
					wrappers.set(property, wrapped);
				}
				return wrapped;
			},
		}) as CoreGlue;
	}

	/** The world matrix of `handle` read since the last core call that can change transforms. */
	cachedWorldMatrix(handle: number): Float64Array | undefined {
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
	}

	/** Flushes a pending background write before its values block is written again. */
	prepareBackgroundWrite(): void {
		if (this.backgroundPending) this.flush();
	}

	/** Flushes a pending emit of `id` before its emitter block or records are written again. */
	prepareParticleWrite(id: number): void {
		if (this.emittedParticles.has(id)) this.flush();
	}

	/** Forgets cached texture layers after a core call that can change them. */
	invalidateLayers(): void {
		this.layers.clear();
	}

	/** Forgets cached world matrices after a core call that can change transforms. */
	invalidateMatrices(): void {
		this.matrices.clear();
	}

	/** Forgets the cached core readings after a core call outside this batch. */
	invalidateReads(): void {
		this.clearReads();
	}

	/** Forgets every value read from core state that a later core call can change. */
	private clearReads(): void {
		this.layers.clear();
		this.matrices.clear();
	}

	private wrapper(
		property: string,
		fn: (...args: unknown[]) => unknown,
		target: CoreGlue,
	): (...args: unknown[]) => unknown {
		if (BATCHED.has(property)) return (...args: unknown[]) => this.record(property, args);
		if (property === 'textureLayer') {
			return (handle: unknown) => {
				const id = handle as number;
				const held = this.layers.get(id);
				if (held !== undefined) return held;
				const value = fn.call(target, id) as number;
				this.layers.set(id, value);
				return value;
			};
		}
		if (READ_ONLY.has(property)) {
			return (...args: unknown[]) => {
				const result = fn.apply(target, args);
				return result;
			};
		}
		return (...args: unknown[]) => {
			this.flush();
			this.clearReads();
			const result = fn.apply(target, args);
			this.clearReads();
			return result;
		};
	}

	private record(property: string, args: unknown[]): number {
		if (this.records >= SCENE_BATCH_CAPACITY) this.flush();
		// The setter's numbers sit in the core's call values now, and a later setter overwrites
		// them, so they are copied into the record before any other call runs.
		const values =
			property === 'setMaterialValue' || property === 'setMaterialValues'
				? this.core.callValues()
				: undefined;
		const view = this.words();
		const at = this.records * SCENE_BATCH_WORDS;
		switch (property) {
			case 'setMaterialValue': {
				view[at] = SCENE_BATCH_MATERIAL_VALUE;
				view[at + 1] = args[0] as number;
				view[at + 2] = args[1] as number;
				view[at + 3] = 0;
				this.writeValues(view, at, values as Float64Array, 3);
				break;
			}
			case 'setMaterialValues': {
				view[at] = SCENE_BATCH_MATERIAL_VALUES;
				view[at + 1] = args[0] as number;
				view[at + 2] = args[1] as number;
				view[at + 3] = args[2] as number;
				this.writeValues(view, at, values as Float64Array, 4);
				break;
			}
			case 'emitParticleFrame':
				view[at] = SCENE_BATCH_EMIT_PARTICLE_FRAME;
				view[at + 1] = args[0] as number;
				this.emittedParticles.add(args[0] as number);
				break;
			case 'markParticleValues':
				view[at] = SCENE_BATCH_MARK_PARTICLE_VALUES;
				view[at + 1] = args[0] as number;
				break;
			case 'setBackgroundSource':
				view[at] = SCENE_BATCH_BACKGROUND_SOURCE;
				view[at + 1] = args[0] as number;
				view[at + 2] = args[1] as number;
				this.backgroundPending = true;
				break;
			default:
				throw new Error(`the scene batch has no record for ${property}`);
		}
		this.records++;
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
