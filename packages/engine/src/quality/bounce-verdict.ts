/**
 * Whether the screen-space bounce light shows, on a device that keeps the 8-bit path only for MSAA,
 * such as compatibility mode (D-499). Bounce light that a page or a sketch asks for moves such a
 * device to HDR color with FXAA. Once the scene has loaded and drawn in HDR color for a while, the
 * GPU measures what the bounce light adds over a few frames. Where it adds nothing that the
 * picture shows, the device goes back to the 8-bit path with MSAA, and the bounce light, which that
 * path cannot draw, stays out. Where one frame shows it, the device keeps HDR color.
 *
 * A later measure runs on the output that the device has, and only its answer moves the device, so
 * one change moves the output at most once. On HDR color the measure is exact. On the 8-bit path
 * the core estimates the light from the display's color instead, and the estimate errs only toward
 * "shows": where it shows, the device moves to HDR color, and the next change measures there
 * exactly, which can move it back. The verdict measures again only what can have changed the
 * bounce light, and only once that change has held. A verdict is measured again after a change of
 * the lighting state (the lights that give light, the environment, the background or the sky
 * layer) or of the scene as a whole (`SceneComposition`), and one of negligible light also after a
 * change of the view as a whole (the core's `bounceViewChanged`), once the new state has held for
 * `RESETTLE_MS` and `MEASURE_GAP_MS` has passed since the last measure ended. A change of the engine's settings
 * that the light reads (the preset, the bounce light's setting, the probe grid or the screen's
 * light) is a deliberate step that never flashes, and it builds pipelines, so it is measured
 * again at once, as soon as the settle frames allow, and its builds land with the step. That holds
 * only for a step alone: a step after any other change since the last measure ended keeps the
 * hold and the gap.
 * An object that comes or goes on its own changes none of it, and a light that flashes for less
 * than the hold never starts a measure. The verdict keeps the lighting states found negligible in
 * the scene and view as they stand, so a light that turns off and on again measures each state
 * once. A change during a measure that starts again ends it, on the output that it ran on. A scene
 * that changes all the time is never measured again, and keeps its output.
 */

import { DEV } from '../errors/checks';
import * as Slot from '../shared/slot';
import type { HdrLightFacts } from './presets';
import { type ComposedScene, followComposition, type SceneComposition } from './scene-composition';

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

/**
 * The frames between two checks of where the lights stand and of the camera's view: the view check
 * walks every object of the scene, and a change must hold for a second anyway before the verdict
 * measures again.
 */
export const VIEW_CHECK_FRAMES = 10;

/** A light that gives light, with its number and its intensity and color in steps. */
export interface LitLight {
	readonly litKey: number;
	readonly intensityStep: number;
	readonly colorSteps: number;
}

/** The scene that a verdict follows, with the objects and batches that come and go. */
export interface FollowedScene extends ComposedScene {
	/** The changes so far of what lights the scene. */
	readonly lightFacts: number;
	/** The lights that give light. */
	readonly litLights: Iterable<LitLight>;
	/** The environment and the background's source that light the scene, or none. */
	readonly litEnvironment: unknown;
	readonly litBackground: unknown;
	/** The install of the sky layer that draws, or 0 for none. */
	readonly skyLayerKey: number;
}

/** Mixes `seed` into a 32-bit key. */
function mixKey(key: number, seed: number): number {
	let h = Math.imul(key ^ seed, 0x85ebca6b);
	h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
	return (h ^ (h >>> 16)) | 0;
}

/** The numbers that name each environment and background source, by the object. */
const sourceKeys = new WeakMap<object, number>();
let nextSourceKey = 1;

/** The number of an environment or a background source, the same each time, or 0 for none. */
function sourceKey(source: unknown): number {
	if (typeof source !== 'object' || source === null) return 0;
	let key = sourceKeys.get(source);
	if (key === undefined) {
		key = nextSourceKey++;
		sourceKeys.set(source, key);
	}
	return key;
}

