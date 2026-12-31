// The stored pipeline list: the pipelines that the first frame of each sketch's last start built,
// kept in the page's localStorage. The next start of the sketch in the same browser hands the list
// to the thread that draws, which starts those builds as soon as their shaders are there, while
// the core downloads and the setup runs (`gpu/early-builds.ts`). A custom template is named by the
// content key of its shader and its place in the key's group, so the list holds when the materials
// load in another order. A build can also ship a list file for first visits, which holds each
// sketch's lists under the sketch's name. A start without a list builds each pipeline when the first
// frame asks for it. Chrome's own cache of compiled pipelines is small on Android, so a scene of a
// few dozen pipelines outgrows it and each visit compiles every pipeline again. A list applies only to a start on the same GPU path, with the same fixed
// shader bits, at the same preset. It only names pipelines, so a list that the scene outgrew, or
// that an older engine or an older build of the site wrote, costs builds that no frame takes, never
// a wrong picture. The start then stores its own list. Storage that cannot be read or written
// counts as empty.

import { isPipelineList, type PipelineList } from '../gpu/early-builds';
import type { QualityPreset } from '../quality/presets';
import { Slot } from '../shared/control';
import type { Tier } from '../shared/tier';
import { VERSION } from '../shared/version';
import { pageStorage } from './start-marker';

const KEY_PREFIX = 'null3d.pipelines:';

/** The pipeline list file that the build shipped: each list by its sketch and start conditions, as JSON text. */
declare const __NULL3D_PIPELINE_LISTS__: string | undefined;

/** The shipped pipeline lists by `shippedKey`, parsed once, or undefined before one is read. */
let shippedLists: Map<string, PipelineList> | undefined;

/** The key of a shipped list: its sketch's name and its start conditions, as one text. */
const shippedKey = (sketch: string, conditions: string) => `${sketch} ${conditions}`;

/**
 * The lists in a shipped pipeline list file's text, by the sketch and the start conditions that they
 * apply to. A file or entry that cannot be read is left out, so a broken list never stops a scene
 * from starting.
 */
export function parsePipelineListFile(text: string): Map<string, PipelineList> {
	const lists = new Map<string, PipelineList>();
	try {
		const file = JSON.parse(text) as {
			readonly version?: unknown;
			readonly lists?: readonly {
				readonly sketch?: unknown;
				readonly conditions?: unknown;
				readonly list?: unknown;
			}[];
		} | null;
		if (file?.version !== 1) return lists;
		for (const entry of file.lists ?? [])
			if (
				typeof entry?.sketch === 'string' &&
				typeof entry.conditions === 'string' &&
				isPipelineList(entry.list)
			)
				lists.set(shippedKey(entry.sketch, entry.conditions), entry.list);
	} catch {
		// A broken file ships no list; each start builds a pipeline when its command comes.
	}
	return lists;
}

/**
 * The pipeline list that the build shipped for a start of `sketch` with `conditions`, as
 * `sketchName` and `shippedConditions` give them, or undefined when the build shipped none. Another
 * sketch's list would build pipelines that this one never draws with, so each sketch takes its own
 * alone. `lists` stands in for the shipped file in tests.
 */
export function shippedPipelineList(
	sketch: string | undefined,
	conditions: string,
	lists: ReadonlyMap<string, PipelineList> | undefined = listsOfBuild(),
): PipelineList | undefined {
	return sketch === undefined ? undefined : lists?.get(shippedKey(sketch, conditions));
}

/** The lists that the build shipped, or undefined when it shipped none. */
function listsOfBuild(): ReadonlyMap<string, PipelineList> | undefined {
	if (typeof __NULL3D_PIPELINE_LISTS__ === 'undefined') return undefined;
	shippedLists ??= parsePipelineListFile(__NULL3D_PIPELINE_LISTS__);
	return shippedLists;
}

/** What the store keeps for a sketch. */
interface StoredList {
	/** The facts that the list depended on, as `pipelineConditions` gives them. */
	conditions: string;
	/** The pipeline list. */
	list: PipelineList;
}

/**
 * The facts that a pipeline list depends on, as one text: the GPU path, the device's fixed shader
 * bits, the preset and the canvas's format. Two starts with the same text ask for the same
 * pipelines for the same scene.
 */
export function pipelineConditions(
	tier: Tier,
	shaderBits: number,
	preset: QualityPreset,
	canvasFormat: string | undefined,
): string {
	return JSON.stringify([tier, shaderBits, preset, canvasFormat ?? null]);
}

