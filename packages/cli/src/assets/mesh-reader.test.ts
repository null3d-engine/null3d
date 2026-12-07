import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Document } from '@gltf-transform/core';
import { EXTMeshGPUInstancing, KHRTextureTransform } from '@gltf-transform/extensions';
import {
	COLLAPSED_RATIO,
	collapsedTriangle,
	decodedValues,
	drawnCorners,
	drawnPrimitives,
	MODE,
	slotCoordinates,
	TRIANGLE_MODES,
	transformOf,
	triangleCorners,
	uvTriangles,
	vertexUvs,
	worldNormals,
	worldPositions,
} from './mesh-reader.js';

/** A document with one buffer, and a maker of float accessors in it. */
function document() {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const floats = (type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4', values: number[]) =>
		doc.createAccessor().setType(type).setArray(new Float32Array(values)).setBuffer(buffer);
	return { doc, buffer, floats };
}

describe('triangleCorners', () => {
	const vertex = (k: number) => k;

	it('reads a list three corners at a time', () => {
		expect(Array.from(triangleCorners(MODE.triangles, vertex, 6))).toEqual([0, 1, 2, 3, 4, 5]);
	});

	it("turns a strip into triangles that keep its winding, as glTF's specification orders them", () => {
		expect(Array.from(triangleCorners(MODE.strip, vertex, 5))).toEqual([0, 1, 2, 1, 3, 2, 2, 3, 4]);
	});

	it('turns a fan into triangles around its first vertex', () => {
		expect(Array.from(triangleCorners(MODE.fan, vertex, 5))).toEqual([0, 1, 2, 0, 2, 3, 0, 3, 4]);
	});

	it('gives points and lines triangles without area, which the measuring modes leave out', () => {
		const points = Array.from(triangleCorners(MODE.points, vertex, 2));
		expect(points).toEqual([0, 0, 0, 1, 1, 1]);
		for (const mode of [MODE.points, MODE.lines, MODE.lineStrip, MODE.lineLoop])
			expect(TRIANGLE_MODES.has(mode)).toBe(false);
	});

	it('reads the corners through the indices of an indexed strip', () => {
		const { doc, buffer, floats } = document();
		const prim = doc
			.createPrimitive()
			.setMode(MODE.strip)
			.setAttribute('POSITION', floats('VEC3', new Array(12).fill(0)))
			.setIndices(
				doc
					.createAccessor()
					.setType('SCALAR')
					.setArray(new Uint16Array([3, 2, 1, 0]))
					.setBuffer(buffer),
			);
		expect(Array.from(drawnCorners(prim))).toEqual([3, 2, 1, 2, 0, 1]);
	});
});

describe('decodedValues', () => {
	it('turns normalized integers into the fractions glTF defines, and copies floats', () => {
		const { doc, buffer } = document();
		const unsigned = doc
			.createAccessor()
			.setType('SCALAR')
			.setArray(new Uint16Array([0, 65535, 32768]))
			.setNormalized(true)
			.setBuffer(buffer);
		expect(Array.from(decodedValues(unsigned))).toEqual([0, 1, Math.fround(32768 / 65535)]);
		const signed = doc
			.createAccessor()
			.setType('SCALAR')
			.setArray(new Int8Array([-128, -127, 127]))
			.setNormalized(true)
			.setBuffer(buffer);
		expect(Array.from(decodedValues(signed))).toEqual([-1, -1, 1]);
		const plain = doc
			.createAccessor()
			.setType('SCALAR')
			.setArray(new Uint16Array([7]))
			.setBuffer(buffer);
		expect(Array.from(decodedValues(plain))).toEqual([7]);
		const values = new Float32Array([0.25]);
		const floats = doc.createAccessor().setType('SCALAR').setArray(values).setBuffer(buffer);
		const copy = decodedValues(floats);
		copy[0] = 1;
		expect(values[0]).toBe(0.25);
	});
});

describe('texture coordinates', () => {
	it("read a slot's set and its KHR_texture_transform, which may name another set", () => {
		const { doc } = document();
		const transforms = doc.createExtension(KHRTextureTransform);
		const material = doc.createMaterial().setBaseColorTexture(doc.createTexture());
		const info = material.getBaseColorTextureInfo()!;
		info.setTexCoord(0);
		expect(slotCoordinates(info)).toEqual({ set: 0, offset: [0, 0], rotation: 0, scale: [1, 1] });
		info.setExtension(
			'KHR_texture_transform',
			transforms
				.createTransform()
				.setTexCoord(1)
				.setOffset([0.5, 0.25])
				.setRotation(Math.PI / 2)
				.setScale([2, 3]),
		);
		expect(slotCoordinates(info)).toEqual({
			set: 1,
			offset: [0.5, 0.25],
			rotation: Math.PI / 2,
			scale: [2, 3],
		});
	});

	it('pass through a transform as the engine applies it: rotation, then scale, then offset', () => {
		const { doc, floats } = document();
		const prim = doc
			.createPrimitive()
			.setAttribute('POSITION', floats('VEC3', [0, 0, 0, 1, 0, 0, 0, 1, 0]))
			.setAttribute('TEXCOORD_1', floats('VEC2', [0, 0, 1, 0, 0, 1]));
		const transform = transformOf({ offset: [0.5, 0.25], rotation: Math.PI / 2, scale: [2, 3] });
		const uvs = Array.from(vertexUvs(prim, 1, transform)!).map((v) => Math.round(v * 1e6) / 1e6);
		// The rotation turns (u, v) into (cos u + sin v, -sin u + cos v) before the scale.
		expect(uvs).toEqual([0.5, 0.25, 0.5, -2.75, 2.5, 0.25]);
		expect(Array.from(vertexUvs(prim, 1)!)).toEqual([0, 0, 1, 0, 0, 1]);
		expect(vertexUvs(prim, 0)).toBeNull();
		expect(Array.from(uvTriangles(prim, 1))).toEqual([0, 0, 1, 0, 0, 1]);
		expect(uvTriangles(prim, 0)).toHaveLength(0);
	});
});

describe('collapsedTriangle', () => {
	it("is the engine's test: the cross product at most a fixed share of the longest edge squared", () => {
		expect(collapsedTriangle(0, 0, 1, 0, 0, 1)).toBe(false);
		expect(collapsedTriangle(0, 0, 1, 0, 2, 0)).toBe(true);
		// A sliver just past the ratio keeps its area, one just under it has none.
		const longest = 1;
		const height = (COLLAPSED_RATIO * longest) / longest;
		expect(collapsedTriangle(0, 0, 1, 0, 0.5, height * 1.01)).toBe(false);
		expect(collapsedTriangle(0, 0, 1, 0, 0.5, height * 0.99)).toBe(true);
	});

	it("takes its share from the engine's check, which keeps its own copy", () => {
		const source = readFileSync(
			join(import.meta.dir, '../../../engine/src/scene/gltf-parse.ts'),
			'utf8',
		);
		const share = /if \(cross <= ([\d.e-]+) \* longest\) collapsed\+\+;/.exec(source)?.[1];
		expect(Number(share)).toBe(COLLAPSED_RATIO);
	});

	it('gives a triangle the same answer at any size, so a small chart is not flat for its size', () => {
		for (const scale of [1, 1e-3, 1e-6])
			expect(collapsedTriangle(0, 0, scale, 0, 0, scale)).toBe(false);
	});
});

describe('drawnPrimitives', () => {
	it('gives each copy that the scene draws, through the node and each instance', () => {
		const { doc, floats } = document();
		const mesh = doc
			.createMesh('m')
			.addPrimitive(
				doc.createPrimitive().setAttribute('POSITION', floats('VEC3', [0, 0, 0, 1, 0, 0, 0, 1, 0])),
			);
		const instancing = doc.createExtension(EXTMeshGPUInstancing);
		const node = doc
			.createNode('copies')
			.setMesh(mesh)
			.setTranslation([10, 0, 0])
			.setExtension(
				'EXT_mesh_gpu_instancing',
				instancing
					.createInstancedMesh()
					.setAttribute('TRANSLATION', floats('VEC3', [0, 0, 0, 0, 5, 0]))
					.setAttribute('SCALE', floats('VEC3', [1, 1, 1, 2, 2, 2])),
			);
		doc.createScene().addChild(node);
		const drawn = drawnPrimitives(doc);
		expect(drawn.map((d) => d.copy)).toEqual([0, 1]);
		expect(Array.from(worldPositions(drawn[0]!.primitive, drawn[0]!.matrix)!)).toEqual([
			10, 0, 0, 11, 0, 0, 10, 1, 0,
		]);
		expect(Array.from(worldPositions(drawn[1]!.primitive, drawn[1]!.matrix)!)).toEqual([
			10, 5, 0, 12, 5, 0, 10, 7, 0,
		]);
	});

	it('refuses a model with no scene', () => {
		expect(() => drawnPrimitives(new Document())).toThrow('it has no scene');
	});
});

describe('worldNormals', () => {
	it('keeps normals of unit length, square to the surface, under a stretching matrix', () => {
		const { doc, floats } = document();
		const prim = doc
			.createPrimitive()
			.setAttribute('POSITION', floats('VEC3', [0, 0, 0, 1, 0, 0, 0, 1, 0]))
			.setAttribute('NORMAL', floats('VEC3', [Math.SQRT1_2, Math.SQRT1_2, 0, 0, 0, 1, 0, 0, 1]));
		const stretch = [4, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
		const normals = worldNormals(prim, stretch)!;
		const [x, y, z] = Array.from(normals.subarray(0, 3));
		expect(Math.hypot(x!, y!, z!)).toBeCloseTo(1, 6);
		// A surface along (1, -1) stretched by 4 along x runs along (4, -1); its normal is (1, 4).
		expect(y! / x!).toBeCloseTo(4, 6);
	});
});
