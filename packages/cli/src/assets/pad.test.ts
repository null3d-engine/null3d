import { afterAll, afterEach, describe, expect, it, setDefaultTimeout, spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, KHRTextureBasisu } from '@gltf-transform/extensions';
import { encode as encodePngData } from 'fast-png';
import jpeg from 'jpeg-js';
import { ktx2Header } from '../../../../tests/lib/basis-transcoder.ts';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { run as assets } from '../assets.js';
import { decodePngFile, encodePng } from '../png.js';
import { decodeKtx2, encodePixels, paddingMark } from './encoder.js';
import { glbBytes, readGltfFile } from './glb-patch.js';
import { decodeImage, pngPixels } from './images.js';
import type { PadImageRecord } from './pad.js';
import { type CoverageGroup, coverageMask, pureBlackShare, WRAP } from './padding.js';
import { glTFIO } from './pipeline.js';
import { basisCodec } from './textures.js';

// Each run starts worker threads and decodes and encodes images, which takes seconds on a busy
// machine or a CI runner of four cores.
setDefaultTimeout(scaledBudget(60_000));

const log = spyOn(console, 'log').mockImplementation(() => {});
const error = spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => {
	log.mockClear();
	error.mockClear();
});

const scratch = mkdtempSync(join(tmpdir(), 'null3d-pad-'));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
	log.mockRestore();
	error.mockRestore();
});

/** The side of the test's textures. */
const SIDE = 512;

/**
 * The UV islands, as rectangles of `[u0, v0, u1, v1]` on texel edges: a band 478 texels tall
 * across the texture, and a patch of 23 x 10 texels below it. They leave 17,178 of the 262,144
 * texels between islands, the 6.553% of pure black that a game's base color map had.
 */
const ISLANDS: [number, number, number, number][] = [
	[0, 0, 1, 478 / SIDE],
	[0, 488 / SIDE, 23 / SIDE, 498 / SIDE],
];

/** The texels between the islands, and their share of the texture. */
const GUTTER_TEXELS = 17_178;
const GUTTER = GUTTER_TEXELS / (SIDE * SIDE);

/** The second texture coordinate set: the first at half size, in the texture's top left quarter. */
const HALF = 0.5;

/** A buffer view's place in its buffer, or a compressed view's place in its own. */
type ViewRange = { buffer: number; byteOffset?: number; byteLength: number };

/** The parts of a glTF file's JSON that the tests read and change. */
type GltfJson = {
	accessors: unknown[];
	extensionsRequired?: string[];
	nodes: { name?: string }[];
	buffers: { byteLength: number; uri?: string }[];
	bufferViews: (ViewRange & { extensions?: Partial<Record<string, ViewRange>> })[];
	images: { name?: string; bufferView?: number; mimeType: string; uri?: string }[];
};

/** A binary glTF file read whole, with its JSON typed for the tests. */
function readGltf(path: string) {
	const file = readGltfFile(path);
	return { ...file, json: file.json as GltfJson, bin: file.bin as Uint8Array };
}

/** The bytes of a buffer view in a binary glTF file's BIN chunk. */
function viewBytes(json: GltfJson, bin: Uint8Array, index: number | undefined) {
	const view = index === undefined ? undefined : json.bufferViews[index];
	if (!view) throw new Error(`no buffer view ${index}`);
	const start = view.byteOffset ?? 0;
	return bin.subarray(start, start + view.byteLength);
}

/** The buffer views that hold images. */
const imageViews = (json: GltfJson) =>
	new Set(json.images.flatMap((image) => image.bufferView ?? []));

/** The two triangles of each island, through a scale of the coordinates. */
function islandTriangles(scale = 1): CoverageGroup {
	const uvs: number[] = [];
	for (const [u0, v0, u1, v1] of ISLANDS) uvs.push(u0, v0, u1, v0, u0, v1, u1, v0, u1, v1, u0, v1);
	return {
		wrapS: WRAP.repeat,
		wrapT: WRAP.repeat,
		uvs: Float32Array.from(uvs, (v) => v * scale),
	};
}

