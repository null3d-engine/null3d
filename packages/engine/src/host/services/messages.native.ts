// The native page side of the user message channel. It forwards sketch messages to the native UI
// bridge as strict JSON, buffers native UI messages per view until the sketch is ready, and keeps
// the error and pre-start drop counters. Internal engine messages never reach this bridge.

import type { HostUi } from '../types.ts';
import {
	isReservedMessageName,
	parseStrictJson,
	serializeStrictJson,
	validateMessageName,
} from './strict-json.ts';

/** The most native messages kept for a view before its sketch is ready. */
export const MAX_PRE_READY_MESSAGES = 256;

/** The sketch side of the message channel that the bridge posts into. */
export interface SketchMessageTarget {
	postToSketch(name: string, data?: unknown, transfer?: Transferable[]): void;
	/** Registers a stop callback so the bridge releases its observers with the engine. */
	onStop?(handler: () => void): () => void;
}

/** A source that can register an observer for sketch messages. */
export type SketchMessageObserverRegistrar = (
	handler: (name: string, data: unknown) => void,
) => () => void;

/** The UI service methods that the bridge reports its own counters to. */
type MessageUi = Pick<HostUi, 'sendMessage' | 'onMessage'> & {
	recordMessageError?(): void;
	recordDroppedPreStart?(count?: number): void;
};

/** What the bridge reports and counts. */
export interface NativeMessageStats {
	readonly messageErrors: number;
	readonly messageDroppedPreStart: number;
	readonly queued: number;
}

interface QueuedMessage {
	readonly name: string;
	readonly data: unknown;
}

/**
 * The native page message bridge for one view. Sketch messages are validated and sent to the host
 * UI as JSON; host UI messages are validated, parsed once, and held in a bounded FIFO until the
 * sketch target is attached and ready. Attaching a new view or stopping clears the queue.
 */
export class NativeMessageBridge {
	private readonly ui: MessageUi;
	private readonly report: (message: string) => void;
	private readonly queueLimit: number;
	private readonly logged = new Set<string>();
	private readonly queue: QueuedMessage[] = [];
	private viewToken = 0;
	private attached = false;
	private stopped = false;
	private target: SketchMessageTarget | undefined;
	private unobserve: (() => void) | undefined;
	private unsubscribeStop: (() => void) | undefined;
	private unsubscribeUi: (() => void) | undefined;
	private messageErrors = 0;
	private messageDroppedPreStart = 0;
	private disposed = false;

	constructor(
		ui: MessageUi,
		report: (message: string) => void = () => {},
		queueLimit = MAX_PRE_READY_MESSAGES,
	) {
		if (!Number.isInteger(queueLimit) || queueLimit <= 0)
			throw new RangeError('the message queue limit must be a positive integer.');
		this.ui = ui;
		this.report = report;
		this.queueLimit = queueLimit;
		this.subscribeUi();
	}

	/** The attached view token, or 0 while detached. */
	get token(): number {
		return this.viewToken;
	}

	/** True once a sketch target is attached and the view is active. */
	get ready(): boolean {
		return this.attached && this.target !== undefined;
	}

	/** Attaches one view. A previous view's queued messages are dropped and counted. */
	attach(viewToken: number): void {
		if (!Number.isInteger(viewToken) || viewToken <= 0)
			throw new RangeError('a view token must be a positive integer.');
		if (this.disposed) throw new Error('the message bridge is disposed.');
		this.subscribeUi();
		if (this.attached && this.viewToken === viewToken) {
			this.stopped = false;
			this.flush();
			return;
		}
		this.dropQueue();
		this.viewToken = viewToken;
		this.attached = true;
		this.stopped = false;
		this.flush();
	}

	/**
	 * Detaches the view and drops its queued messages. The sketch observer stays attached so a new
	 * view can use the running sketch after rotation.
	 */
	detach(): void {
		this.dropQueue();
		this.attached = false;
		this.viewToken = 0;
	}

