// The page DOM host service. Page event listeners, document visibility, element creation, computed
// style, observers and file reads reach the browser's DOM at call time; the native page bootstrap
// installs the page globals that these helpers use.

interface DomGlobals {
	readonly document?: Document;
	readonly getComputedStyle?: (element: Element) => {
		readonly width: string;
		readonly height: string;
	};
	readonly ResizeObserver?: new (
		callback: (entries: readonly ResizeObserverEntry[]) => void,
	) => ResizeObserverLike;
	readonly MutationObserver?: new (callback: () => void) => MutationObserverLike;
	readonly FileReader?: new () => FileReader;
	readonly CustomEvent?: new (type: string, init?: CustomEventInit) => Event;
	addEventListener?(type: string, listener: (event: Event) => void): void;
	removeEventListener?(type: string, listener: (event: Event) => void): void;
	dispatchEvent?(event: Event): boolean;
}

interface ResizeObserverLike {
	observe(target: Element, options?: unknown): void;
	disconnect(): void;
}

interface MutationObserverLike {
	observe(target: Node, options?: MutationObserverInit): void;
	disconnect(): void;
}

function globals(): DomGlobals {
	return globalThis as unknown as DomGlobals;
}

/** True when this context has a document, as a page does and a worker does not. */
export function hasDocument(): boolean {
	return typeof globals().document !== 'undefined';
}

/** True when the document reports itself hidden. */
export function documentHidden(): boolean {
	return globals().document?.hidden === true;
}

/** True when the document's visibility state is hidden. */
export function documentVisibilityHidden(): boolean {
	return globals().document?.visibilityState === 'hidden';
}

/** The document's body element, or undefined where this context has no document. */
export function documentBody(): HTMLElement | undefined {
	return globals().document?.body ?? undefined;
}

/** Calls `listener` when the document's visibility changes, and returns the unsubscribe call. */
export function observeDocumentVisibility(listener: () => void): () => void {
	const doc = globals().document;
	if (typeof doc?.addEventListener !== 'function') return () => {};
	doc.addEventListener('visibilitychange', listener);
	return () => doc.removeEventListener?.('visibilitychange', listener);
}

/** Adds a listener on the page global object, and returns false where it has no event methods. */
export function addPageListener(type: string, listener: (event: Event) => void): boolean {
	const scope = globals();
	if (typeof scope.addEventListener !== 'function') return false;
	scope.addEventListener(type, listener);
	return true;
}

/** Removes a listener from the page global object. */
export function removePageListener(type: string, listener: (event: Event) => void): void {
	globals().removeEventListener?.(type, listener);
}

/** Dispatches a custom event with `detail` on the page global object. */
export function dispatchPageEvent(type: string, detail: unknown): void {
	const scope = globals();
	if (typeof scope.dispatchEvent !== 'function') return;
	const EventClass = scope.CustomEvent;
	if (typeof EventClass !== 'function') throw new Error('null3D: this context has no CustomEvent.');
	scope.dispatchEvent(new EventClass(type, { detail }));
}

/** Makes an element with `tag`. */
export function createElement(tag: string): HTMLElement {
	const doc = globals().document;
	if (typeof doc?.createElement !== 'function')
		throw new Error('null3D: this context has no document.');
	return doc.createElement(tag);
}

/** The computed style of `element`. */
export function computedStyle(element: Element): {
	readonly width: string;
	readonly height: string;
} {
	const scope = globals();
	if (typeof scope.getComputedStyle !== 'function')
		throw new Error('null3D: this context has no getComputedStyle.');
	return scope.getComputedStyle(element);
}

/** Makes a resize observer over `callback`. */
export function createResizeObserver(
	callback: (entries: readonly ResizeObserverEntry[]) => void,
): ResizeObserverLike {
	const Observer = globals().ResizeObserver;
	if (typeof Observer !== 'function')
		throw new Error('null3D: this context has no ResizeObserver.');
	return new Observer(callback);
}

/** Watches the document for child changes, or undefined where the context has no MutationObserver. */
export function observeMutations(callback: () => void): (() => void) | undefined {
	const Observer = globals().MutationObserver;
	const doc = globals().document;
	if (typeof Observer !== 'function' || doc === undefined) return undefined;
	const observer = new Observer(callback);
	observer.observe(doc as unknown as Node, { childList: true, subtree: true });
	return () => observer.disconnect();
}

/** Reads `blob` as a data URL. */
export function readBlobDataUrl(blob: Blob): Promise<string> {
	const Reader = globals().FileReader;
	if (typeof Reader !== 'function')
		return Promise.reject(new Error('null3D: this context has no FileReader.'));
	return new Promise((resolve, reject) => {
		const reader = new Reader();
		reader.onload = () => resolve(reader.result as string);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}
