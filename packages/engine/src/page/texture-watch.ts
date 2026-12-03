// A page-side watchdog of a setup's texture reports. The thread that loads reports each decode and
// upload, and the sketch thread marks a stage stalled when its counts stop moving. This watch fires
// when no report arrives at all, as when the thread that loads stops running: the page then warns
// rather than showing a texture bar that never moves. It ignores a hidden document, which gets no
// frames and no timers worth judging, and it stops when the textures are resident or the engine
// destroys its scene.

import { TEXTURE_STALL_SECONDS, type TextureProgressCurrent } from '../shared/texture-progress';

/** The milliseconds without a texture report after which the watch warns. */
const STALL_MS = TEXTURE_STALL_SECONDS * 1000;

/** How the watch warns and how it reads the document's visibility, for tests. */
export interface TextureLoadWatchOptions {
	/** Receives the warning. It logs with `console.warn` by default. */
	warn?(message: string): void;
	/** True while the document is hidden. It reads `document.visibilityState` by default. */
	hidden?(): boolean;
}

/**
 * Watches a setup's texture reports for a silence that lasts the stall period. A page creates one
 * for its engine, reports every texture stage to it, and stops it when the textures are resident or
 * the engine stops. A report that resumes after a warning arms the watch again.
 */
export class TextureLoadWatch {
	private timer: ReturnType<typeof setTimeout> | undefined;
	/** True once a texture report armed the watch. */
	private armed = false;
	private stopped = false;
	private current: TextureProgressCurrent | undefined;
	private readonly warn: (message: string) => void;
	private readonly hidden: () => boolean;
	/** True when the default `document` visibility drives the watch. */
	private readonly listens: boolean;
	private readonly onVisibility = () => this.arm();

	constructor(options: TextureLoadWatchOptions = {}) {
		this.warn = options.warn ?? ((message) => console.warn(message));
		const readsDocument = options.hidden === undefined;
		this.listens = readsDocument && typeof document !== 'undefined';
		this.hidden =
			options.hidden ??
			(() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
		if (this.listens) document.addEventListener('visibilitychange', this.onVisibility);
	}

	/** Notes a texture report, which resets the watch. */
	report(current?: TextureProgressCurrent): void {
		if (this.stopped) return;
		this.armed = true;
		this.current = current;
		this.arm();
	}

	/** Stops the watch for good: the textures are resident, or the engine stopped. */
	stop(): void {
		if (this.stopped) return;
		this.stopped = true;
		this.clear();
		if (this.listens) document.removeEventListener('visibilitychange', this.onVisibility);
	}

	/** Starts the silence timer while the watch is armed and the document is visible. */
	private arm(): void {
		this.clear();
		if (this.stopped || !this.armed || this.hidden()) return;
		const timer = setTimeout(() => {
			this.timer = undefined;
			if (this.stopped || this.hidden()) return;
			this.warn(this.message());
		}, STALL_MS);
		// A watch that waits on no frame must not hold a test process open.
		(timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
		this.timer = timer;
	}

	/** The warning that names the texture that the last report waited for. */
	private message(): string {
		const address = this.current?.address;
		return address === undefined
			? `The texture load reported nothing for ${TEXTURE_STALL_SECONDS} seconds.`
			: `The texture load reported nothing for ${TEXTURE_STALL_SECONDS} seconds while ${address} waits.`;
	}

	/** Stops the silence timer without stopping the watch. */
	private clear(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = undefined;
	}
}