/** The pixels of an image whose islands take a color and whose gutter is pure black. */
function islandPixels(color: number[], { scale = 1, side = SIDE } = {}) {
	const mask = coverageMask([islandTriangles(scale)], side, side);
	const data = new Uint8Array(side * side * 4);
	for (let i = 0; i < mask.length; i++) data.set(mask[i] === 1 ? color : [0, 0, 0, 255], i * 4);
	return { width: side, height: side, data };
}

const BASE = [180, 120, 60, 255];
const NORMAL = [128, 128, 255, 255];
const ORM = [255, 160, 40, 255];

/** An image file and its type. */
interface ImageFile {
	bytes: Uint8Array;
	mimeType: string;
}

const png = (color: number[], scale = 1): ImageFile => ({
	bytes: encodePng(islandPixels(color, { scale })),
	mimeType: 'image/png',
});

/**
 * A model of two nodes, one quad for each island, whose material reads a base color map and a
 * normal map through the first texture coordinate set and an occlusion, roughness and metalness
 * map through the second. Its positions and normals are fractions that no rounding keeps.
 */
function model(maps: { base: ImageFile; normal?: ImageFile; orm?: ImageFile }) {
	const doc = new Document();
	const buffer = doc.createBuffer();
	if (Object.values(maps).some((map) => map.mimeType === 'image/ktx2'))
		doc.createExtension(KHRTextureBasisu).setRequired(true);
	const texture = (name: string, { bytes, mimeType }: ImageFile) =>
		doc.createTexture(name).setImage(bytes).setMimeType(mimeType);
	const material = doc.createMaterial('chair').setBaseColorTexture(texture('base', maps.base));
	if (maps.normal) material.setNormalTexture(texture('normal', maps.normal));
	if (maps.orm) {
		material.setMetallicRoughnessTexture(texture('orm', maps.orm));
		material.getMetallicRoughnessTextureInfo()?.setTexCoord(1);
	}
	const scene = doc.createScene();
	ISLANDS.forEach(([u0, v0, u1, v1], k) => {
		const x = k * 1.7 + 0.1;
		const positions = [x, 0.3, 0.7, x + 1.1, 0.3, 0.7, x, 1.3, 0.7, x + 1.1, 1.3, 0.7];
		const normals = [0.6, 0, 0.8, 0.6, 0, 0.8, 0.6, 0, 0.8, 0.6, 0, 0.8];
		const uv0 = [u0, v1, u1, v1, u0, v0, u1, v0];
		const accessor = (
			type: 'VEC3' | 'VEC2' | 'SCALAR',
			array: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>,
		) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
		const primitive = doc
			.createPrimitive()
			.setAttribute('POSITION', accessor('VEC3', Float32Array.from(positions)))
			.setAttribute('NORMAL', accessor('VEC3', Float32Array.from(normals)))
			.setAttribute('TEXCOORD_0', accessor('VEC2', Float32Array.from(uv0)))
			.setAttribute(
				'TEXCOORD_1',
				accessor(
					'VEC2',
					Float32Array.from(uv0, (v) => v * HALF),
				),
			)
			.setIndices(accessor('SCALAR', Uint16Array.from([0, 1, 2, 2, 1, 3])))
			.setMaterial(material);
		const mesh = doc.createMesh(`part-${k}`).addPrimitive(primitive);
		scene.addChild(doc.createNode(k === 0 ? 'chair-seat' : 'chair-back').setMesh(mesh));
	});
	return doc;
}

/** Writes a model as a binary glTF file, with meshopt's compression of its buffers when asked. */
async function writeGlb(name: string, maps: Parameters<typeof model>[0], { meshopt = false } = {}) {
	const doc = model(maps);
	if (meshopt)
		doc
			.createExtension(EXTMeshoptCompression)
			.setRequired(true)
			.setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
	const io = meshopt ? await glTFIO() : new NodeIO().registerExtensions([KHRTextureBasisu]);
	const path = join(scratch, `${name}.glb`);
	writeFileSync(path, await io.writeBinary(doc));
	return path;
}

/**
 * Rewrites a binary glTF file with a copy of each image's bytes at the start of its BIN chunk, so
 * every view of the geometry lies after an image and moves when the image changes size.
 */
