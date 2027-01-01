// Keeps a thread drawing through GPU losses. When the browser takes the GPU away, the thread makes a
// new renderer on the same canvas, tells the sketch thread to record a frame that creates every GPU
// object again, and starts a new loop. The loss rule says at which quality level, and when the losses
// have to end: then, or when no new device starts, the thread stops and reports the loss. Hold mode
// draws one frame on one device, so there a loss is reported at once. A page that the browser keeps
// in its back/forward cache gives its GPU back the same way, and takes a new one when it shows again,
// without counting a loss.

import { messageOf } from '../errors/message';
import { type CanvasHolder, releaseCanvas } from '../gpu/canvas-release';
import type { Completion } from '../gpu/completion';
import { Slot } from '../shared/control';
import type { GpuState, LossFacts } from '../shared/gpu-state';
import { nextFrameTaken } from './loop';
import { GpuLostError } from './loss';
import { LossRule, type LostDevice, workedLong } from './loss-rule';

/**
 * What recovery needs of a renderer: its loss signal, a proof that it finished its frames, a
 * simulated loss, and its canvas and GPU objects to release.
 */
export interface Recoverable extends CanvasHolder {
	readonly lost: Promise<string>;
	/** Knows how long the GPU had each of its latest frames. */
	readonly completions?: Pick<Completion, 'longestUnproved'> | undefined;
	/** True once the GPU has finished the frames so far, false when it was lost before that. */
	finished(): Promise<boolean>;
	simulateLoss(): void;
	/**
	 * After a loss, answers each further loss of the canvas's context until `done` aborts, so that the
	 * browser keeps offering the context back while no renderer holds it. Only a GPU path whose
	 * context comes back by itself has it.
	 */
	keepOffered?(done: AbortSignal): void;
	/**
	 * Gives the canvas's context up when a stop or the page's way into the back/forward cache ends a
	 * loss's wait for the player. A context that came back meanwhile is then lost on purpose, and the
	 * next engine on the canvas asks for it back. Only a GPU path with a context of its own has it.
	 */
	giveUp?(): void;
}

/** A loop that draws with one renderer until it stops. */
interface Loop {
	stop(): void;
	/** Hold mode's loop: draws the held frame when first asked, and resolves once it has. */
	drawHeld?(): Promise<void>;
}

/** How long a failed capture waits for the browser to say that the GPU is gone, in ms. */
const LOSS_WAIT_MS = 250;

/** The time now in ms, on a clock that the page and its workers share. */
const wallMs = () => performance.timeOrigin + performance.now();

/** Resolves at this thread's next animation frame, which comes only while the page shows. */
const animationFrame = () =>
	new Promise<void>((resolve) => {
		requestAnimationFrame(() => resolve());
	});

/**
 * True when the browser took the GPU away from `renderer`. It can say so a moment after the call that
 * failed for it, so this waits briefly.
 */
async function isLost(renderer: Recoverable): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const lost = await Promise.race([
		renderer.lost.then(() => true),
		new Promise<boolean>((resolve) => {
			timer = setTimeout(resolve, LOSS_WAIT_MS, false);
		}),
	]);
	clearTimeout(timer);
	return lost;
}

/** What the present renderer's device has done so far, which the rule judges at its loss. */
interface Deeds {
	/** True once the loop gave it a frame. */
	sent: boolean;
	/** When it finished its first frame, on the wall clock. */
	finishedAt: number | undefined;
	/** True while a proof of a finished frame is under way. */
	proving: boolean;
	/** The page's count of returns at the latest finished frame, or -1 before the first. */
	returns: number;
	/** True when the app hears `ready` at its first finished frame, as after a loss. */
	announce: boolean;
}

const noDeeds = (announce: boolean): Deeds => ({
	sent: false,
	finishedAt: undefined,
	proving: false,
	returns: -1,
	announce,
});

// The times that `Drawing` keeps in a typed array, by index, as a fraction in a property allocates.
/** When the loop last gave the GPU a frame. */
const LAST_SHOWN = 0;
/** When it last gave the GPU a frame before the latest return of the player. */
const BEFORE_RETURN = 1;

