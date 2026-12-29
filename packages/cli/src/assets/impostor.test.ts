import { afterAll, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import {
	EXTMeshGPUInstancing,
	EXTMeshoptCompression,
	KHRMaterialsDiffuseTransmission,
	KHRNodeVisibility,
	KHRTextureTransform,
} from '@gltf-transform/extensions';
import { planCards } from '@null3d/engine/cards-planner';
import { checkImpostorFile, IMPOSTOR_FILE_VERSION } from '@null3d/impostors/atlas-file';
import { bakeImpostorAtlas, type ImpostorBakePart, octahedralAtlas } from '@null3d/impostors/bake';
import { writeMeshoptCopies } from '../../../../tests/lib/meshopt-names.ts';
import { UsageError } from '../args.js';
import { run as runAssets } from '../assets.js';
import { encodePng, readPng } from '../png.js';
import { crownDocument } from './card-fixture.ts';
import {
	bakeModelImpostor,
	impostorFileNames,
	impostorParts,
	parseImpostorArgs,
	run,
	uprightImage,
} from './impostor.js';
import { glTFIO } from './pipeline.js';

const scratch = mkdtempSync(join(tmpdir(), 'null3d-impostor-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A square from (-0.5, 0) to (0.5, 1) in the xy plane, facing +z, in two triangles. */
const SQUARE = {
	positions: [-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0],
	normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
	uvs: [0, 1, 1, 1, 1, 0, 0, 0],
	indices: [0, 1, 2, 0, 2, 3],
};

interface ModelOptions {
	/** The node's translation and scale. */
	translation?: [number, number, number];
	scale?: [number, number, number];
	/** The material's base color factor. */
	color?: [number, number, number, number];
	/** A base color image, PNG bytes, and its MIME type. */
	image?: { bytes: Uint8Array; mimeType: string };
	alphaMode?: 'OPAQUE' | 'MASK' | 'BLEND';
	/** The material's roughness factor. */
	roughness?: number;
	/** A metallic-roughness image, its bytes and its MIME type. */
	roughnessImage?: { bytes: Uint8Array; mimeType: string };
	/** The light that passes through the material: its share and its linear color. */
	through?: { share: number; color: [number, number, number] };
}

/** A model of one square, written as a binary glTF file, and its path. */
async function squareModel(name: string, options: ModelOptions = {}): Promise<string> {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const accessor = (
		array: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>,
		type: 'VEC3' | 'VEC2' | 'SCALAR',
	) => doc.createAccessor().setArray(array).setType(type).setBuffer(buffer);
	const material = doc
		.createMaterial('square')
		.setBaseColorFactor(options.color ?? [1, 1, 1, 1])
		.setAlphaMode(options.alphaMode ?? 'OPAQUE')
		.setRoughnessFactor(options.roughness ?? 1);
	if (options.image) {
		const texture = doc
			.createTexture('picture')
			.setImage(options.image.bytes)
			.setMimeType(options.image.mimeType);
		material.setBaseColorTexture(texture);
	}
	if (options.roughnessImage)
		material.setMetallicRoughnessTexture(
			doc
				.createTexture('roughness')
				.setImage(options.roughnessImage.bytes)
				.setMimeType(options.roughnessImage.mimeType),
		);
	if (options.through)
		material.setExtension(
			'KHR_materials_diffuse_transmission',
			doc
				.createExtension(KHRMaterialsDiffuseTransmission)
				.createDiffuseTransmission()
				.setDiffuseTransmissionFactor(options.through.share)
				.setDiffuseTransmissionColorFactor(options.through.color),
		);
	const primitive = doc
		.createPrimitive()
		.setAttribute('POSITION', accessor(new Float32Array(SQUARE.positions), 'VEC3'))
		.setAttribute('NORMAL', accessor(new Float32Array(SQUARE.normals), 'VEC3'))
		.setAttribute('TEXCOORD_0', accessor(new Float32Array(SQUARE.uvs), 'VEC2'))
		.setIndices(accessor(new Uint16Array(SQUARE.indices), 'SCALAR'))
		.setMaterial(material);
	const node = doc
		.createNode('square')
		.setMesh(doc.createMesh('square').addPrimitive(primitive))
		.setTranslation(options.translation ?? [0, 0, 0])
		.setScale(options.scale ?? [1, 1, 1]);
	doc.getRoot().setDefaultScene(doc.createScene('scene').addChild(node));
	const path = join(scratch, `${name}.glb`);
	await (await glTFIO()).write(path, doc);
	return path;
}

/** The square's positions moved by a translation and a scale. */
function moved(translation: readonly number[], scale: readonly number[]): number[] {
	return SQUARE.positions.map(
		(v, i) => v * (scale[i % 3] as number) + (translation[i % 3] as number),
	);
}

describe('parseImpostorArgs', () => {
	it('takes the model and the defaults, and writes beside the model', () => {
		const args = parseImpostorArgs(['models/pine.glb']);
		expect(args.input.endsWith(join('models', 'pine.glb'))).toBe(true);
		expect(args.out.endsWith('models')).toBe(true);
		expect(args.views).toBe(25);
		expect(args.texels).toBe(64);
		expect(args.settings).toEqual({
			samples: 1,
			keep: 1,
			mip: 0,
			occlusion: 0,
		});
	});

	it('refuses a bad count, a second file and a model it cannot read', () => {
		expect(() => parseImpostorArgs(['pine.glb', '--views', '0'])).toThrow(UsageError);
		expect(() => parseImpostorArgs(['pine.glb', '--texels', '2.5'])).toThrow(UsageError);
		expect(() => parseImpostorArgs(['pine.glb', 'fir.glb'])).toThrow(UsageError);
		expect(() => parseImpostorArgs(['pine.obj'])).toThrow('assets convert');
	});

	it('takes the bake settings within the ranges that the bake takes', () => {
		const settings = (option: string, value: string) =>
			parseImpostorArgs(['pine.glb', `${option}=${value}`]).settings;
		expect(settings('--samples', '8').samples).toBe(8);
		expect(settings('--keep', '0.25').keep).toBe(0.25);
		expect(settings('--mip', '3.4').mip).toBe(3.4);
		for (const [option, bad] of [
			['--samples', ['0', '9', '2.5', 'much', '']],
			['--keep', ['0', '1.1', '-0.1', 'much', '']],
			['--mip', ['-1', 'Infinity', 'much', '']],
		] as const)
			for (const value of bad) expect(() => settings(option, value)).toThrow(`${option} takes`);
		expect(settings('--occlusion', '1').occlusion).toBe(1);
		for (const value of ['-0.1', '1.1', 'much', ''])
			expect(() => settings('--occlusion', value)).toThrow(
				'--occlusion takes a number from 0 to 1',
			);
	});

	it('names the three files after the model', () => {
		expect(impostorFileNames('/a/pine.glb')).toEqual({
			json: 'pine-impostor.json',
			color: 'pine-impostor-color.png',
			surface: 'pine-impostor-surface.png',
		});
	});
});

describe('impostorParts', () => {
	it('moves the parts into the scene frame and mirrors the triangles of a flipped node', async () => {
		const path = await squareModel('mirrored', { translation: [2, 1, 0], scale: [-2, 1, 1] });
		const doc = await new NodeIO().read(path);
		const { parts, min, max } = impostorParts(doc);
		expect(parts).toHaveLength(1);
		const part = parts[0] as ImpostorBakePart;
		expect(Array.from(part.positions)).toEqual(moved([2, 1, 0], [-2, 1, 1]));
		expect(min).toEqual([1, 1, 0]);
		expect(max).toEqual([3, 2, 0]);
		// The mirror swaps each triangle's last two corners, so its winding still faces +z.
		expect(Array.from(part.indices)).toEqual([0, 2, 1, 0, 3, 2]);
		// The normal keeps facing +z: the mirror runs along x.
		expect(
			Array.from(part.normals ?? [])
				.slice(0, 3)
				.map((v) => v + 0),
		).toEqual([0, 0, 1]);
	});

	it('takes a masked material’s texture alpha as the coverage', async () => {
		const image = encodePng({
			width: 2,
			height: 1,
			data: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 0]),
		});
		const path = await squareModel('masked', {
			image: { bytes: image, mimeType: 'image/png' },
			alphaMode: 'MASK',
		});
		const { parts } = impostorParts(await new NodeIO().read(path));
		const part = parts[0] as ImpostorBakePart;
		expect(part.color?.width).toBe(2);
		expect(Array.from(part.coverage?.data ?? [])).toEqual([255, 255, 255, 255, 0, 0, 0, 255]);
		expect(part.alphaCutoff).toBe(0.5);
	});

	it('takes the roughness factor times the mean green of a metallic-roughness texture', async () => {
		// Green 255 and 51: a mean of three fifths of the factor.
		const bytes = encodePng({
			width: 2,
			height: 1,
			data: new Uint8Array([0, 255, 0, 255, 0, 51, 0, 255]),
		});
		const path = await squareModel('rough-map', {
			roughness: 0.5,
			roughnessImage: { bytes, mimeType: 'image/png' },
		});
		const { parts } = impostorParts(await new NodeIO().read(path));
		expect((parts[0] as ImpostorBakePart).roughness).toBeCloseTo(0.3, 6);
	});

	it('keeps the roughness factor alone where the texture is of a type that the bake cannot read', async () => {
		const path = await squareModel('rough-webp', {
			roughness: 0.6,
			roughnessImage: { bytes: new Uint8Array([1, 2, 3, 4]), mimeType: 'image/webp' },
		});
		const { parts } = impostorParts(await new NodeIO().read(path));
		expect((parts[0] as ImpostorBakePart).roughness).toBe(0.6);
	});

	it('takes the light that the material lets through', async () => {
		const path = await squareModel('leaf', {
			through: { share: 0.1, color: [0.7, 1, 0.3] },
		});
		const { parts } = impostorParts(await (await glTFIO()).read(path));
		const part = parts[0] as ImpostorBakePart;
		expect(part.diffuseTransmission).toBe(0.1);
		expect(part.diffuseTransmissionColor).toEqual([0.7, 1, 0.3]);
		const solid = impostorParts(await new NodeIO().read(await squareModel('solid')));
		expect((solid.parts[0] as ImpostorBakePart).diffuseTransmission).toBeUndefined();
	});

	it('reads packed vertex colours at full precision, and rounds the coverage once', () => {
		const doc = new Document();
		const buffer = doc.createBuffer();
		const primitive = doc
			.createPrimitive()
			.setAttribute(
				'POSITION',
				doc
					.createAccessor()
					.setType('VEC3')
					.setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]))
					.setBuffer(buffer),
			)
			.setAttribute(
				'COLOR_0',
				doc
					.createAccessor()
					.setType('VEC4')
					.setArray(new Uint16Array([65535, 0, 0, 40000, 65535, 0, 0, 40000, 65535, 0, 0, 40000]))
					.setNormalized(true)
					.setBuffer(buffer),
			)
			.setMaterial(doc.createMaterial().setAlphaMode('MASK').setBaseColorFactor([1, 1, 1, 0.7]));
		doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(primitive)));
		const alpha = impostorParts(doc).parts[0]!.colors![3];
		expect(alpha).toBe(Math.fround((40000 / 65535) * 0.7));
		// Rounding the stored alpha to a float before the factor gives another float.
		expect(alpha).not.toBe(Math.fround(Math.fround(40000 / 65535) * 0.7));
	});

	it('bakes each copy of an instanced node, draws strips, and maps colour through the slot transform', () => {
		const doc = new Document();
		const buffer = doc.createBuffer();
		const floats = (type: 'VEC2' | 'VEC3', values: number[]) =>
			doc.createAccessor().setType(type).setArray(new Float32Array(values)).setBuffer(buffer);
		const image = encodePng({
			width: 2,
			height: 1,
			data: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]),
		});
		const material = doc
			.createMaterial()
			.setBaseColorTexture(doc.createTexture().setImage(image).setMimeType('image/png'));
		material
			.getBaseColorTextureInfo()!
			.setExtension(
				'KHR_texture_transform',
				doc
					.createExtension(KHRTextureTransform)
					.createTransform()
					.setOffset([0.5, 0])
					.setScale([0.5, 1]),
			);
		const strip = doc
			.createPrimitive()
			.setMode(5)
			.setAttribute('POSITION', floats('VEC3', [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]))
			.setAttribute('TEXCOORD_0', floats('VEC2', [0, 0, 1, 0, 0, 1, 1, 1]))
			.setMaterial(material);
		const node = doc
			.createNode('copies')
			.setMesh(doc.createMesh().addPrimitive(strip))
			.setExtension(
				'EXT_mesh_gpu_instancing',
				doc
					.createExtension(EXTMeshGPUInstancing)
					.createInstancedMesh()
					.setAttribute('TRANSLATION', floats('VEC3', [0, 0, 0, 3, 0, 0])),
			);
		doc.createScene().addChild(node);
		const { parts, min, max } = impostorParts(doc);
		expect(parts).toHaveLength(2);
		expect(Array.from(parts[1]!.positions)).toEqual([3, 0, 0, 4, 0, 0, 3, 1, 0, 4, 1, 0]);
		expect(min).toEqual([0, 0, 0]);
		expect(max).toEqual([4, 1, 0]);
		// The strip's second triangle keeps its winding, as glTF orders it.
		expect(Array.from(parts[0]!.indices)).toEqual([0, 1, 2, 1, 3, 2]);
		expect(Array.from(parts[0]!.uvs ?? [])).toEqual([0.5, 0, 1, 0, 0.5, 1, 1, 1]);
	});

	it('leaves out a node that the file hides and the nodes below it, as the engine does', () => {
		const doc = new Document();
		const buffer = doc.createBuffer();
		const visibility = doc.createExtension(KHRNodeVisibility);
		const square = (name: string, x: number) =>
			doc
				.createNode(name)
				.setTranslation([x, 0, 0])
				.setMesh(
					doc.createMesh(name).addPrimitive(
						doc
							.createPrimitive()
							.setAttribute(
								'POSITION',
								doc
									.createAccessor()
									.setType('VEC3')
									.setArray(new Float32Array(SQUARE.positions))
									.setBuffer(buffer),
							)
							.setIndices(
								doc
									.createAccessor()
									.setType('SCALAR')
									.setArray(new Uint16Array(SQUARE.indices))
									.setBuffer(buffer),
							),
					),
				);
		const shown = square('shown', 0).setExtension(
			'KHR_node_visibility',
			visibility.createVisibility().setVisible(true),
		);
		const hidden = square('hidden', 10).setExtension(
			'KHR_node_visibility',
			visibility.createVisibility().setVisible(false),
		);
		const child = square('child', 20);
		hidden.addChild(child.addChild(square('grandchild', 30)));
		doc.createScene().addChild(shown).addChild(hidden);
		const { parts, min, max } = impostorParts(doc);
		expect(parts).toHaveLength(1);
		expect(min).toEqual([-0.5, 0, 0]);
		expect(max).toEqual([0.5, 1, 0]);
	});

	it('refuses a texture that it cannot decode', async () => {
		const path = await squareModel('compressed', {
			image: { bytes: new Uint8Array([0xab, 0x4b, 0x54, 0x58]), mimeType: 'image/ktx2' },
		});
		const doc = await new NodeIO().read(path);
		expect(() => impostorParts(doc)).toThrow('before assets optimize');
	});
});