function imagesFirst(path: string) {
	const { json, bin, rest } = readGltf(path);
	const images = imageViews(json);
	const head: Uint8Array[] = [];
	let at = 0;
	for (const v of images) {
		const view = json.bufferViews[v]!;
		head.push(viewBytes(json, bin, v));
		view.byteOffset = at;
		at += Math.ceil(view.byteLength / 4) * 4;
		head.push(new Uint8Array(at - view.byteOffset - view.byteLength));
	}
	json.bufferViews.forEach((view, v) => {
		if (view.buffer === 0 && !images.has(v)) view.byteOffset = (view.byteOffset ?? 0) + at;
		const meshopt = view.extensions?.EXT_meshopt_compression;
		if (meshopt?.buffer === 0) meshopt.byteOffset = (meshopt.byteOffset ?? 0) + at;
	});
	json.buffers[0]!.byteLength += at;
	const out = path.replace(/\.glb$/, '-first.glb');
	writeFileSync(out, glbBytes(json, Buffer.concat([...head, bin]), rest));
	return out;
}

/** Runs `assets pad` with the arguments, and returns its exit code and what it printed. */
async function pad(...args: string[]) {
	const code = await assets(['pad', ...args]);
	return {
		code,
		out: log.mock.calls.map((call) => String(call[0])).join('\n'),
		err: error.mock.calls.map((call) => String(call[0])).join('\n'),
	};
}

/** A binary glTF file's JSON with meshopt's newer name, which has the older name's length. */
const withName = (bytes: Uint8Array, from: string, to: string) =>
	new Uint8Array(Buffer.from(Buffer.from(bytes).toString('latin1').split(from).join(to), 'latin1'));

/**
 * The decoded data of each accessor that the geometry reads, by its node and attribute, as raw
 * bytes: positions, normals, both texture coordinate sets and the indices.
 */
async function geometry(bytes: Uint8Array) {
	const io = await glTFIO();
	const doc = await io.readBinary(
		withName(bytes, 'KHR_meshopt_compression', 'EXT_meshopt_compression'),
	);
	const out: Record<string, Uint8Array> = {};
	for (const node of doc.getRoot().listNodes())
		for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
			for (const semantic of ['POSITION', 'NORMAL', 'TEXCOORD_0', 'TEXCOORD_1']) {
				const array = primitive.getAttribute(semantic)?.getArray();
				if (!array) throw new Error(`no ${semantic}`);
				out[`${node.getName()} ${semantic}`] = new Uint8Array(array.buffer.slice(0));
			}
			const indices = primitive.getIndices()?.getArray();
			if (!indices) throw new Error('no indices');
			out[`${node.getName()} indices`] = new Uint8Array(indices.buffer.slice(0));
		}
	return out;
}

/** The JSON of a glTF file without the offsets and lengths that a new image may move. */
function fixedJson(path: string) {
	const json = structuredClone(readGltfFile(path).json);
	for (const view of json.bufferViews ?? []) {
		delete view.byteOffset;
		delete view.byteLength;
		for (const name of ['EXT_meshopt_compression', 'KHR_meshopt_compression'])
			delete view.extensions?.[name]?.byteOffset;
	}
	for (const buffer of json.buffers ?? []) delete buffer.byteLength;
	return json;
}

/** The bytes of every buffer view that holds no image, in the file's BIN chunk. */
function dataViews(path: string) {
	const { json, bin } = readGltf(path);
	const images = imageViews(json);
	return json.bufferViews
		.map((view, v) => ({ view, v }))
		.filter(({ v }) => !images.has(v))
		.map(({ view }) => {
			const meshopt =
				view.extensions?.EXT_meshopt_compression ?? view.extensions?.KHR_meshopt_compression;
			const { byteOffset = 0, byteLength } = meshopt ?? view;
			return bin.slice(byteOffset, byteOffset + byteLength);
		});
}

/** The bytes of an image of a binary glTF file, by its name. */
function imageBytes(path: string, name: string) {
	const { json, bin } = readGltf(path);
	const image = json.images.find((entry) => entry.name === name);
	if (!image) throw new Error(`no image ${name}`);
	return { bytes: viewBytes(json, bin, image.bufferView), mimeType: image.mimeType };
}

/** The pixels of an image of a binary glTF file, by its name. */
function imagePixels(path: string, name: string) {
	const { bytes, mimeType } = imageBytes(path, name);
	return { bytes, pixels: decodeImage(bytes, mimeType) };
}

