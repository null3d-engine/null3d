import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	setDefaultTimeout,
	spyOn,
} from 'bun:test';
import * as fs from 'node:fs';
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { KHRMaterialsClearcoat, KHRTextureBasisu } from '@gltf-transform/extensions';
import jpeg from 'jpeg-js';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import {
	avifHeader,
	jpegHeader,
	pngHeader,
	webpHeader,
} from '../../../../tests/pages/lib/image-headers.ts';
import { imageSize } from '../../../engine/src/scene/file-limits.ts';
import { run as assets } from '../assets.js';
import { encodePng } from '../png.js';
import {
	type AuditReport,
	auditLines,
	auditModels,
	BLACK_RULE,
	dataPageBytes,
	LIGHT_MAP_MOST_BYTES,
	lightMapOf,
} from './audit.js';
import { headerSize, imageHeader, measureImage } from './audit-image.js';
import { sceneBudget, sceneOf } from './budget.js';
import { budgetOf } from './budget-file.js';
import { encodePixels, PADDING_KEY, withKeyValue } from './encoder.js';
import { type CoverageGroup, coverageMask, WRAP } from './padding.js';
import { shownBytes } from './report.js';

// Each run starts worker threads and decodes images, which takes seconds on a busy machine or a CI
// runner of four cores.
setDefaultTimeout(scaledBudget(60_000));

const log = spyOn(console, 'log').mockImplementation(() => {});
const error = spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => {
	log.mockClear();
	error.mockClear();
});

const scratch = mkdtempSync(join(tmpdir(), 'null3d-audit-'));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
	log.mockRestore();
	error.mockRestore();
});

/** The side of the base color maps. */
const SIDE = 512;

/**
 * The UV islands, as rectangles of `[u0, v0, u1, v1]` on texel edges: a band 478 texels tall
 * across the texture, and a patch of 23 x 10 texels below it. They leave 17,178 of the 262,144
 * texels between islands.
 */
const ISLANDS: [number, number, number, number][] = [
	[0, 0, 1, 478 / SIDE],
	[0, 488 / SIDE, 23 / SIDE, 498 / SIDE],
];

/** The share of the texture's texels between the islands. */
const GUTTER = 17_178 / (SIDE * SIDE);

/** The two triangles of each island. */
function islandTriangles(): CoverageGroup {
	const uvs: number[] = [];
	for (const [u0, v0, u1, v1] of ISLANDS) uvs.push(u0, v0, u1, v0, u0, v1, u1, v0, u1, v1, u0, v1);
	return { wrapS: WRAP.repeat, wrapT: WRAP.repeat, uvs: Float32Array.from(uvs) };
}

/** An image whose islands take a color and whose space between them takes another. */
function islandPixels(color: number[], gutter = [0, 0, 0, 255]) {
	const mask = coverageMask([islandTriangles()], SIDE, SIDE);
	const data = new Uint8Array(SIDE * SIDE * 4);
	for (let i = 0; i < mask.length; i++) data.set(mask[i] === 1 ? color : gutter, i * 4);
	return { width: SIDE, height: SIDE, data };
}

/** An image of one color. */
function plainPixels(width: number, height: number, color: number[]) {
	const data = new Uint8Array(width * height * 4);
	for (let i = 0; i < width * height; i++) data.set(color, i * 4);
	return { width, height, data };
}

interface ImageFile {
	bytes: Uint8Array;
	mimeType: string;
}

const BASE = [180, 120, 60, 255];
const NORMAL = [128, 128, 255, 255];

const png = (pixels: ReturnType<typeof plainPixels>): ImageFile => ({
	bytes: encodePng(pixels),
	mimeType: 'image/png',
});

const jpegFile = (width: number, height: number): ImageFile => ({
	bytes: new Uint8Array(jpeg.encode(plainPixels(width, height, BASE), 90).data),
	mimeType: 'image/jpeg',
});

/** The file name of an image of a type, for a model that writes its images to files. */
const FILE_ENDINGS: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/ktx2': 'ktx2',
};

/**
 * A model of one primitive, one quad for each island, whose material reads a base color map and a
 * normal map through the first texture coordinate set. A spare image is one that no material
 * reads. A `.gltf` path writes each image to a file named after it; a `.glb` holds them.
 */
async function writeModel(
	path: string,
	maps: { base: ImageFile; normal?: ImageFile; spare?: ImageFile; clearcoat?: ImageFile },
	material = 'chair',
) {
	const doc = new Document();
	const buffer = doc.createBuffer();
	if (Object.values(maps).some((map) => map.mimeType === 'image/ktx2'))
		doc.createExtension(KHRTextureBasisu).setRequired(true);
	const texture = (name: string, { bytes, mimeType }: ImageFile) =>
		doc
			.createTexture(name)
			.setImage(bytes)
			.setMimeType(mimeType)
			.setURI(`${name}.${FILE_ENDINGS[mimeType]}`);
	const surface = doc.createMaterial(material).setBaseColorTexture(texture('base', maps.base));
	if (maps.normal) surface.setNormalTexture(texture('normal', maps.normal));
	if (maps.spare) texture('spare', maps.spare);
	if (maps.clearcoat) {
		const coat = doc
			.createExtension(KHRMaterialsClearcoat)
			.createClearcoat()
			.setClearcoatFactor(1)
			.setClearcoatTexture(texture('coat', maps.clearcoat));
		surface.setExtension('KHR_materials_clearcoat', coat);
	}
	const positions: number[] = [];
	const uvs: number[] = [];
	const indices: number[] = [];
	ISLANDS.forEach(([u0, v0, u1, v1], k) => {
		const x = k * 1.7;
		positions.push(x, 0, 0, x + 1, 0, 0, x, 1, 0, x + 1, 1, 0);
		uvs.push(u0, v1, u1, v1, u0, v0, u1, v0);
		indices.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4 + 2, k * 4 + 1, k * 4 + 3);
	});
	const accessor = (
		type: 'VEC3' | 'VEC2' | 'SCALAR',
		array: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>,
	) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
	const primitive = doc
		.createPrimitive()
		.setAttribute('POSITION', accessor('VEC3', Float32Array.from(positions)))
		.setAttribute('TEXCOORD_0', accessor('VEC2', Float32Array.from(uvs)))
		.setIndices(accessor('SCALAR', Uint16Array.from(indices)))
		.setMaterial(surface);
	doc
		.createScene()
		.addChild(doc.createNode('part').setMesh(doc.createMesh('part').addPrimitive(primitive)));
	const io = new NodeIO().registerExtensions([KHRTextureBasisu, KHRMaterialsClearcoat]);
	mkdirSync(join(path, '..'), { recursive: true });
	if (path.endsWith('.glb')) writeFileSync(path, await io.writeBinary(doc));
	else await io.write(path, doc);
}