/**
 * What lights `scene`, as one key: each light that gives light, with its intensity and main color
 * in steps of half a doubling, the environment, the background's kind or source, and the sky
 * layer. A scene that comes back to the same lighting, as when a light turns off and on again,
 * comes back to the same key. Each light's number and steps hash into 32 bits, and the hashes,
 * sorted, hash again two ways, so the key does not hang on the order in which lights came, and two
 * states that differ share it by chance about once in 2^64.
 */
export function lightingState(scene: FollowedScene): string {
	const hashes: number[] = [];
	for (const light of scene.litLights)
		hashes.push(mixKey(mixKey(light.litKey, light.intensityStep) ^ light.colorSteps, 0x27d4eb2f));
	hashes.sort((a, b) => a - b);
	let first = 0x811c9dc5;
	let second = 0x9e3779b9;
	for (const hash of hashes) {
		first = mixKey(first ^ hash, 0x85ebca6b);
		second = mixKey(second + hash, 0xc2b2ae35);
	}
	return `${hashes.length} ${first} ${second} ${sourceKey(scene.litEnvironment)} ${sourceKey(scene.litBackground)} ${scene.skyLayerKey}`;
}

/** The core's calls that a verdict reads and makes. */
export interface FollowedCore {
	/** The core's key of where the lights stand. */
	bounceLightPlaces(): number;
	/** 1 marks the camera's view as measured; 0 returns 1 when it changed as a whole since. */
	bounceViewChanged(mark: number): number;
	/** Has the core measure the bounce light in run `run`, or stops it for 0, raising `slot`. */
	measureBounce(run: number, slot: number): number;
	/** The count that came back, plus 1, with the texels read in the first call value; 0 for none. */
	takeBounceMeasure(): number;
	bounceMeasurePending(): number;
	readsLastFrame(): number;
	probesWaiting(): number;
	lightImagesWaiting(): number;
}

/** The core's call values, which hold a measure's texels. */
export interface FollowedValues {
	callValues(): ArrayLike<number>;
}

/**
 * The most frames that the settled signal waits for the bounce light's verdict while it is open: a
 * scene whose lighting never stays the same is never measured, and settles without the verdict.
 */
const SETTLE_WAIT_FRAMES = 600;
/** The held frames on the 8-bit path that draw before the test switch counts its estimate. */
const ESTIMATE_WARM_FRAMES = 4;

/**
 * The most frames that a held frame's first round draws while it waits for the core to count the
 * bounce light, which it does once enough frames in a row drew the light.
 */
const HELD_MEASURE_FRAMES = 10;
/**
 * How long each wait of a held frame's measure rounds lasts, for the thread that draws or for the
 * measure, before the rounds end and the held frame keeps what it draws. A frame of the rounds
 * waits there for its pipelines, and one MSAA pipeline of the grass took about 120 seconds on CI's
 * software GPU, so the wait matches a capture's wait for pipelines (`BUILD_WAIT_LIMIT_MS`). An
 * engine that stops ends every wait at once; the limit only guards against a thread that draws
 * and never takes a frame. Exported for its test.
 */
export const HELD_MEASURE_LIMIT_MS = 300_000;

/** A held frame's count of the bounce light, and the last held frame published for it. */
interface HeldCount {
	measure: BounceMeasure;
	last: number;
}

/** What the held frames' measure rounds do in the engine that runs them. */
export interface HeldRoundHost {
	/** True once the engine has stopped. */
	stopped(): boolean;
	/** Records one more frame at the held frame's time, and returns its number. */
	frame(): number;
	/** Reports a failure of the rounds, which leave the held frames as they stand. */
	report(error: unknown): void;
}

/**
 * Waits up to the rounds' limit for `ready` to answer something other than undefined, and returns
 * that answer, or undefined in time or once the engine stops.
 */
