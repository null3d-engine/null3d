// The start's pipeline builds as a progress stage: how many of the pipelines that started to build
// since the engine core loaded are built. The thread that draws publishes how many started and how
// many still build with each frame, and the page reads both once each animation frame while the
// start runs. The setup's warm-up and the first frame build most of them, and the scene's later
// objects build the rest before it settles, so a loading screen can count this wait rather than
// hold its bar still.

import { logError } from '../host/services/log';
import { requestFrame } from '../host/services/timers';
import { Slot } from '../shared/control';

/** Receives the built and the started pipelines whenever either changes. */
export type PipelineReporter = (done: number, total: number) => void;

/**
 * Follows the pipeline builds of a start. The page starts it once the engine core has loaded and
 * ends it once the scene has settled, which sends a last report with every pipeline built, or when
 * the engine stops. A frame with no change reads two atomic slots and compares two numbers.
 */
export class PipelineProgress {
	private running = false;
	/** The builds that had started before this start, which it does not count. */
	private base = 0;
	private done = 0;
	private total = 0;

	constructor(
		private readonly slots: Int32Array,
		private readonly report: PipelineReporter,
		private readonly frame: (tick: () => void) => void = requestFrame,
	) {}

	/** Starts to follow the builds from now. */
	start(): void {
		if (this.running) return;
		this.running = true;
		this.base = Atomics.load(this.slots, Slot.PipelinesStarted);
		this.done = 0;
		this.total = 0;
		this.frame(this.tick);
	}

	/** Ends the stage with every started pipeline built, as a scene that settled has them. */
	finish(): void {
		if (!this.running) return;
		this.read();
		this.running = false;
		if (this.total > 0 && this.done < this.total) this.send(this.total, this.total);
	}

	/** Stops following the builds with no last report, as a stop or a failure does. */
	stop(): void {
		this.running = false;
	}

	/** Reads the builds once a frame while the start runs. */
	private readonly tick = (): void => {
		if (!this.running) return;
		if (Atomics.load(this.slots, Slot.Running) === 0) {
			this.running = false;
			return;
		}
		this.read();
		this.frame(this.tick);
	};

	/** Reports the builds when they changed. The built count never falls, and never passes the total. */
	private read(): void {
		const total = Math.max(this.total, Atomics.load(this.slots, Slot.PipelinesStarted) - this.base);
		const pending = Atomics.load(this.slots, Slot.PipelinesPending);
		const done = Math.min(total, Math.max(this.done, total - pending));
		if (total === this.total && done === this.done) return;
		this.send(done, total);
	}

	private send(done: number, total: number): void {
		this.done = done;
		this.total = total;
		try {
			this.report(done, total);
		} catch (error) {
			logError(error);
		}
	}
}