/** A renderer and its loop, replaced after each loss the engine recovers from. */
export class Drawing<R extends Recoverable> {
	private loop: Loop;
	private readonly rule = new LossRule();
	private deeds = noDeeds(false);
	private readonly times = new Float64Array(2);
	/** The page's count of returns at the latest frame. */
	private returns = 0;
	/** Every loss so far, also those that the rule does not count. */
	private losses = 0;
	private stopped = false;
	/** The renderer that holds the canvas and has not been destroyed, if any. */
	private live: R | undefined;
	/** The recovery under way, which a stop waits for. */
	private recovering: Promise<void> | undefined;
	/** True while the page sits in the back/forward cache, with no renderer. */
	private released = false;
	/** Why the engine gave up after a loss, once it did. */
	private ended: string | undefined;
	/** Ends a recovery's wait for the player. */
	private endWait: (() => void) | undefined;

	/**
	 * Starts drawing with `renderer`. `create` makes a replacement on the same canvas, `run` starts a
	 * loop with a renderer, and `fail` hears the reason and the facts when the engine gives up. Without
	 * `recovers`, the first loss is reported at once. `release` frees what the renderers shared,
	 * once drawing stops. `changed` hears `lost` at each loss that a live engine meets, and `ready`
	 * once the GPU has finished a replacement's first frame. The loop calls `shown` at each frame
	 * that it gives to the GPU.
	 */
	constructor(
		public renderer: R,
		private readonly create: () => Promise<R>,
		private readonly run: (renderer: R, shown: (at: number) => void) => Loop,
		private readonly slots: Int32Array,
		private readonly fail: (reason: string, facts: LossFacts) => void,
		private readonly recovers = true,
		private readonly release?: () => void,
		private readonly changed?: (state: GpuState) => void,
	) {
		this.live = renderer;
		this.loop = run(renderer, this.shown);
		this.watch();
	}

	/**
	 * Notes a frame that the loop gave to the GPU, at the time `at` that the loop read for the frame.
	 * The first frame of a device, and the first after each return of the player, also asks for the
	 * proof that the GPU finished it.
	 */
	private readonly shown = (at: number): void => {
		const { deeds, times } = this;
		const returns = Atomics.load(this.slots, Slot.Resumes);
		if (returns !== this.returns) {
			this.returns = returns;
			times[BEFORE_RETURN] = times[LAST_SHOWN] as number;
		}
		times[LAST_SHOWN] = at;
		deeds.sent = true;
		if (deeds.proving || deeds.returns === returns) return;
		if (this.recovers) this.prove(deeds);
	};

	/** Asks the GPU for the proof, and notes it when it comes from the renderer that still draws. */
	private prove(deeds: Deeds): void {
		const returns = Atomics.load(this.slots, Slot.Resumes);
		deeds.proving = true;
		void this.renderer.finished().then((alive) => {
			deeds.proving = false;
			if (!alive || deeds !== this.deeds || this.stopped) return;
			deeds.returns = returns;
			if (deeds.finishedAt !== undefined) return;
			deeds.finishedAt = wallMs();
			if (deeds.announce) this.changed?.('ready');
		});
	}

	/** Gives up after a loss, for a reason that a capture gives too. */
	private end(reason: string, facts: LossFacts): void {
		this.ended = reason;
		this.fail(reason, facts);
	}

	private watch(): void {
		const renderer = this.renderer;
		void renderer.lost.then((reason) => {
			if (!this.stopped && renderer === this.renderer) {
				this.recovering = this.recover(reason);
				void this.recovering.finally(() => {
					this.recovering = undefined;
				});
			}
		});
	}

