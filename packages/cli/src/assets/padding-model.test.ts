import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { KHRTextureBasisu } from '@gltf-transform/extensions';
import { ktx2Header, transcodeLevel } from '../../../../tests/lib/basis-transcoder.ts';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { encodePng } from '../png.js';
import { encodeOnce, encoderPool } from './encoder-pool.js';
import { srgbToLinear } from './images.js';
import { DEFAULT_OPTIONS, optimizeModel } from './pipeline.js';
import { reportLines } from './report.js';

// Texture encodes take seconds each on a busy machine or a CI runner of four cores.
setDefaultTimeout(scaledBudget(60_000));

const pool = encoderPool(4);
const encode = encodeOnce((job) => pool.encode(job));
const scratch = mkdtempSync(join(tmpdir(), 'null3d-padding-'));
afterAll(async () => {
	await pool.close();
	rmSync(scratch, { recursive: true, force: true });
});

/** The side of the test's textures. */
const SIDE = 64;

/** A UV island: a square from `[u, v]`, `size` wide, with its color in each map. */
interface Island {
	u: number;
	v: number;
	size: number;
	color: number[];
}

/**
 * Two islands apart on a texture whose gutter is black: about 80% of the texture. Their colors
 * are close, since ETC1S gives each block of 4 x 4 texels one line of colors, and a small level
 * whose block held two far colors would lose them to the format and not to the gutter.
 */
const ISLANDS: Island[] = [
	{ u: 0.125, v: 0.125, size: 0.25, color: [230, 150, 70, 255] },
	{ u: 0.5, v: 0.5, size: 0.375, color: [200, 170, 100, 255] },
];

/** The share of the texture's texels outside the islands. */
const GUTTER = 1 - ISLANDS.reduce((sum, { size }) => sum + size * size, 0);

/** 1 for each texel of the full-size texture that an island covers. */
const islandMask = (islands: Island[]) => {
	const mask = new Uint8Array(SIDE * SIDE);
	for (const { u, v, size } of islands)
		for (let y = v * SIDE; y < (v + size) * SIDE; y++)
			for (let x = u * SIDE; x < (u + size) * SIDE; x++) mask[y * SIDE + x] = 1;
	return mask;
};

/** A PNG of the islands, each in its color, on a black gutter. */
function islandPng(islands: Island[], color?: number[]) {
	const data = new Uint8Array(SIDE * SIDE * 4);
	for (let i = 0; i < SIDE * SIDE; i++) data.set([0, 0, 0, 255], i * 4);
	for (const island of islands)
		for (let y = island.v * SIDE; y < (island.v + island.size) * SIDE; y++)
			for (let x = island.u * SIDE; x < (island.u + island.size) * SIDE; x++)
				data.set(color ?? island.color, (y * SIDE + x) * 4);
	return encodePng({ width: SIDE, height: SIDE, data });
}

/**
 * Writes a model of one quad for each island, whose texture coordinates cover the island, with a
 * material that reads the given maps, and returns its path.
 */
