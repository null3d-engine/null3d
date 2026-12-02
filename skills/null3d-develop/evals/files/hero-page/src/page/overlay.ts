// The contract for a stop's page-side part: HTML over the canvas that follows the scene, such as
// the thread strip, the split's tags, the park's labels, the preset bands and the agent's
// terminal. The page owns the DOM, so these run on the main thread, and they talk to their stage
// in the sketch through messages.
import type { Engine } from '@null3d/engine';
import type { Mode } from '../lib/types.ts';

export interface OverlayEnv {
	/** The running engine, or null while it starts or when the page shows its poster. */
	engine: () => Engine | null;
	/** The sticky stage that holds the canvas; overlays add their elements here. */
	stage: HTMLElement;
	mode: Mode;
	reducedMotion: () => boolean;
	/** Sends a message to the named stage in the sketch. */
	send(stage: string, type: string, data?: unknown): void;
}

export interface Overlay {
	/** Each animation frame, with how far each stop is on screen and the scroll position. */
	update(presence: Float32Array, u: number, now: number): void;
	/** Every message from the sketch, for the overlay to pick its own. */
	message?(type: string, data: unknown): void;
}

export type OverlayFactory = (env: OverlayEnv) => Overlay;
