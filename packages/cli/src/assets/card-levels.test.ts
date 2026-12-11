import { describe, expect, it } from 'bun:test';
import {
	type Accessor,
	Document,
	type Material,
	type Node,
	type Primitive,
} from '@gltf-transform/core';
import {
	type Clearcoat,
	KHRMaterialsClearcoat,
	KHRMaterialsSheen,
} from '@gltf-transform/extensions';
import { ktx2Header } from '../../../../tests/lib/basis-transcoder.ts';
import { encodePng } from '../png.js';
import { encodeTexture } from './encoder.js';
import { quantizeMeshes } from './geometry.js';
import { orderLevels, planLevels, storeCardGroupLevels, storeLevels } from './levels.js';
import { lodOf } from './lod-extension.js';
import { modelReport, reportLines } from './report.js';
import { encodeTextures, PAINTED_FIELD, type TextureRecord } from './textures.js';

/**
 * The cards of the test tree, each a square of {@link CARD} on a side, round a ball of radius
 * {@link BALL}, on which the cards touch as a crown's leaves do.
 */
const CARDS = 64;
const CARD = 0.2;
const BALL = 0.5;

/** A texture of two leaf pictures side by side: discs of green in clear squares of 32 texels. */
function leafPng() {
	const [width, height] = [64, 32];
	const data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const inside = Math.hypot((x % 32) - 16, y - 16) < 12;
			data.set([40, 160, 40, inside ? 255 : 0], (y * width + x) * 4);
		}
	return encodePng({ width, height, data });
}

/**
 * A document whose tree mesh holds a list of leaf cards round a ball, each facing out with normals
 * and texture coordinates, and a list of wood. `leaves` sets up the cards' material.
 */
function treeDocument(leaves: (doc: Document, material: Material) => void) {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const material = doc.createMaterial('leaves');
	leaves(doc, material);
	const positions: number[] = [];
	const normals: number[] = [];
	const uvs: number[] = [];
	const indices: number[] = [];
	for (let k = 0; k < CARDS; k++) {
		// The cards lie on a spiral round the ball, as evenly as a golden angle spreads them.
		const y = 1 - (2 * (k + 0.5)) / CARDS;
		const r = Math.sqrt(1 - y * y);
		const angle = k * 2.399963;
		const [x, z] = [Math.cos(angle) * r, Math.sin(angle) * r];
		const up = Math.abs(y) < 0.9 ? [0, 1, 0] : [1, 0, 0];
		let across = [
			(up[1] as number) * z - (up[2] as number) * y,
			(up[2] as number) * x - (up[0] as number) * z,
			(up[0] as number) * y - (up[1] as number) * x,
		];
		const length = Math.hypot(...across);
		across = across.map((value) => value / length);
		const [ax, ay, az] = across as [number, number, number];
		const along = [y * az - z * ay, z * ax - x * az, x * ay - y * ax] as [number, number, number];
		const u0 = k % 2 === 0 ? 0 : 0.5;
		const first = positions.length / 3;
		for (const [s, t] of [
			[-1, -1],
			[1, -1],
			[1, 1],
			[-1, 1],
		] as const) {
			positions.push(
				x * BALL + (ax * s + along[0] * t) * (CARD / 2),
				y * BALL + (ay * s + along[1] * t) * (CARD / 2),
				z * BALL + (az * s + along[2] * t) * (CARD / 2),
			);
			normals.push(x, y, z);
			uvs.push(s < 0 ? u0 : u0 + 0.5, t < 0 ? 1 : 0);
		}
		indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
	}
	const stream = (type: 'VEC2' | 'VEC3', values: number[]) =>
		doc.createAccessor().setType(type).setArray(new Float32Array(values)).setBuffer(buffer);
	const cards = doc
		.createPrimitive()
		.setMaterial(material)
		.setAttribute('POSITION', stream('VEC3', positions))
		.setAttribute('NORMAL', stream('VEC3', normals))
		.setAttribute('TEXCOORD_0', stream('VEC2', uvs))
		.setIndices(
			doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer),
		);
	// The wood: a closed tube of eight sides with four rings.
	const wood: number[] = [];
	const woodIndices: number[] = [];
	for (let ring = 0; ring < 4; ring++)
		for (let side = 0; side < 8; side++) {
			const angle = (side / 8) * Math.PI * 2;
			wood.push(Math.cos(angle) * 0.05, ring * 0.3 - 1, Math.sin(angle) * 0.05);
		}
	for (let ring = 0; ring < 3; ring++)
		for (let side = 0; side < 8; side++) {
			const a = ring * 8 + side;
			const b = ring * 8 + ((side + 1) % 8);
			woodIndices.push(a, b, a + 8, b, b + 8, a + 8);
		}
	const mesh = doc
		.createMesh('tree')
		.addPrimitive(cards)
		.addPrimitive(
			doc
				.createPrimitive()
				.setMaterial(doc.createMaterial('bark'))
				.setAttribute('POSITION', stream('VEC3', wood))
				.setIndices(
					doc
						.createAccessor()
						.setType('SCALAR')
						.setArray(new Uint32Array(woodIndices))
						.setBuffer(buffer),
				),
		);
	const node = doc.createNode('tree').setMesh(mesh);
	doc.createScene().addChild(node);
	return { doc, mesh, node, cards, material };
}

