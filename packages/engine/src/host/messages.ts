// Worker and message shims for the native host: a main-thread Worker over the host's
// startWorker/postToWorker/terminateWorker hooks, and in-thread MessageChannel and BroadcastChannel
// implementations. Messages between threads go through the host, which copies or transfers them.

import { cloneValue } from './helpers.ts';
import type {
	HostBroadcastChannelLike,
	HostErrorEventLike,
	HostMessageChannelLike,
	HostMessageEventLike,
	HostMessagePortLike,
	HostTransferable,
	HostWorkerLike,
	NativeHostHooks,
} from './types.ts';

/** What the local message shims need from the host that runs them. */
export interface MessageRuntime {
	clone<T>(value: T, transfer?: HostTransferable[]): T;
	schedule(callback: () => void): void;
}

function errorClone(): Error {
	const error = new Error('The value could not be cloned.');
	error.name = 'DataCloneError';
	return error;
}

function messageEvent(data: unknown): HostMessageEventLike {
	return { data };
}

function errorEvent(message: string): HostErrorEventLike {
	return {
		message,
		error: new Error(message),
		preventDefault() {},
	};
}

/** A Worker over the native host's worker hooks. */
export class NativeWorker implements HostWorkerLike {
	private readonly messageListeners = new Set<(event: HostMessageEventLike) => void>();
	private readonly errorListeners = new Set<(event: HostErrorEventLike) => void>();
	private readonly pendingMessages: unknown[] = [];
	private readonly pendingErrors: string[] = [];
	private messageHandler: ((event: HostMessageEventLike) => void) | null = null;
	private errorHandler: ((event: HostErrorEventLike) => void) | null = null;
	onmessageerror: ((event: HostMessageEventLike) => void) | null = null;
	private readonly id: number;
	private terminated = false;

	constructor(
		key: string,
		private readonly hooks: NativeHostHooks,
	) {
		if (
			typeof hooks.startWorker !== 'function' ||
			typeof hooks.postToWorker !== 'function' ||
			typeof hooks.terminateWorker !== 'function'
		)
			throw new Error('null3D: the native host cannot start workers in this context.');
		this.id = hooks.startWorker(
			key,
			(data) => this.receive(data),
			(message) => this.fail(message),
		);
	}

	get onmessage(): ((event: HostMessageEventLike) => void) | null {
		return this.messageHandler;
	}

	set onmessage(handler: ((event: HostMessageEventLike) => void) | null) {
		this.messageHandler = handler;
		if (handler !== null) this.flushMessages();
	}

	get onerror(): ((event: HostErrorEventLike) => void) | null {
		return this.errorHandler;
	}

	set onerror(handler: ((event: HostErrorEventLike) => void) | null) {
		this.errorHandler = handler;
		if (handler !== null) this.flushErrors();
	}

	private hasMessageHandler(): boolean {
		return this.messageHandler !== null || this.messageListeners.size > 0;
	}

	private hasErrorHandler(): boolean {
		return this.errorHandler !== null || this.errorListeners.size > 0;
	}

	private receive(data: unknown): void {
		if (this.terminated) return;
		if (!this.hasMessageHandler()) {
			this.pendingMessages.push(data);
			return;
		}
		this.dispatchMessage(data);
	}

	private fail(message: string): void {
		if (this.terminated) return;
		const text = typeof message === 'string' ? message : String(message);
		if (!this.hasErrorHandler()) {
			this.pendingErrors.push(text);
			return;
		}
		this.dispatchError(text);
	}

	private flushMessages(): void {
		if (!this.hasMessageHandler()) return;
		for (const data of this.pendingMessages.splice(0)) this.dispatchMessage(data);
	}

	private flushErrors(): void {
		if (!this.hasErrorHandler()) return;
		for (const message of this.pendingErrors.splice(0)) this.dispatchError(message);
	}

	private dispatchMessage(data: unknown): void {
		const event = messageEvent(data);
		this.messageHandler?.(event);
		for (const listener of [...this.messageListeners]) listener(event);
	}

	private dispatchError(message: string): void {
		const event = errorEvent(message);
		this.errorHandler?.(event);
		for (const listener of [...this.errorListeners]) listener(event);
	}

	postMessage(message: unknown, transfer?: HostTransferable[]): void {
		if (this.terminated) return;
		if (transfer === undefined) this.hooks.postToWorker?.(this.id, message);
		else this.hooks.postToWorker?.(this.id, message, transfer);
	}

	terminate(): void {
		if (this.terminated) return;
		this.terminated = true;
		this.pendingMessages.length = 0;
		this.pendingErrors.length = 0;
		this.hooks.terminateWorker?.(this.id);
	}

	addEventListener(
		type: string,
		listener: (event: HostMessageEventLike | HostErrorEventLike) => void,
	): void {
		if (type === 'message') {
			this.messageListeners.add(listener as (event: HostMessageEventLike) => void);
			this.flushMessages();
		} else if (type === 'error') {
			this.errorListeners.add(listener as (event: HostErrorEventLike) => void);
			this.flushErrors();
		}
	}

	removeEventListener(
		type: string,
		listener: (event: HostMessageEventLike | HostErrorEventLike) => void,
	): void {
		if (type === 'message')
			this.messageListeners.delete(listener as (event: HostMessageEventLike) => void);
		else if (type === 'error')
			this.errorListeners.delete(listener as (event: HostErrorEventLike) => void);
	}
}

