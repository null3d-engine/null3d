// The scene-view host service, web side. It derives metrics from the canvas and the browser's
// viewport and visibility events, and emits the current snapshot as soon as a listener subscribes.

import type { HostCanvasLike, HostView, HostViewInfo } from '../types.ts';

interface BrowserDocument {
	readonly hidden?: boolean;
	readonly visibilityState?: string;
	readonly pointerLockElement?: unknown;
	hasFocus?(): boolean;
	querySelector?(selector: string): unknown;
	addEventListener?(type: string, listener: () => void): void;
	removeEventListener?(type: string, listener: () => void): void;
}

interface BrowserWindow {
	readonly innerWidth?: number;
	readonly innerHeight?: number;
	addEventListener?(type: string, listener: () => void): void;
	removeEventListener?(type: string, listener: () => void): void;
}

function browserDocument(): BrowserDocument | undefined {
	return (globalThis as { document?: BrowserDocument }).document;
}

function browserWindow(): BrowserWindow | undefined {
	return (globalThis as { window?: BrowserWindow; addEventListener?: unknown }).window;
}

interface BrowserMediaQuery {
	addEventListener?(type: 'change', listener: () => void): void;
	removeEventListener?(type: 'change', listener: () => void): void;
	addListener?(listener: () => void): void;
	removeListener?(listener: () => void): void;
}

function neutralInfo(serial: number): HostViewInfo {
	return {
		serial,
		viewToken: 0,
		width: 0,
		height: 0,
		pixelRatio: 1,
		insets: { top: 0, right: 0, bottom: 0, left: 0 },
		orientation: 'portrait',
		visible: false,
		focused: false,
	};
}

function canvasMetrics(canvas: HostCanvasLike | undefined): { width: number; height: number } {
	if (canvas === undefined) return { width: 0, height: 0 };
	let rect: { width?: number; height?: number } | undefined;
	try {
		rect = canvas.getBoundingClientRect();
	} catch {
		rect = undefined;
	}
	const width = Number(rect?.width ?? canvas.clientWidth ?? canvas.width);
	const height = Number(rect?.height ?? canvas.clientHeight ?? canvas.height);
	return {
		width: Number.isFinite(width) && width > 0 ? width : 0,
		height: Number.isFinite(height) && height > 0 ? height : 0,
	};
}

function snapshotFor(canvas: HostCanvasLike | undefined, serial: number): HostViewInfo {
	if (canvas === undefined) return neutralInfo(serial);
	const doc = browserDocument();
	const { width, height } = canvasMetrics(canvas);
	const pixelRatioValue = (globalThis as { devicePixelRatio?: number }).devicePixelRatio;
	const pixelRatio =
		typeof pixelRatioValue === 'number' && Number.isFinite(pixelRatioValue) && pixelRatioValue > 0
			? pixelRatioValue
			: 1;
	const win = browserWindow();
	let landscape = width > height;
	const innerWidth = win?.innerWidth;
	const innerHeight = win?.innerHeight;
	if (
		typeof innerWidth === 'number' &&
		typeof innerHeight === 'number' &&
		innerWidth > 0 &&
		innerHeight > 0 &&
		innerWidth !== innerHeight
	)
		landscape = innerWidth > innerHeight;
	const visible =
		doc === undefined ? true : doc.hidden !== true && doc.visibilityState !== 'hidden';
	let focused = true;
	if (typeof doc?.hasFocus === 'function') {
		try {
			focused = doc.hasFocus();
		} catch {
			focused = true;
		}
	}
	return {
		serial,
		viewToken: 0,
		width,
		height,
		pixelRatio,
		insets: { top: 0, right: 0, bottom: 0, left: 0 },
		orientation: landscape ? 'landscape' : 'portrait',
		visible,
		focused,
	};
}

function sameInfo(a: HostViewInfo, b: HostViewInfo): boolean {
	return (
		a.width === b.width &&
		a.height === b.height &&
		a.pixelRatio === b.pixelRatio &&
		a.insets.top === b.insets.top &&
		a.insets.right === b.insets.right &&
		a.insets.bottom === b.insets.bottom &&
		a.insets.left === b.insets.left &&
		a.orientation === b.orientation &&
		a.visible === b.visible &&
		a.focused === b.focused
	);
}

/** Makes the web scene-view service. */
export function createWebViewService(): HostView {
	let serial = 0;
	let activeCanvas: HostCanvasLike | undefined;
	return {
		info(canvas?: HostCanvasLike): HostViewInfo {
			const target = canvas ?? activeCanvas;
			return snapshotFor(target, serial);
		},
		viewToken(): number {
			return 0;
		},
		observe(canvas: HostCanvasLike, listener: (info: HostViewInfo) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('a view listener must be a function.');
			activeCanvas = canvas;
			let last = snapshotFor(canvas, ++serial);
			listener(last);
			const emit = (): void => {
				const next = snapshotFor(canvas, serial);
				if (sameInfo(last, next)) return;
				serial++;
				last = { ...next, serial };
				listener(last);
			};
			const disposers: (() => void)[] = [];
			const ResizeObserverType = (
				globalThis as {
					ResizeObserver?: new (
						callback: () => void,
					) => { observe(target: unknown): void; disconnect(): void };
				}
			).ResizeObserver;
			if (typeof ResizeObserverType === 'function') {
				try {
					const observer = new ResizeObserverType(emit);
					observer.observe(canvas);
					disposers.push(() => observer.disconnect());
				} catch {
					// A test double or a canvas without observer support falls back to the events below.
				}
			}
			const doc = browserDocument();
			const win = browserWindow();
			const matchMedia = (globalThis as { matchMedia?: (query: string) => BrowserMediaQuery })
				.matchMedia;
			let ratioQuery: BrowserMediaQuery | undefined;
			let ratioListener: (() => void) | undefined;
			const stopRatio = (): void => {
				if (ratioQuery === undefined || ratioListener === undefined) return;
				if (typeof ratioQuery.removeEventListener === 'function')
					ratioQuery.removeEventListener('change', ratioListener);
				else ratioQuery.removeListener?.(ratioListener);
				ratioQuery = undefined;
				ratioListener = undefined;
			};
			const watchRatio = (): void => {
				stopRatio();
				if (typeof matchMedia !== 'function') return;
				const ratio = (globalThis as { devicePixelRatio?: number }).devicePixelRatio ?? 1;
				let query: BrowserMediaQuery;
				try {
					query = matchMedia(`(resolution: ${ratio}dppx)`);
				} catch {
					return;
				}
				ratioQuery = query;
				ratioListener = () => {
					watchRatio();
					emit();
				};
				if (typeof query.addEventListener === 'function')
					query.addEventListener('change', ratioListener);
				else query.addListener?.(ratioListener);
			};
			disposers.push(stopRatio);
			watchRatio();
			const add = (
				target:
					| {
							addEventListener?(type: string, listener: () => void): void;
							removeEventListener?(type: string, listener: () => void): void;
					  }
					| undefined,
				type: string,
			): void => {
				if (
					typeof target?.addEventListener !== 'function' ||
					typeof target?.removeEventListener !== 'function'
				)
					return;
				target.addEventListener(type, emit);
				disposers.push(() => target.removeEventListener?.(type, emit));
			};
			add(win as typeof win, 'resize');
			add(win as typeof win, 'orientationchange');
			add(win as typeof win, 'focus');
			add(win as typeof win, 'blur');
			add(doc as typeof doc, 'visibilitychange');
			add(doc as typeof doc, 'focus');
			add(doc as typeof doc, 'blur');
			return () => {
				for (const dispose of disposers.splice(0)) dispose();
			};
		},
	};
}
