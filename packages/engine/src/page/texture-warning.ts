// What the page's texture watch says in a development build when no texture report arrives: which
// part of the start the scene is still in. A release build leaves this module out, and its watch
// says only which item the last report named.

import { Slot } from '../shared/control';
import {
	TEXTURE_STALL_SECONDS,
	type TextureProgressCurrent,
	type TextureWaitReason,
} from '../shared/texture-progress';

/** What an item that a report named waited for, as the warning says it. */
const WAITS: Record<TextureWaitReason, string> = {
	turn: 'its turn behind an earlier residency group',
	load: 'its file to download and parse',
	decode: 'its data to download and decode',
	upload: 'its first map to upload',
	'first-frame': 'the first frame before its full chain uploads',
	'full-chain': 'its full chain to upload',
};

/** The part of its start that a scene is in, as the page knows it. */
export interface SceneStart {
	/** True once the scene's setup runs, so its module and every import of it have loaded. */
	readonly setupStarted: boolean;
	/** The control block's slots, where the thread that draws publishes its pipeline builds. */
	readonly slots: Int32Array;
	/** The pipelines that had started to build before this scene. */
	readonly buildsBefore: number;
}

/**
 * The warning for a texture load that reported nothing for the stall period. `current` is the item
 * that the last report named, if one did.
 */
export function textureWarning(
	current: TextureProgressCurrent | undefined,
	{ setupStarted, slots, buildsBefore }: SceneStart,
): string {
	const silence = `The texture load reported nothing for ${TEXTURE_STALL_SECONDS} seconds`;
	if (!setupStarted)
		return `${silence}, because the scene's setup has not started. The page still waits for the engine's files, or for the sketch's module and its imports. A dev server compiles a shader when a page first asks for it, which can take a minute or more: see the server's console.`;
	const blocked = "The thread that loads may be blocked: check the console of the sketch's worker.";
	if (current !== undefined)
		return `${silence}. The last report named ${current.address}, which waited for ${WAITS[current.reason]}. ${blocked}`;
	const pending = Atomics.load(slots, Slot.PipelinesPending);
	if (pending === 0) return `${silence}. ${blocked}`;
	const started = Math.max(pending, Atomics.load(slots, Slot.PipelinesStarted) - buildsBefore);
	return `${silence}. The scene still builds ${pending} of ${started} GPU programs.`;
}
