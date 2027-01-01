// The vertex layout of a particle system's records, one record per instance: the birth place and
// birth time as four 32-bit floats, the start velocity as three, then the lifetime and the seed
// packed in one 32-bit word, which the shader reads as an integer. The WebGPU backend gives it to
// the pipeline as is, and the WebGL2 backend makes a vertex array from it, with a divisor for each
// attribute of the instance's step.

import { PARTICLE_RECORD_BYTES } from '../generated/core';

export const PARTICLE_RECORDS: GPUVertexBufferLayout = {
	arrayStride: PARTICLE_RECORD_BYTES,
	stepMode: 'instance',
	attributes: [
		{ shaderLocation: 0, offset: 0, format: 'float32x4' },
		{ shaderLocation: 1, offset: 16, format: 'float32x3' },
		{ shaderLocation: 2, offset: 28, format: 'uint32' },
	],
};

/**
 * The records that a strip's stretch reads, in the shader's order of locations: the stretch's own,
 * the one before it, the one after it, and the one after that. The number is the place of each from
 * the record before the stretch's own, where the first vertex slot starts.
 */
const STRIP_PLACES = [1, 0, 2, 3] as const;

/** The attributes of the record at `place`, whose locations start at `first`, `offset` bytes on. */
const attributesOf = (first: number, offset: number): GPUVertexAttribute[] =>
	[...PARTICLE_RECORDS.attributes].map((attribute) => ({
		...attribute,
		shaderLocation: attribute.shaderLocation + first,
		offset: attribute.offset + offset,
	}));

/** The four vertex slots of a strip on WebGPU, each bound one record after the one before it. */
export const STRIP_RECORDS: readonly GPUVertexBufferLayout[] = [0, 1, 2, 3].map((place) => ({
	arrayStride: PARTICLE_RECORD_BYTES,
	stepMode: 'instance',
	attributes: attributesOf(3 * STRIP_PLACES.indexOf(place as 0 | 1 | 2 | 3), 0),
}));

/**
 * The same records through one buffer on WebGL2, whose attributes may start past the buffer's step.
 */
export const STRIP_RECORDS_WEBGL2: GPUVertexBufferLayout = {
	arrayStride: PARTICLE_RECORD_BYTES,
	stepMode: 'instance',
	attributes: STRIP_PLACES.flatMap((place, k) =>
		attributesOf(3 * k, place * PARTICLE_RECORD_BYTES),
	),
};
