// Finds a change of the scene as a whole, as a level that loads in place of another makes, for the
// bounce light's verdict (`bounce-verdict.ts`), which measures again after one. It loads with the
// verdict's code, only where the verdict decides, and counts the scene's live objects when it
// starts to follow the scene.

/** What follows the objects and batches of a scene that come and go. */
export interface SceneWatcher {
	add(item: object): void;
	remove(item: object): void;
}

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
export class SceneComposition implements SceneWatcher {
	/** Each object's number, in the order that they came. */
	private readonly serials = new WeakMap<object, number>();
	/** The objects made so far, which numbers each one, and those alive. */
	private made = 0;
	private live = 0;
	/** The objects made and alive at the mark, and those of them gone since. */
	private markedMade = 0;
	private markedLive = 0;
	private gone = 0;
	private markedOnce = false;

	/** Notes an object that comes. */
	add(item: object): void {
		this.serials.set(item, this.made++);
		this.live++;
	}

	/** Notes an object going. One that never came counts nothing. */
	remove(item: object): void {
		const serial = this.serials.get(item);
		if (serial === undefined) return;
		this.serials.delete(item);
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

/** One object or batch of a scene's slot tables, live until its destroy. */
interface SceneItem {
	readonly destroyedFrame: number;
}

/** The scene whose objects and batches a composition follows. */
export interface ComposedScene {
	/** Every object slot and every batch slot: undefined where none lives, a batch in several. */
	readonly lightingObjects: readonly (SceneItem | undefined)[];
	readonly lightingBatches: readonly (SceneItem | undefined)[];
	watcher: SceneWatcher | undefined;
}

/**
 * Starts to follow the objects and batches of `scene` that come and go, and returns the count. It
 * counts those alive first, in the order of their slots. Their order among themselves never
 * matters, since a mark holds them all, and the first check marks the scene before it compares.
 * So the count finds the same changes as one that followed the scene from its first object.
 */
export function followComposition(scene: ComposedScene): SceneComposition {
	const composition = new SceneComposition();
	const items = new Set([...scene.lightingObjects, ...scene.lightingBatches]);
	for (const item of items)
		if (item !== undefined && item.destroyedFrame === -1) composition.add(item);
	scene.watcher = composition;
	return composition;
}