/**
 * A folder of two models: `props/chair.glb` holds a base color PNG between pure black space, a
 * normal map and a spare JPEG; `room/room.gltf` names a base color KTX2 file and a normal PNG.
 */
const folder = join(scratch, 'venue');
let ktx2: Uint8Array;
beforeAll(async () => {
	ktx2 = await encodePixels(islandPixels(BASE), 'color', 'uastc');
	await writeModel(join(folder, 'props/chair.glb'), {
		base: png(islandPixels(BASE)),
		normal: png(plainPixels(256, 256, NORMAL)),
		spare: jpegFile(64, 32),
	});
	await writeModel(
		join(folder, 'room/room.gltf'),
		{ base: { bytes: ktx2, mimeType: 'image/ktx2' }, normal: png(plainPixels(256, 256, NORMAL)) },
		'stone_floor',
	);
});

/** The report of the folder against the JSON of a budget file in it, or with no budget. */
const audit = (json?: unknown) =>
	auditModels(folder, json === undefined ? undefined : budgetOf(json, join(folder, 'budget.json')));

/** The image of a model in a report. */
function imageIn(report: AuditReport, model: string, name: string) {
	const image = report.models
		.find((entry) => entry.path === model)
		?.images.find((entry) => entry.name === name);
	if (!image) throw new Error(`no image ${name} in ${model}`);
	return image;
}

/** The failures of a report, each as `rule path image`. */
const failures = (report: AuditReport, list = report.failures) =>
	list.map((failure) => `${failure.rule} ${failure.path ?? failure.class} ${failure.image ?? ''}`);

