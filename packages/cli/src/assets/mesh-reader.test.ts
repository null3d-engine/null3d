import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Document, MathUtils } from '@gltf-transform/core';
import {
	EXTMeshGPUInstancing,
	KHRNodeVisibility,
	KHRTextureTransform,
} from '@gltf-transform/extensions';
import {
	areaCorners,
	COLLAPSED_RATIO,
	collapsedTriangle,
	collapsedVertices,
	decodedValues,
	drawnCorners,
	drawnPrimitives,
	exactValues,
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

	it('leaves out the joins of a stitched strip, and points and lines, from the triangles with area', () => {
		const { doc, buffer, floats } = document();
		const indices = (values: number[]) =>
			doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(values)).setBuffer(buffer);
		const positions = floats('VEC3', new Array(24).fill(0));
		const strip = doc
			.createPrimitive()
			.setMode(MODE.strip)
			.setAttribute('POSITION', positions)
			.setIndices(indices([0, 1, 2, 3, 3, 4, 4, 5, 6, 7]));
		expect(Array.from(areaCorners(strip))).toEqual([0, 1, 2, 1, 3, 2, 4, 5, 6, 5, 7, 6]);
		const lines = doc.createPrimitive().setMode(MODE.lines).setAttribute('POSITION', positions);
		expect(areaCorners(lines)).toHaveLength(0);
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

	it('keeps full precision in exactValues, which decodedValues rounds once', () => {
		const { doc, buffer } = document();
		const unsigned = doc
			.createAccessor()
			.setType('SCALAR')
			.setArray(new Uint16Array([32768]))
			.setNormalized(true)
			.setBuffer(buffer);
		expect(exactValues(unsigned)[0]).toBe(32768 / 65535);
		expect(decodedValues(unsigned)[0]).toBe(Math.fround(32768 / 65535));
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

	it('reads stored integers in collapsedVertices, as the engine does, so a triangle on the edge of the test gets its answer', () => {
		// The cross product is exactly the share of the longest edge squared.
		const stored = new Uint16Array([0, 0, 30000, 10000, 2, 1]);
		expect(collapsedVertices(stored, 0, 1, 2)).toBe(true);
		// The same values rounded to floats after their decoding give the other answer.
		const rounded = Array.from(stored, (v) => Math.fround(v / 65535));
		expect(collapsedVertices(rounded, 0, 1, 2)).toBe(false);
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

	it("decodes an instance's packed rotation at full precision", () => {
		const { doc, buffer, floats } = document();
		const mesh = doc
			.createMesh('m')
			.addPrimitive(
				doc.createPrimitive().setAttribute('POSITION', floats('VEC3', [0, 0, 0, 1, 0, 0, 0, 1, 0])),
			);
		const stored = [0, 0, 8481, 31651];
		const rotation = doc
			.createAccessor()
			.setType('VEC4')
			.setArray(new Int16Array(stored))
			.setNormalized(true)
			.setBuffer(buffer);
		const node = doc
			.createNode('turned')
			.setMesh(mesh)
			.setExtension(
				'EXT_mesh_gpu_instancing',
				doc
					.createExtension(EXTMeshGPUInstancing)
					.createInstancedMesh()
					.setAttribute('ROTATION', rotation),
			);
		doc.createScene().addChild(node);
		const compose = (quaternion: number[]) =>
			Array.from(
				MathUtils.compose(
					[0, 0, 0],
					quaternion as [number, number, number, number],
					[1, 1, 1],
					new Array(16).fill(0) as unknown as Parameters<typeof MathUtils.compose>[3],
				),
			);
		const once = compose(stored.map((v) => v / 32767));
		// Rounding the rotation to floats first turns the copy by another matrix.
		const twice = compose(stored.map((v) => Math.fround(v / 32767)));
		expect(once).not.toEqual(twice);
		expect(drawnPrimitives(doc)[0]!.matrix).toEqual(once);
	});

	it('marks the primitives of a node that KHR_node_visibility hides, and of the nodes below it', () => {
		const { doc, floats } = document();
		const visibility = doc.createExtension(KHRNodeVisibility);
		const node = (name: string) =>
			doc
				.createNode(name)
				.setMesh(
					doc
						.createMesh(name)
						.addPrimitive(
							doc
								.createPrimitive()
								.setAttribute('POSITION', floats('VEC3', [0, 0, 0, 1, 0, 0, 0, 1, 0])),
						),
				);
		const shown = node('shown').setExtension(
			'KHR_node_visibility',
			visibility.createVisibility().setVisible(true),
		);
		const hidden = node('hidden').setExtension(
			'KHR_node_visibility',
			visibility.createVisibility().setVisible(false),
		);
		hidden.addChild(node('child').addChild(node('grandchild')));
		doc.createScene().addChild(shown).addChild(hidden).addChild(node('plain'));
		const drawn = drawnPrimitives(doc).map((d) => [d.node.getName(), d.hidden]);
		expect(Object.fromEntries(drawn)).toEqual({
			shown: false,
			hidden: true,
			child: true,
			grandchild: true,
			plain: false,
		});
	});

	it('refuses a model with no scene', () => {
		expect(() => drawnPrimitives(new Document())).toThrow('it has no scene');
	});
});

describe('worldPositions and worldNormals', () => {
	it('decode packed integers at full precision, and round once after the matrix', () => {
		const { doc, buffer } = document();
		const packed = (values: number[]) =>
			doc
				.createAccessor()
				.setType('VEC3')
				.setArray(new Int16Array(values))
				.setNormalized(true)
				.setBuffer(buffer);
		const stored = [12345, -23456, 30001, -7, 9999, 32767];
		const prim = doc
			.createPrimitive()
			.setAttribute('POSITION', packed(stored))
			.setAttribute('NORMAL', packed([20000, -11111, 0]));
		const matrix = [3, 0, 0, 0, 0, 3, 0, 0, 0, 0, 3, 0, 0.1, 0.2, 0.3, 1];
		const offset = (i: number) => matrix[12 + (i % 3)]!;
		const once = stored.map((v, i) => Math.fround(3 * (v / 32767) + offset(i)));
		// Rounding each value to a float before the matrix gives other floats.
		const twice = stored.map((v, i) => Math.fround(3 * Math.fround(v / 32767) + offset(i)));
		expect(once).not.toEqual(twice);
		expect(Array.from(worldPositions(prim, matrix)!)).toEqual(once);
		const normal = [20000 / 32767, -11111 / 32767];
		const length = Math.hypot(normal[0]!, normal[1]!);
		const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
		expect(Array.from(worldNormals(prim, identity)!)).toEqual([
			Math.fround(normal[0]! / length),
			Math.fround(normal[1]! / length),
			0,
		]);
	});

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
