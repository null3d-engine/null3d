// Routing of sketch messages to page handlers and the internal native tap. The tap sees every
// user message from the start of the sketch without consuming the early-message queue that the
// first page handler drains. Engine-internal and reserved names never reach the tap.

import { log } from '../host/services/log';
import { FEATURE_STATS_MESSAGE } from '../shared/feature-stats';
import { RESIDENT_WAIT } from '../shared/texture-progress';
import { VIDEO_FOLLOW, VIDEO_FRAME } from '../shared/videos';

/** How many sketch messages the page keeps while no handler listens. */
export const MAX_EARLY_MESSAGES = 256;

/** An internal observer that receives sketch messages meant for the page's UI bridge. */
export type SketchMessageObserver = (name: string, data: unknown) => void;

const SKETCH_MESSAGE_OBSERVERS = new Set<SketchMessageObserver>();

function isInternalSketchMessage(name: unknown): boolean {
	return (
		typeof name === 'string' &&
		(name.startsWith('__null3d') ||
			name === FEATURE_STATS_MESSAGE ||
			name === VIDEO_FOLLOW ||
			name === VIDEO_FRAME ||
			name === RESIDENT_WAIT)
	);
}

/**
 * Registers an internal observer for every non-internal sketch message from the start of the next
 * sketch. It does not consume or alter the early-message queue that `onSketchMessage` drains.
 */
export function observeSketchMessages(observer: SketchMessageObserver): () => void {
	if (typeof observer !== 'function')
		throw new TypeError('a sketch message observer must be a function.');
	SKETCH_MESSAGE_OBSERVERS.add(observer);
	return () => {
		SKETCH_MESSAGE_OBSERVERS.delete(observer);
	};
}

function notifySketchMessageObservers(name: string, data: unknown): void {
	if (isInternalSketchMessage(name) || SKETCH_MESSAGE_OBSERVERS.size === 0) return;
	for (const observer of [...SKETCH_MESSAGE_OBSERVERS]) {
		try {
			observer(name, data);
		} catch (error) {
			log('error', 'a sketch message observer threw:', error);
		}
	}
}

/**
 * Collects early sketch messages until the first page handler registers, then forwards later
 * messages to each registered handler in insertion order. Internal observers see every message
 * before any page handler, including the messages queued before the first handler.
 */
export class SketchMessageRouter {
	private readonly handlers = new Set<(name: string, data: unknown) => void>();
	private earlyMessages: [string, unknown][] | undefined;

	constructor(initialHandler?: (name: string, data: unknown) => void) {
		if (initialHandler !== undefined) this.handlers.add(initialHandler);
		else this.earlyMessages = [];
	}

	onSketchMessage(handler: (name: string, data: unknown) => void): () => void {
		this.handlers.add(handler);
		const early = this.earlyMessages;
		this.earlyMessages = undefined;
		if (early) for (const [name, data] of early) handler(name, data);
		return () => {
			this.handlers.delete(handler);
		};
	}

	deliver(name: string, data: unknown): void {
		notifySketchMessageObservers(name, data);
		if (this.earlyMessages) {
			if (this.earlyMessages.push([name, data]) > MAX_EARLY_MESSAGES) this.earlyMessages.shift();
			return;
		}
		for (const handler of this.handlers) handler(name, data);
	}
}