async function within<T>(host: HeldRoundHost, ready: () => T | undefined): Promise<T | undefined> {
	const start = performance.now();
	while (performance.now() - start < HELD_MEASURE_LIMIT_MS && !host.stopped()) {
		const answer = ready();
		if (answer !== undefined) return answer;
		await new Promise((resolve) => setTimeout(resolve, 4));
	}
	return undefined;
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
	 * and nothing else changed, so the next measure starts at once.
	 */
	private stepped = false;
	/** True when the lighting, the scene or the view changed since the last measure ended. */
	private moved = false;
	/** The frames in a row that the measure's wait has settled for, on the verdict's output. */
	private settled = 0;
	/**
	 * True while the verdict keeps HDR color: from the start, where the first verdict measures, and
	 * after a verdict that the light shows. A measure that starts again runs on the output as it
	 * stands, and only its answer moves it.
	 */
	private hdr = true;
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
		const relit = facts.lighting !== this.lighting;
		const rescened = facts.scene !== this.scene;
		const keyed = stepped || relit;
		if (keyed) {
			this.settings = facts.settings;
			this.lighting = facts.lighting;
			this.key = `${facts.settings} ${facts.lighting}`;
		}
		if (rescened) {
			this.scene = facts.scene;
			this.quietStates.clear();
			this.change();
		} else if (keyed) this.change();
		// Set after the change, which may end a measure and with it an earlier step.
		if (relit || rescened) {
			this.moved = true;
			this.stepped = false;
		} else if (stepped && !this.moved) this.stepped = true;
		// A verdict of light that shows measures again only after a change since it.
		if (this.state === 'shows' && !this.moved && !this.stepped) return false;
		// A load is a change too: it starts the hold over, ends a measure that starts again, and
		// keeps a step during it or after it to the hold and the gap.
		if (!facts.loaded) {
			this.change();
			this.moved = true;
			this.stepped = false;
			return false;
		}
		if (this.state === 'negligible' || this.state === 'shows') {
			// A step back to a state found negligible asks for no measure, now or at a later change.
			if (this.state === 'negligible' && this.quietStates.has(this.key)) {
				this.stepped = false;
				return false;
			}
			if (
				!this.stepped &&
				(facts.now - this.since < RESETTLE_MS || facts.now - this.ended < MEASURE_GAP_MS)
			)
				return false;
			// The device stays on its output, which the settle frames then wait for.
			this.state = 'waiting';
			this.again = true;
			this.settled = 0;
			return false;
		}
		if (facts.hdr !== this.hdr) {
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
		return this.hdr;
	}

	/** True until the verdict is reached: the device may still move between its two outputs. */
	get open(): boolean {
		return this.state === 'waiting' || this.state === 'measuring';
	}

	/**
	 * True when the verdict answers for the lighting, the scene and the view as they stand: the
	 * bounce light shows, or this lighting was found negligible in them. No measure comes until
	 * one of them changes, so the device stays on its output.
	 */
	get answered(): boolean {
		if (this.state === 'negligible') return this.quietStates.has(this.key);
		return this.state === 'shows' && !this.moved && !this.stepped;
	}

	/**
	 * Starts the hold of a new state over. A measure that starts again ends, on the output that it
	 * ran on.
	 */
	private change(): void {
		this.since = this.now;
		if (this.again && this.open) this.end(this.hdr ? 'shows' : 'negligible');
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
		this.hdr = state === 'shows';
		this.again = false;
		this.stepped = false;
		this.moved = false;
		this.settled = 0;
		this.quiet = 0;
		this.ended = this.now;
	}
}

/**
 * The bounce light's verdict of one engine, with the keys that it makes of each frame from the
 * engine's settings, the scene's lighting, where the lights stand, and the changes of the scene
 * and the view as a whole. Each key comes back with the same values, and is made again only when
 * one of them changes.
 */
