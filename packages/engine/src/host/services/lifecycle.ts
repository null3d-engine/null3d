// The lifecycle host service, web side. Visibility comes from the document; the browser has no
// memory-pressure or GPU-surface-loss notification, so those sources have no events to deliver.

import type { HostLifecycle } from '../types.ts';

interface BrowserDocument {
	readonly hidden?: boolean;
	readonly visibilityState?: string;
	addEventListener?(type: string, listener: () => void): void;
	removeEventListener?(type: string, listener: () => void): void;
}

function browserDocument(): BrowserDocument | undefined {
	return (globalThis as { document?: BrowserDocument }).document;
}

function isHidden(): boolean {
	const doc = browserDocument();
	if (doc === undefined) return false;
	return doc.hidden === true || doc.visibilityState === 'hidden';
}

/** Makes the web lifecycle service. */
export function createWebLifecycleService(): HostLifecycle {
	return {
		hidden: isHidden,
		onVisibility(listener: (hidden: boolean) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('a visibility listener must be a function.');
			const doc = browserDocument();
			if (
				typeof doc?.addEventListener !== 'function' ||
				typeof doc?.removeEventListener !== 'function'
			)
				return () => {};
			let last = isHidden();
			const onChange = (): void => {
				const next = isHidden();
				if (next === last) return;
				last = next;
				listener(next);
			};
			doc.addEventListener('visibilitychange', onChange);
			return () => doc.removeEventListener?.('visibilitychange', onChange);
		},
		onMemoryWarning(): () => void {
			return () => {};
		},
		onSurfaceLost(): () => void {
			return () => {};
		},
		onSurfaceRestored(): () => void {
			return () => {};
		},
	};
}
