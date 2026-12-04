// A JavaScript stand-in for the engine core's memory and frame calls, used by the scene benchmark
// where the WebAssembly core cannot run. It owns one fixed ArrayBuffer, lays out the arrays that
// the scene writes through, and answers every CoreGlue call the measured path reaches. The result's
// ledger names what each call does, because a benchmark on this stub measures the TypeScript half
// plus the stub, never the Rust core.

import * as C from '../../../../packages/engine/src/generated/core';
import type { CoreGlue } from '../../../../packages/engine/src/shared/core';

/** Which work the stub does besides keeping the memory layout. */
export type StubMode = 'ts' | 'ts-faithful' | 'ts-faithful-replay';

/** What the stub was asked to do, and the recording that the replay mode copies. */
export interface StubOptions {
	mode: StubMode;
	/** The draw-list words that the replay mode copies into the published list, if any. */
	captured?: Uint32Array;
}

/** Calls whose answers are booleans rather than numbers. */
const BOOLEAN_CALLS = new Set(['drawTablesRebuilt', 'frameRests', 'isThreadedBuild']);

/** Calls that answer with text. */
const TEXT_CALLS = new Set(['engineVersion', 'renderGraphMessage', 'renderGraphDot']);

/** The methods that read or change the stub's memory or bookkeeping. */
const STATEFUL = [
	'initEngine',
	'sceneCapacity',
	'arraysMovedAddress',
	'sceneArrays',
	'reserveObject',
	'reserveObjects',
	'worldMatrix',
	'worldMatrixAddress',
	'callValues',
	'commandRing',
	'beginFrame',
	'updateTransforms',
	'updateLateTransforms',
	'updateBatches',
	'recordFrame',
	'drawListAddress',
	'drawListWords',
	'createBatch',
	'batchArrays',
	'markBatchDirty',
	'createLight',
	'createShapeMesh',
	'meshRadius',
	'meshVertexCount',
	'meshFormat',
	'createMaterial',
] as const;

/** The methods that answer with a fixed value and keep no state. */
const CONSTANT_ANSWER = [
	'engineVersion',
	'isThreadedBuild',
	'initSync',
	'cullFrame',
	'drawTablesRebuilt',
	'cellsRefused',
	'visibleEntries',
	'occludedEntries',
	'patchRanges',
	'materialsTaken',
	'materialsWaiting',
	'frameRests',
	'planEpoch',
	'meshCenter',
	'meshMemoryBytes',
	'setPerspectiveCamera',
	'setOrthographicCamera',
	'setMemoryMaximum',
	'setPixelRatio',
	'setShadowTiles',
	'setMorphTargets',
	'setMaterialValue',
	'setMaterialValues',
	'setMaterialMap',
	'setMaterialFlag',
	'setMaterialDisplacement',
	'lastErrorCode',
	'lastErrorDetail',
] as const;

/** The methods the stub answers without doing work, so the frame path can run. */
const NOOP = [
	'prepareJobs',
	'syncTextures',
	'gpuFrameTime',
	'takeJobBusyUs',
	'takeHandedItems',
	'takeHandedUs',
	'timeHandedLoops',
	'resetGpu',
	'setStillEnabled',
	'setTextureOption',
	'setLightDefault',
	'setBackground',
	'setBackgroundSource',
	'setCanvasOutput',
	'setRenderScaling',
	'setBatchActiveCount',
	'setBatchUnculled',
	'setBatchBounds',
	'setBatchDrawRange',
	'setBatchLayers',
	'setBatchShadows',
	'updateAnimations',
	'destroyBatch',
	'addSceneView',
	'setOcclusionBuffer',
	'setOcclusionReadSlot',
	'holdOcclusionCheck',
	'allowMotion',
	'readsLastFrame',
	'holdsFrameBefore',
	'shadowCasters',
	'hasLevels',
	'probesWaiting',
	'lightImagesWaiting',
	'textureStat',
	'takeTextureReload',
	'pickCoversScene',
	'pickFrame',
	'memoryEpoch',
	'memoryAreas',
	'updateMemoryRegister',
	'reserveDebugLines',
	'drawDebugLines',
] as const;