export class BounceFollower {
	readonly verdict = new BounceVerdict();
	/** The changes of the scene or the view as a whole that the verdict has seen. */
	private changes = 0;
	/** The frames since the last check of the lights' places and the view. */
	private viewCheckFrames = 0;
	/** The core's key of where the lights stand, as of the last check, or -1 before the first. */
	private lightPlaces = -1;
	/** The lighting state, as of the scene's change count `stateFacts`. */
	private state = '';
	private stateFacts = -1;
	/** The lighting key, and the lighting state and places that it was made of. */
	private lightingKey = '';
	private keyState = '';
	private keyPlaces = -1;
	/** The settings key, and the settings that it was made of. */
	private settingsKey = '';
	private keyPreset = '';
	private keyRays = -1;
	private keyGrid = false;
	private keyScreen = false;
	/**
	 * True while the canvas keeps HDR color for the screen-space bounce light alone, which the
	 * light's measure can send back to the 8-bit path with MSAA.
	 */
	hdr = false;
	/** The frames in a row that the verdict has been open and able to measure, on either output. */
	private openFrames = 0;
	/**
	 * True while the verdict can measure the frames that the follower follows: held frames, and
	 * live frames of a loaded scene. A stopped follower, as where the scene draws no bounce light or
	 * its color is HDR already, and a scene that has not loaded hold no settled signal.
	 */
	private measurable = false;
	/** The core's run of the measure, 0 while it does not measure, and the last. */
	private measureRun = 0;
	private measureRuns = 0;
	/** The control slot that the core's measure raises, 0 while the measure is not readied. */
	private measureSlot = 0;
	/** The measure slot's value when the follower last took a count. */
	private measuresLanded = 0;
	/**
	 * True while held frames count the 8-bit path's estimate of the light for the test switch that
	 * checks it against HDR color's measure: they draw on that path, and measure each drawn frame.
	 */
	private estimating = false;
	/** True once those frames have drawn long enough on the 8-bit path for its pipelines to build. */
	private estimateCounts = false;
	/** The objects and batches that come and go, which find a change of the scene as a whole. */
	private readonly composition: SceneComposition;

	constructor(
		private readonly scene: FollowedScene,
		private readonly core: FollowedCore,
		private readonly slots: Int32Array,
		private readonly values: FollowedValues,
	) {
		this.composition = followComposition(scene);
	}

	/**
	 * True while the canvas may still move between HDR color and the 8-bit path for the light, up
	 * to a limit for a scene whose lighting never stays the same. A verdict that cannot measure
	 * moves nothing until it can, so a preset check before the scene has loaded never waits for it.
	 */
	get settling(): boolean {
		return this.measurable && this.verdict.open && this.openFrames < SETTLE_WAIT_FRAMES;
	}

	/**
	 * True while held frames measure the light: the canvas keeps HDR color for it alone, the
	 * verdict is open, and the measure is readied.
	 */
	get heldMeasures(): boolean {
		return this.hdr && this.verdict.open && this.measureSlot !== 0;
	}

	/**
	 * Follows a live frame whose bounce light draws, with the light facts `facts`, the scene loaded
	 * or not, the canvas in HDR color or not, the frame's time and the count that came back for it.
	 * Returns true while the canvas should keep HDR color for the light.
	 */
	follow(
		facts: HdrLightFacts,
		loaded: boolean,
		hdr: boolean,
		now: number,
		measure: BounceMeasure | undefined,
	): boolean {
		this.measurable = loaded;
		this.setMeasure(this.frame(facts, loaded, hdr, now), true);
		if (measure !== undefined) this.take(measure);
		const drawsHdr = this.settle();
		if (hdr && !drawsHdr) this.setMeasure(false, true);
		return drawsHdr;
	}

	/**
	 * Follows a held frame. Held frames measure each drawn frame in HDR color from the first one
	 * on, which switches to it in this frame, and decide in their own rounds (`heldRounds`).
	 */
	followHeld(hdr: boolean, drawn: boolean): boolean {
		this.measurable = true;
		if (this.estimating) {
			this.setMeasure(drawn && this.estimateCounts, true);
			return false;
		}
		const drawsHdr = this.settle();
		this.setMeasure(this.hdr && drawn && this.verdict.open, true);
		return drawsHdr;
	}