/** A PNG picture of the leaf texture's size, of one color. */
function solidPng(color: readonly number[]) {
	const [width, height] = [64, 32];
	const data = new Uint8Array(width * height * 4);
	for (let i = 0; i < width * height; i++) data.set(color, i * 4);
	return encodePng({ width, height, data });
}

/**
 * A document whose fence mesh holds a row of pickets, each an upright cut-out card of its own a
 * little apart from the next, with a pointed top and a knot hole in its picture.
 */
function fenceDocument() {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const [width, height] = [64, 256];
	const data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const [u, v] = [(x + 0.5) / width, (y + 0.5) / height];
			const inside =
				(v > 0.15 || Math.abs(u - 0.5) < v * 3) && Math.hypot(u - 0.5, (v - 0.6) * 4) > 0.12;
			data.set([150, 110, 70, inside ? 255 : 0], (y * width + x) * 4);
		}
	const material = doc
		.createMaterial('pickets')
		.setAlphaMode('MASK')
		.setBaseColorTexture(
			doc
				.createTexture('picket')
				.setImage(encodePng({ width, height, data }))
				.setMimeType('image/png'),
		);
	const positions: number[] = [];
	const uvs: number[] = [];
	const indices: number[] = [];
	for (let k = 0; k < 40; k++) {
		const first = positions.length / 3;
		for (const [s, t] of [
			[-1, -1],
			[1, -1],
			[1, 1],
			[-1, 1],
		] as const) {
			positions.push(k * 0.15 + s * 0.06, 0.5 + t * 0.5, 0);
			uvs.push(s < 0 ? 0 : 1, t < 0 ? 1 : 0);
		}
		indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
	}
	const stream = (type: 'VEC2' | 'VEC3', values: number[]) =>
		doc.createAccessor().setType(type).setArray(new Float32Array(values)).setBuffer(buffer);
	const pickets = doc
		.createPrimitive()
		.setMaterial(material)
		.setAttribute('POSITION', stream('VEC3', positions))
		.setAttribute(
			'NORMAL',
			stream(
				'VEC3',
				positions.map((_, i) => (i % 3 === 2 ? 1 : 0)),
			),
		)
		.setAttribute('TEXCOORD_0', stream('VEC2', uvs))
		.setIndices(
			doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer),
		);
	const mesh = doc.createMesh('fence').addPrimitive(pickets);
	doc.createScene().addChild(doc.createNode('fence').setMesh(mesh));
	return { doc, mesh };
}

/** Leaves that cut out along a PNG picture, as the step paints them. */
const cutOut = (doc: Document, material: Material) => {
	material
		.setAlphaMode('MASK')
		.setBaseColorTexture(doc.createTexture('leaf').setImage(leafPng()).setMimeType('image/png'));
};

/** The levels that a node draws, from the finest down. */
const levelNodes = (node: Node) => lodOf(node)?.listLevels() ?? [];

/** The first primitive of each level's mesh: the cards' place. */
const levelCards = (node: Node) =>
	levelNodes(node).map((level) => level.getMesh()?.listPrimitives()[0] as Primitive);

