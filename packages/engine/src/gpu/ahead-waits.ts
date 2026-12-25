// The pipelines that the lists building other presets ahead asked for, outside a stall's hold,
// that still build, so the calibration can tell when one preset's builds ahead have ended.
import { frameAfter } from '../shared/control';

/** Each such pipeline, by id, with the frame of the first list building ahead that asked for it. */
export class AheadWaits {
	private readonly frames = new Map<number, number>();

	/** Notes each of `ids` under `frame`, unless an older list asked for it already. */
	note(ids: Iterable<number>, frame: number): void {
		for (const id of ids) if (!this.frames.has(id)) this.frames.set(id, frame);
	}

	/**
	 * The oldest frame with a pipeline that `builds` finds still building, or 0, after `older`,
	 * an oldest frame found before. It forgets each pipeline that has built or failed.
	 */
	oldest(builds: (id: number) => boolean, older = 0): number {
		let oldest = older;
		for (const [id, frame] of this.frames) {
			if (!builds(id)) this.frames.delete(id);
			else if (oldest === 0 || frameAfter(oldest, frame)) oldest = frame;
		}
		return oldest;
	}
}