/** The methods that stand in for core compute with a JavaScript surrogate. */
const SURROGATES = [
	'beginFrame',
	'updateTransforms',
	'updateLateTransforms',
	'updateBatches',
	'recordFrame',
	'worldMatrix',
	'markBatchDirty',
] as const;

const KNOWN = new Set<string>([...STATEFUL, ...CONSTANT_ANSWER, ...NOOP]);

/** A 3 x 4 matrix of doubles, row by row. */
const MATRIX_FLOATS = 12;
/** The position of a command record's first word in a ring of records. */
const RECORD_WORDS = C.COMMAND_WORDS;
/** What the core uses for a root object's parent. */
const NO_PARENT = 0xffffffff;
/** Floats of the call-value block. */
const CALL_VALUES = 11;
/** Bytes reserved for each parity's published draw list. */
const LIST_BYTES = 4 * 1024 * 1024;

/** A power of two at least `value`, and at least `minimum`. */
function powerOfTwo(value: number, minimum: number): number {
	let size = minimum;
	while (size < value) size *= 2;
	return size;
}

/** An instance batch's row arrays, as the stub keeps them. */
interface BatchRows {
	capacity: number;
	dynamic: boolean;
	positions: number;
	rotations: number;
	scales: number;
	colors: number;
	values: number;
	/** The rows marked for upload, one bit each, in the stub's own heap. */
	dirty: Uint32Array;
	/** A copy of the transforms, as an implementation of the core's row pack would make. */
	packed: Float32Array;
	positionRows: Float32Array;
	rotationRows: Float32Array;
	scaleRows: Float32Array;
}

/** A mesh, as the stub reports it to the geometry API. */
interface MeshRecord {
	radius: number;
	vertices: number;
	format: number;
}

/**
 * The stub core. `glue` is the Proxy that TypeScript calls; every call is counted so the result can
 * report the crossings and the ledger.
 */
export class StubCore {
	readonly memory: WebAssembly.Memory;
	readonly glue: CoreGlue;
	readonly mode: StubMode;
	/** Calls to each CoreGlue member, since the last reset. */
	readonly calls = new Map<string, number>();
	/** Records applied from the command ring, since the last reset. */
	recordsApplied = 0;
	/** Times the stub moved the scene arrays and stepped the moved-count word. */
	sceneMoves = 0;

	private readonly buffer: ArrayBuffer;
	private top = 4096;

	private sceneCapacityValue = 0;
	private sceneRows = 0;
	private sceneAddresses = new Int32Array(7);
	private dirtyWords = 0;
	private dirtyView: Uint32Array | undefined;
	private positionsView: Float32Array | undefined;
	private rotationsView: Float32Array | undefined;
	private scalesView: Float32Array | undefined;

	private ringAddress = 0;
	private ringCapacity = 0;
	private writeAddress = 0;
	private readAddress = 0;
	private commandsView: Uint32Array | undefined;
	private writeView: Uint32Array | undefined;
	private readView: Uint32Array | undefined;

	private movedAddress = 0;
	private callValuesAddress = 0;
	private matrixAddress = 0;
	private matrixView: Float64Array | undefined;

	private nextSlot = 1;
	private flags = new Uint32Array(0);
	private parentOf = new Int32Array(0);
	private world = new Float64Array(0);
	private local = new Float64Array(0);

	private nextBatch = 1;
	private readonly batches = new Map<number, BatchRows>();
	private nextMesh = 1;
	private readonly meshes = new Map<number, MeshRecord>();
	private nextMaterial = 1;
	private nextLight = 1;

	private readonly listAddresses = new Int32Array(2);
	private readonly listWords = new Int32Array(2);
	private readonly captured: Uint32Array;

	constructor(options: StubOptions) {
		this.mode = options.mode;
		this.captured = options.captured ?? new Uint32Array(0);
		this.buffer = new ArrayBuffer(64 * 1024 * 1024);
		this.memory = { buffer: this.buffer } as unknown as WebAssembly.Memory;
		const implementations = this.implementations();
		const cache = new Map<string, (...args: number[]) => unknown>();
		this.glue = new Proxy({} as CoreGlue, {
			get: (_target, name: string | symbol) => {
				if (typeof name !== 'string') return undefined;
				let call = cache.get(name);
				if (call === undefined) {
					const own = implementations[name];
					call = own ?? ((...args: number[]) => this.fallback(name, args));
					cache.set(name, call);
				}
				return call;
			},
		});
	}