	/**
	 * Replaces the lost renderer. When the engine stops meanwhile, the new renderer starts no loop,
	 * and the stop releases it.
	 */
	private async recover(reason: string): Promise<void> {
		const { slots, deeds, rule } = this;
		const at = wallMs();
		const hidden = Atomics.load(slots, Slot.Hidden) !== 0;
		const away = hidden || deeds.returns !== Atomics.load(slots, Slot.Resumes);
		const worked = hidden ? undefined : this.worked();
		this.losses++;
		const facts = { losses: this.losses, milliseconds: worked };
		this.loop.stop();
		this.live = undefined;
		// Before the old device goes, which can hold the thread up until its pipelines are built, and
		// before the count below, so the app can save even at the loss that ends the engine.
		if (this.recovers) this.changed?.('lost');
		// Releases the old device's canvas setup before a new device configures the canvas, keeping a
		// lost WebGL2 context for the replacement when the engine recovers.
		this.renderer.destroy({ keepForRecovery: this.recovers });
		if (!this.recovers) {
			this.end(`${reason}, in hold mode, which draws on one device only`, {
				cause: 'lost',
				...facts,
			});
			return;
		}
		// A handler on this thread can stop the engine. No stop waits for this recovery yet, so it must
		// not make a renderer that nothing would release.
		if (this.stopped) return;
		const raised = Atomics.exchange(slots, Slot.LevelRaisedAt, 0);
		const lowered = rule.lowest;
		const device: LostDevice = {
			at,
			sent: deeds.sent,
			finishedAt: deeds.finishedAt,
			away,
			raisedAt: raised === 0 ? undefined : at - ((Math.trunc(at) - raised) | 0),
			worked,
		};
		const next = rule.next(device);
		// A first loss can have any cause. One after a start at the lowest level, behind long work, has
		// the scene as its cause, also where the browser then refuses a new device.
		const cause = lowered && workedLong(device) ? 'too-heavy' : 'lost';
		if (next === 'end') {
			this.end(`${reason}, and the GPU ${rule.lossDetail(facts.losses)}`, {
				cause,
				...facts,
			});
			return;
		}
		Atomics.store(slots, Slot.LossLevel, next === 'same' ? 0 : rule.fixed ? 2 : 1);
		await this.playerBack();
		if (this.stopped || this.released) return;
		if (await this.restart(reason, { cause, ...facts }))
			console.warn(
				`null3D: the browser took the GPU away (${reason}); the engine started a new device${next === 'lowest' ? ' for the lowest quality level' : ''}.`,
			);
	}

	/**
	 * The longest time, in ms, that the lost GPU had a frame without a proof that it finished it. A
	 * frame from before the player's latest return does not count: a phone that slept makes it old.
	 */
	private worked(): number | undefined {
		const { times } = this;
		const back = this.returns === Atomics.load(this.slots, Slot.Resumes);
		return this.renderer.completions?.longestUnproved(
			performance.now(),
			times[back ? BEFORE_RETURN : LAST_SHOWN] as number,
		);
	}

	/**
	 * Resolves once the page shows, at once when it does already, or when a stop or the page's way
	 * into the back/forward cache ends the wait. A device lost again and again behind another app
	 * would otherwise start again unseen, without end. Meanwhile the lost renderer keeps the browser
	 * offering the canvas's context. When a stop or the back/forward cache ends the wait, no renderer
	 * takes the context on, so a context that came back meanwhile is given up.
	 */
	private async playerBack(): Promise<void> {
		if (Atomics.load(this.slots, Slot.Hidden) === 0) return;
		let waiting = true;
		const offered = new AbortController();
		this.renderer.keepOffered?.(offered.signal);
		const ended = new Promise<void>((resolve) => {
			this.endWait = () => {
				waiting = false;
				resolve();
			};
		});
		while (waiting && Atomics.load(this.slots, Slot.Hidden) !== 0)
			await Promise.race([animationFrame(), ended]);
		offered.abort();
		this.endWait = undefined;
		if (!waiting) this.renderer.giveUp?.();
	}