	/** Stops the measure, and no longer keeps its pipeline asked for. */
	stop(): void {
		this.measurable = false;
		this.setMeasure(false);
	}

	/** Takes the count that came back since the last frame, of the current run, or nothing. */
	takeMeasure(): BounceMeasure | undefined {
		const landed = Atomics.load(this.slots, Slot.BounceMeasure);
		if (landed === this.measuresLanded) return undefined;
		this.measuresLanded = landed;
		const answer = this.core.takeBounceMeasure();
		if (answer === 0) return undefined;
		return { counted: answer - 1, texels: this.values.callValues()[0] as number };
	}

	/** Counts the open frames, and returns the verdict's color, which the follower keeps. */
	private settle(): boolean {
		const { verdict } = this;
		this.openFrames = verdict.open && this.measurable ? this.openFrames + 1 : 0;
		this.hdr = verdict.drawsHdr;
		return this.hdr;
	}

	/**
	 * Has the core measure the light from the next frame on, or stops it. While the verdict may
	 * need a count, `readied` keeps the measure's pipeline asked for, so it builds behind the first
	 * frame with the other late pipelines and a count that starts later builds nothing.
	 */
	private setMeasure(on: boolean, readied = on): void {
		const slot = on || readied ? Slot.BounceMeasure : 0;
		if (on === (this.measureRun !== 0) && slot === this.measureSlot) return;
		this.measureRun = on ? ++this.measureRuns : 0;
		this.measureSlot = slot;
		this.core.measureBounce(this.measureRun, slot);
	}

	/**
	 * Notes a frame with the light facts `facts` and the rest of the frame's facts. Returns true
	 * while the frame should be measured.
	 */
	frame(facts: HdrLightFacts, loaded: boolean, hdr: boolean, now: number): boolean {
		const scene = this.sceneChanges();
		return this.verdict.frame({
			settings: this.settings(facts),
			lighting: this.lighting(),
			scene,
			loaded,
			hdr,
			now,
		});
	}

	/** Takes one frame's measure, and marks what was measured once it decides the verdict. */
	take(measure: BounceMeasure): void {
		const { verdict } = this;
		const open = verdict.open;
		verdict.take(measure);
		if (open && !verdict.open) this.markMeasured();
	}

	/**
	 * Publishes the held frames from `first` to `frame` for the thread that draws, with `held` as
	 * the session's frame, and measures the bounce light in their rounds (`heldRounds`), which
	 * record their frames through `host`. The first round needs two frames, so a single held frame
	 * gets a second one at the same time. The rounds' slot stays raised until they end.
	 */
	publishHeld(host: HeldRoundHost, held: number, first: number, frame: number): void {
		const { slots } = this;
		const last = frame === first ? host.frame() : frame;
		Atomics.store(slots, Slot.HeldRound, 1);
		Atomics.store(slots, Slot.HeldFrame, held);
		Atomics.store(slots, Slot.HeldFrom, first);
		Atomics.store(slots, Slot.FramesPublished, last);
		Atomics.notify(slots, Slot.FramesPublished);
		void this.heldRounds(host, first, last)
			.catch((error: unknown) => host.report(error))
			.finally(() => {
				Atomics.store(slots, Slot.HeldRound, 0);
				Atomics.notify(slots, Slot.HeldRound);
			});
	}