	/** Clears the per-measurement counters. */
	resetCounters(): void {
		this.calls.clear();
		this.recordsApplied = 0;
	}

	/** The calls made since the last reset, in descending count order. */
	called(): [string, number][] {
		return [...this.calls].sort((a, b) => b[1] - a[1]);
	}

	/** The address that the stub currently gives a scene field. */
	sceneAddress(field: number): number {
		return this.sceneAddresses[field] ?? 0;
	}

	/** True when the last transform update cleared every dirty bit. */
	dirtyClear(): boolean {
		const words = this.dirtyView;
		if (words === undefined) return true;
		for (let i = 0; i < words.length; i++) if ((words[i] as number) !== 0) return false;
		return true;
	}

	/**
	 * A checksum of every component of every live object's composed world matrix. A no-op core
	 * leaves these at zero; a faithful core fills them during the transform update.
	 */
	worldHash(): number {
		let hash = 2166136261;
		const bits = new Uint32Array(1);
		const floats = new Float32Array(bits.buffer);
		for (let slot = 1; slot < this.nextSlot; slot++) {
			const at = slot * MATRIX_FLOATS;
			for (let k = 0; k < MATRIX_FLOATS; k++) {
				floats[0] = this.world[at + k] as number;
				hash ^= bits[0] as number;
				hash = Math.imul(hash, 16777619);
			}
		}
		return hash >>> 0;
	}

	/** The ledger this result carries: what holds state, what is fixed, what does nothing. */
	ledger() {
		const called = this.called();
		return {
			counts: {
				stateful: STATEFUL.length,
				constantAnswer: CONSTANT_ANSWER.length,
				noop: NOOP.length,
				implemented: STATEFUL.length + CONSTANT_ANSWER.length,
				totalKnown: KNOWN.size,
			},
			stateful: [...STATEFUL],
			constantAnswer: [...CONSTANT_ANSWER],
			noop: [...NOOP],
			surrogates: [...SURROGATES],
			unlistedCalled: called.filter(([name]) => !KNOWN.has(name)).map(([name]) => name),
			calledDuringMeasurement: Object.fromEntries(called),
		};
	}

