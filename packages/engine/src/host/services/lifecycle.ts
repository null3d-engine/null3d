// The lifecycle host service, web side. Page visibility, pagehide/pageshow and window focus are
// tracked for the service lifetime so hidden() reports the current state before any subscription
// and across unsubscribe/resubscribe. The browser has no memory-pressure or surface-loss event.

import type { HostLifecycle } from '../types.ts';

interface DocumentLike {
	hidden?: boolean;
	visibilityState?: string;
	hasFocus?(): boolean;
	addEventListener?(type: string, listener: () => void): void;
	removeEventListener?(type: string, listener: () => void): void;
}
interface WindowLike {
	addEventListener?(type: string, listener: () => void): void;
	removeEventListener?(type: string, listener: () => void): void;
}

/** Makes the web lifecycle service. */
export function createWebLifecycleService(): HostLifecycle {
	const listeners = new Set<(hidden: boolean) => void>();
	let pageHidden = false;
	let focused = true;
	let current = false;
	let doc: DocumentLike | undefined;
	let win: WindowLike | undefined;

	const isHidden = (): boolean => {
		const d = (globalThis as { document?: DocumentLike }).document;
		return d?.hidden === true || d?.visibilityState === 'hidden' || pageHidden || !focused;
	};

	const update = (): void => {
		const next = isHidden();
		if (next === current) return;
		current = next;
		for (const listener of [...listeners]) listener(next);
	};

	const attach = (): void => {
		const d = (globalThis as { document?: DocumentLike }).document;
		const w = (globalThis as { window?: WindowLike }).window;
		if (doc === d && win === w) return;
		doc = d;
		win = w;
		if (typeof d?.hasFocus === 'function') {
			try {
				focused = d.hasFocus();
			} catch {
				focused = true;
			}
		}
		const on = (
			target: { addEventListener?(type: string, listener: () => void): void } | undefined,
			type: string,
			handler: () => void,
		) => target?.addEventListener?.(type, handler);
		on(d, 'visibilitychange', update);
		on(w, 'pagehide', () => {
			pageHidden = true;
			update();
		});
		on(w, 'pageshow', () => {
			pageHidden = false;
			update();
		});
		on(w, 'blur', () => {
			focused = false;
			update();
		});
		on(w, 'focus', () => {
			focused = true;
			update();
		});
		current = isHidden();
	};

	attach();

	const never = (): (() => void) => () => {};
	return {
		hidden(): boolean {
			attach();
			return isHidden();
		},
		onVisibility(listener: (hidden: boolean) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('a visibility listener must be a function.');
			attach();
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		onMemoryWarning: never,
		onSurfaceLost: never,
		onSurfaceRestored: never,
	};
}

/** Calls listener when the page hides or loses focus. */
export function observeVisibility(listener: (hidden: boolean) => void): () => void {
	const d = (globalThis as { document?: DocumentLike }).document;
	const w = (globalThis as { window?: WindowLike }).window;
	const onHidden = (): void => {
		const doc = (globalThis as { document?: DocumentLike }).document;
		if (doc?.hidden === true || doc?.visibilityState === 'hidden') listener(true);
	};
	const onLeave = (): void => listener(true);
	d?.addEventListener?.('visibilitychange', onHidden);
	w?.addEventListener?.('pagehide', onLeave);
	w?.addEventListener?.('blur', onLeave);
	return () => {
		d?.removeEventListener?.('visibilitychange', onHidden);
		w?.removeEventListener?.('pagehide', onLeave);
		w?.removeEventListener?.('blur', onLeave);
	};
}
