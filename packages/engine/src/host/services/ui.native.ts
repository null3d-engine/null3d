// The UI host service, native side. Messages use the raw name + UTF-8 JSON wire and both sides are
// validated strictly before crossing or delivery. Label bindings and full-state snapshots use
// their own hooks; without the hook group the service keeps its explicit defaults.

import { nativeHostHooks } from '../native-hooks.ts';
import type { HostLabelBindingChange, HostUi, HostUiStats, NativeUiHooks } from '../types.ts';
import { parseStrictJson, validateMessageName } from './strict-json.ts';

const MAGIC = [0x4e, 0x33, 0x4c, 0x42]; // "N3LB"
const HEADER_BYTES = 32;
const RECORD_BYTES = 64;
const MAX_LABEL_BINDINGS = 1024;

function emptyStats(): {
	messageErrors: number;
	messageDroppedPreStart: number;
	labelBindingsStale: number;
	labelBindingsEarlyDropped: number;
	labelSnapshotsDropped: number;
	labelSnapshotsStale: number;
	labelMalformed: number;
	labelCrossingHidden: number;
} {
	return {
		messageErrors: 0,
		messageDroppedPreStart: 0,
		labelBindingsStale: 0,
		labelBindingsEarlyDropped: 0,
		labelSnapshotsDropped: 0,
		labelSnapshotsStale: 0,
		labelMalformed: 0,
		labelCrossingHidden: 0,
	};
}

function allZero(view: DataView, start: number, end: number): boolean {
	for (let offset = start; offset < end; offset++) if (view.getUint8(offset) !== 0) return false;
	return true;
}

function finiteFloat(view: DataView, offset: number): boolean {
	return Number.isFinite(view.getFloat32(offset, true));
}

function validateSnapshot(snapshot: ArrayBuffer): {
	readonly viewToken: number;
	readonly bindingEpoch: number;
	readonly presentedFrame: number;
	readonly recordCount: number;
} {
	if (!(snapshot instanceof ArrayBuffer))
		throw new TypeError('a label snapshot must be an ArrayBuffer.');
	if (snapshot.byteLength < HEADER_BYTES)
		throw new RangeError(`a label snapshot needs a ${HEADER_BYTES}-byte header.`);
	const view = new DataView(snapshot);
	for (let i = 0; i < MAGIC.length; i++)
		if (view.getUint8(i) !== MAGIC[i])
			throw new RangeError('the label snapshot magic is not N3LB.');
	const version = view.getUint16(4, true);
	if (version !== 1) throw new RangeError(`unsupported label snapshot version ${version}.`);
	const flags = view.getUint16(6, true);
	if (flags !== 0) throw new RangeError('label snapshot header flags must be zero.');
	const viewToken = view.getUint32(8, true);
	const bindingEpoch = view.getUint32(12, true);
	const presentedFrame = view.getUint32(16, true);
	const recordCount = view.getUint32(20, true);
	const recordBytes = view.getUint32(24, true);
	const reserved = view.getUint32(28, true);
	if (recordBytes !== RECORD_BYTES)
		throw new RangeError(`label snapshot records must be ${RECORD_BYTES} bytes.`);
	if (reserved !== 0) throw new RangeError('label snapshot header reserved field must be zero.');
	if (recordCount > MAX_LABEL_BINDINGS)
		throw new RangeError(`label snapshot has more than ${MAX_LABEL_BINDINGS} records.`);
	if (snapshot.byteLength !== HEADER_BYTES + recordCount * RECORD_BYTES)
		throw new RangeError('label snapshot byte length does not match its record count.');
	const handles = new Set<number>();
	for (let i = 0; i < recordCount; i++) {
		const base = HEADER_BYTES + i * RECORD_BYTES;
		const handle = view.getUint32(base, true);
		if (handle === 0) throw new RangeError(`label record ${i} has handle 0.`);
		if (handles.has(handle)) throw new RangeError(`label record ${i} repeats handle ${handle}.`);
		handles.add(handle);
		const kind = view.getUint8(base + 4);
		const recordFlags = view.getUint8(base + 5);
		if (view.getUint16(base + 6, true) !== 0)
			throw new RangeError(`label record ${i} reserved field must be zero.`);
		if (kind !== 0 && kind !== 1 && kind !== 2)
			throw new RangeError(`label record ${i} has unknown kind ${kind}.`);
		if ((recordFlags & ~0x03) !== 0)
			throw new RangeError(`label record ${i} has invalid flags ${recordFlags}.`);
		if (kind === 0) {
			if (recordFlags !== 0) throw new RangeError(`hidden label record ${i} must have zero flags.`);
			if (!allZero(view, base + 8, base + RECORD_BYTES))
				throw new RangeError(`hidden label record ${i} must have zero payload.`);
			continue;
		}
		if (kind === 1) {
			if ((recordFlags & 0x02) !== 0)
				throw new RangeError(`screen label record ${i} must not set matrix valid.`);
			if (!finiteFloat(view, base + 8) || !finiteFloat(view, base + 12))
				throw new RangeError(`screen label record ${i} has a non-finite position.`);
			if (!allZero(view, base + 16, base + RECORD_BYTES))
				throw new RangeError(`screen label record ${i} has non-zero padding.`);
			continue;
		}
		if ((recordFlags & 0x02) === 0)
			throw new RangeError(`3D label record ${i} must set matrix valid.`);
		for (let k = 0; k < 9; k++)
			if (!finiteFloat(view, base + 8 + k * 4))
				throw new RangeError(`3D label record ${i} has a non-finite matrix.`);
		if (!allZero(view, base + 44, base + RECORD_BYTES))
			throw new RangeError(`3D label record ${i} has non-zero padding.`);
	}
	return { viewToken, bindingEpoch, presentedFrame, recordCount };
}

