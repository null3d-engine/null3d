import { afterEach, describe, expect, test } from 'bun:test';
import type { HostLifecycleEvent, NativeHostHooks } from '../types.ts';
import { createNativeLifecycleService } from './lifecycle.native.ts';
import { createWebLifecycleService } from './lifecycle.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;
const PREVIOUS_DOCUMENT = Object.getOwnPropertyDescriptor(GLOBALS, 'document');
const PREVIOUS_WINDOW = Object.getOwnPropertyDescriptor(GLOBALS, 'window');

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
	if (PREVIOUS_DOCUMENT === undefined) Reflect.deleteProperty(GLOBALS, 'document');
	else Object.defineProperty(GLOBALS, 'document', PREVIOUS_DOCUMENT);
	if (PREVIOUS_WINDOW === undefined) Reflect.deleteProperty(GLOBALS, 'window');
	else Object.defineProperty(GLOBALS, 'window', PREVIOUS_WINDOW);
});

describe('web lifecycle service', () => {
	test('reports visibility from document and emits only changes', () => {
		let listener: (() => void) | undefined;
		const doc = {
			hidden: false,
			visibilityState: 'visible',
			addEventListener(type: string, callback: () => void) {
				if (type === 'visibilitychange') listener = callback;
			},
			removeEventListener() {},
		};
		Object.defineProperty(GLOBALS, 'document', {
			value: doc,
			writable: true,
			configurable: true,
		});
		const lifecycle = createWebLifecycleService();
		expect(lifecycle.hidden()).toBe(false);
		const seen: boolean[] = [];
		const off = lifecycle.onVisibility((hidden) => seen.push(hidden));
		doc.hidden = true;
		doc.visibilityState = 'hidden';
		listener?.();
		expect(seen).toEqual([true]);
		listener?.();
		expect(seen).toEqual([true]);
		doc.hidden = false;
		doc.visibilityState = 'visible';
		listener?.();
		expect(seen).toEqual([true, false]);
		off();
		doc.hidden = true;
		doc.visibilityState = 'hidden';
		listener?.();
		expect(seen).toEqual([true, false]);
		expect(lifecycle.hidden()).toBe(true);
		lifecycle.onMemoryWarning(() => {})();
		lifecycle.onSurfaceLost(() => {})();
		lifecycle.onSurfaceRestored(() => {})();
	});
});

describe('native lifecycle service', () => {
	test('maps hook events and reports defaults without hooks', () => {
		const emits: ((event: HostLifecycleEvent) => void)[] = [];
		let hidden = false;
		const hooks: NativeHostHooks = {
			lifecycle: {
				hidden: () => hidden,
				observe(handler: (event: HostLifecycleEvent) => void) {
					emits.push(handler);
					return () => {
						const index = emits.indexOf(handler);
						if (index >= 0) emits.splice(index, 1);
					};
				},
			},
		} as unknown as NativeHostHooks;
		GLOBALS.__null3dHost = hooks;
		const lifecycle = createNativeLifecycleService();
		expect(lifecycle.hidden()).toBe(false);
		hidden = true;
		expect(lifecycle.hidden()).toBe(true);
		const visibility: boolean[] = [];
		let warnings = 0;
		let lost = 0;
		let restored = 0;
		const offVisibility = lifecycle.onVisibility((value) => visibility.push(value));
		lifecycle.onMemoryWarning(() => warnings++);
		lifecycle.onSurfaceLost(() => lost++);
		const offRestored = lifecycle.onSurfaceRestored(() => restored++);
		const emit = (event: HostLifecycleEvent) => {
			for (const handler of [...emits]) handler(event);
		};
		emit('hidden');
		emit('shown');
		emit('memory-warning');
		emit('surface-lost');
		emit('surface-restored');
		expect(visibility).toEqual([true, false]);
		expect(warnings).toBe(1);
		expect(lost).toBe(1);
		expect(restored).toBe(1);
		offVisibility();
		offRestored();
	});

	test('defaults to visible with no events when the hook group is absent', () => {
		GLOBALS.__null3dHost = {} as unknown as NativeHostHooks;
		const lifecycle = createNativeLifecycleService();
		expect(lifecycle.hidden()).toBe(false);
		const seen: boolean[] = [];
		const off = lifecycle.onVisibility((hidden) => seen.push(hidden));
		off();
		expect(seen).toEqual([]);
	});
});

