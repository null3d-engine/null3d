// The vertex layout of capsule shadows' capsules, one record per instance: the first end of the
// segment relative to the camera, three 32-bit floats, with its radius as the fourth, then the
// segment's other end as three floats. The WebGPU backend gives it to the pipeline as is, and the
// WebGL2 backend makes a vertex array from it, with a divisor for each attribute of the instance's
// step.

import { SIZE_CAPSULE_RECORD_BYTES } from '../generated/gpu';

/** Where the segment's other end sits in a record: after the first end's three floats and radius. */
const OTHER_END_OFFSET = 16;

export const CAPSULE_RECORDS: GPUVertexBufferLayout = {
	arrayStride: SIZE_CAPSULE_RECORD_BYTES,
	stepMode: 'instance',
	attributes: [
		{ shaderLocation: 0, offset: 0, format: 'float32x4' },
		{ shaderLocation: 1, offset: OTHER_END_OFFSET, format: 'float32x3' },
	],
};
