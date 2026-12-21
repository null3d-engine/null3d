// Says what follows a loss of the GPU: a new start at the same quality level, one at the lowest level,
// or the end. It judges a loss by what the lost device had done. A device that held its picture for a
// while was fine, so its loss has a cause outside the scene. A device that never finished a frame that
// it got most likely hangs at the scene's own work, which a smaller picture may avoid (D-485).

/** How long a picture has to hold for its device to count as a good one, in ms. */
export const HELD_MS = 60_000;
/** The losses without a held picture at which the engine ends. */
export const LAST_LOSS = 3;
/**
 * The losses, close together in time, from which a new start takes the lowest level, held pictures or
 * not. At the lowest level, long work then ends the engine.
 */
export const REPEATED_LOSSES = 3;
/** Losses no further apart than this, in ms, are close together. */
export const REPEAT_MS = 600_000;
/**
 * The time, in ms, from which a frame that the GPU had at its loss speaks against the scene. Drivers
 * that end work that runs too long do so at about twice this time (D-485).
 */
export const LONG_WORK_MS = 1000;

/** What a device had done when it was lost. All times are in ms on one clock. */
export interface LostDevice {
	/** When it was lost. */
	at: number;
	/** True when it had got a frame to draw. */
	sent: boolean;
	/** When it finished its first frame, if it ever did. */
	finishedAt?: number;
	/** True when the player was away at the loss, or was back and had seen no finished frame yet. */
	away: boolean;
	/** When the governor raised the level that an earlier loss had lowered, if it did. */
	raisedAt?: number;
	/**
	 * The longest time that it had a frame without a proof that it finished it, or undefined when it
	 * had none, or when the player was away since then.
	 */
	worked?: number;
}

/** True when the lost device had a frame for so long that the scene is the likely cause. */
export function workedLong({ worked }: LostDevice): boolean {
	return worked !== undefined && worked >= LONG_WORK_MS;
}

/** What the engine does after a loss. */
export type AfterLoss = 'same' | 'lowest' | 'end';

/** The losses of one engine, in the order in which they came. */
export class LossRule {
	/** The losses in a row whose device did not hold its picture. */
	count = 0;
	/** True while the level is the lowest one because of a loss. */
	lowest = false;
	/** True once the governor may no longer raise the level that a loss lowered. */
	fixed = false;
	/** True when the last `next` ended the engine behind long work at the lowest level. */
	heavy = false;
	private recent: number[] = [];
	/** The losses in a row that each came within `REPEAT_MS` of the one before. */
	private chain = 0;

	/** Counts a loss and says what follows it. */
	next(device: LostDevice): AfterLoss {
		const { at, sent, finishedAt, away, raisedAt } = device;
		const finished = finishedAt !== undefined;
		const raised = this.lowest && raisedAt !== undefined;
		if (finished && away) {
			// The next device starts at the raised level.
			if (raised) this.lowest = false;
			return 'same';
		}
		this.recent = this.recent.filter((time) => at - time < REPEAT_MS);
		this.chain = this.recent.length > 0 ? this.chain + 1 : 1;
		this.recent.push(at);
		if (raised && at - raisedAt < HELD_MS) this.fixed = true;
		const held = finished && at - finishedAt >= HELD_MS;
		this.count = held ? 0 : this.count + 1;
		const hungAtLowest = !finished && sent && this.lowest;
		// Pictures that hold for a minute or so and end again, at the lowest level too. Short work at the
		// loss means another cause, and the game goes on.
		const heavyAtLowest =
			this.lowest && !raised && this.chain >= REPEATED_LOSSES && workedLong(device);
		this.heavy = heavyAtLowest;
		if (this.count >= LAST_LOSS || hungAtLowest || heavyAtLowest) return 'end';
		const lower = !held || this.recent.length >= REPEATED_LOSSES || this.fixed;
		// A raise that held for a while has ended the lowest level, so the next loss may lower it again.
		if (lower) this.lowest = true;
		else if (raised) this.lowest = false;
		return lower ? 'lowest' : 'same';
	}

	/**
	 * How the loss reads in the engine's message: how often the GPU was lost and whether the lowest
	 * level was tried. A picture that held for a minute starts the count again, so an end behind
	 * long work at the lowest level that follows one gives the total losses instead.
	 */
	lossDetail(losses: number): string {
		const tried = this.lowest ? ', also after a start for the lowest quality level' : '';
		if (this.heavy && this.count === 0) return `was lost ${losses} times${tried}`;
		return `was lost ${this.count} times in a row before a picture held for a minute${tried}`;
	}
}