async function writeModel(
	name: string,
	islands: Island[],
	maps: { base: { bytes: Uint8Array; mimeType: string }; normal?: Uint8Array; orm?: Uint8Array },
) {
	const doc = new Document();
	const buffer = doc.createBuffer();
	if (maps.base.mimeType === 'image/ktx2') doc.createExtension(KHRTextureBasisu).setRequired(true);
	const positions: number[] = [];
	const uvs: number[] = [];
	const indices: number[] = [];
	islands.forEach(({ u, v, size }, k) => {
		const x = k * 2;
		positions.push(x, 0, 0, x + 1, 0, 0, x, 1, 0, x + 1, 1, 0);
		uvs.push(u, v + size, u + size, v + size, u, v, u + size, v);
		indices.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4 + 2, k * 4 + 1, k * 4 + 3);
	});
	const accessor = (
		type: 'VEC3' | 'VEC2' | 'SCALAR',
		array: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer>,
	) => doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
	const material = doc
		.createMaterial('islands')
		.setBaseColorTexture(
			doc.createTexture('base').setImage(maps.base.bytes).setMimeType(maps.base.mimeType),
		);
	if (maps.normal)
		material.setNormalTexture(
			doc.createTexture('normal').setImage(maps.normal).setMimeType('image/png'),
		);
	if (maps.orm)
		material.setMetallicRoughnessTexture(
			doc.createTexture('orm').setImage(maps.orm).setMimeType('image/png'),
		);
	const primitive = doc
		.createPrimitive()
		.setAttribute('POSITION', accessor('VEC3', Float32Array.from(positions)))
		.setAttribute('TEXCOORD_0', accessor('VEC2', Float32Array.from(uvs)))
		.setIndices(accessor('SCALAR', Uint16Array.from(indices)))
		.setMaterial(material);
	const mesh = doc.createMesh('quads').addPrimitive(primitive);
	doc.createScene().addChild(doc.createNode('quads').setMesh(mesh));
	const path = join(scratch, `${name}.glb`);
	writeFileSync(path, await new NodeIO().registerExtensions([KHRTextureBasisu]).writeBinary(doc));
	return path;
}

/** The output file of the texture that the record names. */
function textureFile(model: Awaited<ReturnType<typeof optimizeModel>>, name: string) {
	const record = model.report.textures.find((t) => t.name === name);
	if (!record) throw new Error(`no texture ${name}`);
	return { record, ktx2: model.files.get(record.uri.split('/').at(-1) as string) as Uint8Array };
}

/** A texel's brightness: its red, green and blue added up as linear values from 0 to 1 each. */
const brightness = (rgb: ArrayLike<number>, srgb: boolean) =>
	[0, 1, 2].reduce((sum, c) => sum + (srgb ? srgbToLinear(rgb[c]!) / 65535 : rgb[c]! / 255), 0);

/**
 * The darkest texel of each mip level among the texels that cover any part of an island, at the
 * smallest levels every texel, against the darkest island: 1 when it is as bright as that island.
 * A texel below one half shows as a dark seam.
 */
async function darkestOverIslands(ktx2: Uint8Array, islands: Island[]) {
	const { levels } = ktx2Header(ktx2);
	const mask = islandMask(islands);
	const darkest: number[] = [];
	for (let level = 0; level < levels; level++) {
		const { out, srgb } = await transcodeLevel(ktx2, level);
		const island = Math.min(...islands.map(({ color }) => brightness(color, srgb)));
		const side = Math.max(1, SIDE >> level);
		const block = SIDE / side;
		let least = Number.POSITIVE_INFINITY;
		for (let y = 0; y < side; y++)
			for (let x = 0; x < side; x++) {
				let touches = false;
				for (let by = 0; by < block && !touches; by++)
					for (let bx = 0; bx < block && !touches; bx++)
						touches = mask[(y * block + by) * SIDE + x * block + bx] === 1;
				if (!touches) continue;
				least = Math.min(least, brightness(out.subarray((y * side + x) * 4), srgb) / island);
			}
		darkest.push(least);
	}
	return darkest;
}

/** The brightness against the island's below which a texel shows as a dark seam. */
const DARK = 0.5;

/** The islands with one color for a map that gives every island the same value. */
const colored = (color: number[]) => ISLANDS.map((island) => ({ ...island, color }));

const NORMAL = [128, 128, 255, 255];
const ORM = [255, 200, 200, 255];
const pngModel = writeModel('islands', ISLANDS, {
	base: { bytes: islandPng(ISLANDS), mimeType: 'image/png' },
	normal: islandPng(ISLANDS, NORMAL),
	orm: islandPng(ISLANDS, ORM),
});
const padded = pngModel.then((path) => optimizeModel(path, DEFAULT_OPTIONS, encode));
const unpadded = pngModel.then((path) =>
	optimizeModel(path, { ...DEFAULT_OPTIONS, texturePadding: 0 }, encode),
);