describe('web lifecycle page and focus events', () => {
	test('maps pagehide/pageshow and window blur/focus into hidden changes', () => {
		const docListeners = new Map<string, Set<() => void>>();
		const winListeners = new Map<string, Set<() => void>>();
		const doc = {
			hidden: false,
			visibilityState: 'visible',
			addEventListener(type: string, listener: () => void) {
				let set = docListeners.get(type);
				if (set === undefined) {
					set = new Set();
					docListeners.set(type, set);
				}
				set.add(listener);
			},
			removeEventListener(type: string, listener: () => void) {
				docListeners.get(type)?.delete(listener);
			},
		};
		const win = {
			addEventListener(type: string, listener: () => void) {
				let set = winListeners.get(type);
				if (set === undefined) {
					set = new Set();
					winListeners.set(type, set);
				}
				set.add(listener);
			},
			removeEventListener(type: string, listener: () => void) {
				winListeners.get(type)?.delete(listener);
			},
		};
		Object.defineProperty(GLOBALS, 'document', { value: doc, writable: true, configurable: true });
		Object.defineProperty(GLOBALS, 'window', { value: win, writable: true, configurable: true });
		const emit = (target: Map<string, Set<() => void>>, type: string): void => {
			for (const listener of [...(target.get(type) ?? [])]) listener();
		};
		const lifecycle = createWebLifecycleService();
		const seen: boolean[] = [];
		const off = lifecycle.onVisibility((hidden) => seen.push(hidden));
		expect(lifecycle.hidden()).toBe(false);
		emit(winListeners, 'blur');
		expect(lifecycle.hidden()).toBe(true);
		emit(winListeners, 'focus');
		expect(lifecycle.hidden()).toBe(false);
		emit(winListeners, 'pagehide');
		expect(lifecycle.hidden()).toBe(true);
		emit(winListeners, 'pageshow');
		expect(lifecycle.hidden()).toBe(false);
		doc.hidden = true;
		doc.visibilityState = 'hidden';
		emit(docListeners, 'visibilitychange');
		expect(lifecycle.hidden()).toBe(true);
		emit(winListeners, 'blur');
		expect(lifecycle.hidden()).toBe(true);
		doc.hidden = false;
		doc.visibilityState = 'visible';
		emit(docListeners, 'visibilitychange');
		expect(lifecycle.hidden()).toBe(true);
		emit(winListeners, 'focus');
		expect(lifecycle.hidden()).toBe(false);
		expect(seen).toEqual([true, false, true, false, true, false]);
		off();
	});
});

describe('web lifecycle state lifetime', () => {
	test('reports focus and hidden state before subscribing and across resubscribes', () => {
		const docListeners = new Map<string, Set<() => void>>();
		const winListeners = new Map<string, Set<() => void>>();
		const focusedNow = false;
		const doc = {
			hidden: false,
			visibilityState: 'visible',
			hasFocus: () => focusedNow,
			addEventListener(type: string, listener: () => void) {
				let set = docListeners.get(type);
				if (set === undefined) {
					set = new Set();
					docListeners.set(type, set);
				}
				set.add(listener);
			},
			removeEventListener() {},
		};
		const win = {
			addEventListener(type: string, listener: () => void) {
				let set = winListeners.get(type);
				if (set === undefined) {
					set = new Set();
					winListeners.set(type, set);
				}
				set.add(listener);
			},
			removeEventListener() {},
		};
		Object.defineProperty(GLOBALS, 'document', { value: doc, writable: true, configurable: true });
		Object.defineProperty(GLOBALS, 'window', { value: win, writable: true, configurable: true });
		const emit = (target: Map<string, Set<() => void>>, type: string): void => {
			for (const listener of [...(target.get(type) ?? [])]) listener();
		};
		const lifecycle = createWebLifecycleService();
		expect(lifecycle.hidden()).toBe(true);
		emit(winListeners, 'focus');
		expect(lifecycle.hidden()).toBe(false);
		emit(winListeners, 'blur');
		expect(lifecycle.hidden()).toBe(true);
		emit(winListeners, 'focus');
		const seen: boolean[] = [];
		const off = lifecycle.onVisibility((hidden) => seen.push(hidden));
		emit(winListeners, 'blur');
		expect(seen).toEqual([true]);
		off();
		emit(winListeners, 'pagehide');
		emit(winListeners, 'pageshow');
		expect(lifecycle.hidden()).toBe(true);
		emit(winListeners, 'focus');
		expect(lifecycle.hidden()).toBe(false);
		const seenAgain: boolean[] = [];
		const offAgain = lifecycle.onVisibility((hidden) => seenAgain.push(hidden));
		emit(docListeners, 'visibilitychange');
		expect(seenAgain).toEqual([]);
		doc.hidden = true;
		doc.visibilityState = 'hidden';
		emit(docListeners, 'visibilitychange');
		expect(seenAgain).toEqual([true]);
		offAgain();
	});
});
