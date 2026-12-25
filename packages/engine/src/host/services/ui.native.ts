// The UI host service, native side. Messages use the raw name + UTF-8 JSON wire and both sides are
// validated strictly before crossing or delivery. Label bindings and full-state snapshots use
// their own hooks; without the hook group the service keeps its explicit defaults.

import { validateLabelSnapshot } from '../../shared/label-snapshot.ts';
import { nativeHostHooks } from '../native-hooks.ts';
import type { HostLabelBindingChange, HostUi, HostUiStats, NativeUiHooks } from '../types.ts';
import { parseStrictJson, validateMessageName } from './strict-json.ts';

function emptyStats() {
	return {
		messageErrors: 0,
		messageDroppedPreStart: 0,
		labelBindingsStale: 0,
		labelBindingsEarlyDropped: 0,
		labelBindingsCapacityDropped: 0,
		labelSnapshotsDropped: 0,
		labelSnapshotsStale: 0,
		labelMalformed: 0,
		labelCrossingHidden: 0,
	};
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

/** The native UI service, with the page-side counters that its own adapters add to. */
export interface NativeUiService extends HostUi {
	recordMessageError(): void;
	recordDroppedPreStart(count?: number): void;
	recordLabelBindingsStale(): void;
}

/** Makes the native UI service over the native UI hooks. */
export function createNativeUiService(): NativeUiService {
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
		recordMessageError(): void {
			own.messageErrors++;
		},
		recordDroppedPreStart(count = 1): void {
			if (Number.isFinite(count) && count > 0) own.messageDroppedPreStart += Math.trunc(count);
		},
		recordLabelBindingsStale(): void {
			own.labelBindingsStale++;
		},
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
				validateLabelSnapshot(snapshot);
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
				labelBindingsCapacityDropped:
					own.labelBindingsCapacityDropped + finiteCounter(remote?.labelBindingsCapacityDropped),
				labelSnapshotsDropped:
					own.labelSnapshotsDropped + finiteCounter(remote?.labelSnapshotsDropped),
				labelSnapshotsStale: own.labelSnapshotsStale + finiteCounter(remote?.labelSnapshotsStale),
				labelMalformed: own.labelMalformed + finiteCounter(remote?.labelMalformed),
				labelCrossingHidden: finiteCounter(remote?.labelCrossingHidden),
			};
		},
	};
}
