/**
 * Whether the screen-space bounce light shows, on a device that keeps the 8-bit path only for MSAA,
 * such as compatibility mode (D-499). The preset's bounce light moves such a device to HDR color
 * with FXAA. Once the scene has loaded and drawn in HDR color for a while, the GPU measures what
 * the bounce light adds over a few frames. Where it adds nothing that the picture shows, the
 * device goes back to the 8-bit path with MSAA, and the bounce light, which that path cannot draw,
 * stays out. Where one frame shows it, the device keeps HDR color for the engine's life.
 *
 * The verdict never moves back and forth on one scene: a scene whose bounce light shows in any
 * measured frame keeps HDR color for good, and a scene found negligible is measured again only
 * after a change that can move its bounce light, once the scene then stays the same for the
 * settle frames. Such a change is a setting that the light reads, a light, the environment or the
 * sky that comes, goes or changes, or a change of the scene as a whole (`SceneComposition`); an
 * object that comes or goes on its own is none. A scene that changes all the time is never
 * measured again, and keeps MSAA.
 */

/** One frame's measure of the bounce light, as the GPU counts it on the screen texture's grid. */
export interface BounceMeasure {
	/** Texels where the bounce light changes the picture by more than the measure's floor. */
	counted: number;
	/** The texels that the measure read: 0 for a frame that drew no bounce light. */
	texels: number;
}

/**
 * The largest share of the measured texels that the bounce light may change for its light to count
 * as negligible.
 */
export const NEGLIGIBLE_SHARE = 0.001;

/** The measured frames that must all find the bounce light negligible before the device moves back. */
export const MEASURED_FRAMES = 4;

/**
 * The frames that the scene must stay loaded, with the same lighting, and in HDR color, before the
 * measure starts: what lights the scene has arrived, and no frame of the switch to HDR color
 * counts.
 */
export const SETTLE_FRAMES = 30;

/**
 * Where the verdict stands:
 * - `waiting`: the scene has not stayed the same in HDR color for long enough, so the bounce light
 *   draws in HDR color with FXAA while it settles.
 * - `measuring`: the GPU measures the frames that draw the bounce light.
 * - `shows`: a measured frame showed the bounce light, so HDR color stays for the engine's life.
 * - `negligible`: every measured frame found it negligible, so the device draws with MSAA on the
 *   8-bit path, without the bounce light.
 */
export type BounceVerdictState = 'waiting' | 'measuring' | 'shows' | 'negligible';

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

/** What a frame tells the verdict. */
export interface BounceFrameFacts {
	/** A key that changes with each change that can move the bounce light. */
	lighting: string;
	/** True while nothing that the scene draws still loads. */
	loaded: boolean;
	/** True while the frame draws in HDR color, so the bounce light can draw. */
	hdr: boolean;
}

/** True when `measure` changes no more than the negligible share of the texels that it read. */
export function negligible(measure: BounceMeasure): boolean {
	return measure.counted <= measure.texels * NEGLIGIBLE_SHARE;
}

/** The verdict on the bounce light of one engine, from the facts of each frame and the measures. */
export class BounceVerdict {
	state: BounceVerdictState = 'waiting';
	/** The lighting that the frames so far had, and how many frames in a row stayed settled. */
	private lighting = '';
	private settled = 0;
	/** The measured frames that found the bounce light negligible since the measure started. */
	private quiet = 0;
	/** True once a scene found negligible changed its lighting, so it is measured again. */
	private changed = false;

	/** Notes a frame with `facts`. Returns true while the frame should be measured. */
	frame(facts: BounceFrameFacts): boolean {
		if (facts.lighting !== this.lighting) {
			this.lighting = facts.lighting;
			this.settled = 0;
			if (this.state === 'negligible') this.changed = true;
			else if (this.state === 'measuring') this.restart();
		}
		// A scene found negligible draws on the 8-bit path, so only its loading holds its settling.
		const holds = !facts.loaded || (this.state !== 'negligible' && !facts.hdr);
		if (holds) {
			this.settled = 0;
			if (this.state === 'measuring') this.restart();
			return false;
		}
		this.settled++;
		if (this.settled < SETTLE_FRAMES) return false;
		if (this.state === 'negligible' && this.changed) {
			// The device moves to HDR color, which the settle frames then wait for again.
			this.changed = false;
			this.settled = 0;
			this.state = 'waiting';
			return false;
		}
		if (this.state === 'waiting') this.state = 'measuring';
		return this.state === 'measuring';
	}

	/**
	 * Takes one frame's measure, while measuring. A frame that drew no bounce light counts for
	 * nothing, so a measure that starts before the bounce light's pipelines are built waits for them.
	 */
	take(measure: BounceMeasure): void {
		if (this.state !== 'measuring' || measure.texels === 0) return;
		if (!negligible(measure)) {
			this.state = 'shows';
			return;
		}
		this.quiet++;
		if (this.quiet >= MEASURED_FRAMES) this.state = 'negligible';
	}

	/**
	 * Decides on one measure of a held frame, which every run of the same held frames draws alike,
	 * so the verdict is the same on every run.
	 */
	decideHeld(measure: BounceMeasure): void {
		this.state = negligible(measure) ? 'negligible' : 'shows';
		this.changed = false;
	}

	/** True while the device should draw in HDR color for the bounce light. */
	get drawsHdr(): boolean {
		return this.state !== 'negligible';
	}

	/** True until the verdict is reached: the device may still move between its two outputs. */
	get open(): boolean {
		return this.state === 'waiting' || this.state === 'measuring';
	}

	/** Starts the wait over, after a change or a frame that cannot be measured. */
	private restart(): void {
		this.state = 'waiting';
		this.quiet = 0;
	}
}
