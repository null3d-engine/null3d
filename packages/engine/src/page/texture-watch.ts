// A page-side watchdog of a setup's texture reports. The page arms it when a start or a swap
// begins, so it warns when the thread that loads never reports, and when its reports stop. The
// sketch thread marks a stage stalled when the stage's own counts stop moving; this watch covers the
// case where no report arrives at all. It ignores a hidden document, which gets no frames and no
// timers worth judging. Residency disarms it, and a swap arms it again, while a destroy stops it
// for good.

import { logWarn } from '../host/services/log';
import { clearTimeout, setTimeout } from '../host/services/timers';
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
 * Watches a start or a swap for a silence that lasts the stall period. A page creates one for its
 * engine, arms it as each start or swap begins, reports every texture stage to it, and disarms it
 * when the textures are resident. A report that resumes after a warning arms the watch again, and a
 * report keeps the last texture that it named.
 */
export class TextureLoadWatch {
	private timer: ReturnType<typeof setTimeout> | undefined;
	/** True while a start or a swap expects texture reports. */
	private armed = false;
	private destroyed = false;
	private current: TextureProgressCurrent | undefined;
	private readonly warn: (message: string) => void;
	private readonly hidden: () => boolean;
	/** True when the default `document` visibility drives the watch. */
	private readonly listens: boolean;
	private readonly onVisibility = () => this.arm();

	constructor(options: TextureLoadWatchOptions = {}) {
		this.warn = options.warn ?? ((message) => logWarn(message));
		const readsDocument = options.hidden === undefined;
		this.listens = readsDocument && typeof document !== 'undefined';
		this.hidden =
			options.hidden ??
			(() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
		if (this.listens) document.addEventListener('visibilitychange', this.onVisibility);
	}

	/** Arms the watch as a start or a swap begins, with no texture named yet. */
	begin(): void {
		if (this.destroyed) return;
		this.armed = true;
		this.current = undefined;
		this.arm();
	}

	/** Notes a texture report, which resets the watch and names the texture that waits. */
	report(current?: TextureProgressCurrent): void {
		if (this.destroyed) return;
		this.armed = true;
		// A report with no waiting texture keeps the last name, so the warning can still name one.
		if (current !== undefined && current.address.length > 0) this.current = current;
		this.arm();
	}

	/** Disarms the watch at residency: a later start or swap arms it again. */
	resident(): void {
		this.armed = false;
		this.clear();
	}

	/** Stops the watch for good: the engine destroyed its scene. */
	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.armed = false;
		this.clear();
		if (this.listens) document.removeEventListener('visibilitychange', this.onVisibility);
	}

	/** Starts the silence timer while the watch is armed and the document is visible. */
	private arm(): void {
		this.clear();
		if (this.destroyed || !this.armed || this.hidden()) return;
		const timer = setTimeout(() => {
			this.timer = undefined;
			if (this.destroyed || this.hidden()) return;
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

	/** Stops the silence timer without disarming the watch. */
	private clear(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = undefined;
	}
}
