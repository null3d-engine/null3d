// Turns a failure the engine core reported into an EngineError. The core reports a numeric code
// from the engine's error table and two detail numbers; this names the call and the object.

import {
	ANIMATION_MAX_CLIP_KEYS,
	ANIMATION_PROBLEM_KEYS,
	LEVEL_PROBLEM_ERRORS,
	LEVEL_PROBLEM_FORMAT,
	LEVEL_PROBLEM_MATERIAL,
	LEVEL_PROBLEM_MESH,
	LEVEL_PROBLEM_TOO_MANY,
} from '../generated/core';
import { SIZE_MAX_MATERIALS } from '../generated/gpu';
import { EngineError, isErrorCode } from './engine-error';
import type { ErrorCode } from './fixes';

/** The core's error functions, which every build exports. */
export interface CoreErrors {
	lastErrorCode(): number;
	lastErrorDetail(index: number): number;
	/** The message of the last render graph error, with the passes and resources by name. */
	renderGraphMessage?(): string;
}

/**
 * The name that errors give a change that a call queued for the next frame. The frame applies the
 * changes of every call at once, so the call that queued a failing change is not known.
 */
export const QUEUED_CHANGE = 'a queued change';

const MB = 1024 * 1024;

/** Stores of fixed capacity, by the core's resource number: each store, and what it holds. */
const RESOURCES: Record<number, readonly [store: string, unit: string]> = {
	1: ['scene', 'objects'],
	2: ['batch table', 'batches'],
	3: ['command ring', 'changes'],
	4: ['background task queue', 'tasks'],
	5: ['frame arena', 'bytes'],
	6: ['animation table', 'animated objects'],
	7: ['animation table', 'joints'],
	8: ['morph weight table', 'morph weights'],
};

/** What the renderer ran out of, by the first detail of E1501, given its second detail. */
const RENDER_LIMITS: Record<number, string | ((value: string) => string)> = {
	1: (megabytes) => `the frame's commands pass the ${megabytes} MB that its draw list can hold`,
	7: 'the mesh does not fit the mesh buffers',
	8: "the frame's uploads do not fit the room the renderer set aside for them",
	10: 'the texture table is full',
	11: "the texture's format, sampler settings or image size is not one the engine draws",
	12: (megabytes) =>
		`the skinned vertices of the characters in the scene pass the ${megabytes} MB that GPU skinning holds on this device`,
	13: (pages) =>
		`the skinned meshes fill more than ${pages} mesh pages, the most that GPU skinning reads`,
	14: (views) =>
		`the frame draws ${views} views, the camera's included, which is the most it draws`,
	16: (lights) =>
		`all ${lights} places for light pictures are taken, and spot light maps, rectangle light pictures and lamp patterns share them`,
	// The ceiling is `MAX_ATLAS_BYTES` in crates/null3d-render/src/shadow_tiles.rs.
	18: (megabytes) =>
		`the shadow atlas would need ${megabytes} MB, more than the 1,024 MB it may take; name a smaller heroTileSize or fewer shadowTiles`,
	19: (bytes) =>
		`a buffer that the frame fills needs more than the ${bytes} bytes that one GPU buffer may take on this device`,
	20: (texels) => `a light's image of ${texels} texels a side is not a size that an image takes`,
	21: (arrays) =>
		`the engine made all ${arrays} texture arrays that it has room for; each size and format of texture takes an array of its own, so use fewer different sizes`,
	22: (limit) =>
		`the frame's passes use more than ${limit} textures, or draw into more than ${limit} layers of them`,
};

/** What the renderer ran out of, for the details `limit` and `value` of E1501. */
function renderLimit(limit: number, value: number): string {
	const text = RENDER_LIMITS[limit] ?? 'a render limit was reached';
	return typeof text === 'string' ? text : text(value.toLocaleString('en-US'));
}
/**
 * The places of the material table that `taken` materials hold, of which `waiting` belong to
 * destroyed materials that something still uses or that the frame being recorded may still draw,
 * in words for a message.
 */
export function materialPlaces(taken: number, waiting: number): string {
	const count = (n: number) => n.toLocaleString('en-US');
	const held =
		waiting > 0
			? `, ${count(waiting)} of them by destroyed materials that objects, batches, levels or the override material still use, or that the frame being recorded may still draw`
			: '';
	return `${count(taken)} of ${count(SIZE_MAX_MATERIALS)} places taken${held}`;
}

const TOO_MANY_SOURCES = 3;
const MATERIALS_FULL = 4;
const TEXTURE_TOO_LARGE = 9;
const UNKNOWN_MATERIAL = 5;
const UNKNOWN_MESH = 6;
const BAD_LEVELS = 15;
const NOT_A_VOLUME = 17;

/** What is wrong with levels of detail that a mesh refused, by the core's problem. */
const LEVEL_PROBLEMS: Record<number, string> = {
	[LEVEL_PROBLEM_TOO_MANY]: 'a mesh takes at most 15 lower levels',
	[LEVEL_PROBLEM_ERRORS]: 'each error must be finite, above 0 and above the error before it',
	[LEVEL_PROBLEM_MESH]: 'a level is not a live mesh of this engine, or is the base mesh itself',
	[LEVEL_PROBLEM_FORMAT]:
		"a level's vertices have other attributes than the base mesh's, such as texture coordinates or tangents that the base mesh has and the level lacks",
	[LEVEL_PROBLEM_MATERIAL]: 'a level names a material that is destroyed',
};

