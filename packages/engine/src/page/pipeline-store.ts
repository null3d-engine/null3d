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

import { OP_CREATE_COMPUTE_PIPELINE, OP_CREATE_RENDER_PIPELINE } from '../generated/gpu';
import { operandsAfterId, PIPELINE_LIST_LIMIT } from '../gpu/early-builds';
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

/** True when `list` holds whole create commands only, as a thread that draws lists them. */
export function isPipelineList(list: readonly number[]): boolean {
	let commands = 0;
	for (let i = 0; i < list.length; commands++) {
		const op = list[i];
		if (op !== OP_CREATE_RENDER_PIPELINE && op !== OP_CREATE_COMPUTE_PIPELINE) return false;
		const end = i + 1 + operandsAfterId(op);
		if (end > list.length || commands >= PIPELINE_LIST_LIMIT) return false;
		for (let k = i + 1; k < end; k++) {
			const word = list[k] as number;
			if (!Number.isInteger(word) || word < 0 || word > 0xffffffff) return false;
		}
		i = end;
	}
	return list.length > 0;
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
 * The note that builds ahead stalled the frames of a sketch's start, kept in the page's
 * localStorage, so a later start of it skips them at once. The note holds the engine's version and
 * the browser's user agent: a start with others forgets it, as a new engine or browser may build in
 * the background without a stall.
 */
export class BuildStallNote {
	private readonly key: string;
	/** True once the note stands for this start: read at its start, or stored after its stall. */
	private noted = false;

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
	}

	/** True when an earlier start with the same facts stored a stall. Other facts clear the note. */
	read(): boolean {
		try {
			const text = this.storage?.getItem(this.key);
			if (text === null || text === undefined) return false;
			if (text === this.facts) return true;
			this.storage?.removeItem(this.key);
		} catch {
			// Storage that cannot be read holds no note.
		}
		return false;
	}

	/** Marks the stall in the control `slots` where an earlier start stored one. */
	start(slots: Int32Array): void {
		if (!this.read()) return;
		this.noted = true;
		Atomics.store(slots, Slot.BuildsAheadStall, 1);
	}

	/** Stores the note once the control `slots` show a stall that this start measured. */
	follow(slots: Int32Array): void {
		if (this.noted || Atomics.load(slots, Slot.BuildsAheadStall) === 0) return;
		this.noted = true;
		this.save();
	}

	/** Stores that this start's builds ahead stalled its frames. */
	save(): void {
		try {
			this.storage?.setItem(this.key, this.facts);
		} catch {
			// The next start measures the builds ahead again.
		}
	}
}
