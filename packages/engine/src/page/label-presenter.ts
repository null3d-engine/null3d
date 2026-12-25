// The native page's label presenter. It turns the presented frame's label tables into full-state
// snapshots for the native label sink, using the same reader and label math as the web label loop.
// Bind commands from the UI carry handles and binding epochs; stale commands and snapshots for an
// old view token are ignored.

import type { HostLabelBindingChange } from '../host/types';
import { LABEL_MIN_MOVE, labelHomography } from '../shared/label-math';
import {
	LABEL_KIND_3D,
	LABEL_KIND_HIDDEN,
	LABEL_KIND_SCREEN,
	LabelSnapshotWriter,
	MAX_LABEL_BINDINGS,
} from '../shared/label-snapshot';
import { CAMERA_FLOATS, type LabelRegion, TABLE_3D } from '../shared/labels';
import {
	LABEL_RECORD_MATRIX,
	LABEL_RECORD_SHOWN,
	LABEL_RECORD_STATE,
	LABEL_RECORD_X,
	LABEL_RECORD_Y,
	type PresentedLabelFrame,
	readPresentedLabelFrame,
} from './label-reader';

const KIND_NONE = -1;

/** Where a binding's tracked id lives in the sketch's label tables. */
export interface LabelSlotLookup {
	readonly table: ReadonlyMap<string, number>;
	readonly slot: ReadonlyMap<string, number>;
	readonly generation: ReadonlyMap<string, number>;
}

/** The active scene view as the label presenter needs it. */
export interface LabelPresenterView {
	readonly viewToken: number;
	/** Scene view box width in CSS pixels. */
	readonly width: number;
	/** Scene view box height in CSS pixels. */
	readonly height: number;
}

/** What the native label presenter reports. */
export interface NativeLabelPresenterStats {
	readonly labelBindingsStale: number;
	readonly labelSnapshotsSent: number;
}

export interface NativeLabelPresenterOptions {
	/** Reads the sketch's slot assignment for each tracked label id. */
	readonly slots: LabelSlotLookup;
	/** Reads the presented label tables and their frame number. */
	readonly labelRegion: () => LabelRegion | undefined;
	/** Hands one owned snapshot buffer to the host UI bridge. */
	readonly sendLabelFrame: (snapshot: ArrayBuffer) => void;
	/** Tells the native label sink to clear the labels of a view. */
	readonly clearLabels?: (viewToken: number) => void;
	/** Records a command ignored for a view token that is not active. */
	readonly recordBindingStale?: () => void;
}

interface Binding {
	readonly handle: number;
	readonly id: string;
	table: number;
	slot: number;
	generation: number;
	/** The last record kind handed to the sink, or KIND_NONE before the first snapshot. */
	sentKind: number;
	sentX: number;
	sentY: number;
	sentGeometryStamp: number;
	readonly sentMatrix: Float64Array;
	readonly sentH: Float32Array;
	readonly lastMatrix: Float64Array;
	computedStamp: number;
	valid: boolean;
	readonly h: Float32Array;
}

function sameCamera(a: Float32Array, b: Float32Array): boolean {
	for (let i = 0; i < CAMERA_FLOATS; i++) if (a[i] !== b[i]) return false;
	return true;
}

function sameH(a: Float32Array, b: Float32Array): boolean {
	for (let i = 0; i < 9; i++) if (a[i] !== b[i]) return false;
	return true;
}

/**
 * Builds label snapshots for the native UI sink. Call `setView` with every view snapshot,
 * `applyBinding` with every bind command in command order, and `update` after each presented frame
 * or frame callback. Snapshots are full state and are sent only when a binding, position, matrix,
 * camera or view size changed.
 */
export class NativeLabelPresenter {
	private readonly slots: LabelSlotLookup;
	private readonly labelRegion: () => LabelRegion | undefined;
	private readonly sendLabelFrame: (snapshot: ArrayBuffer) => void;
	private readonly clearLabels: ((viewToken: number) => void) | undefined;
	private readonly recordBindingStale: (() => void) | undefined;
	private bindings: Binding[] = [];
	private byId = new Map<string, Binding>();
	private tables = new Uint8Array(0);
	private slotsArray = new Int32Array(0);
	private generations = new Int32Array(0);
	private next = new Float64Array(0);
	private readonly cameraNext = new Float32Array(CAMERA_FLOATS);
	private readonly cameraSeen = new Float32Array(CAMERA_FLOATS).fill(Number.NaN);
	private widthSeen = Number.NaN;
	private heightSeen = Number.NaN;
	private viewToken = 0;
	private width = 0;
	private height = 0;
	private bindingEpoch = 0;
	private geometryStamp = 0;
	private bindingsDirty = false;
	private lastSentViewToken = 0;
	private lastSentFrame: number | undefined;
	private lastSentCount = 0;
	private readonly readStamp: PresentedLabelFrame = { sequence: 0, frame: 0 };
	private readonly writer = new LabelSnapshotWriter();
	private staleBindings = 0;
	private snapshotsSent = 0;

