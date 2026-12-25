// Finds a change of the scene as a whole, as a level that loads in place of another makes, for the
// bounce light's verdict (`bounce-verdict.ts`), which measures again after one. The scene counts
// its objects here on every device, and the verdict's own code loads only where it decides.

/**
 * The share of the objects alive at the last mark that must be gone, or the share of them that new
 * objects must outnumber, for the scene to have changed as a whole, as a level that loads in
 * place of another does.
 */
export const SCENE_GONE_SHARE = 0.5;
export const SCENE_NEW_SHARE = 1;

/**
 * The fewest objects that a change of the scene as a whole moves, so that one object that comes or
 * goes never counts as one, even in a scene of one object.
 */
export const SCENE_CHANGE_LEAST = 2;

/**
 * Counts the objects that come and go against those alive at a mark, to find a change of the scene
 * as a whole: more than half of the marked objects gone, or more new objects than marked ones, and
 * at least two either way. The verdict marks the scene that it measured, and each change found
 * moves the mark. Objects that come and go between two marks, such as shots and effects, count for
 * nothing once they are gone. Each step costs a compare.
 */
export class SceneComposition {
	/** The objects made so far, which numbers each one, and those alive. */
	private made = 0;
	private live = 0;
	/** The objects made and alive at the mark, and those of them gone since. */
	private markedMade = 0;
	private markedLive = 0;
	private gone = 0;
	private markedOnce = false;

	/** Notes an object that comes, and returns its number, which `remove` takes back. */
	add(): number {
		this.live++;
		return this.made++;
	}

	/** Notes the object numbered `serial` going. */
	remove(serial: number): void {
		this.live--;
		if (serial < this.markedMade) this.gone++;
	}

	/**
	 * True when the scene changed as a whole since the mark, which then moves to the scene as it
	 * stands. The first call marks the scene as it stands and finds no change.
	 */
	changedAsWhole(): boolean {
		const marked = this.markedLive;
		const fresh = this.live - (marked - this.gone);
		const changed =
			this.markedOnce &&
			((this.gone >= SCENE_CHANGE_LEAST && this.gone > marked * SCENE_GONE_SHARE) ||
				(fresh >= SCENE_CHANGE_LEAST && fresh > marked * SCENE_NEW_SHARE));
		if (changed || !this.markedOnce) this.mark();
		return changed;
	}

	/** Marks the scene as it stands, as the verdict does once it measured the scene. */
	mark(): void {
		this.markedOnce = true;
		this.markedMade = this.made;
		this.markedLive = this.live;
		this.gone = 0;
	}
}
