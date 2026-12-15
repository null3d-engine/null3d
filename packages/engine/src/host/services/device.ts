// The device facts host service, web side. Each call reads the browser's own values at call time.

import type { HostMediaQueryListLike } from '../types.ts';

interface DeviceGlobals {
	readonly crossOriginIsolated?: boolean;
	readonly devicePixelRatio?: number;
	readonly navigator?: {
		readonly userAgent?: string;
		readonly hardwareConcurrency?: number;
		readonly deviceMemory?: unknown;
	};
	readonly screen?: { readonly width?: number; readonly height?: number };
	readonly matchMedia?: (query: string) => unknown;
}

function globals(): DeviceGlobals {
	return globalThis as DeviceGlobals;
}

/** True when the page is cross-origin isolated. */
export function crossOriginIsolated(): boolean {
	return globals().crossOriginIsolated === true;
}

/** The page's device pixel ratio. */
export function devicePixelRatio(): number {
	return globals().devicePixelRatio ?? 1;
}

/** The number of logical processor cores that the browser reports. */
export function hardwareConcurrency(): number {
	return globals().navigator?.hardwareConcurrency ?? 1;
}

/** The browser's user agent string. */
export function userAgent(): string {
	return globals().navigator?.userAgent ?? '';
}

/** The device memory in GB when the browser reports it. */
export function deviceMemory(): number | undefined {
	const memory = globals().navigator?.deviceMemory;
	return typeof memory === 'number' ? memory : undefined;
}

/** The shorter side of the screen in CSS pixels, or 0 when the screen is unavailable. */
export function screenMinEdge(): number {
	const screen = globals().screen;
	if (!screen) return 0;
	return Math.min(Number(screen.width ?? 0), Number(screen.height ?? 0));
}

/** A media query list, or a non-matching list where the context has no media queries. */
export function mediaQuery(query: string): HostMediaQueryListLike {
	const match = globals().matchMedia;
	if (typeof match !== 'function') {
		return {
			matches: false,
			media: String(query),
			onchange: null,
			addEventListener() {},
			removeEventListener() {},
			addListener() {},
			removeListener() {},
		};
	}
	return match.call(globalThis, query) as HostMediaQueryListLike;
}

/** True when a service worker controls this page. */
export function serviceWorkerControlled(): boolean {
	return Boolean(
		(
			globalThis as {
				readonly navigator?: { readonly serviceWorker?: { readonly controller?: unknown } };
			}
		).navigator?.serviceWorker?.controller,
	);
}
