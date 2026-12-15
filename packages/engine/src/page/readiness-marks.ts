// The readiness marks of a start (D-436). At each step of a start, the page writes a data attribute
// with a fixed name on the engine's canvas, and a performance mark of the same name on the page's
// timeline, so a timing tool reads the start from the page alone, without knowing the app's UI.
// Each holds milliseconds from the page's navigation. The page writes each mark once per start:
// the steps of the threads come from the metrics header, which keeps their epoch times once per
// engine, and the page reads them in its check for the first frame and as each residency group's
// textures are resident. A scene swap therefore leaves the start's marks, and a new engine on the
// same canvas removes the marks of the engine before it.

import { now as hostNow, timeOrigin as hostTimeOrigin } from '../host/services/timers';
import type { MetricsReader } from '../shared/metrics';

/**
 * The steps of a start that the page marks, in the order of a start whose first frame waits for
 * its textures. Its pipelines and its uploads end after the setup, in either order. The scene
 * settles last, once the work after its first frame has ended.
 */
export const READINESS_MARKS = [
	'engine-start',
	'core-ready',
	'setup-start',
	'decode-done',
	'setup-end',
	'pipelines-ready',
	'upload-done',
	'textures-resident',
	'first-frame',
	'settled',
] as const;

/** One step of a start that the page marks. */
export type ReadinessMark = (typeof READINESS_MARKS)[number];

/** The canvas attribute of each mark. */
const ATTRIBUTES = Object.fromEntries(
	READINESS_MARKS.map((name) => [name, `data-null3d-${name}`]),
) as Record<ReadinessMark, string>;

/** The performance mark of each mark: its attribute's name without `data-`. */
const ENTRIES = Object.fromEntries(
	READINESS_MARKS.map((name) => [name, `null3d-${name}`]),
) as Record<ReadinessMark, string>;

/** The canvas attribute that holds how many pipelines the first frame built. */
export const PIPELINES_COUNT_ATTRIBUTE = 'data-null3d-pipelines-count';

/** The part of the canvas that the marks write on. */
type MarkedCanvas = Pick<Element, 'setAttribute' | 'removeAttribute'>;

/** A start's readiness marks, on its canvas and on the page's performance timeline. */
export class ReadinessMarks {
	private readonly written = new Set<ReadinessMark>();
	private countWritten = false;

	/**
	 * Takes the canvas for a start that began at `startedAt`, on the page's `hostNow()`
	 * clock. The marks of an engine before on the same canvas go first, so no mark of an older start
	 * stays beside the new start's.
	 */
	constructor(
		private readonly canvas: MarkedCanvas,
		startedAt: number,
	) {
		for (const name of READINESS_MARKS) canvas.removeAttribute(ATTRIBUTES[name]);
		canvas.removeAttribute(PIPELINES_COUNT_ATTRIBUTE);
		this.mark('engine-start', startedAt);
	}

	/**
	 * Writes a mark at `at`, on the page's `hostNow()` clock, unless this start wrote it
	 * already.
	 */
	mark(name: ReadinessMark, at: number): void {
		if (this.written.has(name)) return;
		this.written.add(name);
		this.canvas.setAttribute(ATTRIBUTES[name], at.toFixed(1));
		try {
			performance.mark(ENTRIES[name], { startTime: Math.max(0, at) });
		} catch {
			// A browser without the user timing marks still has the attribute.
		}
	}

	/**
	 * Writes each mark whose time the metrics header holds and that this start has not written. A
	 * call reads a few numbers and allocates nothing until it writes, so the page's check for the
	 * first frame runs it each animation frame until that frame.
	 */
	update(header: MetricsReader): void {
		this.epoch('setup-start', header.setupStart);
		this.epoch('decode-done', header.texturesDecodedTime);
		this.epoch('setup-end', header.setupEnd);
		this.epoch('pipelines-ready', header.warmUpEnd);
		if (!this.countWritten) {
			const count = header.firstFramePipelines;
			if (count !== null) {
				this.countWritten = true;
				this.canvas.setAttribute(PIPELINES_COUNT_ATTRIBUTE, String(count));
			}
		}
		this.epoch('upload-done', header.uploadDoneTime);
		this.epoch('textures-resident', header.texturesResidentTime);
		this.epoch('first-frame', header.firstFrameDoneTime);
	}

	/**
	 * The page's check for the first frame: writes the marks whose times the header holds, and
	 * tells whether the GPU has finished the first frame. It reads the first frame's time before it
	 * writes, so when it answers true, the first frame's mark is on the canvas, also when the thread
	 * that draws records that frame during the call.
	 */
	firstFrameDone(header: MetricsReader): boolean {
		const done = header.firstFrameDoneTime > 0;
		this.update(header);
		return done;
	}

	/** Writes a mark from an epoch time in milliseconds, which 0 leaves unset. */
	private epoch(name: ReadinessMark, epochMs: number): void {
		if (epochMs > 0) this.mark(name, epochMs - hostTimeOrigin());
	}
}
