// Worker and message shims for the native host: a main-thread Worker over the host's
// startWorker/postToWorker/terminateWorker hooks, in-context MessageChannel and BroadcastChannel
// implementations, and the tunnel that moves virtual MessagePorts through postToWorker and
// postToMain. A port that a message transfers leaves this context and is rebuilt at the receiver.

import {
	cloneValue,
	copyError,
	HostBlob,
	HostImageBitmap,
	HostMoveOnly,
	isBoxed,
	neverCopied,
	setField,
} from './helpers.ts';
import type {
	HostBroadcastChannelLike,
	HostErrorEventLike,
	HostMessageChannelLike,
	HostMessageEventLike,
	HostMessagePortLike,
	HostTransferable,
	HostTransferOptions,
	HostWorkerLike,
	NativeHostHooks,
} from './types.ts';

/** What the local message shims need from the host that runs them. */
export interface MessageRuntime {
	clone<T>(value: T, transfer?: HostTransferable[]): T;
	schedule(callback: () => void): void;
}

/** The identity of one side of a transferred MessagePort pair. */
export interface TunnelPortMeta {
	readonly id: string;
	readonly peerId: string;
}

/** The metadata of one transferred ImageBitmap, with the buffer that carries its pixels. */
interface TunnelBitmapMeta {
	readonly id: string;
	readonly width: number;
	readonly height: number;
	readonly format: string;
	readonly byteOffset: number;
	readonly byteLength: number;
	readonly buffer: ArrayBuffer;
}

/** Where the tunnel sends its envelopes and registers the ports it receives. */
export interface TunnelConnection {
	post(data: unknown, transfer: HostTransferable[]): void;
	register(port: LocalMessagePort): void;
	/** Drops a port that was registered for a message that could not be sent. */
	forget(port: LocalMessagePort): void;
}

/** A message that came in through the tunnel, either for the worker global or for a port. */
export type DecodedTunnelMessage =
	| { readonly kind: 'message'; readonly data: unknown }
	| { readonly kind: 'port'; readonly target: string; readonly data: unknown };

const TUNNEL_MARKER = '__null3dHostTunnel';
const PORT_DESCRIPTOR = '__null3dHostPort';
const BITMAP_DESCRIPTOR = '__null3dHostBitmap';
const PORT_NONCE = Math.random().toString(36).slice(2, 10);
let nextPortId = 0;

function makePortId(): string {
	nextPortId += 1;
	return `${PORT_NONCE}:${nextPortId}`;
}