describe('assets impostor', () => {
	it('writes the bake of the model, upright, with a file that the add-on reads', async () => {
		const path = await squareModel('square', {
			translation: [0, 0.5, 0],
			color: [1, 0, 0, 1],
			roughness: 0.4,
			through: { share: 0.1, color: [0.7, 1, 0.3] },
		});
		const out = join(scratch, 'out');
		const log = spyOn(console, 'log').mockImplementation(() => {});
		try {
			expect(
				await runAssets(['impostor', path, '--out', out, '--views', '9', '--texels', '8']),
			).toBe(0);
		} finally {
			log.mockRestore();
		}
		const file = checkImpostorFile(
			JSON.parse(readFileSync(join(out, 'square-impostor.json'), 'utf8')),
			'square-impostor.json',
		);
		const atlas = octahedralAtlas(9);
		expect(file.version).toBe(IMPOSTOR_FILE_VERSION);
		expect(file.version).toBe(6);
		expect(file.atlas).toEqual(atlas);
		expect(file.texels).toBe(8);
		expect(file.color).toBe('square-impostor-color.png');

		// The same parts, baked here, give the same texels, with the image's rows upright.
		const bake = bakeImpostorAtlas({
			atlas,
			texels: 8,
			parts: [
				{
					positions: moved([0, 0.5, 0], [1, 1, 1]),
					normals: SQUARE.normals,
					indices: SQUARE.indices,
					tint: [1, 0, 0],
					alphaCutoff: 0.5,
					doubleSided: false,
					roughness: 0.4,
					diffuseTransmission: 0.1,
					diffuseTransmissionColor: [0.7, 1, 0.3],
					colors: Array.from({ length: 16 }, () => 1),
				},
			],
			min: [-0.5, 0.5, 0],
			max: [0.5, 1.5, 0],
		});
		expect(file.size).toEqual(bake.size);
		expect(file.room).toBe(bake.room);
		expect(file.depth).toBe(bake.depth);
		// The file holds the middle of the bounds, which places the card's picture where the bake
		// centred it, and the reader gives it back unchanged.
		expect(file.offset).toEqual(bake.offset);
		expect(file.offset).toEqual([0, 1, 0]);
		// The cards light with the material's roughness.
		expect(file.roughness).toBeCloseTo(0.4, 2);
		expect(file.roughness).toBe(bake.roughness);
		expect(file.leafLight?.share).toBeCloseTo(0.1, 6);
		expect(file.leafLight).toEqual(bake.leafLight);
		const color = readPng(join(out, file.color));
		const surface = readPng(join(out, file.surface));
		expect(Array.from(color.data)).toEqual(Array.from(uprightImage(bake.color).data));
		expect(Array.from(surface.data)).toEqual(Array.from(uprightImage(bake.surface).data));
		// The square faces +z, so the front view draws it red, and some texels stay empty.
		expect(color.data.some((byte, i) => i % 4 === 0 && byte === 255)).toBe(true);
		expect(surface.data.some((byte, i) => i % 4 === 3 && byte === 0)).toBe(true);
	});

	it('hands each light setting to the bake', async () => {
		// A second square leans over the first, so the two shade each other and face partly up.
		const io = await glTFIO();
		const doc = await io.read(await squareModel('lean'));
		const [scene] = doc.getRoot().listScenes();
		const [mesh] = doc.getRoot().listMeshes();
		if (!scene || !mesh) throw new Error('the model has no scene or no mesh');
		scene.addChild(
			doc
				.createNode()
				.setMesh(mesh)
				.setRotation([Math.sin(-0.4), 0, 0, Math.cos(-0.4)]),
		);
		const path = join(scratch, 'leaning.glb');
		await io.write(path, doc);
		const { parts, min, max } = impostorParts(doc);
		const atlas = octahedralAtlas(9);
		const seen = new Set<string>();
		const log = spyOn(console, 'log').mockImplementation(() => {});
		try {
			for (const [options, light] of [
				[[], {}],
				[['--occlusion', '0.8'], { occlusion: 0.8 }],
			] as const) {
				const out = join(scratch, 'light-out');
				expect(await run([path, '--out', out, '--views', '9', '--texels', '16', ...options])).toBe(
					0,
				);
				const bake = bakeImpostorAtlas({ atlas, texels: 16, parts, min, max, ...light });
				const color = readPng(join(out, 'leaning-impostor-color.png')).data;
				const surface = readPng(join(out, 'leaning-impostor-surface.png')).data;
				expect(Array.from(color)).toEqual(Array.from(uprightImage(bake.color).data));
				expect(Array.from(surface)).toEqual(Array.from(uprightImage(bake.surface).data));
				seen.add(`${Bun.hash(color)} ${Bun.hash(surface)}`);
			}
		} finally {
			log.mockRestore();
		}
		// The setting changes the atlases, so it is not lost on the way.
		expect(seen.size).toBe(2);
	});

	it('hands the samples, the kept leaves and the texture level to the bake', async () => {
		const { doc, cards } = crownDocument();
		// A checker that repeats over the crown, so a smaller level that forgot its repeats would show.
		const image = encodePng({
			width: 2,
			height: 2,
			data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]),
		});
		const position = cards.getAttribute('POSITION');
		if (!position) throw new Error('the crown has no positions');
		const uvs = new Float32Array(position.getCount() * 2).map((_, i) => (i % 7) / 2);
		cards.setAttribute(
			'TEXCOORD_0',
			doc
				.createAccessor()
				.setType('VEC2')
				.setArray(uvs)
				.setBuffer(doc.getRoot().listBuffers()[0] ?? null),
		);
		cards
			.getMaterial()
			?.setBaseColorTexture(doc.createTexture().setImage(image).setMimeType('image/png'));
		const [node] = doc.getRoot().listNodes();
		node?.setTranslation([1, 7, 2]).setScale([2, 1, 1]);
		const io = await glTFIO();
		const path = join(scratch, 'crown.glb');
		await io.write(path, doc);

		// The crown's own card plan, with its anchors moved as the node moves the leaves.
		const plan = planCards(
			Float32Array.from(position.getArray() ?? []),
			Uint32Array.from(cards.getIndices()?.getArray() ?? []),
		);
		if (!plan) throw new Error('the crown has no card plan');
		const records = plan.record.map((v, i) => [v * 2 + 1, v + 7, v + 2, v][i % 4] as number);
		const { parts, min, max } = impostorParts(await io.read(path));
		const atlas = octahedralAtlas(4);
		const seen = new Set<string>();
		const log = spyOn(console, 'log').mockImplementation(() => {});
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			for (const [option, settings, change] of [
				[[], {}, {}],
				[['--samples', '3'], { samples: 3 }, {}],
				[['--keep', '0.3'], { keep: 0.3 }, { records }],
				[['--mip', '1'], {}, { mip: 1 }],
			] as const) {
				const out = join(scratch, 'crown-out');
				expect(await run([path, '--out', out, '--views', '4', '--texels', '24', ...option])).toBe(
					0,
				);
				const [crown, ...rest] = parts as [ImpostorBakePart, ...ImpostorBakePart[]];
				const bake = bakeImpostorAtlas({
					atlas,
					texels: 24,
					parts: [{ ...crown, ...change }, ...rest],
					min,
					max,
					...settings,
				});
				const color = readPng(join(out, 'crown-impostor-color.png')).data;
				const surface = readPng(join(out, 'crown-impostor-surface.png')).data;
				expect(Bun.hash(color)).toBe(Bun.hash(uprightImage(bake.color).data));
				expect(Bun.hash(surface)).toBe(Bun.hash(uprightImage(bake.surface).data));
				seen.add(`${Bun.hash(color)} ${Bun.hash(surface)}`);
			}
			expect(warn).not.toHaveBeenCalled();
		} finally {
			log.mockRestore();
			warn.mockRestore();
		}
		expect(seen.size).toBe(4);
	});

	it('says why a share of the leaves thins nothing', async () => {
		const io = await glTFIO();
		const floor = join(scratch, 'floor.glb');
		const { doc } = crownDocument({ floor: true });
		doc.getRoot().listNodes()[0]?.setTranslation([0, 7, 0]);
		await io.write(floor, doc);
		const settings = { keep: 0.5 };
		const out = join(scratch, 'whole-out');
		expect((await bakeModelImpostor(floor, out, 1, 8, settings)).whole).toContain('a floor');
		const square = await squareModel('plain');
		expect((await bakeModelImpostor(square, out, 1, 8, settings)).whole).toContain('no mesh is');
		expect((await bakeModelImpostor(square, out, 1, 8)).whole).toBeNull();
	});

	it('reads a model that requires KHR_meshopt_compression as it reads its EXT copy', async () => {
		const io = await glTFIO();
		const doc = await io.read(await squareModel('square-meshopt', { color: [0, 1, 0, 1] }));
		doc.createExtension(EXTMeshoptCompression).setRequired(true);
		const { older, newer } = writeMeshoptCopies(
			await io.writeBinary(doc),
			join(scratch, 'square-meshopt'),
		);
		/** The bake's file without its images' names, and its two images. */
		const bake = async (path: string) => {
			const files = await bakeModelImpostor(path, join(scratch, 'meshopt-out'), 9, 8);
			const { color, surface, ...file } = JSON.parse(readFileSync(files.json, 'utf8'));
			return { file, color: readFileSync(files.color), surface: readFileSync(files.surface) };
		};
		const ext = await bake(older);
		expect(await bake(newer)).toEqual(ext);
		expect(ext.file.texels).toBe(8);
	});

	it('reports a model that it cannot read, and exits with 1', async () => {
		const error = spyOn(console, 'error').mockImplementation(() => {});
		try {
			expect(await run([join(scratch, 'missing.glb')])).toBe(1);
			expect(String(error.mock.calls[0]?.[0])).toContain('missing.glb');
		} finally {
			error.mockRestore();
		}
	});
});
