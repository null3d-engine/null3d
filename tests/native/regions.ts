// What the recorder must know of the core's calls: which of them give addresses, how many bytes lie
// behind an address where the call alone says so, and what may differ between two builds.

import * as C from '../../packages/engine/src/generated/core';
import { lightImageHalves } from '../../packages/engine/src/scene/light-images';

/** The calls whose result is an address in engine memory, or 0. */
const ADDRESS_CALLS: ReadonlySet<string> = new Set([
	'animationArrays',
	'animationStaging',
	'areaLightTables',
	'arraysMovedAddress',
	'backgroundValues',
	'batchArrays',
	'callValues',
	'commandRing',
	'debugLineArrays',
	'debugTwoStep',
	'drawListAddress',
	'effectTextures',
	'effectValues',
	'environmentValues',
	'jobsStopAddress',
	'jobsWakeAddress',
	'jobsYieldAddress',
	'lightImage',
	'lightProbeValues',
	'materialRow',
	'memoryEpoch',
	'meshArrays',
	'meshPlanningPart',
	'morphWeightsAddress',
	'particleEmitterBlock',
	'particleRecordBlock',
	'particleRecords',
	'particleSubMatrices',
	'particleValues',
	'passReadAddress',
	'pickResultAddress',
	'postValues',
	'queryArrays',
	'reserveBatchRanges',
	'reserveObjects',
	'sceneArrays',
	'setTextureData',
	'setTextureRegion',
	'splatChunkField',
	'splatPackPlan',
	'updateMemoryRegister',
	'worldMatrixAddress',
]);

/** The fields whose call gives a count in place of an address. */
const COUNT_FIELDS: Readonly<Record<string, number>> = {
	commandRing: C.RING_FIELD_CAPACITY,
	queryArrays: C.QUERY_HIT_CAPACITY,
};

/** Whether a call's result is an address. */
export function givesAddress(name: string, values: readonly unknown[]): boolean {
	return ADDRESS_CALLS.has(name) && !(name in COUNT_FIELDS && COUNT_FIELDS[name] === values[0]);
}

/** Bytes of one material row, as the renderer's row layout holds it. */
const MATERIAL_ROW_BYTES = 608;

/**
 * Reads that the readback ring holds at once, each `passReadStride` bytes long.
 */
export const PASS_READ_RING = 4;

/** The bytes behind an address, for the calls whose name and arguments give them. */
export const REGION_BYTES: Readonly<Record<string, (values: readonly number[]) => number>> = {
	animationStaging: ([words = 0]) => words * 4,
	arraysMovedAddress: () => 4,
	backgroundValues: () => C.BACKGROUND_VALUE_COUNT * 4,
	callValues: () => C.CALL_VALUE_COUNT * 8,
	debugTwoStep: () => 5 * 4,
	effectTextures: () => C.EFFECT_TEXTURES * 4,
	effectValues: () => C.EFFECT_FLOATS * 4,
	environmentValues: () => C.ENVIRONMENT_VALUE_COUNT * 4,
	lightImage: ([, size = 0]) => lightImageHalves(size) * 2,
	lightProbeValues: () => C.LIGHT_PROBE_VALUE_COUNT * 4,
	materialRow: () => MATERIAL_ROW_BYTES,
	memoryEpoch: () => 4,
	meshArrays: ([words = 0]) => words * 4,
	particleEmitterBlock: ([, floats = 0]) => floats * 8,
	particleRecordBlock: ([count = 0]) => count * C.PARTICLE_BIRTH_FLOATS * 4,
	postValues: () => C.POST_VALUE_COUNT * 4,
	reserveObjects: ([count = 0]) => count * 4,
	splatPackPlan: ([slots = 0]) => slots * 4,
	worldMatrixAddress: () => C.CORE_MATRIX_FLOATS * 8,
};

/** The place of the format among the arguments of each call that makes a texture. */
export const TEXTURE_FORMAT_ARGUMENT: Readonly<Record<string, number>> = {
	createTexture: 3,
	createVolumeTexture: 3,
	createCubeTexture: 2,
};

/** The bytes of a texel by texture format. The blocks of compressed formats come with a length. */
export const TEXEL_BYTES: Readonly<Record<number, number>> = {
	[C.TEXTURE_FORMAT_LINEAR]: 4,
	[C.TEXTURE_FORMAT_SRGB]: 4,
	[C.TEXTURE_FORMAT_HALF_FLOAT]: 8,
	[C.TEXTURE_FORMAT_SHARED_EXPONENT]: 4,
};

/**
 * Calls whose bytes TypeScript reads or writes at once, before its next call. That call takes the
 * bytes, or the core gives their memory to something else.
 */
export const BRIEF: readonly string[] = [
	'animationStaging',
	'areaLightTables',
	'lightImage',
	'meshArrays',
	'meshPlanningPart',
	'particleRecordBlock',
	'reserveObjects',
	'setTextureData',
	'setTextureRegion',
];

/** The arrays that the core's count of moves covers. */
export const MOVING: readonly string[] = ['sceneArrays', 'animationArrays'];

/** The regions that a call frees or moves: those of the thing that its first argument names. */
export const REGION_ENDS: Readonly<Record<string, readonly string[]>> = {
	destroyBatch: ['batchArrays', 'reserveBatchRanges'],
	destroyParticles: [
		'particleRecords',
		'particleValues',
		'particleEmitterBlock',
		'particleSubMatrices',
	],
	destroyMaterial: ['materialRow'],
	splatChunkPrepare: ['splatChunkField'],
	splatChunkDestroy: ['splatChunkField'],
	splatChunksDrop: ['splatChunkField'],
};

/**
 * Regions whose bytes differ by design. The register holds the sizes of the core's own records,
 * which have 64-bit pointers in a native build. The job system's words belong to its threads.
 */
export const UNCHECKED: readonly string[] = [
	'updateMemoryRegister',
	'jobsWakeAddress',
	'jobsStopAddress',
	'jobsYieldAddress',
	'drawListAddress',
];

/**
 * Calls whose result differs by design: the build's kind, which each side's provenance asserts,
 * what the heap holds, whose static part and records differ, the loops that went to the job
 * workers, whose count the player sets, and measured times.
 */
export const LOOSE_RESULTS: ReadonlySet<string> = new Set([
	'isThreadedBuild',
	'heapRoom',
	'takeHandedUs',
	'takeHandedWork',
	'takeJobBusyUs',
]);