	constructor(options: NativeLabelPresenterOptions) {
		this.slots = options.slots;
		this.labelRegion = options.labelRegion;
		this.sendLabelFrame = options.sendLabelFrame;
		this.clearLabels = options.clearLabels;
		this.recordBindingStale = options.recordBindingStale;
	}

	/** The active view token, or 0 while no view is attached. */
	get token(): number {
		return this.viewToken;
	}

	/** How many bindings the presenter currently holds. */
	get bindingCount(): number {
		return this.bindings.length;
	}

	stats(): NativeLabelPresenterStats {
		return {
			labelBindingsStale: this.staleBindings,
			labelSnapshotsSent: this.snapshotsSent,
		};
	}

	/**
	 * Accepts a host view snapshot. A new view token clears the old view's bindings; a size change
	 * makes the next update recompute 3D placements.
	 */
	setView(view: LabelPresenterView): void {
		if (!Number.isInteger(view.viewToken) || view.viewToken < 0)
			throw new RangeError('a view token must be a non-negative integer.');
		if (
			!Number.isFinite(view.width) ||
			!Number.isFinite(view.height) ||
			view.width < 0 ||
			view.height < 0
		)
			throw new RangeError('the view size must be non-negative and finite.');
		const nextToken = view.viewToken;
		const nextWidth = view.width;
		const nextHeight = view.height;
		if (nextToken !== this.viewToken) {
			const previousToken = this.viewToken;
			if (previousToken > 0 && this.clearLabels !== undefined) this.clearLabels(previousToken);
			this.viewToken = nextToken;
			this.bindings = [];
			this.byId = new Map();
			this.bindingEpoch = 0;
			this.bindingsDirty = false;
			this.lastSentViewToken = 0;
			this.lastSentFrame = undefined;
			this.lastSentCount = 0;
			this.widthSeen = Number.NaN;
			this.heightSeen = Number.NaN;
			this.cameraSeen.fill(Number.NaN);
			this.geometryStamp++;
		}
		this.width = nextWidth;
		this.height = nextHeight;
	}

	/**
	 * Applies one label bind command from the UI. Commands for a view token other than the active
	 * one are ignored and counted; unbind commands with a handle other than the current one are
	 * ignored.
	 */
	applyBinding(change: HostLabelBindingChange): boolean {
		if (change.viewToken !== this.viewToken) {
			if (change.op === 'detach' && this.viewToken === 0) {
				this.clearBindings();
				this.bindingsDirty = false;
				return true;
			}
			this.staleBindings++;
			this.recordBindingStale?.();
			return false;
		}
		if (this.viewToken === 0) {
			this.staleBindings++;
			this.recordBindingStale?.();
			return false;
		}
		if (change.op === 'detach') {
			this.clearBindings();
			this.bindingEpoch = change.bindingEpoch;
			if (this.lastSentCount > 0) this.bindingsDirty = true;
			return true;
		}
		if (change.op === 'bind') {
			const old = this.byId.get(change.id);
			if (old === undefined && this.bindings.length >= MAX_LABEL_BINDINGS) return false;
			if (old !== undefined) this.removeBinding(old);
			const binding = this.makeBinding(change.handle, change.id);
			this.bindings.push(binding);
			this.byId.set(change.id, binding);
			this.grow();
			this.bindingEpoch = change.bindingEpoch;
			this.bindingsDirty = true;
			return true;
		}
		if (change.op === 'unbind') {
			const existing = this.byId.get(change.id);
			if (existing === undefined || existing.handle !== change.handle) return false;
			this.removeBinding(existing);
			this.bindingEpoch = change.bindingEpoch;
			this.bindingsDirty = true;
			return true;
		}
		return false;
	}