describe('the images of a model', () => {
	it('gives each image its type, size, levels, format, bytes, place and the slots that read it', async () => {
		const report = await audit();
		expect(report.models.map((model) => model.path)).toEqual(['props/chair.glb', 'room/room.gltf']);
		expect(report.pass).toBe(true);
		const base = imageIn(report, 'props/chair.glb', 'base');
		expect(base).toMatchObject({
			mimeType: 'image/png',
			place: 'view',
			width: SIDE,
			height: SIDE,
			levels: 1,
			uses: [{ role: 'baseColor', material: 'chair' }],
		});
		expect(base.file).toBeUndefined();
		expect(imageIn(report, 'props/chair.glb', 'normal')).toMatchObject({
			width: 256,
			height: 256,
			uses: [{ role: 'normal', material: 'chair' }],
			gutter: null,
			black: null,
		});
		const spare = imageIn(report, 'props/chair.glb', 'spare');
		expect(spare).toMatchObject({ mimeType: 'image/jpeg', width: 64, height: 32, uses: [] });
		const kept = imageIn(report, 'room/room.gltf', 'base');
		expect(kept).toMatchObject({
			mimeType: 'image/ktx2',
			place: 'file',
			file: 'room/base.ktx2',
			width: SIDE,
			height: SIDE,
			levels: 10,
			codec: 'uastc',
			bytes: ktx2.byteLength,
			uses: [{ role: 'baseColor', material: 'stone_floor' }],
		});
		expect(kept.bytes).toBe(statSync(join(folder, 'room/base.ktx2')).size);
	});

	it("gives each base color map's share of texels between UV islands and of pure black", async () => {
		const report = await audit();
		// The PNG's islands hold its color and the space between them pure black.
		const base = imageIn(report, 'props/chair.glb', 'base');
		expect(base.gutter).toBe(GUTTER);
		expect(base.black).toBe(GUTTER);
		// The KTX2 file decodes through the engine's transcoder; UASTC keeps the black close.
		const kept = imageIn(report, 'room/room.gltf', 'base');
		expect(kept.gutter).toBe(GUTTER);
		expect(Math.abs((kept.black ?? 0) - GUTTER)).toBeLessThan(0.005);
	});

	it('gives the dark black between islands that a fill would show, and gates it', async () => {
		const plain = await auditModels(folder);
		// Black beside the chair's bright islands lies within the padding's reach: the fill would move
		// it. The model is unmarked and no gate is set, so the run passes.
		const chair = imageIn(plain, 'props/chair.glb', 'base');
		// The full chain reaches most of the gutter: 72.9 per cent of it holds black.
		expect(chair.seam).toBeGreaterThan(0.7);
		expect(plain.pass).toBe(true);
		const gated = await auditModels(folder, undefined, folder, { failBlackShare: 0.01 });
		expect(gated.pass).toBe(false);
		expect([gated.failBlackShare, gated.failDarkShare]).toEqual([0.01, null]);
		expect(gated.markedBlackShare).toBe(0.01);
		expect(failures(gated).sort()).toEqual([
			'maxGutterSeam props/chair.glb base',
			'maxGutterSeam room/room.gltf base',
		]);
		// A marked image promises filled space, so it fails by default, and the gate counts the black
		// that a fill would remove, not the islands' own.
		const marked = join(scratch, 'marked');
		await writeModel(join(marked, 'room.gltf'), {
			base: { bytes: withKeyValue(ktx2, PADDING_KEY, '8'), mimeType: 'image/ktx2' },
		});
		const report = await auditModels(marked);
		expect(report.pass).toBe(false);
		expect(failures(report)).toEqual(['maxGutterSeam room.gltf base']);
		// A marked image whose gutter holds no black passes: a filled KTX2 of an island image.
		const filled = await encodePixels(islandPixels(BASE, BASE), 'color', 'uastc');
		const clean = join(scratch, 'filled');
		await writeModel(join(clean, 'room.gltf'), {
			base: { bytes: withKeyValue(filled, PADDING_KEY, '8'), mimeType: 'image/ktx2' },
		});
		expect((await auditModels(clean)).pass).toBe(true);
	});

	it('reports shading painted into a base color map, and gates its share', async () => {
		const shaded = join(scratch, 'shaded');
		const pixels = islandPixels(BASE);
		// Three of the band's first rows take a dark paint, the rest of the island its color.
		for (let y = 0; y < 3; y++)
			for (let x = 0; x < SIDE; x++) pixels.data.set([50, 40, 30, 255], (y * SIDE + x) * 4);
		await writeModel(join(shaded, 'paint.glb'), { base: png(pixels) });
		const plain = await auditModels(shaded);
		const paint = imageIn(plain, 'paint.glb', 'base');
		expect(paint.dark).toBeGreaterThan(0);
		expect(plain.pass).toBe(true);
		const gated = await auditModels(shaded, undefined, shaded, { failDarkShare: 0.001 });
		expect(gated.pass).toBe(false);
		expect(failures(gated)).toEqual(['maxDarkShare paint.glb base']);
	});

	it('counts the mips that the engine makes, so --texture-padding sets a PNG gate', async () => {
		// Squares of 6 x 6 island texels, each with a bright margin one texel wide, and black from
		// two texels out. At a reach of one texel no black is within reach, so the gate reads 0; the
		// engine makes the full chain, where level 3 reads 12 texels out and finds the black.
		const side = 64;
		const step = 12;
		const data = new Uint8Array(side * side * 4);
		for (let t = 0; t < side * side; t++) data.set([0, 0, 0, 255], t * 4);
		const positions: number[] = [];
		const uvs: number[] = [];
		const indices: number[] = [];
		let k = 0;
		for (let y = 0; y + 8 <= 60; y += step)
			for (let x = 0; x + 8 <= 60; x += step) {
				for (let yy = y; yy < y + 8; yy++)
					for (let xx = x; xx < x + 8; xx++) data.set(BASE, (yy * side + xx) * 4);
				const [x0, y0] = [x + 1, y + 1];
				const [x1, y1] = [x0 + 6, y0 + 6];
				const at = k * 4;
				positions.push(x0, 0, 0, x1, 0, 0, x0, 1, 0, x1, 1, 0);
				uvs.push(
					x0 / side,
					y1 / side,
					x1 / side,
					y1 / side,
					x0 / side,
					y0 / side,
					x1 / side,
					y0 / side,
				);
				indices.push(at, at + 1, at + 2, at + 2, at + 1, at + 3);
				k++;
			}
		const doc = new Document();
		const buffer = doc.createBuffer();
		const accessor = (
			type: 'VEC3' | 'VEC2' | 'SCALAR',
			array: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>,
		) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
		const atlas = doc
			.createTexture('atlas')
			.setImage(encodePng({ width: side, height: side, data }))
			.setMimeType('image/png');
		const primitive = doc
			.createPrimitive()
			.setAttribute('POSITION', accessor('VEC3', Float32Array.from(positions)))
			.setAttribute('TEXCOORD_0', accessor('VEC2', Float32Array.from(uvs)))
			.setIndices(accessor('SCALAR', Uint16Array.from(indices)))
			.setMaterial(doc.createMaterial('m').setBaseColorTexture(atlas));
		doc
			.createScene()
			.addChild(doc.createNode('grid').setMesh(doc.createMesh('grid').addPrimitive(primitive)));
		const path = join(scratch, 'chain.glb');
		writeFileSync(path, await new NodeIO().writeBinary(doc));
		const at8 = (await auditModels(path, undefined, scratch, { padding: 8 })).models[0]?.images[0];
		const at1 = (await auditModels(path, undefined, scratch, { padding: 1 })).models[0]?.images[0];
		expect([at1?.seam, (at8?.seam ?? 0) > 0.01]).toEqual([0, true]);
		expect(
			(await auditModels(path, undefined, scratch, { padding: 8, failBlackShare: 0.01 })).pass,
		).toBe(false);
		expect(
			(await auditModels(path, undefined, scratch, { padding: 1, failBlackShare: 0.01 })).pass,
		).toBe(true);
	});

	it('totals each class and every model, with each stored image once', async () => {
		const shared = join(scratch, 'shared');
		await writeModel(join(shared, 'a.gltf'), { base: { bytes: ktx2, mimeType: 'image/ktx2' } });
		await writeModel(join(shared, 'b.gltf'), { base: { bytes: ktx2, mimeType: 'image/ktx2' } });
		// A linked folder names the same files by other paths, which count once.
		await writeModel(join(shared, 'real/c.gltf'), {
			base: { bytes: ktx2, mimeType: 'image/ktx2' },
		});
		writeFileSync(join(shared, 'real/extra.png'), encodePng(plainPixels(8, 8, BASE)));
		symlinkSync('real', join(shared, 'linked'));
		const report = await auditModels(shared);
		expect(report.models.map((model) => model.path)).toEqual([
			'a.gltf',
			'b.gltf',
			'linked/c.gltf',
			'real/c.gltf',
		]);
		expect(report.totals).toMatchObject({
			models: 4,
			images: 4,
			textures: 2,
			bytes: 2 * ktx2.byteLength,
			types: { 'image/ktx2': { count: 2, bytes: 2 * ktx2.byteLength } },
			codecs: { uastc: { count: 2, bytes: 2 * ktx2.byteLength } },
			loose: { count: 1 },
		});
		expect(report.loose.map((record) => record.path)).toEqual(['linked/extra.png']);
		expect(imageIn(report, 'b.gltf', 'base').gutter).toBe(GUTTER);
		const all = await audit();
		const chair = statSync(join(folder, 'props/chair.glb'));
		expect(chair.size).toBeGreaterThan(0);
		expect(all.totals).toMatchObject({
			models: 2,
			images: 5,
			textures: 5,
			embedded: { count: 3 },
			unreferenced: { count: 1, bytes: imageIn(all, 'props/chair.glb', 'spare').bytes },
		});
		expect(all.classes).toEqual([expect.objectContaining({ name: null, models: 2, images: 5 })]);
	});

	it("counts the stored images by map role, and names the images that only extensions' slots read", async () => {
		const coated = join(scratch, 'coated');
		await writeModel(join(coated, 'lacquer.glb'), {
			base: png(plainPixels(64, 64, BASE)),
			normal: png(plainPixels(32, 32, NORMAL)),
			clearcoat: png(plainPixels(16, 16, [200, 200, 200, 255])),
		});
		const report = await auditModels(coated);
		const coat = imageIn(report, 'lacquer.glb', 'coat');
		expect(coat.uses).toEqual([{ role: 'clearcoat', material: 'chair' }]);
		expect(report.totals).toMatchObject({
			unreferenced: { count: 0, bytes: 0 },
			extensionOnly: { count: 1, bytes: coat.bytes },
			roles: {
				baseColor: { count: 1 },
				normal: { count: 1 },
				clearcoat: { count: 1, bytes: coat.bytes },
			},
		});
		expect(auditLines(report)).toContain(
			`  stored images by map role: baseColor 1 (${shownBytes(imageIn(report, 'lacquer.glb', 'base').bytes)}), normal 1 (${shownBytes(imageIn(report, 'lacquer.glb', 'normal').bytes)}), clearcoat 1 (${shownBytes(coat.bytes)})`,
		);
	});

	it('counts a light map that the file lists for its nodes as a use of the image', async () => {
		const needle = join(scratch, 'needle');
		const path = join(needle, 'lit.gltf');
		await writeModel(path, {
			base: png(plainPixels(32, 32, BASE)),
			spare: png(plainPixels(64, 64, [90, 90, 90, 255])),
		});
		const json = JSON.parse(readFileSync(path, 'utf8'));
		const spare = json.images.findIndex((image: { name: string }) => image.name === 'spare');
		json.textures.push({ source: spare });
		json.extensions = {
			NEEDLE_lightmaps: {
				textures: [{ pointer: `/textures/${json.textures.length - 1}`, type: 0, index: 0 }],
			},
		};
		writeFileSync(path, JSON.stringify(json));
		const json2 = {
			classes: [
				{
					name: 'all',
					models: '**',
					unreferencedImages: false,
					maxSize: { default: 1024, lightMap: 32 },
				},
			],
		};
		const report = await auditModels(needle, budgetOf(json2, join(needle, 'budget.json')));
		expect(imageIn(report, 'lit.gltf', 'spare').uses).toEqual([
			{ role: 'lightMap', material: null },
		]);
		expect(report.totals).toMatchObject({
			unreferenced: { count: 0 },
			roles: { lightMap: { count: 1 } },
		});
		expect(failures(report)).toEqual(['maxSize lit.gltf spare']);
		expect(report.failures[0]).toMatchObject({ value: 64, limit: 32 });
	});

	it('does not count fully transparent texels as black', async () => {
		const clear = await measureImage({
			...islandJob(islandPixels(BASE, [0, 0, 0, 0])),
		});
		expect(clear.black).toBe(0);
		expect(clear.gutters).toEqual([GUTTER]);
		const opaque = await measureImage(islandJob(islandPixels(BASE, [0, 0, 0, 1])));
		expect(opaque.black).toBe(GUTTER);
	});

	it('names an image that it cannot decode, and still gives its gutter', async () => {
		const webp = await measureImage({
			bytes: webpHeader(SIDE, SIDE, 'lossy'),
			mimeType: 'image/webp',
			width: SIDE,
			height: SIDE,
			coverages: [[islandTriangles()], null],
		});
		expect(webp.black).toBeNull();
		expect(webp.unmeasured).toBe('the tool decodes PNG, JPEG and KTX2 images, not image/webp');
		expect(webp.gutters).toEqual([GUTTER, null]);
	});

	it('names a model that it cannot read, and fails', async () => {
		const broken = join(scratch, 'broken');
		mkdirSync(broken, { recursive: true });
		writeFileSync(join(broken, 'bad.glb'), 'not a model');
		const report = await auditModels(broken);
		expect(report.pass).toBe(false);
		expect(report.models[0]?.errors).toEqual([
			'it cannot be read: its binary glTF chunks do not add up',
		]);
	});
});