describe('texture padding', () => {
	it('leaves no dark texel over an island at any mip level, in every map', async () => {
		const model = await padded;
		for (const [name, islands] of [
			['base', ISLANDS],
			['normal', colored(NORMAL)],
			['orm', colored(ORM)],
		] as const) {
			const { ktx2 } = textureFile(model, name);
			const darkest = await darkestOverIslands(ktx2, islands);
			expect(darkest).toHaveLength(7);
			for (const value of darkest) expect(value).toBeGreaterThan(DARK);
			// The smallest level, a single texel, averages the whole texture.
			expect(darkest.at(-1)).toBeGreaterThan(DARK);
		}
	});

	it('is what removes the seam: without it the smallest levels are dark', async () => {
		const { ktx2 } = textureFile(await unpadded, 'base');
		const darkest = await darkestOverIslands(ktx2, ISLANDS);
		expect(darkest.at(-1)).toBeLessThan(DARK);
	});

	it('reports the padding and the share of the texture that is gutter', async () => {
		const model = await padded;
		const { record } = textureFile(model, 'base');
		expect(record.padding).toBe(8);
		expect(record.gutter).toBeCloseTo(GUTTER, 6);
		expect(model.report.texturePadding).toMatchObject({ texels: 8, unpadded: [] });
		expect(model.report.texturePadding.gutter).toBeCloseTo(GUTTER, 6);
		expect(reportLines(model.report).join('\n')).toContain(
			`  texture padding: 8 texels of ring, then the rest filled; ${(100 * GUTTER).toFixed(1)}% of the source texels lay between UV islands`,
		);
		const none = textureFile(await unpadded, 'base').record;
		expect(none).toMatchObject({ padding: 0, gutter: null });
		expect((await unpadded).report.texturePadding).toEqual({
			texels: 0,
			gutter: null,
			unpadded: [],
		});
	});

	it('encodes a KTX2 input with a gutter again, with its gutter filled', async () => {
		const { ktx2 } = textureFile(await unpadded, 'base');
		const path = await writeModel('ktx2-islands', ISLANDS, {
			base: { bytes: ktx2, mimeType: 'image/ktx2' },
		});
		const model = await optimizeModel(path, DEFAULT_OPTIONS, encode);
		const out = textureFile(model, 'base');
		expect(out.record).toMatchObject({ kind: 'color', codec: 'etc1s', padding: 8 });
		expect(out.record.gutter).toBeCloseTo(GUTTER, 6);
		for (const value of await darkestOverIslands(out.ktx2, ISLANDS))
			expect(value).toBeGreaterThan(DARK);
		// Without padding, the tool keeps the file as it is.
		const kept = await optimizeModel(path, { ...DEFAULT_OPTIONS, texturePadding: 0 }, encode);
		const same = textureFile(kept, 'base');
		expect(same.record.kind).toBe('kept');
		expect(Buffer.from(same.ktx2).equals(Buffer.from(ktx2))).toBe(true);
	});

	it('keeps a KTX2 input whose islands cover the whole texture byte for byte', async () => {
		const whole: Island[] = [{ u: 0, v: 0, size: 1, color: [200, 120, 40, 255] }];
		const source = await writeModel('whole', whole, {
			base: { bytes: islandPng(whole), mimeType: 'image/png' },
		});
		const { ktx2 } = textureFile(await optimizeModel(source, DEFAULT_OPTIONS, encode), 'base');
		const path = await writeModel('ktx2-whole', whole, {
			base: { bytes: ktx2, mimeType: 'image/ktx2' },
		});
		const model = await optimizeModel(path, DEFAULT_OPTIONS, encode);
		const out = textureFile(model, 'base');
		expect(out.record).toMatchObject({ kind: 'kept', padding: 0, gutter: 0 });
		expect(Buffer.from(out.ktx2).equals(Buffer.from(ktx2))).toBe(true);
	});
});