	/** Clears the label sink for the active view, such as on engine stop. */
	stop(): void {
		this.clearBindings();
		this.bindingsDirty = false;
		this.lastSentViewToken = 0;
		this.lastSentFrame = undefined;
		this.lastSentCount = 0;
		if (this.viewToken > 0 && this.clearLabels !== undefined) this.clearLabels(this.viewToken);
	}

	/**
	 * Reads the presented frame and sends a full snapshot when its labels differ from the last
	 * snapshot sent. Returns true when a snapshot was sent. Does not allocate on an unchanged frame.
	 */
	update(): boolean {
		if (this.viewToken === 0) return false;
		const region = this.labelRegion();
		if (region === undefined) return false;
		const count = this.bindings.length;
		if (count === 0 && !this.bindingsDirty) return false;
		let any3d = false;
		for (let i = 0; i < count; i++) {
			const binding = this.bindings[i] as Binding;
			const slot = this.slots.slot.get(binding.id) ?? -1;
			const table = slot < 0 ? 0 : (this.slots.table.get(binding.id) ?? 0);
			const generation = slot < 0 ? 0 : (this.slots.generation.get(binding.id) ?? 0);
			binding.table = table;
			binding.slot = slot;
			binding.generation = generation;
			this.tables[i] = table;
			this.slotsArray[i] = slot;
			this.generations[i] = generation;
			if (table === TABLE_3D) any3d = true;
		}
		if (
			!readPresentedLabelFrame(
				region,
				this.tables,
				this.slotsArray,
				this.generations,
				count,
				this.next,
				any3d ? this.cameraNext : undefined,
				this.width,
				this.height,
				this.readStamp,
			)
		)
			return false;
		const frame = this.readStamp;
		if (any3d) {
			if (
				this.width !== this.widthSeen ||
				this.height !== this.heightSeen ||
				!sameCamera(this.cameraNext, this.cameraSeen)
			) {
				this.widthSeen = this.width;
				this.heightSeen = this.height;
				this.cameraSeen.set(this.cameraNext);
				this.geometryStamp++;
			}
		}
		let changed = this.bindingsDirty;
		for (let i = 0; i < count; i++) {
			const binding = this.bindings[i] as Binding;
			const n = i * LABEL_RECORD_STATE;
			const shown = (this.next[n + LABEL_RECORD_SHOWN] as number) !== 0;
			if (binding.table === TABLE_3D) {
				if (shown) {
					let matrixChanged = false;
					for (let k = 0; k < 12; k++) {
						const value = this.next[n + LABEL_RECORD_MATRIX + k] as number;
						if (value !== binding.lastMatrix[k]) {
							binding.lastMatrix[k] = value;
							matrixChanged = true;
						}
					}
					if (
						binding.computedStamp === -1 ||
						matrixChanged ||
						binding.computedStamp !== this.geometryStamp
					) {
						binding.computedStamp = this.geometryStamp;
						binding.valid = labelHomography(
							this.next,
							n + LABEL_RECORD_MATRIX,
							this.cameraNext,
							this.width,
							this.height,
							binding.h,
						);
					}
				}
				const visible = shown && binding.valid;
				if (!visible) {
					if (binding.sentKind !== LABEL_KIND_HIDDEN) changed = true;
				} else if (binding.sentKind !== LABEL_KIND_3D) {
					changed = true;
				} else {
					if (
						binding.sentGeometryStamp !== this.geometryStamp ||
						!sameH(binding.h, binding.sentH)
					) {
						changed = true;
					} else {
						for (let k = 0; k < 12; k++)
							if ((this.next[n + LABEL_RECORD_MATRIX + k] as number) !== binding.sentMatrix[k]) {
								changed = true;
								break;
							}
					}
				}
			} else if (shown) {
				const x = this.next[n + LABEL_RECORD_X] as number;
				const y = this.next[n + LABEL_RECORD_Y] as number;
				if (binding.sentKind !== LABEL_KIND_SCREEN) changed = true;
				else if (
					Math.abs(x - binding.sentX) >= LABEL_MIN_MOVE ||
					Math.abs(y - binding.sentY) >= LABEL_MIN_MOVE
				)
					changed = true;
			} else if (binding.sentKind !== LABEL_KIND_HIDDEN) {
				changed = true;
			}
		}
		if (count === 0 && this.lastSentCount === 0) {
			this.bindingsDirty = false;
			return false;
		}
		const hasSentForView =
			this.lastSentViewToken === this.viewToken && this.lastSentFrame !== undefined;
		if (!changed || (hasSentForView && this.lastSentFrame === frame.frame)) return false;
		this.writer.begin(this.viewToken, this.bindingEpoch, frame.frame, count);
		for (let i = 0; i < count; i++) {
			const binding = this.bindings[i] as Binding;
			const n = i * LABEL_RECORD_STATE;
			const shown = (this.next[n + LABEL_RECORD_SHOWN] as number) !== 0;
			if (binding.table === TABLE_3D) {
				if (shown && binding.valid) {
					this.writer.threeD(binding.handle, binding.h);
				} else {
					this.writer.hidden(binding.handle);
				}
				continue;
			}
			if (!shown) {
				this.writer.hidden(binding.handle);
				continue;
			}
			const x = this.next[n + LABEL_RECORD_X] as number;
			const y = this.next[n + LABEL_RECORD_Y] as number;
			if (
				binding.sentKind === LABEL_KIND_SCREEN &&
				Math.abs(x - binding.sentX) < LABEL_MIN_MOVE &&
				Math.abs(y - binding.sentY) < LABEL_MIN_MOVE
			) {
				this.writer.screen(binding.handle, binding.sentX, binding.sentY);
			} else {
				this.writer.screen(binding.handle, x, y);
			}
		}
		const snapshot = this.writer.finish();
		this.sendLabelFrame(snapshot);
		this.commit(count, frame.frame);
		this.snapshotsSent++;
		return true;
	}

