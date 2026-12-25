// Whether the engine has a GPU to draw with, and the handlers that hear each change. The page and
// the thread that runs the sketch each keep one.

import type { QualityPreset } from '../quality/presets';

/**
 * What `onGpuChange` handlers hear: `lost` when the GPU went away, and `ready` once the GPU has
 * finished the first frame after it.
 *
 * @category api/engine
 */
export type GpuState = 'lost' | 'ready';

/**
 * Why the engine ended after a lost GPU, as {@link EngineError.gpu} gives it at E1302. The figures come
 * from this device, at the last loss.
 *
 * @category api/engine
 */
export interface GpuLoss {
	/**
	 * `too-heavy` when this GPU cannot draw the scene: it was lost again after a start at the lowest
	 * quality level, while it had worked on one frame for a second or longer. `lost` for any other
	 * end, such as a browser that gives no new GPU device.
	 */
	cause: 'too-heavy' | 'lost';
	/** How often the GPU was lost since the engine started. */
	losses: number;
	/**
	 * The longest time that the GPU had a frame that it did not finish before the last loss, in ms. It
	 * includes the frame's wait behind an earlier one, so the frame itself took at most this long. It
	 * is missing when the GPU had no such frame, or when the player was away.
	 */
	milliseconds?: number;
	/** The quality preset at the last loss. */
	preset: QualityPreset;
	/** The render scale at the last loss: the drawn share of the canvas's width and height. */
	renderScale: number;
}

/**
 * What the thread that draws knows of the losses. The page adds the rest. `readOldPieces` is true
 * when a lost device had read shaders kept from an earlier start.
 */
export type LossFacts = Pick<GpuLoss, 'cause' | 'losses' | 'milliseconds'> & {
	readOldPieces?: true;
};

/** A handler of `onGpuChange`. */
export type GpuChangeHandler = (state: GpuState) => void;

/** Keeps the GPU's state on one thread, and tells the handlers of each change once. */
export class GpuWatch {
	private state: GpuState = 'ready';
	private readonly handlers = new Set<GpuChangeHandler>();

	/** `report` hears what a handler threw. The other handlers and the engine go on. */
	constructor(private readonly report: (error: unknown) => void) {}

	/** Tells the handlers of `state`, unless it is the state that they heard last. */
	change(state: GpuState): void {
		if (state === this.state) return;
		this.state = state;
		// A copy, so a handler that a handler adds does not hear this change a second time.
		for (const handler of [...this.handlers]) this.tell(handler);
	}

	/**
	 * Adds `handler`, which hears `lost` soon after this call when the GPU is away. Returns a
	 * function that removes it.
	 */
	onChange(handler: GpuChangeHandler): () => void {
		this.handlers.add(handler);
		// After this call returns, so the handler can already use the function that removes it.
		if (this.state === 'lost')
			void Promise.resolve().then(() => {
				if (this.state === 'lost') this.tell(handler);
			});
		return () => this.handlers.delete(handler);
	}

	/** Removes every handler, as a scene swap does for the old scene's. */
	clear(): void {
		this.handlers.clear();
	}

	private tell(handler: GpuChangeHandler): void {
		if (!this.handlers.has(handler)) return;
		try {
			handler(this.state);
		} catch (error) {
			this.report(error);
		}
	}
}