	private implementations(): Record<string, (...args: number[]) => unknown> {
		const count = (name: string) => {
			this.calls.set(name, (this.calls.get(name) ?? 0) + 1);
		};
		const implemented = (
			name: string,
			work: (...args: number[]) => unknown,
		): ((...args: number[]) => unknown) => {
			return (...args: number[]) => {
				count(name);
				return work(...args);
			};
		};
		const noop = (name: string, answer: unknown = 0) => implemented(name, () => answer);
		const table: Record<string, (...args: number[]) => unknown> = {
			initEngine: implemented('initEngine', (...args) => this.initEngine(args)),
			engineVersion: noop('engineVersion', 'stub'),
			isThreadedBuild: noop('isThreadedBuild', false),
			initSync: noop('initSync', { memory: this.memory }),
			sceneCapacity: implemented('sceneCapacity', () => this.sceneCapacityValue),
			arraysMovedAddress: implemented('arraysMovedAddress', () => this.movedAddress),
			sceneArrays: implemented('sceneArrays', (field) => this.sceneAddresses[field] ?? 0),
			reserveObject: implemented('reserveObject', () => this.reserveObject()),
			reserveObjects: implemented('reserveObjects', (count) => this.reserveObjects(count ?? 0)),
			worldMatrix: implemented('worldMatrix', (handle) => this.writeWorldMatrix(handle ?? 0)),
			worldMatrixAddress: implemented('worldMatrixAddress', () => this.matrixAddress),
			callValues: implemented('callValues', () => this.callValuesAddress),
			commandRing: implemented('commandRing', (field) => this.commandRing(field ?? 0)),
			beginFrame: implemented('beginFrame', () => this.beginFrame()),
			updateTransforms: implemented('updateTransforms', () => this.updateTransforms()),
			updateLateTransforms: implemented('updateLateTransforms', () => this.updateTransforms()),
			updateBatches: implemented('updateBatches', () => this.updateBatches()),
			cullFrame: implemented('cullFrame', () => 0),
			recordFrame: implemented('recordFrame', (frame) => this.recordFrame(frame ?? 0)),
			drawListAddress: implemented('drawListAddress', (parity) => this.listAddresses[parity & 1]),
			drawListWords: implemented('drawListWords', (frame) => this.listWords[frame & 1] ?? 0),
			drawTablesRebuilt: implemented('drawTablesRebuilt', () => false),
			frameRests: implemented('frameRests', () => false),
			cellsRefused: implemented('cellsRefused', () => 0),
			visibleEntries: implemented('visibleEntries', () => 0),
			occludedEntries: implemented('occludedEntries', () => 0),
			patchRanges: implemented('patchRanges', () => C.CORE_NOT_COUNTED),
			planEpoch: implemented('planEpoch', () => 0),
			createBatch: implemented('createBatch', (...args) => this.createBatch(args)),
			batchArrays: implemented('batchArrays', (batch, field) =>
				this.batchArrays(batch ?? 0, field ?? 0),
			),
			markBatchDirty: implemented('markBatchDirty', (batch, start, rowCount) =>
				this.markBatchDirty(batch ?? 0, start ?? 0, rowCount ?? 0),
			),
			createLight: implemented('createLight', () => this.nextLight++),
			createShapeMesh: implemented('createShapeMesh', () => this.createShapeMesh()),
			meshRadius: implemented('meshRadius', (id) => this.meshes.get(id)?.radius ?? 1),
			meshCenter: implemented('meshCenter', () => 0),
			meshVertexCount: implemented('meshVertexCount', (id) => this.meshes.get(id)?.vertices ?? 24),
			meshFormat: implemented('meshFormat', (id) => this.meshes.get(id)?.format ?? 0),
			meshMemoryBytes: implemented('meshMemoryBytes', () => 0),
			createMaterial: implemented('createMaterial', () => this.nextMaterial++),
			setPerspectiveCamera: implemented('setPerspectiveCamera', () => 0),
			setOrthographicCamera: implemented('setOrthographicCamera', () => 0),
			setMemoryMaximum: implemented('setMemoryMaximum', () => undefined),
			setPixelRatio: implemented('setPixelRatio', () => 0),
			setShadowTiles: implemented('setShadowTiles', () => 0),
			setMorphTargets: implemented('setMorphTargets', () => 0),
		};
		for (const name of [
			'setMaterialValue',
			'setMaterialValues',
			'setMaterialMap',
			'setMaterialFlag',
			'setMaterialDisplacement',
		])
			table[name] = implemented(name, () => 0);
		const constantValues: Record<string, unknown> = {
			engineVersion: 'stub',
			isThreadedBuild: false,
			initSync: { memory: this.memory },
			drawTablesRebuilt: false,
			frameRests: false,
			patchRanges: C.CORE_NOT_COUNTED,
		};
		for (const name of CONSTANT_ANSWER)
			if (table[name] === undefined)
				table[name] = implemented(name, () => constantValues[name] ?? 0);
		for (const name of NOOP)
			if (table[name] === undefined)
				table[name] = implemented(name, () =>
					BOOLEAN_CALLS.has(name) ? false : TEXT_CALLS.has(name) ? '' : 0,
				);
		return table;
	}

	private fallback(name: string, _args: number[]): unknown {
		this.calls.set(name, (this.calls.get(name) ?? 0) + 1);
		if (BOOLEAN_CALLS.has(name)) return false;
		if (TEXT_CALLS.has(name)) return '';
		return 0;
	}

	// Memory layout ------------------------------------------------------------

	private allocate(bytes: number, alignment = 4): number {
		const at = Math.ceil(this.top / alignment) * alignment;
		this.top = at + bytes;
		if (this.top > this.buffer.byteLength) throw new Error('the stub core memory is full');
		return at;
	}

