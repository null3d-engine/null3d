/**
 * Whether the screen-space bounce light shows, on a device that keeps the 8-bit path only for MSAA,
 * such as compatibility mode (D-499). The preset's bounce light moves such a device to HDR color
 * with FXAA. Once the scene has loaded and drawn in HDR color for a while, the GPU measures what
 * the bounce light adds over a few frames. Where it adds nothing that the picture shows, the
 * device goes back to the 8-bit path with MSAA, and the bounce light, which that path cannot draw,
 * stays out. Where one frame shows it, the device keeps HDR color for the engine's life.
 *
 * A measure shows FXAA while it runs, so the verdict measures again only what can have changed
 * the bounce light, and only once that change has held. A scene found negligible is measured
 * again after a change of its lighting state (the lights that give light, the environment, the
 * background or the sky layer), of the scene as a whole (`SceneComposition`), or of the view as a
 * whole (the core's `bounceViewChanged`), once the new state has held for `RESETTLE_MS` and
 * `MEASURE_GAP_MS` has passed since the last measure ended. A change of the engine's settings
 * that the light reads (the preset, the bounce light's setting, the probe grid or the screen's
 * light) is a deliberate step that never flashes, and it builds pipelines, so it is measured
 * again at once, as soon as the settle frames allow, and its builds land with the step.
 * An object that comes or goes on its own changes none of it, and a light that flashes for less
 * than the hold never starts a measure. The verdict keeps the lighting states found negligible in
 * the scene and view as they stand, so a light that turns off and on again measures each state
 * once. A change during a measure that starts again ends it, and the device goes back to MSAA. A
 * scene that changes all the time is never measured again, and keeps MSAA.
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
 * The milliseconds that a new lighting state, scene or view must hold before a scene found
 * negligible is measured again. A muzzle flash, a hit flash or a camera's cut lasts a fraction of
 * this, so it never starts a measure, and a lamp that stays on has its verdict within about two
 * seconds: this hold, the settle frames and the measured frames.
 */
export const RESETTLE_MS = 1000;

/**
 * The least milliseconds from the end of one measure to the start of the next. A measure shows
 * FXAA for about a second, the settle frames and the measured frames at 30 to 60 frames a second,
 * so a page whose view or lighting changes all the time draws with FXAA at most about a tenth of
 * the time.
 */
export const MEASURE_GAP_MS = 10_000;

/**
 * The lighting states found negligible that the verdict keeps for the scene and view as they
 * stand. A new state past them takes the place of the oldest, as a page that makes new lights all
 * the time would need, and the gap still holds its measures apart. A change of the scene or the
 * view as a whole forgets them all.
 */
export const NEGLIGIBLE_STATES = 32;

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
	/** A key of the engine's settings that the bounce light reads. */
	settings: string;
	/** A key of the scene's lighting state. */
	lighting: string;
	/** A count that rises with each change of the scene or the view as a whole. */
	scene: number;
	/** True while nothing that the scene draws still loads. */
	loaded: boolean;
	/** True while the frame draws in HDR color, so the bounce light can draw. */
	hdr: boolean;
	/** The frame's time in milliseconds, on a clock that never goes back. */
	now: number;
}

/** True when `measure` changes no more than the negligible share of the texels that it read. */
export function negligible(measure: BounceMeasure): boolean {
	return measure.counted <= measure.texels * NEGLIGIBLE_SHARE;
}

/** The verdict on the bounce light of one engine, from the facts of each frame and the measures. */
export class BounceVerdict {
	state: BounceVerdictState = 'waiting';
	/** The settings, the lighting and the scene that the frames so far had, and when they started. */
	private settings = '';
	private lighting = '';
	private scene = -1;
	private since = 0;
	/** The settings and the lighting as one key, the key that a negligible verdict keeps. */
	private key = ' ';
	/**
	 * True when the settings stepped to a state not found negligible since the last measure ended,
	 * so the next measure starts at once.
	 */
	private stepped = false;
	/** The frames in a row that the measure's wait has settled for, in HDR color. */
	private settled = 0;
	/** The measured frames that found the bounce light negligible since the measure started. */
	private quiet = 0;
	/** True while the wait or the measure is one of a scene found negligible before. */
	private again = false;
	/** When the last measure ended, and the latest frame's time. */
	private ended = Number.NEGATIVE_INFINITY;
	private now = 0;
	/** The lighting states found negligible in the scene and the view as they stand. */
	private readonly quietStates = new Set<string>();

