// `engine.firstFrame`, `engine.texturesResident` and `engine.resident`: each resolves once the start
// reaches it, and rejects when the engine stops drawing first, so a page that waits only for one
// hears why it never came. The engine starts its frames once the setup has run, and the preset
// check measures them during play, so a failure of the thread that draws at its start comes after
// `createEngine` has resolved.

import { DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import { unnamedGroupWarning } from '../shared/texture-progress';

/** A start's promise, which settles once: as reached, or as a failure that ended the frames. */
class StartSignal {
	readonly promise: Promise<void>;
	private resolve: () => void = () => {};
	private reject: (error: EngineError) => void = () => {};
	private isSettled = false;

	constructor() {
		this.promise = new Promise<void>((resolve, reject) => {
			this.resolve = resolve;
			this.reject = reject;
		});
		// A page that never waits for the signal hears nothing of a rejection.
		this.promise.catch(() => {});
	}

	/** The start reached the signal's state. */
	protected settle(): void {
		if (this.isSettled) return;
		this.isSettled = true;
		this.resolve();
	}

	/** True once the promise has resolved or rejected. */
	get settled(): boolean {
		return this.isSettled;
	}

	/** A failure ended the frames before the state, which rejects the promise. */
	protected fail(error: EngineError): void {
		if (this.isSettled) return;
		this.isSettled = true;
		this.reject(error);
	}
}

/** The first frame's signal: the GPU finished the first frame after the setup. */
export class FirstFrame extends StartSignal {
	/** The GPU has finished the first frame. */
	drawn(): void {
		this.settle();
	}

	/**
	 * The engine draws no more frames. `drawn` says whether the GPU finished the first frame first,
	 * which resolves the promise. Otherwise it rejects with `failure`, the failure that ended the
	 * frames, or with E1420 for a stop that no failure caused.
	 */
	stopped(drawn: boolean, failure?: EngineError): void {
		if (drawn) this.settle();
		else
			this.fail(
				failure ?? new EngineError('E1420', 'the engine stopped before it drew its first frame.'),
			);
	}
}

/**
 * The textures' signal: every texture of the scene holds its texels on the GPU, so each material
 * draws with its maps rather than with its base color alone.
 */
export class TexturesResident extends StartSignal {
	/** Every texture of the scene holds its texels on the GPU. */
	reached(): void {
		this.settle();
	}

	/**
	 * A texture stayed waiting to upload while the engine memory was full, so the scene may never
	 * show its textures. The promise rejects with `error`, and a later `reached` changes nothing.
	 */
	stalled(error: EngineError): void {
		this.fail(error);
	}

	/**
	 * The engine draws no more frames. Where no texture reached the GPU, the promise rejects with
	 * `failure`, the failure that ended the frames, or with E1420 for a stop that no failure caused.
	 */
	stopped(failure?: EngineError): void {
		this.fail(
			failure ??
				// A page that ends its engine without waiting for this promise reports no error, so
				// the stop's own reason downloads no fixes.
				new EngineError('E1420', 'the engine stopped before its textures were on the GPU.', false),
		);
	}
}

/**
 * The signals of the residency groups, by group name: each resolves once every texture of its
 * group holds its texels on the GPU. A group's signal exists from the first time that the page asks
 * for it or the sketch thread reports it.
 */
export class ResidentGroups {
	private readonly signals = new Map<string, TexturesResident>();
	/** The stop that ended the frames, once one has: a signal made after it fails at once. */
	private ended: { failure?: EngineError } | undefined;
	/** True once every group that the scene named was resident. */
	private everyGroup = false;

	/**
	 * The signal of `group`, which the page waits for. In a development build, a wait for a group
	 * that no load named while every named group is resident warns, since a misspelled name would
	 * wait for ever.
	 */
	of(group: string): TexturesResident {
		const known = this.signals.has(group);
		const signal = this.signal(group);
		if (DEV && !known && this.everyGroup && !this.ended)
			console.warn(unnamedGroupWarning('engine.resident', group));
		return signal;
	}

	/** Every texture of `group` holds its texels on the GPU. */
	reached(group: string): void {
		this.signal(group).reached();
	}

	/**
	 * Every group that the scene named is resident, and each has reached its signal. A development
	 * build warns of each signal that still waits: no load named its group.
	 */
	everyReached(): void {
		this.everyGroup = true;
		if (!DEV) return;
		for (const [group, signal] of this.signals)
			if (!signal.settled) console.warn(unnamedGroupWarning('engine.resident', group));
	}

	/** A texture stayed waiting to upload while the engine memory was full: every waiting signal fails. */
	stalled(error: EngineError): void {
		for (const signal of this.signals.values()) signal.stalled(error);
	}

	/** The signal of `group`, made the first time that the page or the sketch thread names it. */
	private signal(group: string): TexturesResident {
		let signal = this.signals.get(group);
		if (!signal) {
			signal = new TexturesResident();
			if (this.ended) signal.stopped(this.ended.failure);
			this.signals.set(group, signal);
		}
		return signal;
	}

	/** The engine draws no more frames: every waiting signal fails, as `TexturesResident` does. */
	stopped(failure?: EngineError): void {
		this.ended = { failure };
		for (const signal of this.signals.values()) signal.stopped(failure);
	}
}