	/** Stops the sketch: detaches its observer and drops queued messages. */
	stop(): void {
		this.detach();
		this.stopped = true;
		this.unobserve?.();
		this.unobserve = undefined;
		this.unsubscribeStop?.();
		this.unsubscribeStop = undefined;
		this.unsubscribeUi?.();
		this.unsubscribeUi = undefined;
		this.target = undefined;
	}

	/** Registers the sketch message observer before an engine starts. */
	observe(observe: SketchMessageObserverRegistrar): void {
		if (this.disposed) throw new Error('the message bridge is disposed.');
		this.subscribeUi();
		this.unobserve?.();
		this.unobserve = observe((name, data) => this.fromSketch(name, data));
		this.stopped = false;
	}

	/** Attaches the sketch target, optionally registering its observer, then delivers queued messages. */
	attachEngine(target: SketchMessageTarget, observe?: SketchMessageObserverRegistrar): void {
		if (this.disposed) throw new Error('the message bridge is disposed.');
		this.subscribeUi();
		if (observe !== undefined) this.observe(observe);
		this.unsubscribeStop?.();
		this.unsubscribeStop = undefined;
		this.target = target;
		if (typeof target.onStop === 'function') {
			this.unsubscribeStop = target.onStop(() => this.stop());
		}
		this.stopped = false;
		this.flush();
	}

	/** Receives one message from the sketch, including early sketch messages. */
	fromSketch(name: string, data: unknown): void {
		if (this.disposed || this.stopped || !this.attached) {
			this.recordDropped(1);
			return;
		}
		if (typeof name === 'string' && isReservedMessageName(name)) return;
		try {
			validateMessageName(name);
			const json = serializeStrictJson(data);
			this.ui.sendMessage(name, json);
		} catch (error) {
			const label = typeof name === 'string' ? name : String(name);
			this.fail(`sketch message "${label}": ${String(error)}`, `send:${label}`);
		}
	}

	/** Receives one raw message from the native UI as strict JSON. */
	fromHost(name: string, json: string): boolean {
		if (this.disposed || this.stopped || !this.attached) {
			this.recordDropped(1);
			return false;
		}
		let data: unknown;
		try {
			validateMessageName(name);
			data = parseStrictJson(json);
		} catch (error) {
			this.fail(`native message "${name}": ${String(error)}`, `receive:${name}`);
			return false;
		}
		if (this.ready && this.target !== undefined) {
			this.target.postToSketch(name, data);
			return true;
		}
		if (this.queue.length >= this.queueLimit) {
			this.queue.shift();
			this.recordDropped(1);
		}
		this.queue.push({ name, data });
		return true;
	}

	/** Drops queued messages, such as when a start fails. */
	clearQueue(): void {
		this.dropQueue();
	}

	/** Unsubscribes from the host UI and sketch observers and drops queued messages. */
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.stop();
		this.unsubscribeUi?.();
		this.unsubscribeUi = undefined;
	}

	stats(): NativeMessageStats {
		return {
			messageErrors: this.messageErrors,
			messageDroppedPreStart: this.messageDroppedPreStart,
			queued: this.queue.length,
		};
	}

	private subscribeUi(): void {
		if (this.disposed || this.unsubscribeUi !== undefined) return;
		this.unsubscribeUi = this.ui.onMessage((name, json) => this.fromHost(name, json));
	}

	private flush(): void {
		if (!this.ready || this.target === undefined) return;
		while (this.queue.length > 0 && this.ready) {
			const message = this.queue.shift() as QueuedMessage;
			this.target.postToSketch(message.name, message.data);
		}
	}

	private dropQueue(): void {
		if (this.queue.length > 0) {
			this.recordDropped(this.queue.length);
			this.queue.length = 0;
		}
	}

	private recordDropped(count: number): void {
		this.messageDroppedPreStart += count;
		this.ui.recordDroppedPreStart?.(count);
	}

	private fail(message: string, key: string): void {
		this.messageErrors++;
		this.ui.recordMessageError?.();
		if (this.logged.has(key)) return;
		this.logged.add(key);
		this.report(`null3D: dropped invalid UI message ${message}`);
	}
}
