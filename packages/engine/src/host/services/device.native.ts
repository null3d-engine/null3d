// The device facts host service, native side. Calls read the native hooks' device facts.

import { deviceFactsFrom, evaluateMediaQuery } from '../device-facts.ts';
import { requireNativeHostHooks } from '../native-hooks.ts';
import type { HostDeviceFacts, HostMediaQueryListLike } from '../types.ts';

function facts(): HostDeviceFacts {
	return deviceFactsFrom(requireNativeHostHooks());
}

/** True when the app is cross-origin isolated. */
export function crossOriginIsolated(): boolean {
	return facts().crossOriginIsolated === true;
}

/** The app's device pixel ratio. */
export function devicePixelRatio(): number {
	return facts().devicePixelRatio;
}

/** The number of logical processor cores reported by the platform. */
export function hardwareConcurrency(): number {
	return facts().hardwareConcurrency || 1;
}

/** The platform's user agent string. */
export function userAgent(): string {
	return facts().userAgent;
}

/** The device memory in GB when the platform reports it. */
export function deviceMemory(): number | undefined {
	return facts().deviceMemory;
}

/** The shorter side of the screen in CSS pixels, or 0 when the platform reports none. */
export function screenMinEdge(): number {
	const current = facts();
	if (current.screenWidth === 0 && current.screenHeight === 0) return 0;
	return Math.min(current.screenWidth, current.screenHeight);
}

/** A media query list evaluated from the platform's device facts. */
export function mediaQuery(query: string): HostMediaQueryListLike {
	const matches = evaluateMediaQuery(query, facts());
	return {
		matches,
		media: String(query),
		onchange: null,
		addEventListener() {},
		removeEventListener() {},
		addListener() {},
		removeListener() {},
	};
}

/** The native host has no service worker controller. */
export function serviceWorkerControlled(): boolean {
	return false;
}