/** Reads a transfer list from either the array form or the `{ transfer }` options form. */
export function normalizeTransfer(options?: HostTransferOptions): HostTransferable[] {
	if (options === undefined) return [];
	if (Array.isArray(options)) return options;
	if (options !== null && typeof options === 'object') {
		const transfer = (options as { transfer?: unknown }).transfer;
		if (transfer === undefined) return [];
		if (Array.isArray(transfer)) return transfer as HostTransferable[];
	}
	throw new TypeError('A transfer list must be an array or an object with a transfer array.');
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

/**
 * The id in an object whose one field is the given marker. Reads the marker before it lists the keys,
 * because the keys of a byte array are one string for each byte.
 */
function descriptorId(value: unknown, marker: string): string | undefined {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
	const id = (value as Record<string, unknown>)[marker];
	if (typeof id !== 'string') return undefined;
	const keys = Object.keys(value);
	return keys.length === 1 && keys[0] === marker ? id : undefined;
}

function isTunnelEnvelope(value: unknown): value is {
	readonly [TUNNEL_MARKER]: 1;
	readonly kind: 'message' | 'port';
	readonly data: unknown;
	readonly ports?: readonly TunnelPortMeta[];
	readonly bitmaps?: readonly unknown[];
	readonly target?: unknown;
} {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
	const record = value as Record<string, unknown>;
	return record[TUNNEL_MARKER] === 1 && (record.kind === 'message' || record.kind === 'port');
}

const BITMAP_IDS = new WeakMap<HostImageBitmap, string>();
function bitmapIdOf(bitmap: HostImageBitmap): string {
	let id = BITMAP_IDS.get(bitmap);
	if (id === undefined) {
		id = makePortId();
		BITMAP_IDS.set(bitmap, id);
	}
	return id;
}
function bitmapIdsFor(bitmap: HostImageBitmap): string | undefined {
	return BITMAP_IDS.get(bitmap);
}

function replaceTransferReferences(
	value: unknown,
	portIds: ReadonlySet<string>,
	bitmapIds: ReadonlySet<string>,
	seen: Map<object, unknown>,
): unknown {
	if (value instanceof LocalMessagePort) {
		if (!portIds.has(value.id))
			throw new Error('A MessagePort in a message must be listed in its transfer list.');
		return { [PORT_DESCRIPTOR]: value.id };
	}
	if (value instanceof HostImageBitmap) {
		const id = bitmapIdsFor(value);
		// The copy of the message also copies a picture that is not transferred.
		return id !== undefined && bitmapIds.has(id) ? { [BITMAP_DESCRIPTOR]: id } : value;
	}
	if (value === null || typeof value !== 'object') return value;
	if (
		ArrayBuffer.isView(value) ||
		value instanceof ArrayBuffer ||
		value instanceof Date ||
		value instanceof RegExp ||
		value instanceof HostBlob ||
		isBoxed(value) ||
		neverCopied(value)
	)
		return value;
	if (seen.has(value)) return seen.get(value);
	if (Array.isArray(value)) {
		const out = new Array(value.length);
		seen.set(value, out);
		const source = value as unknown as Record<string, unknown>;
		for (const key of Object.keys(value))
			setField(out, key, replaceTransferReferences(source[key], portIds, bitmapIds, seen));
		return out;
	}
	if (value instanceof Map) {
		const out = new Map();
		seen.set(value, out);
		for (const [key, entry] of value)
			out.set(
				replaceTransferReferences(key, portIds, bitmapIds, seen),
				replaceTransferReferences(entry, portIds, bitmapIds, seen),
			);
		return out;
	}
	if (value instanceof Set) {
		const out = new Set();
		seen.set(value, out);
		for (const entry of value) out.add(replaceTransferReferences(entry, portIds, bitmapIds, seen));
		return out;
	}
	if (value instanceof Error) {
		if (!Object.hasOwn(value, 'cause')) return value;
		const out = copyError(value);
		seen.set(value, out);
		out.cause = replaceTransferReferences(value.cause, portIds, bitmapIds, seen);
		return out;
	}
	const out = {};
	seen.set(value, out);
	const source = value as Record<string, unknown>;
	let changed = false;
	for (const key of Object.keys(source)) {
		const held = source[key];
		const item = replaceTransferReferences(held, portIds, bitmapIds, seen);
		if (item !== held) changed = true;
		setField(out, key, item);
	}
	const proto = Object.getPrototypeOf(value);
	if (changed || proto === Object.prototype || proto === null) return out;
	// The copy knows more kinds of objects than this walk, so it gets each one that holds no port and
	// no picture.
	seen.set(value, value);
	return value;
}

function replaceIncomingPorts(
	value: unknown,
	ports: ReadonlyMap<string, LocalMessagePort>,
	bitmaps: ReadonlyMap<string, HostImageBitmap>,
	seen: Map<object, unknown>,
): unknown {
	const portId = descriptorId(value, PORT_DESCRIPTOR);
	if (portId !== undefined) {
		const port = ports.get(portId);
		if (port === undefined)
			throw new Error('A transferred MessagePort is missing from its message.');
		return port;
	}
	const bitmapId = descriptorId(value, BITMAP_DESCRIPTOR);
	if (bitmapId !== undefined) {
		const bitmap = bitmaps.get(bitmapId);
		if (bitmap === undefined)
			throw new Error('A transferred ImageBitmap is missing from its message.');
		return bitmap;
	}
	if (value === null || typeof value !== 'object') return value;
	if (
		ArrayBuffer.isView(value) ||
		value instanceof ArrayBuffer ||
		value instanceof Date ||
		value instanceof RegExp
	)
		return value;
	if (seen.has(value)) return seen.get(value);
	if (Array.isArray(value)) {
		seen.set(value, value);
		const record = value as unknown as Record<string, unknown>;
		for (const key of Object.keys(value))
			setField(value, key, replaceIncomingPorts(record[key], ports, bitmaps, seen));
		return value;
	}
	if (value instanceof Map) {
		const out = new Map();
		seen.set(value, out);
		for (const [key, entry] of value)
			out.set(
				replaceIncomingPorts(key, ports, bitmaps, seen),
				replaceIncomingPorts(entry, ports, bitmaps, seen),
			);
		return out;
	}
	if (value instanceof Set) {
		const out = new Set();
		seen.set(value, out);
		for (const entry of value) out.add(replaceIncomingPorts(entry, ports, bitmaps, seen));
		return out;
	}
	if (value instanceof Error) {
		seen.set(value, value);
		if (Object.hasOwn(value, 'cause'))
			value.cause = replaceIncomingPorts(value.cause, ports, bitmaps, seen);
		return value;
	}
	const proto = Object.getPrototypeOf(value);
	if (proto === Object.prototype || proto === null) {
		seen.set(value, value);
		const record = value as Record<string, unknown>;
		for (const key of Object.keys(record))
			setField(record, key, replaceIncomingPorts(record[key], ports, bitmaps, seen));
		return value;
	}
	return value;
}

interface EncodedPayload {
	readonly data: unknown;
	readonly transfer: HostTransferable[];
	readonly ports: TunnelPortMeta[];
	readonly bitmaps: TunnelBitmapMeta[];
	/** The ports and pictures of the transfer list, which move once the message is sent. */
	readonly localPorts: LocalMessagePort[];
	readonly localBitmaps: HostImageBitmap[];
}

/** Makes the form of a message that crosses the tunnel. It changes no port and no picture. */
function encodePayload(message: unknown, transfer: HostTransferable[]): EncodedPayload {
	const localPorts: LocalMessagePort[] = [];
	const localBitmaps: HostImageBitmap[] = [];
	const hookTransfer: HostTransferable[] = [];
	for (const item of transfer) {
		if (item instanceof LocalMessagePort) localPorts.push(item);
		else if (item instanceof HostImageBitmap) localBitmaps.push(item);
		else hookTransfer.push(item);
	}
	if (localPorts.length === 0 && localBitmaps.length === 0)
		return { data: message, transfer, ports: [], bitmaps: [], localPorts, localBitmaps };
	if (new Set(localPorts).size !== localPorts.length)
		throw new Error('A MessagePort may be transferred only once.');
	if (new Set(localBitmaps).size !== localBitmaps.length)
		throw new Error('An ImageBitmap may be transferred only once.');
	if (localBitmaps.some((bitmap) => bitmap.isClosed))
		throw new Error('A closed ImageBitmap cannot be transferred.');
	const ports = localPorts.map((port) => port.transferMeta());
	const portIds = new Set(ports.map((port) => port.id));
	if (ports.some((port) => portIds.has(port.peerId)))
		throw new Error('A message cannot transfer both ports of a channel.');
	const bitmapIds = new Set(localBitmaps.map(bitmapIdOf));
	const data = replaceTransferReferences(message, portIds, bitmapIds, new Map());
	const bitmaps: TunnelBitmapMeta[] = [];
	const addedBuffers = new Set<ArrayBuffer>(
		hookTransfer.filter((item): item is ArrayBuffer => item instanceof ArrayBuffer),
	);
	for (const bitmap of localBitmaps) {
		const view = bitmap.data;
		if (view === undefined) throw new Error('The ImageBitmap has no pixels.');
		let buffer: ArrayBuffer;
		let byteOffset = view.byteOffset;
		let byteLength = view.byteLength;
		if (view.buffer instanceof ArrayBuffer) buffer = view.buffer;
		else {
			const copy = new Uint8Array(view.byteLength);
			copy.set(view);
			buffer = copy.buffer;
			byteOffset = 0;
			byteLength = copy.byteLength;
		}
		if (!addedBuffers.has(buffer)) {
			hookTransfer.push(buffer);
			addedBuffers.add(buffer);
		}
		bitmaps.push({
			id: bitmapIdOf(bitmap),
			width: bitmap.width,
			height: bitmap.height,
			format: bitmap.format,
			byteOffset,
			byteLength,
			buffer,
		});
	}
	return { data, transfer: hookTransfer, ports, bitmaps, localPorts, localBitmaps };
}

function envelope(
	kind: 'message' | 'port',
	payload: EncodedPayload,
	target?: string,
): Record<string, unknown> {
	return {
		[TUNNEL_MARKER]: 1,
		kind,
		data: payload.data,
		...(payload.ports.length > 0 ? { ports: payload.ports } : {}),
		...(payload.bitmaps.length > 0 ? { bitmaps: payload.bitmaps } : {}),
		...(target !== undefined ? { target } : {}),
	};
}

/** Sends a message, and then moves the ports and pictures of its transfer list. */
function send(
	message: unknown,
	transferOrOptions: HostTransferOptions | undefined,
	connection: TunnelConnection,
	target?: string,
): void {
	const payload = encodePayload(message, normalizeTransfer(transferOrOptions));
	const { localPorts, localBitmaps } = payload;
	const kind = target === undefined ? 'message' : 'port';
	const plain = kind === 'message' && localPorts.length === 0 && localBitmaps.length === 0;
	const data = plain ? payload.data : envelope(kind, payload, target);
	// The copy can still refuse the message, which must leave the sender's ports and pictures usable.
	// The peers are known before the message goes, because an answer can come at once.
	const peers = localPorts.map((port) => port.peer);
	for (const peer of peers) connection.register(peer);
	try {
		connection.post(data, payload.transfer);
	} catch (error) {
		for (const peer of peers) connection.forget(peer);
		throw error;
	}
	for (const port of localPorts) port.moveTo(connection);
	for (const bitmap of localBitmaps) bitmap.close();
}

/** Sends a message from the worker global or main thread, tunneling any transferred ports. */
export function postTunnelMessage(
	message: unknown,
	transferOrOptions: HostTransferOptions | undefined,
	connection: TunnelConnection,
): void {
	send(message, transferOrOptions, connection);
}

/** Tells the native copy code which classes a message keeps, and which objects it never copies. */
export function nameMessageClasses(hooks: Pick<NativeHostHooks, 'setMessageClasses'>): void {
	hooks.setMessageClasses?.([HostImageBitmap], HostMoveOnly);
}

/** Decodes a message from the tunnel, rebuilding any transferred ports and their references. */
export function decodeTunnelMessage(
	data: unknown,
	connection: TunnelConnection,
	runtime: MessageRuntime,
): DecodedTunnelMessage {
	if (!isTunnelEnvelope(data)) return { kind: 'message', data };
	const ports = new Map<string, LocalMessagePort>();
	if (data.ports !== undefined) {
		if (!Array.isArray(data.ports))
			throw new Error('The native host tunnel received an invalid port list.');
		for (const raw of data.ports) {
			if (
				raw === null ||
				typeof raw !== 'object' ||
				typeof raw.id !== 'string' ||
				typeof raw.peerId !== 'string'
			)
				throw new Error('The native host tunnel received invalid port metadata.');
			const port = LocalMessagePort.fromRemote(raw, connection, runtime);
			ports.set(port.id, port);
			connection.register(port);
		}
	}
	const bitmaps = new Map<string, HostImageBitmap>();
	if (data.bitmaps !== undefined) {
		if (!Array.isArray(data.bitmaps))
			throw new Error('The native host tunnel received an invalid bitmap list.');
		for (const raw of data.bitmaps) {
			if (
				raw === null ||
				typeof raw !== 'object' ||
				typeof raw.id !== 'string' ||
				typeof raw.width !== 'number' ||
				typeof raw.height !== 'number' ||
				typeof raw.format !== 'string' ||
				typeof raw.byteOffset !== 'number' ||
				typeof raw.byteLength !== 'number' ||
				!(raw.buffer instanceof ArrayBuffer)
			)
				throw new Error('The native host tunnel received invalid bitmap metadata.');
			const pixels = new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.byteLength);
			bitmaps.set(raw.id, new HostImageBitmap(raw.width, raw.height, pixels, raw.format));
		}
	}
	const payload = replaceIncomingPorts(data.data, ports, bitmaps, new Map());
	if (data.kind === 'port') {
		if (typeof data.target !== 'string')
			throw new Error('The native host tunnel received a port message without a target.');
		return { kind: 'port', target: data.target, data: payload };
	}
	return { kind: 'message', data: payload };
}