	/**
	 * Draws more of the first round's frames from `first` until one of them counts the bounce light
	 * (`heldCount`), and decides on the count, which every run of the same frames reaches alike.
	 * Where the light adds nothing that the picture shows, it records the held frames again on the
	 * 8-bit path with MSAA, as a live page shows the scene once its switch has settled, and
	 * publishes them. The first round's frames stay the held frames otherwise, unless the test
	 * switch that counts the 8-bit path's estimate drew frames after them. Frame `published` is the
	 * last that the thread that draws can take.
	 */
	private async heldRounds(host: HeldRoundHost, first: number, published: number): Promise<void> {
		const { slots, core: glue } = this;
		const keeps = 'the held frame keeps HDR color with FXAA';
		const measured = await this.heldCount(host, first, published, keeps);
		if (measured === undefined) return;
		this.decideHeld(measured.measure);
		const counts = DEV && Atomics.load(slots, Slot.BounceCounts) !== 0;
		let last = measured.last;
		if (counts) {
			const counted = await this.countEstimate(host, measured);
			if (counted === undefined) return;
			last = counted;
		}
		if (this.verdict.drawsHdr && !counts) return;
		const again = 'the held frame was not recorded again after its measure';
		const from = await this.recordAfter(host, last, again);
		if (from === undefined) return;
		Atomics.store(slots, Slot.HeldFrom, from);
		if (
			glue.readsLastFrame() !== 0 ||
			glue.probesWaiting() !== 0 ||
			glue.lightImagesWaiting() !== 0
		)
			await this.recordAfter(host, from, again);
	}

	/**
	 * Records the frame after frame `last`, the newest that the thread that draws can take, and
	 * publishes it. The core keeps two frames' lists, so the new frame's list takes the place of
	 * the list of the frame before `last`, and the thread that draws has replayed that list in full
	 * only once it has taken `last`: it takes each frame after it has drawn the one before. The call
	 * waits for that first, so no frame's list changes while it is replayed. Returns the new frame,
	 * or nothing after a warning that ends with `failed`, when the thread that draws did not take
	 * `last` in time.
	 */
	private async recordAfter(
		host: HeldRoundHost,
		last: number,
		failed: string,
	): Promise<number | undefined> {
		const { slots } = this;
		const taken = () => (Atomics.load(slots, Slot.FramesTaken) >= last ? true : undefined);
		if (!(await within(host, taken))) {
			if (!host.stopped())
				console.warn(
					`null3D: the thread that draws did not take the held frames for the bounce light's measure, so ${failed}`,
				);
			return undefined;
		}
		const frame = host.frame();
		Atomics.store(slots, Slot.FramesPublished, frame);
		Atomics.notify(slots, Slot.FramesPublished);
		return frame;
	}

	/**
	 * Draws more held frames after frame `published`, from frame `first` on, until one of them
	 * counts the bounce light, then waits for the count. Which frame counts depends on the recorded
	 * frames alone, so every run draws the same frames. Returns the count with the last frame
	 * published, or nothing after a warning that ends with `failed`, what the held frame draws then.
	 */
	private async heldCount(
		host: HeldRoundHost,
		first: number,
		published: number,
		failed: string,
	): Promise<HeldCount | undefined> {
		const { core: glue } = this;
		let last = published;
		while (glue.bounceMeasurePending() === 0 && last - first < HELD_MEASURE_FRAMES - 1) {
			const next = await this.recordAfter(host, last, failed);
			if (next === undefined) return undefined;
			last = next;
		}
		// No frame counts when none of them draws the light.
		const measure =
			glue.bounceMeasurePending() !== 0 ? await within(host, () => this.takeMeasure()) : undefined;
		if (measure === undefined) {
			if (!host.stopped())
				console.warn(
					`null3D: the bounce light's measure of the held frame did not come back, so ${failed}`,
				);
			return undefined;
		}
		return { measure, last };
	}

