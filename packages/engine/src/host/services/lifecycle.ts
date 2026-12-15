// The lifecycle host service, web side. Visibility comes from the document; the browser has no
// memory-pressure or GPU-surface-loss notification, so those sources have no events to deliver.

import type { HostLifecycle } from '../types.ts';

interface BrowserDocument {
	readonly hidden?: boolean;
	readonly visibilityState?: string;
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

/** Makes the web lifecycle service. */
export function createWebLifecycleService(): HostLifecycle {
	let pageHidden = false;
	let focused = true;
	const isHidden = (): boolean => {
		const doc = browserDocument();
		const documentHidden =
			doc !== undefined && (doc.hidden === true || doc.visibilityState === 'hidden');
		return documentHidden || pageHidden || !focused;
	};
	return {
		hidden: isHidden,
		onVisibility(listener: (hidden: boolean) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('a visibility listener must be a function.');
			const doc = browserDocument();
			const win = browserWindow();
			let last = isHidden();
			const onChange = (): void => {
				const next = isHidden();
				if (next === last) return;
				last = next;
				listener(next);
			};
			const disposers: (() => void)[] = [];
			const add = (
				target:
					| {
							addEventListener?(type: string, listener: () => void): void;
							removeEventListener?(type: string, listener: () => void): void;
					  }
					| undefined,
				type: string,
				handler: () => void,
			): void => {
				if (
					typeof target?.addEventListener !== 'function' ||
					typeof target?.removeEventListener !== 'function'
				)
					return;
				target.addEventListener(type, handler);
				disposers.push(() => target.removeEventListener?.(type, handler));
			};
			const visibility = (): void => onChange();
			const onPageHide = (): void => {
				pageHidden = true;
				onChange();
			};
			const onPageShow = (): void => {
				pageHidden = false;
				onChange();
			};
			const onBlur = (): void => {
				focused = false;
				onChange();
			};
			const onFocus = (): void => {
				focused = true;
				onChange();
			};
			add(doc, 'visibilitychange', visibility);
			add(win, 'pagehide', onPageHide);
			add(win, 'pageshow', onPageShow);
			add(win, 'blur', onBlur);
			add(win, 'focus', onFocus);
			return () => {
				for (const dispose of disposers.splice(0)) dispose();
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