/** The JSON report of a run. */
const readReport = (
	path: string,
): { models: { images: PadImageRecord[]; notCopied: string[] }[] } =>
	JSON.parse(readFileSync(path, 'utf8'));

/** The record of an image in a JSON report, by its name. */
function reportImage(path: string, name: string) {
	const record = readReport(path).models[0]?.images.find((image) => image.name === name);
	if (!record) throw new Error(`no record of ${name}`);
	return record;
}

describe('assets pad', () => {
	const maps = { base: png(BASE), normal: png(NORMAL), orm: png(ORM, HALF) };

	it("fills the base color map's black gutter and keeps every byte of the geometry", async () => {
		const input = await writeGlb('chair', maps);
		const output = join(scratch, 'out', 'chair.glb');
		const report = join(scratch, 'chair.json');
		const { code, out } = await pad(input, output, '--report', report);
		expect(code).toBe(0);

		const before = await geometry(readFileSync(input));
		const after = await geometry(readFileSync(output));
		expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
		expect(Object.keys(after)).toHaveLength(10);
		for (const [key, bytes] of Object.entries(before)) expect(after[key]).toEqual(bytes);
		expect(dataViews(output)).toEqual(dataViews(input));
		expect(fixedJson(output)).toEqual(fixedJson(input));
		const { json } = readGltf(output);
		expect(json.nodes.map((node) => node.name)).toEqual(['chair-seat', 'chair-back']);
		expect(json.accessors).toHaveLength(readGltf(input).json.accessors.length);

		const base = reportImage(report, 'base');
		expect(base).toMatchObject({ padded: true, kind: 'color', width: SIDE, height: SIDE });
		expect(base.gutter).toBe(GUTTER);
		expect(base.black).toEqual({ before: GUTTER, after: 0 });
		expect(base.gutterBlack).toEqual({ before: 1, after: 0 });
		expect((100 * (base.black?.before ?? 0)).toFixed(3)).toBe('6.553');
		expect(out).toContain('pure black 6.553% to 0.000% of the image');
		// The file's own pixels hold no pure black texel, and the islands keep their color.
		const { pixels } = imagePixels(output, 'base');
		expect(pureBlackShare(pixels)).toBe(0);
		const mask = coverageMask([islandTriangles()], SIDE, SIDE);
		for (let i = 0; i < mask.length; i++)
			if (mask[i] === 1) expect([...pixels.data.subarray(i * 4, i * 4 + 4)]).toEqual(BASE);
	});

	it('finds the islands of each map through the texture coordinate set that reads it', async () => {
		const input = await writeGlb('sets', maps);
		const report = join(scratch, 'sets.json');
		expect((await pad(input, join(scratch, 'sets-out'), '--report', report)).code).toBe(0);
		const orm = reportImage(report, 'orm');
		const normal = reportImage(report, 'normal');
		expect(normal).toMatchObject({ kind: 'normal', padded: true, black: { after: 0 } });
		expect(orm).toMatchObject({ kind: 'data', padded: true, black: { after: 0 } });
		// The second set reads a quarter of the texture, so most of it lies between islands.
		expect(orm.gutter).toBeCloseTo(1 - (1 - GUTTER) * HALF * HALF, 2);
		const output = join(scratch, 'sets-out', 'sets.glb');
		const { pixels } = imagePixels(output, 'normal');
		// A filled normal has unit length, so the gutter holds no flat or black normal.
		const at = (SIDE - 1) * SIDE * 4;
		const [x, y, z] = [0, 1, 2].map((c) => pixels.data[at + c]! / 127.5 - 1);
		expect(Math.hypot(x!, y!, z!)).toBeCloseTo(1, 1);
	});

	it('keeps the compressed geometry of meshopt, by either name of its extension', async () => {
		const input = imagesFirst(await writeGlb('meshopt', maps, { meshopt: true }));
		expect(readGltf(input).json.extensionsRequired).toContain('EXT_meshopt_compression');
		const khr = join(scratch, 'meshopt-khr.glb');
		writeFileSync(
			khr,
			withName(readFileSync(input), 'EXT_meshopt_compression', 'KHR_meshopt_compression'),
		);
		for (const path of [input, khr]) {
			const output = join(scratch, 'meshopt-out', path.split('/').at(-1) as string);
			const { code, err } = await pad(path, output);
			expect(err).toBe('');
			expect(code).toBe(0);
			const before = await geometry(readFileSync(path));
			const after = await geometry(readFileSync(output));
			expect(Object.keys(after)).toHaveLength(10);
			for (const [key, bytes] of Object.entries(before)) expect(after[key]).toEqual(bytes);
			expect(dataViews(output)).toEqual(dataViews(path));
			expect(fixedJson(output)).toEqual(fixedJson(path));
			expect(pureBlackShare(imagePixels(output, 'base').pixels)).toBe(0);
			// The compressed views moved with the images before them, by whole steps of four bytes.
			const offsets = (file: string) =>
				readGltf(file).json.bufferViews.flatMap(
					(view) => view.extensions?.[name(file)]?.byteOffset ?? [],
				);
			const name = (file: string) =>
				file === khr || file.endsWith('-khr.glb')
					? 'KHR_meshopt_compression'
					: 'EXT_meshopt_compression';
			const start = offsets(path);
			const moved = offsets(output).map((offset, k) => offset - (start[k] ?? 0));
			expect(moved.length).toBeGreaterThan(0);
			expect(moved.every((by) => by !== 0 && by % 4 === 0)).toBe(true);
		}
	});

	it('keeps the bytes of an image with nothing to change, and of a model with none', async () => {
		const input = await writeGlb('again', maps);
		const first = join(scratch, 'again-1.glb');
		const second = join(scratch, 'again-2.glb');
		const report = join(scratch, 'again.json');
		expect((await pad(input, first)).code).toBe(0);
		expect((await pad(first, second, '--report', report)).code).toBe(0);
		expect(readFileSync(second)).toEqual(readFileSync(first));
		for (const image of readReport(report).models[0]?.images ?? [])
			expect(image).toMatchObject({ padded: false, kept: 'padding changes none of it' });
	});

	it('writes the padded images of a .gltf file and copies its .bin byte for byte', async () => {
		const folder = join(scratch, 'separate');
		mkdirSync(folder, { recursive: true });
		const doc = model({ base: png(BASE), normal: png(NORMAL) });
		doc.getRoot().listTextures()[0]?.setURI('base.png');
		doc.getRoot().listTextures()[1]?.setURI('normal.png');
		doc.getRoot().listBuffers()[0]?.setURI('chair.bin');
		await new NodeIO().write(join(folder, 'chair.gltf'), doc);
		const outFolder = join(scratch, 'separate-out');
		const { code } = await pad(join(folder, 'chair.gltf'), outFolder);
		expect(code).toBe(0);
		for (const name of ['chair.gltf', 'chair.bin'])
			expect(readFileSync(join(outFolder, name))).toEqual(readFileSync(join(folder, name)));
		const base = decodeImage(readFileSync(join(outFolder, 'base.png')), 'image/png');
		expect(pureBlackShare(base)).toBe(0);
		expect(readFileSync(join(outFolder, 'base.png'))).not.toEqual(
			readFileSync(join(folder, 'base.png')),
		);
	});

	it("replaces only a data address's image in a .gltf file", async () => {
		const { json, bin } = readGltf(await writeGlb('inline', { base: png(BASE) }));
		const data = (mimeType: string, bytes: Uint8Array) =>
			`data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`;
		json.buffers[0]!.uri = data('application/octet-stream', bin);
		const image = json.images[0]!;
		image.uri = data(image.mimeType, viewBytes(json, bin, image.bufferView));
		delete image.bufferView;
		const path = join(scratch, 'inline.gltf');
		writeFileSync(path, JSON.stringify(json));
		const output = join(scratch, 'inline-out.gltf');
		expect((await pad(path, output)).code).toBe(0);
		const before = JSON.parse(readFileSync(path, 'utf8'));
		const after = JSON.parse(readFileSync(output, 'utf8'));
		expect(after.images[0].uri).not.toBe(before.images[0].uri);
		after.images[0].uri = before.images[0].uri;
		expect(after).toEqual(before);
	});

	it('writes a JPEG again as a JPEG and reports the change on its islands', async () => {
		const bytes = new Uint8Array(jpeg.encode(islandPixels(BASE), 95).data);
		const input = await writeGlb('photo', { base: { bytes, mimeType: 'image/jpeg' } });
		const report = join(scratch, 'photo.json');
		expect((await pad(input, join(scratch, 'photo-out.glb'), '--report', report)).code).toBe(0);
		const base = reportImage(report, 'base');
		expect(base).toMatchObject({ mimeType: 'image/jpeg', padded: true });
		expect(base.black?.before).toBeGreaterThan(0.06);
		expect(base.black?.after).toBe(0);
		expect(base.islandChange?.max).toBeLessThan(16);
		expect(base.islandChange?.mean).toBeLessThan(1);
		const { bytes: written } = imagePixels(join(scratch, 'photo-out.glb'), 'base');
		expect([...written.subarray(0, 2)]).toEqual([0xff, 0xd8]);
	});

	it('encodes a KTX2 map again in its own format, with its own level count', async () => {
		const side = 128;
		const full = await encodePixels(islandPixels(BASE, { side }), 'color', 'uastc');
		const single = await encodePixels(islandPixels(ORM, { side }), 'data', 'etc1s', false);
		expect(ktx2Header(single).levels).toBe(1);
		const input = await writeGlb('ktx2', {
			base: { bytes: full, mimeType: 'image/ktx2' },
			orm: { bytes: single, mimeType: 'image/ktx2' },
		});
		const output = join(scratch, 'ktx2-out.glb');
		const report = join(scratch, 'ktx2.json');
		expect((await pad(input, output, '--report', report)).code).toBe(0);
		for (const [name, source, codec] of [
			['base', full, 'uastc'],
			['orm', single, 'etc1s'],
		] as const) {
			const record = reportImage(report, name);
			expect(record).toMatchObject({ padded: true, width: side, height: side });
			expect(record.black?.after).toBe(0);
			const ktx2 = imageBytes(output, name).bytes.slice();
			expect(basisCodec(ktx2)).toBe(codec);
			expect(ktx2Header(ktx2).levels).toBe(ktx2Header(source).levels);
			expect(paddingMark(ktx2)).toBe(8);
			expect(pureBlackShare(await decodeKtx2(ktx2))).toBe(0);
		}
	});

	it('pads a dark island over a black gutter, whose change is smaller than encode noise', async () => {
		// Each channel of the island lies below the change that marks a lossy gutter as changed, so
		// only the drop in pure black texels shows that the JPEG's fill matters.
		const dark = [20, 12, 6, 255];
		const files: [string, ImageFile][] = [
			['dark-png', png(dark)],
			[
				'dark-jpeg',
				{ bytes: new Uint8Array(jpeg.encode(islandPixels(dark), 95).data), mimeType: 'image/jpeg' },
			],
		];
		for (const [name, file] of files) {
			const input = await writeGlb(name, { base: file });
			const report = join(scratch, `${name}.json`);
			expect((await pad(input, join(scratch, `${name}-out.glb`), '--report', report)).code).toBe(0);
			const base = reportImage(report, 'base');
			expect(base.padded).toBe(true);
			expect(base.gutterBlack?.before).toBeGreaterThan(0.9);
			expect(base.gutterBlack?.after).toBeLessThan(0.01);
		}
	});

	it("keeps the depth, channels and island values of 16-bit and grey PNGs, and a palette PNG's colors", async () => {
		const mask = coverageMask([islandTriangles()], SIDE, SIDE);
		const count = SIDE * SIDE;
		const wide = new Uint16Array(count * 3);
		const grey = new Uint8Array(count);
		const indices = new Uint8Array(count);
		// Island values that no 8-bit value times 257 gives, so a pass through 8 bits would show.
		const WIDE = [46261, 30841, 15421];
		for (let t = 0; t < count; t++)
			if (mask[t] === 1) {
				wide.set(WIDE, t * 3);
				grey[t] = 97;
				indices[t] = 1;
			}
		const size = { width: SIDE, height: SIDE };
		const files = {
			wide: encodePngData({ ...size, data: wide, depth: 16, channels: 3 }),
			grey: encodePngData({ ...size, data: grey, depth: 8, channels: 1 }),
			palette: encodePngData({
				...size,
				data: indices,
				depth: 8,
				channels: 1,
				palette: [
					[0, 0, 0],
					[20, 140, 200],
				],
			}),
		};
		for (const [name, bytes] of Object.entries(files)) {
			const input = await writeGlb(`depth-${name}`, { base: { bytes, mimeType: 'image/png' } });
			const output = join(scratch, `depth-${name}-out.glb`);
			expect((await pad(input, output)).code).toBe(0);
			const written = decodePngFile(imageBytes(output, 'base').bytes);
			expect(written.palette).toBeUndefined();
			expect([written.depth, written.channels]).toEqual(
				name === 'wide' ? [16, 3] : name === 'grey' ? [8, 1] : [8, 3],
			);
			const rgba = pngPixels(written);
			expect(pureBlackShare(rgba)).toBe(0);
			for (let t = 0; t < count; t++) {
				if (mask[t] !== 1) continue;
				const island =
					name === 'wide'
						? [...written.data.subarray(t * 3, t * 3 + 3)]
						: name === 'grey'
							? [written.data[t]]
							: [...rgba.data.subarray(t * 4, t * 4 + 4)];
				expect(island).toEqual(
					name === 'wide' ? WIDE : name === 'grey' ? [97] : [20, 140, 200, 255],
				);
			}
		}
	});

	it('leaves a file outside the input folder as it is, and writes nothing outside the output', async () => {
		const root = join(scratch, 'outside');
		const folder = join(root, 'models');
		mkdirSync(join(root, 'textures'), { recursive: true });
		mkdirSync(folder, { recursive: true });
		const doc = model({ base: png(BASE), normal: png(NORMAL) });
		doc.getRoot().listTextures()[0]?.setURI('../textures/base.png');
		doc.getRoot().listTextures()[1]?.setURI('normal.png');
		doc.getRoot().listBuffers()[0]?.setURI('chair.bin');
		await new NodeIO().write(join(folder, 'chair.gltf'), doc);
		const source = readFileSync(join(root, 'textures', 'base.png'));
		const outFolder = join(scratch, 'outside-out');
		const report = join(scratch, 'outside.json');
		const { code, out } = await pad(join(folder, 'chair.gltf'), outFolder, '--report', report);
		expect(code).toBe(0);
		expect(reportImage(report, 'base')).toMatchObject({ padded: false });
		expect(reportImage(report, 'base').kept).toContain('outside the input folder');
		expect(reportImage(report, 'normal').padded).toBe(true);
		expect(readReport(report).models[0]?.notCopied).toEqual(['../textures/base.png']);
		expect(out).toContain('../textures/base.png: not copied');
		expect(readFileSync(join(root, 'textures', 'base.png'))).toEqual(source);
		expect(existsSync(join(scratch, 'textures'))).toBe(false);
		expect(existsSync(join(outFolder, 'chair.bin'))).toBe(true);
	});

	it('goes through the assets command, which names its options on a mistake', async () => {
		expect(await assets(['pad', '--help'])).toBe(0);
		expect(String(log.mock.lastCall?.[0])).toContain(
			'Usage: bunx @null3d/cli assets pad <input> <output> [options]',
		);
		expect(await assets([])).toBe(0);
		expect(String(log.mock.lastCall?.[0])).toContain('\n  pad  ');
		const input = await writeGlb('mistakes', { base: png(BASE) });
		for (const [args, message] of [
			[[input], 'it takes an input file or folder and an output, not 1 argument'],
			[
				[input, 'x.glb', '--texture-padding', '0'],
				'--texture-padding takes a whole number of texels from 1',
			],
			[[input, 'x.glb', '--report', 'x.txt'], '--report must name a .json file'],
			[[input, 'x.gltf'], 'must be a .glb file, as its input is'],
			[[input, input], 'its output must differ from its input'],
			[[input, 'x.glb', '--jobs', '2'], '--jobs is not one of its options'],
		] as const) {
			expect(await assets(['pad', ...args])).toBe(1);
			expect(String(error.mock.lastCall?.[0])).toContain(message);
			expect(String(error.mock.lastCall?.[0])).toContain(
				'Run bunx @null3d/cli assets pad --help for its options.',
			);
		}
	});
});
