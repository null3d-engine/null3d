// Figures that a setup's texture loads share between the thread that loads and the page that draws
// the loading screen: how long a load may wait without progress before it is a stall, how often a
// running load reports, the shape of the figures a report carries, and the residency groups' names.

import { EngineError } from '../errors/engine-error';

/**
 * The residency group of every texture and load that names none: the textures that the first
 * frame waits for.
 */
export const FIRST_VIEW_GROUP = 'first-view';

/**
 * The name of a residency group that `call` got: the first view's for none. Throws E1226 for a
 * name that is not a non-empty string.
 */
export function groupName(group: unknown, call: string): string {
	if (group === undefined) return FIRST_VIEW_GROUP;
	if (typeof group === 'string' && group !== '') return group;
	throw new EngineError(
		'E1226',
		`${call}() got the group ${typeof group === 'string' ? "''" : String(group)}, which names no group. Name a group with a non-empty string, or leave it out for '${FIRST_VIEW_GROUP}'.`,
	);
}

/**
 * The name of the page's message to the sketch thread, in a development build, that the page waits
 * for a residency group, so the thread can warn when no load names it.
 */
export const RESIDENT_WAIT = 'null3d:resident-wait';

/** The seconds without a change of counts after which a texture load is stalled. */
export const TEXTURE_STALL_SECONDS = 30;

/** The step that a development build's sketch worker reports as the sketch's setup begins. */
export const SETUP_STARTED = 'setup started';

/**
 * The development warning of a wait, by `call`, for the residency group `group` that no load or
 * texture has named for the stall's seconds, counted from the first frame or from the wait when it
 * came later.
 */
export function unnamedGroupWarning(call: string, group: string): string {
	return `null3D: ${call}('${group}') has waited ${TEXTURE_STALL_SECONDS} seconds of the scene's time for a residency group that no load or texture names. The count starts at the first frame, or at the wait when it came later. Check the name against the group option of the loads: the wait resolves only once a load of that group has run and its textures are on the GPU.`;
}

/** The options that a wait for a residency group takes. */
const RESIDENT_OPTIONS: readonly string[] = ['full'];

/**
 * Throws E1213 for options of `call`, a wait for a residency group, that are not an object, or
 * that hold an option that the wait does not take, or a `full` that is not a boolean. Development
 * builds only.
 */
export function checkResidentOptions(options: unknown, call: string): void {
	if (options === undefined) return;
	if (typeof options !== 'object' || options === null)
		throw new EngineError(
			'E1213',
			`${call}() got ${String(options)}, which is not an object of options.`,
		);
	for (const [key, value] of Object.entries(options)) {
		if (!RESIDENT_OPTIONS.includes(key))
			throw new EngineError(
				'E1213',
				`${call}() got the option "${key}", which a wait for a residency group does not take. It takes \`full\`: leave the options out for the first maps.`,
			);
		if (key === 'full' && typeof value !== 'boolean')
			throw new EngineError(
				'E1213',
				`${call}() got full ${String(value)}: give true for the full chains, or leave it out for the first maps.`,
			);
	}
}

/** The milliseconds between two reports of a running load, even while its counts hold still. */
export const TEXTURE_HEARTBEAT_MS = 1000;

/**
 * What the item that a texture stage names waits for, as `onProgress` reports it:
 *
 * - `'turn'`: a later group's load waits until the groups before it have no load running and hold
 *   their full chains on the GPU. Its files download only then.
 * - `'load'`: the load downloads or reads its file before it knows its textures, or builds what it
 *   makes from the file after them.
 * - `'decode'`: the texture's data downloads, decodes or transcodes.
 * - `'upload'`: the texture's first map waits for its share of the frame upload budget.
 * - `'first-frame'`: the full chain of a reduced first map waits for the first frame to draw.
 * - `'full-chain'`: the full chain of a reduced first map waits for its share of the frame upload
 *   budget.
 *
 * @category api/engine
 */
export type TextureWaitReason =
	| 'turn'
	| 'load'
	| 'decode'
	| 'upload'
	| 'first-frame'
	| 'full-chain';

/**
 * The item that a texture stage waits for, as `onProgress` reports it.
 *
 * @category api/engine
 */
export interface TextureProgressCurrent {
	/**
	 * A file's address, or a label such as `<gltf> image 3` for an image that a model embeds. A
	 * load that waits with no texture named yet gives the address of its file. An environment made
	 * from pixels gives the call's name, `assets.environmentFromData`.
	 */
	address: string;
	/** What the item waits for. */
	reason: TextureWaitReason;
	/** How many seconds the item has waited. */
	seconds: number;
	/**
	 * True when this stage has made no progress for 30 seconds. Each stage keeps its own clock, so
	 * progress in one stage does not clear the other's stall.
	 */
	stalled: boolean;
}

/** The figures of one texture stage beyond its counts. */
export interface TextureProgressFigures {
	/** Textures that the stage finished each second, measured over its recent reports. */
	perSecond?: number;
	/** Seconds that the stage needs to finish its known work at `perSecond`, when it moves. */
	etaSeconds?: number;
	/**
	 * The texel bytes that the upload stage has put on the GPU: a texture's full-level bytes once
	 * its full chain is up, and its reduced chain's bytes while a reduced first map waits for it.
	 */
	texelBytesDone?: number;
	/** The full-level texel bytes of the textures that decoded so far: the upload stage's known work. */
	texelBytesTotal?: number;
	/**
	 * The share of the group's texture work that is done, from 0 to 1, weighted by texel bytes. It
	 * never falls while the group loads, and it is 1 only once no load of the group runs and every
	 * texture of the group holds its full chain on the GPU.
	 */
	fraction?: number;
	/** The item that the stage waits for now. */
	current?: TextureProgressCurrent;
}