/**
 * The facts that a shipped list depends on, as one text: `pipelineConditions` without the canvas's
 * format. A list names the canvas's format by one code on every device, so a list recorded on a
 * computer fits a phone whose canvas takes another format.
 */
export function shippedConditions(tier: Tier, shaderBits: number, preset: QualityPreset): string {
	return JSON.stringify([tier, shaderBits, preset]);
}

/** The stored pipeline list of one sketch, for one start of it. */
export class PipelineStore {
	private readonly key: string;

	/**
	 * `sketch` names the sketch, as `sketchKey` gives it. `conditions` are the start's, as
	 * `pipelineConditions` gives them. `storage` stands in for the page's localStorage in tests.
	 */
	constructor(
		sketch: string,
		private readonly conditions: string,
		private readonly storage: Storage | undefined = pageStorage(),
	) {
		this.key = KEY_PREFIX + sketch;
	}

	/** The stored list that applies to this start, or undefined. */
	read(): PipelineList | undefined {
		try {
			const text = this.storage?.getItem(this.key);
			if (!text) return undefined;
			const stored = JSON.parse(text) as Partial<StoredList> | null;
			if (stored?.conditions !== this.conditions || !isPipelineList(stored.list)) return undefined;
			return stored.list;
		} catch {
			return undefined;
		}
	}

	/** Stores the list of the pipelines that this start's first frame built. */
	save(list: PipelineList): void {
		if (!isPipelineList(list)) return;
		const stored: StoredList = { conditions: this.conditions, list };
		try {
			this.storage?.setItem(this.key, JSON.stringify(stored));
		} catch {
			// The next start builds each pipeline when its first frame asks for it.
		}
	}
}

/** The engine's version and the browser's user agent, as one text: what a note on builds holds for. */
const buildFacts = () => JSON.stringify([VERSION, navigator.userAgent]);

const ORDER_KEY = 'null3d.builds-in-order';

/**
 * The note that this browser builds WebGPU pipelines one after another, kept in the page's
 * localStorage for every sketch of the site. A start that finds it runs few builds at once from its
 * first one. Another engine version or browser forgets it, and so does a start whose builds ended
 * out of order.
 */
export class BuildOrderNote {
	/** The answer that this start read or stored last. */
	private known = 0;

	/** `facts` and `storage` stand in for the browser's own in tests. */
	constructor(
		private readonly facts = buildFacts(),
		private readonly storage: Storage | undefined = pageStorage(),
	) {}

	/** Tells the thread that draws, through the control `slots`, what an earlier start found. */
	start(slots: Int32Array): void {
		try {
			if (this.storage?.getItem(ORDER_KEY) !== this.facts) return;
			this.known = 1;
			Atomics.store(slots, Slot.BuildOrder, 1);
		} catch {
			// This start measures the order itself.
		}
	}

	/** Stores what this start found, once it differs from the note. */
	follow(slots: Int32Array): void {
		const found = Atomics.load(slots, Slot.BuildOrder);
		if (found === this.known) return;
		this.known = found;
		try {
			if (found === 1) this.storage?.setItem(ORDER_KEY, this.facts);
			else this.storage?.removeItem(ORDER_KEY);
		} catch {
			// The next start measures the order again.
		}
	}
}

const STALL_PREFIX = 'null3d.builds-ahead-stall:';
/**
 * The stalls of the builds ahead, over the starts that the note counts, after which a start builds
 * none ahead. One stall can come from a long upload or garbage collection in a browser whose
 * builds never stall, so it stops the builds of its own start alone.
 */
export const STALLS_TO_SKIP = 2;

/**
 * The ms for which a note holds once the start that tried the builds ahead again stalled too: the
 * starts in that time build none ahead and try none again.
 */
export const STALL_HOLD_MS = 30 * 24 * 60 * 60 * 1000;

/** What the note keeps for a sketch. */
interface StoredStalls {
	/** The engine's version and the user agent, as one text. */
	facts: string;
	/** The stalls that the starts counted, each start's at most `STALLS_TO_SKIP`. */
	stalls: number;
	/** True once a start built nothing ahead for the count, so the next start tries again. */
	skipped?: true;
	/** The page's time, in ms since the epoch, until which the note holds after a try that stalled. */
	until?: number;
}

