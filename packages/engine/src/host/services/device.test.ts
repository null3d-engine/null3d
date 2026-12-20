import { afterEach, describe, expect, test } from 'bun:test';
import { deviceKind } from '../../quality/chooser.ts';
import type { NativeHostHooks } from '../types.ts';
import {
	crossOriginIsolated as nativeCrossOriginIsolated,
	deviceMemory as nativeDeviceMemory,
	devicePixelRatio as nativeDevicePixelRatio,
	hardwareConcurrency as nativeHardwareConcurrency,
	mediaQuery as nativeMediaQuery,
	screenMinEdge as nativeScreenMinEdge,
	serviceWorkerControlled as nativeServiceWorkerControlled,
	userAgent as nativeUserAgent,
} from './device.native.ts';
import {
	crossOriginIsolated,
	deviceMemory,
	devicePixelRatio,
	hardwareConcurrency,
	mediaQuery,
	screenMinEdge,
	serviceWorkerControlled,
	userAgent,
} from './device.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;
const SAVED = new Map<string, PropertyDescriptor | undefined>();
const NAMES = [
	'crossOriginIsolated',
	'devicePixelRatio',
	'navigator',
	'screen',
	'matchMedia',
] as const;

afterEach(() => {
	for (const name of NAMES) {
		const previous = SAVED.get(name);
		if (previous === undefined) Reflect.deleteProperty(GLOBALS, name);
		else Object.defineProperty(GLOBALS, name, previous);
	}
	SAVED.clear();
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
});

function define(name: (typeof NAMES)[number], value: unknown): void {
	if (!SAVED.has(name)) SAVED.set(name, Object.getOwnPropertyDescriptor(GLOBALS, name));
	Object.defineProperty(GLOBALS, name, { value, writable: true, configurable: true });
}

describe('the device facts host service', () => {
	test('reads the browser values on the web side', () => {
		define('crossOriginIsolated', true);
		define('devicePixelRatio', 2);
		define('navigator', {
			userAgent: 'TestBrowser/1',
			hardwareConcurrency: 8,
			deviceMemory: 4,
			serviceWorker: { controller: {} },
		});
		define('screen', { width: 390, height: 844 });
		define('matchMedia', (query: string) => ({ matches: query.includes('coarse') }));
		expect(crossOriginIsolated()).toBe(true);
		expect(devicePixelRatio()).toBe(2);
		expect(hardwareConcurrency()).toBe(8);
		expect(userAgent()).toBe('TestBrowser/1');
		expect(deviceMemory()).toBe(4);
		expect(screenMinEdge()).toBe(390);
		expect(mediaQuery('(pointer: coarse)').matches).toBe(true);
		define('matchMedia', undefined);
		expect(mediaQuery('(pointer: coarse)').matches).toBe(false);
		expect(serviceWorkerControlled()).toBe(true);
		define('navigator', {});
		expect(serviceWorkerControlled()).toBe(false);
	});

	test('reads native device facts and evaluates media queries', () => {
		GLOBALS.__null3dHost = {
			deviceFacts: () => ({
				userAgent: 'Null3DAndroid/1',
				hardwareConcurrency: 6,
				deviceMemory: 8,
				devicePixelRatio: 2.5,
				screenWidth: 412,
				screenHeight: 915,
				locationHref: 'https://appassets.androidplatform.net/',
				crossOriginIsolated: true,
				pointerCoarse: true,
				prefersReducedMotion: true,
				colorScheme: 'dark',
			}),
		} as unknown as NativeHostHooks;
		expect(nativeCrossOriginIsolated()).toBe(true);
		expect(nativeDevicePixelRatio()).toBe(2.5);
		expect(nativeHardwareConcurrency()).toBe(6);
		expect(nativeUserAgent()).toBe('Null3DAndroid/1');
		expect(nativeDeviceMemory()).toBe(8);
		expect(nativeScreenMinEdge()).toBe(412);
		expect(nativeMediaQuery('(pointer: coarse)').matches).toBe(true);
		expect(nativeServiceWorkerControlled()).toBe(false);
		expect(nativeMediaQuery('(prefers-reduced-motion: reduce)').matches).toBe(true);
		const list = nativeMediaQuery('(prefers-reduced-motion: reduce)');
		expect(list.media).toBe('(prefers-reduced-motion: reduce)');
		expect(() => list.addEventListener('change', () => {})).not.toThrow();
	});

	// The screens are those that Chrome gives on the same devices, and that the Android host gives too.
	test.each([
		['Vivo Y22', 384, 860, 'phone'],
		['Pixel 9', 412, 924, 'phone'],
		['Galaxy S24', 360, 780, 'phone'],
		['Galaxy Z Fold5, closed', 345, 883, 'phone'],
		['Galaxy Z Fold5, open', 691, 829, 'tablet'],
		['Galaxy Tab A9 Plus', 800, 1280, 'tablet'],
	] as const)(
		'takes a %s for the same kind of device as in Chrome',
		(_name, width, height, kind) => {
			const hints = (minEdge: number, coarsePointer: boolean) =>
				deviceKind({ coarsePointer, screenMinEdge: minEdge, deviceMemoryGB: null });
			for (const [screenWidth, screenHeight] of [
				[width, height],
				[height, width],
			]) {
				GLOBALS.__null3dHost = {
					deviceFacts: () => ({ screenWidth, screenHeight, pointerCoarse: true }),
				} as unknown as NativeHostHooks;
				define('screen', { width: screenWidth, height: screenHeight });
				const native = hints(nativeScreenMinEdge(), nativeMediaQuery('(pointer: coarse)').matches);
				expect(native).toBe(kind);
				expect(native).toBe(hints(screenMinEdge(), true));
			}
		},
	);

	test('uses the current view pixel ratio on the native side and falls back to device facts', () => {
		const facts = {
			userAgent: 'Null3DAndroid/1',
			hardwareConcurrency: 6,
			devicePixelRatio: 2.5,
			screenWidth: 412,
			screenHeight: 915,
			locationHref: 'https://appassets.androidplatform.net/',
			crossOriginIsolated: true,
		};
		GLOBALS.__null3dHost = {
			deviceFacts: () => facts,
			view: { info: () => ({ pixelRatio: 3.25 }) },
		} as unknown as NativeHostHooks;
		expect(nativeDevicePixelRatio()).toBe(3.25);
		GLOBALS.__null3dHost = {
			deviceFacts: () => facts,
			view: {
				info: () => {
					throw new Error('view unavailable');
				},
			},
		} as unknown as NativeHostHooks;
		expect(nativeDevicePixelRatio()).toBe(2.5);
	});
});