/** A Worker over the native host's worker hooks. */
export class NativeWorker implements HostWorkerLike {
	private readonly messageListeners = new Set<(event: HostMessageEventLike) => void>();
	private readonly errorListeners = new Set<(event: HostErrorEventLike) => void>();
	private readonly pendingMessages: unknown[] = [];
	private readonly pendingErrors: string[] = [];
	private readonly ports = new Map<string, LocalMessagePort>();
	private readonly runtime: MessageRuntime;
	private readonly connection: TunnelConnection;
	private messageHandler: ((event: HostMessageEventLike) => void) | null = null;
	private errorHandler: ((event: HostErrorEventLike) => void) | null = null;
	onmessageerror: ((event: HostMessageEventLike) => void) | null = null;
	private readonly id: number;
	private terminated = false;

	constructor(
		key: string,
		private readonly hooks: NativeHostHooks,
		neverSaves = false,
	) {
		if (
			typeof hooks.startWorker !== 'function' ||
			typeof hooks.postToWorker !== 'function' ||
			typeof hooks.terminateWorker !== 'function'
		)
			throw new Error('null3D: the native host cannot start workers in this context.');
		this.runtime = {
			clone: (value, transfer) => cloneForMessage(value, transfer),
			schedule: (callback) => {
				if (typeof hooks.queueMicrotask === 'function') hooks.queueMicrotask(callback);
				else Promise.resolve().then(callback);
			},
		};
		this.connection = {
			post: (data, transfer) => {
				if (this.terminated) return;
				if (transfer.length === 0) this.hooks.postToWorker?.(this.id, data);
				else this.hooks.postToWorker?.(this.id, data, transfer);
			},
			register: (port) => {
				this.ports.set(port.id, port);
			},
			forget: (port) => {
				this.ports.delete(port.id);
			},
		};
		nameMessageClasses(hooks);
		this.id = hooks.startWorker(
			key,
			(data) => this.receive(data),
			(message) => this.fail(message),
			neverSaves,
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
		const decoded = decodeTunnelMessage(data, this.connection, this.runtime);
		if (decoded.kind === 'port') {
			this.ports.get(decoded.target)?.deliver(decoded.data);
			return;
		}
		if (!this.hasMessageHandler()) {
			this.pendingMessages.push(decoded.data);
			return;
		}
		this.dispatchMessage(decoded.data);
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

	postMessage(message: unknown, transferOrOptions?: HostTransferOptions): void {
		if (this.terminated) return;
		postTunnelMessage(message, transferOrOptions, this.connection);
	}

	terminate(): void {
		if (this.terminated) return;
		this.terminated = true;
		this.pendingMessages.length = 0;
		this.pendingErrors.length = 0;
		for (const port of this.ports.values()) port.close();
		this.ports.clear();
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

/** Clones a message sent within one context, moving any ImageBitmaps that it transfers. */
function cloneLocalMessage(
	runtime: MessageRuntime,
	message: unknown,
	transferOrOptions?: HostTransferOptions,
): unknown {
	const transfer = normalizeTransfer(transferOrOptions);
	if (transfer.length === 0) return runtime.clone(message);
	const bitmaps: HostImageBitmap[] = [];
	const buffers: ArrayBuffer[] = [];
	for (const item of transfer) {
		if (item instanceof HostImageBitmap) bitmaps.push(item);
		else if (item instanceof ArrayBuffer) buffers.push(item);
		else throw errorClone();
	}
	if (bitmaps.length === 0) return runtime.clone(message, buffers);
	const bitmapIds = new Set<string>();
	const received = new Map<string, HostImageBitmap>();
	for (const bitmap of bitmaps) {
		const id = bitmapIdOf(bitmap);
		if (bitmapIds.has(id)) throw errorClone();
		if (bitmap.isClosed) throw new Error('A closed ImageBitmap cannot be transferred.');
		bitmapIds.add(id);
		received.set(id, new HostImageBitmap(bitmap.width, bitmap.height, bitmap.data, bitmap.format));
	}
	const replaced = replaceTransferReferences(message, new Set(), bitmapIds, new Map());
	const cloned = buffers.length === 0 ? runtime.clone(replaced) : runtime.clone(replaced, buffers);
	const payload = replaceIncomingPorts(cloned, new Map(), received, new Map());
	for (const bitmap of bitmaps) bitmap.close();
	return payload;
}

/** One end of an in-thread or tunneled message channel. */
export class LocalMessagePort extends HostMoveOnly implements HostMessagePortLike {
	readonly id: string;
	private readonly listeners = new Set<(event: HostMessageEventLike) => void>();
	private readonly queue: unknown[] = [];
	private other: LocalMessagePort | undefined;
	private connection: TunnelConnection | undefined;
	private targetId: string | undefined;
	private handler: ((event: HostMessageEventLike) => void) | null = null;
	onmessageerror: ((event: HostMessageEventLike) => void) | null = null;
	private transferred = false;
	private open = true;

	constructor(
		private readonly runtime: MessageRuntime,
		id = makePortId(),
	) {
		super();
		this.id = id;
	}

	link(other: LocalMessagePort): void {
		this.other = other;
	}

	/** Rebuilds a port that another context transferred to this one. */
	static fromRemote(
		meta: TunnelPortMeta,
		connection: TunnelConnection,
		runtime: MessageRuntime,
	): LocalMessagePort {
		const port = new LocalMessagePort(runtime, meta.id);
		port.connection = connection;
		port.targetId = meta.peerId;
		return port;
	}

	/** The other port of the channel, which stays in this context when this one moves. */
	get peer(): LocalMessagePort {
		if (this.transferred) throw new Error('The MessagePort has already been transferred.');
		if (this.other === undefined || this.other.connection !== undefined)
			throw new Error('The MessagePort cannot be transferred.');
		return this.other;
	}

	/** What the receiver needs to rebuild this port. Refuses a port that cannot move. */
	transferMeta(): TunnelPortMeta {
		return { id: this.id, peerId: this.peer.id };
	}

	/** Detaches this port after its transfer and binds its peer to the tunnel. */
	moveTo(connection: TunnelConnection): void {
		const { peer } = this;
		peer.other = undefined;
		peer.connection = connection;
		peer.targetId = this.id;
		this.other = undefined;
		this.connection = undefined;
		this.targetId = undefined;
		this.transferred = true;
		this.open = false;
		this.queue.length = 0;
		this.listeners.clear();
		this.handler = null;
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
		if (!this.open || this.transferred) return;
		const event = messageEvent(data);
		this.handler?.(event);
		for (const listener of [...this.listeners]) listener(event);
	}

	postMessage(message: unknown, transferOrOptions?: HostTransferOptions): void {
		if (!this.open || this.transferred) return;
		if (this.connection !== undefined && this.targetId !== undefined) {
			send(message, transferOrOptions, this.connection, this.targetId);
			return;
		}
		if (this.other === undefined) return;
		const copy = cloneLocalMessage(this.runtime, message, transferOrOptions);
		const destination = this.other;
		this.runtime.schedule(() => destination.deliver(copy));
	}

	/** Delivers a message to this port from the runtime or another port. */
	deliver(data: unknown): void {
		if (!this.open || this.transferred) return;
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

/** Creates a linked pair of in-context message ports. */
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

/** A BroadcastChannel with the behavior shared by the local and hooked implementations. */
abstract class BaseBroadcastChannel implements HostBroadcastChannelLike {
	readonly name: string;
	onmessage: ((event: HostMessageEventLike) => void) | null = null;
	onmessageerror: ((event: HostMessageEventLike) => void) | null = null;
	protected readonly listeners = new Set<(event: HostMessageEventLike) => void>();
	protected closed = false;

	protected constructor(name: string) {
		this.name = String(name);
	}

	protected deliver(data: unknown): void {
		if (this.closed) return;
		const event = messageEvent(data);
		this.onmessage?.(event);
		for (const listener of [...this.listeners]) listener(event);
	}

	addEventListener(type: string, listener: (event: HostMessageEventLike) => void): void {
		if (type !== 'message') return;
		this.listeners.add(listener);
	}

	removeEventListener(type: string, listener: (event: HostMessageEventLike) => void): void {
		if (type !== 'message') return;
		this.listeners.delete(listener);
	}

	abstract postMessage(message: unknown): void;
	abstract close(): void;
}

/** The BroadcastChannel hooks that the native host installs in a context. */
export interface BroadcastHooks {
	readonly broadcastOpen: (name: string, onMessage: (data: unknown) => void) => number;
	readonly broadcastPost: (id: number, data: unknown) => void;
	readonly broadcastClose: (id: number) => void;
}

/** A BroadcastChannel among the channels of the current JavaScript context. */
export class LocalBroadcastChannel extends BaseBroadcastChannel {
	private readonly runtime: MessageRuntime;

	constructor(name: string, runtime: MessageRuntime) {
		super(name);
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

	close(): void {
		if (this.closed) return;
		this.closed = true;
		const registry = channelRegistry();
		const channels = registry.get(this.name);
		if (channels === undefined) return;
		channels.delete(this);
		if (channels.size === 0) registry.delete(this.name);
	}
}

/** A BroadcastChannel over the native host's cross-context broadcast hooks. */
export class NativeBroadcastChannel extends BaseBroadcastChannel {
	private readonly runtime: MessageRuntime;
	private readonly id: number;

	constructor(
		name: string,
		private readonly hooks: BroadcastHooks,
		runtime: MessageRuntime,
	) {
		super(name);
		this.runtime = runtime;
		this.id = hooks.broadcastOpen(this.name, (data) => this.deliver(data));
	}

	postMessage(message: unknown): void {
		if (this.closed) {
			// A closed channel still clones its message in a browser, but delivers to nobody.
			this.runtime.clone(message);
			return;
		}
		this.hooks.broadcastPost(this.id, message);
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.hooks.broadcastClose(this.id);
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
