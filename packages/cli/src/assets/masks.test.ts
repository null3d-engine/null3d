import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document } from '@gltf-transform/core';
import { run as assets } from '../assets.js';
import { decodePng } from '../png.js';
import { bakeMasks, vertexCurvature } from './masks.js';
import { glTFIO } from './pipeline.js';

/** A unit cube of six faces, each a primitive with its own material and 0..1 coordinates. */
function cubeDocument(): Document {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const accessor = (array: number[], type: 'VEC3' | 'VEC2' | 'SCALAR') =>
		doc
			.createAccessor()
			.setType(type)
			.setBuffer(buffer)
			.setArray(type === 'SCALAR' ? new Uint16Array(array) : new Float32Array(array));
	const faces: [string, number[], number[][]][] = [
		[
			'front',
			[0, 0, 1],
			[
				[-1, -1, 1],
				[1, -1, 1],
				[1, 1, 1],
				[-1, 1, 1],
			],
		],
		[
			'back',
			[0, 0, -1],
			[
				[1, -1, -1],
				[-1, -1, -1],
				[-1, 1, -1],
				[1, 1, -1],
			],
		],
		[
			'right',
			[1, 0, 0],
			[
				[1, -1, 1],
				[1, -1, -1],
				[1, 1, -1],
				[1, 1, 1],
			],
		],
		[
			'left',
			[-1, 0, 0],
			[
				[-1, -1, -1],
				[-1, -1, 1],
				[-1, 1, 1],
				[-1, 1, -1],
			],
		],
		[
			'top',
			[0, 1, 0],
			[
				[-1, 1, 1],
				[1, 1, 1],
				[1, 1, -1],
				[-1, 1, -1],
			],
		],
		[
			'bottom',
			[0, -1, 0],
			[
				[-1, -1, -1],
				[1, -1, -1],
				[1, -1, 1],
				[-1, -1, 1],
			],
		],
	];
	const scene = doc.createScene();
	const node = doc.createNode('cube');
	scene.addChild(node);
	const mesh = doc.createMesh('cube');
	for (const [name, normal, face] of faces) {
		const material = doc.createMaterial(`${name}-stone`).setBaseColorFactor([0.7, 0.65, 0.55, 1]);
		const positions = face.flat();
		const normals = face.flatMap(() => normal);
		const primitive = doc
			.createPrimitive()
			.setAttribute('POSITION', accessor(positions, 'VEC3'))
			.setAttribute('NORMAL', accessor(normals, 'VEC3'))
			.setAttribute('TEXCOORD_0', accessor([0, 0, 1, 0, 1, 1, 0, 1], 'VEC2'))
			.setIndices(accessor([0, 1, 2, 0, 2, 3], 'SCALAR'))
			.setMaterial(material);
		mesh.addPrimitive(primitive);
	}
	node.setMesh(mesh);
	return doc;
}

test('the mask bake stores occlusion, convex curvature, porosity and lowness', () => {
	const masks = bakeMasks(cubeDocument(), {
		size: 64,
		uv: 0,
		porosity: 0.6,
		curvature: 1.5,
		edgeWidth: 0.05,
	});
	expect(masks.length).toBe(6);
	expect(masks.map((mask) => mask.name)).toContain('top-stone');
	const byName = (name: string) => masks.find((mask) => mask.name === name)!;
	const top = byName('top-stone');
	const bottom = byName('bottom-stone');
	expect(top.width).toBe(64);
	expect(top.height).toBe(64);
	expect(top.bounds).toEqual([-1, 1]);
	expect(top.texels).toBe(64 * 64);
	const pixel = (mask: (typeof masks)[number], x: number, y: number) => [
		...mask.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4),
	];
	// A face's middle is flat, its edges convex, and its lowness follows its height.
	const middle = pixel(top, 16, 16);
	const edge = pixel(top, 0, 16);
	expect(middle[1]!).toBeGreaterThan(0.45 * 255);
	expect(middle[1]!).toBeLessThan(0.55 * 255);
	expect(edge[1]!).toBeGreaterThan(0.55 * 255);
	expect(middle[2]!).toBe(Math.round(0.6 * 255));
	expect(middle[3]!).toBe(0);
	expect(pixel(bottom, 16, 16)[3]!).toBe(255);
	expect(bottom.data.length).toBe(64 * 64 * 4);
});

