// `engine.firstFrame`, `engine.texturesResident`, `engine.resident`, `engine.sceneBuilt` and
// `engine.settled`: each resolves once the start reaches it, and rejects when the engine stops drawing first, so a page that waits only for one
// hears why it never came. The engine starts its frames once the setup has run, and the preset
// check measures them during play, so a failure of the thread that draws at its start comes after
// `createEngine` has resolved.

import { EngineError } from '../errors/engine-error';

/** A start's promise, which settles once: as reached, or as a failure that ended the frames. */
class StartSignal {
	readonly promise: Promise<void>;
	private resolve: () => void = () => {};
	private reject: (error: EngineError) => void = () => {};
	private settled = false;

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
		if (this.settled) return;
		this.settled = true;
		this.resolve();
	}

	/** A failure ended the frames before the state, which rejects the promise. */
	protected fail(error: EngineError): void {
		if (this.settled) return;
		this.settled = true;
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
 * The built signal: after the first frame, no texture waits for its full chain, no load runs, no
 * pipeline builds and no work that the sketch named holds it, for a short quiet time, without
 * waiting for the preset check.
 */
export class SceneBuilt extends StartSignal {
	/** The scene is built. */
	reached(): void {
		this.settle();
	}

	/**
	 * The scene may never be built, though the engine draws on: a texture stayed waiting to upload
	 * while the engine memory was full, or work that the sketch named failed. The promise rejects
	 * with `error`, and a later `reached` changes nothing.
	 */
	failed(error: EngineError): void {
		this.fail(error);
	}

	/**
	 * The engine draws no more frames before the scene was built. The promise rejects with `failure`,
	 * the failure that ended the frames, or with E1420 for a stop that no failure caused.
	 */
	stopped(failure?: EngineError): void {
		this.fail(
			failure ??
				// A page that ends its engine without waiting for this promise reports no error.
				new EngineError('E1420', 'the engine stopped before its scene was built.', false),
		);
	}
}

/**
 * The settled signal: after the first frame, no texture waits for its full chain, no load runs, no
 * pipeline builds, the preset check has ended and no work that the sketch named holds it, for a
 * short quiet time.
 */
export class SceneSettled extends StartSignal {
	/** The scene has settled. */
	reached(): void {
		this.settle();
	}

	/**
	 * The scene may never settle, though the engine draws on: a texture stayed waiting to upload
	 * while the engine memory was full, or work that the sketch named failed. The promise rejects
	 * with `error`, and a later `reached` changes nothing.
	 */
	failed(error: EngineError): void {
		this.fail(error);
	}

	/**
	 * The engine draws no more frames before the scene settled. The promise rejects with `failure`,
	 * the failure that ended the frames, or with E1420 for a stop that no failure caused.
	 */
	stopped(failure?: EngineError): void {
		this.fail(
			failure ??
				// A page that ends its engine without waiting for this promise reports no error.
				new EngineError('E1420', 'the engine stopped before its scene settled.', false),
		);
	}
}

/**
 * The signals of the residency groups, by group name: each resolves once every texture of its
 * group holds its texels on the GPU, and its full-chain signal once every full chain is up. A
 * group's signals exist from the first time that the page asks for it or the sketch thread
 * reports it.
 */
export class ResidentGroups {
	private readonly signals = new Map<string, { first: TexturesResident; full: TexturesResident }>();
	/** The stop that ended the frames, once one has: a signal made after it fails at once. */
	private ended: { failure?: EngineError } | undefined;

	/**
	 * `waits` hears of each group that the page waits for before the sketch thread reported it, so
	 * a development build can warn when no load names it.
	 */
	constructor(private readonly waits?: (group: string) => void) {}

	/** The signal of `group`, which the page waits for. */
	of(group: string, full = false): TexturesResident {
		const known = this.signals.has(group);
		const signal = full ? this.signal(group).full : this.signal(group).first;
		if (!known) this.waits?.(group);
		return signal;
	}

	/** Every texture of `group` holds its first map on the GPU. */
	reached(group: string): void {
		this.signal(group).first.reached();
	}

	/** Every texture of `group` holds its full chain on the GPU. */
	reachedFull(group: string): void {
		this.signal(group).full.reached();
	}

	/** A texture stayed waiting to upload while the engine memory was full: every waiting signal fails. */
	stalled(error: EngineError): void {
		for (const { first, full } of this.signals.values()) {
			first.stalled(error);
			full.stalled(error);
		}
	}

	/** The signals of `group`, made the first time that the page or the sketch thread names it. */
	private signal(group: string): { first: TexturesResident; full: TexturesResident } {
		let signal = this.signals.get(group);
		if (!signal) {
			signal = { first: new TexturesResident(), full: new TexturesResident() };
			if (this.ended) {
				signal.first.stopped(this.ended.failure);
				signal.full.stopped(this.ended.failure);
			}
			this.signals.set(group, signal);
		}
		return signal;
	}

	/** The engine draws no more frames: every waiting signal fails, as `TexturesResident` does. */
	stopped(failure?: EngineError): void {
		this.ended = { failure };
		for (const { first, full } of this.signals.values()) {
			first.stopped(failure);
			full.stopped(failure);
		}
	}
}