	/**
	 * Makes a new renderer on the canvas, tells the sketch thread to create every GPU object again,
	 * and starts a new loop. Returns false when the engine stopped meanwhile, or when no device
	 * started, which `reason` and `facts` explain to the page.
	 */
	private async restart(reason: string, facts: LossFacts): Promise<boolean> {
		try {
			this.renderer = await this.create();
		} catch (error) {
			this.end(`${reason}, and no new GPU device started: ${messageOf(error)}`, facts);
			return false;
		}
		this.live = this.renderer;
		this.deeds = noDeeds(true);
		if (this.stopped) return false;
		// The new device has built no pipeline, so its first frame counts as a first frame again: it
		// waits for its pipelines, and it draws at the asked render scale with every pass. The sketch
		// thread reads the epoch first, so this comes before it.
		Atomics.store(this.slots, Slot.PipelinesBuilt, 0);
		Atomics.store(this.slots, Slot.FramePipelinesBuilt, 0);
		// The new device gives its pipelines ids of its own and loads their files again.
		this.slots.fill(0, Slot.PipelineLost0, Slot.PipelinesLostWaiting + 1);
		Atomics.add(this.slots, Slot.GpuEpoch, 1);
		this.loop = this.run(this.renderer, this.shown);
		this.watch();
		return true;
	}

	/**
	 * Resolves once the frame to capture is on the canvas. In hold mode, that is the held frame,
	 * which the loop draws when first asked. A live loop first takes a frame after this call.
	 */
	async nextFrame(): Promise<void> {
		await (this.loop.drawHeld?.() ?? nextFrameTaken(this.slots));
	}

	/**
	 * Waits for the frame to capture, and gives what `take` reads of it from the renderer. A GPU that
	 * goes away before `take` ends leaves no picture, so the capture then waits for the new device
	 * and takes the next frame from there. It rejects with the loss when no new device starts.
	 */
	async capture<T>(take: (renderer: R) => Promise<T>): Promise<T> {
		for (;;) {
			await this.recovering;
			if (this.ended !== undefined) throw new GpuLostError(this.ended);
			await this.nextFrame();
			const { renderer } = this;
			try {
				return await take(renderer);
			} catch (error) {
				if (this.stopped || !(await isLost(renderer))) throw error;
			}
		}
	}

	/**
	 * Gives the GPU back while the page sits in the browser's back/forward cache: stops the loop and
	 * destroys the renderer, with its textures, buffers and device. A small device then has the
	 * room for the next page. Hold mode, and a drawing that makes a new device or has stopped, keep
	 * what they have. A recovery that waits for the player ends here: it holds no device, and the
	 * page's return makes one.
	 */
	enterPageCache(): void {
		if (!this.recovers || this.stopped || this.released) return;
		if (this.endWait) {
			this.released = true;
			this.endWait();
			return;
		}
		if (this.recovering) return;
		this.released = true;
		// The return is no loss, so it keeps the level that the sketch has by now.
		Atomics.store(this.slots, Slot.LossLevel, 0);
		this.loop.stop();
		this.live = undefined;
		this.renderer.destroy();
	}

	/**
	 * Takes a new renderer once the page shows again after `enterPageCache`, as a recovery from a GPU loss
	 * does: the sketch thread records a frame that creates every GPU object again. It counts no loss.
	 */
	leavePageCache(): Promise<void> {
		if (!this.released || this.stopped) return Promise.resolve();
		this.released = false;
		this.recovering = this.restart('the page came back from the back/forward cache', {
			cause: 'lost',
			losses: this.losses,
		}).then(() => undefined);
		void this.recovering.finally(() => {
			this.recovering = undefined;
		});
		return this.recovering;
	}

	/** Acts out a loss of the GPU, which the engine then recovers from as from a real one. */
	simulateLoss(): void {
		this.renderer.simulateLoss();
	}

	/**
	 * Stops drawing, and resolves once the renderer has given back the canvas and the GPU. A stop
	 * during a recovery first waits for the new renderer, so that no renderer takes the canvas
	 * after the stop.
	 */
	async stop(): Promise<void> {
		this.stopped = true;
		this.loop.stop();
		this.endWait?.();
		if (this.recovering) await this.recovering;
		const live = this.live;
		this.live = undefined;
		if (live) await releaseCanvas(live);
		this.release?.();
	}
}
