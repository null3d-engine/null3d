// The refused GPU path: a note in the page's localStorage, one per sketch, that the GPU refused a
// shader of the engine on the WebGPU path that the engine chose by itself. A canvas that gave out a
// WebGPU context gives no WebGL2 context, so that start cannot change its path. The next start of
// the sketch finds the note and draws with WebGL2. Where the compiler's own text proves the refusal,
// one failed start writes the note. A pipeline that the browser refused without that text leaves a
// suspicion first, and only a second failed start in a row makes it a note. The store holds the
// facts that both depend on: the engine's build, the browser's version and what WebGPU reports of
// the GPU. A start with other facts forgets them and tries WebGPU again, as a new browser or engine
// may hold the repair. Storage that cannot be read or written counts as empty.

import type { EngineError } from '../errors/engine-error';
import { PIPELINE_REFUSED, SHADER_REFUSED } from '../shared/tier';
import { VERSION } from '../shared/version';
import type { CapabilityReport } from './capabilities';
import { pageStorage } from './start-marker';

const KEY_PREFIX = 'null3d.path:';

/**
 * How long a note without the compiler's text lasts, in milliseconds. Such a failure can also come
 * from a site that mixes the files of two builds, where nothing on the device is wrong.
 */
const UNPROVEN_LIFE_MS = 7 * 24 * 3600 * 1000;

/** What the store keeps for a sketch. */
interface StoredRefusal {
	/** The facts that the refusal depends on, as `pathConditions` gives them. */
	conditions: string;
	/** The failure's message, which quotes the compiler's or the browser's reason. */
	reason: string;
	/** When the note becomes a suspicion again, as `Date.now()` counts. A suspicion holds 0. */
	until?: number;
}

/**
 * The facts that a refused path depends on, as one text: the engine's version and the address of
 * its core, which a bundler names after its content, the browser's name and version, and what
 * WebGPU reports of the GPU.
 */
export function pathConditions(
	{ webgpu }: Pick<CapabilityReport, 'webgpu'>,
	core: string,
	browser: string = globalThis.navigator?.userAgent ?? '',
): string {
	return JSON.stringify([VERSION, core, browser, webgpu.adapterInfo, webgpu.coreFeaturesAndLimits]);
}

/**
 * What a failure says of the GPU path: that the GPU's compiler `refused` a shader of the engine, or
 * that the browser refused a pipeline of the engine without the compiler's text, which makes the
 * path `suspect`. Either ends the drawing (E1404), or leaves objects out of the picture after a
 * second try (E1307). Nothing that can pass counts, such as a lost GPU or a full memory, and a
 * refused shader of the sketch is for its author.
 */
export function pathVerdict({
	code,
	message,
}: Pick<EngineError, 'code' | 'message'>): 'refused' | 'suspect' | undefined {
	if (code !== 'E1404' && code !== 'E1307') return undefined;
	if (message.includes(SHADER_REFUSED)) return 'refused';
	return message.includes(PIPELINE_REFUSED) ? 'suspect' : undefined;
}

/** The refused WebGPU path of one sketch, for one start of it. */
export class PathStore {
	private readonly key: string;
	/** True when the last start of the sketch left a suspicion. */
	private suspected = false;
	/** What this start's failures left: nothing, a suspicion or a note. */
	private left: 'suspicion' | 'note' | undefined;

	/**
	 * `conditions` are the start's, as `pathConditions` gives them. `storage` stands in for the
	 * page's localStorage in tests.
	 */
	constructor(
		sketchUrl: string,
		private readonly conditions: string,
		private readonly storage: Storage | undefined = pageStorage(),
	) {
		this.key = KEY_PREFIX + sketchUrl;
	}

	/**
	 * Why earlier starts' WebGPU path failed, or undefined when no note applies. A note with other
	 * facts than this start's is removed, and one whose time is over counts as a suspicion.
	 */
	read(): string | undefined {
		try {
			const text = this.storage?.getItem(this.key);
			if (!text) return undefined;
			const stored = JSON.parse(text) as Partial<StoredRefusal> | null;
			if (stored?.conditions !== this.conditions) this.storage?.removeItem(this.key);
			else if (stored.until !== undefined && !(stored.until > Date.now())) this.suspected = true;
			else return String(stored.reason);
		} catch {
			// Storage that fails, or a text that is no note, leaves the choice to the engine.
		}
		return undefined;
	}

	/**
	 * Hears a failure of this start on the WebGPU path. True when the next start draws with WebGL2
	 * for it.
	 */
	fail(error: Pick<EngineError, 'code' | 'message'>): boolean {
		const verdict = pathVerdict(error);
		// One start gives one suspicion, however many of its pipelines fail.
		if (!verdict || this.left === 'note') return false;
		const proven = verdict === 'refused';
		const gives = proven || this.suspected;
		if (gives || !this.left)
			this.save({
				conditions: this.conditions,
				reason: error.message,
				...(proven ? {} : { until: gives ? Date.now() + UNPROVEN_LIFE_MS : 0 }),
			});
		this.left = gives ? 'note' : 'suspicion';
		return gives;
	}

	/** Hears that this start drew on the WebGPU path, which clears the last start's suspicion. */
	drew(): void {
		if (!this.suspected || this.left) return;
		try {
			this.storage?.removeItem(this.key);
		} catch {
			// The suspicion stays, and it alone changes nothing.
		}
	}

	private save(stored: StoredRefusal): void {
		try {
			this.storage?.setItem(this.key, JSON.stringify(stored));
		} catch {
			// The next start tries WebGPU again.
		}
	}
}