test('the mask bake fills gaps across the whole map and neutral-fills an empty material', () => {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const accessor = (array: number[], type: 'VEC3' | 'VEC2' | 'SCALAR') =>
		doc
			.createAccessor()
			.setType(type)
			.setBuffer(buffer)
			.setArray(type === 'SCALAR' ? new Uint16Array(array) : new Float32Array(array));
	const scene = doc.createScene();
	const node = doc.createNode('quads');
	scene.addChild(node);
	const mesh = doc.createMesh('quads');
	const quad = (name: string, u0: number, u1: number) => {
		const material = doc.createMaterial(name);
		const primitive = doc
			.createPrimitive()
			.setAttribute('POSITION', accessor([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 'VEC3'))
			.setAttribute('NORMAL', accessor([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], 'VEC3'))
			.setAttribute('TEXCOORD_0', accessor([u0, 0, u1, 0, u1, 1, u0, 1], 'VEC2'))
			.setIndices(accessor([0, 1, 2, 0, 2, 3], 'SCALAR'))
			.setMaterial(material);
		mesh.addPrimitive(primitive);
	};
	// One island covers a quarter of the map; the other material's coordinates lie outside it.
	quad('island', 0.25, 0.5);
	quad('empty', 2, 3);
	node.setMesh(mesh);
	const masks = bakeMasks(doc, { size: 64, porosity: 0.4 });
	const island = masks.find((mask) => mask.name === 'island')!;
	const pixel = (mask: (typeof masks)[number], x: number, y: number) => [
		...mask.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4),
	];
	// A texel 14 texels outside the island takes its nearest island texel, not zeros.
	expect(pixel(island, 45, 24)).not.toEqual([0, 0, 0, 0]);
	expect(pixel(island, 45, 24)[0]!).toBeGreaterThan(200);
	expect(pixel(island, 45, 24)[1]!).toBeGreaterThan(100);
	expect(pixel(island, 63, 63)[0]!).toBeGreaterThan(200);
	const empty = masks.find((mask) => mask.name === 'empty')!;
	expect(empty.texels).toBe(0);
	const neutral = [255, 128, Math.round(0.4 * 255), 128];
	for (const [x, y] of [
		[0, 0],
		[31, 17],
		[63, 63],
	])
		expect(pixel(empty, x as number, y as number)).toEqual(neutral);
});

test('a sharp cube corner stays flat for the edge pass and a smooth vertex bends', () => {
	const doc = cubeDocument();
	const primitive = doc.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
	const sharp = vertexCurvature(primitive, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 1.5);
	expect(sharp.length).toBe(4);
	expect(Math.max(...sharp)).toBe(0.5);
	// A low pyramid around a raised middle is smooth at its middle and bends convexly there.
	const smooth = new Document();
	const buffer = smooth.createBuffer();
	const positions = [0, 0.2, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, 0, 0, 1];
	const primitive2 = smooth
		.createPrimitive()
		.setAttribute(
			'POSITION',
			smooth
				.createAccessor()
				.setType('VEC3')
				.setBuffer(buffer)
				.setArray(new Float32Array(positions)),
		)
		.setIndices(
			smooth
				.createAccessor()
				.setType('SCALAR')
				.setBuffer(buffer)
				.setArray(new Uint16Array([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1])),
		);
	const curved = vertexCurvature(primitive2, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 1);
	expect(curved[0]!).toBeGreaterThan(0.5);
});

test('the masks command writes deterministic images and a manifest', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'null3d-masks-'));
	try {
		const doc = cubeDocument();
		const io = await glTFIO();
		const glb = await io.writeBinary(doc);
		const input = join(dir, 'cube.glb');
		await Bun.write(input, glb);
		const out = join(dir, 'out');
		expect(await assets(['masks', input, out, '--size', '32'])).toBe(0);
		const manifest = JSON.parse(readFileSync(join(out, 'cube_masks.json'), 'utf8'));
		expect(manifest.size).toBe(32);
		expect(manifest.channels).toEqual({
			red: 'occlusion',
			green: 'curvature',
			blue: 'porosity',
			alpha: 'lowness',
		});
		expect(manifest.options).toEqual({ uv: 0, porosity: 0.6, curvature: 0.8, edgeWidth: 0.012 });
		expect(manifest.materials.length).toBe(6);
		expect(manifest.materials[0].file).toBe('cube_material_0_masks.png');
		const png = readFileSync(join(out, manifest.materials[0].file));
		const image = decodePng(png, 'mask');
		expect(image.width).toBe(32);
		expect(image.data.length).toBe(32 * 32 * 4);
		// A second run gives the same bytes and manifest.
		await assets(['masks', input, join(dir, 'again'), '--size', '32']);
		expect(readFileSync(join(dir, 'again', manifest.materials[0].file))).toEqual(png);
		expect(readFileSync(join(dir, 'again', 'cube_masks.json'), 'utf8')).toBe(
			readFileSync(join(out, 'cube_masks.json'), 'utf8'),
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('the masks command refuses bad arguments', async () => {
	const masks = await import('./masks.js');
	expect(() => masks.parseMasksArgs(['model.glb'])).toThrow(/model and an output folder/);
	expect(() => masks.parseMasksArgs(['model.obj', 'out'])).toThrow(/\.glb or \.gltf/);
	expect(() => masks.parseMasksArgs(['model.glb', 'out', '--size', '30'])).toThrow(/power of two/);
	expect(() => masks.parseMasksArgs(['model.glb', 'out', '--porosity', '2'])).toThrow(/porosity/);
});