/**
 * The note of the stalls that builds ahead gave a sketch's starts, kept in the page's localStorage.
 * Once the starts counted `STALLS_TO_SKIP` stalls, in one start or over several, a later start
 * builds nothing ahead from its start. A start whose builds ahead ended with no stall clears the
 * count. A stall that the probe before the first frame found is enough alone, as nothing showed it.
 * The browser keeps the shaders that it compiled, so builds that stalled once can run behind the
 * frames later. So the start after one that built nothing ahead tries the builds again: a pass that
 * ends with no stall clears the note, and a stall holds it for `STALL_HOLD_MS`, with no further
 * try, after which one start tries again. The note holds the engine's version and the browser's
 * user agent: a start with others forgets it, as a new engine or browser may build in the
 * background without a stall. The thread that draws
 * counts this start's stalls in a control slot, and the sketch marks its builds ahead in another, 2
 * once a pass of them ended.
 */
export class BuildStallNote {
	private readonly key: string;
	/** The stalls that earlier starts counted, or none once a try of this start cleared them. */
	private before: number;
	/** The count that this start stored last. */
	private stored: number;
	/** True when an earlier start's note marked the stall, so this start measures nothing. */
	private skips = false;
	/** True while this start tries the builds ahead again despite the count. */
	private retries = false;
	/** What the note held as this start began. */
	private readonly held: StoredStalls | undefined;

	/**
	 * `sketch` names the sketch, as `sketchKey` gives it. `facts` stand in for the engine's version
	 * and the user agent in tests, as `storage` does for the page's localStorage.
	 */
	constructor(
		sketch: string,
		private readonly facts = buildFacts(),
		private readonly storage: Storage | undefined = pageStorage(),
		private readonly now: () => number = Date.now,
	) {
		this.key = STALL_PREFIX + sketch;
		this.held = this.read();
		this.before = this.held?.stalls ?? 0;
		this.stored = this.before;
	}

	/**
	 * Marks the stall in the control `slots` where earlier starts counted enough of them: the first
	 * such start builds nothing ahead, the next tries again, and a note that a try held marks every
	 * start until it lapses.
	 */
	start(slots: Int32Array): void {
		const held = this.held;
		if (!held || held.stalls < STALLS_TO_SKIP) return;
		const lapsed = held.until !== undefined && this.now() >= held.until;
		if (lapsed || (held.skipped && held.until === undefined)) {
			this.retries = true;
			return;
		}
		this.skips = true;
		Atomics.store(slots, Slot.BuildsAheadStall, 1);
		if (held.until === undefined) this.write({ ...held, skipped: true });
	}

	/**
	 * Follows this start's stalls in the control `slots`: it adds them to the count, or clears the
	 * count once a pass of builds ahead ended with none. A stall that the probe before the first
	 * frame found showed nothing, so it alone makes the count enough to skip. In a try, a stall holds
	 * the note, and a clean pass clears it, after which later passes count as on any start.
	 */
	follow(slots: Int32Array): void {
		if (this.skips) return;
		const stalls = Atomics.load(slots, Slot.BuildsAheadStall);
		if (this.retries) {
			if (stalls > 0 || Atomics.load(slots, Slot.StallProbe) === 2) {
				this.retries = false;
				this.skips = true;
				this.write({ facts: this.facts, stalls: this.before, until: this.now() + STALL_HOLD_MS });
				return;
			}
			if (Atomics.load(slots, Slot.BuildingAhead) !== 2) return;
			this.retries = false;
			this.before = 0;
			this.stored = 0;
			this.write({ facts: this.facts, stalls: 0 });
		}
		const count =
			Atomics.load(slots, Slot.StallProbe) === 2
				? Math.max(this.before + 1, STALLS_TO_SKIP)
				: stalls > 0
					? this.before + Math.min(stalls, STALLS_TO_SKIP)
					: Atomics.load(slots, Slot.BuildingAhead) === 2
						? 0
						: this.stored;
		if (count === this.stored) return;
		this.stored = count;
		this.write({ facts: this.facts, stalls: count });
	}

	/** The note that earlier starts with the same facts stored. Other facts clear the note. */
	private read(): StoredStalls | undefined {
		try {
			const text = this.storage?.getItem(this.key);
			if (!text) return undefined;
			const stored = JSON.parse(text) as Partial<StoredStalls> | null;
			if (stored?.facts === this.facts && typeof stored.stalls === 'number')
				return stored as StoredStalls;
			this.storage?.removeItem(this.key);
		} catch {
			// Storage that cannot be read holds no note.
		}
		return undefined;
	}

	private write(stored: StoredStalls): void {
		try {
			if (stored.stalls === 0) this.storage?.removeItem(this.key);
			else this.storage?.setItem(this.key, JSON.stringify(stored));
		} catch {
			// The next start measures the builds ahead again.
		}
	}
}
