// The stored pipeline list: the pipelines that the first frame of each sketch's last start built,
// kept in the page's localStorage. The next start of the sketch in the same browser hands the list
// to the thread that draws, which starts those builds as soon as their shaders are there, while
// the core downloads and the setup runs (`gpu/early-builds.ts`). A start without a stored list
// builds each pipeline when the first frame asks for it. Chrome's own cache of compiled pipelines
// is small on Android, so a scene of a few dozen pipelines outgrows it and each visit compiles
// every pipeline again. A list applies only to a start on the same GPU path, with the same fixed
// shader bits, at the same preset. It only names pipelines, so a list that the scene outgrew, or
// that an older engine or an older build of the site wrote, costs builds that no frame takes, never
// a wrong picture. The start then stores its own list. Storage that cannot be read or written
// counts as empty.

import {
	commandsEnd,
	listsSoftSun,
	operandsAfterId,
	PIPELINE_LIST_LIMIT,
} from '../gpu/early-builds';
import type { QualityPreset } from '../quality/presets';
import { Slot } from '../shared/control';
import type { Tier } from '../shared/tier';
import { VERSION } from '../shared/version';
import { pageStorage } from './start-marker';

const KEY_PREFIX = 'null3d.pipelines:';

/** What the store keeps for a sketch. */
interface StoredList {
	/** The facts that the list depended on, as `pipelineConditions` gives them. */
	conditions: string;
	/** The pipeline list, as numbers. */
	list: number[];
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
 * True when `list` is one that a thread that draws wrote: whole create commands, up to the limit,
 * and the mark of a sun with soft edges after them where it drew any.
 */
export function isPipelineList(list: readonly number[]): boolean {
	const end = commandsEnd(list);
	if (end === 0 || (end < list.length && !listsSoftSun(list))) return false;
	let commands = 0;
	for (let i = 0; i < end; i += 1 + operandsAfterId(list[i] as number)) commands++;
	return (
		commands <= PIPELINE_LIST_LIMIT &&
		list.every((word) => Number.isInteger(word) && word >= 0 && word <= 0xffffffff)
	);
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
	read(): Uint32Array | undefined {
		const proto = new URLSearchParams(location.search).get('proto');
		if (proto !== null) {
			const flags = Number(proto);
			const text = (flags & 1) !== 0 ? localStorage.getItem('proto.list') : null;
			return Uint32Array.from([0xfe, flags, ...(text ? (JSON.parse(text) as number[]) : [])]);
		}
		try {
			const text = this.storage?.getItem(this.key);
			if (!text) return undefined;
			const stored = JSON.parse(text) as Partial<StoredList> | null;
			if (stored?.conditions !== this.conditions || !Array.isArray(stored.list)) return undefined;
			return isPipelineList(stored.list) ? Uint32Array.from(stored.list) : undefined;
		} catch {
			return undefined;
		}
	}

	/** Stores the list of the pipelines that this start's first frame built. */
	save(list: Uint32Array): void {
		if (!isPipelineList(Array.from(list))) return;
		const stored: StoredList = { conditions: this.conditions, list: Array.from(list) };
		try {
			this.storage?.setItem(this.key, JSON.stringify(stored));
		} catch {
			// The next start builds each pipeline when its first frame asks for it.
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

/** What the note keeps for a sketch. */
interface StoredStalls {
	/** The engine's version and the user agent, as one text. */
	facts: string;
	/** The stalls that the starts counted, each start's at most `STALLS_TO_SKIP`. */
	stalls: number;
}

/**
 * The note of the stalls that builds ahead gave a sketch's starts, kept in the page's localStorage.
 * Once the starts counted `STALLS_TO_SKIP` stalls, in one start or over several, a later start
 * builds nothing ahead from its start. A start whose builds ahead ended with no stall clears the
 * count. A stall that the probe before the first frame found is enough alone, as nothing showed it.
 * The note holds the engine's version and the browser's user agent: a start with others forgets
 * it, as a new engine or browser may build in the background without a stall. The thread that draws
 * counts this start's stalls in a control slot, and the sketch marks its builds ahead in another, 2
 * once a pass of them ended.
 */
export class BuildStallNote {
	private readonly key: string;
	/** The stalls that earlier starts counted. */
	private readonly before: number;
	/** The count that this start stored last. */
	private stored: number;
	/** True when an earlier start's note marked the stall, so this start measures nothing. */
	private skips = false;

	/**
	 * `sketch` names the sketch, as `sketchKey` gives it. `facts` stand in for the engine's version
	 * and the user agent in tests, as `storage` does for the page's localStorage.
	 */
	constructor(
		sketch: string,
		private readonly facts = JSON.stringify([VERSION, navigator.userAgent]),
		private readonly storage: Storage | undefined = pageStorage(),
	) {
		this.key = STALL_PREFIX + sketch;
		this.before = this.read();
		this.stored = this.before;
	}

	/** Marks the stall in the control `slots` where earlier starts counted enough of them. */
	start(slots: Int32Array): void {
		if (this.before < STALLS_TO_SKIP) return;
		this.skips = true;
		Atomics.store(slots, Slot.BuildsAheadStall, 1);
	}

	/**
	 * Follows this start's stalls in the control `slots`: it adds them to the count, or clears the
	 * count once a pass of builds ahead ended with none. A stall that the probe before the first
	 * frame found showed nothing, so it alone makes the count enough to skip.
	 */
	follow(slots: Int32Array): void {
		if (this.skips) return;
		const stalls = Atomics.load(slots, Slot.BuildsAheadStall);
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
		this.write(count);
	}

	/** The stalls that earlier starts with the same facts counted. Other facts clear the note. */
	private read(): number {
		try {
			const text = this.storage?.getItem(this.key);
			if (!text) return 0;
			const stored = JSON.parse(text) as Partial<StoredStalls> | null;
			if (stored?.facts === this.facts && typeof stored.stalls === 'number') return stored.stalls;
			this.storage?.removeItem(this.key);
		} catch {
			// Storage that cannot be read holds no note.
		}
		return 0;
	}

	private write(stalls: number): void {
		try {
			if (stalls === 0) this.storage?.removeItem(this.key);
			else {
				const stored: StoredStalls = { facts: this.facts, stalls };
				this.storage?.setItem(this.key, JSON.stringify(stored));
			}
		} catch {
			// The next start measures the builds ahead again.
		}
	}
}
