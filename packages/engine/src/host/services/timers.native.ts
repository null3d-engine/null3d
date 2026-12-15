// The clock, timer and microtask host service, native side. Calls go to the hooks that the
// JavaScriptCore host installs, so native builds never use browser time or timer globals.

import { requireNativeHostHooks } from '../native-hooks.ts';

export function now(): number {
	return requireNativeHostHooks().now();
}

let origin: number | undefined;

export function timeOrigin(): number {
	if (origin === undefined) origin = Date.now() - requireNativeHostHooks().now();
	return origin;
}

export function setTimeout(
	callback: (...args: unknown[]) => void,
	timeout?: number,
	...args: unknown[]
): number {
	if (typeof callback !== 'function') throw new TypeError('setTimeout expects a function.');
	const delay = timeout === undefined ? 0 : Math.max(0, Number(timeout) || 0);
	return requireNativeHostHooks().setTimeout(() => callback(...args), delay);
}

export function clearTimeout(id?: number): void {
	if (typeof id === 'number') requireNativeHostHooks().clearTimeout(id);
}

export function setInterval(
	callback: (...args: unknown[]) => void,
	timeout?: number,
	...args: unknown[]
): number {
	if (typeof callback !== 'function') throw new TypeError('setInterval expects a function.');
	const delay = timeout === undefined ? 0 : Math.max(0, Number(timeout) || 0);
	return requireNativeHostHooks().setInterval(() => callback(...args), delay);
}

export function clearInterval(id?: number): void {
	if (typeof id === 'number') requireNativeHostHooks().clearInterval(id);
}

export function queueMicrotask(callback: () => void): void {
	if (typeof callback !== 'function') throw new TypeError('queueMicrotask expects a function.');
	requireNativeHostHooks().queueMicrotask(callback);
}