	private makeBinding(handle: number, id: string): Binding {
		return {
			handle,
			id,
			table: 0,
			slot: -1,
			generation: 0,
			sentKind: KIND_NONE,
			sentX: Number.NaN,
			sentY: Number.NaN,
			sentGeometryStamp: -1,
			sentMatrix: new Float64Array(12),
			sentH: new Float32Array(9),
			lastMatrix: new Float64Array(12).fill(Number.NaN),
			computedStamp: -1,
			valid: false,
			h: new Float32Array(9),
		};
	}

	private removeBinding(binding: Binding): void {
		const index = this.bindings.indexOf(binding);
		if (index >= 0) this.bindings.splice(index, 1);
		if (this.byId.get(binding.id) === binding) this.byId.delete(binding.id);
	}

	private clearBindings(): void {
		this.bindings = [];
		this.byId = new Map();
	}

	private grow(): void {
		const count = this.bindings.length;
		if (count <= this.tables.length) return;
		const size = Math.max(8, this.tables.length * 2);
		const tables = new Uint8Array(size);
		tables.set(this.tables);
		this.tables = tables;
		const slots = new Int32Array(size);
		slots.set(this.slotsArray);
		this.slotsArray = slots;
		const generations = new Int32Array(size);
		generations.set(this.generations);
		this.generations = generations;
		const next = new Float64Array(size * LABEL_RECORD_STATE);
		next.set(this.next);
		this.next = next;
	}

	private commit(count: number, frame: number): void {
		for (let i = 0; i < count; i++) {
			const binding = this.bindings[i] as Binding;
			const n = i * LABEL_RECORD_STATE;
			const shown = (this.next[n + LABEL_RECORD_SHOWN] as number) !== 0;
			if (binding.table === TABLE_3D) {
				if (shown && binding.valid) {
					binding.sentKind = LABEL_KIND_3D;
					binding.sentGeometryStamp = this.geometryStamp;
					binding.sentH.set(binding.h);
					for (let k = 0; k < 12; k++)
						binding.sentMatrix[k] = this.next[n + LABEL_RECORD_MATRIX + k] as number;
				} else {
					binding.sentKind = LABEL_KIND_HIDDEN;
				}
				continue;
			}
			if (!shown) {
				binding.sentKind = LABEL_KIND_HIDDEN;
				continue;
			}
			const x = this.next[n + LABEL_RECORD_X] as number;
			const y = this.next[n + LABEL_RECORD_Y] as number;
			if (
				binding.sentKind === LABEL_KIND_SCREEN &&
				Math.abs(x - binding.sentX) < LABEL_MIN_MOVE &&
				Math.abs(y - binding.sentY) < LABEL_MIN_MOVE
			) {
				// The element keeps the position it showed, under the move threshold.
			} else {
				binding.sentKind = LABEL_KIND_SCREEN;
				binding.sentX = x;
				binding.sentY = y;
			}
		}
		this.bindingsDirty = false;
		this.lastSentViewToken = this.viewToken;
		this.lastSentFrame = frame;
		this.lastSentCount = count;
	}
}