	/** Lays out the scene arrays, ring, call values, matrix and list buffers. */
	private initEngine(args: number[]): number {
		const expected = Math.max(16, args[1] ?? 0);
		const commands = Math.max(16, args[3] ?? 0);
		const capacity = powerOfTwo(expected + 1, 64);
		this.ringCapacity = powerOfTwo(commands, 16);
		this.ringAddress = this.allocate(this.ringCapacity * RECORD_WORDS * 4);
		this.writeAddress = this.allocate(4);
		this.readAddress = this.allocate(4);
		this.movedAddress = this.allocate(4);
		this.callValuesAddress = this.allocate(CALL_VALUES * 8, 8);
		this.matrixAddress = this.allocate(MATRIX_FLOATS * 8, 8);
		this.listAddresses[0] = this.allocate(LIST_BYTES, 4);
		this.listAddresses[1] = this.allocate(LIST_BYTES, 4);
		this.allocateScene(capacity, true);
		return 0;
	}

	/** Lays out the per-slot arrays for `capacity` objects and copies the old values in. */
	private allocateScene(capacity: number, first: boolean): void {
		const rows = capacity + 1;
		const oldRows = this.sceneRows;
		const positions = this.allocate(rows * 3 * 4);
		const rotations = this.allocate(rows * 4 * 4);
		const scales = this.allocate(rows * 3 * 4);
		const radii = this.allocate(rows * 4);
		const centers = this.allocate(rows * 3 * 4);
		const dirty = this.allocate(Math.ceil(rows / 32) * 4);
		if (!first && oldRows > 0) {
			const copy = (from: number, to: number, length: number) =>
				new Float32Array(this.buffer, to, length).set(new Float32Array(this.buffer, from, length));
			copy(this.sceneAddresses[C.SCENE_FIELD_POSITIONS] as number, positions, oldRows * 3);
			copy(this.sceneAddresses[C.SCENE_FIELD_ROTATIONS] as number, rotations, oldRows * 4);
			copy(this.sceneAddresses[C.SCENE_FIELD_SCALES] as number, scales, oldRows * 3);
			copy(this.sceneAddresses[C.SCENE_FIELD_LOCAL_RADII] as number, radii, oldRows);
			copy(this.sceneAddresses[C.SCENE_FIELD_LOCAL_CENTERS] as number, centers, oldRows * 3);
		}
		this.sceneCapacityValue = capacity;
		this.sceneRows = rows;
		this.dirtyWords = Math.ceil(rows / 32);
		this.sceneAddresses = new Int32Array(7);
		this.sceneAddresses[C.SCENE_FIELD_POSITIONS] = positions;
		this.sceneAddresses[C.SCENE_FIELD_ROTATIONS] = rotations;
		this.sceneAddresses[C.SCENE_FIELD_SCALES] = scales;
		this.sceneAddresses[C.SCENE_FIELD_LOCAL_RADII] = radii;
		this.sceneAddresses[C.SCENE_FIELD_LOCAL_CENTERS] = centers;
		this.sceneAddresses[C.SCENE_FIELD_DIRTY_WORDS] = dirty;
		// The stub keeps no large-world cells, so this field's address stays 0.
		this.sceneAddresses[C.SCENE_FIELD_POSITION_CELLS] = 0;
		this.positionsView = new Float32Array(this.buffer, positions, rows * 3);
		this.rotationsView = new Float32Array(this.buffer, rotations, rows * 4);
		this.scalesView = new Float32Array(this.buffer, scales, rows * 3);
		this.dirtyView = new Uint32Array(this.buffer, dirty, this.dirtyWords);
		const oldFlags = this.flags;
		const oldParents = this.parentOf;
		this.flags = new Uint32Array(rows);
		this.parentOf = new Int32Array(rows).fill(NO_PARENT);
		if (!first) {
			this.flags.set(oldFlags.subarray(0, Math.min(oldFlags.length, rows)));
			this.parentOf.set(oldParents.subarray(0, Math.min(oldParents.length, rows)));
		}
		this.world = new Float64Array(rows * MATRIX_FLOATS);
		this.local = new Float64Array(rows * MATRIX_FLOATS);
		if (!first) this.moveCounter();
	}

	/** Steps the word that tells TypeScript that the scene arrays moved. */
	private moveCounter(): void {
		const view = new Uint32Array(this.buffer, this.movedAddress, 1);
		view[0] = ((view[0] as number) + 1) >>> 0;
		this.sceneMoves++;
	}

