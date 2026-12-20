// A stand-in for the page's document in tests of what the engine does while the page is hidden.

/** Runs `body` with a document that `show` hides and shows, and takes the document away again. */
export async function withVisibility(
	body: (show: (visible: boolean) => void) => void | Promise<void>,
): Promise<void> {
	const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
	const before = Object.getOwnPropertyDescriptor(globalThis, 'document');
	Object.defineProperty(globalThis, 'document', { configurable: true, value: page });
	try {
		await body((visible) => {
			page.visibilityState = visible ? 'visible' : 'hidden';
			page.dispatchEvent(new Event('visibilitychange'));
		});
	} finally {
		if (before) Object.defineProperty(globalThis, 'document', before);
		else Reflect.deleteProperty(globalThis, 'document');
	}
}