	/**
	 * Under the test switch that checks the 8-bit path's estimate of the light against HDR color's
	 * measure, draws held frames on the 8-bit path after HDR color's count until one of them counts
	 * the estimate, and publishes both counts, each one more than the texels counted, with the
	 * texels read. Returns the last frame published, or nothing when a frame was not drawn.
	 */
	private async countEstimate(host: HeldRoundHost, hdr: HeldCount): Promise<number | undefined> {
		const { slots, core: glue } = this;
		const { measure } = hdr;
		Atomics.store(slots, Slot.BounceHdrCount, measure.counted + 1);
		Atomics.store(slots, Slot.BounceCountTexels, measure.texels);
		// A count of a later HDR color frame may still be on its way: it lands first, and a new run
		// starts for the estimate, so no count of HDR color stands for it.
		const drained = () => {
			this.takeMeasure();
			return glue.bounceMeasurePending() === 0 ? true : undefined;
		};
		if ((await within(host, drained)) === undefined) return undefined;
		this.setMeasure(false, true);
		this.estimating = true;
		this.estimateCounts = false;
		const failed = 'it has no estimate';
		try {
			// The first frames on the 8-bit path ask for its pipelines, whose draws wait for them.
			let last: number | undefined = hdr.last;
			for (let k = 0; k <= ESTIMATE_WARM_FRAMES && last !== undefined; k++)
				last = await this.recordAfter(host, last, failed);
			if (last === undefined) return undefined;
			this.estimateCounts = true;
			const from = await this.recordAfter(host, last, failed);
			if (from === undefined) return undefined;
			const estimate = await this.heldCount(host, from, from, failed);
			if (estimate === undefined) return undefined;
			Atomics.store(slots, Slot.BounceEstimateCount, estimate.measure.counted + 1);
			return estimate.last;
		} finally {
			this.estimating = false;
			this.estimateCounts = false;
		}
	}

	/** Decides on one measure of a held frame, and marks what was measured. */
	decideHeld(measure: BounceMeasure): void {
		this.verdict.decideHeld(measure);
		this.markMeasured();
	}

	/**
	 * The engine's settings that the bounce light reads, as one key: the preset, the bounce light's
	 * setting, the probe grid and the screen's light.
	 */
	private settings(facts: HdrLightFacts): string {
		const { preset, probeGrid, screenLight } = facts;
		const rays = facts.settings.bounceRays;
		if (
			preset !== this.keyPreset ||
			rays !== this.keyRays ||
			probeGrid !== this.keyGrid ||
			screenLight !== this.keyScreen
		) {
			this.keyPreset = preset;
			this.keyRays = rays;
			this.keyGrid = probeGrid;
			this.keyScreen = screenLight;
			this.settingsKey = `${preset} ${rays} ${probeGrid} ${screenLight}`;
		}
		return this.settingsKey;
	}

	/** The scene's lighting state and where its lights stand, as one key. */
	private lighting(): string {
		// The first key holds where the lights stand from the start, so the first check does not
		// read as a move.
		if (this.lightPlaces < 0) this.lightPlaces = this.core.bounceLightPlaces();
		const { scene } = this;
		if (scene.lightFacts !== this.stateFacts) {
			this.stateFacts = scene.lightFacts;
			this.state = lightingState(scene);
		}
		const { state } = this;
		if (state !== this.keyState || this.lightPlaces !== this.keyPlaces) {
			this.keyState = state;
			this.keyPlaces = this.lightPlaces;
			this.lightingKey = `${state} ${this.lightPlaces}`;
		}
		return this.lightingKey;
	}

	/**
	 * The changes of the scene or of the camera's view as a whole so far, which the verdict
	 * measures again after. Every few frames it also reads the core's key of where the lights
	 * stand, and while the light is negligible it checks the view: only a light found negligible
	 * measures again after a change of the view. An object that comes or goes on its own changes
	 * neither.
	 */
	private sceneChanges(): number {
		const { state } = this.verdict;
		if (this.composition.changedAsWhole()) this.changes++;
		if (++this.viewCheckFrames >= VIEW_CHECK_FRAMES) {
			this.viewCheckFrames = 0;
			this.lightPlaces = this.core.bounceLightPlaces();
			if (state === 'negligible' && this.core.bounceViewChanged(0) !== 0) this.changes++;
		}
		return this.changes;
	}

	/**
	 * Marks the scene and the camera's view that the verdict measured, so a later change as a whole
	 * is one against them.
	 */
	private markMeasured(): void {
		this.composition.mark();
		this.core.bounceViewChanged(1);
	}
}