	private reserveObject(): number {
		if (this.nextSlot >= this.sceneRows)
			this.allocateScene(powerOfTwo(this.nextSlot + 1, 64), false);
		return this.nextSlot++;
	}

	private reserveObjects(count: number): number {
		const at = this.allocate(Math.max(1, count) * 4);
		const view = new Uint32Array(this.buffer, at, count);
		for (let k = 0; k < count; k++) view[k] = this.reserveObject();
		return at;
	}

	private commandRing(field: number): number {
		switch (field) {
			case C.RING_FIELD_RECORDS:
				return this.ringAddress;
			case C.RING_FIELD_CAPACITY:
				return this.ringCapacity;
			case C.RING_FIELD_WRITE_INDEX:
				return this.writeAddress;
			case C.RING_FIELD_READ_INDEX:
				return this.readAddress;
			default:
				return 0;
		}
	}

	private commandViews(): Uint32Array {
		this.commandsView ??= new Uint32Array(
			this.buffer,
			this.ringAddress,
			this.ringCapacity * RECORD_WORDS,
		);
		this.writeView ??= new Uint32Array(this.buffer, this.writeAddress, 1);
		this.readView ??= new Uint32Array(this.buffer, this.readAddress, 1);
		return this.commandsView;
	}

	private writeWorldMatrix(handle: number): number {
		if (this.matrixView === undefined)
			this.matrixView = new Float64Array(this.buffer, this.matrixAddress, MATRIX_FLOATS);
		const matrix = this.matrixView;
		const slot = handle & ((1 << C.HANDLE_SLOT_BITS) - 1);
		if (this.mode === 'ts') {
			// The no-op core composes nothing: it reports the position alone.
			matrix.fill(0);
			matrix[0] = 1;
			matrix[5] = 1;
			matrix[10] = 1;
			if (slot > 0 && slot < this.sceneRows) {
				const p = this.positionsView as Float32Array;
				matrix[3] = p[slot * 3] as number;
				matrix[7] = p[slot * 3 + 1] as number;
				matrix[11] = p[slot * 3 + 2] as number;
			}
			return 0;
		}
		if (slot > 0 && slot < this.sceneRows) {
			const from = slot * MATRIX_FLOATS;
			for (let k = 0; k < MATRIX_FLOATS; k++) matrix[k] = this.world[from + k] as number;
		} else matrix.fill(0);
		return 0;
	}

	// The frame calls ----------------------------------------------------------

	/** Eats the queued command records, applying them when the mode is faithful. */
	private beginFrame(): number {
		const commands = this.commandViews();
		const write = (this.writeView as Uint32Array)[0] as number;
		const read = (this.readView as Uint32Array)[0] as number;
		const mask = this.ringCapacity - 1;
		let cursor = read;
		while (cursor !== write) {
			const at = (cursor & mask) * RECORD_WORDS;
			if (this.mode !== 'ts') this.applyCommand(commands, at);
			this.recordsApplied++;
			cursor = (cursor + 1) >>> 0;
		}
		(this.readView as Uint32Array)[0] = write;
		return 0;
	}

	private applyCommand(commands: Uint32Array, at: number): void {
		const header = commands[at] as number;
		const op = header & 0xff;
		const handle = commands[at + 1] as number;
		const a = commands[at + 2] as number;
		const b = commands[at + 3] as number;
		const slot = handle & ((1 << C.HANDLE_SLOT_BITS) - 1);
		if (slot === 0 || slot >= this.sceneRows) return;
		switch (op) {
			case C.COMMAND_CREATE:
				this.parentOf[slot] = a === 0 ? NO_PARENT : a & ((1 << C.HANDLE_SLOT_BITS) - 1);
				this.flags[slot] = header >>> 8;
				break;
			case C.COMMAND_SET_PARENT:
				this.parentOf[slot] = a === 0 ? NO_PARENT : a & ((1 << C.HANDLE_SLOT_BITS) - 1);
				break;
			case C.COMMAND_SET_VISIBLE:
				if (a !== 0) this.flags[slot] = ((this.flags[slot] as number) | C.FLAG_VISIBLE) >>> 0;
				else this.flags[slot] = ((this.flags[slot] as number) & ~C.FLAG_VISIBLE) >>> 0;
				break;
			case C.COMMAND_SET_FLAGS:
				this.flags[slot] = (((this.flags[slot] as number) & ~a) | b) >>> 0;
				break;
			case C.COMMAND_DESTROY:
				this.flags[slot] = 0;
				this.parentOf[slot] = NO_PARENT;
				break;
			default:
				break;
		}
	}