/** One end of an in-thread message channel. */
export class LocalMessagePort implements HostMessagePortLike {
	private readonly listeners = new Set<(event: HostMessageEventLike) => void>();
	private readonly queue: unknown[] = [];
	private other: LocalMessagePort | undefined;
	private handler: ((event: HostMessageEventLike) => void) | null = null;
	onmessageerror: ((event: HostMessageEventLike) => void) | null = null;
	private open = true;

	constructor(private readonly runtime: MessageRuntime) {}

	link(other: LocalMessagePort): void {
		this.other = other;
	}

	get onmessage(): ((event: HostMessageEventLike) => void) | null {
		return this.handler;
	}

	set onmessage(handler: ((event: HostMessageEventLike) => void) | null) {
		this.handler = handler;
		if (handler !== null) this.flush();
	}

	private flush(): void {
		if (this.queue.length === 0) return;
		if (this.handler === null && this.listeners.size === 0) return;
		const queued = this.queue.splice(0);
		for (const data of queued) this.dispatch(data);
	}

	private dispatch(data: unknown): void {
		if (!this.open) return;
		const event = messageEvent(data);
		this.handler?.(event);
		for (const listener of [...this.listeners]) listener(event);
	}

	postMessage(message: unknown, transfer?: HostTransferable[]): void {
		if (!this.open || this.other === undefined) return;
		const copy = this.runtime.clone(message, transfer);
		const destination = this.other;
		this.runtime.schedule(() => destination.deliver(copy));
	}

	private deliver(data: unknown): void {
		if (!this.open) return;
		if (this.handler === null && this.listeners.size === 0) {
			this.queue.push(data);
			return;
		}
		this.dispatch(data);
	}

	start(): void {
		this.flush();
	}

	close(): void {
		this.open = false;
		this.queue.length = 0;
	}

	addEventListener(type: string, listener: (event: HostMessageEventLike) => void): void {
		if (type !== 'message') return;
		this.listeners.add(listener);
		this.flush();
	}

	removeEventListener(type: string, listener: (event: HostMessageEventLike) => void): void {
		if (type !== 'message') return;
		this.listeners.delete(listener);
	}
}

/** Creates a linked pair of in-thread message ports. */
export function createLocalMessageChannel(runtime: MessageRuntime): HostMessageChannelLike {
	const port1 = new LocalMessagePort(runtime);
	const port2 = new LocalMessagePort(runtime);
	port1.link(port2);
	port2.link(port1);
	return { port1, port2 };
}

const BROADCAST_REGISTRY = Symbol.for('null3d.host.broadcastChannels');

type ChannelRegistry = Map<string, Set<LocalBroadcastChannel>>;

function channelRegistry(): ChannelRegistry {
	const global = globalThis as unknown as Record<symbol, ChannelRegistry | undefined>;
	let registry = global[BROADCAST_REGISTRY];
	if (registry === undefined) {
		registry = new Map();
		global[BROADCAST_REGISTRY] = registry;
	}
	return registry;
}

/** A BroadcastChannel among the channels of the current JavaScript context. */
export class LocalBroadcastChannel implements HostBroadcastChannelLike {
	readonly name: string;
	onmessage: ((event: HostMessageEventLike) => void) | null = null;
	onmessageerror: ((event: HostMessageEventLike) => void) | null = null;
	private readonly listeners = new Set<(event: HostMessageEventLike) => void>();
	private closed = false;
	private readonly runtime: MessageRuntime;

	constructor(name: string, runtime: MessageRuntime) {
		this.name = String(name);
		this.runtime = runtime;
		const registry = channelRegistry();
		let channels = registry.get(this.name);
		if (channels === undefined) {
			channels = new Set();
			registry.set(this.name, channels);
		}
		channels.add(this);
	}

	postMessage(message: unknown): void {
		if (this.closed) {
			// A closed channel still clones its message in a browser, but delivers to nobody.
			this.runtime.clone(message);
			return;
		}
		const channels = channelRegistry().get(this.name);
		if (channels === undefined) {
			this.runtime.clone(message);
			return;
		}
		const targets = [...channels].filter((channel) => channel !== this && !channel.closed);
		if (targets.length === 0) {
			this.runtime.clone(message);
			return;
		}
		for (const channel of targets) {
			const copy = this.runtime.clone(message);
			this.runtime.schedule(() => channel.deliver(copy));
		}
	}

	private deliver(data: unknown): void {
		if (this.closed) return;
		const event = messageEvent(data);
		this.onmessage?.(event);
		for (const listener of [...this.listeners]) listener(event);
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		const registry = channelRegistry();
		const channels = registry.get(this.name);
		if (channels === undefined) return;
		channels.delete(this);
		if (channels.size === 0) registry.delete(this.name);
	}

	addEventListener(type: string, listener: (event: HostMessageEventLike) => void): void {
		if (type !== 'message') return;
		this.listeners.add(listener);
	}

	removeEventListener(type: string, listener: (event: HostMessageEventLike) => void): void {
		if (type !== 'message') return;
		this.listeners.delete(listener);
	}
}

/** Clones `value` for an in-thread message with the ArrayBuffers that it transfers. */
export function cloneForMessage<T>(value: T, transfer?: HostTransferable[]): T {
	const buffers: ArrayBuffer[] = [];
	if (transfer !== undefined) {
		for (const item of transfer) {
			if (item instanceof ArrayBuffer) buffers.push(item);
			else throw errorClone();
		}
	}
	return buffers.length === 0 ? cloneValue(value) : cloneValue(value, { transfer: buffers });
}
