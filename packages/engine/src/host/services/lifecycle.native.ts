// The lifecycle host service, native side. Events come from the platform lifecycle hook group and
// default to no events when the platform provides none.

import { nativeHostHooks } from '../native-hooks.ts';
import type { HostLifecycle, HostLifecycleEvent } from '../types.ts';

function subscribe(event: HostLifecycleEvent, listener: () => void): () => void {
	if (typeof listener !== 'function')
		throw new TypeError('a lifecycle listener must be a function.');
	const hooks = nativeHostHooks()?.lifecycle;
	if (hooks === undefined) return () => {};
	const unsubscribe = hooks.observe((next) => {
		if (next === event) listener();
	});
	return typeof unsubscribe === 'function' ? unsubscribe : () => {};
}

/** Makes the native lifecycle service over the native lifecycle hooks. */
export function createNativeLifecycleService(): HostLifecycle {
	return {
		hidden(): boolean {
			const hooks = nativeHostHooks()?.lifecycle;
			return hooks === undefined ? false : hooks.hidden() === true;
		},
		onVisibility(listener: (hidden: boolean) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('a visibility listener must be a function.');
			const hooks = nativeHostHooks()?.lifecycle;
			if (hooks === undefined) return () => {};
			const unsubscribe = hooks.observe((event) => {
				if (event === 'hidden') listener(true);
				else if (event === 'shown') listener(false);
			});
			return typeof unsubscribe === 'function' ? unsubscribe : () => {};
		},
		onMemoryWarning(listener: () => void): () => void {
			return subscribe('memory-warning', listener);
		},
		onSurfaceLost(listener: () => void): () => void {
			return subscribe('surface-lost', listener);
		},
		onSurfaceRestored(listener: () => void): () => void {
			return subscribe('surface-restored', listener);
		},
	};
}

/** Calls listener when the page hides or loses focus. */
export function observeVisibility(listener: (hidden: boolean) => void): () => void {
	return createNativeLifecycleService().onVisibility((hidden) => {
		if (hidden) listener(true);
	});
}