	/** Clears the dirty bits, and in a faithful mode composes every object's world matrix. */
	private updateTransforms(): number {
		if (this.mode !== 'ts') this.composeWorld();
		(this.dirtyView as Uint32Array).fill(0);
		return 0;
	}

	/**
	 * Composes each object's local transform into `local`, then folds any parent chain into `world`.
	 * Objects are kept in creation order, so a parent's slot is always below its child's.
	 */
	private composeWorld(): void {
		const p = this.positionsView as Float32Array;
		const r = this.rotationsView as Float32Array;
		const s = this.scalesView as Float32Array;
		const { local, world, parentOf } = this;
		const last = this.nextSlot;
		for (let slot = 1; slot < last; slot++) {
			const o = slot * MATRIX_FLOATS;
			const x = r[slot * 4] as number;
			const y = r[slot * 4 + 1] as number;
			const z = r[slot * 4 + 2] as number;
			const w = r[slot * 4 + 3] as number;
			const sx = s[slot * 3] as number;
			const sy = s[slot * 3 + 1] as number;
			const sz = s[slot * 3 + 2] as number;
			const xx = x * x;
			const yy = y * y;
			const zz = z * z;
			const xy = x * y;
			const xz = x * z;
			const yz = y * z;
			const wx = w * x;
			const wy = w * y;
			const wz = w * z;
			local[o] = (1 - 2 * (yy + zz)) * sx;
			local[o + 1] = 2 * (xy - wz) * sy;
			local[o + 2] = 2 * (xz + wy) * sz;
			local[o + 3] = p[slot * 3] as number;
			local[o + 4] = 2 * (xy + wz) * sx;
			local[o + 5] = (1 - 2 * (xx + zz)) * sy;
			local[o + 6] = 2 * (yz - wx) * sz;
			local[o + 7] = p[slot * 3 + 1] as number;
			local[o + 8] = 2 * (xz - wy) * sx;
			local[o + 9] = 2 * (yz + wx) * sy;
			local[o + 10] = (1 - 2 * (xx + yy)) * sz;
			local[o + 11] = p[slot * 3 + 2] as number;
		}
		for (let slot = 1; slot < last; slot++) {
			const o = slot * MATRIX_FLOATS;
			let parent = parentOf[slot] as number;
			let depth = 0;
			while (parent !== NO_PARENT && parent > 0 && parent < slot && depth++ < 32) {
				multiplyParent(world, parent, local, o);
				parent = parentOf[parent] as number;
			}
			for (let k = 0; k < MATRIX_FLOATS; k++) world[o + k] = local[o + k] as number;
		}
	}

	/** Copies every batch's rows into its packed copy, and clears its marks. */
	private updateBatches(): number {
		if (this.mode === 'ts') return 0;
		for (const batch of this.batches.values()) {
			const packed = batch.packed;
			const rows = batch.capacity;
			packed.set(batch.positionRows, 0);
			packed.set(batch.rotationRows, rows * 3);
			packed.set(batch.scaleRows, rows * 7);
			batch.dirty.fill(0);
		}
		return 0;
	}

	/** Writes the frame's draw list: none in the no-op modes, or the captured copy in replay. */
	private recordFrame(frame: number): number {
		const parity = frame & 1;
		if (this.mode !== 'ts-faithful-replay' || this.captured.length === 0) {
			this.listWords[parity] = 0;
			return 0;
		}
		const at = this.listAddresses[parity] as number;
		const words = new Uint32Array(this.buffer, at, this.captured.length);
		words.set(this.captured);
		this.listWords[parity] = this.captured.length;
		return 0;
	}

	// Batches and resources ----------------------------------------------------

