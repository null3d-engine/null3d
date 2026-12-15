// The lifecycle host service, web side. Page visibility, pagehide/pageshow and window focus are
// tracked for the service lifetime so hidden() reports the current state before any subscription
// and across unsubscribe/resubscribe. The browser has no memory-pressure or surface-loss event.

import type { HostLifecycle } from '../types.ts';

interface BrowserDocument {
	readonly hidden?: boolean;
	readonly visibilityState?: string;
	hasFocus?(): boolean;
	addEventListener?(type: string, listener: () => void): void;
	removeEventListener?(type: string, listener: () => void): void;
}

interface BrowserWindow {
	addEventListener?(type: string, listener: () => void): void;
	removeEventListener?(type: string, listener: () => void): void;
}

function browserDocument(): BrowserDocument | undefined {
	return (globalThis as { document?: BrowserDocument }).document;
}

function browserWindow(): BrowserWindow | undefined {
	return (globalThis as { window?: BrowserWindow }).window;
}

function readInitialFocus(): boolean {
	const doc = browserDocument();
	if (typeof doc?.hasFocus !== 'function') return true;
	try {
		return doc.hasFocus();
	} catch {
		return true;
	}
}

/** Makes the web lifecycle service. */
export function createWebLifecycleService(): HostLifecycle {
	const listeners = new Set<(hidden: boolean) => void>();
	let pageHidden = false;
	let focused = readInitialFocus();
	let focusedInitialized = false;
	let docTracked = false;
	let winTracked = false;
	let current: boolean | undefined;

	const isHidden = (): boolean => {
		const doc = browserDocument();
		const documentHidden =
			doc !== undefined && (doc.hidden === true || doc.visibilityState === 'hidden');
		return documentHidden || pageHidden || !focused;
	};

	const update = (): void => {
		const next = isHidden();
		if (current === next) return;
		current = next;
		for (const listener of [...listeners]) listener(next);
	};

	const attach = (): void => {
		const doc = browserDocument();
		const win = browserWindow();
		if (!docTracked && typeof doc?.addEventListener === 'function') {
			docTracked = true;
			doc.addEventListener('visibilitychange', update);
		}
		if (!winTracked && typeof win?.addEventListener === 'function') {
			winTracked = true;
			if (!focusedInitialized) {
				focusedInitialized = true;
				focused = readInitialFocus();
			}
			win.addEventListener('pagehide', () => {
				pageHidden = true;
				update();
			});
			win.addEventListener('pageshow', () => {
				pageHidden = false;
				update();
			});
			win.addEventListener('blur', () => {
				focused = false;
				update();
			});
			win.addEventListener('focus', () => {
				focused = true;
				update();
			});
		}
		if (focusedInitialized === false && (docTracked || winTracked)) {
			focusedInitialized = true;
			focused = readInitialFocus();
		}
		current ??= isHidden();
	};

	attach();

	return {
		hidden(): boolean {
			attach();
			return isHidden();
		},
		onVisibility(listener: (hidden: boolean) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('a visibility listener must be a function.');
			attach();
			current ??= isHidden();
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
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
