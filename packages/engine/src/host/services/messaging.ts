// The messaging host service. Message channels, broadcast channels, worker-scope messages and
// worker error events use the browser's messaging objects at call time, and the native host
// installs the same globals around its message bridge.

interface MessagingGlobals {
	readonly MessageChannel?: new () => MessageChannel;
	readonly BroadcastChannel?: new (name: string) => BroadcastChannel;
	readonly ErrorEvent?: new (type: string, init?: ErrorEventInit) => ErrorEvent;
	postMessage?(message: unknown, transfer?: unknown): void;
	readonly onmessage?: unknown;
}

function globals(): MessagingGlobals {
	return globalThis as unknown as MessagingGlobals;
}

/** Makes a message channel with its two ports. */
export function createMessageChannel(): MessageChannel {
	const Channel = globals().MessageChannel;
	if (typeof Channel !== 'function') throw new Error('null3D: this context has no MessageChannel.');
	return new Channel();
}

/** Opens a named broadcast channel, or undefined where the context has none. */
export function openBroadcastChannel(name: string): BroadcastChannel | undefined {
	const Channel = globals().BroadcastChannel;
	return typeof Channel === 'function' ? new Channel(name) : undefined;
}

/** Sets the worker scope's message handler, or clears it with null. */
export function setWorkerMessageHandler<T = unknown>(
	handler: ((event: MessageEvent<T>) => unknown) | null,
): void {
	(globalThis as unknown as { onmessage: unknown }).onmessage = handler;
}

/** Posts a message from a worker scope to its owner, moving `transfer` objects. */
export function workerPostMessage(
	message: unknown,
	transfer?: Transferable[] | { readonly transfer?: Transferable[] },
): void {
	const post = globals().postMessage;
	if (typeof post !== 'function') throw new Error('null3D: this context cannot post messages.');
	if (transfer === undefined) post(message);
	else post(message, transfer);
}

/** Makes the worker error event that carries an engine failure to the page. */
export function workerErrorEvent(message: string, error?: unknown): Event {
	const ErrorEventClass = globals().ErrorEvent;
	if (typeof ErrorEventClass !== 'function')
		throw new Error('null3D: this context has no ErrorEvent.');
	return new ErrorEventClass('error', { message, error });
}