/** The core's report of a request of the largest size, which stands for 4 GiB or more. */
const LARGEST_REQUEST = 0xffff_ffff;

/**
 * What memory refused, in words: the size of the request that the engine could not get, and the
 * memory's declared maximum in MiB, which `maximumMiB` gives, or 0 for a memory without one.
 */
export function memoryRefusal(bytes: number, maximumMiB: number): string {
	const size = bytes >= LARGEST_REQUEST ? 'at least 4,096 MB' : `${Math.ceil(bytes / MB)} MB`;
	const under =
		maximumMiB > 0 ? ` under its memory maximum of ${maximumMiB.toLocaleString('en-US')} MiB` : '';
	return `the engine could not get ${size} more memory${under}.`;
}

/**
 * The error for the core's last failure. `call` names the API call, such as 'createMesh', or in
 * words what failed, such as 'the frame' or a queued change. `what` describes the object it was
 * about, such as '"Player"'.
 */
export function coreFailure(core: CoreErrors, call: string, what = 'an object'): EngineError {
	const code = core.lastErrorCode();
	const [a, b] = [core.lastErrorDetail(0), core.lastErrorDetail(1)];
	const error = (id: ErrorCode, detail: string) => new EngineError(id, detail);
	// Only the name of a call, which has no spaces, gets parentheses.
	const isCall = !call.includes(' ');
	const name = isCall ? `${call}()` : call;
	switch (code) {
		case 1101:
			return error(
				'E1101',
				`${name} ${isCall ? 'was called on' : 'named'} ${what} (slot ${a}), which was destroyed in frame ${b}.`,
			);
		case 1102: {
			const [store, unit] = RESOURCES[a] ?? ['store', 'items'];
			return error('E1102', `${name} failed: the ${store} already holds ${b} ${unit}.`);
		}
		case 1103:
			return error('E1103', `${name} got an object that is not from this engine.`);
		case 1104:
			return error(
				'E1104',
				`${name} on ${what} (slot ${a}) would put it under its own descendant (slot ${b}).`,
			);
		case 1105:
			return error('E1105', `the engine core received command ${a}.`);
		case 1106:
			return error('E1106', `${name} named ${what} (slot ${a}), which the engine never created.`);
		case 1107:
			return error('E1107', `the object in slot ${a} was created twice.`);
		case 1108:
			return error('E1108', `${name} got ${a}, above the limit of ${b}.`);
		case 1109:
			return error('E1109', `${name} failed: ${memoryRefusal(a, b)}`);
		case 1111:
			return error(
				'E1111',
				`${name} was called on ${what}, whose skeleton an animated object (instance ${b}) still uses.`,
			);
		case 1218:
			if (a === ANIMATION_PROBLEM_KEYS)
				return error(
					'E1218',
					`${name} on ${what} failed: the clip would hold ${b.toLocaleString('en-US')} keys (its frames times its tracks), more than the ${ANIMATION_MAX_CLIP_KEYS.toLocaleString('en-US')} that one clip may hold.`,
				);
			return error(
				'E1218',
				`${name} on ${what} failed: the engine refused the animation data or call (problem ${a}, at ${b}).`,
			);
		case 1403:
			return error('E1403', `${name} ran before the engine core started.`);
		case 1501:
			if (a === TOO_MANY_SOURCES)
				return error(
					'E1501',
					`${name} failed: the scene has more objects and instance rows than this device can cull and draw (${b.toLocaleString('en-US')} at most).`,
				);
			if (a === MATERIALS_FULL)
				return error(
					'E1501',
					`${name} failed: the material table is full (${materialPlaces(SIZE_MAX_MATERIALS, b)}).`,
				);
			if (a === TEXTURE_TOO_LARGE)
				return error(
					'E1501',
					`${call}() failed: the texture is larger than the ${b} pixels a side that this device's texture arrays hold.`,
				);
			if (a === NOT_A_VOLUME)
				return error(
					'E1222',
					`${name} got a texture that is not a 3D texture. Make the grid's texture with LightProbeGridData.toTexture().`,
				);
			if (a === BAD_LEVELS)
				return error(
					'E1221',
					`${name} failed: ${LEVEL_PROBLEMS[b] ?? 'the mesh cannot take these levels'}.`,
				);
			if (a === UNKNOWN_MATERIAL || a === UNKNOWN_MESH)
				return error(
					'E1103',
					`${name} got a ${a === UNKNOWN_MESH ? 'mesh' : 'material'} that is not from this engine.`,
				);
			return error('E1501', `${name} failed: ${renderLimit(a, b)}.`);
		case 1502:
		case 1503:
		case 1504:
		case 1505: {
			// The core's message starts with the code, which the error adds itself.
			const message = core.renderGraphMessage?.().replace(/^E\d+: /, '');
			return error(
				`E${code}` as ErrorCode,
				message
					? `${name} failed: ${message}`
					: `${name} failed: the render graph does not compile.`,
			);
		}
		case 1506:
			return error(
				'E1506',
				`${name} failed: a draw whose instance count the GPU writes arrived after the first frame, and this device draws directly.`,
			);
		default: {
			const id = `E${code}`;
			return error(
				isErrorCode(id) ? id : 'E1105',
				`${name} failed in the engine core with code ${code}.`,
			);
		}
	}
}