function validateBindingChange(change: HostLabelBindingChange): boolean {
	if (change === null || typeof change !== 'object') return false;
	if (!Number.isInteger(change.viewToken) || change.viewToken <= 0) return false;
	if (!Number.isInteger(change.bindingEpoch) || change.bindingEpoch < 0) return false;
	if (typeof change.id !== 'string') return false;
	if (change.op === 'detach') return change.handle === 0 && change.id === '';
	if (change.op !== 'bind' && change.op !== 'unbind') return false;
	if (!Number.isInteger(change.handle) || change.handle <= 0) return false;
	return change.id.length > 0;
}

function finiteCounter(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
}

/** Makes the native UI service over the native UI hooks. */
export function createNativeUiService(): HostUi {
	const own = emptyStats();
	const logged = new Set<string>();
	const logOnce = (key: string, message: string): void => {
		if (logged.has(key)) return;
		logged.add(key);
		const hooks = nativeHostHooks();
		if (typeof hooks?.log === 'function') hooks.log('warn', message);
	};
	const uiHooks = (): NativeUiHooks | undefined => nativeHostHooks()?.ui;
	const requireHooks = (): NativeUiHooks => {
		const hooks = uiHooks();
		if (hooks === undefined) throw new Error('null3D: the native host has no UI bridge.');
		return hooks;
	};
	return {
		sendMessage(name: string, json: string): void {
			try {
				validateMessageName(name);
				parseStrictJson(json);
			} catch (error) {
				own.messageErrors++;
				logOnce(`send:${name}`, `null3D: invalid UI message "${String(name)}": ${String(error)}`);
				throw error;
			}
			const hooks = requireHooks();
			if (typeof hooks.sendMessage !== 'function')
				throw new Error('null3D: the native host cannot send UI messages.');
			hooks.sendMessage(name, json);
		},
		onMessage(handler: (name: string, json: string) => void): () => void {
			if (typeof handler !== 'function')
				throw new TypeError('a message handler must be a function.');
			const hooks = uiHooks();
			if (typeof hooks?.onMessage !== 'function') return () => {};
			const unsubscribe = hooks.onMessage((name, json) => {
				try {
					validateMessageName(name);
					parseStrictJson(json);
				} catch (error) {
					own.messageErrors++;
					logOnce(
						`receive:${name}`,
						`null3D: dropped invalid UI message "${String(name)}": ${String(error)}`,
					);
					return;
				}
				handler(name, json);
			});
			return typeof unsubscribe === 'function' ? unsubscribe : () => {};
		},
		observeLabelBindings(handler: (change: HostLabelBindingChange) => void): () => void {
			if (typeof handler !== 'function')
				throw new TypeError('a label binding handler must be a function.');
			const hooks = uiHooks();
			if (typeof hooks?.observeLabelBindings !== 'function') return () => {};
			const unsubscribe = hooks.observeLabelBindings((change) => {
				if (!validateBindingChange(change)) {
					own.labelMalformed++;
					logOnce('bind', 'null3D: dropped a malformed label binding change.');
					return;
				}
				handler(change);
			});
			return typeof unsubscribe === 'function' ? unsubscribe : () => {};
		},
		sendLabelFrame(snapshot: ArrayBuffer): void {
			try {
				validateSnapshot(snapshot);
			} catch (error) {
				own.labelMalformed++;
				logOnce('frame', `null3D: rejected a malformed label snapshot: ${String(error)}`);
				throw error;
			}
			const hooks = requireHooks();
			if (typeof hooks.sendLabelFrame !== 'function')
				throw new Error('null3D: the native host cannot receive label snapshots.');
			hooks.sendLabelFrame(snapshot);
		},
		clearLabels(viewToken: number): void {
			if (!Number.isInteger(viewToken) || viewToken < 0)
				throw new RangeError('the label view token must be a non-negative integer.');
			uiHooks()?.clearLabels?.(viewToken);
		},
		stats(): HostUiStats {
			const hooks = uiHooks();
			const remote = typeof hooks?.stats === 'function' ? hooks.stats() : undefined;
			return {
				messageErrors: own.messageErrors + finiteCounter(remote?.messageErrors),
				messageDroppedPreStart:
					own.messageDroppedPreStart + finiteCounter(remote?.messageDroppedPreStart),
				labelBindingsStale: own.labelBindingsStale + finiteCounter(remote?.labelBindingsStale),
				labelBindingsEarlyDropped:
					own.labelBindingsEarlyDropped + finiteCounter(remote?.labelBindingsEarlyDropped),
				labelSnapshotsDropped:
					own.labelSnapshotsDropped + finiteCounter(remote?.labelSnapshotsDropped),
				labelSnapshotsStale: own.labelSnapshotsStale + finiteCounter(remote?.labelSnapshotsStale),
				labelMalformed: own.labelMalformed + finiteCounter(remote?.labelMalformed),
				labelCrossingHidden: finiteCounter(remote?.labelCrossingHidden),
			};
		},
	};
}
