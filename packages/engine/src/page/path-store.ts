// What the page and the browser remember of a GPU that refused a shader of the engine on the WebGPU
// path that the engine chose by itself. A canvas that gave out a WebGPU context gives no WebGL2
// context, so that start cannot change its path. The next start in the page draws with WebGL2, from
// the page's own memory, which ends with the page. A note in localStorage, one for the whole site,
// does the same for later visits. A text of the compiler that is known to last writes the note at
// once. Any other refusal leaves a suspicion first, and only a second one in another page load, some
// minutes later, makes it a note. The store holds the facts that both depend on: the engine's
// version, the browser's version and what WebGPU reports of the GPU. A start with other facts forgets
// them and tries WebGPU again, as a new browser or engine may hold the repair. Storage that cannot be
// read or written counts as empty.

import { userAgent as hostUserAgent } from '../host/services/device';
import { timeOrigin as hostTimeOrigin } from '../host/services/timers';
import { VERSION } from '../shared/version';
import type { CapabilityReport } from './capabilities';
import { pageStorage } from './start-marker';

/** The one key of the site's note. */
const KEY = 'null3d.path';

/**
 * The compiler's texts that are known to come again at each start. Arm's compiler gives this one for
 * an array in the engine's shaders, on the phones that Chrome gives WebGPU's compatibility mode alone.
 */
const LASTING = /\bS0032: no default precision defined for variable/;

/**
 * How long after a refusal the next one counts as a second, in milliseconds. A fault that passes, such
 * as a site that is being deployed or a driver that just failed, has then had the time to pass.
 */
const APART_MS = 10 * 60 * 1000;

/** How long a note without a lasting text holds, in milliseconds. */
const UNPROVEN_LIFE_MS = 7 * 24 * 3600 * 1000;

/** What the browser keeps for the site: a suspicion, or a note once `noted` is true. */
interface StoredRefusal {
	/** The facts that the refusal depends on, as `pathConditions` gives them. */
	conditions: string;
	/** The failure's message, which quotes the compiler's or the browser's reason. */
	reason: string;
	/** When the refusal came, as `Date.now()` counts. */
	at: number;
	/** The page load that met it, by the time that the load began. */
	load: number;
	/** The address of the scene that met it. */
	scene: string;
	noted?: boolean;
	/** When the note becomes a suspicion again. A note with a lasting text has none. */
	until?: number;
}

/** What one page remembers until it goes away. */
export interface PageMemory {
	/** The message of the refusal that ended a start in this page. */
	refusal?: string;
}

/** The memory of this page. */
const PAGE: PageMemory = {};

/** True once a start in this page ended because the GPU refused a shader of the engine. */
export const refusedInPage = (): boolean => PAGE.refusal !== undefined;

/**
 * The facts that a refused path depends on, as one text: the engine's version, the browser's name
 * and version, and what WebGPU reports of the GPU.
 */
export function pathConditions(
	{ webgpu }: Pick<CapabilityReport, 'webgpu'>,
	browser: string = hostUserAgent(),
): string {
	return JSON.stringify([VERSION, browser, webgpu.adapterInfo, webgpu.coreFeaturesAndLimits]);
}

/** True for a note whose time is not over. */
const stands = ({ noted, until }: StoredRefusal): boolean =>
	noted === true && !(until !== undefined && until <= Date.now());

/**
 * True when the site's note, written by this engine in this browser, will likely turn the start to
 * WebGL2. The page asks before WebGPU has reported the GPU, so `PathStore.read` still decides.
 */
export function refusedBefore(
	storage: Storage | undefined = pageStorage(),
	browser: string = globalThis.navigator?.userAgent ?? '',
): boolean {
	try {
		const stored = JSON.parse(storage?.getItem(KEY) ?? 'null') as StoredRefusal | null;
		if (!stored || !stands(stored)) return false;
		const [version, name] = JSON.parse(stored.conditions) as unknown[];
		return version === VERSION && name === browser;
	} catch {
		return false;
	}
}

/** The refused WebGPU path, for one start of a scene. */
export class PathStore {
	/** The suspicion that an earlier page load left. */
	private before: StoredRefusal | undefined;
	/** What this start's refusals left in the browser. */
	private left: 'suspicion' | 'note' | undefined;

	/**
	 * `conditions` are the start's, as `pathConditions` gives them. `storage` is the page's
	 * localStorage, or null to keep nothing beyond the page. `page` and `load` stand in for the page's
	 * memory and the time that its load began in tests.
	 */
	constructor(
		private readonly scene: string,
		private readonly conditions: string,
		private readonly storage: Storage | null | undefined = pageStorage(),
		private readonly page: PageMemory = PAGE,
		private readonly load: number = hostTimeOrigin(),
	) {}

	/**
	 * Why an earlier start's WebGPU path failed, or undefined when nothing speaks against the path. A
	 * note with other facts than this start's is removed, and one whose time is over counts as a
	 * suspicion.
	 */
	read(): string | undefined {
		const note = this.readNote();
		return this.page.refusal ?? note;
	}

	/** The reason of the site's note, if it holds for this start. Keeps a suspicion for `fail`. */
	private readNote(): string | undefined {
		try {
			const text = this.storage?.getItem(KEY);
			if (!text) return undefined;
			const stored = JSON.parse(text) as StoredRefusal | null;
			if (stored?.conditions !== this.conditions) this.storage?.removeItem(KEY);
			else if (stands(stored)) return String(stored.reason);
			else this.before = stored;
		} catch {
			// Storage that fails, or a text that is no note, leaves the choice to the engine.
		}
		return undefined;
	}

	/**
	 * Hears that the GPU refused a shader of the engine in this start, with the failure's message.
	 * `ended` says that the start ended with it, rather than drew on without some objects. Gives back
	 * which starts draw with WebGL2 for it: those of the whole `site`, those of this `page` alone, or
	 * none.
	 */
	fail(reason: string, ended: boolean): 'site' | 'page' | undefined {
		const { before } = this;
		const lasting = LASTING.test(reason);
		if (ended || lasting) this.page.refusal ??= reason;
		const at = Date.now();
		const second = before !== undefined && before.load !== this.load && at - before.at >= APART_MS;
		if (this.left !== 'note' && (lasting || second)) {
			const until = lasting ? undefined : at + UNPROVEN_LIFE_MS;
			if (this.save(reason, at, { noted: true, until })) this.left = 'note';
		} else if (!this.left && !before && this.save(reason, at)) this.left = 'suspicion';
		if (this.left === 'note') return 'site';
		return this.page.refusal === undefined ? undefined : 'page';
	}

	/**
	 * Hears that this start drew on the WebGPU path. It clears the suspicion that the same scene left.
	 * Another scene may draw without the shader that failed, so it proves nothing.
	 */
	drew(): void {
		if (this.left || this.before?.scene !== this.scene) return;
		try {
			this.storage?.removeItem(KEY);
		} catch {
			// The suspicion stays, and it alone changes nothing.
		}
	}

	/** Writes a suspicion or a note. False when the browser keeps none. */
	private save(reason: string, at: number, note?: Pick<StoredRefusal, 'noted' | 'until'>): boolean {
		const { conditions, load, scene, storage } = this;
		if (!storage) return false;
		const stored: StoredRefusal = { conditions, reason, at, load, scene, ...note };
		try {
			storage.setItem(KEY, JSON.stringify(stored));
			return true;
		} catch {
			return false;
		}
	}
}
