// The worker side of the native host: the self.onmessage and postMessage shims that engine worker
// code expects, plus the virtual MessagePort tunnel over postToMain and setWorkerMessageHandler.
// The bootstrap installs these on the worker's global object before a worker module runs.

import {
	cloneForMessage,
	createLocalMessageChannel,
	decodeTunnelMessage,
	type LocalMessagePort,
	type MessageRuntime,
	nameMessageClasses,
	postTunnelMessage,
	type TunnelConnection,
} from './messages.ts';
import { nativeHostHooks } from './native-hooks.ts';
import type {
	HostMessageChannelLike,
	HostMessageEventLike,
	HostMessagePortLike,
	HostTransferOptions,
	NativeHostHooks,
} from './types.ts';

/** The worker global properties that the native bootstrap installs. */
export class NativeWorkerScope {
	private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
	private readonly queue: unknown[] = [];
	private readonly ports = new Map<string, LocalMessagePort>();
	private readonly runtime: MessageRuntime;
	private readonly connection: TunnelConnection;
	private messageHandler: ((event: HostMessageEventLike) => void) | null = null;

	constructor(private readonly hooks: NativeHostHooks) {
		if (
			typeof hooks.postToMain !== 'function' ||
			typeof hooks.setWorkerMessageHandler !== 'function'
		)
			throw new Error('null3D: the native worker hooks are not available in this context.');
		this.runtime = {
			clone: (value, transfer) => cloneForMessage(value, transfer),
			schedule: (callback) => {
				if (typeof hooks.queueMicrotask === 'function') hooks.queueMicrotask(callback);
				else Promise.resolve().then(callback);
			},
		};
		this.connection = {
			post: (data, transfer) => {
				if (transfer.length === 0) this.hooks.postToMain?.(data);
				else this.hooks.postToMain?.(data, transfer);
			},
			register: (port) => {
				this.ports.set(port.id, port);
			},
			forget: (port) => {
				this.ports.delete(port.id);
			},
		};
		nameMessageClasses(this.hooks);
		this.hooks.setWorkerMessageHandler?.((data) => this.receive(data));
	}

	get onmessage(): ((event: HostMessageEventLike) => void) | null {
		return this.messageHandler;
	}

	set onmessage(handler: ((event: HostMessageEventLike) => void) | null) {
		this.messageHandler = handler;
		if (handler !== null) this.flush();
	}

	private hasMessageHandler(): boolean {
		const listeners = this.listeners.get('message');
		return this.messageHandler !== null || (listeners !== undefined && listeners.size > 0);
	}

	private receive(data: unknown): void {
		const decoded = decodeTunnelMessage(data, this.connection, this.runtime);
		if (decoded.kind === 'port') {
			this.ports.get(decoded.target)?.deliver(decoded.data);
			return;
		}
		if (!this.hasMessageHandler()) {
			this.queue.push(decoded.data);
			return;
		}
		this.dispatch(decoded.data);
	}

	private dispatch(data: unknown): void {
		const event = { data };
		this.messageHandler?.(event);
		for (const listener of [...(this.listeners.get('message') ?? [])]) listener(event);
	}

	private flush(): void {
		if (!this.hasMessageHandler()) return;
		for (const data of this.queue.splice(0)) this.dispatch(data);
	}

	/** Posts a message to the page through the worker hooks. */
	postMessage(message: unknown, transferOrOptions?: HostTransferOptions): void {
		postTunnelMessage(message, transferOrOptions, this.connection);
	}

	addEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void {
		if (typeof listener !== 'function')
			throw new TypeError('A worker listener must be a function.');
		const signal = (
			options as
				| {
						signal?: {
							readonly aborted?: boolean;
							addEventListener?(
								type: 'abort',
								listener: () => void,
								options?: { once?: boolean },
							): void;
						};
				  }
				| undefined
		)?.signal;
		if (signal?.aborted === true) return;
		let set = this.listeners.get(type);
		if (set === undefined) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(listener);
		if (signal?.addEventListener !== undefined)
			signal.addEventListener('abort', () => this.removeEventListener(type, listener), {
				once: true,
			});
		if (type === 'message') this.flush();
	}

	removeEventListener(type: string, listener: (event: unknown) => void): void {
		const set = this.listeners.get(type);
		if (set === undefined) return;
		set.delete(listener);
		if (set.size === 0) this.listeners.delete(type);
	}

	/** Installs self, postMessage, onmessage, listener methods and MessageChannel on `target`. */
	install(
		target: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
	): void {
		const define = (name: string, descriptor: PropertyDescriptor) => {
			Object.defineProperty(target, name, {
				configurable: true,
				enumerable: true,
				...descriptor,
			});
		};
		define('self', { writable: true, value: target });
		define('postMessage', {
			writable: true,
			value: (message: unknown, transfer?: HostTransferOptions) =>
				this.postMessage(message, transfer),
		});
		define('onmessage', {
			get: () => this.onmessage,
			set: (handler: ((event: HostMessageEventLike) => void) | null) => {
				this.onmessage = handler;
			},
		});
		define('onmessageerror', { writable: true, value: null });
		define('addEventListener', {
			writable: true,
			value: (type: string, listener: (event: unknown) => void, options?: unknown) =>
				this.addEventListener(type, listener, options),
		});
		define('removeEventListener', {
			writable: true,
			value: (type: string, listener: (event: unknown) => void) =>
				this.removeEventListener(type, listener),
		});
		const runtime = this.runtime;
		define('MessageChannel', {
			writable: true,
			value: class {
				readonly port1: HostMessagePortLike;
				readonly port2: HostMessagePortLike;
				constructor() {
					const channel: HostMessageChannelLike = createLocalMessageChannel(runtime);
					this.port1 = channel.port1;
					this.port2 = channel.port2;
				}
			},
		});
	}
}

/** Makes a worker scope bound to the given native worker hooks. */
export function createWorkerScope(hooks: NativeHostHooks): NativeWorkerScope {
	return new NativeWorkerScope(hooks);
}

/** Installs the worker scope on `target`, or on the worker global object. */
export function installWorkerScope(
	hooks: NativeHostHooks,
	target: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): NativeWorkerScope {
	const scope = new NativeWorkerScope(hooks);
	scope.install(target);
	return scope;
}

/** Installs the worker scope over the native host hooks installed on this worker context. */
export function installNativeWorkerScope(
	target: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): NativeWorkerScope {
	const hooks = nativeHostHooks();
	if (hooks === undefined)
		throw new Error('null3D: the native host hooks are not available in this worker.');
	return installWorkerScope(hooks, target);
}