	/** Notes a frame with `facts`. Returns true while the frame should be measured. */
	frame(facts: BounceFrameFacts): boolean {
		this.now = facts.now;
		const stepped = facts.settings !== this.settings;
		const keyed = stepped || facts.lighting !== this.lighting;
		if (keyed) {
			this.settings = facts.settings;
			this.lighting = facts.lighting;
			this.key = `${facts.settings} ${facts.lighting}`;
		}
		if (facts.scene !== this.scene) {
			this.scene = facts.scene;
			this.quietStates.clear();
			this.change();
		} else if (keyed) this.change();
		// Set after the change, which may end a measure and with it an earlier step.
		if (stepped) this.stepped = true;
		if (this.state === 'shows') return false;
		// A load is a change too: it starts the hold over, and ends a measure that starts again.
		if (!facts.loaded) {
			this.change();
			return false;
		}
		if (this.state === 'negligible') {
			// A step back to a state found negligible asks for no measure, now or at a later change.
			if (this.quietStates.has(this.key)) {
				this.stepped = false;
				return false;
			}
			if (
				!this.stepped &&
				(facts.now - this.since < RESETTLE_MS || facts.now - this.ended < MEASURE_GAP_MS)
			)
				return false;
			// The device moves to HDR color, which the settle frames then wait for.
			this.state = 'waiting';
			this.again = true;
			this.settled = 0;
			return false;
		}
		if (!facts.hdr) {
			this.hold();
			return false;
		}
		this.settled++;
		if (this.settled < SETTLE_FRAMES) return false;
		this.state = 'measuring';
		return true;
	}

	/**
	 * Takes one frame's measure, while measuring. A frame that drew no bounce light counts for
	 * nothing, so a measure that starts before the bounce light's pipelines are built waits for them.
	 */
	take(measure: BounceMeasure): void {
		if (this.state !== 'measuring' || measure.texels === 0) return;
		if (!negligible(measure)) {
			this.decide('shows');
			return;
		}
		this.quiet++;
		if (this.quiet >= MEASURED_FRAMES) this.decide('negligible');
	}

	/**
	 * Decides on one measure of a held frame, which every run of the same held frames draws alike,
	 * so the verdict is the same on every run.
	 */
	decideHeld(measure: BounceMeasure): void {
		this.decide(negligible(measure) ? 'negligible' : 'shows');
	}

	/** True while the device should draw in HDR color for the bounce light. */
	get drawsHdr(): boolean {
		return this.state !== 'negligible';
	}

	/** True until the verdict is reached: the device may still move between its two outputs. */
	get open(): boolean {
		return this.state === 'waiting' || this.state === 'measuring';
	}

	/** Starts the hold of a new state over. A measure that starts again ends, back on MSAA. */
	private change(): void {
		this.since = this.now;
		if (this.again && this.open) this.end('negligible');
		else this.hold();
	}

	/** Starts the wait over, after a change or a frame that cannot be measured. */
	private hold(): void {
		this.settled = 0;
		this.quiet = 0;
		if (this.state === 'measuring') this.state = 'waiting';
	}

	/** Reaches the verdict `state` on the lighting as it stands. */
	private decide(state: 'shows' | 'negligible'): void {
		if (state === 'negligible') {
			if (this.quietStates.size >= NEGLIGIBLE_STATES) {
				const oldest = this.quietStates.values().next().value;
				if (oldest !== undefined) this.quietStates.delete(oldest);
			}
			this.quietStates.add(this.key);
		}
		this.end(state);
	}

	/** Ends the wait or the measure in `state`. */
	private end(state: 'shows' | 'negligible'): void {
		this.state = state;
		this.again = false;
		this.stepped = false;
		this.settled = 0;
		this.quiet = 0;
		this.ended = this.now;
	}
}