	private createBatch(args: number[]): number {
		const capacity = Math.max(1, args[0] ?? 1);
		const dynamic = (args[1] ?? 0) !== 0;
		const rowValues = (args[2] ?? 0) !== 0;
		const id = this.nextBatch++;
		const positions = this.allocate(capacity * 3 * 4);
		const rotations = this.allocate(capacity * 4 * 4);
		const scales = this.allocate(capacity * 3 * 4);
		const colors = rowValues ? this.allocate(capacity * 4 * 4) : 0;
		const values = rowValues ? this.allocate(capacity * 4 * 4) : 0;
		this.batches.set(id, {
			capacity,
			dynamic,
			positions,
			rotations,
			scales,
			colors,
			values,
			dirty: new Uint32Array(Math.ceil(capacity / 32)),
			packed: new Float32Array(capacity * 10),
			positionRows: new Float32Array(this.buffer, positions, capacity * 3),
			rotationRows: new Float32Array(this.buffer, rotations, capacity * 4),
			scaleRows: new Float32Array(this.buffer, scales, capacity * 3),
		});
		return id;
	}

	private batchArrays(batch: number, field: number): number {
		const rows = this.batches.get(batch);
		if (rows === undefined) return 0;
		switch (field) {
			case C.BATCH_FIELD_POSITIONS:
				return rows.positions;
			case C.BATCH_FIELD_ROTATIONS:
				return rows.rotations;
			case C.BATCH_FIELD_SCALES:
				return rows.scales;
			case C.BATCH_FIELD_COLORS:
				return rows.colors;
			case C.BATCH_FIELD_VALUES:
				return rows.values;
			default:
				return 0;
		}
	}

	private markBatchDirty(batch: number, start: number, rowCount: number): number {
		const rows = this.batches.get(batch);
		if (rows === undefined) return 0;
		const end = Math.min(rows.capacity, start + rowCount);
		for (let row = Math.max(0, start); row < end; row++)
			rows.dirty[row >>> 5] = ((rows.dirty[row >>> 5] as number) | (1 << (row & 31))) >>> 0;
		return 0;
	}

	private createShapeMesh(): number {
		const id = this.nextMesh++;
		this.meshes.set(id, { radius: 0.8660254, vertices: 24, format: 0 });
		return id;
	}
}

/** Folds a parent's world matrix into the local matrix at `o`: world = parent * local. */
function multiplyParent(world: Float64Array, parent: number, local: Float64Array, o: number): void {
	const po = parent * MATRIX_FLOATS;
	const m0 = local[o] as number;
	const m1 = local[o + 1] as number;
	const m2 = local[o + 2] as number;
	const m3 = local[o + 3] as number;
	const m4 = local[o + 4] as number;
	const m5 = local[o + 5] as number;
	const m6 = local[o + 6] as number;
	const m7 = local[o + 7] as number;
	const m8 = local[o + 8] as number;
	const m9 = local[o + 9] as number;
	const m10 = local[o + 10] as number;
	const m11 = local[o + 11] as number;
	const p0 = world[po] as number;
	const p1 = world[po + 1] as number;
	const p2 = world[po + 2] as number;
	const p4 = world[po + 4] as number;
	const p5 = world[po + 5] as number;
	const p6 = world[po + 6] as number;
	const p8 = world[po + 8] as number;
	const p9 = world[po + 9] as number;
	const p10 = world[po + 10] as number;
	local[o] = p0 * m0 + p1 * m4 + p2 * m8;
	local[o + 1] = p0 * m1 + p1 * m5 + p2 * m9;
	local[o + 2] = p0 * m2 + p1 * m6 + p2 * m10;
	local[o + 3] = p0 * m3 + p1 * m7 + p2 * m11 + (world[po + 3] as number);
	local[o + 4] = p4 * m0 + p5 * m4 + p6 * m8;
	local[o + 5] = p4 * m1 + p5 * m5 + p6 * m9;
	local[o + 6] = p4 * m2 + p5 * m6 + p6 * m10;
	local[o + 7] = p4 * m3 + p5 * m7 + p6 * m11 + (world[po + 7] as number);
	local[o + 8] = p8 * m0 + p9 * m4 + p10 * m8;
	local[o + 9] = p8 * m1 + p9 * m5 + p10 * m9;
	local[o + 10] = p8 * m2 + p9 * m6 + p10 * m10;
	local[o + 11] = p8 * m3 + p9 * m7 + p10 * m11 + (world[po + 11] as number);
}
