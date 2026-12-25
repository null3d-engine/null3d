import { afterEach, describe, expect, test } from 'bun:test';
import {
	addPageListener,
	computedStyle,
	createElement,
	createResizeObserver,
	dispatchPageEvent,
	documentHidden,
	documentVisibilityHidden,
	hasDocument,
	observeDocumentVisibility,
	observeMutations,
	readBlobDataUrl,
	removePageListener,
} from './dom.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const NAMES = [
	'document',
	'getComputedStyle',
	'ResizeObserver',
	'MutationObserver',
	'FileReader',
	'addEventListener',
	'removeEventListener',
	'dispatchEvent',
	'CustomEvent',
] as const;
const SAVED = new Map<string, PropertyDescriptor | undefined>();

afterEach(() => {
	for (const name of NAMES) {
		const previous = SAVED.get(name);
		if (previous === undefined) Reflect.deleteProperty(GLOBALS, name);
		else Object.defineProperty(GLOBALS, name, previous);
	}
	SAVED.clear();
});

function define(name: (typeof NAMES)[number], value: unknown): void {
	if (!SAVED.has(name)) SAVED.set(name, Object.getOwnPropertyDescriptor(GLOBALS, name));
	Object.defineProperty(GLOBALS, name, { value, writable: true, configurable: true });
}

describe('the page DOM host service', () => {
	test('reads document state, visibility and page events from the current globals', () => {
		expect(hasDocument()).toBe(false);
		expect(documentHidden()).toBe(false);
		expect(documentVisibilityHidden()).toBe(false);
		const docListeners = new Map<string, Set<() => void>>();
		const doc = {
			hidden: true,
			visibilityState: 'hidden',
			addEventListener(type: string, listener: () => void) {
				const set = docListeners.get(type) ?? new Set();
				set.add(listener);
				docListeners.set(type, set);
			},
			removeEventListener(type: string, listener: () => void) {
				docListeners.get(type)?.delete(listener);
			},
		};
		define('document', doc);
		expect(hasDocument()).toBe(true);
		expect(documentHidden()).toBe(true);
		expect(documentVisibilityHidden()).toBe(true);
		let seen = 0;
		const stop = observeDocumentVisibility(() => seen++);
		for (const listener of docListeners.get('visibilitychange') ?? []) listener();
		expect(seen).toBe(1);
		stop();
		expect(docListeners.get('visibilitychange')?.size).toBe(0);

		const pageListeners = new Map<string, Set<(event: Event) => void>>();
		define('addEventListener', (type: string, listener: (event: Event) => void) => {
			const set = pageListeners.get(type) ?? new Set();
			set.add(listener);
			pageListeners.set(type, set);
		});
		define('removeEventListener', (type: string, listener: (event: Event) => void) => {
			pageListeners.get(type)?.delete(listener);
		});
		const dispatched: unknown[] = [];
		class FakeCustomEvent {
			constructor(
				readonly type: string,
				readonly init: { detail?: unknown },
			) {}
		}
		define('CustomEvent', FakeCustomEvent);
		define('dispatchEvent', (event: Event) => dispatched.push(event));
		const onPageHide = () => {};
		expect(addPageListener('pagehide', onPageHide)).toBe(true);
		dispatchPageEvent('null3d:test', { value: 2 });
		expect(dispatched).toEqual([new FakeCustomEvent('null3d:test', { detail: { value: 2 } })]);
		removePageListener('pagehide', onPageHide);
		expect(pageListeners.get('pagehide')?.size).toBe(0);
		define('addEventListener', undefined);
		expect(addPageListener('pagehide', onPageHide)).toBe(false);
	});

	test('creates elements, reads computed styles, observers and blob data URLs', async () => {
		const style = { width: '10px', height: '5px' };
		const element = { tag: 'div' };
		define('document', {
			createElement: (tag: string) => ({ ...element, tag }),
		});
		define('getComputedStyle', function (this: unknown, _node: unknown) {
			expect(this).toBe(globalThis);
			return style;
		});
		expect(createElement('div') as unknown).toEqual({ tag: 'div' });
		expect(computedStyle({} as Element)).toBe(style);

		let disconnected = false;
		let observed: unknown;
		class FakeResize {
			constructor(readonly callback: (entries: readonly ResizeObserverEntry[]) => void) {}
			observe(target: unknown, options?: unknown) {
				observed = [target, options];
			}
			disconnect() {
				disconnected = true;
			}
		}
		define('ResizeObserver', FakeResize);
		const observer = createResizeObserver(() => {});
		expect(observer).toBeInstanceOf(FakeResize);
		observer.observe({} as Element, { box: 'device-pixel-content-box' });
		expect(observed).toEqual([{}, { box: 'device-pixel-content-box' }]);
		observer.disconnect();
		expect(disconnected).toBe(true);

		let mutationsStopped = false;
		let mutationTarget: unknown;
		class FakeMutation {
			constructor(readonly callback: () => void) {}
			observe(target: unknown) {
				mutationTarget = target;
			}
			disconnect() {
				mutationsStopped = true;
			}
		}
		const doc = { kind: 'document' };
		define('document', doc);
		define('MutationObserver', FakeMutation);
		const stopMutations = observeMutations(() => {});
		expect(mutationTarget).toBe(doc);
		stopMutations?.();
		expect(mutationsStopped).toBe(true);

		class FakeFileReader {
			onload: (() => void) | undefined;
			onerror: (() => void) | undefined;
			result: string | undefined;
			error: unknown = null;
			readAsDataURL(_blob: Blob) {
				this.result = 'data:image/png;base64,AA==';
				this.onload?.();
			}
		}
		define('FileReader', FakeFileReader);
		expect(await readBlobDataUrl({} as Blob)).toBe('data:image/png;base64,AA==');
		define('FileReader', undefined);
		await expect(readBlobDataUrl({} as Blob)).rejects.toThrow(/FileReader/);
	});
});