/** An accessor's stored form: its component type and whether it is normalized. */
const formOf = (accessor: Accessor | null) => [
	accessor?.getComponentType(),
	accessor?.getNormalized(),
];

describe('group-card levels in the asset tool', () => {
	it('draws a textured cut-out list of cards as group cards, with its own material and texture', async () => {
		const { doc, node, cards, material } = treeDocument(cutOut);
		quantizeMeshes(doc);
		const plans = await planLevels(doc);
		orderLevels(doc, plans);
		storeLevels(doc, plans);
		const levels = levelCards(node);
		expect(levels.length).toBeGreaterThanOrEqual(2);
		levels.forEach((level, k) => {
			// One group card of two triangles for every 2^level cards.
			expect((level.getIndices()?.getCount() ?? 0) / 6).toBe(CARDS / 2 ** (k + 1));
			const copy = level.getMaterial();
			expect(copy).not.toBe(material);
			expect(copy?.getAlphaMode()).toBe('MASK');
			const texture = copy?.getBaseColorTexture();
			expect(texture).not.toBe(material.getBaseColorTexture());
			expect(texture?.getMimeType()).toBe('image/png');
			// The card step fills the generated texture's empty texels, so it takes no padding, and its
			// mip levels keep the cover from the material's cutoff.
			expect(texture?.getExtras()[PAINTED_FIELD]).toEqual({ cutoff: 0.5 });
			// Every level draws from one generated texture, clamped at its edges.
			expect(texture).toBe(levels[0]?.getMaterial()?.getBaseColorTexture() as typeof texture);
			expect(copy?.getBaseColorTextureInfo()?.getWrapS()).toBe(33071);
			// The level keeps the base list's vertex formats, as the engine draws only such levels.
			for (const semantic of cards.listSemantics())
				expect(formOf(level.getAttribute(semantic))).toEqual(formOf(cards.getAttribute(semantic)));
			expect(level.getAttribute('POSITION')).not.toBe(cards.getAttribute('POSITION'));
		});
		// The wood's list still shares the base mesh's streams.
		const wood = levelNodes(node)[0]?.getMesh()?.listPrimitives()[1];
		expect(wood?.getAttribute('POSITION')).toBeDefined();
		// The tool measured the levels' errors, so the node gives their screen coverage too.
		expect(lodOf(node)?.getCoverage().length).toBeGreaterThan(0);
	});

	it("paints every map that reads the cards' texture coordinates, and the slots of extensions", async () => {
		const { doc, node } = treeDocument((doc, material) => {
			cutOut(doc, material);
			const normal = doc.createTexture('leaf normal').setImage(solidPng([204, 128, 230, 255]));
			material.setNormalTexture(normal.setMimeType('image/png')).setMetallicRoughnessTexture(
				doc
					.createTexture('leaf metal')
					.setImage(solidPng([0, 200, 0, 255]))
					.setMimeType('image/png'),
			);
			const clearcoat = doc
				.createExtension(KHRMaterialsClearcoat)
				.createClearcoat()
				.setClearcoatFactor(0.5)
				.setClearcoatNormalTexture(normal);
			material.setExtension('KHR_materials_clearcoat', clearcoat);
			// A sheen that reads the second texture coordinates stays as it is.
			const sheen = doc
				.createExtension(KHRMaterialsSheen)
				.createSheen()
				.setSheenColorTexture(material.getBaseColorTexture());
			sheen.getSheenColorTextureInfo()?.setTexCoord(1);
			material.setExtension('KHR_materials_sheen', sheen);
		});
		const material = doc.getRoot().listMaterials()[0] as Material;
		const clearcoat = material.getExtension<Clearcoat>('KHR_materials_clearcoat');
		const plans = await planLevels(doc);
		storeLevels(doc, plans);
		const copy = levelCards(node)[0]?.getMaterial();
		if (!copy) throw new Error('no group material');
		const normal = copy.getNormalTexture();
		const metal = copy.getMetallicRoughnessTexture();
		for (const [texture, source] of [
			[normal, material.getNormalTexture()],
			[metal, material.getMetallicRoughnessTexture()],
		] as const) {
			expect(texture).not.toBe(source);
			expect(texture?.getExtras()[PAINTED_FIELD]).toEqual({});
		}
		expect(copy.getNormalTextureInfo()?.getWrapS()).toBe(33071);
		expect(copy.getMetallicRoughnessTextureInfo()?.getWrapT()).toBe(33071);
		// The copy's clear coat is its own and reads the generated normal map, clamped; the source's
		// keeps its texture.
		const own = copy.getExtension<Clearcoat>('KHR_materials_clearcoat');
		expect(own).not.toBe(clearcoat);
		expect(own?.getClearcoatNormalTexture()).toBe(normal);
		expect(own?.getClearcoatNormalTextureInfo()?.getWrapS()).toBe(33071);
		expect(clearcoat?.getClearcoatNormalTexture()).toBe(material.getNormalTexture());
		expect(copy.getExtension('KHR_materials_sheen')).toBe(
			material.getExtension('KHR_materials_sheen'),
		);
	});

	it('keeps thinning cards that repeat their texture, and says why', async () => {
		const { doc, mesh, cards } = treeDocument(cutOut);
		// A fence: each card shows its picture four times across.
		const uvs = cards.getAttribute('TEXCOORD_0')?.getArray() as Float32Array;
		for (let i = 0; i < uvs.length; i += 2) uvs[i] = (uvs[i] as number) * 4;
		const plan = (await planLevels(doc)).get(mesh);
		expect(plan?.groups).toBeUndefined();
		expect(plan?.thinned).toEqual([
			{ mesh: 'tree', material: 'leaves', reason: expect.stringContaining('repeats its texture') },
		]);
		expect(() => storeCardGroupLevels(doc, mesh, [{ every: 2, error: 0.1 }])).toThrow(
			'repeats its texture',
		);
	});

	it('keeps thinning a picket fence, whose group cards cannot keep its cover, and says why', async () => {
		const { doc, mesh } = fenceDocument();
		const plan = (await planLevels(doc)).get(mesh);
		expect(plan?.levels.length).toBeGreaterThan(0);
		expect(plan?.groups).toBeUndefined();
		expect(plan?.thinned).toEqual([
			{ mesh: 'fence', material: 'pickets', reason: expect.stringContaining('covers at most') },
		]);
		expect(() => storeCardGroupLevels(doc, mesh, [{ every: 2, error: 0.05 }])).toThrow(
			"of the full cards' area",
		);
	});

	it('keeps thinning a list of cards that is opaque or has no texture', async () => {
		for (const leaves of [
			(doc: Document, material: Material) => {
				cutOut(doc, material);
				material.setAlphaMode('OPAQUE');
			},
			(_: Document, material: Material) => {
				material.setAlphaMode('MASK');
			},
		]) {
			const { doc, mesh, material } = treeDocument(leaves);
			const plans = await planLevels(doc);
			const plan = plans.get(mesh);
			expect(plan?.groups).toBeUndefined();
			expect(plan?.thinned?.[0]?.material).toBe('leaves');
			// The first level keeps every second card, grown, and draws the base material.
			expect(plan?.levels[0]?.indices[0]?.length).toBe((CARDS / 2) * 6);
			expect(plan?.levels[0]?.positions[0]).toBeInstanceOf(Float32Array);
			storeLevels(doc, plans);
			const node = mesh.listParents().find((p) => p.propertyType === 'Node') as Node;
			expect(levelCards(node)[0]?.getMaterial()).toBe(material);
		}
	});

	it('stores group levels in a document of floats, with the levels and errors that a build gives', () => {
		const { doc, mesh, node, cards } = treeDocument(cutOut);
		storeCardGroupLevels(doc, mesh, [
			{ every: 1.5, error: 0.1 },
			{ every: 5, error: 0.4 },
		]);
		// The caller chose the errors, so the node stores them alone, and the engine fades the levels
		// as it fades levels set by hand.
		expect(lodOf(node)?.getErrors()).toEqual([0.1, 0.4]);
		expect(lodOf(node)?.getCoverage()).toEqual([]);
		const levels = levelCards(node);
		expect(levels.map((level) => (level.getIndices()?.getCount() ?? 0) / 6)).toEqual([
			Math.round(CARDS / 1.5),
			Math.round(CARDS / 5),
		]);
		for (const level of levels)
			expect(level.getAttribute('POSITION')?.getArray()).toBeInstanceOf(Float32Array);
		expect(levels[0]?.getMaterial()).not.toBe(cards.getMaterial());
		// The wood draws whole at every level.
		for (const level of levelNodes(node))
			expect(level.getMesh()?.listPrimitives()[1]?.getIndices()?.getCount()).toBe(3 * 8 * 6);
	});

	it('refuses to store group levels for cards whose material it cannot paint', () => {
		const { doc, mesh } = treeDocument((_, material) => material.setAlphaMode('MASK'));
		expect(() => storeCardGroupLevels(doc, mesh, [{ every: 2, error: 0.1 }])).toThrow(
			'its material has no base color texture',
		);
	});

	it('encodes the generated base color with mip levels that keep its cover, and takes the mark off', async () => {
		const { doc, material } = treeDocument(cutOut);
		quantizeMeshes(doc);
		const plans = await planLevels(doc);
		orderLevels(doc, plans);
		storeLevels(doc, plans);
		const { records, files } = await encodeTextures(doc, {
			encode: encodeTexture,
			maxSide: 2048,
			quality: 'size',
			folder: 't',
			roughnessBake: false,
		});
		const source = material.getBaseColorTexture();
		const painted = doc
			.getRoot()
			.listTextures()
			.filter((texture) => texture !== source);
		expect(painted.length).toBeGreaterThan(0);
		for (const texture of painted) expect(texture.getExtras()[PAINTED_FIELD]).toBeUndefined();
		const color = records.find((record) => record.name.endsWith('baseColorTexture'));
		expect(color).toMatchObject({ kind: 'color', codec: 'uastc', painted: true, alpha: true });
		const header = ktx2Header(files.get(color?.uri.split('/').pop() ?? '') as Uint8Array);
		expect(header.levels).toBe(Math.log2(Math.max(header.width, header.height)) + 1);
		// The list's own leaf picture keeps the format that the quality names.
		expect(records.find((record) => record.name === source?.getName())?.codec).toBe('etc1s');
	});

	it('names the textures that the card step painted in the report, and the cards that keep thinning', () => {
		const record = (name: string, painted: boolean): TextureRecord => ({
			name,
			uri: `t/${name}.ktx2`,
			kind: 'color',
			codec: 'etc1s',
			width: 64,
			height: 32,
			sourceWidth: 64,
			sourceHeight: 32,
			alpha: true,
			baked: false,
			padding: 0,
			gutter: null,
			bytes: 100,
			ms: 0,
			...(painted && { painted }),
		});
		const report = modelReport(new Document(), {
			name: 'tree.glb',
			inputBytes: 0,
			modelBytes: 0,
			textures: [record('leaves cards baseColorTexture', true), record('unused', false)],
			padding: 4,
			unbaked: [],
			files: new Map(),
			levels: [
				{
					prims: [],
					side: 1,
					levels: [],
					thinned: [{ mesh: 'fence', material: 'boards', reason: 'a card repeats its texture' }],
				},
			],
			clusters: { meshes: 0, patches: 0, leaves: 0, triangles: 0, base: 0, bytes: 0 },
			merged: { textures: 0, materials: 0, accessors: 0, meshes: 0 },
			spatial: {
				blockers: 0,
				blockerTriangles: 0,
				ownBlockers: 0,
				noBlocker: [],
				trees: 0,
				treeBytes: 0,
			},
			shaders: { permutations: [], features: [], buckets: [] },
			ms: 0,
		});
		expect(report.texturePadding.unpadded).toEqual(['unused']);
		expect(report.texturePadding.painted).toEqual(['leaves cards baseColorTexture']);
		const lines = reportLines(report).join('\n');
		expect(lines).toContain(
			'no padding for 1 texture that the card step painted, since the step fills empty texels itself: leaves cards baseColorTexture',
		);
		expect(lines).toContain(
			'no group cards for 1 list of cards, whose levels keep every second card:\n    fence, boards: a card repeats its texture',
		);
	});
});