/** A measure of one PNG through the islands. */
function islandJob(pixels: ReturnType<typeof plainPixels>) {
	return {
		bytes: encodePng(pixels),
		mimeType: 'image/png',
		width: SIDE,
		height: SIDE,
		coverages: [[islandTriangles()]],
	};
}

describe('the limits of a budget file', () => {
	const classes = (rules: Record<string, unknown>) => ({
		classes: [{ name: 'all', models: '**', ...rules }],
	});

	it('maxSize fails an image larger than its class allows, by role and by material', async () => {
		expect((await audit(classes({ maxSize: 512 }))).failures).toEqual([]);
		const small = await audit(classes({ maxSize: 256 }));
		expect(failures(small)).toEqual([
			'maxSize props/chair.glb base',
			'maxSize room/room.gltf base',
		]);
		expect(small.failures[0]).toMatchObject({ value: SIDE, limit: 256, class: 'all', index: 0 });
		const byRole = await audit(classes({ maxSize: { default: 512, normal: 128 } }));
		expect(failures(byRole)).toEqual([
			'maxSize props/chair.glb normal',
			'maxSize room/room.gltf normal',
		]);
		// The spare image, which no slot reads, takes the default.
		const spareOnly = await audit(
			classes({ maxSize: { default: 32, baseColor: 512, normal: 512 } }),
		);
		expect(failures(spareOnly)).toEqual(['maxSize props/chair.glb spare']);
		const byMaterial = await audit(
			classes({ maxSize: 256, materials: [{ names: '*floor*', maxSize: 1024 }] }),
		);
		expect(failures(byMaterial)).toEqual(['maxSize props/chair.glb base']);
	});

	it('maxBlackShare fails a base color map with more pure black than its class allows', async () => {
		const loose = await audit(classes({ maxBlackShare: 0.1 }));
		expect(loose.failures).toEqual([]);
		expect(loose.classes[0]?.rules).toEqual([
			{ rule: 'maxBlackShare', checked: 2, failed: 0, waived: 0 },
		]);
		const strict = await audit(classes({ maxBlackShare: 0.05 }));
		expect(failures(strict)).toEqual([
			'maxBlackShare props/chair.glb base',
			'maxBlackShare room/room.gltf base',
		]);
		expect(strict.failures[0]?.value).toBe(GUTTER);
		expect(strict.pass).toBe(false);
	});

	it('an exception waives a failure for the images that it names, with its reason', async () => {
		const report = await audit({
			...classes({ maxBlackShare: 0.05 }),
			exceptions: [
				{
					rule: 'maxBlackShare',
					models: 'props/**',
					images: 'base',
					reason: 'the black is painted',
				},
			],
		});
		expect(failures(report)).toEqual(['maxBlackShare room/room.gltf base']);
		expect(failures(report, report.waived)).toEqual(['maxBlackShare props/chair.glb base']);
		expect(report.waived[0]?.reason).toBe('the black is painted');
		expect(report.classes[0]?.rules).toEqual([
			{ rule: 'maxBlackShare', checked: 2, failed: 1, waived: 1 },
		]);
	});

	it('imageTypes fails an image of a type that its class does not take', async () => {
		expect(
			(await audit(classes({ imageTypes: ['image/png', 'image/jpeg', 'image/ktx2'] }))).pass,
		).toBe(true);
		const report = await audit(classes({ imageTypes: ['image/png', 'image/ktx2'] }));
		expect(failures(report)).toEqual(['imageTypes props/chair.glb spare']);
		expect(report.failures[0]?.value).toBe('image/jpeg');
	});

	it('embeddedImages fails each image that a model holds', async () => {
		expect((await audit(classes({ embeddedImages: true }))).pass).toBe(true);
		const report = await audit(classes({ embeddedImages: false }));
		expect(failures(report)).toEqual([
			'embeddedImages props/chair.glb base',
			'embeddedImages props/chair.glb normal',
			'embeddedImages props/chair.glb spare',
		]);
	});

	it('unreferencedImages fails each image that no material reads', async () => {
		expect((await audit(classes({ unreferencedImages: true }))).pass).toBe(true);
		const report = await audit(classes({ unreferencedImages: false }));
		expect(failures(report)).toEqual(['unreferencedImages props/chair.glb spare']);
	});

	it('maxImageBytes fails a class whose images take more than it allows', async () => {
		const { totals } = await audit();
		expect((await audit(classes({ maxImageBytes: totals.bytes }))).pass).toBe(true);
		const report = await audit(classes({ maxImageBytes: totals.bytes - 1 }));
		expect(report.failures).toEqual([
			expect.objectContaining({
				rule: 'maxImageBytes',
				class: 'all',
				value: totals.bytes,
				limit: totals.bytes - 1,
			}),
		]);
	});

	it("checks each model against its own class, and a model that no class takes against the file's rules", async () => {
		const report = await audit({
			rules: { maxSize: 256 },
			classes: [{ name: 'room', models: 'room/**', maxSize: 512 }],
		});
		expect(report.models.map((model) => model.class)).toEqual([null, 'room']);
		expect(failures(report)).toEqual(['maxSize props/chair.glb base']);
		expect(report.classes.map((entry) => [entry.name, entry.models])).toEqual([
			['room', 1],
			[null, 1],
		]);
	});
});

