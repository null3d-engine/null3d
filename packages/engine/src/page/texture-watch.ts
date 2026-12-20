// A page-side watchdog of the texture reports. The page arms it when a start or a swap begins, so it
// warns when the thread that loads never reports, and when its reports stop. After residency, only a
// residency group with work left keeps it armed, and the group's report of its finished work ends
// that. The sketch thread marks a stage stalled when the stage's own counts stop moving; this watch
// covers the case where no report arrives at all. It ignores a hidden document, which gets no frames
// and no timers worth judging. A destroy stops it for good.

import {
	documentVisibilityHidden,
	hasDocument,
	observeDocumentVisibility,
} from '../host/services/dom';
import { logWarn } from '../host/services/log';
import { clearTimeout, setTimeout } from '../host/services/timers';
import {
	TEXTURE_STALL_SECONDS,
	type TextureProgressCurrent,
	type TextureWaitReason,
} from '../shared/texture-progress';

/** The milliseconds without a texture report after which the watch warns. */
const STALL_MS = TEXTURE_STALL_SECONDS * 1000;

/** What an item that a report named waited for, as the warning says it. */
const WAITS: Record<TextureWaitReason, string> = {
	turn: 'its turn behind an earlier residency group',
	load: 'its file to download and parse',
	decode: 'its data to download and decode',
	upload: 'its first map to upload',
	'first-frame': 'the first frame before its full chain uploads',
	'full-chain': 'its full chain to upload',
};

/** How the watch warns and how it reads the document's visibility, for tests. */
export interface TextureLoadWatchOptions {
	/** Receives the warning. It logs with `console.warn` by default. */
	warn?(message: string): void;
	/** True while the document is hidden. It reads `document.visibilityState` by default. */
	hidden?(): boolean;
}

/**
 * Watches the texture load for a silence that lasts the stall period. A page creates one for its
 * engine, arms it as each start or swap begins, reports every texture stage to it, and tells it
 * when the textures of the start are resident. It stays armed while the start runs, or while any
 * residency group reports work left. A report that resumes after a warning arms the watch again,
 * and a report keeps the last item that it named.
 */
export class TextureLoadWatch {
	private timer: ReturnType<typeof setTimeout> | undefined;
	/** True from a start or a swap until its textures are resident. */
	private starting = false;
	/** The residency groups whose last report gave work left. */
	private readonly open = new Set<string>();
	private destroyed = false;
	private current: TextureProgressCurrent | undefined;
	private readonly warn: (message: string) => void;
	private readonly hidden: () => boolean;
	/** Stops the document visibility listener, when the default visibility drives the watch. */
	private readonly stopVisibility: (() => void) | undefined;
	private readonly onVisibility = () => this.arm();

	constructor(options: TextureLoadWatchOptions = {}) {
		this.warn = options.warn ?? ((message) => logWarn(message));
		this.hidden = options.hidden ?? (() => hasDocument() && documentVisibilityHidden());
		this.stopVisibility =
			options.hidden === undefined && hasDocument()
				? observeDocumentVisibility(this.onVisibility)
				: undefined;
	}

	/** Arms the watch as a start or a swap begins, with no item named yet. */
	begin(): void {
		if (this.destroyed) return;
		this.starting = true;
		this.open.clear();
		this.current = undefined;
		this.arm();
	}

	/**
	 * Notes a texture report of a residency group, which resets the watch and names the item that
	 * waits. A share of done work below 1, or none, keeps the group open; a share of 1 closes it.
	 */
	report(group: string, fraction: number | undefined, current?: TextureProgressCurrent): void {
		if (this.destroyed) return;
		if (fraction === 1) this.open.delete(group);
		else this.open.add(group);
		// A report with no waiting item keeps the last name, so the warning can still name one.
		if (current !== undefined && current.address.length > 0) this.current = current;
		this.arm();
	}

	/**
	 * Notes the residency of the start, which every group then known has reached, so only a later
	 * report of work left arms the watch again.
	 */
	resident(): void {
		this.starting = false;
		this.open.clear();
		this.clear();
	}

	/** Stops the watch for good: the engine destroyed its scene. */
	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.starting = false;
		this.open.clear();
		this.clear();
		this.stopVisibility?.();
	}

	/** Starts the silence timer while the watch is armed and the document is visible. */
	private arm(): void {
		this.clear();
		if (this.destroyed || !(this.starting || this.open.size > 0) || this.hidden()) return;
		const timer = setTimeout(() => {
			this.timer = undefined;
			if (this.destroyed || this.hidden()) return;
			this.warn(this.message());
		}, STALL_MS);
		// A watch that waits on no frame must not hold a test process open.
		(timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
		this.timer = timer;
	}

	/** The warning that names the item that the last report waited for, and what it waited for. */
	private message(): string {
		const current = this.current;
		const silence = `The texture load reported nothing for ${TEXTURE_STALL_SECONDS} seconds`;
		if (current === undefined)
			return `${silence}. The thread that loads may be blocked: check the console of the sketch's worker.`;
		return `${silence}. The last report named ${current.address}, which waited for ${WAITS[current.reason]}. The thread that loads may be blocked: check the console of the sketch's worker.`;
	}

	/** Stops the silence timer without disarming the watch. */
	private clear(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = undefined;
	}
}
