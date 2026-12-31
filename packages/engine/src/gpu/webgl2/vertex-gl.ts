// The GL calls that a WebGL2 vertex array's attributes take from the engine's vertex formats. The
// backend and the hidden draws that run before the first frame both place attributes this way.

import * as G from '../../generated/gpu';
import { isNormalized, type VertexAttribute } from '../vertex-format';

/** GL's size, type and normalization of a WebGPU vertex format that the backend reads. */
export function glAttribute(
	gl: WebGL2RenderingContext,
	format: GPUVertexFormat,
): [number, number, boolean] {
	switch (format) {
		case 'uint32':
			return [1, gl.UNSIGNED_INT, false];
		case 'float32x2':
			return [2, gl.FLOAT, false];
		case 'float32x3':
			return [3, gl.FLOAT, false];
		case 'float32x4':
			return [4, gl.FLOAT, false];
		case 'unorm8x4':
			return [4, gl.UNSIGNED_BYTE, true];
		default:
			throw new Error(`the WebGL2 backend reads no vertex format ${format}`);
	}
}

/** GL's types of vertex attribute values. */
const GL_FLOAT = 0x1406;
const GL_BYTE = 0x1400;
const GL_UNSIGNED_BYTE = 0x1401;
const GL_SHORT = 0x1402;
const GL_UNSIGNED_SHORT = 0x1403;

/** GL's type of each vertex attribute type's values, by code. */
const GL_VERTEX_TYPES: Readonly<Record<number, number>> = {
	[G.VERTEX_TYPE_F32]: GL_FLOAT,
	[G.VERTEX_TYPE_UNORM8]: GL_UNSIGNED_BYTE,
	[G.VERTEX_TYPE_SNORM8]: GL_BYTE,
	[G.VERTEX_TYPE_UNORM16]: GL_UNSIGNED_SHORT,
	[G.VERTEX_TYPE_SNORM16]: GL_SHORT,
	[G.VERTEX_TYPE_UINT8]: GL_UNSIGNED_BYTE,
	[G.VERTEX_TYPE_SINT8]: GL_BYTE,
	[G.VERTEX_TYPE_UINT16]: GL_UNSIGNED_SHORT,
	[G.VERTEX_TYPE_SINT16]: GL_SHORT,
};

/**
 * Points a vertex array's location at a mesh attribute. Attributes that shaders read as whole
 * numbers take the integer pointer. The others take the float pointer, which reads normalized
 * integers as fractions and plain integers as whole values, as glTF reads them.
 */
export function pointAttribute(
	gl: WebGL2RenderingContext,
	stride: number,
	a: VertexAttribute,
): void {
	const type = GL_VERTEX_TYPES[a.type] as number;
	gl.enableVertexAttribArray(a.location);
	if (a.integer) gl.vertexAttribIPointer(a.location, a.size, type, stride, a.offset);
	else gl.vertexAttribPointer(a.location, a.size, type, isNormalized(a), stride, a.offset);
}