describe('the paths that classes match', () => {
	const json = {
		classes: [
			{ name: 'room', models: 'room/**', maxSize: 512 },
			{ name: 'prop', models: '**', maxSize: 256 },
		],
	};

	it("start from the budget file's folder, so a model given alone takes its folder run's class", async () => {
		expect((await audit(json)).models.map((model) => [model.path, model.class])).toEqual([
			['props/chair.glb', 'prop'],
			['room/room.gltf', 'room'],
		]);
		const alone = await auditModels(
			join(folder, 'room/room.gltf'),
			budgetOf(json, join(folder, 'budget.json')),
		);
		expect(alone.root).toBe(folder);
		expect(alone.models.map((model) => [model.path, model.class])).toEqual([
			['room/room.gltf', 'room'],
		]);
		expect(imageIn(alone, 'room/room.gltf', 'base').file).toBe('room/base.ktx2');
		expect(alone.pass).toBe(true);
	});

	it('start from a stated root, which must hold the input', async () => {
		const elsewhere = budgetOf(json, join(scratch, 'elsewhere/budget.json'));
		const rooted = await auditModels(join(folder, 'room/room.gltf'), elsewhere, folder);
		expect(rooted.models[0]?.class).toBe('room');
		expect(auditModels(folder, elsewhere)).rejects.toThrow(
			'the folder that paths start from; name a folder that holds it with --root',
		);
	});
});

/** Writes a light map's metadata, with pages of the sizes that it states unless told others. */
function writeLightMap(
	path: string,
	side: number,
	direction: number,
	pageBytes = [side * side * 3, direction * direction * 3],
) {
	const name = path.replace(/^.*\//, '').replace(/\.json$/, '');
	mkdirSync(join(path, '..'), { recursive: true });
	writeFileSync(
		path,
		JSON.stringify({
			format: 'null3d.baked-light',
			version: 2,
			kind: 'light-map',
			width: side,
			height: side,
			encoding: 'rgb8',
			radianceFile: `${name}-radiance.bin`,
			directionFile: `${name}-direction.bin`,
			directionWidth: direction,
			directionHeight: direction,
		}),
	);
	writeFileSync(join(path, `../${name}-radiance.bin`), new Uint8Array(pageBytes[0] ?? 0));
	writeFileSync(join(path, `../${name}-direction.bin`), new Uint8Array(pageBytes[1] ?? 0));
}

describe('the loose files of a folder', () => {
	const site = join(scratch, 'site');
	const json = {
		classes: [
			{
				name: 'light',
				models: 'light/**',
				imageTypes: ['image/png'],
				embeddedImages: false,
				unreferencedImages: false,
				maxSize: { default: 128, lightMap: 32, lightMapDirection: 32 },
			},
			{ name: 'prop', models: '**', maxSize: 512 },
		],
	};
	beforeAll(async () => {
		await writeModel(join(site, 'props/lamp.gltf'), { base: png(plainPixels(32, 32, BASE)) });
		writeFileSync(join(site, 'props/unused.png'), encodePng(plainPixels(16, 16, BASE)));
		writeLightMap(join(site, 'light/room-light.json'), 64, 32);
		writeFileSync(join(site, 'light/spare.png'), encodePng(plainPixels(128, 128, BASE)));
		writeFileSync(join(site, 'light/notes.json'), JSON.stringify({ format: 'notes' }));
	});

	it('lists the images and light maps that no model names, and checks them against their class', async () => {
		const report = await auditModels(site, budgetOf(json, join(site, 'budget.json')));
		expect(report.loose.map((record) => [record.path, record.kind, record.class])).toEqual([
			['light/room-light.json', 'light map', 'light'],
			['light/spare.png', 'image', 'light'],
			['props/unused.png', 'image', 'prop'],
		]);
		const [lightMap] = report.loose;
		expect(lightMap?.images).toEqual([
			expect.objectContaining({
				name: 'room-light-radiance.bin',
				format: 'rgb8',
				file: 'light/room-light-radiance.bin',
				width: 64,
				height: 64,
				bytes: 64 * 64 * 3,
				uses: [{ role: 'lightMap', material: null }],
			}),
			expect.objectContaining({
				name: 'room-light-direction.bin',
				format: 'direction',
				width: 32,
				height: 32,
				bytes: 32 * 32 * 3,
				uses: [{ role: 'lightMapDirection', material: null }],
			}),
		]);
		expect(lightMap?.errors).toEqual([]);
		// The light page is larger than its class allows; the rules of a model's images alone, and
		// the type rule on a light map's pages, pass over loose files.
		expect(failures(report)).toEqual(['maxSize light/room-light.json room-light-radiance.bin']);
		const looseBytes = report.loose
			.flatMap((record) => record.images)
			.reduce((sum, image) => sum + image.bytes, 0);
		expect(report.totals).toMatchObject({
			models: 1,
			images: 1,
			loose: { count: 4, bytes: looseBytes },
		});
		expect(report.classes.find((entry) => entry.name === 'light')).toMatchObject({
			models: 0,
			loose: { count: 3 },
		});
		const lines = auditLines(report);
		expect(lines).toContain('Loose files, which no model names:');
		expect(lines.join('\n')).toMatch(
			/\nlight\/room-light\.json \(class light\): light map, 2 pages, [0-9.]+ KB\n {2}room-light-radiance\.bin \(lightMap; rgb8 64 x 64; [0-9.]+ KB in light\/room-light-radiance\.bin\)\n {4}fails maxSize: /,
		);
	});

	it('names a light map whose pages do not hold the texels that it states', async () => {
		const broken = join(scratch, 'broken-light');
		writeLightMap(join(broken, 'room.json'), 8, 4, [8 * 8 * 3 - 1, 4 * 4 * 3]);
		rmSync(join(broken, 'room-direction.bin'));
		const report = await auditModels(broken);
		expect(report.pass).toBe(false);
		expect(report.loose[0]?.errors).toEqual([
			'its "room-radiance.bin" holds 191 bytes, and 8 x 8 texels of 3 bytes need 192',
			expect.stringMatching(/^its directionFile room-direction\.bin cannot be read: /),
		]);
	});

	it('reads a light map whose metadata starts with a byte-order mark, as the engine does', async () => {
		const marked = join(scratch, 'marked-light');
		writeLightMap(join(marked, 'room.json'), 8, 4);
		const text = readFileSync(join(marked, 'room.json'), 'utf8');
		writeFileSync(join(marked, 'room.json'), `\uFEFF${text}`);
		expect(readFileSync(join(marked, 'room.json')).subarray(0, 3)).toEqual(
			Buffer.from([0xef, 0xbb, 0xbf]),
		);
		const report = await auditModels(marked);
		expect(report.loose.map((record) => [record.path, record.kind, record.errors])).toEqual([
			['room.json', 'light map', []],
		]);
		expect(report.loose[0]?.images.map((image) => image.name)).toEqual([
			'room-radiance.bin',
			'room-direction.bin',
		]);
	});

	it("names each light map that the engine's loader refuses, with the engine's message", async () => {
		const refused = join(scratch, 'refused-light');
		writeLightMap(join(refused, 'tall.json'), 8, 4);
		const tall = JSON.parse(readFileSync(join(refused, 'tall.json'), 'utf8'));
		writeFileSync(join(refused, 'tall.json'), JSON.stringify({ ...tall, height: 8192 }));
		writeLightMap(join(refused, 'later.json'), 8, 4);
		const later = JSON.parse(readFileSync(join(refused, 'later.json'), 'utf8'));
		writeFileSync(join(refused, 'later.json'), JSON.stringify({ ...later, version: 3 }));
		const report = await auditModels(refused);
		expect(report.pass).toBe(false);
		expect(report.loose.map((record) => [record.path, record.errors, record.images])).toEqual([
			['later.json', ['its version is 3, and a light map takes version 2.'], []],
			['tall.json', ['its height is 8192, more than the 4096 texels that a texture may have'], []],
		]);
	});

	it("finds each page by the engine's address rule, and notes a page that another site serves", async () => {
		// Each map lies in maps/ under the root and names one radiance page of 2 x 2 texels. The
		// engine reads the name as an address from the metadata's, with the root as the site's.
		const names = join(scratch, 'page-names');
		const page = (path: string, bytes = 12) => {
			mkdirSync(join(names, path, '..'), { recursive: true });
			writeFileSync(join(names, path), new Uint8Array(bytes));
		};
		page('maps/r.bin');
		page('maps/sub/r.bin');
		page('maps/r a.bin');
		page('abs/r.bin');
		// Files that a path read as it is would find, which the engine never fetches: each holds a
		// byte too few, so reading one fails the size check.
		page('maps/r%20a.bin', 11);
		page('maps/abs/r.bin', 11);
		const table: [string, string | null][] = [
			['r.bin', 'maps/r.bin'],
			['sub/r.bin', 'maps/sub/r.bin'],
			['r a.bin', 'maps/r a.bin'],
			['../abs/r.bin', 'abs/r.bin'],
			['r.bin?v=2', 'maps/r.bin'],
			['r.bin#x', 'maps/r.bin'],
			['r%20a.bin', 'maps/r a.bin'],
			['/abs/r.bin', 'abs/r.bin'],
			['sub\\r.bin', 'maps/sub/r.bin'],
			// A climb past the site's root stops there.
			['../../../../abs/r.bin', 'abs/r.bin'],
			['https://cdn.example/r.bin', null],
			['//cdn.example/r.bin?v=2', null],
			// A name with an address of its own is another site's, even on the host that stands for
			// the site, and even with the scheme alone, which a site of that scheme reads as a path.
			['https://root.invalid/abs/r.bin', null],
			['//root.invalid/abs/r.bin', null],
			['https:r.bin', null],
		];
		for (const [k, [name]] of table.entries())
			writeFileSync(
				join(names, `maps/m${String(k).padStart(2, '0')}.json`),
				JSON.stringify({
					format: 'null3d.baked-light',
					version: 2,
					kind: 'light-map',
					width: 2,
					height: 2,
					encoding: 'rgb8',
					radianceFile: name,
				}),
			);
		const report = await auditModels(names);
		const maps = report.loose.filter((record) => record.kind === 'light map');
		expect(
			maps.map((record) => [record.errors, record.images.map((image) => image.file)[0] ?? null]),
		).toEqual(table.map(([, file]) => [[], file]));
		expect(maps.map((record) => record.images[0]?.name ?? null)).toEqual(
			table.map(([, file]) => (file === null ? null : file.replace(/^.*\//, ''))),
		);
		expect(maps.map((record) => record.notes)).toEqual(
			table.map(([name, file]) =>
				file === null
					? [`its radianceFile is not checked: another site serves it, at ${name}`]
					: [],
			),
		);
		// A note does not fail the audit.
		expect(report.pass).toBe(true);
		expect(auditLines(report)).toContain(
			'  note: its radianceFile is not checked: another site serves it, at https://cdn.example/r.bin',
		);
		// A name that is not an address fails with the engine's reason.
		writeFileSync(
			join(names, 'maps/m99.json'),
			JSON.stringify({
				...JSON.parse(readFileSync(join(names, 'maps/m00.json'), 'utf8')),
				radianceFile: 'http://[',
			}),
		);
		const broken = await auditModels(names);
		expect(broken.pass).toBe(false);
		expect(broken.loose.find((record) => record.path === 'maps/m99.json')?.errors).toEqual([
			'its file name "http://[" is not an address.',
		]);
	});

	it('decodes an inline page as a browser downloads it, and refuses what a download refuses', () => {
		// Each address with the bytes that Chromium and Firefox download from it, or null for one
		// whose download fails.
		const table: [string, string | null][] = [
			['data:,abc', '616263'],
			['data:,a%20b%2', '6120622532'],
			['data:,%zz%41', '257a7a41'],
			['data:application/octet-stream;base64,AAECAw==', '00010203'],
			['data:;base64,AAECAw', '00010203'],
			['data:;base64,AAECA', null],
			['data:;base64,AAEC=A==', null],
			['data:;base64,AA EC Aw==', '00010203'],
			['data:;base64,AAECAw=', null],
			['data:;base64,AAE%43Aw==', '00010203'],
			['data:;BASE64,AAECAw==', '00010203'],
			['data:; base64,AAECAw==', '00010203'],
			['data:;base64 ,AAECAw==', '00010203'],
			['data:text/plain;charset=utf-8;base64,aGk=', '6869'],
			['data:;base64,aGk=#frag', '6869'],
			['data:,a#b#c', '61'],
			['data:abc', null],
			['data:;base64,', ''],
			['data:;base64,=', null],
			['data:;base64,====', null],
			['data:,\u00e9', 'c3a9'],
			['data:;base64,-_-_', null],
			['data:;base64,AAEC\u00e9', null],
			[' data:,lead', '6c656164'],
			['data:,trail   ', '747261696c'],
			['data:;base64,AA\tEC\nAw==', '00010203'],
			['data:,%00%ff', '00ff'],
			['DATA:,upper', '7570706572'],
			['data:;base64;x=1,AAAA', '41414141'],
			['data:;base64%20,AAAA', '41414141'],
			['data:;base64,AAAA====', null],
			['data:;base64,A===', null],
			['data:;base64,AB==', '00'],
			['data:;base64,ABC=', '0010'],
			['data:;base64,ABCD=', null],
		];
		const decoded = table.map(([name]) => {
			try {
				return Buffer.from(dataPageBytes(new URL(name))).toString('hex');
			} catch {
				return null;
			}
		});
		expect(decoded).toEqual(table.map(([, bytes]) => bytes));
	});

	it('measures an inline page inside its metadata file, and refuses one of the wrong size or that does not decode', async () => {
		const inline = join(scratch, 'inline-light');
		writeLightMap(join(inline, 'room.json'), 8, 4);
		const metadata = JSON.parse(readFileSync(join(inline, 'room.json'), 'utf8'));
		const radiance = readFileSync(join(inline, 'room-radiance.bin'));
		const direction = readFileSync(join(inline, 'room-direction.bin'));
		rmSync(join(inline, 'room-radiance.bin'));
		rmSync(join(inline, 'room-direction.bin'));
		const base64 = (bytes: Uint8Array) =>
			`data:application/octet-stream;base64,${Buffer.from(bytes).toString('base64')}`;
		const percent = (bytes: Uint8Array) =>
			`data:,${[...bytes].map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join('')}`;
		writeFileSync(
			join(inline, 'room.json'),
			JSON.stringify({
				...metadata,
				radianceFile: base64(radiance),
				directionFile: percent(direction),
			}),
		);
		const report = await auditModels(inline);
		const [record] = report.loose;
		expect(record?.errors).toEqual([]);
		expect(record?.notes).toEqual([]);
		// The metadata file holds the pages, so its size counts them, and they count no file of
		// their own.
		expect(record?.bytes).toBe(statSync(join(inline, 'room.json')).size);
		expect(record?.images).toEqual([
			expect.objectContaining({
				name: 'inline radianceFile',
				place: 'data',
				file: 'room.json',
				width: 8,
				height: 8,
				bytes: 8 * 8 * 3,
				uses: [{ role: 'lightMap', material: null }],
			}),
			expect.objectContaining({
				name: 'inline directionFile',
				place: 'data',
				file: 'room.json',
				bytes: 4 * 4 * 3,
				uses: [{ role: 'lightMapDirection', material: null }],
			}),
		]);
		expect(report.totals.loose).toEqual({ count: 2, bytes: 8 * 8 * 3 + 4 * 4 * 3 });
		expect(auditLines(report)).toContain(
			`  inline radianceFile (lightMap; rgb8 8 x 8; ${shownBytes(8 * 8 * 3)} in room.json)`,
		);
		// A page of the wrong size gets the engine's refusal, and one that does not decode the
		// download's.
		const short = base64(radiance.subarray(1));
		writeFileSync(
			join(inline, 'room.json'),
			JSON.stringify({ ...metadata, radianceFile: short, directionFile: 'data:;base64,AAECA' }),
		);
		const refused = await auditModels(inline);
		expect(refused.pass).toBe(false);
		expect(refused.loose[0]?.errors).toEqual([
			`its "${short.slice(0, 80)}... (${short.length} characters)" holds 191 bytes, and 8 x 8 texels of 3 bytes need 192`,
			'its file name "data:;base64,AAECA" is an inline page that a download refuses: its base64 does not decode',
		]);
	});

	describe('light map metadata over a mebibyte', () => {
		const large = join(scratch, 'large-light');
		// A page of 1,024 x 512 texels, whose base64 makes the metadata file 2 MiB.
		const side = [1024, 512] as const;
		const page = new Uint8Array(side[0] * side[1] * 3).map((_, k) => k % 251);
		const name = `data:application/octet-stream;base64,${Buffer.from(page).toString('base64')}`;
		const members = {
			format: 'null3d.baked-light',
			version: 2,
			kind: 'light-map',
			width: side[0],
			height: side[1],
			encoding: 'rgb8',
		};
		const write = (file: string, text: string) => {
			mkdirSync(large, { recursive: true });
			writeFileSync(join(large, file), text);
			return join(large, file);
		};
		/** The record of a metadata file, or undefined for one that the audit leaves out. */
		const recordOf = (path: string, most?: number) => {
			const read = spyOn(fs, 'readFileSync');
			try {
				const record = lightMapOf(path, large, most);
				return {
					record,
					readWhole: read.mock.calls.some(([file]) => file === path),
				};
			} finally {
				read.mockRestore();
			}
		};

		it('reads one whose head names the format or a page, with a byte-order mark or white space first', () => {
			const first = write('first.json', JSON.stringify({ ...members, radianceFile: name }));
			const after = write('after.json', JSON.stringify({ radianceFile: name, ...members }));
			const marked = write(
				'marked.json',
				`\uFEFF \n\t${JSON.stringify({ ...members, radianceFile: name })}`,
			);
			expect(statSync(first).size).toBeGreaterThan(2 * (1 << 20));
			for (const path of [first, after, marked]) {
				const { record, readWhole } = recordOf(path);
				expect(readWhole).toBe(true);
				expect(record?.errors).toEqual([]);
				expect(record?.notes).toEqual([]);
				expect(record?.images).toEqual([
					expect.objectContaining({ place: 'data', bytes: page.byteLength }),
				]);
			}
		});

		it('lists one past the largest that it reads as too large, and never reads it', () => {
			const path = write('capped.json', JSON.stringify({ ...members, radianceFile: name }));
			const size = statSync(path).size;
			const { record, readWhole } = recordOf(path, 1 << 21);
			expect(readWhole).toBe(false);
			expect(record).toEqual({
				path: 'capped.json',
				kind: 'light map',
				class: null,
				bytes: size,
				images: [],
				errors: [],
				notes: [
					`it is not checked: it looks like a light map's metadata, and at ${shownBytes(size)} it is larger than the ${shownBytes(1 << 21)} that the audit reads`,
				],
			});
			expect(LIGHT_MAP_MOST_BYTES).toBe(256 * (1 << 20));
		});

		it('never reads a JSON file of another kind whole', () => {
			const rows = Array.from({ length: 1 << 17 }, (_, k) => ({ row: k, value: k * 2 }));
			const path = write('rows.json', JSON.stringify({ rows }));
			expect(statSync(path).size).toBeGreaterThan(1 << 20);
			expect(recordOf(path)).toEqual({ record: undefined, readWhole: false });
		});

		it("counts the file once in a scene's budget", async () => {
			const path = write('first.json', JSON.stringify({ ...members, radianceFile: name }));
			const scene = sceneOf({ lightMaps: [{ file: 'first.json', firstView: true }] }, 'scene.json');
			const result = await sceneBudget(join(large, 'scene.json'), scene, undefined);
			expect(result.errors).toEqual([]);
			expect(result.warnings).toEqual([]);
			expect(result.files.map((file) => [file.path, file.bytes])).toEqual([
				['first.json', statSync(path).size],
			]);
		});
	});

	it('leaves out the loose files of a model given alone', async () => {
		const alone = await auditModels(join(site, 'props/lamp.gltf'));
		expect(alone.loose).toEqual([]);
	});
});

describe('the command', () => {
	/** Runs `assets audit` with the arguments, and returns its exit code and what it printed. */
	async function auditCommand(...args: string[]) {
		const code = await assets(['audit', ...args]);
		return {
			code,
			out: log.mock.calls.map((call) => String(call[0])).join('\n'),
			err: error.mock.calls.map((call) => String(call[0])).join('\n'),
		};
	}

	it('prints each image and each failure, writes the report, and exits with 1 on a failure', async () => {
		const budget = join(scratch, 'budget.json');
		writeFileSync(
			budget,
			JSON.stringify({ classes: [{ name: 'all', models: '**', maxSize: 256 }] }),
		);
		const report = join(scratch, 'out/report.json');
		const { code, out } = await auditCommand(folder, '--budget', budget, '--report', report);
		expect(code).toBe(1);
		expect(out).toMatch(
			/\n {2}base \(baseColor; PNG 512 x 512; [0-9.]+ KB inside the model\): 6\.6% of its texels between UV islands, 6\.55% pure black, [0-9.]+% of the space between islands dark where a fill would show it, 0\.0% of its island texels dark\n/,
		);
		expect(out).toMatch(
			/\n {2}base \(baseColor; KTX2 UASTC 512 x 512 10 levels; [0-9.]+ KB in venue\/room\/base\.ktx2\): 6\.6% of its texels between UV islands/,
		);
		expect(out).toMatch(
			/\n {2}spare \(nothing reads it; JPEG 64 x 32; [0-9]+ bytes inside the model\)\n/,
		);
		expect(out).toContain(
			'    fails maxSize: base is 512 x 512 texels, larger than the 256 a side that class all allows',
		);
		expect(out).toContain('  maxSize: fails, 2 of 5');
		expect(out).toContain(': 2 failures');
		expect(out).toContain(`The black share counts ${BLACK_RULE}.`);
		const written = JSON.parse(readFileSync(report, 'utf8'));
		expect(written.failures).toHaveLength(2);
		expect(written.budget).toBe(budget);
	});

	it('classes a model given alone from a stated root', async () => {
		const budget = join(scratch, 'rooms.json');
		writeFileSync(
			budget,
			JSON.stringify({ classes: [{ name: 'room', models: 'room/**', maxSize: 512 }] }),
		);
		const model = join(folder, 'room/room.gltf');
		const { code, out } = await auditCommand(model, '--budget', budget, '--root', folder);
		expect(code).toBe(0);
		expect(out).toContain('room/room.gltf (class room): 2 images');
		const outside = await auditCommand(model, '--budget', budget, '--root', join(folder, 'props'));
		expect(outside.code).toBe(1);
		expect(outside.err).toContain('name a folder that holds it with --root');
	});

	it('exits with 0 when every limit passes, and with no budget file', async () => {
		expect((await auditCommand(folder)).code).toBe(0);
		const budget = join(scratch, 'loose.json');
		writeFileSync(budget, JSON.stringify({ rules: { maxSize: 4096 } }));
		const { code, out } = await auditCommand(folder, '--budget', budget);
		expect(code).toBe(0);
		expect(out).toContain('every limit passes');
	});

	it('refuses a wrong argument with the help to read', async () => {
		const none = await auditCommand();
		expect(none.code).toBe(1);
		expect(none.err).toContain('it takes one model file or folder, not 0 arguments');
		expect((await auditCommand(folder, '--budget', 'budget.yaml')).err).toContain(
			'--budget must name a .json file',
		);
		const bad = join(scratch, 'bad.json');
		writeFileSync(bad, JSON.stringify({ rules: { maxSize: 'big' } }));
		expect((await auditCommand(folder, '--budget', bad)).err).toContain(
			'rules.maxSize takes a whole number of texels',
		);
	});
});

describe('image headers', () => {
	it("read the same sizes as the engine's reader", () => {
		const heic = avifHeader(64, 64);
		heic.set(new TextEncoder().encode('heic'), 8);
		const files = [
			pngHeader(640, 480),
			pngHeader(65536, 1),
			pngHeader(64, 64).slice(0, 20),
			jpegHeader(1920, 1080),
			jpegHeader(30, 20, 5000),
			jpegHeader(64, 64, 100).slice(0, 60),
			webpHeader(300, 200, 'lossy'),
			webpHeader(16383, 1, 'lossless'),
			webpHeader(65536, 65536, 'extended'),
			webpHeader(64, 64, 'lossy').slice(0, 24),
			avifHeader(640, 480),
			avifHeader(512, 512, [
				[512, 512],
				[65536, 64],
			]),
			avifHeader(64, 64).slice(0, 40),
			heic,
			new TextEncoder().encode('GIF89a'),
			new Uint8Array(),
		];
		for (const file of files) expect(headerSize(file)).toEqual(imageSize(file));
	});

	it("give a KTX2 file's size, levels and Basis Universal format", () => {
		expect(imageHeader(ktx2, 'image/ktx2')).toEqual({
			width: SIDE,
			height: SIDE,
			levels: 10,
			codec: 'uastc',
		});
		expect(imageHeader(pngHeader(30, 20), 'image/png')).toEqual({
			width: 30,
			height: 20,
			levels: 1,
		});
		expect(imageHeader(new Uint8Array(8), 'image/ktx2')).toEqual({
			width: 0,
			height: 0,
			levels: 1,
		});
	});
});
